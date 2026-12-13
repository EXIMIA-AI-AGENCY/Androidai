package agency.eximia.assistant.net

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

enum class ConnectionState { Disconnected, Connecting, Connected, Unauthorized }

/**
 * Cliente WebSocket al orquestador. Se reconecta solo (con espera creciente) y
 * al reconectar manda `hello` con el mismo conversationId, así la conversación
 * sigue aunque se caiga la red o el servidor cierre la conexión.
 */
class OrchestratorClient(
    private val url: String,
    private val tokenProvider: suspend () -> String?,
    private val scope: CoroutineScope,
    private val http: OkHttpClient = defaultHttpClient(),
) {
    private val _events = MutableSharedFlow<ServerEvent>(extraBufferCapacity = 2048, onBufferOverflow = BufferOverflow.SUSPEND)
    val events: SharedFlow<ServerEvent> = _events.asSharedFlow()

    private val _state = MutableStateFlow(ConnectionState.Disconnected)
    val state: StateFlow<ConnectionState> = _state.asStateFlow()

    @Volatile private var socket: WebSocket? = null
    @Volatile var conversationId: String? = null
        private set
    private var loop: Job? = null
    @Volatile private var wanted = false

    fun connect() {
        if (loop?.isActive == true) return
        wanted = true
        loop = scope.launch { runLoop() }
    }

    fun disconnect() {
        wanted = false
        loop?.cancel()
        socket?.close(1000, "bye")
        socket = null
        _state.value = ConnectionState.Disconnected
    }

    fun send(text: String): Boolean = socket?.send(text) ?: false
    fun sendAudio(pcm: ByteArray, length: Int = pcm.size): Boolean =
        socket?.send(pcm.toByteString(0, length)) ?: false

    private suspend fun runLoop() {
        var backoffMs = 1_000L
        while (wanted) {
            val token = tokenProvider()
            if (token.isNullOrBlank()) {
                _state.value = ConnectionState.Unauthorized
                return
            }
            _state.value = ConnectionState.Connecting
            val closed = kotlinx.coroutines.CompletableDeferred<Int>()
            val request = Request.Builder().url(websocketUrl(url)).header("Authorization", "Bearer $token").build()
            socket = http.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    _state.value = ConnectionState.Connected
                    backoffMs = 1_000L
                    webSocket.send(Protocol.hello(conversationId))
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val event = Protocol.parse(text) ?: return
                    if (event is ServerEvent.Ready) conversationId = event.conversationId
                    _events.tryEmit(event)
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    _events.tryEmit(ServerEvent.Audio(bytes.toByteArray()))
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    // El servidor cerró (reinicio, límite de duración en Vercel…): contestamos el
                    // cierre y salimos ya para reconectar, sin esperar el timeout del socket.
                    webSocket.close(1000, null)
                    closed.complete(code)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed.complete(code)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    closed.complete(response?.code ?: -1)
                }
            })
            val code = closed.await()
            socket = null
            if (code == 401) {
                _state.value = ConnectionState.Unauthorized
                return
            }
            _state.value = ConnectionState.Disconnected
            if (!wanted) return
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
        }
    }

    companion object {
        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .pingInterval(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()

        /** Acepta https://host o wss://host y devuelve wss://host/ws. */
        fun websocketUrl(base: String): String {
            val trimmed = base.trimEnd('/')
            val ws = when {
                trimmed.startsWith("https://") -> "wss://" + trimmed.removePrefix("https://")
                trimmed.startsWith("http://") -> "ws://" + trimmed.removePrefix("http://")
                else -> trimmed
            }
            return if (ws.endsWith("/ws")) ws else "$ws/ws"
        }

        /** Base HTTP(S) para los endpoints /auth. */
        fun httpUrl(base: String): String {
            val trimmed = base.trimEnd('/').removeSuffix("/ws")
            return when {
                trimmed.startsWith("wss://") -> "https://" + trimmed.removePrefix("wss://")
                trimmed.startsWith("ws://") -> "http://" + trimmed.removePrefix("ws://")
                else -> trimmed
            }
        }
    }
}
