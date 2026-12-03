/**
 * X / Twitter adapter.
 *
 * Auth: OAuth 1.0a (user context, read + write).
 * Publish: X API v2 POST /2/tweets.
 * Media: upload.twitter.com/1.1/media/upload.json (simple upload, base64).
 * Multiple images: up to 4 per tweet via media_ids.
 *
 * Never simulates a browser login. All calls go through the official API.
 */

import type {
  SocialAdapter,
  AdapterPublishInput,
  PublishResult,
  Platform,
  SocialAccount,
  AdapterTokenResult,
  AdapterConnectResult,
} from '../types';
import {
  AdapterError,
  NotConfiguredError,
  CredentialsError,
  RateLimitError,
  UncertainPublishError,
  okResult,
  platformFetch,
  decryptStoredToken,
} from './base';
import { Database } from '../db';
import { encrypt, decrypt } from '../crypto';

const API_BASE = 'https://api.x.com';
const UPLOAD_BASE = 'https://upload.twitter.com';
const API_VERSION = '2';

/* ------------------------------------------------------------------ */
/* OAuth 1.0a signer                                                  */
/* ------------------------------------------------------------------ */

function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => {
    const map: Record<string, string> = {
      "'": '%27',
      '!': '%21',
      '(': '%28',
      ')': '%29',
      '*': '%2A',
    };
    return map[c];
  });
}

function hmacSha1Base64(key: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  return crypto.subtle
    .importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
    .then((cryptoKey) => crypto.subtle.sign('HMAC', cryptoKey, enc.encode(data)))
    .then((buf) => {
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    });
}

async function oauth1Signature(
  method: string,
  url: string,
  params: Record<string, string>,
  consumerSecret: string,
  tokenSecret: string,
): Promise<string> {
  const encoded = Object.entries(params)
    .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
    .sort()
    .join('&');
  const baseString = `${method.toUpperCase()}&${percentEncode(url)}&${percentEncode(encoded)}`;
  const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret ?? '')}`;
  return hmacSha1Base64(signingKey, baseString);
}

function oauth1Header(
  params: Record<string, string>,
  signature: string,
): string {
  const parts = [
    ...Object.entries(params).map(
      ([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`,
    ),
    `oauth_signature="${percentEncode(signature)}"`,
  ];
  return `OAuth ${parts.join(', ')}`;
}

function oauth1Client(
  consumerKey: string,
  consumerSecret: string,
  token?: string,
  tokenSecret?: string,
) {
  return {
    async get(url: string, query: Record<string, string> = {}): Promise<Response> {
      const oauthParams: Record<string, string> = {
        oauth_consumer_key: consumerKey,
        oauth_nonce: crypto.randomUUID().replace(/-/g, ''),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
      };
      if (token) oauthParams.oauth_token = token;
      const allParams = { ...oauthParams, ...query };
      const sig = await oauth1Signature('GET', url, allParams, consumerSecret, tokenSecret ?? '');
      const header = oauth1Header(oauthParams, sig);
      const qs = Object.entries(query)
        .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
        .join('&');
      const fullUrl = `${url}${qs ? `?${qs}` : ''}`;
      return platformFetch('x', fullUrl, { headers: { Authorization: header } });
    },
    async postForm(url: string, bodyParams: Record<string, string>): Promise<Response> {
      const oauthParams: Record<string, string> = {
        oauth_consumer_key: consumerKey,
        oauth_nonce: crypto.randomUUID().replace(/-/g, ''),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
      };
      if (token) oauthParams.oauth_token = token;
      const allParams = { ...oauthParams, ...bodyParams };
      const sig = await oauth1Signature('POST', url, allParams, consumerSecret, tokenSecret ?? '');
      const header = oauth1Header(oauthParams, sig);
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(bodyParams)) form.set(k, v);
      return platformFetch('x', url, {
        method: 'POST',
        headers: {
          Authorization: header,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form,
      });
    },
    async postJson(url: string, body: Record<string, unknown>): Promise<Response> {
      const oauthParams: Record<string, string> = {
        oauth_consumer_key: consumerKey,
        oauth_nonce: crypto.randomUUID().replace(/-/g, ''),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
      };
      if (token) oauthParams.oauth_token = token;
      // OAuth 1.0a signs query/form parameters. A JSON body is not part of the
      // signature base string, so only the OAuth parameters are included here.
      const sig = await oauth1Signature('POST', url, oauthParams, consumerSecret, tokenSecret ?? '');
      return platformFetch('x', url, {
        method: 'POST',
        headers: {
          Authorization: oauth1Header(oauthParams, sig),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    },
    async postMultipart(url: string, fields: Record<string, string>, file?: { name: string; data: Uint8Array; type: string }): Promise<Response> {
      const oauthParams: Record<string, string> = {
        oauth_consumer_key: consumerKey,
        oauth_nonce: crypto.randomUUID().replace(/-/g, ''),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
      };
      if (token) oauthParams.oauth_token = token;
      const sig = await oauth1Signature('POST', url, oauthParams, consumerSecret, tokenSecret ?? '');
      const header = oauth1Header(oauthParams, sig);
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      if (file) form.append('media', new Blob([file.data], { type: file.type }), file.name);
      return platformFetch('x', url, {
        method: 'POST',
        headers: { Authorization: header },
        body: form,
      });
    },
  };
}

function parseOAuth1Query(body: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of body.split('&')) {
    const [k, ...rest] = pair.split('=');
    if (k !== undefined) params[k] = decodeURIComponent(rest.join('='));
  }
  return params;
}

/* ------------------------------------------------------------------ */
/* XAdapter                                                           */
/* ------------------------------------------------------------------ */

export class XAdapter implements SocialAdapter {
  readonly platform: Platform = 'x';

  // Pending OAuth 1.0a request tokens: oauth_token -> oauth_token_secret.
  // Needed by the callback step to complete the access-token exchange.
  private requestTokens = new Map<string, string>();

  constructor(
    private readonly env: {
      TWITTER_CONSUMER_KEY?: string;
      TWITTER_CONSUMER_SECRET?: string;
      APP_URL?: string;
      ENCRYPTION_KEY?: string;
      DB?: D1Database;
    },
  ) {}

  private requireCreds(): void {
    if (!this.env.TWITTER_CONSUMER_KEY || !this.env.TWITTER_CONSUMER_SECRET) {
      throw new NotConfiguredError('x', 'Set TWITTER_CONSUMER_KEY and TWITTER_CONSUMER_SECRET.');
    }
  }

  async connect(state: string): Promise<AdapterConnectResult> {
    this.requireCreds();
    const appUrl = this.env.APP_URL ?? 'http://localhost:8788';
    const cb = `${appUrl}/api/v1/auth/x/callback`;
    const client = oauth1Client(this.env.TWITTER_CONSUMER_KEY!, this.env.TWITTER_CONSUMER_SECRET!);
    // Step 1 of OAuth 1.0a: obtain a request token (server-side, signed).
    const res = await client.postForm(`${API_BASE}/oauth/request_token`, {
      oauth_callback: cb,
    });
    const body = await res.text();
    const parsed = parseOAuth1Query(body);
    if (!parsed.oauth_token || !parsed.oauth_token_secret) {
      throw new CredentialsError('x', 'Failed to obtain request token from X.');
    }
    // Persist the request-token secret: Worker isolates are not durable, so an
    // in-memory map would lose it before the callback request arrives.
    if (this.env.DB) {
      const db = new Database(this.env.DB);
      const encrypted = Boolean(this.env.ENCRYPTION_KEY);
      await db.setSetting(this.requestKey(parsed.oauth_token), JSON.stringify({
        secret: encrypted
          ? await encrypt(this.env.ENCRYPTION_KEY!, parsed.oauth_token_secret)
          : parsed.oauth_token_secret,
        encrypted,
        createdAt: Date.now(),
      }));
    } else {
      this.requestTokens.set(parsed.oauth_token, parsed.oauth_token_secret);
    }
    // Step 2: redirect the user to Twitter to authorize the request token.
    const authorizationUrl = `${API_BASE}/oauth/authenticate?oauth_token=${parsed.oauth_token}`;
    return { authorizationUrl, state };
  }

  private requestKey(oauthToken: string): string {
    return `oauth1_request:${oauthToken}`;
  }

  async handleCallback(params: Record<string, string>): Promise<AdapterTokenResult> {
    this.requireCreds();
    const oauthToken = params.oauth_token;
    const oauthVerifier = params.oauth_verifier;
    if (!oauthToken || !oauthVerifier) {
      throw new CredentialsError('x', 'Missing oauth_token or oauth_verifier in callback.');
    }
    let oauthTokenSecret = this.requestTokens.get(oauthToken);
    if (oauthTokenSecret) {
      this.requestTokens.delete(oauthToken);
    } else if (this.env.DB) {
      const db = new Database(this.env.DB);
      const raw = await db.getSetting(this.requestKey(oauthToken));
      if (raw) {
        await db.deleteSetting(this.requestKey(oauthToken));
        try {
          const stored = JSON.parse(raw) as { secret: string; encrypted: boolean; createdAt: number };
          if (Date.now() - stored.createdAt <= 15 * 60 * 1000) {
            oauthTokenSecret = stored.encrypted && this.env.ENCRYPTION_KEY
              ? await decrypt(this.env.ENCRYPTION_KEY, stored.secret)
              : stored.secret;
          }
        } catch {
          oauthTokenSecret = undefined;
        }
      }
    }
    if (!oauthTokenSecret) {
      throw new CredentialsError('x', 'Unknown or expired request token. Reconnect the account.');
    }
    const client = oauth1Client(
      this.env.TWITTER_CONSUMER_KEY!,
      this.env.TWITTER_CONSUMER_SECRET!,
      oauthToken,
      oauthTokenSecret,
    );
    const res = await client.postForm(`${API_BASE}/oauth/access_token`, {
      oauth_verifier: oauthVerifier,
    });
    const body = await res.text();
    const parsed = parseOAuth1Query(body);
    if (!parsed.oauth_token || !parsed.oauth_token_secret) {
      throw new CredentialsError('x', 'Failed to obtain access token from X.');
    }
    return {
      accessToken: parsed.oauth_token,
      // X OAuth 1.0a has no refresh token, but the per-token secret is a
      // credential. Store it in the encrypted refresh-token column so it is
      // never persisted in plaintext.
      refreshToken: parsed.oauth_token_secret,
      platformAccountId: parsed.user_id ?? '',
      platformAccountName: parsed.screen_name ?? null,
      metadata: null,
    };
  }

  async publish(input: AdapterPublishInput): Promise<PublishResult> {
    this.requireCreds();
    const account = input.account;
    const token = await decryptStoredToken('x', this.env, account.accessTokenEncrypted);
    const tokenSecret = account.refreshTokenEncrypted
      ? await decryptStoredToken('x', this.env, account.refreshTokenEncrypted)
      : (account.metadata ? JSON.parse(account.metadata) as { oauthTokenSecret?: string } : {}).oauthTokenSecret;
    if (!token) throw new CredentialsError('x', 'No access token for this X account.');

    const client = oauth1Client(
      this.env.TWITTER_CONSUMER_KEY!,
      this.env.TWITTER_CONSUMER_SECRET!,
      token,
      tokenSecret,
    );

    const mediaIds: string[] = [];
    if (input.media && input.media.length > 0) {
      // X allows up to 4 images per tweet.
      const toUpload = input.media.slice(0, 4);
      for (const m of toUpload) {
        const id = await uploadMedia(client, m);
        if (id) mediaIds.push(id);
      }
    }

    const override = input.post.platformOverrides?.x;
    const text = override?.text ?? input.post.body;
    const body: Record<string, unknown> = { text };
    if (mediaIds.length) body.media = { media_ids: mediaIds };

    const res = await client.postJson(`${API_BASE}/${API_VERSION}/tweets`, body);

    const data = (await res.json().catch(() => ({}))) as { data?: { id?: string; text?: string }; errors?: unknown };
    if (data.errors) {
      throw new AdapterError('x', 'PUBLISH_ERROR', JSON.stringify(data.errors), res.status, false, data.errors);
    }
    if (!data.data?.id) {
      throw new UncertainPublishError(
        'x',
        'PUBLISH_UNCERTAIN',
        'X returned a successful response without a post ID.',
        data,
      );
    }
    return okResult('x', {
      platformPostId: data.data.id,
      platformUrl: `https://x.com/i/status/${data.data.id}`,
      rawResponse: data,
    });
  }

  async validateCredentials(account: SocialAccount): Promise<{ valid: boolean; reason?: string }> {
    try {
      this.requireCreds();
      const token = await decryptStoredToken('x', this.env, account.accessTokenEncrypted);
      const meta = account.metadata ? JSON.parse(account.metadata) : {};
      const tokenSecret = account.refreshTokenEncrypted
        ? await decryptStoredToken('x', this.env, account.refreshTokenEncrypted)
        : meta.oauthTokenSecret;
      const client = oauth1Client(
        this.env.TWITTER_CONSUMER_KEY!,
        this.env.TWITTER_CONSUMER_SECRET!,
        token,
        tokenSecret,
      );
      const res = await client.get(`${API_BASE}/${API_VERSION}/users/me`);
      return { valid: res.ok, reason: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      return { valid: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

async function uploadMedia(
  client: ReturnType<typeof oauth1Client>,
  media: { filename: string; contentType: string; data: Uint8Array },
): Promise<string | null> {
  try {
    // Simple upload: send base64-encoded media. X accepts images up to 5MB.
    const base64 = btoaFromBytes(media.data);
    const res = await client.postForm(`${UPLOAD_BASE}/1.1/media/upload.json`, {
      media: base64,
    });
    const data = (await res.json().catch(() => ({}))) as { media_id_string?: string; error?: string };
    if (data.error) throw new AdapterError('x', 'UPLOAD_ERROR', data.error, res.status, false, data.error);
    if (!data.media_id_string) {
      // A 2xx upload without an ID cannot be attached to the tweet. Fail before
      // creating the tweet so a media post never silently degrades to text-only.
      throw new AdapterError(
        'x',
        'UPLOAD_ERROR',
        'X returned a successful media upload response without a media ID.',
        res.status,
        true,
        data,
      );
    }
    return data.media_id_string;
  } catch (err) {
    if (err instanceof RateLimitError) throw err;
    throw new AdapterError('x', 'UPLOAD_ERROR', err instanceof Error ? err.message : String(err), undefined, true);
  }
}

function btoaFromBytes(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
