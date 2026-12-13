import { describe, expect, it } from "vitest";
import { normalizeForSpeech, SentenceChunker } from "../src/speech/normalize.js";

describe("normalizeForSpeech", () => {
  it.each([
    ["La IA está cambiando todo.", "La inteligencia artificial está cambiando todo."],
    ["Usamos AI en EXIMIA.", "Usamos inteligencia artificial en EXIMIA."],
    ["A.I. y I.A. son lo mismo", "inteligencia artificial y inteligencia artificial son lo mismo"],
    ["Hay muchas IAs nuevas", "Hay muchas inteligencias artificiales nuevas"],
    ["(IA)", "(inteligencia artificial)"],
    ["IA, AI; IA.", "inteligencia artificial, inteligencia artificial; inteligencia artificial."],
  ])("reemplaza las siglas: %s", (input, expected) => {
    expect(normalizeForSpeech(input)).toBe(expected);
  });

  it.each(["MAIN", "Aire", "AIRE", "IAN", "media", "Kaia", "ia"])("no toca palabras que contienen las letras: %s", (w) => {
    expect(normalizeForSpeech(w)).toBe(w);
  });

  it("quita markdown y URLs", () => {
    expect(normalizeForSpeech("## Hola\n- **uno** y `dos`\nVer [la nota](https://x.com/a) o https://y.com")).toBe(
      "Hola\nuno y dos\nVer la nota o",
    );
  });
});

describe("SentenceChunker", () => {
  const run = (deltas: string[]) => {
    const out: string[] = [];
    const c = new SentenceChunker((s) => out.push(s));
    deltas.forEach((d) => c.push(d));
    c.flush();
    return out;
  };

  it("corta por frases completas y normaliza cada una", () => {
    expect(run(["Hola. La ", "I", "A ayuda", " mucho! ¿Y tú?"])).toEqual([
      "Hola.",
      "La inteligencia artificial ayuda mucho!",
      "¿Y tú?",
    ]);
  });

  it("no corta en siglas con puntos ni en decimales", () => {
    expect(run(["La A.I. de ", "hoy cuesta 3.5 dólares. Fin"])).toEqual([
      "La inteligencia artificial de hoy cuesta 3.5 dólares.",
      "Fin",
    ]);
  });

  it("no emite nada hasta tener una frase", () => {
    const out: string[] = [];
    const c = new SentenceChunker((s) => out.push(s));
    c.push("Esto todavía no termina");
    expect(out).toEqual([]);
    c.reset();
    c.flush();
    expect(out).toEqual([]);
  });
});
