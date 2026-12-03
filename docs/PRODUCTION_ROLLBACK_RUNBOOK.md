# Production Rollback Runbook — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main`
**Date:** 2026-12-03

This runbook covers **Phase G (Rollback Plan)** and post-deployment verification. It documents how to roll back the Worker, what **cannot** be rolled back (D1, R2, Queue, Secrets), and how to handle uncertain deliveries during/after rollback.

---

## Critical Principle

> **Worker rollback does NOT roll back D1, R2, Queue state, or Worker secrets.**

| Resource | Rollback via Worker Version? | Notes |
|----------|------------------------------|-------|
| Worker code & static assets | ✅ Yes (`wrangler rollback`) | Instant (~10–30s propagation) |
| D1 schema / data | ❌ No | Forward-fix only; migrations `0002` and `0003` are additive |
| R2 objects | ❌ No | Manual object management if needed |
| Queue messages | ❌ No | DLQ recovery via API; messages expire after 4 days |
| Worker secrets | ❌ No | Must be re-synced manually if changed |
| Browser Bridge | ❌ No | Separate optional service; deployed independently |

**Recorded Pre-Deploy Rollback Reference:**
- **Worker:** `social-auto-publisher-core`
- **Production URL:** `https://social-auto-publisher-core.makhloufmohssine43.workers.dev`
- **Baseline Version ID:** `902ab618-e7f5-4b6c-96aa-c68cd8be546f` (deployed in run `46862635896` on `2026-12-02T10:35:02Z` from `main` commit `2758f7b`)

---

## 1. Worker Rollback (Code & Assets Only)

### Via Cloudflare Dashboard (Recommended)

1. Go to **Workers & Pages** → `social-auto-publisher-core`
2. Open **Deployments**
3. Select the previous healthy version (`902ab618-e7f5-4b6c-96aa-c68cd8be546f` for the pre-PR#1 baseline)
4. Click **Rollback** and confirm

### Via Wrangler CLI (Linux/macOS/Windows host)

```bash
# List recent versions
wrangler versions list --config ./wrangler.toml

# Roll back to specific baseline version
wrangler rollback 902ab618-e7f5-4b6c-96aa-c68cd8be546f --config ./wrangler.toml

# Or roll back one version
wrangler rollback --config ./wrangler.toml
```

### Verify Rollback (Read-Only)

```bash
BASE="https://social-auto-publisher-core.makhloufmohssine43.workers.dev"
curl -fsS "$BASE/api/v1/health" | jq -e '.status == "ok"'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts" | jq -e '.accounts | length >= 0'
```

---

## 2. D1 Schema & Data — Forward-Fix Preferred

- Migrations `0002` and `0003` are purely additive (`ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
- Cloudflare D1 has **no user-initiated snapshots and no point-in-time recovery**.
- Rolling back only the Worker leaves `0002`/`0003` intact; the baseline Worker (`902ab618...`) ignores the new columns/tables safely when no uncertain deliveries exist.

### Emergency Manual Schema Revert (Destructive — Avoid Unless Critical)

> **Validation warning — NOT TESTED:** The `.dump` backup command below has **not** been validated by an isolated restore test (see [`FINAL_OPERATIONAL_VALIDATION.md`](./FINAL_OPERATIONAL_VALIDATION.md) §2). Treat it as an unverified best-effort copy, not a guaranteed recovery backup.

```bash
# 1. Best-effort export (unverified restore path)
wrangler d1 execute social-auto-publisher-core --remote --command=".dump" > full-backup.sql

# 2. Destructive drop of 0002/0003 additions (loses delivery_attempts, rate_limits, browser metadata, overrides)
wrangler d1 execute social-auto-publisher-core --remote --command="
DROP TABLE IF EXISTS delivery_attempts;
DROP TABLE IF EXISTS browser_jobs;
DROP TABLE IF EXISTS browser_profiles;
DROP TABLE IF EXISTS rate_limits;
ALTER TABLE posts DROP COLUMN platform_overrides;
ALTER TABLE post_platform_targets DROP COLUMN uncertain_at;
ALTER TABLE post_platform_targets DROP COLUMN idempotency_key;
ALTER TABLE publish_jobs DROP COLUMN idempotency_key;
ALTER TABLE publish_logs DROP COLUMN attempt;
"
```

---

## 3. R2 Bucket & Queue Limitations

- **R2 (`social-auto-publisher-core-media`):** Object keys (`media/{userId}/{uuid}/{filename}`) remain compatible across Worker versions; bucket versioning is not enabled by default.
- **Queue (`social-publish-queue`):** In-flight messages (`{"jobId": "..."}`) are processed by whichever Worker version is active; Cloudflare Queues has no single-click purge (let messages expire after 4 days, or delete/recreate queue if draining is mandatory). Application-level DLQ entries (`publish_jobs.status = 'dlq'`) remain in D1.

---

## 4. Uncertain Delivery Handling During Rollback

### Risk

If the new Worker marks any target `uncertain` (`uncertain_at IS NOT NULL`, `error_code = 'UNCERTAIN'`, job in `dlq`), the pre-PR#1 Worker (`902ab618...`) does not understand `uncertain_at`. If those rows are manually retried after rolling back, duplicate platform posts could occur.

### Mitigation

1. **Keep the new Worker running (recommended)** if the defect is unrelated to publishing, and reconcile via `POST /api/v1/posts/:id/deliveries/:targetId/reconcile`.
2. **Before rolling back**, inspect `uncertain_at IS NOT NULL` rows in D1:
   ```bash
   wrangler d1 execute social-auto-publisher-core --remote --command="
   SELECT t.id, t.post_id, t.platform, t.uncertain_at, t.error_message
   FROM post_platform_targets t
   WHERE t.uncertain_at IS NOT NULL;
   "
   ```
   Reconcile any post that already appeared on the platform before rolling back, or disable cron (`wrangler triggers delete --config ./wrangler.toml`) during maintenance.

---

## 5. Secrets Rollback

Worker secrets do **not** revert on `wrangler rollback`.
- **Never rotate `ENCRYPTION_KEY`** unless all stored OAuth tokens are re-encrypted; reverting an accidental change requires restoring the exact prior `ENCRYPTION_KEY` immediately.
- Re-sync individual secrets via `wrangler secret put <NAME> --config ./wrangler.toml` (explicit Gate 3 owner approval).

---

## 6. Rollback Decision Matrix & Incident Checklist

| Scenario | Recommended Action |
|----------|-------------------|
| Worker 5xx / crash across routes | Roll back Worker immediately (`wrangler rollback 902ab618-e7f5-4b6c-96aa-c68cd8be546f`) |
| Publish regression with uncertain deliveries | Keep new Worker or reconcile uncertain rows first, then roll back Worker |
| Rate-limiting too strict | Adjust policy in code and hotfix deploy via Gate 2 |
| Missing/mismatched secret | Gate 3 explicit owner fix (`wrangler secret put`) |

### Immediate Checklist (0–15 min)
- [ ] Inspect logs: `wrangler tail --config ./wrangler.toml`
- [ ] Check health: `curl -fsS https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/health`
- [ ] Verify applied migrations: `wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml`
- [ ] Execute Worker rollback if regression confirmed, then re-run read-only smoke checks.

---

## 7. Phase F — Post-Deploy Read-Only Verification Commands

All checks below are non-publishing read-only checks (authenticated calls write only rate-limit counters in `rate_limits`):

```bash
BASE="https://social-auto-publisher-core.makhloufmohssine43.workers.dev"
KEY="$SAP_API_KEY"

# 1. Health
curl -fsS "$BASE/api/v1/health" | jq -e '.status == "ok"'

# 2. Dashboard shell
curl -fsS "$BASE/" | grep -q "social-auto-publisher-core"

# 3. Auth guard (401 without key)
test "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/api/v1/accounts")" = "401"

# 4. Accounts + Integrations (D1 + env config)
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/accounts" | jq -e '.accounts | length >= 0'
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/integrations" | jq -e '.integrations | length == 3'

# 5. Analytics (D1)
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/analytics?from=2026-01-01T00:00:00Z&to=2026-12-31T23:59:59Z" | jq -e '.totals | length >= 0'

# 6. Media (D1 + R2 binding)
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/media" | jq -e '.media | length >= 0'

# 7. Queue & DLQ (D1 + Queue state)
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/queue" | jq -e '.queue | length >= 0'
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/queue/dlq" | jq -e '.deadLetter | length >= 0'

# 8. Rate-limit headers present on authenticated routes
curl -fsS -D - -o /dev/null -H "Authorization: Bearer $KEY" "$BASE/api/v1/accounts" | grep -qi "x-ratelimit-limit"

# 9. Error sanitization sanity check on posts list
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/posts" | jq -e '.. | strings | test("oauth_token|refresh_token|client_secret") | not'
```

---

## 8. Approval Gates Status & Blockers

| Gate | Environment / Mechanism | Status |
|------|-------------------------|--------|
| **1. Apply Migrations (`0002` + `0003`)** | `migrate` job / `production-migrations` | ⏳ Blocked on GitHub Environment setup + PR merge + Owner approval |
| **2. Deploy Worker** | `deploy` job / `production-worker` (`needs: [migrate]`) | ⏳ Blocked on Gate 1 + GitHub Environment setup + Separate owner approval |
| **3. Secrets / Bindings Changes** | Dashboard / Wrangler | ⏳ Separate owner approval as needed |
| **4. Connect OAuth Accounts** | Dashboard | ⏳ Owner action after OAuth secrets configured |
| **5. Publish Real Content** | Dashboard | ⏳ Separate owner approval |
