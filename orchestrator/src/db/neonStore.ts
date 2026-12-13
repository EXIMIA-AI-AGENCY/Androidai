import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import type {
  ActionLogEntry,
  ActionStatus,
  DeviceKey,
  PasskeyCredential,
  Store,
  StoredMessage,
} from "./store.js";
import { trimToTurnStart } from "./store.js";

/** Persistencia en Neon por el driver HTTP serverless (funciona en Railway y en Vercel). */
export class NeonStore implements Store {
  private readonly sql: NeonQueryFunction<false, false>;

  constructor(databaseUrl: string) {
    this.sql = neon(databaseUrl);
  }

  private q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
    return this.sql.query(text, params) as Promise<T[]>;
  }

  async createConversation(title?: string) {
    const rows = await this.q<{ id: string }>("INSERT INTO conversations (title) VALUES ($1) RETURNING id", [
      title ?? null,
    ]);
    return rows[0]!.id;
  }

  async conversationExists(id: string) {
    const rows = await this.q("SELECT 1 FROM conversations WHERE id = $1", [id]);
    return rows.length > 0;
  }

  async appendMessages(conversationId: string, messages: StoredMessage[]) {
    if (!messages.length) return;
    await this.q(
      `INSERT INTO messages (conversation_id, seq, role, content)
       SELECT $1, base.m + t.ord, t.role, t.content
       FROM (SELECT coalesce(max(seq), 0) AS m FROM messages WHERE conversation_id = $1) base,
            unnest($2::text[], $3::jsonb[]) WITH ORDINALITY AS t(role, content, ord)`,
      [conversationId, messages.map((m) => m.role), messages.map((m) => JSON.stringify(m.content))],
    );
    await this.q("UPDATE conversations SET updated_at = now() WHERE id = $1", [conversationId]);
  }

  async loadMessages(conversationId: string, limit = 200) {
    const rows = await this.q<{ role: "user" | "assistant"; content: unknown }>(
      `SELECT role, content FROM (
         SELECT role, content, seq FROM messages WHERE conversation_id = $1 ORDER BY seq DESC LIMIT $2
       ) r ORDER BY seq ASC`,
      [conversationId, limit],
    );
    return trimToTurnStart(rows.map((r) => ({ role: r.role, content: r.content })));
  }

  async logActionStart(entry: Omit<ActionLogEntry, "id" | "createdAt">) {
    const rows = await this.q<{ id: string }>(
      `INSERT INTO action_log (conversation_id, tool_name, permission, input, status)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [entry.conversationId, entry.toolName, entry.permission, JSON.stringify(entry.input ?? null), entry.status],
    );
    return rows[0]!.id;
  }

  async logActionFinish(id: string, status: ActionStatus, r: { result?: string; error?: string } = {}) {
    await this.q(
      `UPDATE action_log SET status = $2, result = coalesce($3, result), error = coalesce($4, error),
              finished_at = CASE WHEN $2 IN ('succeeded', 'failed', 'denied', 'blocked') THEN now() ELSE finished_at END
       WHERE id = $1`,
      [id, status, r.result ?? null, r.error ?? null],
    );
  }

  async listActions(conversationId: string): Promise<ActionLogEntry[]> {
    const rows = await this.q<{
      id: string;
      conversation_id: string;
      tool_name: string;
      permission: string;
      input: unknown;
      status: ActionStatus;
      result: string | null;
      error: string | null;
      created_at: string;
      finished_at: string | null;
    }>("SELECT * FROM action_log WHERE conversation_id = $1 ORDER BY created_at", [conversationId]);
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      toolName: r.tool_name,
      permission: r.permission,
      input: r.input,
      status: r.status,
      result: r.result ?? undefined,
      error: r.error ?? undefined,
      createdAt: new Date(r.created_at),
      finishedAt: r.finished_at ? new Date(r.finished_at) : undefined,
    }));
  }

  async listPasskeys(): Promise<PasskeyCredential[]> {
    const rows = await this.q<{
      id: string;
      public_key: string;
      counter: string;
      transports: string[] | null;
      created_at: string;
    }>("SELECT id, encode(public_key, 'base64') AS public_key, counter, transports, created_at FROM passkey_credentials");
    return rows.map((r) => ({
      id: r.id,
      publicKey: new Uint8Array(Buffer.from(r.public_key, "base64")),
      counter: Number(r.counter),
      transports: r.transports ?? undefined,
      createdAt: new Date(r.created_at),
    }));
  }

  async savePasskey(c: PasskeyCredential) {
    await this.q(
      `INSERT INTO passkey_credentials (id, public_key, counter, transports)
       VALUES ($1, decode($2, 'base64'), $3, $4)
       ON CONFLICT (id) DO UPDATE SET public_key = EXCLUDED.public_key, counter = EXCLUDED.counter`,
      [c.id, Buffer.from(c.publicKey).toString("base64"), c.counter, c.transports ?? null],
    );
  }

  async updatePasskeyCounter(id: string, counter: number) {
    await this.q("UPDATE passkey_credentials SET counter = $2 WHERE id = $1", [id, counter]);
  }

  async saveDeviceKey(key: DeviceKey) {
    await this.q(
      `INSERT INTO device_keys (id, public_key_spki, device_name) VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE SET public_key_spki = EXCLUDED.public_key_spki,
         device_name = EXCLUDED.device_name, updated_at = now()`,
      [key.publicKeySpki, key.deviceName],
    );
  }

  async getDeviceKey(): Promise<DeviceKey | null> {
    const rows = await this.q<{ public_key_spki: string; device_name: string }>(
      "SELECT public_key_spki, device_name FROM device_keys WHERE id = 1",
    );
    const r = rows[0];
    return r ? { publicKeySpki: r.public_key_spki, deviceName: r.device_name } : null;
  }

  async putChallenge(flowId: string, challenge: string, expiresAt: Date) {
    await this.q("DELETE FROM auth_challenges WHERE expires_at < now()");
    await this.q("INSERT INTO auth_challenges (flow_id, challenge, expires_at) VALUES ($1, $2, $3)", [
      flowId,
      challenge,
      expiresAt.toISOString(),
    ]);
  }

  async takeChallenge(flowId: string) {
    const rows = await this.q<{ challenge: string }>(
      "DELETE FROM auth_challenges WHERE flow_id = $1 AND expires_at > now() RETURNING challenge",
      [flowId],
    );
    return rows[0]?.challenge ?? null;
  }
}
