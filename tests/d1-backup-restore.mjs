#!/usr/bin/env node
// Isolated D1 backup/restore verification.
//
// This reproduces the logical backup the documented `wrangler d1 execute
// --command=".dump"` step produces (schema DDL + INSERT statements) and restores
// it into a brand-new database. It runs entirely in a throwaway directory and
// never contacts Cloudflare or production D1.
//
// What this proves:
//   - migrations 0001→0003 apply to a fresh database;
//   - a logical dump contains the full schema and data;
//   - the dump restores into an empty database;
//   - table/index sets, row counts, and row-content hashes match.
//
// What this does NOT prove:
//   - the Wrangler transport/format of `wrangler d1 execute --command=".dump"`;
//   - Cloudflare's remote export semantics. Those require an authorised isolated
//     staging D1 and are intentionally out of scope here.
//
// Run with: node tests/d1-backup-restore.mjs

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workDir = mkdtempSync(join(tmpdir(), 'sap-d1-restore-'));
const sourcePath = join(workDir, 'source.sqlite');
const targetPath = join(workDir, 'restored.sqlite');

const failures = [];
const passes = [];

function check(name, condition, detail = '') {
  if (condition) passes.push(name);
  else failures.push(detail ? `${name}: ${detail}` : name);
}

function quote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString('hex')}'`;
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

function dumpDatabase(db) {
  const lines = ['PRAGMA foreign_keys=OFF;', 'BEGIN TRANSACTION;'];
  const objects = db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END, name`
    )
    .all();
  for (const object of objects) {
    lines.push(`${object.sql};`);
  }
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    .all();
  for (const { name } of tables) {
    const rows = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
    for (const row of rows) {
      const columns = Object.keys(row);
      const columnList = columns.map((column) => `"${column}"`).join(', ');
      const values = columns.map((column) => quote(row[column])).join(', ');
      lines.push(`INSERT INTO "${name}" (${columnList}) VALUES (${values});`);
    }
  }
  lines.push('COMMIT;');
  return lines.join('\n');
}

function schemaFingerprint(db) {
  return JSON.stringify(
    db
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
      )
      .all()
  );
}

function tableNames(db) {
  return db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    .all()
    .map((row) => row.name);
}

function dataFingerprint(db) {
  const digest = createHash('sha256');
  for (const table of tableNames(db)) {
    const rows = db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
    digest.update(`${table}:${JSON.stringify(rows)}\n`);
  }
  return digest.digest('hex');
}

let source;
let restored;
try {
  // ---- Build an isolated source database -----------------------------------
  source = new DatabaseSync(sourcePath);
  source.exec('PRAGMA foreign_keys = ON;');
  for (const migration of [
    'backend/migrations/0001_initial.sql',
    'backend/migrations/0002_unified_publishing.sql',
    'backend/migrations/0003_rate_limits.sql',
    'backend/migrations/0004_admin_auth.sql',
  ]) {
    source.exec(readFileSync(join(root, migration), 'utf8'));
  }
  check('migrations 0001-0004 apply to a fresh database', true);

  // Deterministic fixture rows covering every table and both new migrations.
  source.exec(`
    INSERT INTO users (id, email, role) VALUES ('u1', 'u1@example.test', 'owner');
    INSERT INTO settings (key, value) VALUES ('timezone', 'UTC');
    INSERT INTO api_keys (id, name, key_hash) VALUES ('k1', 'test key', 'hash-1');
    INSERT INTO social_accounts
      (id, user_id, platform, platform_account_id, access_token_encrypted)
      VALUES ('a1', 'u1', 'x', 'x-account-1', 'encrypted-token');
    INSERT INTO posts (id, user_id, body, status, idempotency_key)
      VALUES ('p1', 'u1', 'Hello from the backup test', 'draft', 'post-key-1');
    INSERT INTO post_platform_targets
      (id, post_id, account_id, platform, status, idempotency_key)
      VALUES ('t1', 'p1', 'a1', 'x', 'draft', 'target-key-1');
    INSERT INTO publish_jobs
      (id, post_id, account_id, platform, status, next_run_at, idempotency_key)
      VALUES ('j1', 'p1', 'a1', 'x', 'pending', '2026-01-01T00:00:00Z', 'job-key-1');
    INSERT INTO publish_logs
      (id, post_id, account_id, platform, status, attempt)
      VALUES ('l1', 'p1', 'a1', 'x', 'success', 1);
    INSERT INTO media
      (id, user_id, filename, content_type, size_bytes, r2_key)
      VALUES ('m1', 'u1', 'image.png', 'image/png', 123, 'media/image.png');
    INSERT INTO audit_logs (id, action) VALUES ('al1', 'backup.test');
    INSERT INTO delivery_attempts
      (id, target_id, job_id, post_id, platform, attempt, status)
      VALUES ('da1', 't1', 'j1', 'p1', 'x', 1, 'success');
    INSERT INTO browser_profiles
      (id, user_id, platform, label, bridge_profile_id)
      VALUES ('bp1', 'u1', 'x', 'X profile', 'bridge-profile-1');
    INSERT INTO browser_jobs
      (id, user_id, profile_id, post_id, target_id, kind, status)
      VALUES ('bj1', 'u1', 'bp1', 'p1', 't1', 'session_check', 'pending');
    INSERT INTO rate_limits (bucket, window_start, count, expires_at)
      VALUES ('bucket-1', 100, 2, 200);
    INSERT INTO admin_credentials (user_id, email, password_hash)
      VALUES ('u1', 'u1@example.test', 'pbkdf2-sha256$600000$fixture-salt$fixture-hash');
    INSERT INTO admin_sessions
      (id, user_id, csrf_hash, created_at, last_seen_at, expires_at)
      VALUES ('as1', 'u1', 'csrf-hash', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T12:00:00Z');
  `);
  check('fixture data inserted across all tables', true);

  const sourceTables = tableNames(source);
  const sourceSchema = schemaFingerprint(source);
  const sourceData = dataFingerprint(source);
  const sourceCounts = Object.fromEntries(
    sourceTables.map((table) => [
      table,
      source.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c,
    ])
  );

  // ---- Dump -----------------------------------------------------------------
  const dump = dumpDatabase(source);
  check('dump contains CREATE TABLE statements', /CREATE TABLE/.test(dump));
  check('dump contains INSERT statements', /INSERT INTO/.test(dump));
  check(
    'dump contains 0002/0003/0004 objects',
    /delivery_attempts/.test(dump) && /rate_limits/.test(dump) && /admin_credentials/.test(dump)
  );
  check(
    'dump contains fixture rows',
    /Hello from the backup test/.test(dump) && /bucket-1/.test(dump)
  );
  source.close();
  source = undefined;

  // ---- Restore into a brand-new database ------------------------------------
  restored = new DatabaseSync(targetPath);
  restored.exec(dump);
  check('dump restores into a fresh database', true);

  const restoredTables = tableNames(restored);
  check(
    'restored table set matches source',
    JSON.stringify(restoredTables) === JSON.stringify(sourceTables),
    `source=${sourceTables.length} restored=${restoredTables.length}`
  );
  check(
    'restored schema matches source',
    schemaFingerprint(restored) === sourceSchema
  );
  check(
    'restored data hash matches source',
    dataFingerprint(restored) === sourceData
  );

  let countsMatch = true;
  for (const table of sourceTables) {
    const restoredCount = restored.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
    if (restoredCount !== sourceCounts[table]) {
      countsMatch = false;
      failures.push(
        `row count mismatch for ${table}: source=${sourceCounts[table]} restored=${restoredCount}`
      );
    }
  }
  check('restored row counts match source', countsMatch);

  // Spot-check the two newest migrations through the restored database.
  const restoredRateLimit = restored
    .prepare('SELECT count FROM rate_limits WHERE bucket = ?')
    .get('bucket-1');
  check('restored rate_limits row is intact', restoredRateLimit?.count === 2);

  const restoredAttempt = restored
    .prepare('SELECT status FROM delivery_attempts WHERE id = ?')
    .get('da1');
  check('restored delivery_attempts row is intact', restoredAttempt?.status === 'success');
} finally {
  try {
    source?.close();
  } catch {}
  try {
    restored?.close();
  } catch {}
  rmSync(workDir, { recursive: true, force: true });
}

console.log(`D1 backup/restore verification: ${passes.length} passed, ${failures.length} failed.`);
for (const name of passes) console.log(`PASS  ${name}`);
for (const name of failures) console.log(`FAIL  ${name}`);

if (failures.length > 0) process.exit(1);
