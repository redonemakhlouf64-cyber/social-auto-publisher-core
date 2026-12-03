/**
 * Owner password authentication and server-side sessions.
 *
 * Design notes:
 *  - Passwords are hashed with PBKDF2-HMAC-SHA256 and a random 128-bit salt.
 *  - Session tokens are random, stored only as SHA-256 digests in D1, and are
 *    sent in HttpOnly/Secure/SameSite=Lax cookies.
 *  - Cookie-authenticated state changes require a matching CSRF token header
 *    and a server-stored CSRF digest.
 *  - The existing SAP_API_KEY bearer credential remains valid for API clients.
 */

import type { Database } from '../db';
import type { Env, AdminSession } from '../types';
import { constantTimeEqual, sha256Hex } from '../crypto';

export const SESSION_COOKIE = 'sap_session';
export const CSRF_COOKIE = 'sap_csrf';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 30 * 60 * 1000;

const PASSWORD_ITERATIONS = 600_000;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;
const SESSION_TOUCH_INTERVAL_MS = 60_000;

export class AdminAuthError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdminAuthError';
  }
}

function b64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(input: string): Uint8Array | null {
  try {
    const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function randomToken(length = 32): string {
  return b64urlEncode(randomBytes(length));
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derivePasswordBits(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await derivePasswordBits(password, salt, PASSWORD_ITERATIONS);
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${b64urlEncode(salt)}$${b64urlEncode(derived)}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) return false;
  const salt = b64urlDecode(parts[2]);
  const expected = b64urlDecode(parts[3]);
  if (!salt || !expected) return false;
  const actual = await derivePasswordBits(password, salt, iterations);
  return constantTimeEqualBytes(actual, expected);
}

/**
 * Run a real PBKDF2 derivation even when the account does not exist, so login
 * timing does not reveal which emails are configured.
 */
async function burnPasswordDerivation(password: string): Promise<void> {
  await derivePasswordBits(password, randomBytes(16), PASSWORD_ITERATIONS);
}

export function normaliseEmail(input: unknown): string {
  if (typeof input !== 'string') throw new AdminAuthError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  const email = input.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AdminAuthError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }
  return email;
}

const COMMON_PASSWORDS = new Set([
  'password1234',
  'passwordpassword',
  '123456789012',
  'qwertyuiop12',
  'letmein12345',
]);

export function validatePassword(password: unknown, email?: string): string {
  if (typeof password !== 'string') {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', 'Password must be a string.');
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  if (/^(.)\1+$/.test(password)) {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', 'Password must not be a single repeated character.');
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', 'Choose a less common password.');
  }
  if (email && password.toLowerCase() === email.toLowerCase()) {
    throw new AdminAuthError(400, 'INVALID_PASSWORD', 'Password must not equal the email address.');
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 3) {
    throw new AdminAuthError(
      400,
      'INVALID_PASSWORD',
      'Password must include at least three of: lowercase, uppercase, number, symbol.',
    );
  }
  return password;
}

export async function passwordConfigured(db: Database): Promise<boolean> {
  const row = await db.queryFirst<{ count: number }>('SELECT COUNT(*) AS count FROM admin_credentials');
  return Number(row?.count ?? 0) > 0;
}

/** Verify an email/password pair without revealing which part failed. */
export async function verifyAdminCredentials(
  db: Database,
  emailInput: unknown,
  passwordInput: unknown,
): Promise<{ userId: string; email: string } | null> {
  const email = normaliseEmail(emailInput);
  if (typeof passwordInput !== 'string' || passwordInput.length === 0 || passwordInput.length > PASSWORD_MAX_LENGTH) {
    await burnPasswordDerivation(typeof passwordInput === 'string' ? passwordInput.slice(0, PASSWORD_MAX_LENGTH) : '');
    return null;
  }
  const credential = await db.getAdminCredentialByEmail(email);
  if (!credential) {
    await burnPasswordDerivation(passwordInput);
    return null;
  }
  const valid = await verifyPassword(passwordInput, credential.passwordHash);
  return valid ? { userId: credential.userId, email: credential.email } : null;
}

function cookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value || null;
  }
  return null;
}

export type IssuedSession = {
  session: AdminSession;
  token: string;
  csrfToken: string;
  setCookie: string[];
};

export async function issueAdminSession(
  db: Database,
  userId: string,
  req: Request,
): Promise<IssuedSession> {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const session: AdminSession = {
    id: await sha256Hex(token),
    userId,
    csrfHash: await sha256Hex(csrfToken),
    createdAt,
    lastSeenAt: createdAt,
    expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    revokedAt: null,
    userAgent: req.headers.get('user-agent')?.slice(0, 512) ?? null,
    ip: clientIp(req),
  };
  await db.createAdminSession(session);
  return {
    session,
    token,
    csrfToken,
    setCookie: sessionCookieHeaders(token, csrfToken),
  };
}

export function sessionCookieHeaders(token: string, csrfToken: string): string[] {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return [
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
    `${CSRF_COOKIE}=${csrfToken}; Path=/; Secure; SameSite=Lax; Max-Age=${maxAge}`,
  ];
}

export function clearSessionCookieHeaders(): string[] {
  return [
    `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    `${CSRF_COOKIE}=; Path=/; Secure; SameSite=Lax; Max-Age=0`,
  ];
}

export function clientIp(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || 'unknown';
}

export type AdminSessionContext = {
  userId: string;
  sessionId: string;
  csrfHash: string;
  session: AdminSession;
};

/**
 * Validate a session cookie. Expired, revoked, and idle sessions are rejected;
 * expired/revoked records are cleaned up opportunistically.
 */
export async function getAdminSessionFromRequest(
  db: Database,
  req: Request,
): Promise<AdminSessionContext | null> {
  const token = cookieValue(req.headers.get('cookie'), SESSION_COOKIE);
  if (!token) return null;
  const sessionId = await sha256Hex(token);
  const session = await db.getAdminSession(sessionId);
  if (!session || session.revokedAt) return null;

  const now = Date.now();
  const expiresAt = Date.parse(session.expiresAt);
  const lastSeenAt = Date.parse(session.lastSeenAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || !Number.isFinite(lastSeenAt) || lastSeenAt < now - SESSION_IDLE_MS) {
    await db.revokeAdminSession(sessionId);
    return null;
  }
  if (now - lastSeenAt >= SESSION_TOUCH_INTERVAL_MS) {
    await db.touchAdminSession(sessionId, new Date(now).toISOString());
  }
  return { userId: session.userId, sessionId, csrfHash: session.csrfHash, session };
}

function safeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
}

function originAllowed(req: Request, env: Env): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const requestOrigin = new URL(req.url).origin;
  if (origin === requestOrigin) return true;
  if (env.APP_URL) {
    try {
      if (origin === new URL(env.APP_URL).origin) return true;
    } catch {
      // Ignore a malformed APP_URL; it must not widen the allowed origins.
    }
  }
  return false;
}

/** Enforce CSRF for cookie-authenticated unsafe methods. */
export async function assertSessionCsrf(
  req: Request,
  env: Env,
  auth: AdminSessionContext,
): Promise<void> {
  if (safeMethod(req.method)) return;
  if (!originAllowed(req, env)) {
    throw new AdminAuthError(403, 'CSRF_ORIGIN_REJECTED', 'Request origin is not allowed.');
  }
  const headerToken = req.headers.get('x-csrf-token');
  const cookieToken = cookieValue(req.headers.get('cookie'), CSRF_COOKIE);
  if (!headerToken || !cookieToken || !constantTimeEqual(headerToken, cookieToken)) {
    throw new AdminAuthError(403, 'CSRF_REQUIRED', 'A valid CSRF token is required for this request.');
  }
  const digest = await sha256Hex(headerToken);
  if (!constantTimeEqual(digest, auth.csrfHash)) {
    throw new AdminAuthError(403, 'CSRF_REQUIRED', 'A valid CSRF token is required for this request.');
  }
}

export function appendSetCookies(res: Response, cookies: string[]): Response {
  const headers = new Headers(res.headers);
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(res.body, { status: res.status, headers });
}
