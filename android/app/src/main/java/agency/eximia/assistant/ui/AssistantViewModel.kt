package agency.eximia.assistant.ui

import android.Manifest
import android.app.Activity
import android.app.Application
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import agency.eximia.assistant.BuildConfig
import agency.eximia.assistant.audio.BargeInDetector
import agency.eximia.assistant.audio.MicRecorder
import agency.eximia.assistant.audio.Pcm
import agency.eximia.assistant.audio.StreamingPlayer
import agency.eximia.assistant.auth.BiometricSigner
import agency.eximia.assistant.auth.KeystoreManager
import agency.eximia.assistant.auth.PasskeyAuthenticator
import agency.eximia.assistant.net.AssistantState
import agency.eximia.assistant.net.ConnectionState
import agency.eximia.assistant.net.OrchestratorClient
import agency.eximia.assistant.net.Protocol
import agency.eximia.assistant.net.ServerEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ChatMessage(
    val id: Long,
    val fromUser: Boolean,
    val text: String,
    val interrupted: Boolean = false,
)

data class PendingConfirm(val id: String, val tool: String, val summary: String, val requiresBiometric: Boolean)

data class UiState(
    val connection: ConnectionState = ConnectionState.Disconnected,
    val assistant: AssistantState = AssistantState.Idle,
    val talking: Boolean = false,
    val liveTranscript: String = "",
    val messages: List<ChatMessage> = emptyList(),
    val activeTools: List<String> = emptyList(),
    val activity: List<String> = emptyList(),
    val pendingConfirm: PendingConfirm? = null,
    val bargeInEnabled: Boolean = true,
    val authBusy: Boolean = false,
    val error: String? = null,
) {
    val needsLogin: Boolean get() = connection == ConnectionState.Unauthorized
}

private enum class MicMode { Off, PushToTalk, HandsFree, Monitoring }

/**
 * Todo el estado de la conversación vive aquí, no en la pantalla: abrir o
 * cerrar el Fold recrea la Activity, pero este ViewModel (con su WebSocket, el
 * micrófono y el reproductor) sigue vivo y la conversación no se corta.
 */
class AssistantViewModel(app: Application) : AndroidViewModel(app) {
    private val keystore = KeystoreManager(app)
    private val http = OrchestratorClient.defaultHttpClient()
    private val devToken = BuildConfig.DEV_AUTH_TOKEN

    private val client = OrchestratorClient(
        url = BuildConfig.ORCHESTRATOR_URL,
        tokenProvider = { devToken.ifBlank { null } ?: keystore.loadToken() },
        scope = viewModelScope,
        http = http,
    )
    private val passkeys = PasskeyAuthenticator(OrchestratorClient.httpUrl(BuildConfig.ORCHESTRATOR_URL), keystore, http)
    private val signer = BiometricSigner(keystore)

    private val mic = MicRecorder(viewModelScope)
    private val player = StreamingPlayer()
    private val bargeIn = BargeInDetector()

    @Volatile private var micMode = MicMode.Off
    /** Tras un barge-in se descarta el audio que aún llegue del turno interrumpido. */
    @Volatile private var suppressAudio = false
    private val preRoll = ArrayDeque<ByteArray>()
    private var silentFrames = 0
    private var voicedFrames = 0
    private var nextId = 0L

    private val _ui = MutableStateFlow(UiState())
    val ui: StateFlow<UiState> = _ui.asStateFlow()

    init {
        viewModelScope.launch { client.state.collect { s -> _ui.update { it.copy(connection = s) } } }
        viewModelScope.launch { client.events.collect(::onEvent) }
        client.connect()
    }

    // ---------- Push-to-talk ----------

    fun startTalking() {
        if (!hasMicPermission()) {
            _ui.update { it.copy(error = "Necesito permiso del micrófono para escucharte.") }
            return
        }
        if (_ui.value.connection != ConnectionState.Connected) {
            _ui.update { it.copy(error = "Sin conexión con el asistente.") }
            return
        }
        if (micMode == MicMode.PushToTalk) return
        val wasHandsFree = micMode == MicMode.HandsFree
        silenceVoice()
        if (!wasHandsFree) client.send(Protocol.audioStart(Pcm.SAMPLE_RATE))
        micMode = MicMode.PushToTalk
        ensureMic()
        _ui.update { it.copy(talking = true, liveTranscript = "", error = null) }
    }

    fun stopTalking() {
        if (micMode != MicMode.PushToTalk && micMode != MicMode.HandsFree) return
        client.send(Protocol.audioEnd())
        micMode = if (_ui.value.bargeInEnabled) MicMode.Monitoring else MicMode.Off
        if (micMode == MicMode.Off) mic.stop()
        _ui.update { it.copy(talking = false) }
    }

    /** Callar la voz y cancelar lo que esté haciendo (botón o "para"). */
    fun interrupt() {
        silenceVoice()
        client.send(Protocol.interrupt())
    }

    fun sendText(text: String) {
        val t = text.trim()
        if (t.isEmpty()) return
        silenceVoice()
        addMessage(fromUser = true, text = t)
        client.send(Protocol.text(t))
    }

    fun setBargeIn(enabled: Boolean) {
        _ui.update { it.copy(bargeInEnabled = enabled) }
        if (!enabled && micMode == MicMode.Monitoring) {
            micMode = MicMode.Off
            mic.stop()
        }
    }

    fun dismissError() = _ui.update { it.copy(error = null) }

    // ---------- Confirmaciones ----------

    fun answerConfirm(approved: Boolean) {
        val pending = _ui.value.pendingConfirm ?: return
        if (approved && pending.requiresBiometric) return // usa approveWithBiometric
        client.send(Protocol.confirmResponse(pending.id, approved, null))
        _ui.update { it.copy(pendingConfirm = null) }
    }

    fun approveWithBiometric(activity: FragmentActivity) {
        val pending = _ui.value.pendingConfirm ?: return
        viewModelScope.launch {
            val signature = signer.signConfirmation(activity, pending.id, pending.summary)
            client.send(Protocol.confirmResponse(pending.id, signature != null, signature))
            _ui.update {
                it.copy(
                    pendingConfirm = null,
                    error = if (signature == null) "No se confirmó la biometría; la acción se canceló." else null,
                )
            }
        }
    }

    // ---------- Passkeys ----------

    fun login(activity: Activity) = authAction {
        val token = passkeys.login(activity)
        keystore.saveToken(token)
        client.connect()
    }

    fun register(activity: Activity, enrollmentCode: String) = authAction {
        passkeys.register(activity, enrollmentCode, keystore.loadToken())
        val token = passkeys.login(activity)
        keystore.saveToken(token)
        client.connect()
    }

    private fun authAction(block: suspend () -> Unit) {
        _ui.update { it.copy(authBusy = true, error = null) }
        viewModelScope.launch {
            runCatching { block() }.onFailure { e ->
                _ui.update { it.copy(error = "No se pudo iniciar sesión: ${e.message}") }
            }
            _ui.update { it.copy(authBusy = false) }
        }
    }

    // ---------- Eventos del orquestador ----------

    private fun onEvent(event: ServerEvent) {
        when (event) {
            is ServerEvent.Audio -> if (!suppressAudio) player.enqueue(event.pcm)
            is ServerEvent.Ready -> _ui.update { it.copy(error = null) }
            is ServerEvent.State -> _ui.update { it.copy(assistant = event.state) }
            is ServerEvent.Transcript -> {
                if (event.final) {
                    if (event.text.isNotBlank()) addMessage(fromUser = true, text = event.text)
                    _ui.update { it.copy(liveTranscript = "") }
                } else {
                    _ui.update { it.copy(liveTranscript = event.text) }
                }
            }
            is ServerEvent.AssistantText -> appendAssistant(event.delta)
            is ServerEvent.ToolStatus -> _ui.update {
                val label = toolLabel(event.name)
                if (event.started) {
                    it.copy(activeTools = it.activeTools + label, activity = (it.activity + "▶ $label").takeLast(50))
                } else {
                    it.copy(
                        activeTools = it.activeTools - label,
                        activity = (it.activity + (if (event.isError) "✕ $label" else "✓ $label")).takeLast(50),
                    )
                }
            }
            ServerEvent.TtsStart -> {
                suppressAudio = false
                if (_ui.value.bargeInEnabled && micMode == MicMode.Off && hasMicPermission()) {
                    micMode = MicMode.Monitoring
                    ensureMic()
                }
            }
            ServerEvent.TtsStop -> player.stop()
            ServerEvent.TtsEnd -> Unit
            is ServerEvent.ConfirmRequest -> _ui.update {
                it.copy(pendingConfirm = PendingConfirm(event.id, event.tool, event.summary, event.requiresBiometric))
            }
            is ServerEvent.TurnEnd -> {
                _ui.update { s ->
                    val msgs = s.messages.toMutableList()
                    val last = msgs.lastOrNull()
                    if (event.stopReason == "aborted" && last != null && !last.fromUser) {
                        msgs[msgs.lastIndex] = last.copy(interrupted = true)
                    }
                    s.copy(messages = msgs, pendingConfirm = null, activeTools = emptyList())
                }
                streamingAssistantId = null
                if (micMode == MicMode.Monitoring) {
                    micMode = MicMode.Off
                    mic.stop()
                }
            }
            is ServerEvent.Error -> _ui.update { it.copy(error = event.message) }
            ServerEvent.Pong -> Unit
        }
    }

    private var streamingAssistantId: Long? = null

    private fun appendAssistant(delta: String) = _ui.update { s ->
        val id = streamingAssistantId
        val msgs = s.messages.toMutableList()
        val idx = if (id == null) -1 else msgs.indexOfLast { it.id == id }
        if (idx >= 0) {
            msgs[idx] = msgs[idx].copy(text = msgs[idx].text + delta)
        } else {
            val newId = nextId++
            streamingAssistantId = newId
            msgs += ChatMessage(newId, fromUser = false, text = delta)
        }
        s.copy(messages = msgs.takeLast(200))
    }

    private fun addMessage(fromUser: Boolean, text: String) {
        streamingAssistantId = null
        _ui.update { it.copy(messages = (it.messages + ChatMessage(nextId++, fromUser, text)).takeLast(200)) }
    }

    // ---------- Micrófono y barge-in ----------

    private fun silenceVoice() {
        if (player.isPlaying || _ui.value.assistant == AssistantState.Speaking) suppressAudio = true
        player.stop()
    }

    private fun ensureMic() {
        if (mic.isRunning || !hasMicPermission()) return
        try {
            mic.start(::onMicFrame)
        } catch (e: SecurityException) {
            _ui.update { it.copy(error = "Sin permiso de micrófono.") }
        }
    }

    /** Corre en un hilo de IO por cada cuadro de 20 ms. */
    private fun onMicFrame(buffer: ByteArray, length: Int, level: Float) {
        when (micMode) {
            MicMode.PushToTalk -> client.sendAudio(buffer, length)
            MicMode.HandsFree -> {
                client.sendAudio(buffer, length)
                // Fin de turno por silencio (~1.2 s) cuando entró por barge-in sin botón.
                if (level < SILENCE_LEVEL) silentFrames++ else { silentFrames = 0; voicedFrames++ }
                if (silentFrames >= END_SILENCE_FRAMES && voicedFrames > 0) {
                    viewModelScope.launch(Dispatchers.Main) { stopTalking() }
                }
            }
            MicMode.Monitoring -> {
                preRoll.addLast(buffer.copyOf(length))
                while (preRoll.size > PRE_ROLL_FRAMES) preRoll.removeFirst()
                if (player.isPlaying && bargeIn.onFrame(level)) {
                    // Barge-in: la voz se calla y el asistente escucha, sin perder la primera sílaba.
                    micMode = MicMode.HandsFree
                    silentFrames = 0
                    voicedFrames = 0
                    suppressAudio = true
                    player.stop()
                    client.send(Protocol.audioStart(Pcm.SAMPLE_RATE))
                    preRoll.forEach { client.sendAudio(it) }
                    preRoll.clear()
                    bargeIn.reset()
                    _ui.update { it.copy(talking = true, liveTranscript = "") }
                }
            }
            MicMode.Off -> Unit
        }
    }

    private fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(getApplication(), Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    override fun onCleared() {
        client.disconnect()
        mic.stop()
        player.release()
    }

    companion object {
        private const val SILENCE_LEVEL = 0.03f
        private const val END_SILENCE_FRAMES = 60
        private const val PRE_ROLL_FRAMES = 15

        fun toolLabel(name: String): String = when (name) {
            "web_search" -> "Buscando en internet"
            "web_fetch" -> "Leyendo una página"
            "get_current_time" -> "Viendo la hora"
            else -> name.replace('_', ' ')
        }
    }
}
