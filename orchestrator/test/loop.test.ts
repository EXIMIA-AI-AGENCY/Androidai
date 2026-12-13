import { describe, expect, it } from "vitest";
import { ClaudeLoop, INTERRUPTED_NOTE, type TurnCallbacks } from "../src/claude/loop.js";
import { MemoryStore } from "../src/db/store.js";
import { CoreToolProvider } from "../src/tools/providers/core.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { serverTools } from "../src/tools/serverTools.js";
import { hangUntilAbort, message, say, ScriptedStreamer, text, toolUse, type Step } from "./helpers.js";

function makeLoop(steps: Step[], serverFallback = true) {
  const streamer = new ScriptedStreamer(steps);
  const registry = new ToolRegistry({ store: new MemoryStore() }).addProvider(new CoreToolProvider("America/Puerto_Rico"));
  const loop = new ClaudeLoop({
    streamer,
    registry,
    systemPrompt: "sistema",
    model: "claude-opus-5-5",
    effort: "medium",
    maxTokens: 16000,
    serverTools: serverTools({ country: "PR", city: "San Juan", timezone: "America/Puerto_Rico" }),
    serverFallback,
  });
  return { loop, streamer };
}

function callbacks() {
  const spoken: string[] = [];
  const tools: string[] = [];
  const cb: TurnCallbacks = {
    onTextDelta: (d) => spoken.push(d),
    onToolStatus: (e) => tools.push(`${e.name}:${e.phase}`),
    confirm: async () => ({ approved: true, biometricVerified: false }),
  };
  return { cb, spoken, tools };
}

const ctx = () => ({ conversationId: "c1", signal: new AbortController().signal });

describe("ClaudeLoop", () => {
  it("arma la petición con el modelo, las herramientas web del servidor y el fallback", () => {
    const { loop } = makeLoop([]);
    const p = loop.buildParams([{ role: "user", content: "hola" }]);
    expect(p.model).toBe("claude-opus-5-5");
    expect(p.thinking).toEqual({ type: "adaptive" });
    expect(p.output_config).toEqual({ effort: "medium" });
    expect(p.tools!.map((t) => ("type" in t && t.type ? t.type : t.name))).toEqual([
      "web_search_20260318",
      "web_fetch_20260318",
      "get_current_time",
    ]);
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(p.fallbacks).toBe("default");
    expect(makeLoop([], false).loop.buildParams([]).fallbacks).toBeUndefined();
  });

  it("respuesta simple: transmite el texto y devuelve usuario + asistente", async () => {
    const { loop } = makeLoop([say("Hola, ¿en qué te ayudo?")]);
    const { cb, spoken } = callbacks();
    const r = await loop.runTurn([], "hola", ctx(), cb);
    expect(spoken.join("")).toBe("Hola, ¿en qué te ayudo?");
    expect(r.stopReason).toBe("end_turn");
    expect(r.newMessages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("ejecuta herramientas propias y vuelve a llamar a Claude con el resultado", async () => {
    const { loop, streamer } = makeLoop([
      () => message([text("Déjame ver."), toolUse("tu_1", "get_current_time", {})], "tool_use"),
      say("Son las tres."),
    ]);
    const { cb, tools } = callbacks();
    const r = await loop.runTurn([], "¿qué hora es?", ctx(), cb);
    expect(tools).toEqual(["get_current_time:start", "get_current_time:end"]);
    expect(r.newMessages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const second = streamer.calls[1]!.messages;
    const toolResult = (second[2]!.content as any[])[0];
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "tu_1", is_error: false });
    expect(toolResult.content).toMatch(/America\/Puerto_Rico/);
  });

  it("pause_turn (búsqueda web larga): reenvía el turno tal cual", async () => {
    const { loop, streamer } = makeLoop([() => message([text("Buscando")], "pause_turn"), say("Listo.")]);
    const { cb } = callbacks();
    const r = await loop.runTurn([], "busca algo", ctx(), cb);
    expect(streamer.calls).toHaveLength(2);
    expect(streamer.calls[1]!.messages.at(-1)!.role).toBe("assistant");
    expect(r.stopReason).toBe("end_turn");
  });

  it("refusal: no ejecuta herramientas y dice algo amable", async () => {
    const { loop } = makeLoop([() => message([toolUse("tu_x", "get_current_time", {})], "refusal")]);
    const { cb, spoken, tools } = callbacks();
    const r = await loop.runTurn([], "algo", ctx(), cb);
    expect(tools).toEqual([]);
    expect(r.stopReason).toBe("refusal");
    expect(spoken.join("")).toMatch(/no lo puedo hacer/);
    expect(r.newMessages.at(-1)).toMatchObject({ role: "assistant" });
  });

  it("interrupción (barge-in): el historial queda coherente y termina en assistant", async () => {
    const { loop } = makeLoop([hangUntilAbort("Te cuento que")]);
    const { cb } = callbacks();
    const abort = new AbortController();
    const p = loop.runTurn([], "cuéntame", { conversationId: "c1", signal: abort.signal }, cb);
    setTimeout(() => abort.abort(), 5);
    const r = await p;
    expect(r.stopReason).toBe("aborted");
    expect(r.newMessages).toEqual([
      { role: "user", content: "cuéntame" },
      { role: "assistant", content: `Te cuento que ${INTERRUPTED_NOTE}` },
    ]);
  });

  it("max_tokens con tool_use truncado: no ejecuta la herramienta", async () => {
    const { loop } = makeLoop([() => message([text("Voy"), toolUse("tu_t", "get_current_time", {})], "max_tokens")]);
    const { cb, tools } = callbacks();
    const r = await loop.runTurn([], "x", ctx(), cb);
    expect(tools).toEqual([]);
    expect(r.newMessages.at(-1)!.content).toEqual([text("Voy")]);
  });
});
