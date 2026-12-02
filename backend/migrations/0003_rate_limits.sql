-- 0003: durable, shared API rate limiting.
--
-- One row per bucket (IP or authenticated key) and policy tier. The middleware
-- performs an atomic UPSERT on this table so limits hold across Worker isolates
-- and do not depend on a bearer token supplied before authentication.

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires ON rate_limits(expires_at);
