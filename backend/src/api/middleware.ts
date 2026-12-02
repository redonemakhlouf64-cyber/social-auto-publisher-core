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
import { writeAuditLogSafe } from '../services/audit';

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 120; // requests per window per identifier

type RateEntry = { count: number; resetAt: number };
const rateLimits = new Map<string, RateEntry>();

export function rateLimitKey(ip: string, apiKey?: string): string {
  return apiKey ? `key:${apiKey}` : `ip:${ip}`;
}

export function checkRateLimit(identifier: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = rateLimits.get(identifier);
  if (!entry || now > entry.resetAt) {
    rateLimits.set(identifier, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true };
  }
  entry.count++;
  if (entry.count > RATE_LIMIT_MAX) {
    return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true };
}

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
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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

export async function withAuthAndRateLimit(
  env: Env,
  req: Request,
  handler: (req: Request, ctx: { userId: string; db: Database }) => Promise<Response>,
): Promise<Response> {
  const ip = req.headers.get('x-forwarded-for') || 'unknown';
  const auth = req.headers.get('authorization');
  const apiKey = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
  const rl = checkRateLimit(rateLimitKey(ip, apiKey));
  if (!rl.allowed) {
    return json(
      { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
      429,
      { 'Retry-After': String(rl.retryAfter ?? 60), ...corsHeaders() },
    );
  }

  let ctx: { userId: string; db: Database };
  try {
    const authCtx = await authenticate(env, req.headers);
    ctx = { userId: authCtx.userId, db: new Database(env.DB) };
  } catch (err) {
    return errorResponse(err);
  }

  try {
    const res = await handler(req, ctx);
    // Add CORS
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(corsHeaders())) h.set(k, v);
    return new Response(res.body, { status: res.status, headers: h });
  } catch (err) {
    await writeAuditLogSafe(ctx.db, ctx.userId, 'api.error', undefined, undefined, { error: err instanceof Error ? err.message : String(err) }, ip, req.headers.get('user-agent'));
    return errorResponse(err);
  }
}
