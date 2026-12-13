package agency.eximia.assistant.auth

import android.app.Activity
import android.os.Build
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import agency.eximia.assistant.net.Protocol

/**
 * Login con passkey contra el orquestador (WebAuthn) usando Credential Manager.
 * El orquestador sirve /.well-known/assetlinks.json para que Android permita
 * usar passkeys de su dominio desde esta app.
 */
class PasskeyAuthenticator(
    private val baseUrl: String,
    private val keystore: KeystoreManager,
    private val http: OkHttpClient,
) {
    class AuthException(message: String) : Exception(message)

    /** Registra una passkey nueva. La primera vez exige el código de enrolamiento del orquestador. */
    suspend fun register(activity: Activity, enrollmentCode: String?, sessionToken: String?) {
        val start = post("/auth/register/options", buildJsonObject {}, headers = buildMap {
            if (!enrollmentCode.isNullOrBlank()) put("x-enrollment-code", enrollmentCode.trim())
            if (!sessionToken.isNullOrBlank()) put("Authorization", "Bearer $sessionToken")
        })
        val response = CredentialManager.create(activity).createCredential(
            activity,
            CreatePublicKeyCredentialRequest(requestJson = start.getValue("options").toString()),
        ) as CreatePublicKeyCredentialResponse
        post("/auth/register/verify", buildJsonObject {
            put("flowId", start.getValue("flowId").jsonPrimitive.content)
            put("response", Protocol.json.parseToJsonElement(response.registrationResponseJson))
        })
    }

    /** Inicia sesión con la passkey, registra la llave del Keystore y devuelve el token de sesión. */
    suspend fun login(activity: Activity): String {
        val start = post("/auth/login/options", buildJsonObject {})
        val result = CredentialManager.create(activity).getCredential(
            activity,
            GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson = start.getValue("options").toString()))),
        )
        val credential = result.credential as? PublicKeyCredential ?: throw AuthException("La credencial no es una passkey")
        val verified = post("/auth/login/verify", buildJsonObject {
            put("flowId", start.getValue("flowId").jsonPrimitive.content)
            put("response", Protocol.json.parseToJsonElement(credential.authenticationResponseJson))
            put("device", buildJsonObject {
                put("publicKeySpki", keystore.confirmPublicKeySpki())
                put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
            })
        })
        return verified.getValue("token").jsonPrimitive.content
    }

    private suspend fun post(path: String, body: JsonObject, headers: Map<String, String> = emptyMap()): JsonObject =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(baseUrl.trimEnd('/') + path)
                .post(body.toString().toRequestBody("application/json".toMediaType()))
                .apply { headers.forEach { (k, v) -> header(k, v) } }
                .build()
            http.newCall(request).execute().use { res ->
                val text = res.body.string()
                val json = runCatching { Protocol.json.parseToJsonElement(text).jsonObject }.getOrNull()
                if (!res.isSuccessful) {
                    throw AuthException(json?.get("error")?.jsonPrimitive?.content ?: "Error ${res.code}")
                }
                json ?: throw AuthException("Respuesta inválida del servidor")
            }
        }
}
