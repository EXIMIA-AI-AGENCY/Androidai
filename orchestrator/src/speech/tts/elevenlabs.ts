import WebSocket from "ws";
import type { TtsEvents, TtsProvider, TtsStream } from "./types.js";

export interface ElevenLabsOptions {
  apiKey: string;
  /** Voz fija del asistente (ELEVENLABS_VOICE_ID). */
  voiceId: string;
  /** Modelo de baja latencia, p. ej. eleven_flash_v2_5. */
  modelId: string;
  baseUrl?: string;
}

/**
 * TTS en streaming con el WebSocket "stream-input" de ElevenLabs. El texto
 * entra por frases mientras Claude sigue generando y el audio sale en PCM
 * 16 kHz, que la app reproduce directo con AudioTrack.
 */
export class ElevenLabsTtsProvider implements TtsProvider {
  readonly id = "elevenlabs";
  readonly sampleRate = 16000;

  constructor(private readonly opts: ElevenLabsOptions) {}

  open(events: TtsEvents): Promise<TtsStream> {
    const base = this.opts.baseUrl ?? "wss://api.elevenlabs.io";
    const url = new URL(`/v1/text-to-speech/${encodeURIComponent(this.opts.voiceId)}/stream-input`, base);
    url.search = new URLSearchParams({
      model_id: this.opts.modelId,
      output_format: `pcm_${this.sampleRate}`,
      inactivity_timeout: "60",
    }).toString();

    const ws = new WebSocket(url, { headers: { "xi-api-key": this.opts.apiKey } });
    let aborted = false;
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));

    ws.on("message", (data) => {
      if (aborted) return;
      let msg: { audio?: string | null; isFinal?: boolean; error?: string; message?: string };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.audio) events.onAudio(Buffer.from(msg.audio, "base64"));
      if (msg.error) events.onError(new Error(`ElevenLabs: ${msg.message ?? msg.error}`));
      if (msg.isFinal) resolveDone();
    });
    ws.on("close", () => resolveDone());
    ws.on("error", (err) => {
      if (!aborted) events.onError(err);
      resolveDone();
    });

    return new Promise((resolve, reject) => {
      ws.once("open", () => {
        ws.send(
          JSON.stringify({
            text: " ",
            voice_settings: { stability: 0.5, similarity_boost: 0.8, speed: 1.0 },
            // Buffers chicos: empieza a hablar antes (menos latencia).
            generation_config: { chunk_length_schedule: [50, 90, 120, 160] },
          }),
        );
        resolve({
          speak(text) {
            if (aborted || ws.readyState !== WebSocket.OPEN || !text.trim()) return;
            ws.send(JSON.stringify({ text: `${text.trim()} `, try_trigger_generation: true }));
          },
          async finish() {
            if (!aborted && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ text: "", flush: true }));
              ws.send(JSON.stringify({ text: "" }));
            }
            await done;
            ws.close();
          },
          abort() {
            aborted = true;
            ws.terminate();
            resolveDone();
          },
        });
      });
      ws.once("unexpected-response", (_req, res) => reject(new Error(`ElevenLabs respondió ${res.statusCode}`)));
      ws.once("error", reject);
    });
  }
}
