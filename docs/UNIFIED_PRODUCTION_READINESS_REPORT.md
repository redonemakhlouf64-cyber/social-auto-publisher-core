# Unified Production Readiness Report — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Base Branch / Commit:** `main` @ `7d9fe5e` (`Add final operational validation (read-only audit)`)
**Working Branch:** `unified/production-approval-and-readiness`
**Date:** 2026-12-03
**Final Status:** **`READY WITH CONDITIONS`**

> **Safety & Non-Execution Notice:** No production action has been performed. No GitHub Actions deployment workflow was triggered, no remote D1 migration was applied, no Worker or Cloudflare resource was modified, no secret was created/changed/rotated/exposed, no OAuth account was connected, and no content was published.

---

## 1. Architecture Changes

### Previous Flaw
`.github/workflows/deploy.yml` previously ran a single `deploy` job bound to a single GitHub Environment (`production`). Because GitHub evaluates `environment:` once before a job starts, one approval authorized D1 migrations, Worker code deployment, runtime secret synchronization, and smoke tests together — providing **no independent checkpoint** between Gate 1 (database migrations) and Gate 2 (Worker deployment). Additionally, `skip_migrations=true` could bypass migration execution, and preflight `GET` checks did not distinguish read access from write permissions.

### Implemented Two-Gate Architecture
`.github/workflows/deploy.yml` now enforces strict separation across two jobs and two protected GitHub Environments:

| Property | Gate 1 (`migrate` job) | Gate 2 (`deploy` job) |
|----------|------------------------|-----------------------|
| **GitHub Environment** | `production-migrations` | `production-worker` |
| **Job Dependency** | None (entry job on `workflow_dispatch`) | `needs: [migrate]` + `if: ${{ success() && !inputs.skip_migrations }}` |
| **Fresh Independent Approval** | Required before `migrate` starts | Required separately before `deploy` starts (Gate 1 approval does not carry over) |
| **Skip Guard** | Hard-fails (`exit 1`) if `inputs.skip_migrations == true` | Blocked by `if: ${{ success() && !inputs.skip_migrations }}` AND re-verifies `d1 migrations list --remote` |
| **Preflight Scope** | Always checks `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and D1 **read-only** API (`GET`); checks R2/Queues/Workers read access unless `workers_only=true` | Checks `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`, and **read-only** API (`GET`) for D1 and Workers Scripts (plus R2/Queues unless `workers_only=true`) |
| **Permitted Actions** | `wrangler d1 migrations apply ... --remote` and `wrangler d1 migrations list ... --remote` | Re-verify migrations `0001`/`0002`/`0003`, backend verify, frontend build/test, `wrangler deploy --minify`, secret sync (`printf '%s' ... >/dev/null`), read-only smoke test (`GET /api/v1/health` + `GET /`) |
| **Explicitly Prohibited** | No `wrangler deploy`, no `wrangler secret put` | No `wrangler d1 migrations apply`, no `ENCRYPTION_KEY` rotation |

Preserved controls:
- Trigger remains manual `workflow_dispatch` only (no `push` or `pull_request` triggers).
- Concurrency protection remains `group: deploy-production` with `cancel-in-progress: false`.
- Least-privilege `permissions: contents: read`.
- Static workflow guard (`tests/workflow-static.mjs`, 27 assertions) wired into `npm test` and `.github/workflows/ci.yml` (`workflow-static` job).
- Backup/restore documentation corrected across all runbooks: schema application is locally verified, while full Wrangler D1 `.dump` → restore is explicitly marked **NOT TESTED**.

---

## 2. Workflow Approval Diagram

```text
  Manual Trigger (workflow_dispatch on main, skip_migrations=false)
        │
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │ GitHub Environment Gate 1: "production-migrations"                │
  │  ⏸ Pauses for Owner Approval #1                                   │
  └───────────────────────────────────────────────────────────────────┘
        │ (Owner Approves Gate 1)
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │ Job: migrate                                                      │
  │  1. Reject skip_migrations == true (exit 1)                       │
  │  2. Preflight: verify secrets present + READ-ONLY GET checks (D1) │
  │  3. wrangler d1 migrations apply social-auto-publisher-core       │
  │  4. Verify 0001_initial, 0002_unified_publishing, 0003_rate_limits│
  │  ✗ Cannot run wrangler deploy or wrangler secret put              │
  └───────────────────────────────────────────────────────────────────┘
        │ (succeeds; if failed/cancelled, Gate 2 never starts)
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │ GitHub Environment Gate 2: "production-worker"                    │
  │  needs: [migrate]  |  if: success() && !inputs.skip_migrations    │
  │  ⏸ Pauses for Fresh, Independent Owner Approval #2                │
  └───────────────────────────────────────────────────────────────────┘
        │ (Owner Approves Gate 2 independently)
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │ Job: deploy                                                       │
  │  1. Preflight: verify Cloudflare + SAP_API_KEY + ENCRYPTION_KEY   │
  │     + READ-ONLY GET checks (D1, Workers Scripts, R2, Queues)      │
  │  2. Re-verify 0001, 0002, 0003 via d1 migrations list --remote    │
  │  3. Backend typecheck/lint/test + Frontend typecheck/lint/test/build
  │  4. wrangler deploy --config ./wrangler.toml --minify             │
  │  5. Sync existing secrets (printf '%s' | wrangler secret put)     │
  │  6. Read-only smoke test: GET /api/v1/health + GET /              │
  │  ✗ Cannot run d1 migrations apply                                 │
  └───────────────────────────────────────────────────────────────────┘
```

---

## 3. Files Changed

| File | Change Summary |
|------|----------------|
| `.github/workflows/deploy.yml` | Split single `deploy` job (`environment: production`) into Gate 1 `migrate` (`production-migrations`) and Gate 2 `deploy` (`production-worker`, `needs: [migrate]`, `if: ${{ success() && !inputs.skip_migrations }}`), fail-closed `skip_migrations=true` check, preflight read-vs-write clarification, Gate 2 required-secret preflight and schema re-check, read-only `/api/v1/health` + `/` smoke test |
| `.github/workflows/ci.yml` | Added `workflow-static` job running `node tests/workflow-static.mjs` |
| `package.json` | Added `test:workflows` script and included it in `npm test` |
| `tests/workflow-static.mjs` | New 27-assertion dependency-free static validation test for workflow safety invariants |
| `DEPLOYMENT.md` | Aligned with PR #1 merged state on `main`, two-gate `production-migrations` / `production-worker` workflow, `0002` + `0003` migrations, and `NOT TESTED` backup/restore notice |
| `README.md` | Updated stale pre-merge status notice and Deployment Status section to reflect merged `main` code, pre-PR#1 live Worker baseline, and two-gate approval process |
| `docs/PRODUCTION_APPROVAL_GATES.md` | New canonical approval architecture and manual GitHub Environment setup guide |
| `docs/PRODUCTION_PREFLIGHT.md` | Updated resource inventory, observed GitHub Secrets (names only), missing GitHub Environments, baseline Worker version ID, read-vs-write token semantics, and `NOT TESTED` backup status |
| `docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md` | Updated Gate 1/Gate 2 instructions, corrected `ALTER TABLE ADD COLUMN` non-idempotency warning, marked `.dump`/restore `NOT TESTED`, fixed API smoke test commands to match actual v1 JSON shapes |
| `docs/PRODUCTION_ROLLBACK_RUNBOOK.md` | Recorded baseline Worker version `902ab618-e7f5-4b6c-96aa-c68cd8be546f`, updated gate status, marked `.dump` unverified, fixed Phase F read-only verification commands |
| `docs/FINAL_OPERATIONAL_VALIDATION.md` | Corrected `.dump`/restore status from `PASS` to `NOT TESTED`, documented isolated `node:sqlite` schema test, updated workflow & environment protection findings |
| `docs/FINAL_PRODUCTION_PREFLIGHT_REVIEW.md` | Marked historical single-environment Section 4 and legacy `skip_migrations: true` Section 9 as superseded |
| `docs/IMPLEMENTATION_STATUS.md` | Updated merged-vs-deployed wording to match `main` (`cdd5c46`) |
| `docs/UNIFIED_PRODUCTION_READINESS_REPORT.md` | This integrated production readiness report |

---

## 4. Tests Executed and Results

All checks below were executed locally on branch `unified/production-approval-and-readiness` after the workflow and script edits (Note: in Termux Android arm64, `node ./node_modules/...` is used directly where `.bin/` shebangs target `/usr/bin/env`; CI runs standard `npm run` on `ubuntu-latest`):

| Suite / Check | Command | Observed Result |
|---------------|---------|-----------------|
| Workflow static validation | `node tests/workflow-static.mjs` | **PASS — 27 passed, 0 failed** |
| Workflow YAML parse | `js-yaml` parse of `.github/workflows/deploy.yml` and `ci.yml` | **PASS** — `deploy` jobs `['migrate', 'deploy']`, environments `production-migrations` / `production-worker`, `needs: ['migrate']`, `if: ${{ success() && !inputs.skip_migrations }}`; `ci` jobs `['workflow-static', 'backend', 'browser-bridge', 'frontend']` |
| Backend TypeScript | `node ./node_modules/typescript/bin/tsc --noEmit` (in `backend/`) | **PASS** |
| Backend ESLint | `node ./node_modules/eslint/bin/eslint.js src tests` (in `backend/`) | **PASS** |
| Backend Unit/Integration Tests | `node ./node_modules/vitest/vitest.mjs run` (in `backend/`) | **PASS — 17 files, 112 tests passed** |
| Frontend TypeScript | `node ./node_modules/typescript/bin/tsc --noEmit` (in `frontend/`) | **PASS** |
| Frontend ESLint | `node ./node_modules/eslint/bin/eslint.js src` (in `frontend/`) | **PASS** |
| Frontend Unit Tests | `node ./node_modules/vitest/vitest.mjs run` (in `frontend/`) | **PASS — 2 files, 11 tests passed** |
| Frontend Production Build | `node ./node_modules/vite/bin/vite.js build` (in `frontend/`) | **PASS — 1760 modules transformed, `dist/` built** |
| Browser Bridge Unit Tests | `npm test` (in `browser-bridge/`) | **PASS — 6/6 tests passed** |
| Isolated Local SQLite Migration Check | `node:sqlite` applying `0001` → `0002` → `0003` on throwaway temp DB | **PASS** — 14 tables, 20 indexes, new columns (`platform_overrides`, `uncertain_at`, `idempotency_key`, `attempt`, `rate_limits`) verified; `0003` re-run OK; `0002` re-run confirmed `duplicate column name: platform_overrides` |
| Wrangler D1 `.dump` → Restore Round Trip | `wrangler d1 execute ... --command=".dump"` + restore | **NOT TESTED** — `wrangler` cannot execute on Termux Android arm64, no isolated staging D1 DB provisioned, remote production `.dump` forbidden |

---

## 5. Pre-Deployment Verification Summary (Read-Only Observations)

| Item | Verified State (2026-12-03) | Evidence / Source |
|------|-----------------------------|-------------------|
| **Latest `main` commit & CI** | `7d9fe5e` (`Add final operational validation`); CI run `47078526114` `completed/success` | `git log`, `gh run list --branch main` (must re-verify CI on `main` after this PR merges) |
| **Migration files & ordering** | `0001_initial.sql` (applied remotely) → `0002_unified_publishing.sql` (pending) → `0003_rate_limits.sql` (pending) | `backend/migrations/`, `wrangler.toml` (`migrations_dir = "backend/migrations"`), run `46862635896` |
| **GitHub Secrets (names only)** | Present: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `ENCRYPTION_KEY`, `SAP_API_KEY`. Optional secrets (`APP_URL`, OAuth, AI, Bridge) not configured | `gh api repos/redonemakhlouf64-cyber/social-auto-publisher-core/actions/secrets --jq '.secrets[].name'` |
| **Cloudflare token permissions** | Workflow preflight `GET` proves **read access only**. Historical diagnostics run `46855087933` (`2026-12-02`) passed read checks, `/secrets` HTTP 200, `probe_worker=true` PUT/DELETE HTTP 200, and `probe_r2=true` write/read/delete OK. D1 `migrations apply` write access for `0002`/`0003` is unproven until Gate 1 runs | `.github/workflows/deploy.yml`, `gh run view 46855087933 --log` |
| **GitHub Environments** | Only legacy `production` exists (`protection_rules: []`, `deployment_branch_policy: null`). **`production-migrations` and `production-worker` do NOT exist yet** | `gh api repos/redonemakhlouf64-cyber/social-auto-publisher-core/environments` |
| **Worker bindings (`wrangler.toml`)** | `DB` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`), `MEDIA` (`social-auto-publisher-core-media`), `PUBLISH_QUEUE` (producer + consumer `social-publish-queue`), `ASSETS` (`./frontend/dist`), cron `*/5 * * * *`, observability `enabled = true` | `wrangler.toml` |
| **Worker secrets** | Required: `SAP_API_KEY`, `ENCRYPTION_KEY`, `APP_URL` (falls back to `DEPLOY_URL`). Optional: OAuth, AI, Browser Bridge | `deploy.yml`, `PRODUCTION_PREFLIGHT.md` |
| **Production D1 identity** | Name: `social-auto-publisher-core` · UUID: `26e76cd2-a075-4867-a66e-69aa0afcdd43` | `wrangler.toml`, diagnostics run `46855087933` |
| **Current Worker rollback ref** | `902ab618-e7f5-4b6c-96aa-c68cd8be546f` (`https://social-auto-publisher-core.makhloufmohssine43.workers.dev`, deployed `2026-12-02T10:35:02Z` from `2758f7b`) | `gh run view 46862635896 --log` |

---

## 6. GitHub Environment Configuration Still Required from the Owner

Observed live via the GitHub API: `production-migrations` and `production-worker` **do not exist yet**. Only an unprotected `production` environment exists.

In **GitHub → Repository Settings → Environments**, the owner must manually create and configure:

1. **`production-migrations`**
   - **Required reviewers:** `redonemakhlouf64-cyber` (≥1 reviewer)
   - **Wait timer:** 5 minutes (recommended)
   - **Deployment branches and tags:** Selected branches → `main` only
2. **`production-worker`**
   - **Required reviewers:** `redonemakhlouf64-cyber` (≥1 reviewer), configured as an independent environment
   - **Wait timer:** 5 minutes (recommended)
   - **Deployment branches and tags:** Selected branches → `main` only
3. **Legacy `production` environment:** Delete or restrict (no longer referenced by `.github/workflows/deploy.yml`).

---

## 7. Gate 1 Readiness Assessment (Apply D1 Migrations `0002` + `0003`)

- **Workflow enforcement:** **Ready** (`migrate` job on `production-migrations`, rejects `skip_migrations=true`, no `wrangler deploy` or `wrangler secret put`).
- **Migration payload:** **Ready** (`0002_unified_publishing.sql` and `0003_rate_limits.sql` are additive and verified locally on `node:sqlite`).
- **External prerequisites:** Blocked until this PR is merged to `main`, `production-migrations` is created/protected in GitHub Settings, and the owner gives explicit Gate 1 approval.
- **Exact Gate 1 migration command (executed by `migrate` job):**
  ```bash
  wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
  ```
- **Expected apply/list verification output:**
  ```bash
  wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
  ```
  Must list all three migrations:
  - `0001_initial.sql`
  - `0002_unified_publishing.sql`
  - `0003_rate_limits.sql`
- **Authorization rule:** **Do NOT execute migrations without explicit owner approval.**

---

## 8. Gate 2 Readiness Assessment (Worker Deploy, Secret Sync, Smoke Tests)

- **Workflow enforcement:** **Ready** (`deploy` job on `production-worker`, `needs: [migrate]`, `if: ${{ success() && !inputs.skip_migrations }}`, re-verifies `0001`/`0002`/`0003` via `d1 migrations list --remote` before building/deploying, cannot apply migrations).
- **Worker deployment steps (inside `deploy` job):**
  1. Preflight verifies `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`, plus read-only Cloudflare checks.
  2. Re-verifies remote D1 applied migrations (`0001_initial`, `0002_unified_publishing`, `0003_rate_limits`).
  3. Runs backend `typecheck` / `lint` / `test` and frontend `typecheck` / `lint` / `test` / `build`.
  4. Deploys Worker and assets: `wrangler deploy --config ./wrangler.toml --minify`.
  5. Syncs runtime secrets securely: `printf '%s' "$value" | wrangler secret put "$name" --config ./wrangler.toml >/dev/null` (required `SAP_API_KEY`, `ENCRYPTION_KEY`, `APP_URL` defaulting to `DEPLOY_URL`, plus any configured optional secrets; never echoes values and never rotates `ENCRYPTION_KEY`).
  6. Runs read-only smoke checks (`GET /api/v1/health` expecting HTTP 200 & `.status == "ok"`, plus `GET /` expecting dashboard HTML).
- **Rollback procedure & limitations:**
  - Roll back Worker code/assets only via Dashboard or `wrangler rollback 902ab618-e7f5-4b6c-96aa-c68cd8be546f --config ./wrangler.toml` (~10–30s).
  - **Does NOT roll back** D1 schema/data, R2 objects, Queue messages, or Worker secrets.
  - Rolling back across `0002` after any delivery reaches `uncertain` carries duplicate-post risk if an older Worker retries it; inspect/reconcile `uncertain_at IS NOT NULL` rows before rolling back.
- **Authorization rule:** **Do NOT deploy without a separate, fresh explicit owner approval on `production-worker`.**

### Post-Deployment Verification & Monitoring Plan (After Gate 2)

All checks are read-only / non-publishing:
- **Health & dashboard:** `GET /api/v1/health` (`status == "ok"`), `GET /` (dashboard HTML), unauthenticated `GET /api/v1/accounts` (`401`).
- **D1, R2, and Queue safe read-only checks:**
  - API (with `$SAP_API_KEY`): `GET /api/v1/accounts` (`.accounts`), `GET /api/v1/integrations` (`.integrations | length == 3`), `GET /api/v1/analytics` (`.totals`), `GET /api/v1/media` (`.media`), `GET /api/v1/queue` (`.queue`), `GET /api/v1/queue/dlq` (`.deadLetter`), plus `X-RateLimit-Limit` header check on `/api/v1/accounts`.
  - Wrangler (from CI/Linux host): `wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml`, `wrangler queues info social-publish-queue --config ./wrangler.toml`, `wrangler r2 bucket list --config ./wrangler.toml`.
- **Monitoring:** `wrangler tail --config ./wrangler.toml`, Cloudflare Observability logs, Queue/DLQ depth, rate-limit metrics.
- **Do NOT connect OAuth accounts (Gate 4) or publish real content (Gate 5).**

---

## 9. Remaining Blockers and Operational Risks

| # | Blocker / Risk | Impact | Status / Mitigation |
|---|----------------|--------|---------------------|
| 1 | **PR not yet merged to `main`** | `main` still has the single-job `environment: production` workflow | Owner reviews and merges PR |
| 2 | **`production-migrations` and `production-worker` GitHub Environments do not exist** | Workflow structure exists, but GitHub will not enforce independent pauses/approvals until both environments have required reviewers + `main`-only branch rules | Owner creates and protects both environments before running `deploy.yml` |
| 3 | **D1 `.dump` → restore cycle is NOT TESTED** | Cloudflare D1 has no snapshots or PITR; recovery via `.dump` is unverified | Test full export/restore in an isolated staging D1 DB; rely on additive forward-fix |
| 4 | **D1 `migrations apply` write permission not exercised for `0002`/`0003`** | Preflight `GET` only proves read access; token could fail at Gate 1 apply if D1 Edit was changed since `2026-12-02` | Proven when Gate 1 executes `wrangler d1 migrations apply` (no partial Worker deploy occurs if it fails) |
| 5 | **`ENCRYPTION_KEY` sensitivity** | Rotating `ENCRYPTION_KEY` breaks decryption of stored OAuth tokens | Never rotate without re-encrypting tokens; workflow never rotates it |
| 6 | **OAuth, AI, and Browser Bridge secrets not configured** | `integrations` shows unconfigured platforms; `/api/v1/ai/*` returns `503 AI_PROVIDER_NOT_CONFIGURED`; bridge disabled | Expected until Gate 3/Gate 4 owner configuration |
| 7 | **Non-blocking `L-1` (dashboard CSP / `localStorage` key) & `M-1`–`M-3` items** | Noted in `PRE_MERGE_REVIEW.md` / `FINAL_INDEPENDENT_AUDIT.md` | Accepted non-blocking for single-owner MVP; track post-rollout |

---

## 10. Exact Owner Actions in Order

1. **Review and merge** this PR into `main` (do not run `Deploy to Cloudflare` yet).
2. **Confirm CI is green on `main`** (`workflow-static`, `backend`, `browser-bridge`, `frontend`).
3. **Create and protect GitHub Environments** under *Settings → Environments*:
   - `production-migrations` (required reviewer, 5-min wait timer, `main` only)
   - `production-worker` (required reviewer, 5-min wait timer, `main` only)
   - Retire/restrict legacy `production`.
4. **Verify GitHub Secrets** exist (names only: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`).
5. *(Recommended before Gate 1)* **Validate D1 `.dump` → restore** in an isolated staging D1 database.
6. **Trigger Gate 1:** *Actions → Deploy to Cloudflare → Run workflow* on `main` (`skip_migrations: false`, `workers_only: false`).
7. **Approve Gate 1** at `production-migrations` → wait for `migrate` to apply and verify `0001`, `0002`, and `0003`.
8. **Review Gate 1 logs and approve Gate 2 independently** at `production-worker` → `deploy` re-verifies schema, builds/tests, deploys Worker, syncs secrets, and runs read-only health/dashboard smoke checks.
9. **Record the new Worker Version ID** alongside rollback reference `902ab618-e7f5-4b6c-96aa-c68cd8be546f` and run the post-deploy read-only verification & monitoring checks.
10. **Separately gate future steps:** Gate 3 (add OAuth/AI secrets if desired), Gate 4 (connect OAuth accounts), Gate 5 (explicitly authorized controlled publish test).

---

## Final Status: `READY WITH CONDITIONS`

The two-gate production approval architecture, static CI enforcement, and unified runbooks/readiness documentation are complete and verified locally. Production rollout remains **READY WITH CONDITIONS** until:
1. This PR is reviewed and merged to `main` with all CI checks passing.
2. Both `production-migrations` and `production-worker` GitHub Environments are created and protected in repository Settings.
3. Explicit, separate owner approvals are granted for Gate 1 (`production-migrations`) and Gate 2 (`production-worker`).
4. The owner accepts or resolves the **NOT TESTED** status of D1 `.dump` → restore in staging before relying on it for recovery.
