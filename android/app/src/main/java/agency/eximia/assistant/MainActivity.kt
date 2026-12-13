package agency.eximia.assistant

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import agency.eximia.assistant.ui.AssistantScreen
import agency.eximia.assistant.ui.AssistantViewModel
import agency.eximia.assistant.ui.Posture
import agency.eximia.assistant.ui.ScreenActions
import kotlinx.coroutines.launch

/**
 * FragmentActivity (no solo ComponentActivity) porque BiometricPrompt la necesita.
 * La Activity solo dibuja: el estado vive en AssistantViewModel.
 */
class MainActivity : FragmentActivity() {
    private val vm: AssistantViewModel by viewModels()
    private val posture = mutableStateOf(Posture.Normal)

    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            micPermission.launch(Manifest.permission.RECORD_AUDIO)
        }

        // Postura del Fold: medio doblado en horizontal = Flex Mode (tabletop).
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                WindowInfoTracker.getOrCreate(this@MainActivity).windowLayoutInfo(this@MainActivity).collect { info ->
                    val fold = info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull()
                    posture.value = if (
                        fold?.state == FoldingFeature.State.HALF_OPENED &&
                        fold.orientation == FoldingFeature.Orientation.HORIZONTAL
                    ) Posture.Tabletop else Posture.Normal
                }
            }
        }

        val actions = ScreenActions(
            onTalkStart = vm::startTalking,
            onTalkEnd = vm::stopTalking,
            onInterrupt = vm::interrupt,
            onSendText = vm::sendText,
            onConfirm = vm::answerConfirm,
            onConfirmBiometric = { vm.approveWithBiometric(this) },
            onBargeInChanged = vm::setBargeIn,
            onLogin = { vm.login(this) },
            onRegister = { code -> vm.register(this, code) },
            onDismissError = vm::dismissError,
        )

        setContent {
            val state by vm.ui.collectAsStateWithLifecycle()
            val currentPosture by posture
            AssistantScreen(state, currentPosture, actions)
        }
    }
}
