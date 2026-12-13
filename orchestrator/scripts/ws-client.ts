import "dotenv/config";
import readline from "node:readline";
import WebSocket from "ws";

/**
 * Cliente de prueba por terminal: escribe y Claude contesta por el mismo
 * WebSocket que usa la app. Uso:
 *   DEV_AUTH_TOKEN=... npm run ws-client [-- ws://localhost:8080/ws]
 */
const url = process.argv[2] ?? `ws://localhost:${process.env.PORT ?? 8080}/ws`;
const token = process.env.DEV_AUTH_TOKEN;
if (!token) throw new Error("Define DEV_AUTH_TOKEN en .env");

const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let audioBytes = 0;

ws.on("open", () => ws.send(JSON.stringify({ type: "hello" })));
ws.on("message", (data, binary) => {
  if (binary) {
    audioBytes += (data as Buffer).length;
    return;
  }
  const m = JSON.parse(data.toString());
  switch (m.type) {
    case "ready":
      console.log(`conversación ${m.conversationId}. Escribe y presiona Enter.`);
      rl.prompt();
      break;
    case "assistant_text":
      process.stdout.write(m.delta);
      break;
    case "tool_status":
      process.stdout.write(`\n[${m.name} ${m.phase}]\n`);
      break;
    case "confirm_request":
      rl.question(`\n¿Confirmar "${m.summary}"? (s/n) `, (a) =>
        ws.send(JSON.stringify({ type: "confirm_response", id: m.id, approved: a.trim().toLowerCase() === "s" })),
      );
      break;
    case "turn_end":
      console.log(`\n(${m.stopReason}; audio recibido: ${audioBytes} bytes)`);
      audioBytes = 0;
      rl.prompt();
      break;
    case "error":
      console.error(`\nerror: ${m.message}`);
      break;
  }
});
ws.on("close", (code) => {
  console.log(`conexión cerrada (${code})`);
  process.exit(0);
});
rl.on("line", (line) => {
  const text = line.trim();
  if (text) ws.send(JSON.stringify({ type: "text", text }));
});
