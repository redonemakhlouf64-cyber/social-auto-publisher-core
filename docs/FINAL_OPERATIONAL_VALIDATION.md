# Final Operational Validation — Production Rollout

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Validated commit:** `7d9fe5e` (the latest `origin/main` at the start of this pass)
**Workflow under review:** the two-gate workflow delivered on branch `fix/deployment-approval-gates`
**Date:** 2026-12-03

This is a **read-only operational validation**. No GitHub Actions workflow was
triggered, no Worker was deployed, no remote D1 migration was applied, no
Cloudflare resource or secret was changed, no OAuth account was connected, and
no content was published.

---

## Summary

| Check | Status | Evidence |
|-------|--------|----------|
| Migration + schema validation (local, isolated) | **PASS** | 0001→0002→0003 applied to a throwaway SQLite file; 14 tables and all new columns/indexes verified |
| `CREATE TABLE/INDEX IF NOT EXISTS` idempotency | **PASS** | Re-executed `IF NOT EXISTS` statements with no error |
| `ALTER TABLE ADD COLUMN` idempotency | **FAIL (expected)** | SQLite rejects duplicate column adds; Wrangler's `d1_migrations` prevents re-runs |
| Full `.dump` → restore cycle | **NOT TESTED** | No isolated `sqlite3`/Wrangler runtime is available here; remote `.dump` would touch production and is forbidden |
| Migration safety (0002/0003) | **PASS** | Additive only; no `DROP`, `DELETE`, or destructive `UPDATE` |
| Migration ordering | **PASS** | 0001 → 0002 → 0003; Wrangler tracks applied migrations |
| Deploy workflow static validation | **PASS** | `node tests/workflow-static.mjs` → 25 passed, 0 failed |
| Gate 1 / Gate 2 separation | **PASS (static)** | Two jobs, two distinct `environment:` values, `needs: [migrate]`, skip guard |
| Migration job cannot deploy Worker | **PASS (static)** | No `wrangler deploy` / `wrangler secret put` in the `migrate` job |
| Worker job cannot run without migrations | **PASS (static)** | `needs: [migrate]`, `if: !inputs.skip_migrations`, and a read-only migration re-check |
| Cloudflare write permissions proven | **NOT TESTED** | Preflight only proves read/list access; writes are proven only by the real write steps |
| GitHub Environment protection rules | **NOT TESTED** | Requires GitHub UI verification; cannot be read from the repository |
| Secret handling (no exposure/rotation) | **PASS (static)** | Values piped to `wrangler secret put` with `>/dev/null`; no echo/cat of values; no rotation logic |
| Smoke test is read-only | **PASS** | `GET /api/v1/health` only |

**Legend:** PASS = executed and observed; PASS (static) = verified by code
inspection and the static test suite; NOT TESTED = no authorised isolated
environment/credentials were available; FAIL (expected) = documented SQLite
behaviour that is mitigated by the migration runner.

---

## 1. Migration and schema validation (isolated local test)

**Environment:** Termux, Node.js `v22.23.5`, built-in `node:sqlite`
(SQLite 3.45+), throwaway database file outside the repository.

**What was executed:**

```js
const db = new DatabaseSync('/data/data/com.termux/files/home/sap_test_db.sqlite');
for (const file of [
  'backend/migrations/0001_initial.sql',
  'backend/migrations/0002_unified_publishing.sql',
  'backend/migrations/0003_rate_limits.sql',
]) {
  db.exec(readFileSync(file, 'utf8'));
}
```

**Observed results (exit code 0):**

- 14 tables created: `api_keys`, `audit_logs`, `browser_jobs`,
  `browser_profiles`, `delivery_attempts`, `media`, `post_platform_targets`,
  `posts`, `publish_jobs`, `publish_logs`, `rate_limits`, `settings`,
  `social_accounts`, `users`.
- `posts.platform_overrides` present.
- `post_platform_targets.uncertain_at`, `post_platform_targets.idempotency_key`
  present.
- `publish_jobs.idempotency_key` present.
- `publish_logs.attempt` present.
- Indexes present: `idx_targets_idempotency`, `idx_jobs_idempotency`,
  `idx_delivery_attempts_target`, `idx_delivery_attempts_post`,
  `idx_browser_profiles_user`, `idx_browser_jobs_user`,
  `idx_browser_jobs_profile`, `idx_rate_limits_expires`.
- `rate_limits` has `bucket` as primary key.
- `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` re-executed
  without error.
- Re-executing `ALTER TABLE ... ADD COLUMN` fails with "duplicate column name".
  This is expected SQLite behaviour and is why migrations must never be re-run
  manually; Wrangler records each applied file in `d1_migrations`.

> Note: the foreign-key assertions in the earlier draft were not reliably
> exercised (D1/SQLite foreign-key enforcement is connection-scoped and the
> fixture rows did not satisfy every referenced account). They are therefore
> **not** claimed as verified here. The schema-level FK declarations are
> present in the migration and covered by the repository test suite.

---

## 2. Full `.dump` / restore cycle — **NOT TESTED**

The previously reported "D1 Backup/Restore Test: PASS" was incorrect. That pass
only validated **schema application**, not an actual dump/restore round trip.

An isolated dump/restore was **not executed** in this pass because:

1. No usable `sqlite3` CLI is available (the Android SDK binary is present but
   is not executable in this Termux environment).
2. The global `wrangler` install cannot start under the current Node runtime
   (`libicui18n.so.78` link error), so `wrangler d1 execute --local` is not
   available here.
3. The only wrangler-backed `.dump` path documented in the runbook is
   `--remote`, which targets production D1 and is explicitly forbidden.

**Therefore the documented backup procedure is still unverified.** The runbook
must be treated as *documented but unproven* until an isolated environment runs
the full cycle below and records the output.

**Procedure that must be proven before relying on it (staging, never production):**

```bash
# 1. Fresh isolated database
wrangler d1 create sap-restore-test-staging

# 2. Apply the schema
wrangler d1 migrations apply sap-restore-test-staging --remote --config ./wrangler.toml

# 3. Insert known fixture rows (ids/counts recorded)

# 4. Export
wrangler d1 execute sap-restore-test-staging --remote --command=".dump" > dump.sql

# 5. Restore into a second fresh database
wrangler d1 create sap-restore-test-target
wrangler d1 execute sap-restore-test-target --remote --file=dump.sql

# 6. Verify: table list, row counts, and a checksum of key columns match
```

Until step 6 passes with recorded output, recovery is **not** validated.

---

## 3. Deployment workflow verification (new two-gate design)

**Static evidence:** `node tests/workflow-static.mjs` → **25 passed, 0 failed**.
The workflow also parses as YAML (`js-yaml`), yielding jobs
`['migrate','deploy']`, environments `production-migrations` /
`production-worker`, `deploy.needs = ['migrate']`, and
`deploy.if = ${{ !inputs.skip_migrations }}`.

| Check | Status | Evidence |
|-------|--------|----------|
| Trigger is manual only | PASS | `on: workflow_dispatch`; no `push`/`pull_request` |
| Concurrency protection | PASS | `group: deploy-production`, `cancel-in-progress: false` |
| Least-privilege token | PASS | `permissions: contents: read` |
| Gate 1 environment | PASS | `migrate.environment: production-migrations` |
| Gate 2 environment | PASS | `deploy.environment: production-worker` |
| Fresh approval for Gate 2 | PASS | Separate protected environment on a separate job |
| Gate 2 depends on Gate 1 | PASS | `needs: [migrate]` |
| Skipped migrations block Gate 2 | PASS | `if: ${{ !inputs.skip_migrations }}` + Gate 1 hard-fails on `skip_migrations=true` |
| Gate 1 cannot deploy Worker | PASS | No `wrangler deploy` in `migrate` |
| Gate 1 cannot sync secrets | PASS | No `wrangler secret put` in `migrate` |
| Gate 2 cannot apply migrations | PASS | No `d1 migrations apply` in `deploy` |
| Gate 2 re-verifies schema | PASS | `d1 migrations list --remote` before `wrangler deploy` |
| Smoke test read-only | PASS | `GET /api/v1/health` only |

### How approval is actually enforced

GitHub evaluates `environment:` **before a job starts**. Because migrations and
Worker deployment are now separate jobs on separate protected environments, the
run pauses twice:

1. `migrate` waits for a reviewer on `production-migrations`.
2. After it succeeds, `deploy` waits for a **new** reviewer approval on
   `production-worker`.

Approving the first environment does not approve the second. This is the
repository-side half of the control; the other half is the protection rules
configured in GitHub settings (see §7).

### Environment protection — **NOT TESTED**

Environment configuration lives in GitHub settings, not in the repository, so it
cannot be verified from this checkout. The repository owner must confirm both
environments exist and have protection rules. Until then, the workflow is
*structured* for two independent approvals but GitHub will not *enforce* them.

---

## 4. Migration ordering and compatibility

Workflow order (verified):

```
Gate 1: preflight → reject skip → install wrangler → apply remote migrations → verify list
Gate 2: approval → verify list again → install/build/test → deploy Worker → sync secrets → health smoke
```

| Schema | Worker | Compatible? |
|--------|--------|-------------|
| 0001 only | Old | Yes |
| 0001+0002+0003 | Old | Yes (new columns are nullable) |
| 0001 only | New | No (new Worker expects new columns) |
| 0001+0002+0003 | New | Yes (target state) |

The workflow enforces migrations before Worker deployment, and Gate 2 re-checks
the applied migration list immediately before `wrangler deploy`.

---

## 5. Secret handling

| Property | Status | Evidence |
|----------|--------|----------|
| `CLOUDFLARE_API_TOKEN` / `ACCOUNT_ID` never echoed | PASS | Only presence is tested; values are not printed |
| Required secrets fail fast | PASS | `SAP_API_KEY` and `ENCRYPTION_KEY` empty-guard exits 1 |
| Values piped, not echoed | PASS | `printf '%s' "$value" | wrangler secret put "$name" ... >/dev/null` |
| No `echo`/`cat` of any secret variable | PASS | Static test asserts this |
| `ENCRYPTION_KEY` not rotated | PASS | Only written from the GitHub secret; no rotate/delete logic |
| Platform/AI/bridge secrets preserved | PASS | All existing names remain; optional values still conditional |

`ENCRYPTION_KEY` must never be changed in place: it decrypts stored OAuth
tokens, so rotation requires re-encrypting every stored token first.

---

## 6. Cloudflare token preflight — read vs write

The preflight calls read-only endpoints (`GET` on D1, R2, Queues, Workers
scripts). A `200` + `success: true` proves **read/list access only**. It does
**not** prove permission to apply migrations, write R2 objects, publish to
Queues, or upload Worker scripts.

- Read capability: **PASS (when secrets exist and the check runs)**
- Write capability: **NOT TESTED** — intentionally not probed, because probing
  would mutate production. Write access is proven by the real Gate 1 migration
  apply and Gate 2 Worker upload, which is the correct place to discover it.

---

## 7. Gate prerequisites and owner actions

### Manual GitHub Environment setup (required, not yet verified)

Create **both** environments under *Settings → Environments*:

| Environment | Required reviewers | Wait timer | Deployment branches |
|-------------|--------------------|------------|---------------------|
| `production-migrations` | Owner (≥1) | Recommended ≥5 min | `main` only |
| `production-worker` | Owner (≥1), independent of Gate 1 approval | Recommended ≥5 min | `main` only |

Then confirm the repository secrets exist (names only):
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`,
`ENCRYPTION_KEY`, plus whichever platform/AI/bridge secrets are in use.

### Gate 1 — Apply migrations

| Prerequisite | Status |
|--------------|--------|
| CI green on `main` | PASS for prior commits; re-check after this branch merges |
| Two-gate workflow merged | Pending this PR |
| `production-migrations` environment protected | NOT TESTED (owner action) |
| `CLOUDFLARE_API_TOKEN` / `ACCOUNT_ID` present | NOT TESTED (owner action) |
| Token write access to D1 | NOT TESTED (proven during apply) |
| Isolated backup/restore validated | NOT TESTED (see §2) |
| Owner explicit approval | Pending |

### Gate 2 — Deploy Worker

| Prerequisite | Status |
|--------------|--------|
| Gate 1 succeeded (not skipped) | Enforced by workflow |
| `production-worker` environment protected | NOT TESTED (owner action) |
| `SAP_API_KEY` / `ENCRYPTION_KEY` present | NOT TESTED (owner action) |
| Migrations 0002/0003 confirmed applied | Enforced by workflow re-check |
| Owner explicit approval (fresh) | Pending |

---

## 8. Conclusion

**GATE 1 READY FOR OWNER APPROVAL** (with conditions)

Conditions before approving Gate 1:

1. Merge this workflow change to `main` and confirm CI (including the new
   `workflow-static` job) is green.
2. Create and protect both `production-migrations` and `production-worker`
   environments with required reviewers and `main`-only deployment branches.
3. Confirm the Cloudflare secrets exist (names only, never print values).
4. Accept that backup/restore is still **NOT TESTED**; validate it in staging
   before depending on it for recovery.

No production action is authorised by this validation. Gate 1, Gate 2, Gate 3
(secrets), Gate 4 (OAuth), and Gate 5 (real publishing) remain independent and
each requires explicit owner approval.
