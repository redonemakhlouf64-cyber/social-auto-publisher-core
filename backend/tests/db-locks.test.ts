import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';

const NOW = new Date('2026-12-02T12:00:00.000Z');

function makeDb(): Database {
  const sqlite = new SqliteD1Database();
  sqlite.exec(`
    CREATE TABLE posts (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      updated_at TEXT
    );
    CREATE TABLE publish_jobs (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_run_at TEXT NOT NULL,
      locked_by TEXT,
      locked_at TEXT,
      last_error TEXT,
      idempotency_key TEXT UNIQUE,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  return new Database(sqlite as unknown as D1Database);
}

async function insertPost(db: Database, id: string, status = 'publishing'): Promise<void> {
  await db.query('INSERT INTO posts (id, status) VALUES (?1, ?2)', [id, status]);
}

async function insertJob(
  db: Database,
  id: string,
  opts: { postId?: string; status?: string; lockedAt?: string | null; nextRunAt?: string } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO publish_jobs
       (id, post_id, platform, status, attempt, max_attempts, next_run_at, locked_by, locked_at, idempotency_key)
     VALUES (?1, ?2, 'x', ?3, 1, 5, ?4, ?5, ?6, ?7)`,
    [
      id,
      opts.postId ?? 'p1',
      opts.status ?? 'processing',
      opts.nextRunAt ?? new Date(NOW.getTime() - 60_000).toISOString(),
      opts.lockedAt === null ? null : 'worker-a',
      opts.lockedAt ?? null,
      `key-${id}`,
    ],
  );
}

function iso(millisAgo: number): string {
  return new Date(NOW.getTime() - millisAgo).toISOString();
}

describe('publish lock recovery (real SQLite semantics)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reclaims expired, boundary and malformed locks but not active locks', async () => {
    const db = makeDb();
    await insertPost(db, 'p1');
    await insertJob(db, 'active', { lockedAt: iso(5 * 60_000) });
    await insertJob(db, 'expired', { lockedAt: iso(11 * 60_000) });
    await insertJob(db, 'boundary', { lockedAt: iso(10 * 60_000) });
    await insertJob(db, 'malformed', { lockedAt: 'not-a-date' });
    await insertJob(db, 'never-locked', { status: 'processing', lockedAt: null });

    const due = await db.listDueJobs(100);
    expect(due.map((j) => j.id).sort()).toEqual(['boundary', 'expired', 'malformed', 'never-locked']);
  });

  it('allows exactly one winner when workers race for the same stale job', async () => {
    const db = makeDb();
    await insertPost(db, 'p1');
    await insertJob(db, 'expired', { lockedAt: iso(11 * 60_000) });

    const [first, second] = await Promise.all([
      db.lockJob('expired', 'worker-a'),
      db.lockJob('expired', 'worker-b'),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);

    const job = await db.getJob('expired');
    expect(job?.status).toBe('processing');
    expect(['worker-a', 'worker-b']).toContain(job?.lockedBy);
  });

  it('refuses a lock when the post was cancelled before the claim', async () => {
    const db = makeDb();
    await insertPost(db, 'p1', 'cancelled');
    await insertJob(db, 'pending', { status: 'pending', lockedAt: null });

    expect(await db.lockJob('pending', 'worker-a')).toBe(false);
  });

  it('atomically refuses cancellation while a fresh worker claim exists', async () => {
    const db = makeDb();
    await insertPost(db, 'p1');
    await insertJob(db, 'active', { lockedAt: iso(60_000) });

    expect(await db.cancelPostIfUnclaimed('p1')).toBe(false);

    await db.query('UPDATE publish_jobs SET locked_at = ?1 WHERE id = ?2', [iso(11 * 60_000), 'active']);
    expect(await db.cancelPostIfUnclaimed('p1')).toBe(true);
    expect(await db.lockJob('active', 'worker-a')).toBe(false);
  });
});
