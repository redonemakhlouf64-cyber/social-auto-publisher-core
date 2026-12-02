/**
 * Worker-side client for the optional isolated browser bridge.
 *
 * The bridge is disabled by default. When enabled, every request is signed
 * with a shared secret and a timestamp + nonce (replay protection). The
 * frontend never receives the bridge secret or raw browser/cookie data.
 */

import type { Env } from '../types';

export class BridgeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

export class BrowserBridgeClient {
  private readonly baseUrl: string;
  private readonly secret: string;

  constructor(env: Env) {
    this.baseUrl = (env.BROWSER_BRIDGE_URL || '').replace(/\/$/, '');
    this.secret = env.BROWSER_BRIDGE_SECRET || '';
  }

  static enabled(env: Env): boolean {
    return env.BROWSER_BRIDGE_ENABLED === 'true' && Boolean(env.BROWSER_BRIDGE_URL && env.BROWSER_BRIDGE_SECRET);
  }

  private async signature(timestamp: string, nonce: string, method: string, path: string, body: string): Promise<string> {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(this.secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const payload = `${timestamp}.${nonce}.${method.toUpperCase()}.${path}.${body}`;
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async request<T>(method: string, path: string, body?: unknown, timeoutMs = 8000): Promise<T> {
    if (!this.baseUrl || !this.secret) throw new BridgeError('BRIDGE_NOT_CONFIGURED', 'Browser bridge is not configured.', 503);
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const timestamp = Date.now().toString();
    const nonce = crypto.randomUUID();
    const signature = await this.signature(timestamp, nonce, method, path, rawBody);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(rawBody ? { 'Content-Type': 'application/json' } : {}),
          'X-Bridge-Timestamp': timestamp,
          'X-Bridge-Nonce': nonce,
          'X-Bridge-Signature': signature,
        },
        body: rawBody || undefined,
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const err = data.error as { code?: string; message?: string } | undefined;
        throw new BridgeError(err?.code || 'BRIDGE_ERROR', err?.message || 'Browser bridge request failed.', res.status);
      }
      return data as T;
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new BridgeError('BRIDGE_TIMEOUT', 'Browser bridge did not respond in time.', 504);
      }
      throw new BridgeError('BRIDGE_OFFLINE', 'Browser bridge is offline.', 502);
    } finally {
      clearTimeout(timer);
    }
  }

  health() {
    return this.request<Record<string, unknown>>('GET', '/health');
  }

  listProfiles() {
    return this.request<{ profiles: unknown[] }>('GET', '/profiles');
  }

  createProfile(input: { platform: string; accountId?: string | null; label: string }) {
    return this.request<{ profile: Record<string, unknown> }>('POST', '/profiles', input);
  }

  profileAction(id: string, action: 'start' | 'stop' | 'reauth') {
    return this.request<Record<string, unknown>>('POST', `/profiles/${encodeURIComponent(id)}/${action}`);
  }

  deleteProfile(id: string) {
    return this.request<Record<string, unknown>>('DELETE', `/profiles/${encodeURIComponent(id)}`);
  }

  createJob(input: { profileId: string; kind: string; url?: string }) {
    return this.request<{ job: Record<string, unknown> }>('POST', '/jobs', input);
  }

  getJob(id: string) {
    return this.request<{ job: Record<string, unknown> }>('GET', `/jobs/${encodeURIComponent(id)}`);
  }

  cancelJob(id: string) {
    return this.request<Record<string, unknown>>('POST', `/jobs/${encodeURIComponent(id)}/cancel`);
  }
}
