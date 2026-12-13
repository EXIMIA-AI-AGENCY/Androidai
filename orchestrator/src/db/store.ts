import { randomUUID } from "node:crypto";

/**
 * Persistencia del orquestador. `NeonStore` en producción, `MemoryStore` para
 * desarrollo local sin base de datos y para pruebas.
 */

export type ActionStatus = "pending" | "approved" | "denied" | "blocked" | "succeeded" | "failed";

export interface ActionLogEntry {
  id: string;
  conversationId: string;
  toolName: string;
  permission: string;
  input: unknown;
  status: ActionStatus;
  result?: string;
  error?: string;
  createdAt: Date;
  finishedAt?: Date;
}

export interface StoredMessage {
  role: "user" | "assistant";
  /** Contenido tal como lo devuelve/recibe la Messages API (bloques). */
  content: unknown;
}

export interface PasskeyCredential {
  id: string; // base64url credential id
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports?: string[];
  createdAt: Date;
}

export interface DeviceKey {
  /** Llave pública EC (SPKI, base64) del Keystore usada para confirmaciones biométricas. */
  publicKeySpki: string;
  deviceName: string;
}

export interface Store {
  createConversation(title?: string): Promise<string>;
  conversationExists(id: string): Promise<boolean>;
  appendMessages(conversationId: string, messages: StoredMessage[]): Promise<void>;
  loadMessages(conversationId: string, limit?: number): Promise<StoredMessage[]>;

  logActionStart(entry: Omit<ActionLogEntry, "id" | "createdAt">): Promise<string>;
  logActionFinish(id: string, status: ActionStatus, result?: { result?: string; error?: string }): Promise<void>;
  listActions(conversationId: string): Promise<ActionLogEntry[]>;

  listPasskeys(): Promise<PasskeyCredential[]>;
  savePasskey(cred: PasskeyCredential): Promise<void>;
  updatePasskeyCounter(id: string, counter: number): Promise<void>;

  saveDeviceKey(key: DeviceKey): Promise<void>;
  getDeviceKey(): Promise<DeviceKey | null>;

  /** Desafíos de WebAuthn de un solo uso (en la base para que sirvan con varias instancias). */
  putChallenge(flowId: string, challenge: string, expiresAt: Date): Promise<void>;
  takeChallenge(flowId: string): Promise<string | null>;
}

export class MemoryStore implements Store {
  private conversations = new Map<string, { title?: string; messages: StoredMessage[] }>();
  private actions = new Map<string, ActionLogEntry>();
  private passkeys = new Map<string, PasskeyCredential>();
  private deviceKey: DeviceKey | null = null;
  private challenges = new Map<string, { challenge: string; expiresAt: Date }>();

  async createConversation(title?: string) {
    const id = randomUUID();
    this.conversations.set(id, { title, messages: [] });
    return id;
  }
  async conversationExists(id: string) {
    return this.conversations.has(id);
  }
  async appendMessages(conversationId: string, messages: StoredMessage[]) {
    const c = this.conversations.get(conversationId);
    if (!c) throw new Error(`Conversación desconocida: ${conversationId}`);
    c.messages.push(...structuredClone(messages));
  }
  async loadMessages(conversationId: string, limit = 200) {
    const c = this.conversations.get(conversationId);
    return c ? structuredClone(trimToTurnStart(c.messages.slice(-limit))) : [];
  }
  async logActionStart(entry: Omit<ActionLogEntry, "id" | "createdAt">) {
    const id = randomUUID();
    this.actions.set(id, { ...entry, id, createdAt: new Date() });
    return id;
  }
  async logActionFinish(id: string, status: ActionStatus, r: { result?: string; error?: string } = {}) {
    const a = this.actions.get(id);
    if (a) Object.assign(a, { status, ...r, finishedAt: new Date() });
  }
  async listActions(conversationId: string) {
    return [...this.actions.values()].filter((a) => a.conversationId === conversationId);
  }
  async listPasskeys() {
    return [...this.passkeys.values()];
  }
  async savePasskey(cred: PasskeyCredential) {
    this.passkeys.set(cred.id, cred);
  }
  async updatePasskeyCounter(id: string, counter: number) {
    const p = this.passkeys.get(id);
    if (p) p.counter = counter;
  }
  async saveDeviceKey(key: DeviceKey) {
    this.deviceKey = key;
  }
  async getDeviceKey() {
    return this.deviceKey;
  }
  async putChallenge(flowId: string, challenge: string, expiresAt: Date) {
    this.challenges.set(flowId, { challenge, expiresAt });
  }
  async takeChallenge(flowId: string) {
    const c = this.challenges.get(flowId);
    this.challenges.delete(flowId);
    return c && c.expiresAt.getTime() > Date.now() ? c.challenge : null;
  }
}

/** El historial debe empezar con un mensaje de texto del usuario, no a mitad de un intercambio de herramientas. */
export function trimToTurnStart(messages: StoredMessage[]): StoredMessage[] {
  const start = messages.findIndex((m) => m.role === "user" && typeof m.content === "string");
  return start < 0 ? [] : messages.slice(start);
}
