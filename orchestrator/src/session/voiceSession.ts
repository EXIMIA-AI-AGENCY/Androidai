import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { ClaudeLoop } from "../claude/loop.js";
import type { Store, StoredMessage } from "../db/store.js";
import type { Logger } from "../logger.js";
import { SentenceChunker } from "../speech/normalize.js";
import type { SttProvider, SttStream } from "../speech/stt/types.js";
import type { TtsProvider, TtsStream } from "../speech/tts/types.js";
import { PermissionLevel, type ConfirmationDecision, type ConfirmationRequest } from "../tools/types.js";
import type { AssistantState, ClientMessage, ServerMessage } from "./protocol.js";
import { parseYesNo } from "./yesNo.js";

export interface VoiceSessionDeps {
  store: Store;
  loop: ClaudeLoop;
  stt: SttProvider;
  tts: TtsProvider;
  sttLanguage: string;
  logger: Logger;
  /** Verifica la firma biométrica del dispositivo sobre "confirm:<id>". */
  verifyBiometric(confirmId: string, signatureB64: string): Promise<boolean>;
  sendJson(msg: ServerMessage): void;
  sendAudio(pcm: Buffer): void;
  confirmTimeoutMs?: number;
}

interface ActiveTurn {
  abort: AbortController;
  tts?: TtsStream;
  chunker?: SentenceChunker;
  done: Promise<void>;
}

interface PendingConfirm {
  level: ConfirmationRequest["level"];
  resolve(decision: ConfirmationDecision): void;
}

/**
 * Una sesión de voz por conexión WebSocket. Guarda el estado del lado del
 * servidor (conversación e historial), así que si la app se reconecta con el
 * mismo `conversationId` la conversación sigue donde iba.
 */
export class VoiceSession {
  private conversationId: string | null = null;
  private history: Anthropic.Beta.BetaMessageParam[] = [];
  private stt: SttStream | null = null;
  private turn: ActiveTurn | null = null;
  private readonly pending = new Map<string, PendingConfirm>();
  private state: AssistantState = "idle";

  constructor(private readonly deps: VoiceSessionDeps) {}

  async handleMessage(msg: ClientMessage): Promise<void> {
    switch (msg.type) {
      case "hello":
        return this.hello(msg.conversationId);
      case "ping":
        return this.deps.sendJson({ type: "pong" });
      case "audio_start":
        return this.startListening(msg.sampleRate);
      case "audio_end":
        return this.stopListening();
      case "text":
        return this.handleUtterance(msg.text);
      case "interrupt":
        return this.interrupt();
      case "confirm_response":
        return this.resolveConfirm(msg.id, msg.approved, msg.signature);
    }
  }

  handleAudio(pcm: Buffer): void {
    this.stt?.write(pcm);
  }

  /** La conexión se cerró: se cancela todo lo que corre. */
  async close(): Promise<void> {
    this.stt?.abort();
    this.stt = null;
    await this.interrupt({ notify: false });
  }

  private async hello(requested?: string) {
    const { store } = this.deps;
    if (requested && (await store.conversationExists(requested))) {
      this.conversationId = requested;
      this.history = (await store.loadMessages(requested)) as Anthropic.Beta.BetaMessageParam[];
    } else {
      this.conversationId = await store.createConversation();
      this.history = [];
    }
    this.deps.sendJson({ type: "ready", conversationId: this.conversationId, ttsSampleRate: this.deps.tts.sampleRate });
    this.setState("idle");
  }

  private requireConversation(): string {
    if (!this.conversationId) throw new Error("Falta el mensaje hello");
    return this.conversationId;
  }

  private async startListening(sampleRate: number) {
    this.requireConversation();
    // Barge-in: si estaba hablando o pensando, se calla y escucha. Si espera una
    // confirmación, no se cancela: lo que diga puede ser la respuesta.
    if (this.pending.size === 0) await this.interrupt();
    this.stt?.abort();
    this.stt = await this.deps.stt.open(
      { sampleRate, language: this.deps.sttLanguage },
      {
        onPartial: (text) => this.deps.sendJson({ type: "transcript", text, final: false }),
        onFinal: () => {},
        onError: (err) => this.deps.logger.warn("stt error", { err: err.message }),
      },
    );
    this.setState("listening");
  }

  private async stopListening() {
    const stt = this.stt;
    this.stt = null;
    if (!stt) return;
    const text = await stt.finish();
    this.deps.sendJson({ type: "transcript", text, final: true });
    if (!text.trim()) {
      this.setState(this.turn ? "thinking" : "idle");
      return;
    }
    await this.handleUtterance(text);
  }

  /**
   * Lo que dijo o escribió el usuario. Con una confirmación pendiente, "sí"/"no"
   * la resuelven (salvo biometría, que exige huella o cara); cualquier otra cosa
   * la niega y abre un turno nuevo con la instrucción nueva.
   */
  private async handleUtterance(text: string) {
    const pending = [...this.pending.values()][0];
    if (pending) {
      const answer = parseYesNo(text);
      if (answer === "yes" && pending.level === PermissionLevel.Confirm) {
        this.setState("thinking");
        return pending.resolve({ approved: true, biometricVerified: false });
      }
      if (answer === "yes") {
        // Biometría: el "sí" hablado no basta; la app muestra el lector de huella.
        this.turn?.tts?.speak("Confírmalo con tu huella o tu cara.");
        this.setState("thinking");
        return;
      }
      if (answer === "no") {
        this.setState("thinking");
        return pending.resolve({ approved: false, biometricVerified: false });
      }
    }
    await this.interrupt();
    await this.startTurn(text);
  }

  /** Cancela el turno en curso (Claude, herramientas y voz) y espera a que se asiente. */
  async interrupt(opts: { notify?: boolean } = {}): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    turn.abort.abort();
    turn.tts?.abort();
    turn.chunker?.reset();
    for (const [id, p] of this.pending) {
      p.resolve({ approved: false, biometricVerified: false });
      this.pending.delete(id);
    }
    if (opts.notify !== false) this.deps.sendJson({ type: "tts_stop" });
    await turn.done;
  }

  private async startTurn(userText: string) {
    const conversationId = this.requireConversation();
    const abort = new AbortController();
    const turn: ActiveTurn = { abort, done: Promise.resolve() };
    this.turn = turn;
    turn.done = this.runTurn(turn, conversationId, userText).finally(() => {
      if (this.turn === turn) {
        this.turn = null;
        if (this.state !== "listening") this.setState("idle");
      }
    });
    // No se espera aquí: la conexión sigue recibiendo mensajes (barge-in, confirmaciones).
  }

  private async runTurn(turn: ActiveTurn, conversationId: string, userText: string) {
    const { deps } = this;
    this.setState("thinking");
    let speaking = false;

    try {
      turn.tts = await deps.tts.open({
        onAudio: (pcm) => {
          if (turn.abort.signal.aborted) return;
          if (!speaking) {
            speaking = true;
            deps.sendJson({ type: "tts_start" });
            this.setState("speaking");
          }
          deps.sendAudio(pcm);
        },
        onError: (err) => deps.logger.warn("tts error", { err: err.message }),
      });
    } catch (err) {
      deps.logger.warn("no se pudo abrir el TTS; se responde solo en texto", { err: String(err) });
    }
    turn.chunker = new SentenceChunker((sentence) => turn.tts?.speak(sentence));

    let result;
    try {
      result = await deps.loop.runTurn(
        this.history,
        userText,
        { conversationId, signal: turn.abort.signal },
        {
          onTextDelta: (delta) => {
            if (turn.abort.signal.aborted) return;
            deps.sendJson({ type: "assistant_text", delta });
            turn.chunker?.push(delta);
          },
          onToolStatus: (e) => deps.sendJson({ type: "tool_status", ...e }),
          confirm: (req, signal) => this.requestConfirmation(turn, req, signal),
        },
      );
    } catch (err) {
      deps.logger.error("falló el turno de Claude", { err: err instanceof Error ? err.message : String(err) });
      turn.tts?.abort();
      deps.sendJson({ type: "error", message: "No pude completar la respuesta. Intenta otra vez.", recoverable: true });
      deps.sendJson({ type: "turn_end", stopReason: "error" });
      return;
    }

    // Se guarda siempre (también si hubo interrupción) para que el historial quede coherente.
    this.history.push(...result.newMessages);
    await deps.store.appendMessages(conversationId, result.newMessages as StoredMessage[]).catch((err) =>
      deps.logger.error("no se pudo guardar el historial", { err: String(err) }),
    );

    if (!turn.abort.signal.aborted) {
      turn.chunker.flush();
      await turn.tts?.finish();
      if (speaking) deps.sendJson({ type: "tts_end" });
    }
    deps.sendJson({ type: "turn_end", stopReason: result.stopReason ?? "end_turn" });
  }

  private requestConfirmation(
    turn: ActiveTurn,
    req: ConfirmationRequest,
    signal: AbortSignal,
  ): Promise<ConfirmationDecision> {
    const id = randomUUID();
    const level = req.level === PermissionLevel.ConfirmBiometric ? "confirm_biometric" : "confirm";
    // Lo que va a hacer se dice en voz alta además de mostrarse en pantalla.
    turn.chunker?.flush();
    turn.tts?.speak(`${req.summary}. ¿Lo confirmas?`);
    this.deps.sendJson({ type: "confirm_request", id, tool: req.toolName, summary: req.summary, level });

    return new Promise<ConfirmationDecision>((resolve) => {
      const deny = () => finish({ approved: false, biometricVerified: false });
      const timer = setTimeout(deny, this.deps.confirmTimeoutMs ?? 60_000);
      const finish = (d: ConfirmationDecision) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", deny);
        this.pending.delete(id);
        resolve(d);
      };
      signal.addEventListener("abort", deny, { once: true });
      this.pending.set(id, { level: req.level, resolve: finish });
    });
  }

  private async resolveConfirm(id: string, approved: boolean, signature?: string) {
    const p = this.pending.get(id);
    if (!p) return;
    let biometricVerified = false;
    if (approved && p.level === PermissionLevel.ConfirmBiometric) {
      biometricVerified = signature ? await this.deps.verifyBiometric(id, signature) : false;
    }
    p.resolve({ approved, biometricVerified });
  }

  private setState(state: AssistantState) {
    if (this.state === state) return;
    this.state = state;
    this.deps.sendJson({ type: "state", state });
  }
}
