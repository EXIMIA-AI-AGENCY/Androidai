package agency.eximia.assistant.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Dos llaves en el Android Keystore (no salen del hardware):
 *  - AES-GCM para cifrar el token de sesión guardado en el teléfono.
 *  - EC P-256 que solo firma tras huella o cara; firma las confirmaciones de
 *    acciones de nivel "Confirmar + biometría". El orquestador guarda su llave
 *    pública y verifica cada firma.
 * El teléfono no guarda llaves de API de terceros: solo este token.
 */
class KeystoreManager(context: Context) {
    private val prefs = context.getSharedPreferences("auth", Context.MODE_PRIVATE)
    private val keyStore: KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    // ---- Token de sesión cifrado ----

    fun saveToken(token: String) {
        val cipher = Cipher.getInstance(AES_MODE).apply { init(Cipher.ENCRYPT_MODE, tokenKey()) }
        val encrypted = cipher.iv + cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit().putString(PREF_TOKEN, Base64.encodeToString(encrypted, Base64.NO_WRAP)).apply()
    }

    fun loadToken(): String? {
        val stored = prefs.getString(PREF_TOKEN, null) ?: return null
        return runCatching {
            val bytes = Base64.decode(stored, Base64.NO_WRAP)
            val iv = bytes.copyOfRange(0, GCM_IV_BYTES)
            val cipher = Cipher.getInstance(AES_MODE).apply {
                init(Cipher.DECRYPT_MODE, tokenKey(), GCMParameterSpec(128, iv))
            }
            String(cipher.doFinal(bytes, GCM_IV_BYTES, bytes.size - GCM_IV_BYTES), Charsets.UTF_8)
        }.getOrElse {
            clearToken()
            null
        }
    }

    fun clearToken() {
        prefs.edit().remove(PREF_TOKEN).apply()
    }

    private fun tokenKey(): SecretKey {
        (keyStore.getKey(TOKEN_KEY, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).apply {
            init(
                KeyGenParameterSpec.Builder(TOKEN_KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
        }.generateKey()
    }

    // ---- Llave de firma para confirmaciones con biometría ----

    /** Llave pública (SPKI DER, base64) que se registra en el orquestador al iniciar sesión. */
    fun confirmPublicKeySpki(): String {
        if (!keyStore.containsAlias(SIGNING_KEY)) generateSigningKey()
        val publicKey = keyStore.getCertificate(SIGNING_KEY).publicKey
        return Base64.encodeToString(publicKey.encoded, Base64.NO_WRAP)
    }

    /**
     * Signature lista para usarse con BiometricPrompt.CryptoObject. Si la llave
     * se invalidó (se agregó otra huella), se regenera; hay que volver a iniciar
     * sesión para registrar la nueva llave pública.
     */
    fun confirmSignature(): Signature {
        if (!keyStore.containsAlias(SIGNING_KEY)) generateSigningKey()
        val key = keyStore.getKey(SIGNING_KEY, null) as PrivateKey
        return Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
    }

    fun resetSigningKey() {
        if (keyStore.containsAlias(SIGNING_KEY)) keyStore.deleteEntry(SIGNING_KEY)
    }

    private fun generateSigningKey() {
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE).apply {
            initialize(
                KeyGenParameterSpec.Builder(SIGNING_KEY, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(true)
                    // 0 = cada firma exige biometría fuerte en ese momento.
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                    .setInvalidatedByBiometricEnrollment(true)
                    .build(),
            )
        }.generateKeyPair()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TOKEN_KEY = "assistant_session_token_key"
        private const val SIGNING_KEY = "assistant_confirm_signing_key"
        private const val AES_MODE = "AES/GCM/NoPadding"
        private const val GCM_IV_BYTES = 12
        private const val PREF_TOKEN = "session_token"
    }
}
