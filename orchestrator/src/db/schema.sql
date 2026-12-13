-- Esquema del asistente en Neon (Postgres). Idempotente: se puede correr varias veces.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Conversaciones con Claude.
CREATE TABLE IF NOT EXISTS conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Mensajes en el formato de la Messages API (bloques tal cual, incluidos thinking y tool_use),
-- para poder reenviar el historial sin modificarlo.
CREATE TABLE IF NOT EXISTS messages (
  id               bigserial PRIMARY KEY,
  conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq              integer NOT NULL,
  role             text NOT NULL CHECK (role IN ('user', 'assistant')),
  content          jsonb NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, seq);

-- Registro de cada acción (herramienta) que Claude pidió: hora, herramienta, nivel, decisión y resultado.
CREATE TABLE IF NOT EXISTS action_log (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tool_name        text NOT NULL,
  permission       text NOT NULL CHECK (permission IN ('free', 'confirm', 'confirm_biometric', 'blocked')),
  input            jsonb NOT NULL,
  status           text NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'blocked', 'succeeded', 'failed')),
  result           text,
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz
);
CREATE INDEX IF NOT EXISTS action_log_conversation_idx ON action_log (conversation_id, created_at);

-- Passkeys (WebAuthn) del dueño.
CREATE TABLE IF NOT EXISTS passkey_credentials (
  id          text PRIMARY KEY,          -- credential id en base64url
  public_key  bytea NOT NULL,
  counter     bigint NOT NULL DEFAULT 0,
  transports  text[],
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Llave pública del Keystore del teléfono para las confirmaciones con biometría.
CREATE TABLE IF NOT EXISTS device_keys (
  id               smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key_spki  text NOT NULL,
  device_name      text NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Desafíos de WebAuthn de un solo uso (5 minutos).
CREATE TABLE IF NOT EXISTS auth_challenges (
  flow_id     text PRIMARY KEY,
  challenge   text NOT NULL,
  expires_at  timestamptz NOT NULL
);
