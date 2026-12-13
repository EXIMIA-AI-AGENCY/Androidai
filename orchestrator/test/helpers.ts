import type Anthropic from "@anthropic-ai/sdk";
import type { ClaudeStreamer } from "../src/claude/loop.js";

type Message = Anthropic.Beta.BetaMessage;
type Params = Parameters<ClaudeStreamer["stream"]>[0];
type Opts = Parameters<ClaudeStreamer["stream"]>[1];

export type Step = (params: Params, opts: Opts) => Promise<Message> | Message;

/** Streamer falso: cada llamada a la API consume el siguiente paso del guion. */
export class ScriptedStreamer implements ClaudeStreamer {
  readonly calls: Params[] = [];
  constructor(private readonly steps: Step[]) {}

  async stream(params: Params, opts: Opts): Promise<Message> {
    this.calls.push(structuredClone(params));
    const step = this.steps.shift();
    if (!step) throw new Error("El guion se quedó sin pasos");
    return step(params, opts);
  }
}

export function message(
  content: Anthropic.Beta.BetaContentBlock[],
  stop_reason: Message["stop_reason"],
): Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  } as unknown as Message;
}

export const text = (t: string) => ({ type: "text", text: t, citations: null }) as Anthropic.Beta.BetaTextBlock;
export const toolUse = (id: string, name: string, input: unknown) =>
  ({ type: "tool_use", id, name, input }) as Anthropic.Beta.BetaToolUseBlock;

/** Paso que "dice" el texto por streaming antes de devolver el mensaje. */
export const say =
  (t: string, stop: Message["stop_reason"] = "end_turn"): Step =>
  (_p, opts) => {
    for (const piece of t.match(/.{1,7}/gsu) ?? []) opts.onText(piece);
    return message([text(t)], stop);
  };

/** Paso que se queda colgado hasta que lo aborten (simula a Claude hablando largo). */
export const hangUntilAbort =
  (partial: string): Step =>
  (_p, opts) =>
    new Promise((_resolve, reject) => {
      opts.onText(partial);
      opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });

export const tick = () => new Promise((r) => setTimeout(r, 0));
