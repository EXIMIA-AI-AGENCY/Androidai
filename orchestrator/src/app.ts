import Anthropic from "@anthropic-ai/sdk";
import { AuthService } from "./auth/auth.js";
import { AnthropicStreamer, ClaudeLoop, type ClaudeStreamer } from "./claude/loop.js";
import { buildSystemPrompt } from "./claude/systemPrompt.js";
import type { AppConfig } from "./config.js";
import { NeonStore } from "./db/neonStore.js";
import { MemoryStore, type Store } from "./db/store.js";
import type { Logger } from "./logger.js";
import { createServer } from "./server/server.js";
import { VoiceSession } from "./session/voiceSession.js";
import { DeepgramSttProvider } from "./speech/stt/deepgram.js";
import { MockSttProvider } from "./speech/stt/mock.js";
import type { SttProvider } from "./speech/stt/types.js";
import { ElevenLabsTtsProvider } from "./speech/tts/elevenlabs.js";
import { SilentTtsProvider } from "./speech/tts/silent.js";
import type { TtsProvider } from "./speech/tts/types.js";
import { CoreToolProvider } from "./tools/providers/core.js";
import { ToolRegistry } from "./tools/registry.js";
import { serverTools } from "./tools/serverTools.js";

export interface AppOverrides {
  store?: Store;
  streamer?: ClaudeStreamer;
  stt?: SttProvider;
  tts?: TtsProvider;
}

/** Arma todas las piezas a partir de la configuración. Las pruebas reemplazan las externas. */
export function buildApp(cfg: AppConfig, logger: Logger, overrides: AppOverrides = {}) {
  const store = overrides.store ?? (cfg.DATABASE_URL ? new NeonStore(cfg.DATABASE_URL) : new MemoryStore());
  if (!cfg.DATABASE_URL && !overrides.store) logger.warn("Sin DATABASE_URL: se usa almacenamiento en memoria");

  const registry = new ToolRegistry({ store }).addProvider(new CoreToolProvider(cfg.ASSISTANT_TIMEZONE));
  // Fase 2+: registry.addProvider(new PhoneToolProvider(...)), McpToolProvider, DelegationToolProvider.

  const streamer =
    overrides.streamer ?? new AnthropicStreamer(new Anthropic(cfg.ANTHROPIC_API_KEY ? { apiKey: cfg.ANTHROPIC_API_KEY } : {}));

  const loop = new ClaudeLoop({
    streamer,
    registry,
    systemPrompt: buildSystemPrompt(),
    model: cfg.CLAUDE_MODEL,
    effort: cfg.CLAUDE_EFFORT,
    maxTokens: cfg.CLAUDE_MAX_TOKENS,
    serverTools: serverTools({
      country: cfg.ASSISTANT_COUNTRY,
      city: cfg.ASSISTANT_CITY,
      timezone: cfg.ASSISTANT_TIMEZONE,
    }),
    serverFallback: cfg.CLAUDE_SERVER_FALLBACK,
  });

  const stt = overrides.stt ?? createStt(cfg, logger);
  const tts = overrides.tts ?? createTts(cfg, logger);

  const auth = new AuthService({
    store,
    rpId: cfg.WEBAUTHN_RP_ID,
    rpName: cfg.WEBAUTHN_RP_NAME,
    origins: cfg.webauthnOrigins,
    sessionSecret: cfg.SESSION_SECRET,
    sessionTtlSeconds: cfg.SESSION_TTL_SECONDS,
    enrollmentCode: cfg.ENROLLMENT_CODE,
    devAuthToken: cfg.DEV_AUTH_TOKEN,
  });

  const server = createServer({
    auth,
    logger,
    assetLinks: { packageName: cfg.ANDROID_PACKAGE_NAME, certSha256: cfg.ANDROID_CERT_SHA256 },
    createSession: (io) =>
      new VoiceSession({
        store,
        loop,
        stt,
        tts,
        sttLanguage: cfg.STT_LANGUAGE,
        logger,
        verifyBiometric: (id, sig) => auth.verifyBiometricSignature(id, sig),
        ...io,
      }),
  });

  return { server, store, registry, loop, auth };
}

function createStt(cfg: AppConfig, logger: Logger): SttProvider {
  if (cfg.STT_PROVIDER === "deepgram") {
    if (cfg.DEEPGRAM_API_KEY) return new DeepgramSttProvider(cfg.DEEPGRAM_API_KEY, cfg.DEEPGRAM_MODEL);
    logger.warn("STT_PROVIDER=deepgram sin DEEPGRAM_API_KEY: se usa el STT de prueba");
  }
  return new MockSttProvider();
}

function createTts(cfg: AppConfig, logger: Logger): TtsProvider {
  if (cfg.ELEVENLABS_API_KEY && cfg.ELEVENLABS_VOICE_ID) {
    return new ElevenLabsTtsProvider({
      apiKey: cfg.ELEVENLABS_API_KEY,
      voiceId: cfg.ELEVENLABS_VOICE_ID,
      modelId: cfg.ELEVENLABS_MODEL_ID,
    });
  }
  logger.warn("Sin ELEVENLABS_API_KEY/ELEVENLABS_VOICE_ID: respuestas solo en texto");
  return new SilentTtsProvider();
}
