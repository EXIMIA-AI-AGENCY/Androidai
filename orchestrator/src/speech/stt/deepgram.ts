import WebSocket from "ws";
import type { SttEvents, SttProvider, SttStream, SttStreamOptions } from "./types.js";

interface DeepgramResult {
  type: "Results";
  is_final?: boolean;
  speech_final?: boolean;
  channel?: { alternatives?: Array<{ transcript?: string }> };
}

/**
 * STT en streaming con Deepgram (API "listen" en vivo por WebSocket).
 * La llave se queda en el orquestador.
 */
export class DeepgramSttProvider implements SttProvider {
  readonly id = "deepgram";

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl = "wss://api.deepgram.com/v1/listen",
  ) {}

  open(opts: SttStreamOptions, events: SttEvents): Promise<SttStream> {
    const url = new URL(this.baseUrl);
    url.search = new URLSearchParams({
      model: this.model,
      language: opts.language,
      encoding: "linear16",
      sample_rate: String(opts.sampleRate),
      channels: "1",
      interim_results: "true",
      smart_format: "true",
      punctuate: "true",
    }).toString();

    const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` } });
    const finals: string[] = [];
    let closed = false;
    let resolveClosed!: () => void;
    const closedPromise = new Promise<void>((r) => (resolveClosed = r));

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      let msg: DeepgramResult | { type: string };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type !== "Results") return;
      const result = msg as DeepgramResult;
      const text = result.channel?.alternatives?.[0]?.transcript?.trim() ?? "";
      if (!text) return;
      if (result.is_final) {
        finals.push(text);
        events.onFinal(text);
      } else {
        events.onPartial([...finals, text].join(" "));
      }
    });
    ws.on("error", (err) => events.onError(err));
    ws.on("close", () => {
      closed = true;
      resolveClosed();
    });

    return new Promise((resolve, reject) => {
      ws.once("open", () =>
        resolve({
          write(pcm) {
            if (ws.readyState === WebSocket.OPEN) ws.send(pcm);
          },
          async finish() {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "CloseStream" }));
            // Deepgram manda los últimos resultados y cierra; tope por si no cierra.
            await Promise.race([closedPromise, new Promise((r) => setTimeout(r, 3000))]);
            if (!closed) ws.terminate();
            return finals.join(" ").trim();
          },
          abort() {
            ws.terminate();
          },
        }),
      );
      ws.once("unexpected-response", (_req, res) => reject(new Error(`Deepgram respondió ${res.statusCode}`)));
      ws.once("error", reject);
    });
  }
}
