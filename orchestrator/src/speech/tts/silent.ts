import type { TtsEvents, TtsProvider, TtsStream } from "./types.js";

/** TTS que no produce audio: desarrollo sin llave de ElevenLabs y pruebas. */
export class SilentTtsProvider implements TtsProvider {
  readonly id = "silent";
  readonly sampleRate = 16000;
  readonly spoken: string[] = [];

  async open(_events: TtsEvents): Promise<TtsStream> {
    const spoken = this.spoken;
    return {
      speak: (text) => void spoken.push(text),
      finish: async () => {},
      abort: () => {},
    };
  }
}
