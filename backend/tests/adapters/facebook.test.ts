/**
 * Facebook Pages adapter tests with mocked fetch.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { FacebookAdapter } from '../../src/adapters/facebook';
import { NotConfiguredError } from '../../src/adapters/base';
import { encrypt } from '../../src/crypto';

const ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const origFetch = globalThis.fetch;

function mockFetch(handler: (url: string, init?: any) => Promise<Response>) {
  globalThis.fetch = async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input.url ?? input);
    return handler(url, init);
  };
}

afterEach(() => { globalThis.fetch = origFetch; });

function envWithCreds() {
  return { FACEBOOK_APP_ID: 'app-id', FACEBOOK_APP_SECRET: 'app-secret', APP_URL: 'http://localhost:8788' };
}

describe('FacebookAdapter', () => {
  it('throws NotConfiguredError when credentials are missing', async () => {
    const a = new FacebookAdapter({} as any);
    await expect(a.connect('state')).rejects.toThrow(NotConfiguredError);
  });

  it('connect returns Meta OAuth dialog URL with correct scopes', async () => {
    const a = new FacebookAdapter(envWithCreds());
    const { authorizationUrl } = await a.connect('state-abc');
    expect(authorizationUrl).toContain('facebook.com/v21.0/dialog/oauth');
    expect(authorizationUrl).toContain('client_id=app-id');
    expect(authorizationUrl).toContain('scope=');
    expect(authorizationUrl).toContain('pages_show_list');
    expect(authorizationUrl).toContain('pages_manage_posts');
  });

  it('handleCallback exchanges the code for a long-lived token before listing Pages', async () => {
    const a = new FacebookAdapter(envWithCreds());
    const bodies: { short?: URLSearchParams; long?: URLSearchParams } = {};
    let accountsUrl = '';
    mockFetch(async (url, init) => {
      if (url.includes('/oauth/access_token')) {
        const body = new URLSearchParams(String(init?.body));
        if (body.get('grant_type') === 'fb_exchange_token') {
          bodies.long = body;
          return new Response(JSON.stringify({ access_token: 'long-user-token', expires_in: 5184000 }), { status: 200 });
        }
        bodies.short = body;
        return new Response(JSON.stringify({ access_token: 'short-user-token', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/me/accounts')) {
        accountsUrl = url;
        return new Response(JSON.stringify({ data: [{ id: 'page-1', name: 'My Page', access_token: 'page-token-456', category: 'Company' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const result = await a.handleCallback({ code: 'auth-code-123' });
    expect(result.accessToken).toBe('page-token-456');
    expect(result.platformAccountId).toBe('page-1');
    expect(result.platformAccountName).toBe('My Page');
    expect(bodies.short?.get('code')).toBe('auth-code-123');
    expect(bodies.short?.get('client_secret')).toBe('app-secret');
    expect(bodies.long?.get('client_secret')).toBe('app-secret');
    expect(bodies.long?.get('fb_exchange_token')).toBe('short-user-token');
    expect(accountsUrl).toContain('access_token=long-user-token');
    expect(accountsUrl).not.toContain('short-user-token');
  });

  it('fails the connection when Meta rejects the long-lived token exchange', async () => {
    const a = new FacebookAdapter(envWithCreds());
    mockFetch(async (url, init) => {
      if (url.includes('/oauth/access_token')) {
        const body = new URLSearchParams(String(init?.body));
        if (body.get('grant_type') === 'fb_exchange_token') {
          return new Response(JSON.stringify({ error: { message: 'Invalid token' } }), { status: 200 });
        }
        return new Response(JSON.stringify({ access_token: 'short-user-token' }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    await expect(a.handleCallback({ code: 'auth-code-123' })).rejects.toMatchObject({
      code: 'CREDENTIALS_ERROR',
    });
  });

  it('publishes a text post to /feed', async () => {
    const a = new FacebookAdapter(envWithCreds());
    mockFetch(async (url) => {
      if (url.includes('/feed')) {
        return new Response(JSON.stringify({ id: 'post-777' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const account: any = {
      id: 'acc-1', platform: 'facebook', platformAccountId: 'page-1',
      accessTokenEncrypted: 'page-token-456', metadata: JSON.stringify({ pageAccessToken: 'page-token-456' }),
    };
    const post: any = { id: 'p1', body: 'Hello Facebook', title: null };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'facebook', retryCount: 0, maxRetries: 5, createdAt: '', updatedAt: '' };
    const result = await a.publish({ account, post, target, media: [] });
    expect(result.status).toBe('success');
    expect(result.platformPostId).toBe('post-777');
  });

  it('decrypts the stored page token before publishing', async () => {
    const a = new FacebookAdapter({ ...envWithCreds(), ENCRYPTION_KEY: ENC_KEY });
    const ciphertext = await encrypt(ENC_KEY, 'page-plaintext-token');
    let sentBody = '';
    mockFetch(async (_url, init) => {
      sentBody = String(init?.body);
      return new Response(JSON.stringify({ id: 'post-888' }), { status: 200 });
    });
    const account: any = {
      id: 'acc-1', platform: 'facebook', platformAccountId: 'page-1',
      accessTokenEncrypted: ciphertext, metadata: null,
    };
    const post: any = { id: 'p1', body: 'Hello Facebook', title: null };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'facebook' };
    await a.publish({ account, post, target, media: [] });
    expect(sentBody).toContain('access_token=page-plaintext-token');
    expect(sentBody).not.toContain(ciphertext);
  });

  function photoFixture() {
    const account: any = {
      id: 'acc-1', platform: 'facebook', platformAccountId: 'page-1',
      accessTokenEncrypted: 'page-token', metadata: null,
    };
    const post: any = { id: 'p1', body: 'Photo caption', title: null };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'facebook' };
    const media = [{
      filename: 'photo.jpg',
      contentType: 'image/jpeg',
      data: new Uint8Array([1]),
      r2Url: 'https://media.example.test/photo.jpg',
    }];
    return { account, post, target, media };
  }

  it('never falls back to the feed when a photo request has an ambiguous response', async () => {
    const a = new FacebookAdapter(envWithCreds());
    const calls: string[] = [];
    const fixture = photoFixture();
    // A photo 2xx without an ID is not proof that no post was created.
    mockFetch(async (url) => {
      calls.push(url);
      return new Response(JSON.stringify({}), { status: 200 });
    });
    await expect(a.publish(fixture)).rejects.toMatchObject({
      name: 'UncertainPublishError',
      code: 'PHOTO_UPLOAD_UNCERTAIN',
    });
    expect(calls.some((u) => u.includes('/photos'))).toBe(true);
    expect(calls.some((u) => u.includes('/feed'))).toBe(false);
  });

  it('does not fall back to the feed after a definitive photo validation error', async () => {
    const a = new FacebookAdapter(envWithCreds());
    const calls: string[] = [];
    mockFetch(async (url) => {
      calls.push(url);
      if (url.includes('/photos')) {
        return new Response(JSON.stringify({ error: { message: 'Invalid image URL' } }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: 'feed-1' }), { status: 200 });
    });

    await expect(a.publish(photoFixture())).rejects.toMatchObject({
      code: 'API_ERROR',
      statusCode: 400,
      retryable: false,
    });
    expect(calls.some((u) => u.includes('/feed'))).toBe(false);
  });

  it('treats a network failure during photo upload as uncertain', async () => {
    const a = new FacebookAdapter(envWithCreds());
    mockFetch(async () => {
      throw new TypeError('fetch failed');
    });

    await expect(a.publish(photoFixture())).rejects.toMatchObject({
      name: 'UncertainPublishError',
      code: 'PHOTO_UPLOAD_UNCERTAIN',
    });
  });

  it('treats a 2xx feed response without an ID as uncertain', async () => {
    const a = new FacebookAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({}), { status: 200 }));
    const account: any = {
      id: 'acc-1', platform: 'facebook', platformAccountId: 'page-1',
      accessTokenEncrypted: 'page-token', metadata: null,
    };
    const post: any = { id: 'p1', body: 'Hello', title: null };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'facebook' };
    await expect(a.publish({ account, post, target, media: [] })).rejects.toMatchObject({
      name: 'UncertainPublishError',
      code: 'PUBLISH_UNCERTAIN',
    });
  });
});
