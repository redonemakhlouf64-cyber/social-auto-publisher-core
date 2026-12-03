/**
 * X / Twitter adapter tests with mocked fetch (no real API calls).
 */

import { describe, it, expect, afterEach } from 'vitest';
import { XAdapter } from '../../src/adapters/x';
import { NotConfiguredError } from '../../src/adapters/base';

const origFetch = globalThis.fetch;

function mockFetch(handler: (url: string, init?: any) => Promise<Response>) {
  globalThis.fetch = async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input.url ?? input);
    return handler(url, init);
  };
}

afterEach(() => {
  globalThis.fetch = origFetch;
});

function envWithCreds() {
  return { TWITTER_CONSUMER_KEY: 'ck', TWITTER_CONSUMER_SECRET: 'cs', APP_URL: 'http://localhost:8788' };
}

describe('XAdapter', () => {
  it('throws NotConfiguredError when credentials are missing', async () => {
    const a = new XAdapter({} as any);
    await expect(a.connect('state')).rejects.toThrow(NotConfiguredError);
  });

  it('connect returns an authorization URL with the callback', async () => {
    const a = new XAdapter(envWithCreds());
    mockFetch(async (url, _init) => {
      if (url.includes('/oauth/request_token')) {
        return new Response('oauth_token=reqtok123&oauth_token_secret=reqsecret&callback_confirmed=true', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return new Response('{}', { status: 200 });
    });
    const { authorizationUrl, state } = await a.connect('xyz-state');
    expect(authorizationUrl).toContain('/oauth/authenticate');
    expect(authorizationUrl).toContain('oauth_token=reqtok123');
    expect(state).toBe('xyz-state');
  });

  it('publishes JSON to the official /2/tweets endpoint with an OAuth signature', async () => {
    const a = new XAdapter(envWithCreds());
    const tweetResponse = JSON.stringify({ data: { id: '1790000000000000000', text: 'Hello X' } });
    let tweetUrl = '';
    let tweetInit: any = null;
    mockFetch(async (url, init) => {
      if (url.includes('/oauth/request_token')) {
        return new Response('oauth_token=reqtok&oauth_token_secret=reqsecret&callback_confirmed=true', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      if (url.includes('/oauth/access_token')) {
        return new Response('oauth_token=tok&oauth_token_secret=secret&user_id=123&screen_name=tester', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      if (url.includes('/media/upload.json')) {
        return new Response(JSON.stringify({ media_id_string: '1600000000000000000' }), { status: 200 });
      }
      if (url.endsWith('/2/tweets')) {
        tweetUrl = url;
        tweetInit = init;
        return new Response(tweetResponse, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    });

    // First connect (obtains + stores request token), then handle the callback.
    await a.connect('state');
    const tokenResult = await a.handleCallback({ oauth_token: 'reqtok', oauth_verifier: 'verifier' });
    expect(tokenResult.accessToken).toBe('tok');
    expect(tokenResult.platformAccountId).toBe('123');

    const account = {
      id: 'acc-1',
      userId: 'owner',
      platform: 'x' as const,
      platformAccountId: '123',
      platformAccountName: 'tester',
      accessTokenEncrypted: tokenResult.accessToken,
      accessTokenExpiresAt: null,
      refreshTokenEncrypted: null,
      scope: null,
      metadata: JSON.stringify({ oauthTokenSecret: 'secret' }),
      isActive: true,
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const post = {
      id: 'p1',
      userId: 'owner',
      body: 'Hello X',
      title: null,
      status: 'scheduled' as const,
      scheduledAt: null,
      publishedAt: null,
      timezone: 'UTC',
      language: 'en',
      brandVoice: null,
      mediaIds: [],
      aiGenerated: false,
      aiPrompt: null,
      idempotencyKey: 'k',
      createdAt: '',
      updatedAt: '',
    };
    const target = {
      id: 't1',
      postId: 'p1',
      accountId: 'acc-1',
      platform: 'x' as const,
      status: 'scheduled' as const,
      retryCount: 0,
      maxRetries: 5,
      createdAt: '',
      updatedAt: '',
    };

    // Mock media: one image with data.
    const media = [{ filename: 'img.png', contentType: 'image/png', data: new Uint8Array([1, 2, 3]), r2Url: null }];
    const result = await a.publish({ account, post, target, media });
    expect(result.status).toBe('success');
    expect(result.platformPostId).toBe('1790000000000000000');
    expect(tweetUrl).toBe('https://api.x.com/2/tweets');
    expect(tweetInit.method).toBe('POST');
    expect(tweetInit.headers['Content-Type']).toBe('application/json');
    expect(String(tweetInit.headers.Authorization)).toContain('OAuth ');
    expect(String(tweetInit.headers.Authorization)).toContain('oauth_signature=');
    expect(JSON.parse(tweetInit.body)).toEqual({
      text: 'Hello X',
      media: { media_ids: ['1600000000000000000'] },
    });
  });

  function publishFixture() {
    const account: any = {
      id: 'acc-1',
      userId: 'owner',
      platform: 'x',
      platformAccountId: '123',
      platformAccountName: 'tester',
      accessTokenEncrypted: 'tok',
      accessTokenExpiresAt: null,
      refreshTokenEncrypted: null,
      scope: null,
      metadata: JSON.stringify({ oauthTokenSecret: 'secret' }),
      isActive: true,
      connectedAt: '',
      updatedAt: '',
    };
    const post: any = {
      id: 'p1',
      userId: 'owner',
      body: 'Hello X',
      title: null,
      status: 'scheduled',
      scheduledAt: null,
      publishedAt: null,
      timezone: 'UTC',
      language: 'en',
      brandVoice: null,
      mediaIds: [],
      aiGenerated: false,
      aiPrompt: null,
      idempotencyKey: 'k',
      createdAt: '',
      updatedAt: '',
    };
    const target: any = {
      id: 't1',
      postId: 'p1',
      accountId: 'acc-1',
      platform: 'x',
      status: 'scheduled',
      retryCount: 0,
      maxRetries: 5,
      createdAt: '',
      updatedAt: '',
    };
    return { account, post, target };
  }

  it('surfaces X validation errors as non-retryable adapter errors', async () => {
    const a = new XAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({ title: 'Invalid Request', detail: 'Text is too long' }), { status: 400 }));
    await expect(a.publish({ ...publishFixture(), media: [] })).rejects.toMatchObject({
      code: 'API_ERROR',
      statusCode: 400,
      retryable: false,
    });
  });

  it('surfaces X authentication failures as non-retryable', async () => {
    const a = new XAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({ title: 'Unauthorized' }), { status: 401 }));
    await expect(a.publish({ ...publishFixture(), media: [] })).rejects.toMatchObject({
      statusCode: 401,
      retryable: false,
    });
  });

  it('maps X rate limits to RateLimitError with retry metadata', async () => {
    const a = new XAdapter(envWithCreds());
    mockFetch(async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } }));
    await expect(a.publish({ ...publishFixture(), media: [] })).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      retryable: true,
      retryAfterSeconds: 30,
    });
  });

  it('treats a 2xx response without a post ID as uncertain', async () => {
    const a = new XAdapter(envWithCreds());
    mockFetch(async () => new Response(JSON.stringify({ data: {} }), { status: 200 }));
    await expect(a.publish({ ...publishFixture(), media: [] })).rejects.toMatchObject({
      name: 'UncertainPublishError',
      code: 'PUBLISH_UNCERTAIN',
    });
  });

  it('fails before tweeting when a successful media upload has no media ID', async () => {
    const a = new XAdapter(envWithCreds());
    let tweetCalled = false;
    mockFetch(async (url) => {
      if (url.includes('/media/upload.json')) {
        return new Response(JSON.stringify({ media_id_string: '' }), { status: 200 });
      }
      if (url.endsWith('/2/tweets')) {
        tweetCalled = true;
        return new Response(JSON.stringify({ data: { id: 'unexpected' } }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const media = [{ filename: 'img.png', contentType: 'image/png', data: new Uint8Array([1]), r2Url: null }];
    await expect(a.publish({ ...publishFixture(), media })).rejects.toMatchObject({
      code: 'UPLOAD_ERROR',
      retryable: true,
    });
    expect(tweetCalled).toBe(false);
  });
});
