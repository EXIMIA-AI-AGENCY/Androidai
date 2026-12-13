import type Anthropic from "@anthropic-ai/sdk";

export interface ServerToolsOptions {
  country: string;
  city: string;
  timezone: string;
}

/**
 * Herramientas que corren del lado de Anthropic: búsqueda y lectura web. Los
 * resultados llegan dentro de la misma respuesta; no hay que ejecutarlas aquí.
 * Lo que traen es contenido de terceros: el prompt de sistema le dice a Claude
 * que lo trate como dato.
 */
export function serverTools(opts: ServerToolsOptions): Anthropic.Beta.BetaToolUnion[] {
  return [
    {
      type: "web_search_20260318",
      name: "web_search",
      max_uses: 5,
      user_location: {
        type: "approximate",
        country: opts.country,
        city: opts.city,
        timezone: opts.timezone,
      },
    },
    {
      type: "web_fetch_20260318",
      name: "web_fetch",
      max_uses: 5,
      max_content_tokens: 20000,
    },
  ];
}
