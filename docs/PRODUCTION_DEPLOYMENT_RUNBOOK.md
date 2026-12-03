# Production Deployment Runbook — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main`
**Date:** 2026-12-03

This runbook covers **Phase C (Database Migration Plan — Gate 1)** and **Phase D (Worker Release Plan — Gate 2)**.
Approval enforcement is documented in [`PRODUCTION_APPROVAL_GATES.md`](./PRODUCTION_APPROVAL_GATES.md) and [`UNIFIED_PRODUCTION_READINESS_REPORT.md`](./UNIFIED_PRODUCTION_READINESS_REPORT.md).

---

## Pre-Deployment Checklist (Before Gate 1)

- [ ] Approval PR merged to `main` and CI (`workflow-static`, `backend`, `browser-bridge`, `frontend`) is green on `main`.
- [ ] Both GitHub Environments created and protected in **Settings → Environments**:
  - `production-migrations` (required reviewer(s), `main`-only branch rule, recommended 5-minute wait timer)
  - `production-worker` (required reviewer(s), `main`-only branch rule, recommended 5-minute wait timer)
- [ ] GitHub Secrets verified present (names only): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`.
- [ ] Production D1 database identity confirmed: `social-auto-publisher-core` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`).
- [ ] Baseline Worker rollback version recorded: `902ab618-e7f5-4b6c-96aa-c68cd8be546f` (`https://social-auto-publisher-core.makhloufmohssine43.workers.dev`).

---

## Phase C — Database Migration Plan (Gate 1)

### Migration Order

```text
0001_initial.sql             <- Already applied remotely (baseline)
0002_unified_publishing.sql  <- Pending (additive)
0003_rate_limits.sql         <- Pending (additive)
```

### Gate 1 Execution (Requires Explicit Owner Approval on `production-migrations`)

#### Option A: Via Deploy Workflow (Recommended)

In GitHub Actions, run **Deploy to Cloudflare** (`workflow_dispatch`) on `main` with:
- `skip_migrations`: `false` (required; `true` fails Gate 1 and blocks Gate 2)
- `workers_only`: `false` (recommended)

Gate 1 (`migrate` job on environment `production-migrations`) executes:
```bash
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```
Gate 1 **never** deploys the Worker and **never** writes runtime secrets.

#### Option B: Manual CLI (Only if workflow unavailable & explicitly approved)

```bash
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

**Expected output from `wrangler d1 migrations list ... --remote`:**
```text
0001_initial.sql
0002_unified_publishing.sql
0003_rate_limits.sql
```

### Migration Details & Repeated Application Safety

- **`0002_unified_publishing.sql` (additive):** adds nullable columns (`posts.platform_overrides`, `post_platform_targets.uncertain_at`, `post_platform_targets.idempotency_key`, `publish_jobs.idempotency_key`), `publish_logs.attempt` (`NOT NULL DEFAULT 0`), unique indexes (`idx_targets_idempotency`, `idx_jobs_idempotency`), and tables (`delivery_attempts`, `browser_profiles`, `browser_jobs`).
- **`0003_rate_limits.sql` (additive):** creates `rate_limits` table (`bucket TEXT PRIMARY KEY`) and `idx_rate_limits_expires`.
- **Repeated application safety:** `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` are idempotent. **`ALTER TABLE ... ADD COLUMN` is NOT idempotent in SQLite/D1** (re-running fails with `duplicate column name`). Safety relies on Wrangler's `d1_migrations` ledger; never re-run migration SQL manually against an already-migrated database.

### Compatibility Matrix

| Schema Version | Worker Version | Compatible? |
|----------------|----------------|-------------|
| `0001` only | Old Worker (`902ab618...`) | ✅ Yes |
| `0001 + 0002 + 0003` | Old Worker (`902ab618...`) | ✅ Yes (new columns/tables ignored or nullable) |
| `0001` only | New Worker (`main`) | ❌ No (new Worker writes/queries new schema) |
| `0001 + 0002 + 0003` | New Worker (`main`) | ✅ Yes — Target state |

### Backup & Restore Procedure

> **Validation status: NOT TESTED.** The Wrangler D1 `.dump` / restore procedure below is documented for reference but has **not** been executed end-to-end in an isolated staging database. Do not treat it as a verified recovery path until proven in staging (see [`FINAL_OPERATIONAL_VALIDATION.md`](./FINAL_OPERATIONAL_VALIDATION.md) §2).

1. **Schema backup:** `backend/migrations/0001_initial.sql`, `0002_unified_publishing.sql`, `0003_rate_limits.sql`.
2. **Data export (staging-unverified):**
   ```bash
   wrangler d1 execute social-auto-publisher-core --remote --command=".dump" > backup-$(date +%Y%m%d).sql
   ```
3. **Restore to fresh DB (must be validated in staging before relying on it):**
   ```bash
   wrangler d1 create social-auto-publisher-core-restore --remote
   wrangler d1 execute social-auto-publisher-core-restore --remote --file=backup-YYYYMMDD.sql
   wrangler d1 migrations apply social-auto-publisher-core-restore --remote --config ./wrangler.toml
   ```

---

## Phase D — Worker Release Plan (Gate 2)

### Local Build & Verification Commands

```bash
npm run test:workflows
cd backend && npm run typecheck && npm run lint && npm test
cd ../frontend && npm run typecheck && npm run lint && npm test && npm run build
cd ../browser-bridge && npm test
```

### Gate 2 Execution (Requires Separate Explicit Owner Approval on `production-worker`)

Once Gate 1 succeeds, GitHub pauses `deploy` at environment `production-worker`. After fresh owner approval, Gate 2 executes:

1. Preflight check for `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`, plus read-only Cloudflare checks.
2. Independent read-only migration verification (`wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml`) requiring `0001_initial`, `0002_unified_publishing`, and `0003_rate_limits`.
3. Backend verification (`typecheck`, `lint`, `test`) and frontend build (`typecheck`, `lint`, `test`, `build`).
4. Worker deployment:
   ```bash
   wrangler deploy --config ./wrangler.toml --minify
   ```
5. Secure secret synchronization (never printed, never rotating `ENCRYPTION_KEY`):
   ```bash
   printf '%s' "$value" | wrangler secret put "$name" --config ./wrangler.toml >/dev/null
   ```
   Syncs required `SAP_API_KEY`, `ENCRYPTION_KEY`, `APP_URL` (falls back to `DEPLOY_URL`), plus any configured optional OAuth / AI / Browser Bridge secrets.
6. Automated read-only smoke test:
   - `GET <DEPLOY_URL>/api/v1/health` (5 retries, expects HTTP 200 and `.status == "ok"`)
   - `GET <DEPLOY_URL>/` (expects HTTP 200 and `social-auto-publisher-core` in dashboard HTML)

> Note: `wrangler` (`workerd`) does not execute on Android arm64 (Termux), so remote deployments and Wrangler CLI commands must run via GitHub Actions Linux runners or a supported Linux/macOS/Windows host.

### Gradual Deployment & Version Tracking

Cloudflare Workers deployments replace the active version atomically (no percentage canary configured). Record the new Version ID from the Gate 2 `Deploy Worker` output alongside the pre-deploy rollback reference (`902ab618-e7f5-4b6c-96aa-c68cd8be546f`).

---

## Post-Deployment Read-Only Verification & Monitoring

After Gate 2 completes (without connecting OAuth accounts or publishing content):

```bash
BASE="https://social-auto-publisher-core.makhloufmohssine43.workers.dev"

# 1. Health endpoint (unauthenticated, read-only)
curl -fsS "$BASE/api/v1/health" | jq -e '.status == "ok"'

# 2. Dashboard shell loads (read-only)
curl -fsS "$BASE/" | grep -q "social-auto-publisher-core"

# 3. Unauthenticated protection check (expects HTTP 401)
test "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/api/v1/accounts")" = "401"

# 4. Authenticated read-only checks (requires $SAP_API_KEY; records only rate-limit counter)
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts" | jq -e '.accounts | length >= 0'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/integrations" | jq -e '.integrations | length == 3'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/media" | jq -e '.media | length >= 0'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/queue" | jq -e '.queue | length >= 0'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/queue/dlq" | jq -e '.deadLetter | length >= 0'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/analytics" | jq -e '.totals | length >= 0'

# 5. Rate-limit headers present on authenticated API responses
curl -fsS -D - -o /dev/null -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts" | grep -qi "x-ratelimit-limit"

# 6. Cloudflare resource read checks (from Linux/CI host)
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
wrangler queues info social-publish-queue --config ./wrangler.toml
wrangler r2 bucket list --config ./wrangler.toml
```

### Operational Monitoring

- Tail live Worker logs: `wrangler tail --config ./wrangler.toml`
- Watch Cloudflare Workers Observability (`[observability] enabled = true` in `wrangler.toml`) for 5xx errors, cron execution (`*/5 * * * *`), queue consumer failures, and DLQ growth (`GET /api/v1/queue/dlq`).
- **Do not** connect OAuth accounts (Gate 4) or publish real content (Gate 5) without separate explicit owner approval.
