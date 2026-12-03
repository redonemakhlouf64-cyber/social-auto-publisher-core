# Final Operational Validation — Production Rollout

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Baseline `main` Commit Reviewed:** `7d9fe5e`
**Working Branch:** `unified/production-approval-and-readiness`
**Date:** 2026-12-03

This is a **read-only operational validation**. No GitHub Actions deployment workflow was triggered, no Worker was deployed, no remote D1 migration was applied, no Cloudflare resource or secret was changed, no OAuth account was connected, and no content was published.

---

## Summary

| Check | Status | Evidence |
|-------|--------|----------|
| Migration + schema validation (local, isolated `node:sqlite`) | **PASS** | `0001` → `0002` → `0003` applied to a throwaway SQLite file outside the repo; 14 tables, all new columns/indexes, and FK cascade verified |
| `CREATE TABLE/INDEX IF NOT EXISTS` idempotency | **PASS** | Re-executed `IF NOT EXISTS` statements with no error |
| `ALTER TABLE ADD COLUMN` idempotency | **FAIL (expected)** | SQLite rejects duplicate column adds; Wrangler's `d1_migrations` prevents re-runs |
| Full `.dump` → restore cycle | **NOT TESTED** | Local `wrangler` binary cannot run on Android arm64 and no isolated remote staging D1 DB is authorized; remote `.dump` touches production and is forbidden |
| Migration safety (`0002` / `0003`) | **PASS** | Additive only; no `DROP`, `DELETE`, or destructive `UPDATE` |
| Migration ordering | **PASS** | `0001_initial.sql` → `0002_unified_publishing.sql` → `0003_rate_limits.sql` |
| Deploy workflow static validation | **PASS** | `node tests/workflow-static.mjs` → 27 passed, 0 failed |
| Gate 1 / Gate 2 separation | **PASS (static)** | Two jobs (`migrate`, `deploy`), two distinct environments (`production-migrations`, `production-worker`), `needs: [migrate]`, `success() && !inputs.skip_migrations` |
| Migration job cannot deploy Worker | **PASS (static)** | No `wrangler deploy` or `wrangler secret put` in `migrate` |
| Worker job cannot run without migrations | **PASS (static)** | `needs: [migrate]`, `if: ${{ success() && !inputs.skip_migrations }}`, Gate 1 rejects `skip_migrations=true`, Gate 2 re-runs `d1 migrations list --remote` |
| GitHub Secrets names present | **PASS (read-only API)** | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `ENCRYPTION_KEY`, `SAP_API_KEY` confirmed present (values never read) |
| GitHub Environment protection rules | **FAIL / NOT CONFIGURED** | GitHub API shows only legacy `production` (`protection_rules: []`); `production-migrations` and `production-worker` do not exist yet |
| Cloudflare write permissions proven | **PARTIAL / UNPROVEN FOR D1** | Workflow preflight `GET` checks prove **read access only**. Run `46855087933` (`2026-12-02`) proved Worker/R2 probes; D1 `migrations apply` write permission is unproven until Gate 1 runs |
| Secret handling (no exposure / no rotation) | **PASS (static)** | Required secrets checked before deploy; values piped via `printf '%s' ... >/dev/null`; no echo/cat; no `ENCRYPTION_KEY` rotation |
| Smoke test is read-only | **PASS** | Workflow smoke test checks `GET /api/v1/health` and `GET /` only |

---

## 1. Migration and Schema Validation (Isolated Local Test)

**Environment:** Termux, Node.js `v22`, built-in `node:sqlite`, throwaway SQLite file outside the repository.

- `0001_initial.sql` → `0002_unified_publishing.sql` → `0003_rate_limits.sql` applied cleanly in order.
- Verified 14 tables created: `api_keys`, `audit_logs`, `browser_jobs`, `browser_profiles`, `delivery_attempts`, `media`, `post_platform_targets`, `posts`, `publish_jobs`, `publish_logs`, `rate_limits`, `settings`, `social_accounts`, `users`.
- Verified new columns: `posts.platform_overrides`, `post_platform_targets.uncertain_at`, `post_platform_targets.idempotency_key`, `publish_jobs.idempotency_key`, `publish_logs.attempt`.
- Verified indexes including `idx_targets_idempotency`, `idx_jobs_idempotency`, `idx_delivery_attempts_target`, `idx_delivery_attempts_post`, `idx_browser_profiles_user`, `idx_browser_jobs_user`, `idx_browser_jobs_profile`, `idx_rate_limits_expires`.
- Verified `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` re-execute cleanly; verified `ALTER TABLE ... ADD COLUMN` fails with duplicate column error if manually re-executed (expected SQLite behavior; prevented by Wrangler's `d1_migrations` ledger).

---

## 2. Full `.dump` / Restore Cycle — **NOT TESTED**

An earlier draft on `main` (`8a858e5`) inaccurately labeled schema validation as "D1 Backup/Restore Test: PASS". That test validated **migration schema application only**, not a `.dump` export and restore round trip.

An isolated `.dump` / restore cycle was **not executed** in this validation because:
1. `wrangler` (`workerd`) cannot run in this Android arm64 Termux environment (`/usr/bin/env: bad interpreter` / unsupported `workerd` platform).
2. `wrangler d1 execute social-auto-publisher-core --remote --command=".dump"` targets production D1 and is explicitly forbidden without owner approval.
3. No isolated staging D1 database is provisioned for an automated restore test.

**Required staging proof before relying on D1 `.dump` recovery:**
```bash
# 1. Provision isolated staging + restore D1 databases
wrangler d1 create sap-restore-test-staging
wrangler d1 create sap-restore-test-target

# 2. Apply migrations 0001-0003 and seed fixture rows into staging
wrangler d1 migrations apply sap-restore-test-staging --remote --config ./wrangler.toml

# 3. Export via Wrangler D1 dump and restore into second isolated DB
wrangler d1 execute sap-restore-test-staging --remote --command=".dump" > dump.sql
wrangler d1 execute sap-restore-test-target --remote --file=dump.sql

# 4. Compare table list, row counts, and key values between staging and target
```
Until step 4 passes with recorded evidence, D1 backup/restore remains **NOT TESTED**.

---

## 3. Two-Gate Deployment Workflow Verification

**Static evidence:** `node tests/workflow-static.mjs` → **27 passed, 0 failed**. Parsed cleanly as YAML via `js-yaml`: `jobs: ['migrate', 'deploy']`, environments `production-migrations` / `production-worker`, `deploy.needs: ['migrate']`, `deploy.if: ${{ success() && !inputs.skip_migrations }}`.

| Property | Status | Evidence |
|----------|--------|----------|
| Manual trigger only | PASS | `on: workflow_dispatch`; no `push` or `pull_request` |
| Concurrency protection | PASS | `group: deploy-production`, `cancel-in-progress: false` |
| Read-only `GITHUB_TOKEN` | PASS | `permissions: contents: read` |
| Gate 1 environment | PASS | `migrate.environment: production-migrations` |
| Gate 2 environment | PASS | `deploy.environment: production-worker` |
| Fresh approval for Gate 2 | PASS (workflow structure) | Separate job + separate protected environment |
| Gate 2 depends on Gate 1 | PASS | `needs: [migrate]` + `if: ${{ success() && !inputs.skip_migrations }}` |
| `skip_migrations=true` blocked | PASS | Gate 1 fails immediately with `exit 1`; Gate 2 condition is false |
| Gate 1 cannot deploy Worker or sync secrets | PASS | Neither `wrangler deploy` nor `wrangler secret put` appears in `migrate` |
| Gate 2 cannot apply migrations | PASS | No `d1 migrations apply` in `deploy`; re-checks `d1 migrations list --remote` |
| Smoke test read-only | PASS | Checks `GET /api/v1/health` and `GET /` only |

---

## 4. GitHub Environments & Secrets (Read-Only API Inspection)

- **Secrets present (names only):** `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `ENCRYPTION_KEY`, `SAP_API_KEY`.
- **Environments present on GitHub:** Only `production` (`protection_rules: []`, `deployment_branch_policy: null`).
- **Missing Environments:** `production-migrations` and `production-worker` **do not exist yet** on GitHub and must be created with required reviewers and `main`-only branch rules before Gate 1 or Gate 2 can enforce approvals.

---

## 5. Cloudflare Token Permissions (Read vs Write)

- `deploy.yml` preflight executes `GET` requests (`/d1/database?per_page=1`, `/r2/buckets`, `/queues?per_page=1`, `/workers/scripts`). Those prove **read/list access only**.
- Historical `Cloudflare Diagnostics` run `46855087933` (`2026-12-02T09:50:40Z`) verified temporary Worker upload/delete (`probe_worker=true`) and R2 write/read/delete (`probe_r2=true`).
- D1 migration write permission (`wrangler d1 migrations apply`) has not applied `0002`/`0003` yet (previous deploy `46862635896` logged `No migrations to apply!`) and will be proven when Gate 1 executes.

---

## 6. Conclusion

**READY WITH CONDITIONS** (see [`UNIFIED_PRODUCTION_READINESS_REPORT.md`](./UNIFIED_PRODUCTION_READINESS_REPORT.md) for the complete integrated readiness assessment and exact owner sequence).
