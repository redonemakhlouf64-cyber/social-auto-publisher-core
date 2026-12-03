-- 0004: owner password authentication and server-side sessions.
--
-- The existing SAP_API_KEY remains a supported machine/API credential. This
-- migration adds an optional human administrator credential (password hash
-- only; never a plaintext password) and revocable session records. No default
-- password or password hash is inserted here: the owner must complete setup
-- through the API-key-protected setup endpoint.

CREATE TABLE IF NOT EXISTS admin_credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT,
  ip TEXT
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);

-- The rest of the application uses the stable single-owner id 'owner'. Keep a
-- matching users row so the password/session foreign keys are valid.
INSERT OR IGNORE INTO users (id, email, role) VALUES ('owner', NULL, 'owner');
