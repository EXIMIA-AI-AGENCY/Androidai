package agency.eximia.assistant

import agency.eximia.assistant.net.AssistantState
import agency.eximia.assistant.net.OrchestratorClient
import agency.eximia.assistant.net.Protocol
import agency.eximia.assistant.net.ServerEvent
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {
    @Test fun parsesServerMessages() {
        assertEquals(ServerEvent.Ready("c1", 16000), Protocol.parse("""{"type":"ready","conversationId":"c1","ttsSampleRate":16000}"""))
        assertEquals(ServerEvent.State(AssistantState.Speaking), Protocol.parse("""{"type":"state","state":"speaking"}"""))
        assertEquals(ServerEvent.Transcript("hola", true), Protocol.parse("""{"type":"transcript","text":"hola","final":true}"""))
        assertEquals(
            ServerEvent.ConfirmRequest("x", "pagar", "Pagar 10", requiresBiometric = true),
            Protocol.parse("""{"type":"confirm_request","id":"x","tool":"pagar","summary":"Pagar 10","level":"confirm_biometric"}"""),
        )
        assertEquals(ServerEvent.TtsStop, Protocol.parse("""{"type":"tts_stop"}"""))
        assertEquals(ServerEvent.ToolStatus("web_search", true, false), Protocol.parse("""{"type":"tool_status","name":"web_search","phase":"start"}"""))
    }

    @Test fun ignoresUnknownOrBrokenMessages() {
        assertNull(Protocol.parse("""{"type":"algo_nuevo"}"""))
        assertNull(Protocol.parse("no es json"))
    }

    @Test fun buildsClientMessages() {
        val hello = Protocol.json.parseToJsonElement(Protocol.hello("abc")).jsonObject
        assertEquals("hello", hello["type"]!!.jsonPrimitive.content)
        assertEquals("abc", hello["conversationId"]!!.jsonPrimitive.content)
        assertTrue(!Protocol.json.parseToJsonElement(Protocol.hello(null)).jsonObject.containsKey("conversationId"))
        val confirm = Protocol.json.parseToJsonElement(Protocol.confirmResponse("id1", true, "sig")).jsonObject
        assertEquals("sig", confirm["signature"]!!.jsonPrimitive.content)
    }

    @Test fun normalizesUrls() {
        assertEquals("wss://a.app/ws", OrchestratorClient.websocketUrl("https://a.app/"))
        assertEquals("ws://10.0.2.2:8080/ws", OrchestratorClient.websocketUrl("ws://10.0.2.2:8080"))
        assertEquals("wss://a.app/ws", OrchestratorClient.websocketUrl("wss://a.app/ws"))
        assertEquals("https://a.app", OrchestratorClient.httpUrl("wss://a.app/ws"))
        assertEquals("http://10.0.2.2:8080", OrchestratorClient.httpUrl("ws://10.0.2.2:8080"))
    }
}
