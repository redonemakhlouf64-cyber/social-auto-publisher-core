import crypto from 'node:crypto';

const NONCE_TTL_MS = 10 * 60 * 1000;

export function createVerifier({ secret, ttlMs = 5 * 60 * 1000, now = Date.now }) {
  if (!secret) throw new Error('BRIDGE_SECRET is required');
  const seen = new Map();

  function prune() {
    const cutoff = now() - NONCE_TTL_MS;
    for (const [nonce, at] of seen) if (at < cutoff) seen.delete(nonce);
  }

  return function verify({ timestamp, nonce, signature, method, path, body }) {
    if (!timestamp || !nonce || !signature) return { ok: false, code: 'MISSING_SIGNATURE' };
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(now() - ts) > ttlMs) return { ok: false, code: 'STALE_SIGNATURE' };
    prune();
    if (seen.has(nonce)) return { ok: false, code: 'REPLAYED_REQUEST' };
    const payload = `${timestamp}.${nonce}.${String(method).toUpperCase()}.${path}.${body || ''}`;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(signature), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, code: 'INVALID_SIGNATURE' };
    seen.set(nonce, now());
    return { ok: true };
  };
}

export function signRequest({ secret, method, path, body = '', timestamp = Date.now().toString(), nonce = crypto.randomUUID() }) {
  const payload = `${timestamp}.${nonce}.${String(method).toUpperCase()}.${path}.${body}`;
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return { timestamp, nonce, signature };
}
