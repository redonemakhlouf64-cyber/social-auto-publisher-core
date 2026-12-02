-- 0002: unified publishing, delivery tracking, and optional browser-bridge metadata
--
-- Additive migration. Existing posts/accounts/jobs are preserved.

ALTER TABLE posts ADD COLUMN platform_overrides TEXT;

ALTER TABLE post_platform_targets ADD COLUMN uncertain_at TEXT;
ALTER TABLE post_platform_targets ADD COLUMN idempotency_key TEXT;

ALTER TABLE publish_jobs ADD COLUMN idempotency_key TEXT;

ALTER TABLE publish_logs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_targets_idempotency
  ON post_platform_targets(idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency
  ON publish_jobs(idempotency_key);

-- Immutable per-attempt history. publish_logs remains the platform-level
-- success/failure log; this table records the lifecycle of each attempt.
CREATE TABLE IF NOT EXISTS delivery_attempts (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  target_id TEXT NOT NULL REFERENCES post_platform_targets(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES publish_jobs(id) ON DELETE SET NULL,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('x', 'facebook', 'pinterest')),
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('started','success','failed','uncertain','skipped')),
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_delivery_attempts_target ON delivery_attempts(target_id, attempt);
CREATE INDEX IF NOT EXISTS idx_delivery_attempts_post ON delivery_attempts(post_id, created_at);

-- Browser-bridge metadata only. Profile contents and cookies never enter D1.
CREATE TABLE IF NOT EXISTS browser_profiles (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('x', 'facebook', 'pinterest')),
  account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  bridge_profile_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'stopped'
    CHECK (status IN ('stopped','starting','ready','reauth_required','error')),
  last_checked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_browser_profiles_user ON browser_profiles(user_id, platform);

CREATE TABLE IF NOT EXISTS browser_jobs (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id TEXT NOT NULL,
  profile_id TEXT NOT NULL REFERENCES browser_profiles(id) ON DELETE CASCADE,
  post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  target_id TEXT REFERENCES post_platform_targets(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('session_check','verify_url')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','failed','uncertain','cancelled')),
  bridge_job_id TEXT,
  result_url TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_browser_jobs_user ON browser_jobs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_browser_jobs_profile ON browser_jobs(profile_id, created_at);
