# Production Preflight — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main`
**Baseline `main` Commit (pre-PR):** `7d9fe5e` (includes PR #1 merge `cdd5c46`, audit, and runbooks)
**Date:** 2026-12-03

This document is a **read-only inventory** of Cloudflare production resources, bindings, GitHub configuration, and deployment prerequisites. It does not modify any production resources.

---

## 1. Cloudflare Worker & Production Baseline Identity

**Configuration file:** [`wrangler.toml`](../wrangler.toml) (repository root)

| Field | Value |
|-------|-------|
| Worker Name | `social-auto-publisher-core` |
| Production URL | `https://social-auto-publisher-core.makhloufmohssine43.workers.dev` |
| Baseline Deployed Version ID (rollback ref) | `902ab618-e7f5-4b6c-96aa-c68cd8be546f` (from `Deploy to Cloudflare` run `46862635896`, `2026-12-02T10:35:02Z`, `main` commit `2758f7b`) |
| Compatibility Date / Flags | `2026-11-30` / `["nodejs_compat"]` |

### Bindings Summary (`wrangler.toml`)

| Binding | Type | Resource ID / Name | Purpose |
|---------|------|--------------------|---------|
| `DB` | D1 Database | `social-auto-publisher-core` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`) | Primary data store (posts, accounts, jobs, media metadata, audit logs, rate limits) |
| `MEDIA` | R2 Bucket | `social-auto-publisher-core-media` | Private media object storage |
| `PUBLISH_QUEUE` | Queue Producer | `social-publish-queue` | Enqueue publish jobs from API and cron |
| `PUBLISH_QUEUE` | Queue Consumer | `social-publish-queue` (`max_batch_size=10`, `max_batch_timeout=5`, `max_retries=5`) | Background job processor |
| `ASSETS` | Static Assets | `./frontend/dist` | Serves React dashboard |

---

## 2. D1 Database Status

- **Database Name:** `social-auto-publisher-core`
- **Database UUID:** `26e76cd2-a075-4867-a66e-69aa0afcdd43` (verified in `wrangler.toml` and `Cloudflare Diagnostics` run `46855087933`)
- **Migrations Directory:** `backend/migrations`

### Migrations

| Migration | Description | Remote Status |
|-----------|-------------|---------------|
| `0001_initial.sql` | Core schema (11 tables, 12 indexes, owner seed) | **Applied** (baseline) |
| `0002_unified_publishing.sql` | Additive: `platform_overrides`, `uncertain_at`, `idempotency_key`, `attempt`, `delivery_attempts`, `browser_profiles`, `browser_jobs` | **Pending** (Gate 1) |
| `0003_rate_limits.sql` | Additive: `rate_limits` table + `idx_rate_limits_expires` | **Pending** (Gate 1) |

### Migration Safety

- **0002**: Additive schema (`ALTER TABLE ... ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`, `CREATE UNIQUE INDEX IF NOT EXISTS`). No destructive SQL.
- **0003**: Additive schema (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`). No foreign keys.
- **Repeated application note**: `CREATE TABLE/INDEX IF NOT EXISTS` statements are idempotent; `ALTER TABLE ... ADD COLUMN` is **not** idempotent in SQLite/D1 and relies on Wrangler's `d1_migrations` ledger so each file runs once.

---

## 3. R2 Bucket, Queue, and Cron Status

- **R2 Bucket (`MEDIA`):** `social-auto-publisher-core-media` — private bucket; public read only via Worker `/media/{key}` for unguessable UUID keys (`Cache-Control: public, max-age=3600`, `X-Content-Type-Options: nosniff`). Exists per diagnostics run `46855087933`.
- **Queue (`PUBLISH_QUEUE`):** `social-publish-queue` — producer + consumer (`max_batch_size=10`, `max_batch_timeout=5`, `max_retries=5`). Application-level DLQ is `publish_jobs.status = 'dlq'`. Exists per diagnostics run `46855087933`.
- **Cron Trigger:** `*/5 * * * *` — `scheduled()` in `backend/src/index.ts` queries due jobs and enqueues them to `PUBLISH_QUEUE`.

---

## 4. GitHub Secrets & Worker Runtime Secrets (Names Only)

### Observed GitHub Actions Repository Secrets
Verified via read-only GitHub API (`gh api repos/.../actions/secrets --jq '.secrets[].name'`):

| Secret Name | Status in GitHub Secrets | Required for Deploy | Notes |
|-------------|--------------------------|---------------------|-------|
| `CLOUDFLARE_ACCOUNT_ID` | ✅ Present | Yes (Gate 1 & Gate 2) | Value never printed |
| `CLOUDFLARE_API_TOKEN` | ✅ Present | Yes (Gate 1 & Gate 2) | Read vs write scope distinction applies (see §6) |
| `SAP_API_KEY` | ✅ Present | Yes (Gate 2 secret sync) | Bearer API key (SHA-256 compared) |
| `ENCRYPTION_KEY` | ✅ Present | Yes (Gate 2 secret sync) | 32-byte AES-GCM key; **never rotate** without re-encrypting stored tokens |

### Optional / Conditional Secrets (Not Currently in GitHub Secrets)

| Secret Name | Purpose | Status in GitHub Secrets |
|-------------|---------|--------------------------|
| `APP_URL` | Public Worker URL override | Not set (Gate 2 defaults to `DEPLOY_URL`) |
| `TWITTER_CONSUMER_KEY` / `TWITTER_CONSUMER_SECRET` | X / Twitter OAuth 1.0a | Not set |
| `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` | Meta / Facebook Pages OAuth 2.0 | Not set |
| `PINTEREST_APP_ID` / `PINTEREST_APP_SECRET` | Pinterest OAuth 2.0 | Not set |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | AI content generation | Not set (`/api/v1/ai/*` returns `AI_PROVIDER_NOT_CONFIGURED`) |
| `DEFAULT_AI_PROVIDER` / `DEFAULT_AI_MODEL` | Optional AI defaults | Not set |
| `BROWSER_BRIDGE_ENABLED` / `BROWSER_BRIDGE_URL` / `BROWSER_BRIDGE_SECRET` | Optional isolated browser bridge | Not set (disabled by default) |

---

## 5. GitHub Environments Protection Status

Observed via read-only GitHub API (`gh api repos/.../environments`):

| Environment | Exists on GitHub? | Protection Rules | Status |
|-------------|-------------------|------------------|--------|
| `production` (legacy) | Yes | None (`protection_rules: []`, `deployment_branch_policy: null`) | Superseded; no longer used by `deploy.yml` |
| `production-migrations` (Gate 1) | ❌ **No** | Not configured | **Owner action required before Gate 1** |
| `production-worker` (Gate 2) | ❌ **No** | Not configured | **Owner action required before Gate 2** |

---

## 6. Cloudflare Token Permissions (Read vs Write)

- **Deploy workflow preflight (`migrate` and `deploy` jobs):** executes `GET` requests (`/d1/database?per_page=1`, `/r2/buckets`, `/queues?per_page=1`, `/workers/scripts`). A `200` + `success: true` response proves **read/list access only** — it does **not** prove write permissions (`D1: Edit`, `Workers R2 Storage: Edit`, `Queues: Edit`, `Workers Scripts: Edit`).
- **Historical diagnostics (`46855087933`, `2026-12-02T09:50:40Z`):** passed account/D1/R2/Queues/Workers read checks, `/workers/scripts/social-auto-publisher-core/secrets` HTTP 200, temporary Worker upload/delete (`probe_worker=true`), and R2 write/read/delete (`probe_r2=true`).
- **D1 migration write proof:** Previous deploy run `46862635896` logged `No migrations to apply!`, so applying `0002` and `0003` in Gate 1 will exercise D1 write permission for the current token state.

---

## 7. Workflows & Health Endpoint

- **CI (`.github/workflows/ci.yml`):** triggers on `push` and `pull_request` to `main`; runs `workflow-static`, `backend`, `browser-bridge`, and `frontend`. Never deploys or migrates.
- **Deploy (`.github/workflows/deploy.yml`):** triggers only on `workflow_dispatch`; enforces two separate jobs/environments (`migrate` on `production-migrations` → `deploy` on `production-worker`).
- **Health endpoint:** `GET /api/v1/health` (and `/health` alias) returns `{"status":"ok","service":"social-auto-publisher-core","time":"..."}` with no auth and no state mutation.

---

## 8. Backup & Recovery Status

> **Validation status: NOT TESTED.** Cloudflare D1 has no user-initiated snapshots and no point-in-time recovery. While schema application (`0001`→`0002`→`0003`) was verified in isolated local SQLite, an actual Wrangler D1 `.dump` → restore round trip has **not** been executed. See [`FINAL_OPERATIONAL_VALIDATION.md`](./FINAL_OPERATIONAL_VALIDATION.md) §2.

- **D1:** Export/restore procedure is documented in `PRODUCTION_DEPLOYMENT_RUNBOOK.md` (unverified until tested in an isolated staging DB). Forward-fix is preferred.
- **R2:** Bucket versioning not enabled by default; metadata in D1 references R2 keys.
- **Queue:** 4-day retention; application DLQ (`publish_jobs.status = 'dlq'`) + `delivery_attempts`.
- **Worker Code:** Instant rollback to `902ab618-e7f5-4b6c-96aa-c68cd8be546f` via Dashboard or `wrangler rollback` (code/assets only).

---

## 9. Approval Gates & Compatibility Risks

| Gate | Action | GitHub Environment | Authorizer |
|------|--------|--------------------|------------|
| **1** | Apply & verify D1 migrations (`0002`, `0003`) | `production-migrations` | Owner explicit approval |
| **2** | Deploy Worker + sync existing secrets + read-only smoke | `production-worker` (`needs: [migrate]`) | Fresh independent owner approval |
| **3** | Create, modify, or rotate secrets/bindings | Dashboard / Wrangler | Separate owner approval |
| **4** | Connect OAuth accounts | Dashboard | Owner action |
| **5** | Publish real content | Dashboard | Separate owner approval |

Key compatibility rule: **Apply D1 migrations before deploying the new Worker.** Old Worker (`902ab618-e7f5-4b6c-96aa-c68cd8be546f`) remains compatible with `0001+0002+0003` because all new columns/tables are additive; new Worker requires `0002` and `0003`.
