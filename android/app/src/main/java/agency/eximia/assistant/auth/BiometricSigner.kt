package agency.eximia.assistant.auth

import android.util.Base64
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Pide huella o cara y firma "confirm:<id>" con la llave del Keystore. */
class BiometricSigner(private val keystore: KeystoreManager) {

    /** Devuelve la firma en base64, o null si el usuario canceló o falló la biometría. */
    suspend fun signConfirmation(activity: FragmentActivity, confirmId: String, summary: String): String? {
        val signature = runCatching { keystore.confirmSignature() }.getOrElse {
            // Llave invalidada (cambió la biometría): se regenera; requerirá iniciar sesión otra vez.
            keystore.resetSigningKey()
            return null
        }
        return suspendCancellableCoroutine { cont ->
            val prompt = BiometricPrompt(
                activity,
                ContextCompat.getMainExecutor(activity),
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val signed = runCatching {
                            val sig = result.cryptoObject!!.signature!!
                            sig.update("confirm:$confirmId".toByteArray(Charsets.UTF_8))
                            Base64.encodeToString(sig.sign(), Base64.NO_WRAP)
                        }.getOrNull()
                        if (cont.isActive) cont.resume(signed)
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        if (cont.isActive) cont.resume(null)
                    }
                },
            )
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Confirmar acción")
                .setSubtitle(summary)
                .setAllowedAuthenticators(BIOMETRIC_STRONG)
                .setNegativeButtonText("Cancelar")
                .build()
            prompt.authenticate(info, BiometricPrompt.CryptoObject(signature))
            cont.invokeOnCancellation { prompt.cancelAuthentication() }
        }
    }
}
