/**
 * Pinterest adapter tests with mocked fetch.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { PinterestAdapter } from '../../src/adapters/pinterest';
import { NotConfiguredError } from '../../src/adapters/base';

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

  it('handleCallback exchanges code and identifies account', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async (url) => {
      if (url.includes('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'pin-at-1', refresh_token: 'pin-rt-1', expires_in: 86400 }), { status: 200 });
      }
      if (url.includes('/user_account')) {
        return new Response(JSON.stringify({ data: [{ id: 'pin-user-1', username: 'pinner', profile_image: 'https://example.com/img.jpg' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const result = await a.handleCallback({ code: 'pin-code-123' });
    expect(result.accessToken).toBe('pin-at-1');
    expect(result.refreshToken).toBe('pin-rt-1');
    expect(result.platformAccountId).toBe('pin-user-1');
    expect(result.platformAccountName).toBe('pinner');
  });

  it('publishes a pin to /pins with board_id and media_source', async () => {
    const a = new PinterestAdapter(envWithCreds());
    mockFetch(async (url, init) => {
      if (url.includes('/pins')) {
        const body = JSON.parse(init.body as string);
        expect(body.board_id).toBe('board-1');
        expect(body.media_source.media_type).toBe('image_base64');
        expect(body.title).toBeTruthy();
        return new Response(JSON.stringify({ data: { id: 'pin-999', link: 'https://pinterest.com/pin/999' } }), { status: 200 });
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
  });
});
