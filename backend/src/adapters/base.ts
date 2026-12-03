/**
 * Base classes and error types for social network adapters.
 * Every adapter implements SocialAdapter (see types.ts).
 */

import type { PublishResult, Platform } from '../types';
import { decrypt } from '../crypto';
import { sanitizeErrorText, sanitizeRawResponse } from '../security/redact';
import { externalRequestSignal } from '../security/http';

export class AdapterError extends Error {
  constructor(
    public readonly platform: Platform,
    public readonly code: string,
    message: string,
    public readonly statusCode?: number,
    public readonly retryable: boolean = false,
    public readonly raw?: unknown,
  ) {
    super(`[${platform}] ${code}: ${message}`);
    this.name = 'AdapterError';
  }
}

/** Thrown when the platform is not configured (missing OAuth credentials). */
export class NotConfiguredError extends AdapterError {
  constructor(platform: Platform, detail?: string) {
    super(platform, 'NOT_CONFIGURED', detail || `Platform ${platform} is not configured. Set its OAuth credentials.`);
  }
}

/** Thrown when credentials are missing/expired for a connected account. */
export class CredentialsError extends AdapterError {
  constructor(platform: Platform, message: string, retryable = false) {
    super(platform, 'CREDENTIALS_ERROR', message, undefined, retryable);
  }
}

/** Thrown when the platform API returns a rate-limit response. */
export class RateLimitError extends AdapterError {
  constructor(platform: Platform, message: string, retryAfterSeconds?: number) {
    super(platform, 'RATE_LIMIT', message, 429, true);
    this.retryAfterSeconds = retryAfterSeconds;
  }
  declare retryAfterSeconds?: number;
}

/**
 * The platform may have accepted the request, but the adapter cannot prove it
 * (e.g. a successful response had no ID). Never retry this automatically.
 */
export class UncertainPublishError extends AdapterError {
  constructor(platform: Platform, code: string, message: string, raw?: unknown) {
    super(platform, code, message, undefined, false, raw);
    this.name = 'UncertainPublishError';
  }
}

/**
 * Decrypt a token stored in social_accounts. In tests (and any deployment
 * without ENCRYPTION_KEY) the value is already plaintext, so return it as-is.
 * Production always has ENCRYPTION_KEY because account tokens are encrypted
 * before storage.
 */
export async function decryptStoredToken(
  platform: Platform,
  env: { ENCRYPTION_KEY?: string },
  value: string,
): Promise<string> {
  if (!env.ENCRYPTION_KEY) return value;
  try {
    return await decrypt(env.ENCRYPTION_KEY, value);
  } catch {
    throw new CredentialsError(platform, 'Stored credentials could not be decrypted. Reconnect the account.');
  }
}

/** Result-normalising helper so adapters return a consistent shape. */
export function okResult(
  platform: Platform,
  opts: { platformPostId?: string | null; platformUrl?: string | null; publishedAt?: string | null; rawResponse?: unknown },
): PublishResult {
  return {
    platform,
    status: 'success',
    platformPostId: opts.platformPostId ?? null,
    platformUrl: opts.platformUrl ?? null,
    publishedAt: opts.publishedAt ?? new Date().toISOString(),
    rawResponse: opts.rawResponse ? JSON.stringify(opts.rawResponse) : null,
  };
}

export function failResult(
  platform: Platform,
  err: Error,
): PublishResult {
  const code = err instanceof AdapterError ? err.code : 'UNKNOWN';
  return {
    platform,
    status: 'failed',
    platformPostId: null,
    platformUrl: null,
    errorCode: code,
    errorMessage: sanitizeErrorText(err.message),
    rawResponse: err instanceof AdapterError ? sanitizeRawResponse(err.raw) : null,
  };
}

/** Small HTTP fetch wrapper with rate-limit detection. */
export async function platformFetch(
  platform: Platform,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, {
    ...init,
    signal: externalRequestSignal(init?.signal),
  });
  if (res.status === 429 || res.status === 403) {
    const retryAfter = res.headers.get('Retry-After') || res.headers.get('x-rate-limit-reset');
    const retryAfterSeconds = retryAfter ? parseInt(retryAfter, 10) : undefined;
    const body = await res.text().catch(() => '');
    throw new RateLimitError(
      platform,
      `Platform rate-limited (HTTP ${res.status}). ${body.slice(0, 200)}`,
      retryAfterSeconds,
    );
  }
  if (res.status >= 400) {
    const body = await res.text().catch(() => '');
    throw new AdapterError(
      platform,
      'API_ERROR',
      `Platform API returned HTTP ${res.status}: ${body.slice(0, 300)}`,
      res.status,
      res.status >= 500,
      body,
    );
  }
  return res;
}
