import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';
import { consumeRateLimit, type RateLimitPolicy } from '../src/services/rateLimit';
import { withAuthAndRateLimit } from '../src/api/middleware';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const RATE_MIGRATION = nodeProcess
  .getBuiltinModule('node:fs')
  .readFileSync(`${nodeProcess.cwd()}/migrations/0003_rate_limits.sql`, 'utf8');

function makeRateDatabase(): { d1: SqliteD1Database; db: Database } {
  const d1 = new SqliteD1Database();
  d1.exec(RATE_MIGRATION);
  return { d1, db: new Database(d1 as any) };
}

const policy: RateLimitPolicy = { name: 'test', limit: 2, windowMs: 60_000 };
const windowStart = Date.UTC(2026, 11, 2, 12, 0, 0);

describe('durable rate limiting', () => {
  it('enforces an atomic shared counter and resets at the next window', async () => {
    const { db } = makeRateDatabase();
    const first = await consumeRateLimit(db, 'bucket-1', policy, windowStart);
    const second = await consumeRateLimit(db, 'bucket-1', policy, windowStart + 1_000);
    const third = await consumeRateLimit(db, 'bucket-1', policy, windowStart + 2_000);
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);
    expect(third.allowed).toBe(false);
    expect(third.retryAfter).toBeGreaterThan(0);

    const reset = await consumeRateLimit(db, 'bucket-1', policy, windowStart + 60_000);
    expect(reset.allowed).toBe(true);
    expect(reset.remaining).toBe(1);
  });

  it('shares the counter across separate Database/isolate instances', async () => {
    const { d1, db } = makeRateDatabase();
    const secondDb = new Database(d1 as any);
    expect((await consumeRateLimit(db, 'shared', { ...policy, limit: 1 }, windowStart)).allowed).toBe(true);
    expect((await consumeRateLimit(secondDb, 'shared', { ...policy, limit: 1 }, windowStart + 1)).allowed).toBe(false);
  });

  it('allows only the configured number under concurrent requests', async () => {
    const { db } = makeRateDatabase();
    const results = await Promise.all(
      Array.from({ length: 25 }, () => consumeRateLimit(db, 'concurrent', { ...policy, limit: 20 }, windowStart)),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(20);
    expect(results.filter((result) => !result.allowed)).toHaveLength(5);
  });
});

describe('middleware rate limiting', () => {
  let d1: SqliteD1Database;
  let env: any;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(windowStart));
    ({ d1 } = makeRateDatabase());
    env = { SAP_API_KEY: 'test-api-key', DB: d1 };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not let rotating invalid bearer tokens bypass the IP bucket', async () => {
    let handlerCalls = 0;
    const handler = async () => {
      handlerCalls++;
      return new Response('ok');
    };

    let last: Response | null = null;
    for (let i = 0; i < 121; i++) {
      last = await withAuthAndRateLimit(
        env,
        new Request('https://example.com/api/v1/posts', {
          headers: {
            authorization: `Bearer invalid-token-${i}`,
            'cf-connecting-ip': '203.0.113.9',
          },
        }),
        handler,
      );
      if (i < 120) expect(last.status).toBe(401);
    }

    expect(last?.status).toBe(429);
    expect(last?.headers.get('Retry-After')).toBeTruthy();
    expect(last?.headers.get('X-RateLimit-Limit')).toBe('120');
    expect(handlerCalls).toBe(0);

    const rows = await new Database(d1 as any).queryAll<{ bucket: string }>('SELECT bucket FROM rate_limits');
    expect(JSON.stringify(rows)).not.toContain('invalid-token');
  });

  it('applies a tighter authenticated-key limit to publishing routes', async () => {
    const handler = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await withAuthAndRateLimit(
        env,
        new Request('https://example.com/api/v1/posts/post-1/publish', {
          method: 'POST',
          headers: {
            authorization: 'Bearer test-api-key',
            'cf-connecting-ip': `198.51.100.${i + 1}`,
          },
        }),
        handler,
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
    expect(statuses[20]).toBe(429);

    const rows = await new Database(d1 as any).queryAll<{ bucket: string }>('SELECT bucket FROM rate_limits');
    expect(rows.some((row) => row.bucket.includes('key-sensitive'))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('test-api-key');
  });

  it('enforces the sensitive-key limit atomically under concurrency', async () => {
    const handler = async () => new Response('ok');
    const results = await Promise.all(
      Array.from({ length: 30 }, () =>
        withAuthAndRateLimit(
          env,
          new Request('https://example.com/api/v1/publish', {
            method: 'POST',
            headers: {
              authorization: 'Bearer test-api-key',
              'cf-connecting-ip': '203.0.113.77',
            },
          }),
          handler,
        ),
      ),
    );
    expect(results.filter((result) => result.status === 200)).toHaveLength(20);
    expect(results.filter((result) => result.status === 429)).toHaveLength(10);
  });
});
