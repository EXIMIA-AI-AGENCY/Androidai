import { z } from "zod";
import { PermissionLevel, type ToolDefinition, type ToolProvider } from "../types.js";

/**
 * Herramientas básicas de la Fase 1. Las del teléfono, los MCP y la delegación
 * entran como proveedores nuevos en las fases 2 a 4.
 */
export class CoreToolProvider implements ToolProvider {
  readonly id = "core";

  constructor(private readonly timezone: string) {}

  tools(): ToolDefinition<any>[] {
    const timezone = this.timezone;
    const getCurrentTime: ToolDefinition<{ timezone?: string | undefined }> = {
      name: "get_current_time",
      description:
        "Devuelve la fecha y hora actuales. Úsala cuando la respuesta dependa de qué día u hora es.",
      input: z.object({ timezone: z.string().optional() }).strict(),
      inputJsonSchema: {
        type: "object",
        properties: {
          timezone: { type: "string", description: `Zona horaria IANA. Por defecto ${timezone}.` },
        },
        additionalProperties: false,
      },
      permission: PermissionLevel.Free,
      resultTrust: "trusted",
      async execute(input) {
        const tz = input.timezone ?? timezone;
        try {
          const now = new Date();
          const text = new Intl.DateTimeFormat("es", {
            dateStyle: "full",
            timeStyle: "short",
            timeZone: tz,
          }).format(now);
          return { content: `${text} (${tz})` };
        } catch {
          return { content: `Zona horaria inválida: ${tz}`, isError: true };
        }
      },
    };
    return [getCurrentTime];
  }
}
