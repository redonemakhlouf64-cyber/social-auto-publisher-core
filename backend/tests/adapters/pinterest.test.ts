/**
 * Pinterest adapter tests with mocked fetch.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { PinterestAdapter } from '../../src/adapters/pinterest';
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
  return { PINTEREST_APP_ID: 'pin-app-id', PINTEREST_APP_SECRET: 'pin-app-secret', APP_URL: 'http://localhost:8788' };
}

describe('PinterestAdapter', () => {
  it('throws NotConfiguredError when credentials are missing', async () => {
    const a = new PinterestAdapter({} as any);
    await expect(a.connect('state')).rejects.toThrow(NotConfiguredError);
  });

  it('connect returns Pinterest OAuth URL with required scopes', async () => {
    const a = new PinterestAdapter(envWithCreds());
    const { authorizationUrl } = await a.connect('state-xyz');
    expect(authorizationUrl).toContain('pinterest.com/oauth/');
    expect(authorizationUrl).toContain('client_id=pin-app-id');
    expect(authorizationUrl).toContain('boards%3Awrite');
    expect(authorizationUrl).toContain('pins%3Awrite');
  });

  it('exchanges the OAuth code with Basic auth and parses the flat account object', async () => {
    const a = new PinterestAdapter(envWithCreds());
    let tokenBody = '';
    let tokenAuth = '';
    let accountAuth = '';
    mockFetch(async (url, init) => {
      if (url.includes('/oauth/token')) {
        tokenBody = String(init?.body);
        tokenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return new Response(JSON.stringify({ access_token: 'pin-at-1', refresh_token: 'pin-rt-1', expires_in: 86400 }), { status: 200 });
      }
      if (url.includes('/user_account')) {
        accountAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return new Response(JSON.stringify({ id: 'pin-user-1', username: 'pinner', profile_image: 'https://example.com/img.jpg' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const result = await a.handleCallback({ code: 'pin-code-123' });
    expect(result.accessToken).toBe('pin-at-1');
    expect(result.refreshToken).toBe('pin-rt-1');
    expect(result.platformAccountId).toBe('pin-user-1');
    expect(result.platformAccountName).toBe('pinner');
    expect(tokenAuth).toBe(`Basic ${btoa('pin-app-id:pin-app-secret')}`);
    expect(tokenBody).toContain('grant_type=authorization_code');
    expect(tokenBody).toContain('code=pin-code-123');
    expect(tokenBody).not.toContain('client_secret');
    expect(accountAuth).toBe('Bearer pin-at-1');
  });

  it('publishes a pin to /pins with board_id and media_source', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async (url, init) => {
      if (url.includes('/pins')) {
        const body = JSON.parse(init.body as string);
        expect(body.board_id).toBe('board-1');
        expect(body.media_source.media_type).toBe('image_base64');
        expect(body.title).toBeTruthy();
        return new Response(JSON.stringify({ id: 'pin-999', link: 'https://example.com/destination' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const account: any = {
      id: 'acc-1', platform: 'pinterest', platformAccountId: 'pin-user-1',
      accessTokenEncrypted: 'pin-at-1',
      metadata: JSON.stringify({ selectedBoardId: 'board-1' }),
    };
    const post: any = { id: 'p1', body: 'Beautiful pin description', title: 'My Pin Title' };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'pinterest', retryCount: 0, maxRetries: 5, createdAt: '', updatedAt: '' };
    const media = [{ filename: 'pin.png', contentType: 'image/png', data: new Uint8Array([1, 2, 3]), r2Url: null }];
    const result = await a.publish({ account, post, target, media });
    expect(result.status).toBe('success');
    expect(result.platformPostId).toBe('pin-999');
    expect(result.platformUrl).toBe('https://www.pinterest.com/pin/pin-999/');
  });

  it('decrypts the stored access token before calling Pinterest', async () => {
    const a = new PinterestAdapter({ ...envWithCreds(), ENCRYPTION_KEY: ENC_KEY });
    const ciphertext = await encrypt(ENC_KEY, 'pin-plaintext-token');
    let authHeader = '';
    mockFetch(async (_url, init) => {
      authHeader = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(JSON.stringify({ id: 'pin-1000' }), { status: 200 });
    });
    const account: any = {
      id: 'acc-1', platform: 'pinterest', platformAccountId: 'pin-user-1',
      accessTokenEncrypted: ciphertext,
      metadata: JSON.stringify({ selectedBoardId: 'board-1' }),
    };
    const post: any = { id: 'p1', body: 'Pin', title: 'Pin' };
    const target: any = { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'pinterest' };
    const media = [{ filename: 'pin.png', contentType: 'image/png', data: new Uint8Array([1]), r2Url: null }];
    await a.publish({ account, post, target, media });
    expect(authHeader).toBe('Bearer pin-plaintext-token');
    expect(authHeader).not.toBe(`Bearer ${ciphertext}`);
  });

  it('refreshes an expiring Pinterest token', async () => {
    const a = new PinterestAdapter({ ...envWithCreds(), ENCRYPTION_KEY: ENC_KEY });
    const ciphertext = await encrypt(ENC_KEY, 'pin-refresh-token');
    let sentBody = '';
    let sentAuth = '';
    mockFetch(async (url, init) => {
      if (url.includes('/oauth/token')) {
        sentBody = String(init?.body);
        sentAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return new Response(JSON.stringify({
          access_token: 'pin-new-access',
          refresh_token: 'pin-new-refresh',
          expires_in: 86400,
          scope: 'boards:read,boards:write',
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const account: any = {
      id: 'acc-1', platform: 'pinterest', platformAccountId: 'pin-user-1',
      accessTokenEncrypted: await encrypt(ENC_KEY, 'pin-old-access'),
      refreshTokenEncrypted: ciphertext,
      scope: 'boards:read',
    };
    const result = await a.refreshToken(account);
    expect(result.accessToken).toBe('pin-new-access');
    expect(result.refreshToken).toBe('pin-new-refresh');
    expect(sentBody).toContain('grant_type=refresh_token');
    expect(sentBody).toContain('refresh_token=pin-refresh-token');
    expect(sentBody).not.toContain('client_secret');
    expect(sentAuth).toBe(`Basic ${btoa('pin-app-id:pin-app-secret')}`);
  });

  function publishFixture() {
    return {
      account: {
        id: 'acc-1', platform: 'pinterest', platformAccountId: 'pin-user-1',
        accessTokenEncrypted: 'pin-at-1',
        metadata: JSON.stringify({ selectedBoardId: 'board-1' }),
      } as any,
      post: { id: 'p1', body: 'Pin description', title: 'Pin' } as any,
      target: { id: 't1', postId: 'p1', accountId: 'acc-1', platform: 'pinterest' } as any,
      media: [{ filename: 'pin.png', contentType: 'image/png', data: new Uint8Array([1]), r2Url: null }],
    };
  }

  it('maps Pinterest validation failures to non-retryable errors', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({ code: 1, message: 'Invalid pin' }), { status: 400 }));
    await expect(a.publish(publishFixture())).rejects.toMatchObject({ statusCode: 400, retryable: false });
  });

  it('maps Pinterest rate limits to RateLimitError', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async () => new Response('{}', { status: 429, headers: { 'retry-after': '15' } }));
    await expect(a.publish(publishFixture())).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      retryable: true,
      retryAfterSeconds: 15,
    });
  });

  it('treats a successful pin response without an ID as uncertain', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({ link: 'https://example.com' }), { status: 200 }));
    await expect(a.publish(publishFixture())).rejects.toMatchObject({
      name: 'UncertainPublishError',
      code: 'PUBLISH_UNCERTAIN',
    });
  });

  it('lists every board page with Bearer auth and follows the bookmark', async () => {
    const a = new PinterestAdapter(envWithCreds());
    const auth: string[] = [];
    const urls: string[] = [];
    mockFetch(async (url, init) => {
      urls.push(url);
      auth.push(String((init?.headers as Record<string, string>)?.Authorization ?? ''));
      if (url.includes('bookmark=next-page')) {
        return new Response(JSON.stringify({ items: [{ id: 'b2', name: 'Board Two' }], bookmark: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [{ id: 'b1', name: 'Board One' }], bookmark: 'next-page' }), { status: 200 });
    });
    await expect(a.listBoards('token-1')).resolves.toEqual([
      { id: 'b1', name: 'Board One' },
      { id: 'b2', name: 'Board Two' },
    ]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('bookmark=next-page');
    expect(auth).toEqual(['Bearer token-1', 'Bearer token-1']);
  });

  it('requires a non-empty image for a pin', async () => {
    const a = new PinterestAdapter(envWithCreds());
    const fixture = publishFixture();
    fixture.media = [{ filename: 'pin.png', contentType: 'image/png', data: new Uint8Array(), r2Url: null }];
    await expect(a.publish(fixture)).rejects.toMatchObject({ code: 'NO_MEDIA', retryable: false });
  });
});
