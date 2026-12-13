package agency.eximia.assistant.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import agency.eximia.assistant.net.AssistantState
import agency.eximia.assistant.net.ConnectionState

/** Postura del Fold, calculada en la Activity con Jetpack WindowManager. */
enum class Posture { Normal, Tabletop }

data class ScreenActions(
    val onTalkStart: () -> Unit,
    val onTalkEnd: () -> Unit,
    val onInterrupt: () -> Unit,
    val onSendText: (String) -> Unit,
    val onConfirm: (Boolean) -> Unit,
    val onConfirmBiometric: () -> Unit,
    val onBargeInChanged: (Boolean) -> Unit,
    val onLogin: () -> Unit,
    val onRegister: (String) -> Unit,
    val onDismissError: () -> Unit,
)

private val Accent = Color(0xFF5B5BF0)
private val Surface = Color(0xFF15151C)

@Composable
fun AssistantScreen(state: UiState, posture: Posture, actions: ScreenActions) {
    MaterialTheme(colorScheme = androidx.compose.material3.darkColorScheme(primary = Accent)) {
        Box(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
            if (state.needsLogin) {
                LoginScreen(state, actions)
            } else {
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    when {
                        // Medio doblado: arriba el estado, abajo la conversación y los controles.
                        posture == Posture.Tabletop -> TabletopLayout(state, actions)
                        // Abierto: dos paneles.
                        maxWidth >= 600.dp -> ExpandedLayout(state, actions)
                        // Pantalla de tapa: modo voz, una mano.
                        else -> CompactLayout(state, actions)
                    }
                }
            }
            state.error?.let { ErrorBanner(it, actions.onDismissError, Modifier.align(Alignment.TopCenter)) }
        }
    }
}

@Composable
private fun CompactLayout(state: UiState, actions: ScreenActions) {
    Column(
        Modifier.fillMaxSize().padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        StatusLine(state)
        Spacer(Modifier.weight(1f))
        Orb(state, size = 160)
        Spacer(Modifier.height(24.dp))
        val lastAssistant = state.messages.lastOrNull { !it.fromUser }?.text.orEmpty()
        Text(
            text = state.liveTranscript.ifBlank { lastAssistant },
            color = if (state.liveTranscript.isNotBlank()) Color.LightGray else Color.White,
            fontSize = 20.sp,
            textAlign = TextAlign.Center,
            maxLines = 6,
        )
        Spacer(Modifier.weight(1f))
        state.pendingConfirm?.let { ConfirmCard(it, actions) }
        Spacer(Modifier.height(16.dp))
        TalkButton(state, actions, big = true)
    }
}

@Composable
private fun ExpandedLayout(state: UiState, actions: ScreenActions) {
    Row(Modifier.fillMaxSize().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(Modifier.weight(1.4f).fillMaxHeight()) {
            StatusLine(state)
            Conversation(state, Modifier.weight(1f))
            state.pendingConfirm?.let { ConfirmCard(it, actions) }
            InputRow(state, actions)
        }
        Column(
            Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(20.dp)).background(Surface).padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Orb(state, size = 140)
            Spacer(Modifier.height(16.dp))
            if (state.liveTranscript.isNotBlank()) Text(state.liveTranscript, color = Color.LightGray, textAlign = TextAlign.Center)
            Spacer(Modifier.height(16.dp))
            ActivityPanel(state, Modifier.weight(1f))
            BargeInToggle(state, actions)
        }
    }
}

@Composable
private fun TabletopLayout(state: UiState, actions: ScreenActions) {
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Row(Modifier.weight(1f).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Orb(state, size = 120)
            Spacer(Modifier.width(24.dp))
            Column(Modifier.weight(1f)) {
                StatusLine(state)
                ActivityPanel(state, Modifier.weight(1f, fill = false))
            }
        }
        Conversation(state, Modifier.weight(1f))
        state.pendingConfirm?.let { ConfirmCard(it, actions) }
        InputRow(state, actions)
    }
}

@Composable
private fun StatusLine(state: UiState) {
    val text = when {
        state.connection == ConnectionState.Connecting -> "Conectando…"
        state.connection != ConnectionState.Connected -> "Sin conexión"
        state.talking -> "Te escucho…"
        else -> when (state.assistant) {
            AssistantState.Idle -> "Mantén presionado para hablar"
            AssistantState.Listening -> "Te escucho…"
            AssistantState.Thinking -> state.activeTools.lastOrNull()?.let { "$it…" } ?: "Pensando…"
            AssistantState.Speaking -> "Hablando · habla para interrumpir"
        }
    }
    Text(text, color = Color.Gray, fontSize = 14.sp, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
}

@Composable
private fun Orb(state: UiState, size: Int) {
    val target = when {
        state.talking -> 1.15f
        state.assistant == AssistantState.Speaking -> 1.08f
        state.assistant == AssistantState.Thinking -> 0.95f
        else -> 1f
    }
    val scale by animateFloatAsState(target, tween(300), label = "orb")
    val color = when {
        state.talking -> Color(0xFF22C55E)
        state.assistant == AssistantState.Speaking -> Accent
        state.assistant == AssistantState.Thinking -> Color(0xFFF59E0B)
        else -> Color(0xFF3F3F50)
    }
    Box(Modifier.size(size.dp).scale(scale).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        if (state.assistant == AssistantState.Thinking && !state.talking) {
            CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size((size / 3).dp))
        }
    }
}

@Composable
private fun Conversation(state: UiState, modifier: Modifier) {
    val listState = rememberLazyListState()
    LaunchedEffect(state.messages.size, state.messages.lastOrNull()?.text?.length) {
        if (state.messages.isNotEmpty()) listState.animateScrollToItem(state.messages.lastIndex)
    }
    LazyColumn(modifier.fillMaxWidth(), state = listState, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(state.messages, key = { it.id }) { m ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = if (m.fromUser) Arrangement.End else Arrangement.Start) {
                Text(
                    text = if (m.interrupted) "${m.text} …" else m.text,
                    color = Color.White,
                    modifier = Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .background(if (m.fromUser) Accent.copy(alpha = 0.6f) else Surface)
                        .padding(12.dp),
                )
            }
        }
    }
}

@Composable
private fun ActivityPanel(state: UiState, modifier: Modifier) {
    Column(modifier.fillMaxWidth()) {
        Text("Actividad", color = Color.White, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))
        if (state.activity.isEmpty()) Text("Sin acciones todavía.", color = Color.Gray, fontSize = 13.sp)
        LazyColumn { items(state.activity.reversed()) { Text(it, color = Color.LightGray, fontSize = 13.sp) } }
    }
}

@Composable
private fun InputRow(state: UiState, actions: ScreenActions) {
    var text by rememberSaveable { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it },
            modifier = Modifier.weight(1f),
            placeholder = { Text("Escribe…") },
            singleLine = true,
        )
        IconButton(onClick = { actions.onSendText(text); text = "" }, enabled = text.isNotBlank()) {
            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Enviar")
        }
        TalkButton(state, actions, big = false)
    }
}

/** Push-to-talk: mantener presionado para hablar, soltar para enviar. */
@Composable
private fun TalkButton(state: UiState, actions: ScreenActions, big: Boolean) {
    val size = if (big) 96.dp else 56.dp
    val speaking = state.assistant == AssistantState.Speaking || state.assistant == AssistantState.Thinking
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (big && speaking && !state.talking) {
            IconButton(onClick = actions.onInterrupt, modifier = Modifier.size(56.dp)) {
                Icon(Icons.Filled.Stop, contentDescription = "Detener", tint = Color.White)
            }
            Spacer(Modifier.width(16.dp))
        }
        Box(
            Modifier
                .size(size)
                .clip(CircleShape)
                .background(if (state.talking) Color(0xFF22C55E) else Accent)
                .semantics { contentDescription = "Mantén presionado para hablar" }
                .pointerInput(Unit) {
                    awaitEachGesture {
                        awaitFirstDown()
                        actions.onTalkStart()
                        waitForUpOrCancellation()
                        actions.onTalkEnd()
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Mic, contentDescription = null, tint = Color.White, modifier = Modifier.size(size / 2))
        }
    }
}

@Composable
private fun ConfirmCard(p: PendingConfirm, actions: ScreenActions) {
    Card(
        colors = CardDefaults.cardColors(containerColor = Surface),
        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(if (p.requiresBiometric) "Confirmar con huella o cara" else "¿Lo confirmas?", color = Color.Gray)
            Spacer(Modifier.height(4.dp))
            Text(p.summary, color = Color.White, fontSize = 18.sp)
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = { actions.onConfirm(false) }, modifier = Modifier.weight(1f).height(56.dp)) {
                    Text("Cancelar")
                }
                Button(
                    onClick = { if (p.requiresBiometric) actions.onConfirmBiometric() else actions.onConfirm(true) },
                    modifier = Modifier.weight(1f).height(56.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Accent),
                ) { Text("Confirmar") }
            }
        }
    }
}

@Composable
private fun BargeInToggle(state: UiState, actions: ScreenActions) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Interrumpir hablando", color = Color.Gray, modifier = Modifier.weight(1f))
        Switch(checked = state.bargeInEnabled, onCheckedChange = actions.onBargeInChanged)
    }
}

@Composable
private fun LoginScreen(state: UiState, actions: ScreenActions) {
    var code by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Asistente", color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text("Entra con tu passkey.", color = Color.Gray)
        Spacer(Modifier.height(24.dp))
        Button(onClick = actions.onLogin, enabled = !state.authBusy, modifier = Modifier.fillMaxWidth().height(56.dp)) {
            Text("Entrar con passkey")
        }
        Spacer(Modifier.height(32.dp))
        Text("¿Primera vez en este teléfono?", color = Color.Gray)
        OutlinedTextField(
            value = code,
            onValueChange = { code = it },
            label = { Text("Código de enrolamiento") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        TextButton(onClick = { actions.onRegister(code) }, enabled = !state.authBusy && code.isNotBlank()) {
            Text("Registrar passkey")
        }
        if (state.authBusy) CircularProgressIndicator()
    }
}

@Composable
private fun ErrorBanner(message: String, onDismiss: () -> Unit, modifier: Modifier) {
    Card(
        colors = CardDefaults.cardColors(containerColor = Color(0xFF7F1D1D)),
        modifier = modifier.padding(12.dp).fillMaxWidth(),
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(message, color = Color.White, modifier = Modifier.weight(1f))
            TextButton(onClick = onDismiss) { Text("OK", color = Color.White) }
        }
    }
}
