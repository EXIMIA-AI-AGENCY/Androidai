import { describe, expect, it } from "vitest";
import { parseYesNo } from "../src/session/yesNo.js";

describe("parseYesNo", () => {
  it.each(["Sí.", "si", "¡Sí, dale!", "Dale", "confirmo", "Ok", "de acuerdo", "Sí, hazlo"])("sí: %s", (t) =>
    expect(parseYesNo(t)).toBe("yes"),
  );
  it.each(["No.", "no gracias", "Cancela", "mejor no", "Olvídalo"])("no: %s", (t) => expect(parseYesNo(t)).toBe("no"));
  it.each(["sí pero mándalo a Juan", "no sé", "qué hora es", ""])("dudoso: %s", (t) =>
    expect(parseYesNo(t)).toBe("unclear"),
  );
});
