/** Una salida de voz por turno: se le van pasando frases y suelta audio PCM. */
export interface TtsStream {
  /** Agrega una frase ya normalizada. */
  speak(text: string): void;
  /** No hay más texto: termina de generar y resuelve cuando salió todo el audio. */
  finish(): Promise<void>;
  /** Corta en seco (barge-in). */
  abort(): void;
}

export interface TtsEvents {
  /** PCM 16 bits little-endian, mono, a `sampleRate`. */
  onAudio(pcm: Buffer): void;
  onError(err: Error): void;
}

export interface TtsProvider {
  readonly id: string;
  readonly sampleRate: number;
  open(events: TtsEvents): Promise<TtsStream>;
}
