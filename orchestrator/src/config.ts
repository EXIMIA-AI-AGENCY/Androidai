import { z } from "zod";

/**
 * Toda la configuración sale de variables de entorno. Las llaves de API viven
 * solo aquí (en el orquestador); el teléfono nunca las recibe.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  // Claude
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  CLAUDE_MODEL: z.string().default("claude-opus-5-5"),
  CLAUDE_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  CLAUDE_MAX_TOKENS: z.coerce.number().int().positive().default(16000),
  /** Desactiva el fallback del lado del servidor si tu plataforma no lo soporta. */
  CLAUDE_SERVER_FALLBACK: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  ASSISTANT_TIMEZONE: z.string().default("America/Puerto_Rico"),
  ASSISTANT_COUNTRY: z.string().length(2).default("PR"),
  ASSISTANT_CITY: z.string().default("San Juan"),

  // STT (proveedor intercambiable)
  STT_PROVIDER: z.enum(["deepgram", "mock"]).default("deepgram"),
  STT_LANGUAGE: z.string().default("es"),
  DEEPGRAM_API_KEY: z.string().optional(),
  DEEPGRAM_MODEL: z.string().default("nova-3"),

  // TTS (ElevenLabs)
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().optional(),
  ELEVENLABS_MODEL_ID: z.string().default("eleven_flash_v2_5"),

  // Base de datos (Neon). Sin DATABASE_URL se usa almacenamiento en memoria.
  DATABASE_URL: z.string().optional(),

  // Autenticación
  /** Secreto HMAC para firmar los tokens de sesión (32+ caracteres). */
  SESSION_SECRET: z.string().min(32).optional(),
  SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 12),
  /** Código de un solo uso para registrar la primera passkey del dueño. */
  ENROLLMENT_CODE: z.string().min(8).optional(),
  /** Dominio del Relying Party de WebAuthn (sin esquema), p. ej. asistente.eximia.agency */
  WEBAUTHN_RP_ID: z.string().default("localhost"),
  WEBAUTHN_RP_NAME: z.string().default("Asistente EXIMIA"),
  /** Orígenes aceptados, separados por coma. Incluye android:apk-key-hash:<hash>. */
  WEBAUTHN_ORIGINS: z.string().default("http://localhost:8080"),
  /** Para /.well-known/assetlinks.json (requisito de passkeys en Android). */
  ANDROID_PACKAGE_NAME: z.string().default("agency.eximia.assistant"),
  ANDROID_CERT_SHA256: z.string().optional(),
  /** Solo desarrollo: token fijo que salta la passkey. Ignorado en producción. */
  DEV_AUTH_TOKEN: z.string().min(16).optional(),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  webauthnOrigins: string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuración inválida: ${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === "production") {
    const missing = (["ANTHROPIC_API_KEY", "SESSION_SECRET", "DATABASE_URL"] as const).filter((k) => !cfg[k]);
    if (missing.length) throw new Error(`Faltan variables en producción: ${missing.join(", ")}`);
  }
  return {
    ...cfg,
    DEV_AUTH_TOKEN: cfg.NODE_ENV === "production" ? undefined : cfg.DEV_AUTH_TOKEN,
    webauthnOrigins: cfg.WEBAUTHN_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
  };
}
