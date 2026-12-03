# Production Rollback Runbook — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main`
**Date:** 2026-12-03

This runbook covers **Phase G (Rollback Plan)**. It documents how to roll back the Worker, what **cannot** be rolled back (D1, R2, Queue), and how to handle uncertain deliveries during/after rollback.

---

## Critical Principle

> **Worker rollback does NOT roll back D1, R2, or Queue state.**

| Resource | Rollback via Worker Version? | Notes |
|----------|------------------------------|-------|
| Worker code | ✅ Yes (`wrangler rollback`) | Instant |
| D1 schema/data | ❌ No | Forward-fix only; migrations are additive |
| R2 objects | ❌ No | Manual re-upload if needed |
| Queue messages | ❌ No | DLQ recovery via API; messages auto-expire after 4 days |
| Worker secrets | ❌ No | Must be re-synced manually if changed |
| Browser Bridge | ❌ No | Separate service; deploy independently |

---

## 1. Worker Rollback (Code Only)

### Via Cloudflare Dashboard (Recommended)

1. Go to **Workers & Pages** → `social-auto-publisher-core`
2. Click **Deployments** tab
3. Find the **previous version** (before problematic deploy)
4. Click **Rollback** → Confirm

### Via Wrangler CLI

```bash
# List versions
wrangler versions list --config ./wrangler.toml

# Rollback to specific version
wrangler rollback <VERSION_ID> --config ./wrangler.toml

# Or rollback to previous (if only one deploy ahead)
wrangler rollback --config ./wrangler.toml
```

**Time to rollback:** ~10-30 seconds for global propagation.

### Verify Rollback

```bash
curl -fsS https://<worker-url>/api/v1/health | jq '.status == "ok"'
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" https://<worker-url>/api/v1/accounts | jq '.integrations'
```

---

## 2. D1 Schema/Data — No Rollback

### Why Not Rollback?

- Migrations 0002 and 0003 are **additive only** (`ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`).
- Dropping columns/tables would lose data written by the new Worker version.
- Cloudflare D1 has no point-in-time recovery or snapshot restore.

### Forward-Fix Strategy

| Issue | Forward Fix |
|-------|-------------|
| New Worker writes to columns old Worker doesn't know | Old Worker ignores `NULL` values; no crash. |
| New tables (`delivery_attempts`, `rate_limits`, browser tables) exist but unused | No impact; old Worker never queries them. |
| Unique indexes on `idempotency_key` | No impact; old Worker doesn't write them. |
| Data written by new Worker (e.g., `uncertain_at`, `platform_overrides`) | Old Worker treats `NULL`/`missing` as default behavior. |

### If Migration Must Be Reverted (Extreme)

> **Warning:** the logical dump/restore round trip is verified in isolation
> (`tests/d1-backup-restore.mjs`), but the Wrangler/remote export below is **not**
> tested. Treat it as a best-effort copy, not a fully proven production backup.
> Prefer a forward-fix over destructive rollback. See
> `FINAL_OPERATIONAL_VALIDATION.md` §2.

```bash
# ONLY if absolutely necessary — destroys data written to new columns/tables
# 1. Export all data first (unverified until restored and compared in staging)
wrangler d1 execute social-auto-publisher-core --remote --command=".dump" > full-backup.sql

# 2. Drop new tables/columns (DANGEROUS)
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
DROP INDEX IF EXISTS idx_targets_idempotency;
DROP INDEX IF EXISTS idx_jobs_idempotency;
DROP INDEX IF EXISTS idx_delivery_attempts_target;
DROP INDEX IF EXISTS idx_delivery_attempts_post;
DROP INDEX IF EXISTS idx_browser_profiles_user;
DROP INDEX IF EXISTS idx_browser_jobs_user;
DROP INDEX IF EXISTS idx_browser_jobs_profile;
DROP INDEX IF EXISTS idx_rate_limits_expires;
"

# 3. Verify schema matches 0001
wrangler d1 execute social-auto-publisher-core --remote --command="SELECT name FROM sqlite_master WHERE type='table'"
```

**⚠️ This destroys:** all delivery attempt history, rate limit counters, browser bridge metadata, and any `platform_overrides` / `uncertain_at` data written since migration.

---

## 3. R2 Bucket — No Rollback

### Behavior
- New Worker may have uploaded media to R2 with keys like `media/{userId}/{uuid}/{filename}`.
- Old Worker reads same key pattern — **compatible**.
- No schema in R2; just objects.

### If Objects Must Be Removed
```bash
# List objects
wrangler r2 object list social-auto-publisher-core-media --config ./wrangler.toml

# Delete specific (careful!)
wrangler r2 object delete social-auto-publisher-core-media <key> --config ./wrangler.toml
```

---

## 4. Queue — No Rollback

### Message Lifecycle
- Messages enqueued by old Worker: `{"jobId": "..."}`
- Messages enqueued by new Worker: same format.
- Consumer (Worker) processes both identically.

### DLQ Recovery
Application-level DLQ is in D1 (`publish_jobs.status = 'dlq'`). Recovery via API:

```bash
# Retry a DLQ job (requires confirmUncertain for uncertain deliveries)
curl -X POST -H "Authorization: Bearer $SAP_API_KEY" \
  https://<worker-url>/api/v1/queue/retry/<job-id> \
  -d '{"confirmUncertain": true}'

# Or per-delivery retry
curl -X POST -H "Authorization: Bearer $SAP_API_KEY" \
  https://<worker-url>/api/v1/posts/<post-id>/deliveries/<target-id>/retry \
  -d '{"confirmUncertain": true}'
```

### If Queue Must Be Drained
```bash
# No direct "purge queue" in Cloudflare Queues.
# Options:
# 1. Let messages expire (default 4 days retention)
# 2. Deploy a consumer that acks without processing (temporary)
# 3. Delete and recreate queue (loses all pending messages)
wrangler queues delete social-publish-queue --config ./wrangler.toml
wrangler queues create social-publish-queue --config ./wrangler.toml
```

---

## 5. Uncertain Delivery Handling During Rollback

### The Problem
- New Worker may have marked deliveries `uncertain` (platform call succeeded but D1 write failed, or timeout).
- `uncertainAt` set, `errorCode = 'UNCERTAIN'`, job moved to DLQ.
- **Old Worker does not know about `uncertainAt` column** — treats target as `failed` (retryable).

### Risk
Old Worker could **retry an uncertain delivery**, creating a duplicate post on the platform.

### Mitigation

**Option A: Keep New Worker Running (Recommended)**
- Roll back only if new Worker has critical bug unrelated to publishing.
- Uncertain deliveries stay in DLQ, require operator reconciliation.

**Option B: Pre-Rollback Cleanup (If Rollback Required)**

```bash
# 1. List all uncertain deliveries
wrangler d1 execute social-auto-publisher-core --remote --command="
SELECT t.id, t.post_id, t.platform, t.uncertain_at, t.error_message, p.body
FROM post_platform_targets t
JOIN posts p ON p.id = t.post_id
WHERE t.uncertain_at IS NOT NULL;
"

# 2. For each, operator checks platform manually:
#    - If post EXISTS on platform → reconcile via API:
curl -X POST -H "Authorization: Bearer $SAP_API_KEY" \
  https://<worker-url>/api/v1/posts/<post-id>/deliveries/<target-id>/reconcile \
  -d '{"platformPostId": "<actual-id>", "platformUrl": "https://...", "confirmUncertain": true}'

#    - If post does NOT exist → safe to reset for retry:
wrangler d1 execute social-auto-publisher-core --remote --command="
UPDATE post_platform_targets
SET status = 'scheduled', uncertain_at = NULL, error_code = NULL, error_message = NULL, retry_count = 0
WHERE id = '<target-id>';
"
# Also reset job if exists
wrangler d1 execute social-auto-publisher-core --remote --command="
UPDATE publish_jobs SET status = 'pending', attempt = 0, last_error = NULL, locked_by = NULL, locked_at = NULL
WHERE id = '<job-id>';
"
```

**Option C: Disable Cron During Rollback**
```bash
# Temporarily disable cron to prevent old Worker from processing
wrangler triggers delete --config ./wrangler.toml
# After rollback complete, re-add
wrangler triggers create --cron "*/5 * * * *" --config ./wrangler.toml
```

---

## 6. Secrets Rollback

Worker secrets **do not roll back** with Worker version.

### If Secret Was Changed During Deploy
```bash
# Re-set to previous value
wrangler secret put SAP_API_KEY --config ./wrangler.toml
# Enter previous value when prompted

# Or via Dashboard: Workers & Pages → social-auto-publisher-core → Settings → Variables and Secrets
```

### ENCRYPTION_KEY
**Never rotate** without re-encrypting all tokens. If accidentally rotated:
1. Revert to previous `ENCRYPTION_KEY` immediately.
2. All tokens remain decryptable.
3. If new tokens were encrypted with new key → those accounts need re-auth.

---

## 7. Rollback Decision Matrix

| Scenario | Action |
|----------|--------|
| Worker crash / 500 errors on all routes | Rollback Worker immediately |
| High error rate on publish only | Check logs first; if new code bug → rollback Worker |
| D1 migration issue (constraint violation) | Forward-fix preferred; if catastrophic → disable cron, assess |
| Rate limiting too aggressive | Adjust `RATE_LIMIT_*` constants in code → hotfix deploy |
| Uncertain deliveries piling up | **Do not rollback** — use reconciliation endpoint |
| Browser bridge HMAC failures | Check `BROWSER_BRIDGE_SECRET` sync; rollback bridge separately |
| OAuth callback failures | Check platform credentials; not Worker code issue |

---

## 8. Incident Response Checklist

### Immediate (0-15 min)
- [ ] Acknowledge alert
- [ ] Check Worker logs: `wrangler tail --config ./wrangler.toml`
- [ ] Check health endpoint: `curl https://<url>/api/v1/health`
- [ ] Determine scope: all routes or specific (publish, auth, media)

### Short-term (15-60 min)
- [ ] If Worker code regression → rollback Worker (`wrangler rollback`)
- [ ] If D1 issue → disable cron, assess forward-fix
- [ ] If uncertain deliveries → use reconciliation, **do not retry blindly**
- [ ] Document timeline and actions

### Recovery (1-4 hours)
- [ ] Deploy hotfix if needed (new commit → deploy workflow)
- [ ] Verify smoke tests pass
- [ ] Re-enable cron if disabled
- [ ] Monitor error rates, queue depth, DLQ size

### Post-Incident (24 hours)
- [ ] Write incident report
- [ ] Update runbook if gaps found
- [ ] Consider additional safeguards (feature flags, stricter validation)

---

## 9. Contacts & Escalation

| Role | Contact |
|------|---------|
| Repository Owner | (GitHub: `redonemakhlouf64-cyber`) |
| Cloudflare Account | Dashboard → Support |
| Platform Issues | X Developer Support / Meta Developer Support / Pinterest Developer Support |

---

## 10. Summary — Rollback Readiness

| Component | Rollback Method | Time | Data Loss Risk |
|-----------|-----------------|------|----------------|
| Worker Code | `wrangler rollback` / Dashboard | < 30s | None |
| D1 Schema | **Not supported** — forward-fix only | N/A | High if forced |
| D1 Data | **Not supported** — forward-fix only | N/A | High if forced |
| R2 Objects | Manual delete | Minutes | Low (compat) |
| Queue Messages | Auto-expire (4 days) / DLQ recovery | Hours | Low |
| Worker Secrets | Manual re-sync | Minutes | Low (if rotated) |
| Uncertain Deliveries | Reconciliation API / Manual | Hours | Medium (dup risk) |

**Recommendation:** Default to **Worker rollback only**. Treat D1/R2/Queue as forward-only. Use reconciliation endpoint for uncertain deliveries.

---

## Next: Phase E — Security and Credential Preflight (already in PRODUCTION_PREFLIGHT.md)

## Phase F — Production Verification Plan (see below)

---

## Phase F — Production Verification Plan (Non-Publishing Tests)

### Pre-Deploy Baseline
Record current metrics before deploy:
- [ ] Health endpoint latency (p50, p99)
- [ ] Error rate (5xx / total requests)
- [ ] Queue depth (pending jobs)
- [ ] DLQ count
- [ ] D1 query latency

### Post-Deploy Smoke Tests (Automated in Deploy Workflow)

```bash
BASE="https://<worker-url>"
KEY="$SAP_API_KEY"

# 1. Health
curl -fsS "$BASE/api/v1/health" | jq -e '.status == "ok"'

# 2. Authenticated read
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/accounts" | jq -e '.integrations | length >= 0'

# 3. D1 connectivity
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/analytics?from=2026-01-01&to=2026-12-31" | jq -e '. | length >= 0'

# 4. R2 operations
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/media" | jq -e '.media | length >= 0'

# 5. Queue status
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/queue" | jq -e '.queue | length >= 0'

# 6. Rate limit headers present
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/health" -I | grep -qi "x-ratelimit-limit"

# 7. DLQ accessible
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/queue/dlq" | jq -e '.deadLetter | length >= 0'

# 8. Error sanitization (no raw secrets in responses)
curl -fsS -H "Authorization: Bearer $KEY" "$BASE/api/v1/posts" | jq -e '.. | strings | test("sk-live|oauth_token|refresh_token|client_secret") | not'

# 9. Delivery reconciliation endpoint exists
curl -fsS -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  "$BASE/api/v1/posts/test/deliveries/test/reconcile" -d '{"platformPostId":"x"}' \
  | jq -e '.error.code == "NOT_FOUND"'  # Expected: target not found, not 404 on route

# 10. Cron scheduled (check next run)
# Verify in Cloudflare Dashboard: Workers & Pages → Triggers
```

### Post-Deploy Monitoring (First 30 min)
- [ ] `wrangler tail --config ./wrangler.toml` — watch for errors
- [ ] Queue depth stable or decreasing
- [ ] No new uncertain deliveries without cause
- [ ] Rate limit rejections within expected bounds
- [ ] Dashboard loads and shows integrations

### Verification Gates
| Gate | Criteria |
|------|----------|
| **Health** | `/api/v1/health` returns `ok` |
| **Auth** | Valid `SAP_API_KEY` returns 200 on `/accounts` |
| **D1** | Query returns results (not 500) |
| **R2** | Media list returns 200 |
| **Queue** | Queue status returns 200 |
| **Rate Limit** | Headers present on responses |
| **Sanitization** | No raw secrets in any API response |
| **Reconciliation** | Route exists, returns 404 for unknown target (not 404 on route) |

### If Any Gate Fails
1. Check `wrangler tail` for errors
2. Check D1 migrations applied (`wrangler d1 migrations list`)
3. Check secrets synced (`wrangler secret list`)
4. Consider rollback (Worker only) if regression

---

## Approval Gates Status

| Gate | Environment / Mechanism | Status | Notes |
|------|-------------------------|--------|-------|
| 1. Apply Migrations 0002+0003 | `production-migrations` environment, `migrate` job | ⏳ Pending Owner Approval | Required before deploy |
| 2. Deploy Worker | `production-worker` environment, `deploy` job, `needs: [migrate]` | ⏳ Separate pending approval | Cannot run if Gate 1 failed/was skipped |
| 3. Change Secrets/Bindings | Dashboard / Wrangler | ⏳ Pending Owner Approval | As needed |
| 4. Connect OAuth Accounts | Dashboard | ⏳ Pending Owner Action | After deploy |
| 5. Publish Real Content | Dashboard | ⏳ Pending Owner Approval | After OAuth connected |

---

## Outstanding Blockers

1. **Migrations 0002 and 0003 not applied to production D1** — requires Owner approval (Gate 1)
2. **Production Worker not deployed with merged code** — requires Owner approval (Gate 2)
3. **No OAuth credentials configured in production secrets** — requires Owner action (Gate 4)
4. **ENCRYPTION_KEY and SAP_API_KEY not verified in production** — verify in Dashboard
5. **Browser bridge not deployed** (optional) — separate deploy if needed
6. **No production health check performed** — Gate 2 must complete first

---

## Next Steps

1. **Owner approves** → Apply migrations 0002 + 0003 via Deploy workflow
2. **Owner approves** → Deploy Worker via Deploy workflow (includes secret sync)
3. Run smoke tests (automated in workflow + manual verification)
4. **Owner connects** OAuth accounts via Dashboard
5. **Owner approves** → Controlled publish test (single post, single platform)
6. Monitor for 24 hours
7. Full production use authorized