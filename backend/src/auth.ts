/**
 * Authentication helpers:
 *  - API key authentication (Bearer SAP_API_KEY)
 *  - OAuth state generation/validation
 *  - Session cookie signing/verification
 */

import type { Env } from './types';
import { sha256Hex, constantTimeEqual } from './crypto';

export const SESSION_COOKIE = 'sap_session';
export const API_KEY_HEADER = 'authorization';

/** Async version of verifyApiKey using subtle crypto. */
export async function verifyApiKeyAsync(env: Env, token?: string): Promise<boolean> {
  const expected = env.SAP_API_KEY;
  if (!expected || !token) return false;
  const prefix = 'Bearer ';
  const raw = token.startsWith(prefix) ? token.slice(prefix.length) : token;
  const [incomingHash, expectedHash] = await Promise.all([
    sha256Hex(raw),
    sha256Hex(expected),
  ]);
  return constantTimeEqual(incomingHash, expectedHash);
}

/** Extract the bearer token from the Authorization header. */
export function extractBearerToken(headers: Headers): string | undefined {
  const auth = headers.get(API_KEY_HEADER);
  if (!auth) return undefined;
  return auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
}

/** Generate a random OAuth state value. */
export function generateState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Generate a PKCE code verifier (43-128 chars, [A-Za-z0-9-._~]). */
export function generateCodeVerifier(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64urlNoPad(bytes);
}

function b64urlNoPad(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Sign a session value (HMAC-SHA256 over payload + secret). Returns payload.signature. */
export async function signSession(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  const sigB64 = b64urlNoPad(new Uint8Array(sig));
  return `${payload}.${sigB64}`;
}

/** Verify a signed session payload. Returns the payload if valid, null otherwise. */
export async function verifySession(signed: string, secret: string): Promise<string | null> {
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = signed.slice(0, dot);
  const sig = signed.slice(dot + 1);
  const expected = await signSession(payload, secret);
  // expected is payload.sig; compare just the signature part.
  const expectedSig = expected.slice(expected.lastIndexOf('.') + 1);
  return constantTimeEqual(sig, expectedSig) ? payload : null;
}
