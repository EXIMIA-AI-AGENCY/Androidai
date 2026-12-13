package agency.eximia.assistant

import agency.eximia.assistant.net.ConnectionState
import agency.eximia.assistant.net.OrchestratorClient
import agency.eximia.assistant.net.ServerEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class OrchestratorClientTest {
    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Before fun setUp() = server.start()
    @After fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    @Test fun sendsHelloWithTokenAndResumesConversationOnReconnect() = runBlocking {
        val received = LinkedBlockingQueue<String>()
        val sockets = LinkedBlockingQueue<WebSocket>()
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { sockets.put(webSocket) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onMessage(webSocket: WebSocket, text: String) {
                received.put(text)
                if (text.contains("\"hello\"")) webSocket.send("""{"type":"ready","conversationId":"conv-1","ttsSampleRate":16000}""")
            }
        }
        server.enqueue(MockResponse().withWebSocketUpgrade(listener))
        server.enqueue(MockResponse().withWebSocketUpgrade(listener))

        val client = OrchestratorClient("http://${server.hostName}:${server.port}", { "tok" }, scope)
        client.connect()
        val ready = withTimeout(5_000) { client.events.first { it is ServerEvent.Ready } }
        assertEquals("conv-1", (ready as ServerEvent.Ready).conversationId)
        assertEquals("Bearer tok", server.takeRequest().getHeader("Authorization"))
        assertTrue(received.poll(2, TimeUnit.SECONDS)!!.contains("\"hello\""))

        // El servidor corta: el cliente vuelve y retoma la misma conversación.
        sockets.poll(2, TimeUnit.SECONDS)!!.close(1001, "reinicio")
        val second = received.poll(10, TimeUnit.SECONDS)!!
        assertTrue(second, second.contains("\"conversationId\":\"conv-1\""))
        client.disconnect()
        // Espera a que el servidor de prueba termine el cierre antes del shutdown.
        withTimeout(5_000) { client.state.first { it == ConnectionState.Disconnected } }
        Thread.sleep(300)
    }

    @Test fun reportsUnauthorized() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401))
        val client = OrchestratorClient("http://${server.hostName}:${server.port}", { "malo" }, scope)
        client.connect()
        withTimeout(5_000) { client.state.first { it == ConnectionState.Unauthorized } }
        Unit
    }
}
