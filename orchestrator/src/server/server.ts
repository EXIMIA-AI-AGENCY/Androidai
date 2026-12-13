import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { AuthError, type AuthService } from "../auth/auth.js";
import type { Logger } from "../logger.js";
import { ClientMessage, type ServerMessage } from "../session/protocol.js";
import type { VoiceSession, VoiceSessionDeps } from "../session/voiceSession.js";

export interface ServerDeps {
  auth: AuthService;
  logger: Logger;
  assetLinks: { packageName: string; certSha256?: string };
  /** Crea una sesión de voz conectada a este socket. */
  createSession(io: Pick<VoiceSessionDeps, "sendJson" | "sendAudio">): VoiceSession;
}

const MAX_BODY = 256 * 1024;
const MAX_AUDIO_FRAME = 64 * 1024;

export function createServer(deps: ServerDeps): http.Server {
  const { auth, logger } = deps;

  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof AuthError) return json(res, err.status, { error: err.message });
      logger.error("error http", { err: err instanceof Error ? err.message : String(err), path: req.url });
      json(res, 500, { error: "Error interno" });
    }
  });

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = `${req.method} ${url.pathname}`;
    switch (key) {
      case "GET /health":
        return json(res, 200, { ok: true });
      case "GET /.well-known/assetlinks.json":
        // Android exige este archivo en el dominio del RP para usar passkeys desde la app.
        return json(res, 200, [
          {
            relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
            target: {
              namespace: "android_app",
              package_name: deps.assetLinks.packageName,
              sha256_cert_fingerprints: deps.assetLinks.certSha256 ? [deps.assetLinks.certSha256] : [],
            },
          },
        ]);
      case "POST /auth/register/options": {
        const code = header(req, "x-enrollment-code");
        return json(res, 200, await auth.registrationOptions(code, bearer(req)));
      }
      case "POST /auth/register/verify": {
        const body = await readJson(req);
        return json(res, 200, await auth.verifyRegistration(String(body.flowId), body.response));
      }
      case "POST /auth/login/options":
        return json(res, 200, await auth.loginOptions());
      case "POST /auth/login/verify": {
        const body = await readJson(req);
        return json(res, 200, await auth.verifyLogin(String(body.flowId), body.response, body.device));
      }
      default:
        return json(res, 404, { error: "No encontrado" });
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_AUDIO_FRAME });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    try {
      await auth.verifySessionToken(bearer(req));
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket) {
    const send = (msg: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };
    const session = deps.createSession({
      sendJson: send,
      sendAudio: (pcm) => {
        if (ws.readyState === ws.OPEN) ws.send(pcm, { binary: true });
      },
    });

    // Los mensajes se procesan en orden; el audio va directo para no atrasarse.
    let queue = Promise.resolve();
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        session.handleAudio(Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]));
        return;
      }
      let parsed;
      try {
        parsed = ClientMessage.safeParse(JSON.parse(data.toString()));
      } catch {
        parsed = null;
      }
      if (!parsed?.success) {
        send({ type: "error", message: "Mensaje inválido", recoverable: true });
        return;
      }
      const msg = parsed.data;
      // interrupt y confirm_response no esperan la cola: son justo para cortar lo que corre.
      if (msg.type === "interrupt" || msg.type === "confirm_response") {
        void session.handleMessage(msg).catch((err) => reportError(err));
        return;
      }
      queue = queue.then(() => session.handleMessage(msg)).catch((err) => reportError(err));
    });

    const reportError = (err: unknown) => {
      logger.error("error en sesión", { err: err instanceof Error ? err.message : String(err) });
      send({ type: "error", message: "Algo falló en el servidor.", recoverable: true });
    };

    // Mantener viva la conexión a través de proxies (Railway, móvil).
    const ping = setInterval(() => ws.ping(), 20_000);
    ws.on("close", () => {
      clearInterval(ping);
      void session.close();
    });
  }

  return server;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function bearer(req: IncomingMessage): string | undefined {
  const h = header(req, "authorization");
  return h?.startsWith("Bearer ") ? h.slice(7) : undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new AuthError("Cuerpo demasiado grande", 413);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new AuthError("JSON inválido", 400);
  }
}
