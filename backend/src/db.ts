/**
 * Database access layer over Cloudflare D1.
 *
 * Provides typed helpers for running queries, transactions, and the migration
 * runner. All access is parameterised to prevent SQL injection.
 */

import type { D1Database, D1Result, D1PreparedStatement } from '@cloudflare/workers-types';
import { sanitizeErrorCode, sanitizeErrorText, sanitizeMetadata } from './security/redact';
import type {
  SocialAccount,
  Post,
  PostPlatformTarget,
  PublishJob,
  Media,
  AuditLog,
  ApiKey,
  Platform,
  PostStatus,
  DeliveryAttempt,
  BrowserProfile,
  BrowserJob,
  AdminCredential,
  AdminSession,
} from './types';

type RawRow = Record<string, unknown>;

function toCamelCase(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/**
 * D1 returns rows with the SQL column names (snake_case), while the TypeScript
 * domain types are camelCase. Map rows at the boundary and normalise the few
 * columns that are stored as JSON text or 0/1 integers.
 */
function mapRow<T>(row: RawRow): T {
  const out: RawRow = {};
  for (const [key, value] of Object.entries(row)) {
    out[toCamelCase(key)] = value;
  }
  if ('isActive' in out) out.isActive = Boolean(out.isActive);
  if ('aiGenerated' in out) out.aiGenerated = Boolean(out.aiGenerated);
  if ('mediaIds' in out) {
    if (typeof out.mediaIds === 'string') {
      try {
        out.mediaIds = JSON.parse(out.mediaIds);
      } catch {
        out.mediaIds = [];
      }
    } else if (out.mediaIds == null) {
      out.mediaIds = [];
    }
  }
  if ('platformOverrides' in out && typeof out.platformOverrides === 'string') {
    try {
      out.platformOverrides = JSON.parse(out.platformOverrides);
    } catch {
      out.platformOverrides = {};
    }
  }
  // Defense in depth for records written before the redaction fix: never return
  // an unsanitized upstream error through any Database read path.
  if (typeof out.errorMessage === 'string') out.errorMessage = sanitizeErrorText(out.errorMessage);
  if (typeof out.lastError === 'string') out.lastError = sanitizeErrorText(out.lastError);
  if (typeof out.errorCode === 'string') out.errorCode = sanitizeErrorCode(out.errorCode);
  return out as T;
}

export class Database {
  constructor(private readonly db: D1Database) {}

  /* ------------------------------------------------------------------ */
  /* Low-level execution                                                */
  /* ------------------------------------------------------------------ */

  async query(sql: string, params: unknown[] = []): Promise<D1Result> {
    // D1 bindings are not incremental: bind() returns a new statement with the
    // provided values. Calling bind() once per parameter would replace the
    // previous bindings, so queries with two or more placeholders failed with
    // "Wrong number of parameter bindings". Bind all values in one call.
    const prepared: D1PreparedStatement = this.db.prepare(sql);
    const stmt = params.length > 0 ? prepared.bind(...params) : prepared;
    return stmt.run();
  }

  async queryFirst<T = unknown>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.query(sql, params);
    const row = (res.results as RawRow[])?.[0];
    return row ? mapRow<T>(row) : null;
  }

  async queryAll<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.query(sql, params);
    return ((res.results as RawRow[]) ?? []).map((row) => mapRow<T>(row));
  }

  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    return this.db.batch(statements);
  }

  /* ------------------------------------------------------------------ */
  /* Migrations                                                         */
  /* ------------------------------------------------------------------ */

  /** Apply a single migration SQL file (split on `;`, ignoring empty chunks). */
  async applyMigration(sql: string): Promise<void> {
    const statements = sql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith('--'));
    const stmts = statements.map((s) => this.db.prepare(s));
    await this.db.batch(stmts);
  }

  /* ------------------------------------------------------------------ */
  /* Schema meta                                                        */
  /* ------------------------------------------------------------------ */

  async tableExists(name: string): Promise<boolean> {
    const row = await this.queryFirst<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name = ?1",
      [name],
    );
    return row !== null;
  }

  /* ------------------------------------------------------------------ */
  /* Settings                                                           */
  /* ------------------------------------------------------------------ */

  async getSetting(key: string): Promise<string | null> {
    const row = await this.queryFirst<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?1',
      [key],
    );
    return row?.value ?? null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.query(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?1, ?2, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value],
    );
  }

  async deleteSetting(key: string): Promise<void> {
    await this.query('DELETE FROM settings WHERE key = ?1', [key]);
  }

  /* ------------------------------------------------------------------ */
  /* Social accounts                                                    */
  /* ------------------------------------------------------------------ */

  async createAccount(account: Omit<SocialAccount, 'id' | 'connectedAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO social_accounts
       (id, user_id, platform, platform_account_id, platform_account_name,
        access_token_encrypted, access_token_expires_at, refresh_token_encrypted,
        scope, metadata, is_active, connected_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'), datetime('now'))`,
      [
        id,
        account.userId,
        account.platform,
        account.platformAccountId,
        account.platformAccountName ?? null,
        account.accessTokenEncrypted,
        account.accessTokenExpiresAt ?? null,
        account.refreshTokenEncrypted ?? null,
        account.scope ?? null,
        account.metadata ?? null,
        account.isActive ? 1 : 0,
      ],
    );
    return id;
  }

  async getAccount(id: string): Promise<SocialAccount | null> {
    return this.queryFirst<SocialAccount>(
      'SELECT * FROM social_accounts WHERE id = ?1',
      [id],
    );
  }

  async getAccountByPlatformAndUser(
    userId: string,
    platform: Platform,
  ): Promise<SocialAccount | null> {
    return this.queryFirst<SocialAccount>(
      'SELECT * FROM social_accounts WHERE user_id = ?1 AND platform = ?2 AND is_active = 1 ORDER BY connected_at DESC LIMIT 1',
      [userId, platform],
    );
  }

  async listAccounts(userId: string): Promise<SocialAccount[]> {
    return this.queryAll<SocialAccount>(
      'SELECT * FROM social_accounts WHERE user_id = ?1 ORDER BY connected_at DESC',
      [userId],
    );
  }

  async updateAccountTokens(
    id: string,
    updates: {
      accessTokenEncrypted?: string;
      accessTokenExpiresAt?: string | null;
      refreshTokenEncrypted?: string | null;
      scope?: string | null;
      metadata?: string | null;
      isActive?: boolean;
    },
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    const add = (col: string, val: unknown) => {
      if (val !== undefined) {
        sets.push(`${col} = ?${i}`);
        params.push(val);
        i++;
      }
    };
    add('access_token_encrypted', updates.accessTokenEncrypted);
    add('access_token_expires_at', updates.accessTokenExpiresAt);
    add('refresh_token_encrypted', updates.refreshTokenEncrypted);
    add('scope', updates.scope);
    add('metadata', updates.metadata);
    add('is_active', updates.isActive === undefined ? undefined : updates.isActive ? 1 : 0);
    sets.push(`updated_at = datetime('now')`);
    params.push(id);
    await this.query(
      `UPDATE social_accounts SET ${sets.join(', ')} WHERE id = ?${i}`,
      params,
    );
  }

  async deleteAccount(id: string): Promise<void> {
    await this.query('DELETE FROM social_accounts WHERE id = ?1', [id]);
  }

  /* ------------------------------------------------------------------ */
  /* Posts                                                              */
  /* ------------------------------------------------------------------ */

  async createPost(post: Omit<Post, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO posts
       (id, user_id, title, body, status, scheduled_at, published_at, timezone,
        language, brand_voice, media_ids, ai_generated, ai_prompt, idempotency_key,
        platform_overrides, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, datetime('now'), datetime('now'))`,
      [
        id,
        post.userId,
        post.title ?? null,
        post.body,
        post.status,
        post.scheduledAt ?? null,
        post.publishedAt ?? null,
        post.timezone ?? null,
        post.language ?? null,
        post.brandVoice ?? null,
        post.mediaIds ? JSON.stringify(post.mediaIds) : null,
        post.aiGenerated ? 1 : 0,
        post.aiPrompt ?? null,
        post.idempotencyKey,
        post.platformOverrides ? JSON.stringify(post.platformOverrides) : null,
      ],
    );
    return id;
  }

  async getPostByIdempotencyKey(userId: string, idempotencyKey: string): Promise<Post | null> {
    return this.queryFirst<Post>(
      'SELECT * FROM posts WHERE user_id = ?1 AND idempotency_key = ?2',
      [userId, idempotencyKey],
    );
  }

  async getPost(id: string): Promise<Post | null> {
    return this.queryFirst<Post>('SELECT * FROM posts WHERE id = ?1', [id]);
  }

  async listPosts(
    userId: string,
    opts?: { status?: PostStatus; limit?: number; offset?: number },
  ): Promise<Post[]> {
    let sql = 'SELECT * FROM posts WHERE user_id = ?1';
    const params: unknown[] = [userId];
    let i = 2;
    if (opts?.status) {
      sql += ` AND status = ?${i}`;
      params.push(opts.status);
      i++;
    }
    sql += ' ORDER BY created_at DESC';
    if (opts?.limit !== undefined) {
      sql += ` LIMIT ?${i}`;
      params.push(opts.limit);
      i++;
    }
    if (opts?.offset !== undefined) {
      sql += ` OFFSET ?${i}`;
      params.push(opts.offset);
      i++;
    }
    return this.queryAll<Post>(sql, params);
  }

  async updatePost(
    id: string,
    updates: Partial<
      Pick<
        Post,
        'title' | 'body' | 'status' | 'scheduledAt' | 'publishedAt' | 'timezone' | 'language' | 'brandVoice' | 'mediaIds' | 'aiGenerated' | 'aiPrompt' | 'idempotencyKey' | 'platformOverrides'
      >
    >,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    const add = (col: string, val: unknown) => {
      if (val !== undefined) {
        sets.push(`${col} = ?${i}`);
        params.push(val);
        i++;
      }
    };
    add('title', updates.title);
    add('body', updates.body);
    add('status', updates.status);
    add('scheduled_at', updates.scheduledAt);
    add('published_at', updates.publishedAt);
    add('timezone', updates.timezone);
    add('language', updates.language);
    add('brand_voice', updates.brandVoice);
    add('media_ids', updates.mediaIds !== undefined ? JSON.stringify(updates.mediaIds) : undefined);
    add('ai_generated', updates.aiGenerated !== undefined ? (updates.aiGenerated ? 1 : 0) : undefined);
    add('ai_prompt', updates.aiPrompt);
    add('idempotency_key', updates.idempotencyKey);
    add('platform_overrides', updates.platformOverrides !== undefined ? (updates.platformOverrides ? JSON.stringify(updates.platformOverrides) : null) : undefined);
    sets.push(`updated_at = datetime('now')`);
    params.push(id);
    await this.query(`UPDATE posts SET ${sets.join(', ')} WHERE id = ?${i}`, params);
  }

  async deletePost(id: string): Promise<void> {
    await this.query('DELETE FROM posts WHERE id = ?1', [id]);
  }

  /* ------------------------------------------------------------------ */
  /* Post platform targets                                              */
  /* ------------------------------------------------------------------ */

  async createTarget(target: Omit<PostPlatformTarget, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO post_platform_targets
       (id, post_id, account_id, platform, status, platform_post_id, platform_url,
        error_code, error_message, scheduled_at, published_at, retry_count, max_retries,
        last_attempt_at, idempotency_key, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, datetime('now'), datetime('now'))`,
      [
        id,
        target.postId,
        target.accountId,
        target.platform,
        target.status,
        target.platformPostId ?? null,
        target.platformUrl ?? null,
        target.errorCode ?? null,
        target.errorMessage ?? null,
        target.scheduledAt ?? null,
        target.publishedAt ?? null,
        target.retryCount ?? 0,
        target.maxRetries ?? 3,
        target.lastAttemptAt ?? null,
        target.idempotencyKey ?? null,
      ],
    );
    return id;
  }

  async getTarget(id: string): Promise<PostPlatformTarget | null> {
    return this.queryFirst<PostPlatformTarget>('SELECT * FROM post_platform_targets WHERE id = ?1', [id]);
  }

  async listTargetsByPost(postId: string): Promise<PostPlatformTarget[]> {
    return this.queryAll<PostPlatformTarget>(
      'SELECT * FROM post_platform_targets WHERE post_id = ?1 ORDER BY created_at',
      [postId],
    );
  }

  async updateTarget(
    id: string,
    updates: Partial<
      Pick<
        PostPlatformTarget,
        | 'status'
        | 'platformPostId'
        | 'platformUrl'
        | 'errorCode'
        | 'errorMessage'
        | 'scheduledAt'
        | 'publishedAt'
        | 'retryCount'
        | 'lastAttemptAt'
        | 'uncertainAt'
        | 'idempotencyKey'
      >
    >,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    const add = (col: string, val: unknown) => {
      if (val !== undefined) {
        sets.push(`${col} = ?${i}`);
        params.push(val);
        i++;
      }
    };
    add('status', updates.status);
    add('platform_post_id', updates.platformPostId);
    add('platform_url', updates.platformUrl);
    add('error_code', updates.errorCode === undefined || updates.errorCode === null ? updates.errorCode : sanitizeErrorCode(updates.errorCode));
    add('error_message', updates.errorMessage === undefined || updates.errorMessage === null ? updates.errorMessage : sanitizeErrorText(updates.errorMessage));
    add('scheduled_at', updates.scheduledAt);
    add('published_at', updates.publishedAt);
    add('retry_count', updates.retryCount);
    add('last_attempt_at', updates.lastAttemptAt);
    add('uncertain_at', updates.uncertainAt);
    add('idempotency_key', updates.idempotencyKey);
    sets.push(`updated_at = datetime('now')`);
    params.push(id);
    await this.query(`UPDATE post_platform_targets SET ${sets.join(', ')} WHERE id = ?${i}`, params);
  }

  /* ------------------------------------------------------------------ */
  /* Publish jobs                                                       */
  /* ------------------------------------------------------------------ */

  async createJob(job: Omit<PublishJob, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO publish_jobs
       (id, post_id, account_id, platform, status, attempt, max_attempts, next_run_at,
        locked_by, locked_at, last_error, idempotency_key, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, datetime('now'), datetime('now'))`,
      [
        id,
        job.postId,
        job.accountId,
        job.platform,
        job.status,
        job.attempt ?? 0,
        job.maxAttempts ?? 5,
        job.nextRunAt,
        job.lockedBy ?? null,
        job.lockedAt ?? null,
        job.lastError === undefined || job.lastError === null ? job.lastError : sanitizeErrorText(job.lastError),
        job.idempotencyKey ?? null,
      ],
    );
    return id;
  }

  async getJobByIdempotencyKey(key: string): Promise<PublishJob | null> {
    return this.queryFirst<PublishJob>('SELECT * FROM publish_jobs WHERE idempotency_key = ?1', [key]);
  }

  async rescheduleJob(id: string, nextRunAt: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs SET status = 'pending', next_run_at = ?1, locked_by = NULL, locked_at = NULL, updated_at = datetime('now') WHERE id = ?2`,
      [nextRunAt, id],
    );
  }

  async listJobsByPost(postId: string): Promise<PublishJob[]> {
    return this.queryAll<PublishJob>('SELECT * FROM publish_jobs WHERE post_id = ?1 ORDER BY created_at', [postId]);
  }

  async cancelJobsForPost(postId: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs SET status = 'dlq', last_error = 'cancelled', updated_at = datetime('now')
       WHERE post_id = ?1 AND status IN ('pending','failed','processing')`,
      [postId],
    );
  }

  /**
   * Atomically cancel a post only when no worker currently holds an active
   * publish claim. Pairing this with the cancelled-post condition in
   * lockJob() closes the cancel/claim race: either cancellation wins and no
   * worker can claim the job, or the worker wins and cancellation is refused.
   */
  async cancelPostIfUnclaimed(postId: string): Promise<boolean> {
    const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await this.query(
      `UPDATE posts
       SET status = 'cancelled', updated_at = datetime('now')
       WHERE id = ?1
         AND status <> 'published'
         AND NOT EXISTS (
           SELECT 1 FROM publish_jobs j
           WHERE j.post_id = posts.id
             AND j.status = 'processing'
             AND j.locked_by IS NOT NULL
             AND j.locked_at IS NOT NULL
             AND julianday(j.locked_at) > julianday(?2)
         )`,
      [postId, staleBefore],
    );
    return (res.meta?.changes ?? 0) > 0;
  }

  async resetJobForRetry(id: string, nextRunAt: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs
       SET status = 'pending', attempt = 0, last_error = NULL, next_run_at = ?1,
           locked_by = NULL, locked_at = NULL, updated_at = datetime('now')
       WHERE id = ?2`,
      [nextRunAt, id],
    );
  }

  async listDueJobs(limit = 50): Promise<PublishJob[]> {
    const now = new Date().toISOString();
    // Lock timestamps are stored as ISO-8601 by lockJob(). SQLite's datetime()
    // returns a space-separated string, so a lexical comparison would treat a
    // same-day ISO value as newer (`T` sorts after a space). Compare parsed
    // instants instead, and reclaim malformed/missing lock timestamps so a
    // crashed worker can never strand a job forever.
    const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
    return this.queryAll<PublishJob>(
      `SELECT * FROM publish_jobs
       WHERE (status IN ('pending', 'failed')
              OR (status = 'processing' AND (
                locked_by IS NULL
                OR locked_at IS NULL
                OR julianday(locked_at) IS NULL
                OR julianday(locked_at) <= julianday(?2)
              )))
         AND next_run_at <= ?1
       ORDER BY next_run_at ASC
       LIMIT ?3`,
      [now, staleBefore, limit],
    );
  }

  async getJob(id: string): Promise<PublishJob | null> {
    return this.queryFirst<PublishJob>('SELECT * FROM publish_jobs WHERE id = ?1', [id]);
  }

  async lockJob(id: string, lockedBy: string): Promise<boolean> {
    const now = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await this.query(
      `UPDATE publish_jobs
       SET status = 'processing', locked_by = ?1, locked_at = ?2, updated_at = datetime('now')
       WHERE id = ?4
         AND (status IN ('pending', 'failed')
              OR (status = 'processing' AND (
                locked_by IS NULL
                OR locked_at IS NULL
                OR julianday(locked_at) IS NULL
                OR julianday(locked_at) <= julianday(?3)
              )))
         AND NOT EXISTS (
           SELECT 1 FROM posts p
           WHERE p.id = publish_jobs.post_id AND p.status = 'cancelled'
         )`,
      [lockedBy, now, staleBefore, id],
    );
    return (res.meta?.changes ?? 0) > 0;
  }

  async completeJob(id: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs SET status = 'completed', updated_at = datetime('now') WHERE id = ?1`,
      [id],
    );
  }

  async failJob(id: string, error: string, nextRunAt: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs
       SET status = 'failed', last_error = ?1, next_run_at = ?2, updated_at = datetime('now')
       WHERE id = ?3`,
      [sanitizeErrorText(error), nextRunAt, id],
    );
  }

  async moveJobToDLQ(id: string): Promise<void> {
    await this.query(
      `UPDATE publish_jobs SET status = 'dlq', updated_at = datetime('now') WHERE id = ?1`,
      [id],
    );
  }

  async incrementJobAttempt(id: string, attempt: number): Promise<void> {
    await this.query(
      'UPDATE publish_jobs SET attempt = ?1, updated_at = datetime(\'now\') WHERE id = ?2',
      [attempt, id],
    );
  }

  /* ------------------------------------------------------------------ */
  /* Publish logs / audit                                               */
  /* ------------------------------------------------------------------ */

  async writeAuditLog(log: Omit<AuditLog, 'id' | 'createdAt'>): Promise<void> {
    await this.query(
      `INSERT INTO audit_logs
       (id, user_id, action, target_type, target_id, metadata, ip, user_agent, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now'))`,
      [
        crypto.randomUUID(),
        log.userId ?? null,
        log.action,
        log.targetType ?? null,
        log.targetId ?? null,
        log.metadata ? JSON.stringify(sanitizeMetadata(log.metadata)) : null,
        log.ip ?? null,
        log.userAgent ?? null,
      ],
    );
  }

  async writePublishLog({
    postId,
    accountId,
    platform,
    status,
    platformPostId,
    platformUrl,
    errorCode,
    errorMessage,
    attempt = 0,
  }: {
    postId: string;
    accountId: string;
    platform: Platform;
    status: 'success' | 'failed';
    platformPostId?: string | null;
    platformUrl?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    attempt?: number;
  }): Promise<void> {
    await this.query(
      `INSERT INTO publish_logs
       (id, post_id, account_id, platform, status, platform_post_id, platform_url,
        error_code, error_message, attempt, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now'))`,
      [
        crypto.randomUUID(),
        postId,
        accountId,
        platform,
        status,
        platformPostId ?? null,
        platformUrl ?? null,
        errorCode === undefined || errorCode === null ? errorCode : sanitizeErrorCode(errorCode),
        errorMessage === undefined || errorMessage === null ? errorMessage : sanitizeErrorText(errorMessage),
        attempt,
      ],
    );
  }

  async writeDeliveryAttempt(input: {
    targetId: string;
    jobId?: string | null;
    postId: string;
    platform: Platform;
    attempt: number;
    status: DeliveryAttempt['status'];
    errorCode?: string | null;
    errorMessage?: string | null;
    startedAt?: string;
    finishedAt?: string | null;
  }): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO delivery_attempts
       (id, target_id, job_id, post_id, platform, attempt, status, error_code,
        error_message, started_at, finished_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'))`,
      [
        id,
        input.targetId,
        input.jobId ?? null,
        input.postId,
        input.platform,
        input.attempt,
        input.status,
        input.errorCode === undefined || input.errorCode === null ? input.errorCode : sanitizeErrorCode(input.errorCode),
        input.errorMessage === undefined || input.errorMessage === null ? input.errorMessage : sanitizeErrorText(input.errorMessage),
        input.startedAt ?? new Date().toISOString(),
        input.finishedAt ?? null,
      ],
    );
    return id;
  }

  async listDeliveryAttempts(postId: string): Promise<DeliveryAttempt[]> {
    return this.queryAll<DeliveryAttempt>(
      'SELECT * FROM delivery_attempts WHERE post_id = ?1 ORDER BY attempt, created_at',
      [postId],
    );
  }

  /**
   * Close any still-open `started` attempt. A started row is the durable
   * evidence that a platform call may have been sent; it must not be left open
   * forever, but it also must not be silently treated as a clean failure.
   */
  async closeOpenDeliveryAttempts(
    jobId: string,
    status: Extract<DeliveryAttempt['status'], 'success' | 'failed' | 'uncertain'>,
    errorCode?: string | null,
    errorMessage?: string | null,
  ): Promise<void> {
    await this.query(
      `UPDATE delivery_attempts
       SET status = ?1, error_code = ?2, error_message = ?3, finished_at = ?4
       WHERE job_id = ?5 AND status = 'started'`,
      [
        status,
        errorCode === undefined || errorCode === null ? errorCode : sanitizeErrorCode(errorCode),
        errorMessage === undefined || errorMessage === null ? errorMessage : sanitizeErrorText(errorMessage),
        new Date().toISOString(),
        jobId,
      ],
    );
  }

  /* ------------------------------------------------------------------ */
  /* Optional browser-bridge metadata                                   */
  /* ------------------------------------------------------------------ */

  async createBrowserProfile(profile: Omit<BrowserProfile, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO browser_profiles
       (id, user_id, platform, account_id, label, bridge_profile_id, status,
        last_checked_at, last_error, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now'), datetime('now'))`,
      [
        id,
        profile.userId,
        profile.platform,
        profile.accountId ?? null,
        profile.label,
        profile.bridgeProfileId,
        profile.status,
        profile.lastCheckedAt ?? null,
        profile.lastError ?? null,
      ],
    );
    return id;
  }

  async listBrowserProfiles(userId: string): Promise<BrowserProfile[]> {
    return this.queryAll<BrowserProfile>(
      'SELECT * FROM browser_profiles WHERE user_id = ?1 ORDER BY created_at DESC',
      [userId],
    );
  }

  async getBrowserProfile(id: string): Promise<BrowserProfile | null> {
    return this.queryFirst<BrowserProfile>('SELECT * FROM browser_profiles WHERE id = ?1', [id]);
  }

  async updateBrowserProfile(
    id: string,
    updates: Partial<Pick<BrowserProfile, 'status' | 'lastCheckedAt' | 'lastError'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (updates.status !== undefined) { sets.push(`status = ?${i++}`); params.push(updates.status); }
    if (updates.lastCheckedAt !== undefined) { sets.push(`last_checked_at = ?${i++}`); params.push(updates.lastCheckedAt); }
    if (updates.lastError !== undefined) { sets.push(`last_error = ?${i++}`); params.push(updates.lastError === null ? null : sanitizeErrorText(updates.lastError)); }
    if (sets.length === 0) return;
    sets.push(`updated_at = datetime('now')`);
    params.push(id);
    await this.query(`UPDATE browser_profiles SET ${sets.join(', ')} WHERE id = ?${i}`, params);
  }

  async deleteBrowserProfile(id: string): Promise<void> {
    await this.query('DELETE FROM browser_profiles WHERE id = ?1', [id]);
  }

  async createBrowserJob(job: Omit<BrowserJob, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO browser_jobs
       (id, user_id, profile_id, post_id, target_id, kind, status, bridge_job_id,
        result_url, error_code, error_message, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'), datetime('now'))`,
      [
        id,
        job.userId,
        job.profileId,
        job.postId ?? null,
        job.targetId ?? null,
        job.kind,
        job.status,
        job.bridgeJobId ?? null,
        job.resultUrl ?? null,
        job.errorCode === undefined || job.errorCode === null ? job.errorCode : sanitizeErrorCode(job.errorCode),
        job.errorMessage === undefined || job.errorMessage === null ? job.errorMessage : sanitizeErrorText(job.errorMessage),
      ],
    );
    return id;
  }

  async getBrowserJob(id: string): Promise<BrowserJob | null> {
    return this.queryFirst<BrowserJob>('SELECT * FROM browser_jobs WHERE id = ?1', [id]);
  }

  async listBrowserJobs(userId: string, limit = 50): Promise<BrowserJob[]> {
    return this.queryAll<BrowserJob>(
      'SELECT * FROM browser_jobs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2',
      [userId, limit],
    );
  }

  async updateBrowserJob(
    id: string,
    updates: Partial<Pick<BrowserJob, 'status' | 'resultUrl' | 'errorCode' | 'errorMessage'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (updates.status !== undefined) { sets.push(`status = ?${i++}`); params.push(updates.status); }
    if (updates.resultUrl !== undefined) { sets.push(`result_url = ?${i++}`); params.push(updates.resultUrl); }
    if (updates.errorCode !== undefined) { sets.push(`error_code = ?${i++}`); params.push(updates.errorCode === null ? null : sanitizeErrorCode(updates.errorCode)); }
    if (updates.errorMessage !== undefined) { sets.push(`error_message = ?${i++}`); params.push(updates.errorMessage === null ? null : sanitizeErrorText(updates.errorMessage)); }
    if (sets.length === 0) return;
    sets.push(`updated_at = datetime('now')`);
    params.push(id);
    await this.query(`UPDATE browser_jobs SET ${sets.join(', ')} WHERE id = ?${i}`, params);
  }

  /* ------------------------------------------------------------------ */
  /* Media                                                              */
  /* ------------------------------------------------------------------ */

  async createMedia(media: Omit<Media, 'id' | 'createdAt'>): Promise<string> {
    const id = crypto.randomUUID();
    await this.query(
      `INSERT INTO media
       (id, user_id, filename, content_type, size_bytes, r2_key, r2_url,
        width, height, platform_variants, usage_count, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'))`,
      [
        id,
        media.userId,
        media.filename,
        media.contentType,
        media.sizeBytes,
        media.r2Key,
        media.r2Url ?? null,
        media.width ?? null,
        media.height ?? null,
        media.platformVariants ?? null,
        media.usageCount ?? 0,
      ],
    );
    return id;
  }

  async listMedia(userId: string): Promise<Media[]> {
    return this.queryAll<Media>(
      'SELECT * FROM media WHERE user_id = ?1 ORDER BY created_at DESC',
      [userId],
    );
  }

  async getMediaById(id: string): Promise<Media | null> {
    return this.queryFirst<Media>('SELECT * FROM media WHERE id = ?1', [id]);
  }

  async deleteMedia(id: string): Promise<void> {
    await this.query('DELETE FROM media WHERE id = ?1', [id]);
  }

  async incrementMediaUsage(id: string): Promise<void> {
    await this.query(
      'UPDATE media SET usage_count = usage_count + 1 WHERE id = ?1',
      [id],
    );
  }

  /* ------------------------------------------------------------------ */
  /* API keys                                                           */
  /* ------------------------------------------------------------------ */

  async listApiKeys(): Promise<ApiKey[]> {
    return this.queryAll<ApiKey>(
      'SELECT id, name, key_hash, is_active, last_used_at, created_at FROM api_keys ORDER BY created_at DESC',
      [],
    );
  }

  async findApiKeyByHash(keyHash: string): Promise<ApiKey | null> {
    return this.queryFirst<ApiKey>('SELECT * FROM api_keys WHERE key_hash = ?1 AND is_active = 1', [keyHash]);
  }

  async recordApiKeyUse(id: string): Promise<void> {
    await this.query(
      'UPDATE api_keys SET last_used_at = datetime(\'now\') WHERE id = ?1',
      [id],
    );
  }

  /* ------------------------------------------------------------------ */
  /* Owner password authentication                                      */
  /* ------------------------------------------------------------------ */

  async ensureOwnerUser(userId: string, email: string | null): Promise<void> {
    await this.query(
      `INSERT OR IGNORE INTO users (id, email, role) VALUES (?1, ?2, 'owner')`,
      [userId, email],
    );
  }

  async getAdminCredential(userId: string): Promise<AdminCredential | null> {
    return this.queryFirst<AdminCredential>(
      'SELECT * FROM admin_credentials WHERE user_id = ?1',
      [userId],
    );
  }

  async getAdminCredentialByEmail(email: string): Promise<AdminCredential | null> {
    return this.queryFirst<AdminCredential>(
      'SELECT * FROM admin_credentials WHERE email = ?1',
      [email.toLowerCase()],
    );
  }

  async createAdminCredential(credential: Omit<AdminCredential, 'createdAt' | 'updatedAt'>): Promise<void> {
    await this.query(
      `INSERT INTO admin_credentials (user_id, email, password_hash, created_at, updated_at)
       VALUES (?1, ?2, ?3, datetime('now'), datetime('now'))`,
      [credential.userId, credential.email.toLowerCase(), credential.passwordHash],
    );
  }

  async updateAdminPassword(userId: string, passwordHash: string): Promise<void> {
    await this.query(
      `UPDATE admin_credentials
       SET password_hash = ?1, updated_at = datetime('now')
       WHERE user_id = ?2`,
      [passwordHash, userId],
    );
  }

  async createAdminSession(session: AdminSession): Promise<void> {
    await this.query(
      `INSERT INTO admin_sessions
       (id, user_id, csrf_hash, created_at, last_seen_at, expires_at, revoked_at, user_agent, ip)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8)`,
      [
        session.id,
        session.userId,
        session.csrfHash,
        session.createdAt,
        session.lastSeenAt,
        session.expiresAt,
        session.userAgent ?? null,
        session.ip ?? null,
      ],
    );
  }

  async getAdminSession(id: string): Promise<AdminSession | null> {
    return this.queryFirst<AdminSession>('SELECT * FROM admin_sessions WHERE id = ?1', [id]);
  }

  async touchAdminSession(id: string, lastSeenAt: string): Promise<void> {
    await this.query(
      'UPDATE admin_sessions SET last_seen_at = ?1 WHERE id = ?2 AND revoked_at IS NULL',
      [lastSeenAt, id],
    );
  }

  async revokeAdminSession(id: string): Promise<void> {
    await this.query(
      `UPDATE admin_sessions SET revoked_at = datetime('now')
       WHERE id = ?1 AND revoked_at IS NULL`,
      [id],
    );
  }

  async revokeAllAdminSessions(userId: string): Promise<void> {
    await this.query(
      `UPDATE admin_sessions SET revoked_at = datetime('now')
       WHERE user_id = ?1 AND revoked_at IS NULL`,
      [userId],
    );
  }
}
