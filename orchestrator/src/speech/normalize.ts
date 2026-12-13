/**
 * Normaliza el texto antes de mandarlo al TTS.
 *
 * Regla fija: siempre "inteligencia artificial", nunca "AI" ni "IA".
 * Además quita el formato que no se puede leer en voz alta (markdown, URLs).
 */

// Siglas en mayúscula (con o sin puntos), como palabra suelta. "IAs"/"AIs" → plural.
const AI_ACRONYM = /(?<![\p{L}\p{N}.])(?:AI|IA|(A\.I\.|I\.A\.))(s)?(?![\p{L}\p{N}])/gu;
const URL = /\bhttps?:\/\/\S+|\bwww\.\S+/giu;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)]*\)/gu;

export function normalizeForSpeech(input: string): string {
  let text = input;

  // Enlaces markdown → solo el texto del enlace.
  text = text.replace(MARKDOWN_LINK, "$1");
  // URLs sueltas no se leen.
  text = text.replace(URL, "");
  // Encabezados, viñetas y citas al inicio de línea.
  text = text.replace(/^\s{0,3}(?:#{1,6}\s+|[-*+•]\s+|>\s?|\d+[.)]\s+)/gmu, "");
  // Énfasis y código.
  text = text.replace(/(\*\*|__|\*|_|`{1,3}|~~)(.+?)\1/gu, "$2");
  text = text.replace(/[`*#]/gu, "");

  text = text.replace(AI_ACRONYM, (_m, dotted: string | undefined, plural: string | undefined, offset: number, all: string) => {
    const words = plural ? "inteligencias artificiales" : "inteligencia artificial";
    // "A.I." al final del texto también cerraba la frase: se conserva el punto.
    const endsSentence = dotted && !plural && /^\s*$/u.test(all.slice(offset + _m.length));
    return endsSentence ? `${words}.` : words;
  });

  // Espacios.
  text = text.replace(/[ \t]+/gu, " ").replace(/ *\n */gu, "\n").replace(/ ([,.;:!?])/gu, "$1");
  return text.trim();
}

/**
 * Junta los deltas de texto de Claude y los suelta por frases completas, para
 * que el TTS empiece a hablar antes de que Claude termine sin cortar palabras
 * (ni siglas, que la normalización tiene que ver enteras).
 */
export class SentenceChunker {
  private buffer = "";

  constructor(
    private readonly emit: (sentence: string) => void,
    /** Si una frase se alarga sin puntuación, se corta en un espacio pasado este largo. */
    private readonly softLimit = 220,
  ) {}

  push(delta: string): void {
    this.buffer += delta;
    for (;;) {
      const cut = this.findCut();
      if (cut < 0) break;
      const piece = this.buffer.slice(0, cut);
      this.buffer = this.buffer.slice(cut);
      this.emitNormalized(piece);
    }
  }

  /** Suelta lo que quede (fin del turno). */
  flush(): void {
    const rest = this.buffer;
    this.buffer = "";
    this.emitNormalized(rest);
  }

  /** Descarta lo pendiente (barge-in). */
  reset(): void {
    this.buffer = "";
  }

  private emitNormalized(piece: string) {
    const normalized = normalizeForSpeech(piece);
    if (normalized) this.emit(normalized);
  }

  private findCut(): number {
    // Fin de frase: . ! ? … o salto de línea, seguido de espacio/salto. Se ignoran
    // puntos de siglas y decimales ("A.I.", "3.5") porque exigen espacio después
    // y una minúscula/dígito no puede seguir a un fin de frase real.
    const re = /([.!?…]+["»”)]?|\n)(\s+)(?=[^\s])/gu;
    let match: RegExpExecArray | null;
    while ((match = re.exec(this.buffer))) {
      const end = match.index + match[0].length;
      const before = this.buffer.slice(0, match.index + match[1]!.length);
      if (/(?:\b[A-Z]\.){1,3}$/u.test(before) && !/\n/u.test(match[1]!)) continue; // "A.I." en medio de frase
      const next = this.buffer[end];
      if (next && /[a-záéíóúñ]/u.test(next) && match[1] !== "\n") continue; // abreviatura: "aprox. tres"
      return end;
    }
    if (this.buffer.length > this.softLimit) {
      const space = this.buffer.lastIndexOf(" ", this.softLimit);
      if (space > 0) return space + 1;
    }
    return -1;
  }
}
