/** Interpreta una respuesta hablada a "¿Lo confirmas?". */
export type YesNo = "yes" | "no" | "unclear";

const YES = /^(s[ií]|s[ií] (por favor|claro|dale|hazlo|confirmo|adelante)|dale|claro|confirmo|confirmado|adelante|hazlo|ok(ay)?|de acuerdo|perfecto|va|yes)$/u;
const NO = /^(no|nope|no gracias|cancela|cancelar|cancelado|para|detente|olv[ií]dalo|mejor no|todav[ií]a no|no lo hagas)$/u;

export function parseYesNo(text: string): YesNo {
  const t = text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[¡!¿?.,;:"']/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (YES.test(t)) return "yes";
  if (NO.test(t)) return "no";
  return "unclear";
}
