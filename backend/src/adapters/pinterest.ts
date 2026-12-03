/**
 * Pinterest adapter.
 *
 * Auth: Pinterest OAuth 2.0.
 * API version: v5.
 * Scopes: boards:read, boards:write, pins:read, pins:write, user_accounts:read
 *
 * Official endpoints:
 *   OAuth dialog   https://www.pinterest.com/oauth/
 *   Token exchange POST https://api.pinterest.com/v5/oauth/token
 *   Boards         GET  https://api.pinterest.com/v5/boards
 *   Create pin     POST https://api.pinterest.com/v5/pins
 *   Pin analytics  GET  https://api.pinterest.com/v5/pins/{pin_id}/analytics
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
  UncertainPublishError,
  okResult,
  platformFetch,
  decryptStoredToken,
} from './base';

const API_BASE = 'https://api.pinterest.com/v5';
const OAUTH_BASE = 'https://www.pinterest.com/oauth';

const SCOPES = ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'].join(',');

/* ------------------------------------------------------------------ */
/* PinterestAdapter                                                   */
/* ------------------------------------------------------------------ */

export class PinterestAdapter implements SocialAdapter {
  readonly platform: Platform = 'pinterest';

  constructor(
    private readonly env: {
      PINTEREST_APP_ID?: string;
      PINTEREST_APP_SECRET?: string;
      APP_URL?: string;
      ENCRYPTION_KEY?: string;
    },
  ) {}

  private requireCreds(): void {
    if (!this.env.PINTEREST_APP_ID || !this.env.PINTEREST_APP_SECRET) {
      throw new NotConfiguredError(
        'pinterest',
        'Set PINTEREST_APP_ID and PINTEREST_APP_SECRET.',
      );
    }
  }

  async connect(state: string): Promise<AdapterConnectResult> {
    this.requireCreds();
    const appUrl = this.env.APP_URL ?? 'http://localhost:8788';
    const redirectUri = `${appUrl}/api/v1/auth/pinterest/callback`;
    const params = new URLSearchParams({
      client_id: this.env.PINTEREST_APP_ID!,
      redirect_uri: redirectUri,
      state,
      scope: SCOPES,
      response_type: 'code',
    });
    return {
      authorizationUrl: `${OAUTH_BASE}/?${params.toString()}`,
      state,
    };
  }

  async handleCallback(params: Record<string, string>): Promise<AdapterTokenResult> {
    this.requireCreds();
    const code = params.code;
    const error = params.error;
    if (error) {
      throw new CredentialsError(
        'pinterest',
        `OAuth cancelled or denied: ${params.error_description ?? error}`,
      );
    }
    if (!code) {
      throw new CredentialsError('pinterest', 'Missing authorization code in callback.');
    }

    const appUrl = this.env.APP_URL ?? 'http://localhost:8788';
    const redirectUri = `${appUrl}/api/v1/auth/pinterest/callback`;
    const res = await platformFetch('pinterest', `${API_BASE}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicAuth(this.env.PINTEREST_APP_ID!, this.env.PINTEREST_APP_SECRET!),
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (data.error) {
      throw new CredentialsError('pinterest', data.error_description ?? data.error);
    }
    if (!data.access_token) {
      throw new CredentialsError('pinterest', 'No access token returned by Pinterest.');
    }

    // Fetch the authenticated user's account to get a stable account id.
    // GET /v5/user_account returns one flat Account object.
    const acctRes = await platformFetch('pinterest', `${API_BASE}/user_account`, {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    const account = (await acctRes.json().catch(() => ({}))) as {
      id?: string;
      profile_image?: string;
      username?: string;
      error?: unknown;
    };
    if (account.error || !account.id) {
      throw new CredentialsError('pinterest', 'Failed to identify Pinterest account.');
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresInSeconds: data.expires_in ?? null,
      scope: data.scope ?? SCOPES,
      platformAccountId: account.id,
      platformAccountName: account.username ?? null,
      metadata: { username: account.username, profileImage: account.profile_image },
    };
  }

  async refreshToken(account: SocialAccount): Promise<AdapterTokenResult> {
    this.requireCreds();
    if (!account.refreshTokenEncrypted) {
      throw new CredentialsError('pinterest', 'No refresh token stored. Reconnect the Pinterest account.');
    }
    const refreshToken = await decryptStoredToken('pinterest', this.env, account.refreshTokenEncrypted);
    const res = await platformFetch('pinterest', `${API_BASE}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicAuth(this.env.PINTEREST_APP_ID!, this.env.PINTEREST_APP_SECRET!),
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (data.error) {
      throw new CredentialsError('pinterest', data.error_description ?? data.error);
    }
    if (!data.access_token) {
      throw new CredentialsError('pinterest', 'Pinterest did not return a refreshed access token.');
    }
    let metadata: Record<string, unknown> | null = null;
    if (account.metadata) {
      try { metadata = JSON.parse(account.metadata) as Record<string, unknown>; } catch { metadata = null; }
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresInSeconds: data.expires_in ?? null,
      scope: data.scope ?? account.scope,
      platformAccountId: account.platformAccountId,
      platformAccountName: account.platformAccountName,
      metadata,
    };
  }

  async publish(input: AdapterPublishInput): Promise<PublishResult> {
    this.requireCreds();
    const accessToken = await decryptStoredToken('pinterest', this.env, input.account.accessTokenEncrypted);
    if (!accessToken) throw new CredentialsError('pinterest', 'No access token.');

    const override = input.post.platformOverrides?.pinterest;
    const boardId = override?.boardId ?? this.resolveBoardId(input.account);
    if (!boardId) {
      throw new CredentialsError(
        'pinterest',
        'No board selected for this Pinterest account. Select a board in Social Accounts first.',
      );
    }

    const media = input.media?.[0];
    let mediaSource: Record<string, unknown>;
    if (media?.data && media.data.byteLength > 0) {
      mediaSource = { media_type: 'image_base64', content: btoaFromBytes(media.data) };
    } else if (media?.r2Url) {
      mediaSource = { media_type: 'image_url', url: media.r2Url };
    } else {
      throw new AdapterError('pinterest', 'NO_MEDIA', 'Pinterest pins require an image.', undefined, false);
    }

    const body: Record<string, unknown> = {
      board_id: boardId,
      media_source: mediaSource,
      title: override?.title ?? input.post.title ?? (override?.text ?? input.post.body).slice(0, 100),
      description: override?.description ?? override?.text ?? input.post.body,
      link: override?.link ?? this.extractLink(input.post.title) ?? undefined,
    };
    // Remove undefined values
    Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);

    const res = await platformFetch('pinterest', `${API_BASE}/pins`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });
    // POST /v5/pins returns one flat Pin object.
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      link?: string;
      error?: unknown;
    };
    if (data.error) {
      throw new AdapterError('pinterest', 'PUBLISH_ERROR', JSON.stringify(data.error), res.status, false, data.error);
    }
    if (!data.id) {
      // A 2xx with no ID is not proof that no Pin was created.
      throw new UncertainPublishError(
        'pinterest',
        'PUBLISH_UNCERTAIN',
        'Pinterest returned a successful response without a Pin ID.',
        data,
      );
    }
    return okResult('pinterest', {
      platformPostId: data.id,
      platformUrl: `https://www.pinterest.com/pin/${data.id}/`,
      rawResponse: data,
    });
  }

  async validateCredentials(account: SocialAccount): Promise<{ valid: boolean; reason?: string }> {
    try {
      const token = await decryptStoredToken('pinterest', this.env, account.accessTokenEncrypted);
      const res = await platformFetch('pinterest', `${API_BASE}/user_account`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { valid: Boolean(data.id), reason: data.id ? undefined : 'Pinterest account ID missing.' };
    } catch (err) {
      return { valid: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  /** List every board for the connected account (used by the dashboard to select a board). */
  async listBoards(accessToken: string): Promise<Array<{ id: string; name: string }>> {
    const boards: Array<{ id: string; name: string }> = [];
    const seenBookmarks = new Set<string>();
    let bookmark: string | null = null;

    // Pinterest paginates boards with an opaque bookmark. Follow it so accounts
    // with more than one page of boards can still select the correct board.
    for (;;) {
      const params = new URLSearchParams({ page_size: '100' });
      if (bookmark) params.set('bookmark', bookmark);
      const res = await platformFetch('pinterest', `${API_BASE}/boards?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        items?: Array<{ id: string; name: string }>;
        bookmark?: string | null;
        error?: unknown;
      };
      if (data.error) {
        throw new CredentialsError('pinterest', 'Pinterest rejected the board listing request.');
      }
      for (const board of data.items ?? []) {
        boards.push({ id: board.id, name: board.name });
      }
      const next = data.bookmark ?? null;
      if (!next || seenBookmarks.has(next)) break;
      seenBookmarks.add(next);
      bookmark = next;
    }

    return boards;
  }

  /* ------------------------------------------------------------------ */
  /* Internals                                                        */
  /* ------------------------------------------------------------------ */

  private resolveBoardId(account: SocialAccount): string | null {
    const meta = account.metadata ? (JSON.parse(account.metadata) as Record<string, unknown>) : {};
    return (meta.selectedBoardId as string) ?? null;
  }

  private extractLink(maybeLink?: string | null): string | null {
    if (!maybeLink) return null;
    try {
      const u = new URL(maybeLink);
      return u.protocol === 'http:' || u.protocol === 'https:' ? maybeLink : null;
    } catch {
      return null;
    }
  }
}

function btoaFromBytes(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
}
