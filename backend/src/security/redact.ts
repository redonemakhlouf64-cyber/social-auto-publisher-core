/**
 * Redaction helpers for persisted platform errors and operational logs.
 *
 * Platform error bodies are useful for diagnosis, but they can contain bearer
 * tokens, OAuth codes, cookies, API keys, or account identifiers. Persisted
 * errors are bounded and redacted; raw response bodies are never written to D1.
 */

const MAX_ERROR_MESSAGE = 500;
const MAX_ERROR_CODE = 64;

const REDACTED = '[REDACTED]';

function redactHeaderLikeSecrets(text: string): string {
  return text
    .replace(/((?:proxy-)?authorization\s*:\s*)([^\r\n]+)/gi, `$1${REDACTED}`)
    .replace(/((?:set-)?cookie\s*:\s*)([^\r\n]+)/gi, `$1${REDACTED}`);
}

function redactTokenWords(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
    .replace(/\bBasic\s+[A-Za-z0-9+/=-]+/gi, `Basic ${REDACTED}`);
}

function redactKeyValues(text: string): string {
  return text.replace(
    /((?:["']?)(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|password|passwd|secret|cookie|set-cookie|authorization|auth)(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}&]+)/gi,
    `$1${REDACTED}`,
  );
}

function redactPersonalData(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    // Long digit runs are commonly account IDs or phone numbers. Keep short
    // values such as HTTP status codes and retry delays readable.
    .replace(/\b\d{10,}\b/g, '[REDACTED_NUMBER]');
}

function stripControlCharacters(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    const control = code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127;
    if (!control) out += char;
  }
  return out;
}

/** Bound and redact an arbitrary error/message before persistence or logging. */
export function sanitizeErrorText(value: unknown, maxLength = MAX_ERROR_MESSAGE): string {
  if (value === undefined || value === null) return '';
  const raw = String(value);
  const cleaned = stripControlCharacters(
    redactPersonalData(redactKeyValues(redactTokenWords(redactHeaderLikeSecrets(raw)))),
  )
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.slice(0, Math.max(1, maxLength));
}

/** Keep an error code stable and bounded; never allow arbitrary upstream text. */
export function sanitizeErrorCode(value: unknown): string {
  const raw = String(value ?? 'UNKNOWN').trim().toUpperCase();
  const normalized = raw.replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return (normalized || 'UNKNOWN').slice(0, MAX_ERROR_CODE);
}

/** Convert an adapter result's raw response into a bounded, redacted diagnostic. */
export function sanitizeRawResponse(value: unknown, maxLength = 1_000): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return sanitizeErrorText(text, maxLength) || null;
}

/** Recursively redact string values before storing structured audit metadata. */
export function sanitizeMetadata(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (typeof value === 'string') return sanitizeErrorText(value, 1_000);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeMetadata(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      const safeKey = sanitizeErrorText(key, 100);
      const sensitiveKey =
        /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|password|passwd|secret|cookie|set-cookie|authorization|auth)$/i.test(key);
      out[safeKey] = sensitiveKey ? REDACTED : sanitizeMetadata(item, depth + 1);
    }
    return out;
  }
  return sanitizeErrorText(value, 1_000);
}

export { MAX_ERROR_MESSAGE };
