import { randomUUID } from "node:crypto";
import {
  hashPassword,
  isValidAdminPassword,
  normalizeUsername,
} from "./auth.mjs";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY,
    username VARCHAR(32) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'guest')),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS auth_sessions (
    id UUID PRIMARY KEY,
    token_hash CHAR(64) NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    terms_version TEXT,
    terms_accepted_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions(user_id);
  CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS audit_events (
    id UUID PRIMARY KEY,
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    target_session_id UUID,
    terms_version TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`;

export async function initializeDatabase(pool) {
  await pool.query(SCHEMA);
}

export async function ensureInitialAdmin(pool, usernameInput, password) {
  const existing = await pool.query(
    "SELECT id FROM users WHERE role = 'admin' AND active = TRUE LIMIT 1",
  );
  if (existing.rowCount > 0) return false;

  const username = normalizeUsername(usernameInput);
  if (!username) {
    throw new Error("BOOTSTRAP_ADMIN_USERNAME must be a valid username.");
  }
  if (!isValidAdminPassword(password)) {
    throw new Error("BOOTSTRAP_ADMIN_PASSWORD must contain 16 to 128 characters.");
  }

  await pool.query(
    `INSERT INTO users (id, username, password_hash, role)
     VALUES ($1, $2, $3, 'admin')`,
    [randomUUID(), username, await hashPassword(password)],
  );
  return true;
}

export async function createGuestAccount(pool, username, password) {
  return pool.query(
    `INSERT INTO users (id, username, password_hash, role)
     VALUES ($1, $2, $3, 'guest')
     RETURNING id, username, active, created_at AS "createdAt"`,
    [randomUUID(), username, await hashPassword(password)],
  );
}

export async function recordAuditEvent(
  pool,
  {
    actorUserId,
    action,
    targetUserId = null,
    targetSessionId = null,
    termsVersion = null,
  },
) {
  await pool.query(
    `INSERT INTO audit_events
       (id, actor_user_id, action, target_user_id, target_session_id, terms_version)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      randomUUID(),
      actorUserId,
      action,
      targetUserId,
      targetSessionId,
      termsVersion,
    ],
  );
}
