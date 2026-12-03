/**
 * Facebook Pages adapter.
 *
 * Auth: Meta OAuth 2.0 (Facebook Login). Publishes as a Page via the Graph API.
 * Graph API version: v21.0 (current as of 2026). Required publish scopes:
 *   pages_show_list, pages_read_engagement, pages_manage_posts
 * Never publishes to a personal profile — only to Pages the user administers.
 *
 * Official endpoints:
 *   OAuth dialog   https://www.facebook.com/v21.0/dialog/oauth
 *   Token exchange https://graph.facebook.com/v21.0/oauth/access_token
 *   Accounts       GET  https://graph.facebook.com/v21.0/me/accounts
 *   Publish        POST https://graph.facebook.com/v21.0/{page-id}/feed
 *   Photo upload   POST https://graph.facebook.com/v21.0/{page-id}/photos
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

const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

/* ------------------------------------------------------------------ */
/* FacebookAdapter                                                    */
/* ------------------------------------------------------------------ */

export class FacebookAdapter implements SocialAdapter {
  readonly platform: Platform = 'facebook';

  constructor(
    private readonly env: {
      FACEBOOK_APP_ID?: string;
      FACEBOOK_APP_SECRET?: string;
      APP_URL?: string;
      ENCRYPTION_KEY?: string;
    },
  ) {}

  private requireCreds(): void {
    if (!this.env.FACEBOOK_APP_ID || !this.env.FACEBOOK_APP_SECRET) {
      throw new NotConfiguredError(
        'facebook',
        'Set FACEBOOK_APP_ID and FACEBOOK_APP_SECRET.',
      );
    }
  }

  async connect(state: string): Promise<AdapterConnectResult> {
    this.requireCreds();
    const redirectUri = `${this.env.APP_URL ?? ''}/api/v1/auth/facebook/callback`;
    const scopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].join(',');
    const params = new URLSearchParams({
      client_id: this.env.FACEBOOK_APP_ID!,
      redirect_uri: redirectUri,
      state,
      scope: scopes,
      response_type: 'code',
      auth_type: 'rerequest',
      display: 'page',
    });
    return {
      authorizationUrl: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params.toString()}`,
      state,
    };
  }

  async handleCallback(params: Record<string, string>): Promise<AdapterTokenResult> {
    this.requireCreds();
    const code = params.code;
    const error = params.error;
    if (error) {
      throw new CredentialsError('facebook', `OAuth cancelled or denied: ${params.error_reason ?? error}`);
    }
    if (!code) {
      throw new CredentialsError('facebook', 'Missing authorization code in callback.');
    }

    // Exchange code for a short-lived user access token.
    const redirectUri = `${this.env.APP_URL ?? ''}/api/v1/auth/facebook/callback`;
    const tokenUrl = `${GRAPH_BASE}/oauth/access_token`;
    const tokenRes = await platformFetch('facebook', tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.env.FACEBOOK_APP_ID!,
        redirect_uri: redirectUri,
        client_secret: this.env.FACEBOOK_APP_SECRET!,
        code,
      }),
    });
    const tokenData = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (tokenData.error) {
      throw new CredentialsError('facebook', tokenData.error_description ?? tokenData.error, true);
    }
    if (!tokenData.access_token) {
      throw new CredentialsError('facebook', 'No access token returned by Meta.');
    }

    // Exchange the short-lived login token for a long-lived user token before
    // reading Pages. Page tokens derived from a long-lived user token are
    // long-lived; deriving them from the short-lived code token would make the
    // stored Page credential expire within hours.
    const longTokenRes = await platformFetch('facebook', tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: this.env.FACEBOOK_APP_ID!,
        client_secret: this.env.FACEBOOK_APP_SECRET!,
        fb_exchange_token: tokenData.access_token,
      }),
    });
    const longTokenData = (await longTokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (longTokenData.error) {
      throw new CredentialsError(
        'facebook',
        longTokenData.error_description ?? longTokenData.error,
        true,
      );
    }
    if (!longTokenData.access_token) {
      throw new CredentialsError('facebook', 'Meta did not return a long-lived user token.');
    }

    const userToken = longTokenData.access_token;

    // Get the accounts (Pages) this user can manage.
    const accountsRes = await platformFetch(
      'facebook',
      `${GRAPH_BASE}/me/accounts?access_token=${encodeURIComponent(userToken)}&fields=id,name,access_token,category`,
    );
    const accountsData = (await accountsRes.json().catch(() => ({}))) as {
      data?: Array<{
        id: string;
        name?: string;
        access_token?: string;
        category?: string;
      }>;
      error?: unknown;
    };
    if (accountsData.error) {
      throw new CredentialsError('facebook', 'Failed to list Facebook Pages.', true);
    }
    const pages = accountsData.data ?? [];
    if (pages.length === 0) {
      throw new CredentialsError(
        'facebook',
        'No manageable Facebook Pages found for this account.',
      );
    }

    // Connect the first administrable Page. All pages are kept in metadata so
    // the dashboard can let the user select a different one later.
    const page = pages[0];
    const pageAccessToken = page.access_token || userToken;

    return {
      // The Page token is the credential used for publishing. AccountService
      // encrypts it; never persist tokens in metadata.
      accessToken: pageAccessToken,
      refreshToken: null, // Page tokens are long-lived; handled via re-auth
      expiresInSeconds: null,
      scope: 'pages_show_list,pages_read_engagement,pages_manage_posts',
      platformAccountId: page.id,
      platformAccountName: page.name ?? null,
      metadata: {
        pages: pages.map((p) => ({ id: p.id, name: p.name, category: p.category })),
      },
    };
  }

  async publish(input: AdapterPublishInput): Promise<PublishResult> {
    this.requireCreds();
    const pageAccessToken = await this.resolvePageAccessToken(input.account);
    const pageId = input.account.platformAccountId;

    const override = input.post.platformOverrides?.facebook;
    const body: string = override?.text ?? input.post.body;
    const link = override?.link ?? this.extractLink(input.post.title);

    if (input.media && input.media.length > 0) {
      // A photo post already includes the caption. Never fall through to the
      // feed after this request: a 2xx with no ID is ambiguous, not proof that
      // the photo was not created.
      const mediaId = await uploadPhotoByUrl(pageId, pageAccessToken, input.media[0], body);
      if (!mediaId) {
        throw new UncertainPublishError(
          'facebook',
          'PHOTO_UPLOAD_UNCERTAIN',
          'Facebook accepted the photo request but returned no post ID.',
        );
      }
      return okResult('facebook', {
        platformPostId: mediaId,
        platformUrl: `https://www.facebook.com/${pageId}/posts/${mediaId}`,
        rawResponse: { id: mediaId },
      });
    }

    // Text / link post to the Page feed.
    const feedParams: Record<string, string> = {};
    if (body) feedParams.message = body;
    if (link) feedParams.link = link;
    if (!body && !link) {
      throw new AdapterError('facebook', 'EMPTY_POST', 'Post must contain text, a link, or an image.');
    }

    const res = await platformFetch(
      'facebook',
      `${GRAPH_BASE}/${pageId}/feed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...feedParams, access_token: pageAccessToken }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as { id?: string; error?: unknown };
    if (data.error) {
      throw new AdapterError('facebook', 'PUBLISH_ERROR', JSON.stringify(data.error), res.status, false, data.error);
    }
    if (!data.id) {
      throw new UncertainPublishError(
        'facebook',
        'PUBLISH_UNCERTAIN',
        'Facebook returned a successful feed response without a post ID.',
        data,
      );
    }
    return okResult('facebook', {
      platformPostId: data.id,
      platformUrl: `https://www.facebook.com/${pageId}/posts/${data.id}`,
      rawResponse: data,
    });
  }

  async validateCredentials(account: SocialAccount): Promise<{ valid: boolean; reason?: string }> {
    try {
      const token = await this.resolvePageAccessToken(account);
      const res = await platformFetch(
        'facebook',
        `${GRAPH_BASE}/${account.platformAccountId}?fields=id,name&access_token=${encodeURIComponent(token)}`,
      );
      return { valid: res.ok, reason: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      return { valid: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  /* ------------------------------------------------------------------ */
  /* Internals                                                        */
  /* ------------------------------------------------------------------ */

  private resolvePageAccessToken(account: SocialAccount): Promise<string> {
    return decryptStoredToken('facebook', this.env, account.accessTokenEncrypted);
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

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

async function uploadPhotoByUrl(
  pageId: string,
  accessToken: string,
  media: { r2Url?: string | null; filename: string },
  caption: string,
): Promise<string | null> {
  const imageUrl = media.r2Url;
  if (!imageUrl) {
    throw new AdapterError('facebook', 'NO_MEDIA_URL', 'Image has no public R2 URL.', undefined, false);
  }
  try {
    const res = await platformFetch(
      'facebook',
      `${GRAPH_BASE}/${pageId}/photos`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          url: imageUrl,
          caption,
          access_token: accessToken,
        }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as { id?: string; error?: unknown };
    if (data.error) {
      throw new AdapterError('facebook', 'PHOTO_UPLOAD_ERROR', JSON.stringify(data.error), res.status, false, data.error);
    }
    return data.id ?? null;
  } catch (err) {
    // Rate limits and definitive HTTP failures are safe to classify. Anything
    // else (network/timeout/unknown) may have created the photo, so it must be
    // surfaced as uncertain rather than retried as if nothing was created.
    if (err instanceof RateLimitError) throw err;
    if (err instanceof AdapterError && err.statusCode !== undefined) throw err;
    throw new UncertainPublishError(
      'facebook',
      'PHOTO_UPLOAD_UNCERTAIN',
      err instanceof Error ? err.message : String(err),
    );
  }
}
