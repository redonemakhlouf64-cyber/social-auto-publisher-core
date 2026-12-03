/**
 * Durable, shared rate limiting backed by D1.
 *
 * The table is updated with a single atomic UPSERT per request. Multiple Worker
 * isolates therefore observe the same counter; the in-memory map is only a
 * fail-safe for a missing/unavailable rate-limit table and is never the primary
 * limiter.
 */

import type { Database } from '../db';
import { sanitizeErrorText } from '../security/redact';

export type RateLimitPolicy = {
  /** Stable policy name, included in the bucket key. */
  name: string;
  limit: number;
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfter: number;
  source: 'd1' | 'memory';
};

const DEFAULT_WINDOW_MS = 60_000;
const UNAUTHENTICATED_LIMIT = 120;
const AUTHENTICATED_LIMIT = 120;
const SENSITIVE_LIMIT = 20;

const memory = new Map<string, { windowStart: number; count: number }>();

function policy(name: string, limit: number, windowMs = DEFAULT_WINDOW_MS): RateLimitPolicy {
  return { name, limit, windowMs };
}

export function unauthenticatedPolicy(): RateLimitPolicy {
  return policy('ip-general', UNAUTHENTICATED_LIMIT);
}

/** Public OAuth callbacks are unauthenticated; give them a tighter IP bucket. */
export function publicCallbackPolicy(): RateLimitPolicy {
  return policy('public-callback', 30);
}

/** Password login: slow brute force from a single IP. */
export function loginIpPolicy(): RateLimitPolicy {
  return policy('login-ip', 20, 15 * 60_000);
}

/** Password login: independent per-account bucket so rotating IPs is not enough. */
export function loginAccountPolicy(): RateLimitPolicy {
  return policy('login-account', 10, 15 * 60_000);
}

/** Sensitive mutation routes get a tighter authenticated-key bucket. */
export function authenticatedPolicy(method: string, pathname: string): RateLimitPolicy {
  const path = pathname.toLowerCase();
  const m = method.toUpperCase();
  const sensitive =
    /^\/api\/v1\/publish(?:\/|$)/.test(path) ||
    /\/publish$/.test(path) ||
    /\/retry(?:\/|$)/.test(path) ||
    /\/reconcile$/.test(path) ||
    (m === 'POST' && /^\/api\/v1\/media(?:\/|$)/.test(path)) ||
    /\/integrations\/[^/]+\/(?:connect|disconnect)$/.test(path) ||
    /^\/api\/v1\/browser(?:\/|$)/.test(path);
  return sensitive
    ? policy('key-sensitive', SENSITIVE_LIMIT)
    : policy('key-general', AUTHENTICATED_LIMIT);
}

function windowStartFor(now: number, windowMs: number): number {
  return Math.floor(now / windowMs) * windowMs;
}

function memoryConsume(bucket: string, p: RateLimitPolicy, now: number): RateLimitResult {
  const windowStart = windowStartFor(now, p.windowMs);
  const entry = memory.get(bucket);
  const current = !entry || entry.windowStart !== windowStart
    ? { windowStart, count: 1 }
    : { windowStart, count: entry.count + 1 };
  memory.set(bucket, current);
  const resetAt = windowStart + p.windowMs;
  const allowed = current.count <= p.limit;
  return {
    allowed,
    limit: p.limit,
    remaining: Math.max(0, p.limit - current.count),
    resetAt,
    retryAfter: allowed ? 0 : Math.max(1, Math.ceil((resetAt - now) / 1000)),
    source: 'memory',
  };
}

export async function consumeRateLimit(
  db: Database,
  bucket: string,
  p: RateLimitPolicy,
  now = Date.now(),
): Promise<RateLimitResult> {
  const windowStart = windowStartFor(now, p.windowMs);
  const expiresAt = windowStart + p.windowMs;

  try {
    const res = await db.query(
      `INSERT INTO rate_limits (bucket, window_start, count, expires_at)
       VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start <> ?2 THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN rate_limits.window_start <> ?2 THEN ?2 ELSE rate_limits.window_start END,
         expires_at = CASE WHEN rate_limits.window_start <> ?2 THEN ?3 ELSE rate_limits.expires_at END
       RETURNING count, expires_at`,
      [bucket, windowStart, expiresAt],
    );
    const row = (res.results as Array<{ count: number; expires_at: number }> | undefined)?.[0];
    const count = Number(row?.count ?? 1);
    const resetAt = Number(row?.expires_at ?? expiresAt);
    const allowed = count <= p.limit;
    return {
      allowed,
      limit: p.limit,
      remaining: Math.max(0, p.limit - count),
      resetAt,
      retryAfter: allowed ? 0 : Math.max(1, Math.ceil((resetAt - now) / 1000)),
      source: 'd1',
    };
  } catch (err) {
    // A missing migration or D1 outage must not make the API unauthenticated.
    // Fall back to the in-isolate counter and emit only a sanitized diagnostic.
    console.error('Durable rate limit unavailable; using in-memory fallback:', sanitizeErrorText(err));
    return memoryConsume(bucket, p, now);
  }
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
  };
}
