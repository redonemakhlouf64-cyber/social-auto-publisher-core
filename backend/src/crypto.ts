/**
 * Encryption helpers for at-rest credential storage.
 *
 * Uses the Web Crypto API (AES-256-GCM), available in Cloudflare Workers.
 * Derives a key from the ENCRYPTION_KEY secret (64 hex = 32 bytes) via
 * HKDF, then encrypts with a random 96-bit IV prepended to the ciphertext.
 * Output is base64url-encoded: iv|ciphertext|tag (GCM tag is appended by
 * subtle.encrypt in this environment).
 */

const ALG = 'AES-GCM';
const IV_LENGTH = 12; // 96 bits, recommended for GCM

// Key cache keyed by the encryption secret so different secrets never reuse a key.
const keyCache = new Map<string, Promise<CryptoKey>>();

async function importRawKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode('social-auto-publisher-core-v1'),
      iterations: 200_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: ALG, length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function ensureKey(secret: string): Promise<CryptoKey> {
  let promise = keyCache.get(secret);
  if (!promise) {
    promise = importRawKey(secret);
    keyCache.set(secret, promise);
  }
  return promise;
}

function b64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(input: string): Uint8Array {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Encrypt a plaintext string. Returns base64url(iv || ciphertext). */
export async function encrypt(secret: string, plaintext: string): Promise<string> {
  const key = await ensureKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const enc = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt(
    { name: ALG, iv },
    key,
    enc.encode(plaintext),
  );
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return b64urlEncode(combined);
}

/** Decrypt a base64url(iv || ciphertext) string back to plaintext. */
export async function decrypt(secret: string, ciphertextB64: string): Promise<string> {
  const key = await ensureKey(secret);
  const combined = b64urlDecode(ciphertextB64);
  if (combined.length < IV_LENGTH + 1) {
    throw new Error('Ciphertext too short');
  }
  const iv = combined.slice(0, IV_LENGTH);
  const ct = combined.slice(IV_LENGTH);
  const decrypted = await crypto.subtle.decrypt({ name: ALG, iv }, key, ct);
  return new TextDecoder().decode(decrypted);
}

/** Hash a string with SHA-256, return hex. Used for API key hashing. */
export async function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder();
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(input));
  const bytes = new Uint8Array(hash);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison to prevent timing attacks on API keys. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
