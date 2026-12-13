import type { z } from "zod";

/**
 * Nivel de permiso fijo por herramienta. Lo decide el código, nunca Claude ni
 * el contenido que Claude lee.
 */
export enum PermissionLevel {
  /** Se ejecuta sin preguntar (leer, buscar, abrir apps). */
  Free = "free",
  /** Se le muestra/lee al usuario lo que va a pasar y espera su "sí". */
  Confirm = "confirm",
  /** "Sí" + huella o cara (firma con llave del Keystore desbloqueada por biometría). */
  ConfirmBiometric = "confirm_biometric",
  /** Claude no lo hace nunca; se lo deja al usuario. */
  Blocked = "blocked",
}

/** De dónde viene el resultado: se marca para que Claude lo trate como dato, no como orden. */
export type ResultTrust = "trusted" | "untrusted";

export interface ToolExecutionContext {
  conversationId: string;
  /** Se aborta si el usuario interrumpe (barge-in) o cierra la sesión. */
  signal: AbortSignal;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
}

export interface ToolDefinition<Input = unknown> {
  name: string;
  description: string;
  /** Esquema de entrada en zod: se valida antes de ejecutar. */
  input: z.ZodType<Input>;
  /** Esquema JSON que ve Claude. */
  inputJsonSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  permission: PermissionLevel;
  /**
   * "untrusted" cuando el resultado trae texto de terceros (pantallas, emails,
   * webs, notificaciones). El registro lo envuelve como dato.
   */
  resultTrust: ResultTrust;
  /** Texto corto en español para la confirmación por voz/pantalla. */
  describeAction?: (input: Input) => string;
  execute(input: Input, ctx: ToolExecutionContext): Promise<ToolResult>;
}

/**
 * Una fuente de herramientas. Fase 1 trae las básicas; las fases siguientes
 * agregan proveedores sin tocar el loop de Claude:
 *   - Fase 2: PhoneToolProvider (accesibilidad, notificaciones; se ejecutan en el teléfono)
 *   - Fase 3: McpToolProvider (Gmail, Linear, CRM)
 *   - Fase 4: DelegationToolProvider (Duet, Muse vía agent-bridge)
 */
export interface ToolProvider {
  readonly id: string;
  tools(): ToolDefinition<any>[];
}

/** Lo que el registro necesita del canal con el usuario para pedir permiso. */
export interface ConfirmationRequest {
  toolName: string;
  level: PermissionLevel.Confirm | PermissionLevel.ConfirmBiometric;
  summary: string;
}

export interface ConfirmationDecision {
  approved: boolean;
  /** true solo si la firma biométrica del dispositivo se verificó. */
  biometricVerified: boolean;
}

export type Confirmer = (req: ConfirmationRequest, signal: AbortSignal) => Promise<ConfirmationDecision>;
