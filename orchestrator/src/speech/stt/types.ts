/**
 * Proveedor de transcripción en streaming. Para cambiar de proveedor se agrega
 * una implementación y se elige con STT_PROVIDER; el resto del orquestador no cambia.
 */
export interface SttStreamOptions {
  /** PCM 16 bits little-endian, mono. */
  sampleRate: number;
  language: string;
}

export interface SttEvents {
  /** Transcripción parcial (puede cambiar). */
  onPartial(text: string): void;
  /** Segmento final (ya no cambia). */
  onFinal(text: string): void;
  onError(err: Error): void;
}

export interface SttStream {
  write(pcm: Buffer): void;
  /**
   * Termina el audio y espera la última transcripción. Devuelve el texto final
   * completo de todo el stream.
   */
  finish(): Promise<string>;
  /** Cancela sin esperar resultado. */
  abort(): void;
}

export interface SttProvider {
  readonly id: string;
  open(opts: SttStreamOptions, events: SttEvents): Promise<SttStream>;
}
