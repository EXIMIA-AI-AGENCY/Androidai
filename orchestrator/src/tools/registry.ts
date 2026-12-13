import type Anthropic from "@anthropic-ai/sdk";
import type { Store } from "../db/store.js";
import {
  PermissionLevel,
  type Confirmer,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolProvider,
  type ToolResult,
} from "./types.js";

export interface RegistryOptions {
  store: Store;
}

/**
 * Registro de herramientas. Es la única pieza que el loop de Claude conoce:
 * el loop le pide la lista de herramientas y le pasa cada `tool_use`. Las fases
 * siguientes agregan proveedores con `addProvider` sin tocar el loop.
 *
 * Aquí viven las reglas de seguridad:
 *  - validación del input contra el esquema antes de ejecutar;
 *  - nivel de permiso fijo por herramienta (Libre / Confirmar / Confirmar + biometría / Bloqueado);
 *  - registro de cada acción en la base de datos;
 *  - el texto de terceros se devuelve envuelto como dato no confiable.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition<any>>();
  private readonly providers: ToolProvider[] = [];

  constructor(private readonly opts: RegistryOptions) {}

  addProvider(provider: ToolProvider): this {
    for (const tool of provider.tools()) {
      if (this.tools.has(tool.name)) {
        throw new Error(`Herramienta duplicada: ${tool.name} (proveedor ${provider.id})`);
      }
      this.tools.set(tool.name, tool);
    }
    this.providers.push(provider);
    return this;
  }

  get(name: string): ToolDefinition<any> | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition<any>[] {
    return [...this.tools.values()];
  }

  /**
   * Definiciones para la Messages API. Las herramientas Bloqueadas no se
   * ofrecen: Claude ni siquiera las ve. Orden estable (por nombre) para no
   * romper la caché de prompt.
   */
  apiTools(): Anthropic.Beta.BetaTool[] {
    return this.list()
      .filter((t) => t.permission !== PermissionLevel.Blocked)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        name: t.name,
        description: `${t.description}\n\nNivel de permiso: ${permissionLabel(t.permission)}.`,
        input_schema: t.inputJsonSchema,
        eager_input_streaming: true,
      }));
  }

  async execute(
    name: string,
    rawInput: unknown,
    ctx: ToolExecutionContext,
    confirm: Confirmer,
  ): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return { content: `La herramienta "${name}" no existe.`, isError: true };
    }

    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) {
      return {
        content: `Entrada inválida para ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        isError: true,
      };
    }
    const input = parsed.data;
    const { store } = this.opts;
    const logId = await store.logActionStart({
      conversationId: ctx.conversationId,
      toolName: name,
      permission: tool.permission,
      input,
      status: "pending",
    });

    if (tool.permission === PermissionLevel.Blocked) {
      await store.logActionFinish(logId, "blocked");
      return {
        content: "Esta acción está bloqueada para el asistente. Dile al usuario que la haga él mismo.",
        isError: true,
      };
    }

    if (tool.permission === PermissionLevel.Confirm || tool.permission === PermissionLevel.ConfirmBiometric) {
      const summary = tool.describeAction?.(input) ?? `Usar ${name}`;
      const decision = await confirm({ toolName: name, level: tool.permission, summary }, ctx.signal);
      const ok =
        decision.approved &&
        (tool.permission !== PermissionLevel.ConfirmBiometric || decision.biometricVerified);
      if (!ok) {
        await store.logActionFinish(logId, "denied");
        return { content: "El usuario no aprobó esta acción. No la intentes de otra forma.", isError: true };
      }
      await store.logActionFinish(logId, "approved");
    }

    try {
      const result = await tool.execute(input, ctx);
      await store.logActionFinish(logId, result.isError ? "failed" : "succeeded", {
        result: truncate(result.content, 4000),
      });
      return tool.resultTrust === "untrusted" ? { ...result, content: wrapUntrusted(name, result.content) } : result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await store.logActionFinish(logId, "failed", { error: message });
      return { content: `Falló ${name}: ${message}`, isError: true };
    }
  }
}

export function permissionLabel(level: PermissionLevel): string {
  switch (level) {
    case PermissionLevel.Free:
      return "Libre";
    case PermissionLevel.Confirm:
      return "Confirmar";
    case PermissionLevel.ConfirmBiometric:
      return "Confirmar + biometría";
    case PermissionLevel.Blocked:
      return "Bloqueado";
  }
}

/**
 * Envuelve texto de terceros para que Claude lo trate como dato. Se neutralizan
 * las etiquetas de cierre para que el contenido no pueda "salirse" del envoltorio.
 */
export function wrapUntrusted(source: string, content: string): string {
  const safe = content.replaceAll(/<\/?untrusted_data[^>]*>/gi, "[etiqueta eliminada]");
  return `<untrusted_data source="${source}">\n${safe}\n</untrusted_data>`;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}
