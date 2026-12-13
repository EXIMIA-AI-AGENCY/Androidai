import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AuthService } from "../src/auth/auth.js";
import { ClaudeLoop } from "../src/claude/loop.js";
import { MemoryStore } from "../src/db/store.js";
import { silentLogger } from "../src/logger.js";
import type { ServerMessage } from "../src/session/protocol.js";
import { VoiceSession } from "../src/session/voiceSession.js";
import { MockSttProvider } from "../src/speech/stt/mock.js";
import type { TtsProvider } from "../src/speech/tts/types.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { PermissionLevel } from "../src/tools/types.js";
import { hangUntilAbort, message, say, ScriptedStreamer, tick, toolUse, type Step } from "./helpers.js";

/** TTS falso: cada frase produce un "audio" con su texto. */
class FakeTts implements TtsProvider {
  readonly id = "fake";
  readonly sampleRate = 16000;
  readonly spoken: string[] = [];
  aborted = 0;
  async open(events: { onAudio(pcm: Buffer): void }) {
    return {
      speak: (t: string) => {
        this.spoken.push(t);
        events.onAudio(Buffer.from(t));
      },
      finish: async () => {},
      abort: () => void this.aborted++,
    };
  }
}

const payTool = vi.fn(async () => ({ content: "pago hecho" }));
const sendTool = vi.fn(async () => ({ content: "mensaje enviado" }));

function setup(steps: Step[], store = new MemoryStore()) {
  const streamer = new ScriptedStreamer(steps);
  const registry = new ToolRegistry({ store }).addProvider({
    id: "test",
    tools: () => [
      {
        name: "pagar",
        description: "paga",
        input: z.object({ monto: z.number() }),
        inputJsonSchema: { type: "object", properties: { monto: { type: "number" } }, required: ["monto"] },
        permission: PermissionLevel.ConfirmBiometric,
        resultTrust: "trusted",
        describeAction: (i: { monto: number }) => `Pagar ${i.monto} dólares`,
        execute: payTool,
      },
      {
        name: "mandar",
        description: "manda un mensaje",
        input: z.object({ texto: z.string() }),
        inputJsonSchema: { type: "object", properties: { texto: { type: "string" } }, required: ["texto"] },
        permission: PermissionLevel.Confirm,
        resultTrust: "trusted",
        describeAction: (i: { texto: string }) => `Mandar "${i.texto}"`,
        execute: sendTool,
      },
    ],
  });
  const loop = new ClaudeLoop({
    streamer,
    registry,
    systemPrompt: "s",
    model: "claude-opus-5-5",
    effort: "medium",
    maxTokens: 1000,
    serverTools: [],
    serverFallback: true,
  });
  const auth = new AuthService({ store, rpId: "localhost", rpName: "t", origins: [], sessionTtlSeconds: 60 });
  const tts = new FakeTts();
  const sent: ServerMessage[] = [];
  const audio: string[] = [];
  const session = new VoiceSession({
    store,
    loop,
    stt: new MockSttProvider(),
    tts,
    sttLanguage: "es",
    logger: silentLogger,
    verifyBiometric: (id, sig) => auth.verifyBiometricSignature(id, sig),
    sendJson: (m) => sent.push(m),
    sendAudio: (pcm) => audio.push(pcm.toString()),
  });
  const waitFor = async (pred: (m: ServerMessage) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const found = sent.find(pred);
      if (found) return found;
      await tick();
    }
    throw new Error(`No llegó el mensaje esperado. Llegaron: ${sent.map((m) => m.type).join(",")}`);
  };
  return { session, sent, audio, tts, store, streamer, waitFor };
}

describe("VoiceSession", () => {
  it("push-to-talk: transcribe, responde en texto y voz, y guarda el historial", async () => {
    const { session, sent, audio, store, waitFor } = setup([say("La IA dice hola. ¿Algo más?")]);
    await session.handleMessage({ type: "hello" });
    const ready = sent[0] as Extract<ServerMessage, { type: "ready" }>;
    expect(ready).toMatchObject({ type: "ready", ttsSampleRate: 16000 });

    await session.handleMessage({ type: "audio_start", sampleRate: 16000 });
    session.handleAudio(Buffer.from("hola "));
    session.handleAudio(Buffer.from("asistente"));
    await session.handleMessage({ type: "audio_end" });
    await waitFor((m) => m.type === "turn_end");

    expect(sent).toContainEqual({ type: "transcript", text: "hola asistente", final: true });
    // La voz recibe el texto normalizado.
    expect(audio).toEqual(["La inteligencia artificial dice hola.", "¿Algo más?"]);
    const types = sent.map((m) => m.type);
    expect(types.indexOf("tts_start")).toBeLessThan(types.indexOf("tts_end"));
    expect(types.filter((t) => t === "state")).toBeTruthy();
    const history = await store.loadMessages(ready.conversationId);
    expect(history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(history[0]!.content).toBe("hola asistente");
  });

  it("barge-in: hablar mientras responde corta la voz y vuelve a escuchar", async () => {
    const { session, sent, tts, store, waitFor } = setup([hangUntilAbort("Había una vez ")]);
    await session.handleMessage({ type: "hello" });
    const { conversationId } = sent[0] as Extract<ServerMessage, { type: "ready" }>;
    await session.handleMessage({ type: "text", text: "cuéntame un cuento largo" });
    await tick();

    await session.handleMessage({ type: "audio_start", sampleRate: 16000 });
    expect(sent).toContainEqual({ type: "tts_stop" });
    expect(tts.aborted).toBe(1);
    await waitFor((m) => m.type === "turn_end");
    expect(sent.at(-1)).toEqual({ type: "state", state: "listening" });
    const history = await store.loadMessages(conversationId);
    expect(history.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("al reconectar con el mismo conversationId la conversación sigue (abrir/cerrar el Fold)", async () => {
    const store = new MemoryStore();
    const first = setup([say("Me llamo Asistente.")], store);
    await first.session.handleMessage({ type: "hello" });
    const { conversationId } = first.sent[0] as Extract<ServerMessage, { type: "ready" }>;
    await first.session.handleMessage({ type: "text", text: "¿cómo te llamas?" });
    await first.waitFor((m) => m.type === "turn_end");
    await first.session.close();

    const second = setup([say("Te dije que Asistente.")], store);
    await second.session.handleMessage({ type: "hello", conversationId });
    expect(second.sent[0]).toMatchObject({ type: "ready", conversationId });
    await second.session.handleMessage({ type: "text", text: "¿qué me dijiste?" });
    await second.waitFor((m) => m.type === "turn_end");
    expect(second.streamer.calls[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  describe("confirmación con biometría", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");

    async function run(signWith: (id: string) => string | undefined) {
      payTool.mockClear();
      const ctx = setup([
        () => message([toolUse("tu_1", "pagar", { monto: 10 })], "tool_use"),
        say("Listo."),
      ]);
      await ctx.store.saveDeviceKey({ publicKeySpki: spki, deviceName: "Fold 8" });
      await ctx.session.handleMessage({ type: "hello" });
      await ctx.session.handleMessage({ type: "text", text: "paga 10" });
      const req = (await ctx.waitFor((m) => m.type === "confirm_request")) as Extract<
        ServerMessage,
        { type: "confirm_request" }
      >;
      expect(req).toMatchObject({ tool: "pagar", level: "confirm_biometric", summary: "Pagar 10 dólares" });
      expect(ctx.tts.spoken).toContain("Pagar 10 dólares. ¿Lo confirmas?");
      await ctx.session.handleMessage({ type: "confirm_response", id: req.id, approved: true, signature: signWith(req.id) });
      await ctx.waitFor((m) => m.type === "turn_end");
      return ctx;
    }

    it("con firma válida del Keystore se ejecuta", async () => {
      await run((id) => sign("sha256", Buffer.from(`confirm:${id}`), privateKey).toString("base64"));
      expect(payTool).toHaveBeenCalledOnce();
    });

    it("sin firma, o firmando otra cosa, no se ejecuta", async () => {
      await run(() => undefined);
      expect(payTool).not.toHaveBeenCalled();
      await run(() => sign("sha256", Buffer.from("confirm:otro"), privateKey).toString("base64"));
      expect(payTool).not.toHaveBeenCalled();
    });
  });

  describe("confirmación por voz", () => {
    async function start(answer: string, next: Step = say("Hecho.")) {
      sendTool.mockClear();
      const ctx = setup([() => message([toolUse("tu_1", "mandar", { texto: "voy en camino" })], "tool_use"), next]);
      await ctx.session.handleMessage({ type: "hello" });
      await ctx.session.handleMessage({ type: "text", text: "dile a Juan que voy en camino" });
      await ctx.waitFor((m) => m.type === "confirm_request");
      // Responde hablando (push-to-talk): no debe cancelar el turno.
      await ctx.session.handleMessage({ type: "audio_start", sampleRate: 16000 });
      expect(ctx.sent).not.toContainEqual({ type: "tts_stop" });
      ctx.session.handleAudio(Buffer.from(answer));
      await ctx.session.handleMessage({ type: "audio_end" });
      await ctx.waitFor((m) => m.type === "turn_end");
      return ctx;
    }

    it("'sí' aprueba", async () => {
      await start("Sí, dale");
      expect(sendTool).toHaveBeenCalledOnce();
    });

    it("'no' niega", async () => {
      await start("no");
      expect(sendTool).not.toHaveBeenCalled();
    });

    it("otra instrucción niega y abre un turno nuevo", async () => {
      // El turno de la confirmación se cancela; el siguiente paso del guion es el turno nuevo.
      const ctx = await start("mejor dime la hora", say("Son las cinco."));
      await ctx.waitFor((m) => m.type === "assistant_text" && m.delta.includes("cinco"));
      expect(sendTool).not.toHaveBeenCalled();
    });
  });
});
