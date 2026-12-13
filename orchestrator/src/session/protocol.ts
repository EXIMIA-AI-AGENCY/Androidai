import { z } from "zod";

/**
 * Protocolo del WebSocket entre la app y el orquestador.
 * - Frames de texto: JSON con un campo `type`.
 * - Frames binarios: audio PCM 16 bits little-endian mono
 *   (app → orquestador: micrófono a `sampleRate`; orquestador → app: voz a 16 kHz).
 * El cliente Kotlin replica estos tipos en `android/.../net/Protocol.kt`.
 */

export const ClientMessage = z.discriminatedUnion("type", [
  /** Abre o retoma una conversación. */
  z.object({ type: z.literal("hello"), conversationId: z.string().uuid().optional() }),
  /** Empieza a mandar audio (push-to-talk presionado). Interrumpe la voz si estaba hablando. */
  z.object({ type: z.literal("audio_start"), sampleRate: z.number().int().min(8000).max(48000) }),
  /** Terminó de hablar (soltó el botón). */
  z.object({ type: z.literal("audio_end") }),
  /** Entrada escrita (respaldo cuando no se puede hablar). */
  z.object({ type: z.literal("text"), text: z.string().min(1).max(8000) }),
  /** Barge-in: callar la voz y cancelar el turno en curso. */
  z.object({ type: z.literal("interrupt") }),
  /** Respuesta a `confirm_request`. `signature` = firma ECDSA del Keystore sobre "confirm:<id>". */
  z.object({
    type: z.literal("confirm_response"),
    id: z.string(),
    approved: z.boolean(),
    signature: z.string().optional(),
  }),
  z.object({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export type AssistantState = "idle" | "listening" | "thinking" | "speaking";

export type ServerMessage =
  | { type: "ready"; conversationId: string; ttsSampleRate: number }
  | { type: "state"; state: AssistantState }
  | { type: "transcript"; text: string; final: boolean }
  | { type: "assistant_text"; delta: string }
  | { type: "tool_status"; name: string; phase: "start" | "end"; isError?: boolean }
  | { type: "tts_start" }
  | { type: "tts_end" }
  /** La app debe callar la voz ya (barge-in confirmado o turno cancelado). */
  | { type: "tts_stop" }
  | {
      type: "confirm_request";
      id: string;
      tool: string;
      summary: string;
      level: "confirm" | "confirm_biometric";
    }
  | { type: "turn_end"; stopReason: string }
  | { type: "error"; message: string; recoverable: boolean }
  | { type: "pong" };
