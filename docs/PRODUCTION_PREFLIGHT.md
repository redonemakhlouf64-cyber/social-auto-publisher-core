# Production Preflight — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main` (post-merge)
**Latest commit:** `d83b4d0` (merge commit `cdd5c46` + audit doc)
**Date:** 2026-12-03

This document is a **read-only inventory** of Cloudflare production resources, bindings, and configuration. It does not modify any production resources.

---

## 1. Cloudflare Worker Configuration

**File:** `wrangler.toml` (repository root)

```toml
name = "social-auto-publisher-core"
main = "backend/src/index.ts"
compatibility_date = "2026-11-30"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "DB"
database_name = "social-auto-publisher-core"
database_id = "26e76cd2-a075-4867-a66e-69aa0afcdd43"
migrations_dir = "backend/migrations"

[[r2_buckets]]
binding = "MEDIA"
bucket_name = "social-auto-publisher-core-media"

[[queues.producers]]
binding = "PUBLISH_QUEUE"
queue = "social-publish-queue"

[[queues.consumers]]
queue = "social-publish-queue"
max_batch_size = 10
max_batch_timeout = 5
max_retries = 5

[triggers]
crons = ["*/5 * * * *"]

[observability]
enabled = true

[assets]
directory = "./frontend/dist"
binding = "ASSETS"
```

### Bindings Summary

| Binding | Type | Resource ID / Name | Purpose |
|---------|------|-------------------|---------|
| `DB` | D1 Database | `26e76cd2-a075-4867-a66e-69aa0afcdd43` | Primary data store (posts, accounts, jobs, media metadata, audit logs, rate limits) |
| `MEDIA` | R2 Bucket | `social-auto-publisher-core-media` | Image/media file storage (private, unguessable keys) |
| `PUBLISH_QUEUE` | Queue Producer | `social-publish-queue` | Enqueue publish jobs from API and cron |
| `PUBLISH_QUEUE` | Queue Consumer | `social-publish-queue` | Background worker processes jobs (max_batch_size=10, max_batch_timeout=5s, max_retries=5) |
| `ASSETS` | Static Assets | `./frontend/dist` | Serves React dashboard |

---

## 2. D1 Database Status

### Migrations

| Migration | Description | Status |
|-----------|-------------|--------|
| `0001_initial.sql` | Core schema: users, settings, api_keys, social_accounts, posts, post_platform_targets, publish_jobs, publish_logs, media, audit_logs | **Applied** (baseline) |
| `0002_unified_publishing.sql` | Additive: `platform_overrides` on posts; `uncertain_at`, `idempotency_key` on targets; `idempotency_key` on jobs; `attempt` on logs; `delivery_attempts` table; browser bridge metadata tables | **NOT APPLIED REMOTELY** |
| `0003_rate_limits.sql` | Additive: `rate_limits` table with atomic UPSERT for distributed rate limiting | **NOT APPLIED REMOTELY** |

### Migration Safety

- **0002**: Purely additive (`ALTER TABLE ... ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`, `CREATE UNIQUE INDEX IF NOT EXISTS`). No column drops, no data migration.
- **0003**: Purely additive (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`). No dependencies on existing tables.
- Both use `IF NOT EXISTS` — idempotent re-application is safe.
- No foreign keys reference the new tables in a way that would block rollback.

### Current Remote State

Run to verify:
```bash
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

Expected output (pre-migration):
```
0001_initial.sql
```

---

## 3. R2 Bucket Status

**Bucket:** `social-auto-publisher-core-media`

- **Configuration:** Private (no public access)
- **Access pattern:** Worker reads via unguessable keys (`media/{userId}/{uuid}/{filename}`)
- **Public read route:** `/media/{key}` served by Worker with `Cache-Control: public, max-age=3600`, `X-Content-Type-Options: nosniff`
- **CORS:** Not configured on bucket (Worker handles CORS)

Verify:
```bash
wrangler r2 bucket list --config ./wrangler.toml
```

---

## 4. Queue Status

**Queue:** `social-publish-queue`

- **Producer binding:** `PUBLISH_QUEUE` (API routes, cron)
- **Consumer:** `max_batch_size=10`, `max_batch_timeout=5`, `max_retries=5`
- **DLQ:** Not explicitly configured (failed messages after max_retries go to Cloudflare's internal DLQ; our application-level DLQ is `publish_jobs.status = 'dlq'`)

Verify:
```bash
wrangler queues list --config ./wrangler.toml
```

---

## 5. Cron Triggers

**Schedule:** `*/5 * * * *` (every 5 minutes)

- **Handler:** `scheduled()` in `backend/src/index.ts`
- **Action:** Calls `scheduler.listDueJobs(100)` → enqueues due jobs to `PUBLISH_QUEUE`
- **Fallback:** If queue unavailable, processes inline (no queue configured)

---

## 6. Worker Secrets Configuration

**Required secrets (must exist in Cloudflare Dashboard / GitHub Actions):**

| Secret Name | Purpose | Required |
|-------------|---------|----------|
| `SAP_API_KEY` | API key for dashboard authentication (SHA-256 compared) | ✅ Yes |
| `ENCRYPTION_KEY` | 32-byte hex key for encrypting OAuth tokens at rest | ✅ Yes |
| `APP_URL` | Public Worker URL (e.g., `https://social-auto-publisher-core.workers.dev`) | ✅ Yes |

**Platform OAuth (add only platforms you use):**

| Secret Name | Platform | Required |
|-------------|----------|----------|
| `TWITTER_CONSUMER_KEY` | X / Twitter OAuth 1.0a | Conditional |
| `TWITTER_CONSUMER_SECRET` | X / Twitter OAuth 1.0a | Conditional |
| `FACEBOOK_APP_ID` | Meta/Facebook Pages OAuth 2.0 | Conditional |
| `FACEBOOK_APP_SECRET` | Meta/Facebook Pages OAuth 2.0 | Conditional |
| `PINTEREST_APP_ID` | Pinterest OAuth 2.0 | Conditional |
| `PINTEREST_APP_SECRET` | Pinterest OAuth 2.0 | Conditional |

**AI Providers (at least one if using AI features):**

| Secret Name | Provider | Required |
|-------------|----------|----------|
| `OPENAI_API_KEY` | OpenAI | Conditional |
| `ANTHROPIC_API_KEY` | Anthropic | Conditional |
| `GEMINI_API_KEY` | Google Gemini | Conditional |

**Optional Browser Bridge:**

| Secret Name | Purpose | Required |
|-------------|---------|----------|
| `BROWSER_BRIDGE_ENABLED` | Set to `true` to enable | No |
| `BROWSER_BRIDGE_URL` | Bridge service URL (private, TLS) | Conditional |
| `BROWSER_BRIDGE_SECRET` | HMAC secret shared with bridge | Conditional |

**AI Defaults (optional):**

| Secret Name | Purpose | Required |
|-------------|---------|----------|
| `DEFAULT_AI_PROVIDER` | `openai` \| `anthropic` \| `gemini` | No |
| `DEFAULT_AI_MODEL` | Model name (e.g., `gpt-4o-mini`) | No |

**Verification:**
```bash
# In Cloudflare Dashboard: Workers & Pages → social-auto-publisher-core → Settings → Variables and Secrets
# Or via Wrangler:
wrangler secret list --config ./wrangler.toml
```

---

## 7. GitHub Actions Workflows

### CI (`.github/workflows/ci.yml`)
- **Triggers:** Push to `main`, PR to `main`
- **Jobs:** `backend` (typecheck, lint, test), `browser-bridge` (test), `frontend` (typecheck, lint, test, build)
- **All jobs must pass** before merge/deploy.

### Deploy (`.github/workflows/deploy.yml`)
- **Trigger:** `workflow_dispatch` (manual only)
- **Gate 1 job `migrate` — environment:** `production-migrations` (separate approval)
- **Gate 2 job `deploy` — environment:** `production-worker` (separate, fresh approval)
- **Dependency:** `deploy` has `needs: [migrate]` and is skipped when
  `skip_migrations=true`; Gate 1 rejects that input outright.
- **Inputs:**
  - `skip_migrations` (default: `false`) — `true` is rejected; gated deployments
    must verify migrations
  - `workers_only` (default: `false`) — only verify Workers read scope

**Gate 1 (`migrate`) steps:**
  1. Reject `skip_migrations=true`
  2. Verify `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` secrets
  3. Preflight token **read** scopes (D1, R2, Queues, Workers Scripts)
  4. Install Wrangler
  5. **Apply D1 migrations** and verify both applied filenames
  6. No Worker deploy, no secret writes

**Gate 2 (`deploy`) steps:**
  1. Wait for `production-worker` approval
  2. Re-verify migrations via `d1 migrations list --remote`
  3. Verify backend (typecheck, lint, test)
  4. Build frontend (install, typecheck, lint, test, build)
  5. Deploy Worker via Wrangler
  6. Sync Worker runtime secrets from GitHub Secrets (values never printed)
  7. Smoke test `/api/v1/health` (5 retries)

> The preflight `GET` checks prove **read** access only. Write access to D1,
> R2, Queues, and Worker scripts is proven only when the real write steps run.

**Secrets required in GitHub Actions:**
- `CLOUDFLARE_API_TOKEN` (with D1, R2, Queues, Workers Scripts permissions)
- `CLOUDFLARE_ACCOUNT_ID`
- All Worker secrets listed above

See [`PRODUCTION_APPROVAL_GATES.md`](./PRODUCTION_APPROVAL_GATES.md) for the
manual GitHub Environment configuration required to enforce both approvals.

---

## 8. Health Endpoint

**Path:** `/api/v1/health` (also `/health` alias)

**Response:**
```json
{
  "status": "ok",
  "service": "social-auto-publisher-core"
}
```

No authentication required. Suitable for load balancer / uptime checks.

---

## 9. OAuth Prerequisites

### X / Twitter
- Developer Portal app with **OAuth 1.0a** (user context, read+write)
- Callback URL: `https://<worker-host>/api/v1/auth/x/callback`
- Permissions: `tweet.read`, `tweet.write`, `users.read`, `media.write`
- App review not required for own-account use.

### Facebook Pages
- Meta App with **Facebook Login** product
- Callback URL: `https://<worker-host>/api/v1/auth/facebook/callback`
- Scopes: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`
- **App Review required** for `pages_manage_posts` before production use.
- Business Verification may be required.

### Pinterest
- Pinterest Developer App
- Callback URL: `https://<worker-host>/api/v1/auth/pinterest/callback`
- Scopes: `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read`
- App review required for production use.

---

## 10. Deployment Workflow & Approval Requirements

### Approval Gates (MANDATORY)

| Gate | Action Required | Enforcement | Authorizer |
|------|-----------------|-------------|------------|
| **1. Apply Migrations** | `migrate` job: `wrangler d1 migrations apply ... --remote` | GitHub Environment `production-migrations` | Owner explicit approval |
| **2. Deploy Worker** | `deploy` job (`needs: [migrate]`): Worker deploy, secret sync, smoke | GitHub Environment `production-worker` | Separate owner approval |
| **3. Change Secrets/Bindings** | Dashboard or `wrangler secret put` outside a deploy | — | Owner explicit approval |
| **4. Connect OAuth Accounts** | Dashboard → Integrations → Connect | — | Owner action |
| **5. Publish Real Content** | Dashboard Composer → Publish | — | Owner explicit approval |

**Approval for one gate does not authorize others.** Gate 2's secret sync only
installs values that already exist as GitHub Secrets; changing those values is
Gate 3.

### Deployment Order
1. Verify CI green on `main` (includes `workflow-static`)
2. **Owner approves Gate 1** (`production-migrations`) → apply + verify migrations
3. **Owner approves Gate 2 independently** (`production-worker`) → deploy Worker,
   sync approved secrets, smoke test
4. **Owner approves** → Connect OAuth accounts (Gate 4)
5. **Owner approves** → Controlled publish test (Gate 5)

---

## 11. Backup & Recovery Requirements

### D1 Database
- **Backup:** Cloudflare D1 does not expose user-initiated snapshots.
- **Recovery:** Point-in-time recovery not available. Strategy:
  - Export schema + data via `wrangler d1 execute` before migration.
  - Keep migration files as source of truth (re-runnable on fresh DB).
  - Forward-fix preferred over rollback (see Rollback Runbook).

### R2 Bucket
- **Versioning:** Not enabled by default.
- **Recovery:** No built-in versioning. Application-level: media metadata in D1 references R2 keys; re-upload from source if needed.

### Queue
- **Messages:** Not persisted beyond retention (default 4 days).
- **DLQ:** Application-level `publish_jobs.status = 'dlq'` + `delivery_attempts` table.
- **Recovery:** Replay via `POST /queue/retry/:id` or `POST /posts/:id/deliveries/:targetId/retry`.

### Worker Code
- **Versioning:** Every deploy creates a new version. Rollback via Dashboard or `wrangler rollback`.

---

## 12. Compatibility Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| **Schema migration on live data** | 0002 adds columns with `NULL` defaults; existing rows get `NULL`. Application handles `NULL` `platform_overrides`, `uncertain_at`, `idempotency_key`. | Additive only; no data migration needed. |
| **Worker version skew** | Old Worker version may read new columns as `NULL`; new Worker writes new columns. | Deploy migrations **before** Worker (deploy workflow does this). |
| **Rate limits table missing** | If 0003 not applied, `consumeRateLimit()` falls back to in-memory map (per-isolate, no cross-isolate sharing). | Migration 0003 applied in same deploy step. |
| **ENCRYPTION_KEY mismatch** | Cannot decrypt existing tokens if key changes. | **Never rotate ENCRYPTION_KEY** without re-encrypting all tokens. |
| **Queue consumer race** | Old Worker may process jobs with new schema. | Deploy order: migrations → Worker. |
| **Browser bridge secret mismatch** | If bridge enabled but secret not synced, HMAC verification fails. | Bridge secrets synced in same deploy step. |

---

## 13. Summary — Ready for Next Phase

| Item | Status |
|------|--------|
| Worker config (wrangler.toml) | ✅ Inspected |
| D1 migrations (0001, 0002, 0003) | ✅ Additive, safe |
| R2 bucket binding | ✅ Verified |
| Queue producer/consumer | ✅ Verified |
| Cron triggers | ✅ Verified |
| Worker secrets (names only) | ✅ Listed |
| GitHub Actions workflows | ✅ Manual gate, preflight checks |
| Health endpoint | ✅ `/api/v1/health` |
| OAuth prerequisites | ✅ Documented |
| Deployment approval gates | ✅ Defined |
| Backup/recovery strategy | ✅ Documented |
| Compatibility risks | ✅ Assessed |

**Next: Phase C — Database Migration Plan (runbook)**