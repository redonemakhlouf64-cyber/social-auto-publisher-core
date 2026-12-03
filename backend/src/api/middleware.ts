/**
 * API middleware:
 *  - JSON body parsing with size limit
 *  - API key authentication
 *  - Simple in-memory rate limiting (per IP + per API key)
 *  - CORS
 *  - Consistent error responses (never leak secrets/stack traces)
 *  - Audit logging
 */

import type { Env } from '../types';
import { Database } from '../db';
import { sha256Hex } from '../crypto';
import { writeAuditLogSafe } from '../services/audit';
import {
  authenticatedPolicy,
  consumeRateLimit,
  publicCallbackPolicy,
  rateLimitHeaders,
  unauthenticatedPolicy,
  type RateLimitResult,
} from '../services/rateLimit';
import {
  AdminAuthError,
  assertSessionCsrf,
  getAdminSessionFromRequest,
} from '../services/adminAuth';

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    public message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return json({ error: { code: err.code, message: err.message, details: err.details } }, err.statusCode);
  }
  if (err instanceof AdminAuthError) {
    return json({ error: { code: err.code, message: err.message } }, err.statusCode);
  }
  if (err instanceof Error) {
    // Missing AI credentials are a configuration problem, not a crash. Return
    // a clear, actionable response instead of a generic 500.
    if (err.name === 'NotConfiguredProviderError') {
      return json({ error: { code: 'AI_PROVIDER_NOT_CONFIGURED', message: err.message } }, 503);
    }
    if (err.name === 'AIProviderError') {
      const status = (err as Error & { statusCode?: number }).statusCode;
      const httpStatus = status && status >= 400 && status < 600 ? status : 502;
      return json(
        { error: { code: 'AI_PROVIDER_ERROR', message: 'The AI provider request failed. Check the provider key and try again.' } },
        httpStatus,
      );
    }
    if (err.name === 'AdapterError') {
      return adapterErrorResponse(err as Error & { code?: string });
    }
    const validation = validationMessage(err.message);
    if (validation) {
      return json({ error: { code: 'VALIDATION_ERROR', message: validation } }, 400);
    }
    // Never leak stack traces or internal details to the client.
    return json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } }, 500);
  }
  return json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } }, 500);
}

function adapterErrorResponse(err: Error & { code?: string }): Response {
  switch (err.code) {
    case 'NOT_CONFIGURED':
      // Message is authored by us and names the missing credential, never a value.
      return json({ error: { code: 'PLATFORM_NOT_CONFIGURED', message: err.message } }, 503);
    case 'RATE_LIMIT':
      return json(
        { error: { code: 'PLATFORM_RATE_LIMITED', message: 'The platform rate-limited this request. Retry later.' } },
        429,
      );
    case 'CREDENTIALS_ERROR':
      return json(
        { error: { code: 'PLATFORM_CREDENTIALS_INVALID', message: 'The connected account credentials are invalid or expired. Reconnect the account.' } },
        401,
      );
    case 'EMPTY_POST':
    case 'NO_MEDIA':
    case 'NO_MEDIA_URL':
      return json({ error: { code: 'VALIDATION_ERROR', message: err.message } }, 400);
    default:
      // Never echo raw platform responses; they can contain account details.
      return json({ error: { code: 'PLATFORM_ERROR', message: 'The platform API request failed.' } }, 502);
  }
}

function validationMessage(message: string): string | null {
  switch (message) {
    case 'MISSING_TOPIC_OR_PLATFORM':
      return 'topic and platform are required.';
    case 'MISSING_PLATFORM':
      return 'platform is required.';
    case 'MISSING_TOPIC':
      return 'topic is required.';
    case 'MISSING_ORIGINAL_OR_PLATFORM':
      return 'original and platform are required.';
    case 'MISSING_ARTICLE':
      return 'article is required.';
    case 'UNKNOWN_GENERATE_TYPE':
      return 'Unknown generate type.';
    case 'MISSING_OAUTH_STATE':
      return 'OAuth state is missing. Start the connection again from the dashboard.';
    case 'INVALID_OAUTH_STATE':
      return 'OAuth state is invalid. Start the connection again from the dashboard.';
    case 'EXPIRED_OAUTH_STATE':
      return 'OAuth state expired. Start the connection again from the dashboard.';
    default:
      return null;
  }
}

export function corsHeaders(origin?: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key',
    'Access-Control-Max-Age': '86400',
  };
}

export async function authenticate(env: Env, headers: Headers): Promise<{ userId: string }> {
  const auth = headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header. Use Bearer <SAP_API_KEY>.');
  }
  const token = auth.slice(7);
  const { sha256Hex, constantTimeEqual } = await import('../crypto');
  const expected = env.SAP_API_KEY;
  if (!expected) throw new ApiError(500, 'SERVER_NOT_CONFIGURED', 'API key not configured on server.');
  const [incomingHash, expectedHash] = await Promise.all([sha256Hex(token), sha256Hex(expected)]);
  if (!constantTimeEqual(incomingHash, expectedHash)) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Invalid API key.');
  }
  return { userId: 'owner' }; // Single-owner self-hosted platform
}

export type RequestAuth = {
  userId: string;
  authMethod: 'api-key' | 'session';
  sessionId?: string;
};

/**
 * Accept either the existing Bearer SAP_API_KEY (for integrations) or a valid
 * owner session cookie (for the dashboard). Cookie-authenticated unsafe
 * methods must also present the CSRF header.
 */
export async function authenticateRequest(env: Env, req: Request): Promise<RequestAuth> {
  const authorization = req.headers.get('authorization');
  if (authorization) {
    const { userId } = await authenticate(env, req.headers);
    return { userId, authMethod: 'api-key' };
  }

  const db = new Database(env.DB);
  const session = await getAdminSessionFromRequest(db, req);
  if (session) {
    await assertSessionCsrf(req, env, session);
    return { userId: session.userId, authMethod: 'session', sessionId: session.sessionId };
  }

  throw new ApiError(
    401,
    'UNAUTHORIZED',
    'Authentication required. Sign in to the dashboard or use Bearer <SAP_API_KEY>.',
  );
}

export async function parseBody<T>(req: Request): Promise<T> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new ApiError(400, 'INVALID_CONTENT_TYPE', 'Content-Type must be application/json.');
  }
  try {
    return (await req.json()) as T;
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
  }
}

function clientIp(req: Request): string {
  // Cloudflare sets this header at the edge. Trust X-Forwarded-For only when the
  // request is not behind Cloudflare (local/miniflare development).
  const cf = req.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || 'unknown';
}

function withResponseHeaders(res: Response, headers: Record<string, string>): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

export function rateLimited(result: RateLimitResult): Response {
  return json(
    { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
    429,
    {
      'Retry-After': String(result.retryAfter || 60),
      ...rateLimitHeaders(result),
      ...corsHeaders(),
    },
  );
}

/** IP-only limiter for public endpoints such as OAuth callbacks. */
export async function withPublicRateLimit(
  env: Env,
  req: Request,
  handler: () => Promise<Response>,
): Promise<Response> {
  const ip = clientIp(req);
  const db = new Database(env.DB);
  const p = publicCallbackPolicy();
  const limit = await consumeRateLimit(db, `ip:${ip}:${p.name}`, p);
  if (!limit.allowed) return rateLimited(limit);
  const headers = { ...rateLimitHeaders(limit), ...corsHeaders() };
  try {
    return withResponseHeaders(await handler(), headers);
  } catch (err) {
    return withResponseHeaders(errorResponse(err), headers);
  }
}

export async function withAuthAndRateLimit(
  env: Env,
  req: Request,
  handler: (req: Request, ctx: { userId: string; authMethod: 'api-key' | 'session'; db: Database }) => Promise<Response>,
): Promise<Response> {
  const ip = clientIp(req);
  const db = new Database(env.DB);

  // First bucket is always IP-based and runs before any bearer token is parsed.
  // Rotating invalid tokens therefore cannot create fresh buckets.
  const ipPolicy = unauthenticatedPolicy();
  const ipLimit = await consumeRateLimit(db, `ip:${ip}:${ipPolicy.name}`, ipPolicy);
  if (!ipLimit.allowed) return rateLimited(ipLimit);

  let ctx: { userId: string; authMethod: 'api-key' | 'session'; db: Database };
  let tokenDigest: string;
  try {
    const authCtx = await authenticateRequest(env, req);
    ctx = { userId: authCtx.userId, authMethod: authCtx.authMethod, db };
    if (authCtx.authMethod === 'api-key') {
      const rawToken = (req.headers.get('authorization') ?? '').slice('Bearer '.length);
      tokenDigest = await sha256Hex(rawToken);
    } else {
      tokenDigest = authCtx.sessionId!;
    }
  } catch (err) {
    return withResponseHeaders(errorResponse(err), {
      ...rateLimitHeaders(ipLimit),
      ...corsHeaders(),
    });
  }

  // Only after successful authentication do we apply a token/session-bound
  // bucket. Store a digest, never the raw API key or session cookie.
  const authPolicy = authenticatedPolicy(req.method, new URL(req.url).pathname);
  const authLimit = await consumeRateLimit(db, `key:${tokenDigest}:${authPolicy.name}`, authPolicy);
  if (!authLimit.allowed) return rateLimited(authLimit);

  const responseHeaders = { ...rateLimitHeaders(authLimit), ...corsHeaders() };

  try {
    const res = await handler(req, ctx);
    return withResponseHeaders(res, responseHeaders);
  } catch (err) {
    await writeAuditLogSafe(
      ctx.db,
      ctx.userId,
      'api.error',
      undefined,
      undefined,
      { error: err instanceof Error ? err.message : String(err) },
      ip,
      req.headers.get('user-agent'),
    );
    return withResponseHeaders(errorResponse(err), responseHeaders);
  }
}
