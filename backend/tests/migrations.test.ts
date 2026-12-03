import { describe, it, expect } from 'vitest';
import { Database } from '../src/db';
import { SqliteD1Database } from './mocks/sqliteD1';

const nodeProcess = (globalThis as unknown as {
  process: { cwd(): string; getBuiltinModule(name: string): any };
}).process;
const fs = nodeProcess.getBuiltinModule('node:fs');

function migration(name: string): string {
  return fs.readFileSync(`${nodeProcess.cwd()}/migrations/${name}`, 'utf8');
}

describe('database migrations', () => {
  it('applies 0001 through 0004 to a fresh SQLite database', async () => {
    const d1 = new SqliteD1Database();
    d1.exec(migration('0001_initial.sql'));
    d1.exec(migration('0002_unified_publishing.sql'));
    d1.exec(migration('0003_rate_limits.sql'));
    d1.exec(migration('0004_admin_auth.sql'));
    const db = new Database(d1 as any);

    const tables = await db.queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const names = tables.map((row) => row.name);
    for (const expected of [
      'posts',
      'post_platform_targets',
      'publish_jobs',
      'publish_logs',
      'delivery_attempts',
      'media',
      'rate_limits',
      'admin_credentials',
      'admin_sessions',
    ]) {
      expect(names).toContain(expected);
    }

    const postColumns = await db.queryAll<{ name: string }>('PRAGMA table_info(posts)');
    expect(postColumns.map((column) => column.name)).toContain('platform_overrides');
    const targetColumns = await db.queryAll<{ name: string }>('PRAGMA table_info(post_platform_targets)');
    expect(targetColumns.map((column) => column.name)).toEqual(expect.arrayContaining(['uncertain_at', 'idempotency_key']));
    const adminCredentialColumns = await db.queryAll<{ name: string }>('PRAGMA table_info(admin_credentials)');
    expect(adminCredentialColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['user_id', 'email', 'password_hash']),
    );
    expect(adminCredentialColumns.map((column) => column.name)).not.toContain('password');

    await db.query('INSERT INTO rate_limits (bucket, window_start, count, expires_at) VALUES (?1, ?2, ?3, ?4)', [
      'smoke',
      Date.now(),
      1,
      Date.now() + 60_000,
    ]);
    const rateRow = await db.queryFirst<{ count: number }>('SELECT count FROM rate_limits WHERE bucket = ?1', ['smoke']);
    expect(rateRow?.count).toBe(1);
  });
});
