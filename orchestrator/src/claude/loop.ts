import Anthropic from "@anthropic-ai/sdk";
import type { ToolRegistry } from "../tools/registry.js";
import type { Confirmer } from "../tools/types.js";

type MessageParam = Anthropic.Beta.BetaMessageParam;
type Message = Anthropic.Beta.BetaMessage;
type StreamParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

/** Lo mínimo que el loop necesita de la API: un mensaje en streaming. Permite probar sin red. */
export interface ClaudeStreamer {
  stream(
    params: StreamParams,
    opts: {
      signal: AbortSignal;
      onText: (delta: string) => void;
      onServerToolStart: (name: string) => void;
    },
  ): Promise<Message>;
}

export class AnthropicStreamer implements ClaudeStreamer {
  constructor(private readonly client: Anthropic) {}

  async stream(
    params: StreamParams,
    opts: { signal: AbortSignal; onText: (d: string) => void; onServerToolStart: (n: string) => void },
  ): Promise<Message> {
    const stream = this.client.beta.messages.stream(params, { signal: opts.signal });
    stream.on("text", (delta) => opts.onText(delta));
    stream.on("streamEvent", (event) => {
      if (event.type === "content_block_start" && event.content_block.type === "server_tool_use") {
        opts.onServerToolStart(event.content_block.name);
      }
    });
    return stream.finalMessage();
  }
}

export interface ClaudeLoopOptions {
  streamer: ClaudeStreamer;
  registry: ToolRegistry;
  systemPrompt: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens: number;
  serverTools: Anthropic.Beta.BetaToolUnion[];
  /** Fallback del lado del servidor ante un `refusal`. */
  serverFallback: boolean;
  /** Tope de vueltas (llamadas a la API) por turno del usuario. */
  maxIterations?: number;
}

export interface TurnCallbacks {
  /** Texto de la respuesta conforme llega: va al TTS. */
  onTextDelta(delta: string): void;
  onToolStatus(event: { name: string; phase: "start" | "end"; isError?: boolean }): void;
  confirm: Confirmer;
}

export interface TurnResult {
  /** Mensajes a agregar al historial (incluye el del usuario). Siempre termina en `assistant`. */
  newMessages: MessageParam[];
  stopReason: Message["stop_reason"] | "aborted" | "iteration_limit";
  /** Todo el texto que se dijo en el turno. */
  text: string;
}

export const INTERRUPTED_NOTE = "(El usuario me interrumpió antes de que terminara.)";
const REFUSAL_TEXT = "Eso no lo puedo hacer. ¿Te ayudo con otra cosa?";

/**
 * El loop de Claude. No sabe qué herramientas existen ni cómo se ejecutan:
 * todo pasa por `ToolRegistry`, que es donde se agregan las fases 2 a 4.
 */
export class ClaudeLoop {
  private readonly maxIterations: number;

  constructor(private readonly opts: ClaudeLoopOptions) {
    this.maxIterations = opts.maxIterations ?? 12;
  }

  buildParams(messages: MessageParam[]): StreamParams {
    const { opts } = this;
    const params: StreamParams = {
      model: opts.model,
      max_tokens: opts.maxTokens,
      system: opts.systemPrompt,
      messages,
      tools: [...opts.serverTools, ...opts.registry.apiTools()],
      thinking: { type: "adaptive" },
      output_config: { effort: opts.effort },
      cache_control: { type: "ephemeral" },
    };
    if (opts.serverFallback) {
      params.betas = ["server-side-fallback-2026-07-01"];
      params.fallbacks = "default";
    }
    return params;
  }

  async runTurn(
    history: MessageParam[],
    userText: string,
    ctx: { conversationId: string; signal: AbortSignal },
    cb: TurnCallbacks,
  ): Promise<TurnResult> {
    const userMessage: MessageParam = { role: "user", content: userText };
    // `committed` solo recibe intercambios completos, para que el historial nunca
    // quede con un tool_use sin su tool_result.
    const committed: MessageParam[] = [userMessage];
    let spoken = "";
    let jsonRetries = 0;

    const onText = (delta: string) => {
      spoken += delta;
      cb.onTextDelta(delta);
    };

    const finish = (stopReason: TurnResult["stopReason"], closingText?: string): TurnResult => {
      const last = committed.at(-1);
      if (last?.role !== "assistant") {
        const text = closingText ?? (spoken.trim() || INTERRUPTED_NOTE);
        committed.push({ role: "assistant", content: text });
      }
      return { newMessages: committed, stopReason, text: spoken };
    };

    for (let i = 0; i < this.maxIterations; i++) {
      if (ctx.signal.aborted) return finish("aborted", interruptedText(spoken));

      let message: Message;
      try {
        message = await this.opts.streamer.stream(this.buildParams([...history, ...committed]), {
          signal: ctx.signal,
          onText,
          onServerToolStart: (name) => cb.onToolStatus({ name, phase: "start" }),
        });
        jsonRetries = 0;
      } catch (err) {
        if (ctx.signal.aborted || err instanceof Anthropic.APIUserAbortError) {
          return finish("aborted", interruptedText(spoken));
        }
        // Con eager_input_streaming, un input de herramienta ilegible (o una conexión
        // cortada) llega como error que no es APIError: se reintenta la vuelta.
        if (!(err instanceof Anthropic.APIError) && jsonRetries++ < 2) continue;
        throw err;
      }

      switch (message.stop_reason) {
        case "end_turn":
        case "stop_sequence":
          committed.push({ role: "assistant", content: message.content });
          return { newMessages: committed, stopReason: message.stop_reason, text: spoken };

        case "refusal": {
          // Toda la cadena de fallback se negó. No se ejecuta ninguna herramienta.
          if (!spoken.trim()) onText(REFUSAL_TEXT);
          return finish("refusal", spoken.trim() || REFUSAL_TEXT);
        }

        case "pause_turn":
          // Una herramienta del servidor (búsqueda web) pausó el turno: se reenvía tal cual.
          committed.push({ role: "assistant", content: message.content });
          continue;

        case "max_tokens":
          // Puede haber un tool_use truncado: no se ejecuta.
          committed.push({ role: "assistant", content: message.content.filter((b) => b.type !== "tool_use") });
          if (committed.at(-1)?.role === "assistant" && (committed.at(-1)!.content as unknown[]).length === 0) {
            committed.pop();
          }
          return finish("max_tokens");

        case "tool_use": {
          const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
          if (toolUses.length === 0) {
            committed.push({ role: "assistant", content: message.content });
            return { newMessages: committed, stopReason: "end_turn", text: spoken };
          }
          const results = await Promise.all(
            toolUses.map(async (tu): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
              cb.onToolStatus({ name: tu.name, phase: "start" });
              const r = await this.opts.registry.execute(tu.name, tu.input, ctx, cb.confirm);
              cb.onToolStatus({ name: tu.name, phase: "end", isError: r.isError });
              return { type: "tool_result", tool_use_id: tu.id, content: r.content, is_error: r.isError ?? false };
            }),
          );
          if (ctx.signal.aborted) return finish("aborted", interruptedText(spoken));
          committed.push({ role: "assistant", content: message.content });
          committed.push({ role: "user", content: results });
          continue;
        }

        default:
          committed.push({ role: "assistant", content: message.content });
          return { newMessages: committed, stopReason: message.stop_reason, text: spoken };
      }
    }
    return finish("iteration_limit", spoken.trim() || "Me tomó demasiados pasos. ¿Lo intentamos de otra forma?");
  }
}

function interruptedText(spoken: string): string {
  return spoken.trim() ? `${spoken.trim()} ${INTERRUPTED_NOTE}` : INTERRUPTED_NOTE;
}
