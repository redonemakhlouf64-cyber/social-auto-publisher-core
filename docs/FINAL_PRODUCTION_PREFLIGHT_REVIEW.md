# Final Production Preflight Review — Read-Only Audit

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main`
**Latest commit:** `e9563f2` (includes `cdd5c46` merge + audit + runbooks)
**Date:** 2026-12-03

This is a **read-only audit** of the production deployment plan. No production actions were taken.

---

## 1. Files and Workflows Inspected

| Path | Purpose |
|------|---------|
| `docs/PRODUCTION_PREFLIGHT.md` | Resource inventory, bindings, migrations, secrets, approval gates, backup/recovery, compatibility risks |
| `docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md` | Migration plan (Phase C), Worker release plan (Phase D), build verification, deployment methods, smoke tests, approval gates |
| `docs/PRODUCTION_ROLLBACK_RUNBOOK.md` | Worker rollback, D1/R2/Queue forward-only limitations, uncertain delivery handling, secrets rollback, incident response |
| `docs/FINAL_INDEPENDENT_AUDIT.md` | Independent audit of C-1–C-4, H-1–H-6 fixes with file/line references, migration 0003 assessment, security/auth/publishing/queue/platform adapter reviews |
| `.github/workflows/deploy.yml` | Deploy workflow: manual `workflow_dispatch`, `skip_migrations`/`workers_only` inputs, preflight checks, migration step, deploy, secret sync, smoke test |
| `.github/workflows/ci.yml` | CI: backend/typecheck/lint/test, browser-bridge/test, frontend/typecheck/lint/test/build |
| `wrangler.toml` | Worker config: D1/R2/Queue bindings, cron, assets, migrations_dir |
| `backend/migrations/0002_unified_publishing.sql` | Additive schema changes for unified publishing |
| `backend/migrations/0003_rate_limits.sql` | Additive rate_limits table with atomic UPSERT |
| `docs/FINAL_INDEPENDENT_AUDIT.md` | Independent audit of all C/H findings |

---

## 2. Migration Safety Findings

### 0002_unified_publishing.sql — **SAFE (Additive Only)**

| Statement | Type | Risk | Notes |
|-----------|------|------|-------|
| `ALTER TABLE posts ADD COLUMN platform_overrides TEXT` | Add column | ✅ Low | `NULL` default; app handles `NULL` |
| `ALTER TABLE post_platform_targets ADD COLUMN uncertain_at TEXT` | Add column | ✅ Low | `NULL` = not uncertain |
| `ALTER TABLE post_platform_targets ADD COLUMN idempotency_key TEXT` | Add column | ✅ Low | `NULL` default; unique index handles dupes |
| `ALTER TABLE publish_jobs ADD COLUMN idempotency_key TEXT` | Add column | ✅ Low | `NULL` default; unique index handles dupes |
| `ALTER TABLE publish_logs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0` | Add column | ✅ Low | Default 0 for existing rows |
| `CREATE UNIQUE INDEX idx_targets_idempotency` | Add index | ✅ Low | `IF NOT EXISTS` |
| `CREATE UNIQUE INDEX idx_jobs_idempotency` | Add index | ✅ Low | `IF NOT EXISTS` |
| `CREATE TABLE delivery_attempts` | New table | ✅ Low | `IF NOT EXISTS`; no FK to existing data |
| `CREATE TABLE browser_profiles` | New table | ✅ Low | `IF NOT EXISTS` |
| `CREATE TABLE browser_jobs` | New table | ✅ Low | `IF NOT EXISTS` |

**No destructive SQL** — no `DROP`, no `ALTER ... DROP COLUMN`, no data migration, no `NOT NULL` without default.

**Locking risk:** `ALTER TABLE ... ADD COLUMN` on SQLite/D1 is metadata-only (no table rewrite), near-instant, no locking concern.

**Idempotency:** All `CREATE TABLE` use `IF NOT EXISTS`; `ALTER TABLE ADD COLUMN` is idempotent on D1 (no error if column exists); `CREATE INDEX` uses `IF NOT EXISTS`. Wrangler's `d1_migrations` table prevents re-running applied migrations.

### 0003_rate_limits.sql — **SAFE (Additive Only)**

| Statement | Type | Risk |
|-----------|------|------|
| `CREATE TABLE IF NOT EXISTS rate_limits` | New table | ✅ Low |
| `CREATE INDEX IF NOT EXISTS idx_rate_limits_expires` | Add index | ✅ Low |

**No dependencies** on existing tables. No FKs. Purely additive.

### Migration Ordering

```
0001_initial.sql          ← Applied (baseline)
0002_unified_publishing.sql  ← Next
0003_rate_limits.sql         ← Last
```

Order is correct: 0002 adds tables referenced by 0003? No — 0003 is independent. Either order works, but current order is fine.

### Repeated Application Safety

✅ **Verified:** All `CREATE TABLE` use `IF NOT EXISTS`; `ALTER TABLE ADD COLUMN` idempotent on D1; `CREATE INDEX IF NOT EXISTS`; Wrangler's `d1_migrations` table tracks applied migrations — only pending ones run.

---

## 3. Backup and Recovery Assessment

### D1 Database

| Aspect | Finding |
|--------|---------|
| **User-initiated snapshots** | ❌ **Not available** — Cloudflare D1 does not expose manual snapshots or point-in-time recovery. |
| **Backup strategy documented** | ✅ Documented in `PRODUCTION_DEPLOYMENT_RUNBOOK.md` and `PRODUCTION_PREFLIGHT.md`: schema backup via migration files; data export via `wrangler d1 execute --command=".dump"`; restore to fresh DB by creating new D1, applying `.dump`, re-applying migrations. |
| **Recoverability verified** | ⚠️ **Not tested** — The backup/restore procedure is documented but has not been executed against a production-like database. The `.dump` approach is standard for SQLite/D1 but should be tested in staging. |
| **Point-in-time recovery** | ❌ Not supported by D1. |

**Assessment:** Backup procedure is documented and theoretically sound (standard SQLite dump/restore), but **not empirically verified** in a staging environment. This is a known limitation of Cloudflare D1.

### R2 Bucket

| Aspect | Finding |
|--------|---------|
| **Versioning** | ❌ Not enabled by default. |
| **Recovery** | Application-level: media metadata in D1 references R2 keys; re-upload from source if needed. Documented in rollback runbook. |

### Queue

| Aspect | Finding |
|--------|---------|
| **Message retention** | Default 4 days. |
| **DLQ recovery** | Application-level via `POST /queue/retry/:id` and `POST /posts/:id/deliveries/:targetId/retry`. Documented. |
| **Purge capability** | No direct purge; options: wait for expiry, deploy temp consumer, or delete/recreate queue (loses pending). |

### Worker Code

| Aspect | Finding |
|--------|---------|
| **Versioning** | Every deploy creates new version; rollback via Dashboard or `wrangler rollback` (instant). |

---

## 4. Deployment Workflow Security Assessment

> **Superseded (2026-12-03):** The table below reflects the earlier single-job workflow (`environment: production`) on `e9563f2`. That single-environment design did not enforce independent approvals between Gate 1 and Gate 2 and has been replaced in `.github/workflows/deploy.yml` by two separate jobs (`migrate` on `production-migrations` and `deploy` on `production-worker` with `needs: [migrate]` and `skip_migrations=true` rejection). See [`PRODUCTION_APPROVAL_GATES.md`](./PRODUCTION_APPROVAL_GATES.md), [`FINAL_OPERATIONAL_VALIDATION.md`](./FINAL_OPERATIONAL_VALIDATION.md), and [`UNIFIED_PRODUCTION_READINESS_REPORT.md`](./UNIFIED_PRODUCTION_READINESS_REPORT.md).

### Workflow: `.github/workflows/deploy.yml` (Historical Pre-Split Snapshot)

| Check | Finding |
|-------|---------|
| **Trigger** | ✅ `workflow_dispatch` only — **manual**, cannot be triggered by push to main. |
| **Environment** | ✅ `environment: production` — requires approval in GitHub UI before job runs. |
| **Concurrency** | ✅ `group: deploy-production, cancel-in-progress: false` — prevents concurrent deploys. |
| **Inputs** | ✅ `skip_migrations` (default: `false`), `workers_only` (default: `false`). |
| **skip_migrations=false required** | ✅ **Verified:** Migration step runs `if: ${{ inputs.skip_migrations != true }}`. Default is `false`, so migrations run unless explicitly skipped. |
| **No unintended auto-migration** | ✅ Migration step is conditional on input; not in CI workflow. |
| **Preflight checks** | ✅ Verifies `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`; checks token scopes (D1, R2, Queues, Workers Scripts). |
| **Migration before deploy** | ✅ Step order: backend verify → frontend build → **Apply D1 migrations** → Deploy Worker → Sync secrets → Smoke test. |
| **Secret sync** | ✅ `put()` function only writes non-empty values; required secrets (`SAP_API_KEY`, `ENCRYPTION_KEY`) cause failure if missing; optional secrets only written if provided. |
| **ENCRYPTION_KEY protection** | ✅ Secret is never echoed (`printf '%s' "$value" | wrangler secret put ... >/dev/null`); only written from GitHub Secret; no rotation logic in workflow. |
| **Smoke test** | ✅ Health check only (`/api/v1/health`), 5 retries, no publishing, no data mutation. |
| **Workers-only mode** | ✅ `workers_only=true` skips D1/R2/Queues scope checks and migration step. |

**Assessment:** Deployment workflow is **secure, manually gated, and correctly ordered**. No automatic migration or deploy on push.

---

## 5. Secret and Binding Safety Assessment

### Worker Secrets (from `PRODUCTION_PREFLIGHT.md`)

| Secret | Required | Protection |
|--------|----------|------------|
| `SAP_API_KEY` | ✅ Yes | GitHub Secret → `wrangler secret put` (never echoed) |
| `ENCRYPTION_KEY` | ✅ Yes | GitHub Secret → `wrangler secret put` (never echoed); **never rotated** by workflow |
| `APP_URL` | ✅ Yes | Derived from `APP_URL_SECRET` or deploy URL |
| Platform OAuth (6 secrets) | Conditional | Only written if provided in GitHub Secrets |
| AI Providers (3 secrets) | Conditional | Only written if provided |
| Browser Bridge (3 secrets) | Conditional | Only written if provided |
| AI Defaults (2 secrets) | Optional | Only written if provided |

### Binding Safety (from `wrangler.toml`)

| Binding | Resource | Verified |
|---------|----------|----------|
| `DB` | D1 `social-auto-publisher-core` (ID: `26e76cd2...`) | ✅ |
| `MEDIA` | R2 `social-auto-publisher-core-media` | ✅ |
| `PUBLISH_QUEUE` (producer) | Queue `social-publish-queue` | ✅ |
| `PUBLISH_QUEUE` (consumer) | Queue `social-publish-queue` (batch=10, timeout=5s, retries=5) | ✅ |
| `ASSETS` | `./frontend/dist` | ✅ |

**Assessment:** All secrets are managed via GitHub Secrets → Wrangler secret put; never committed; never logged; `ENCRYPTION_KEY` never rotated. Bindings match documented resources.

---

## 6. Smoke Test Safety Assessment

### Deploy Workflow Smoke Test (`.github/workflows/deploy.yml`)

```bash
for attempt in 1 2 3 4 5; do
  if curl -fsS "${{ steps.deploy.outputs.url }}/api/v1/health"; then
    echo "Health check passed."
    exit 0
  fi
  sleep 5
done
```

| Check | Finding |
|-------|---------|
| **Endpoint** | `/api/v1/health` — read-only, no auth required |
| **Method** | `GET` — no mutation |
| **Data modification** | ❌ None |
| **Social publishing** | ❌ None |
| **User data access** | ❌ None |
| **Side effects** | ❌ None |

### Extended Smoke Tests (from `PRODUCTION_DEPLOYMENT_RUNBOOK.md` and `PRODUCTION_ROLLBACK_RUNBOOK.md`)

All listed tests are **read-only**:
- `/api/v1/health` (GET)
- `/api/v1/accounts` (GET, auth) — read-only list
- `/api/v1/analytics` (GET, auth) — read-only
- `/api/v1/media` (GET, auth) — read-only list
- `/api/v1/queue` (GET, auth) — read-only
- `/api/v1/queue/dlq` (GET, auth) — read-only
- Rate limit headers (HEAD/GET)
- Reconciliation endpoint tested with invalid target (expects 404 NOT_FOUND on target, not route)

**Assessment:** Smoke tests are **read-only, non-mutating, and do not publish social content**.

---

## 7. Rollback Limitations Assessment

### Documented in `PRODUCTION_ROLLBACK_RUNBOOK.md`

| Component | Rollback Method | Accurate? |
|-----------|-----------------|-----------|
| Worker Code | ✅ `wrangler rollback` / Dashboard | ✅ Yes — instant, no data loss |
| D1 Schema | ❌ Not supported — forward-fix only | ✅ Correctly documented |
| D1 Data | ❌ Not supported — forward-fix only | ✅ Correctly documented |
| R2 Objects | ❌ Manual delete only | ✅ Correctly documented |
| Queue Messages | ❌ Auto-expire / DLQ recovery | ✅ Correctly documented |
| Worker Secrets | ❌ Manual re-sync | ✅ Correctly documented |
| Browser Bridge | ❌ Separate deploy | ✅ Correctly documented |

### Critical Principle Documented

> **Worker rollback does NOT roll back D1, R2, or Queue state.**

### Uncertain Delivery Handling During Rollback

| Aspect | Finding |
|--------|---------|
| **Risk documented** | ✅ Old Worker doesn't know `uncertainAt` column → could retry uncertain delivery → duplicate post |
| **Mitigation A** | Keep new Worker running (recommended) |
| **Mitigation B** | Pre-rollback cleanup: operator checks platform, reconciles or resets |
| **Mitigation C** | Disable cron during rollback |
| **Reconciliation endpoint** | `POST /posts/:id/deliveries/:targetId/reconcile` with `confirmUncertain=true` + `platformPostId` — correctly documented |

**Assessment:** Rollback limitations are **accurately and thoroughly documented**. The distinction between Worker rollback (safe) and D1/R2/Queue forward-only (no rollback) is clear. Uncertain delivery risk is identified with concrete mitigations.

---

## 8. Outstanding Prerequisites

| # | Prerequisite | Status | Blocking Gate |
|---|--------------|--------|---------------|
| 1 | Migrations 0002 + 0003 applied to production D1 | ❌ Not done | Gate 1 |
| 2 | Production Worker deployed with merged code | ❌ Not done | Gate 2 |
| 3 | OAuth credentials configured in production secrets | ❌ Not done | Gate 4 |
| 4 | `ENCRYPTION_KEY` and `SAP_API_KEY` verified in production | ❌ Not done | Gate 2 |
| 5 | Browser bridge deployed (optional) | ❌ Not done | Optional |
| 6 | Production health check performed | ❌ Not done | Gate 2 |
| 6 | Backup/restore procedure tested in staging | ❌ Not done | Recommended |

---

## 9. Step-by-Step Safe Deployment Sequence

> **Superseded (2026-12-03):** Do not follow the legacy `skip_migrations: true` / single-environment sequence below. Use the two-gate sequence in [`PRODUCTION_DEPLOYMENT_RUNBOOK.md`](./PRODUCTION_DEPLOYMENT_RUNBOOK.md), [`PRODUCTION_APPROVAL_GATES.md`](./PRODUCTION_APPROVAL_GATES.md), and [`UNIFIED_PRODUCTION_READINESS_REPORT.md`](./UNIFIED_PRODUCTION_READINESS_REPORT.md).

### Pre-Deployment (Historical Snapshot — Owner Actions)
1. [ ] Verify CI green on `main` (`e9563f2`)
2. [ ] Confirm all 5 approval gates understood
3. [ ] Ensure GitHub Secrets configured: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`, `APP_URL`, platform OAuth, AI keys (as needed)
4. [ ] Review `PRODUCTION_PREFLIGHT.md`, `PRODUCTION_DEPLOYMENT_RUNBOOK.md`, `PRODUCTION_ROLLBACK_RUNBOOK.md`

### Gate 1 — Apply Migrations (Owner Approval Required)
1. [ ] **Owner approves** → Run "Deploy to Cloudflare" workflow with:
   - `skip_migrations: false` (default)
   - `workers_only: false` (default)
2. [ ] Verify workflow step "Apply D1 migrations (remote)" succeeds
3. [ ] Confirm `wrangler d1 migrations list` shows `0001`, `0002`, `0003`

### Gate 2 — Deploy Worker (Owner Approval Required)
1. [ ] **Owner approves** → Same workflow continues (or re-run with `skip_migrations: true` if migrations already applied)
2. [ ] Verify steps: backend verify → frontend build → **Deploy Worker** → **Sync secrets** → **Smoke test**
3. [ ] Confirm health check passes (5 retries max)
4. [ ] Record Worker version ID from deploy output
5. [ ] Run extended smoke tests manually (read-only)

### Gate 3 — Secrets/Bindings (As Needed)
- [ ] If any secret missing/incorrect: `wrangler secret put` or Dashboard update

### Gate 4 — Connect OAuth Accounts (Owner Action)
- [ ] Dashboard → Integrations → Connect X/Facebook/Pinterest
- [ ] Verify callback URLs match production Worker URL

### Gate 5 — Controlled Publish Test (Owner Approval Required)
- [ ] Dashboard Composer → Single post → Single platform
- [ ] Verify delivery state transitions: `scheduled` → `publishing` → `published`
- [ ] Check no uncertain deliveries created

### Post-Deployment Monitoring (24 hours)
- [ ] `wrangler tail` — watch for errors
- [ ] Queue depth stable/decreasing
- [ ] No unexpected uncertain deliveries
- [ ] Rate limit rejections within bounds
- [ ] Dashboard functional

---

## 10. Conclusion

**PREFLIGHT APPROVED WITH CONDITIONS**

### Conditions (Must Be Addressed Before Production Use)

1. **Backup/restore procedure not tested in staging** — The documented D1 backup (`.dump` + restore) should be validated in a staging environment before relying on it for production recovery.

2. **Migrations 0002/0003 not applied to production** — Requires Gate 1 owner approval and execution.

3. **Production Worker not deployed** — Requires Gate 2 owner approval and execution.

4. **OAuth credentials not configured** — Requires Gate 4 owner action.

4. **ENCRYPTION_KEY/SAP_API_KEY not verified in production secrets** — Verify in Cloudflare Dashboard.

5. **No production health check performed** — Requires Gate 2 completion.

### What Is Approved

✅ Migration files are purely additive, idempotent, and safe to apply  
✅ Deployment workflow is manually gated, correctly ordered, with preflight checks  
✅ Secrets are protected; `ENCRYPTION_KEY` never rotated by workflow  
✅ Smoke tests are read-only, non-mutating, no social publishing  
✅ Rollback limitations accurately documented (Worker only; D1/R2/Queue forward-only)  
✅ Uncertain delivery risk identified with concrete mitigations  
✅ All C-1–C-4, H-1–H-6 findings fixed with tests  
✅ 5 mandatory approval gates defined and documented  

### Approval Gates Summary

| Gate | Action | Authorizer | Status |
|------|--------|------------|--------|
| 1 | Apply Migrations 0002+0003 | Owner | ⏳ Pending |
| 2 | Deploy Worker | Owner | ⏳ Pending |
| 3 | Change Secrets/Bindings | Owner | ⏳ Pending |
| 4 | Connect OAuth Accounts | Owner | ⏳ Pending |
| 5 | Publish Real Content | Owner | ⏳ Pending |

**No production action is authorized by this review.** Each gate requires explicit, separate owner approval.