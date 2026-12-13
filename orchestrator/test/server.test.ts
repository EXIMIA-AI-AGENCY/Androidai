import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { silentLogger } from "../src/logger.js";
import { SilentTtsProvider } from "../src/speech/tts/silent.js";
import { say, ScriptedStreamer } from "./helpers.js";

const DEV_TOKEN = "token-de-desarrollo-123456";
let base: string;
let close: () => void;

beforeAll(async () => {
  const cfg = loadConfig({ NODE_ENV: "test", DEV_AUTH_TOKEN: DEV_TOKEN, STT_PROVIDER: "mock" } as NodeJS.ProcessEnv);
  const { server } = buildApp(cfg, silentLogger, {
    streamer: new ScriptedStreamer([say("Hola desde el servidor.")]),
    tts: new SilentTtsProvider(),
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

describe("servidor", () => {
  it("health y assetlinks", async () => {
    expect(await (await fetch(`http://${base}/health`)).json()).toEqual({ ok: true });
    const links = await (await fetch(`http://${base}/.well-known/assetlinks.json`)).json();
    expect(links[0].target.package_name).toBe("agency.eximia.assistant");
  });

  it("registrar una passkey exige el código de enrolamiento", async () => {
    const res = await fetch(`http://${base}/auth/register/options`, { method: "POST" });
    expect(res.status).toBe(403);
  });

  it("rechaza el WebSocket sin token", async () => {
    const ws = new WebSocket(`ws://${base}/ws`);
    const status = await new Promise<number>((resolve) => {
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(101));
    });
    expect(status).toBe(401);
  });

  it("conversación de punta a punta por WebSocket", async () => {
    const ws = new WebSocket(`ws://${base}/ws`, { headers: { Authorization: `Bearer ${DEV_TOKEN}` } });
    const messages: any[] = [];
    const done = new Promise<void>((resolve) =>
      ws.on("message", (data, binary) => {
        if (binary) return;
        const m = JSON.parse(data.toString());
        messages.push(m);
        if (m.type === "ready") ws.send(JSON.stringify({ type: "text", text: "hola" }));
        if (m.type === "turn_end") resolve();
      }),
    );
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello" })));
    await done;
    ws.close();
    const text = messages.filter((m) => m.type === "assistant_text").map((m) => m.delta).join("");
    expect(text).toBe("Hola desde el servidor.");
  });

  it("responde error a mensajes inválidos sin cerrar", async () => {
    const ws = new WebSocket(`ws://${base}/ws`, { headers: { Authorization: `Bearer ${DEV_TOKEN}` } });
    const m = await new Promise<any>((resolve) => {
      ws.on("open", () => ws.send("{nope"));
      ws.on("message", (d) => resolve(JSON.parse(d.toString())));
    });
    expect(m).toMatchObject({ type: "error", recoverable: true });
    ws.close();
  });
});
