import type { SttEvents, SttProvider, SttStream, SttStreamOptions } from "./types.js";

/**
 * Proveedor falso para pruebas y desarrollo sin llaves: interpreta los bytes
 * recibidos como texto UTF-8. Útil con el cliente de prueba (`scripts/ws-client.ts`).
 */
export class MockSttProvider implements SttProvider {
  readonly id = "mock";

  async open(_opts: SttStreamOptions, events: SttEvents): Promise<SttStream> {
    const chunks: Buffer[] = [];
    return {
      write(pcm) {
        chunks.push(pcm);
        events.onPartial(Buffer.concat(chunks).toString("utf8"));
      },
      async finish() {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        if (text) events.onFinal(text);
        return text;
      },
      abort() {
        chunks.length = 0;
      },
    };
  }
}
