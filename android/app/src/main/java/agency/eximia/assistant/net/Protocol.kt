package agency.eximia.assistant.net

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Protocolo del WebSocket con el orquestador (espejo de orchestrator/src/session/protocol.ts).
 * Texto = JSON con `type`; binario = PCM 16 bits mono (micrófono de ida, voz de vuelta).
 */
object Protocol {
    val json = Json { ignoreUnknownKeys = true }

    fun hello(conversationId: String?): String = obj("hello") {
        if (conversationId != null) put("conversationId", conversationId)
    }

    fun audioStart(sampleRate: Int): String = obj("audio_start") { put("sampleRate", sampleRate) }
    fun audioEnd(): String = obj("audio_end")
    fun text(text: String): String = obj("text") { put("text", text) }
    fun interrupt(): String = obj("interrupt")
    fun ping(): String = obj("ping")

    fun confirmResponse(id: String, approved: Boolean, signature: String?): String = obj("confirm_response") {
        put("id", id)
        put("approved", approved)
        if (signature != null) put("signature", signature)
    }

    private inline fun obj(type: String, crossinline body: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {}): String =
        buildJsonObject {
            put("type", type)
            body()
        }.toString()

    /** Interpreta un mensaje del servidor. Devuelve null si no se reconoce (versiones futuras). */
    fun parse(raw: String): ServerEvent? {
        val o: JsonObject = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        fun s(key: String) = o[key]?.jsonPrimitive?.contentOrNull
        return when (s("type")) {
            "ready" -> ServerEvent.Ready(s("conversationId") ?: return null, o["ttsSampleRate"]?.jsonPrimitive?.int ?: 16000)
            "state" -> ServerEvent.State(AssistantState.from(s("state")))
            "transcript" -> ServerEvent.Transcript(s("text").orEmpty(), o["final"]?.jsonPrimitive?.boolean ?: false)
            "assistant_text" -> ServerEvent.AssistantText(s("delta").orEmpty())
            "tool_status" -> ServerEvent.ToolStatus(
                s("name").orEmpty(),
                s("phase") == "start",
                o["isError"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
            "tts_start" -> ServerEvent.TtsStart
            "tts_end" -> ServerEvent.TtsEnd
            "tts_stop" -> ServerEvent.TtsStop
            "confirm_request" -> ServerEvent.ConfirmRequest(
                id = s("id") ?: return null,
                tool = s("tool").orEmpty(),
                summary = s("summary").orEmpty(),
                requiresBiometric = s("level") == "confirm_biometric",
            )
            "turn_end" -> ServerEvent.TurnEnd(s("stopReason").orEmpty())
            "error" -> ServerEvent.Error(s("message").orEmpty(), o["recoverable"]?.jsonPrimitive?.booleanOrNull ?: true)
            "pong" -> ServerEvent.Pong
            else -> null
        }
    }
}

enum class AssistantState {
    Idle, Listening, Thinking, Speaking;

    companion object {
        fun from(value: String?): AssistantState = when (value) {
            "listening" -> Listening
            "thinking" -> Thinking
            "speaking" -> Speaking
            else -> Idle
        }
    }
}

sealed interface ServerEvent {
    data class Ready(val conversationId: String, val ttsSampleRate: Int) : ServerEvent
    data class State(val state: AssistantState) : ServerEvent
    data class Transcript(val text: String, val final: Boolean) : ServerEvent
    data class AssistantText(val delta: String) : ServerEvent
    data class ToolStatus(val name: String, val started: Boolean, val isError: Boolean) : ServerEvent
    data object TtsStart : ServerEvent
    data object TtsEnd : ServerEvent
    data object TtsStop : ServerEvent
    data class ConfirmRequest(val id: String, val tool: String, val summary: String, val requiresBiometric: Boolean) : ServerEvent
    data class TurnEnd(val stopReason: String) : ServerEvent
    data class Error(val message: String, val recoverable: Boolean) : ServerEvent
    data object Pong : ServerEvent
    /** Audio PCM de la voz. */
    class Audio(val pcm: ByteArray) : ServerEvent
}
