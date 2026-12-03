# Production Approval Gates

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Workflow:** [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)
**Integrated Report:** [`UNIFIED_PRODUCTION_READINESS_REPORT.md`](./UNIFIED_PRODUCTION_READINESS_REPORT.md)

This document explains how the deployment workflow enforces independent owner approvals between Gate 1 (D1 migrations) and Gate 2 (Worker deployment) and what manual GitHub Environment configuration is required from the repository owner.

---

## 1. Why the Previous Design Was Insufficient

The previous workflow used a single job and a single environment:

```yaml
jobs:
  deploy:
    environment: production
```

That job applied D1 migrations, deployed the Worker, synced runtime secrets, and ran smoke tests under **one** approval. Because GitHub evaluates `environment:` once before a job begins, approving the run authorized both database migrations and Worker deployment with no checkpoint between them. Furthermore, as observed via the GitHub Environments API, the existing `production` environment currently has `protection_rules: []` and `deployment_branch_policy: null`.

---

## 2. Two-Gate Architecture

`.github/workflows/deploy.yml` now separates Gate 1 and Gate 2 into two independent jobs targeting two distinct protected GitHub Environments:

```yaml
jobs:
  migrate:                       # Gate 1
    environment: production-migrations
    # Applies + verifies remote D1 migrations only.
    # No wrangler deploy; no wrangler secret put.

  deploy:                        # Gate 2
    environment: production-worker
    needs: [migrate]
    if: ${{ success() && !inputs.skip_migrations }}
    # Re-verifies migrations, verifies/builds code, deploys Worker,
    # syncs existing secrets, runs read-only smoke tests.
    # No d1 migrations apply.
```

### Gate 1 — `migrate` (`production-migrations`)

- Triggered only via manual `workflow_dispatch`.
- Hard-fails immediately if `skip_migrations=true`.
- Verifies `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set and runs **read-only** `GET` checks (always D1; plus R2, Queues, and Workers Scripts unless `workers_only=true`). Read-only checks prove read/list access only — not write permissions.
- Applies pending remote D1 migrations (`wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml`) and confirms `0001_initial`, `0002_unified_publishing`, and `0003_rate_limits` appear in `wrangler d1 migrations list ... --remote`.
- Contains **no** `wrangler deploy` and **no** `wrangler secret put`.

### Gate 2 — `deploy` (`production-worker`)

- Declares `needs: [migrate]` and `if: ${{ success() && !inputs.skip_migrations }}`.
- Requires a **fresh, independent approval** on `production-worker`; Gate 1 approval on `production-migrations` does **not** carry over.
- Verifies `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, and `ENCRYPTION_KEY` are present (values never printed) and runs read-only Cloudflare checks before building or deploying.
- Re-runs `wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml` and refuses to deploy if `0001_initial`, `0002_unified_publishing`, or `0003_rate_limits` is missing.
- Runs backend (`typecheck`, `lint`, `test`) and frontend (`typecheck`, `lint`, `test`, `build`).
- Deploys the Worker (`wrangler deploy --config ./wrangler.toml --minify`), syncs existing GitHub Secrets to Worker runtime secrets (piped via `printf '%s' ... >/dev/null`, never echoed, never rotating `ENCRYPTION_KEY`), and runs read-only smoke checks against `/api/v1/health` and `/`.
- Contains **no** `d1 migrations apply`.

---

## 3. Manual GitHub Environment Configuration Required (Owner)

Repository files cannot create or protect GitHub Environments. Currently on GitHub, only an unprotected `production` environment exists (`protection_rules: []`, `deployment_branch_policy: null`).

Before running any deployment, configure **both** environments under **Settings → Environments**:

### `production-migrations`
- [ ] **Required reviewers:** owner account (`redonemakhlouf64-cyber`, ≥1 reviewer)
- [ ] **Wait timer:** 5 minutes (recommended)
- [ ] **Prevent self-review:** enable if additional maintainers are added later
- [ ] **Deployment branches and tags:** Selected branches → `main` only

### `production-worker`
- [ ] **Required reviewers:** owner account (`redonemakhlouf64-cyber`, ≥1 reviewer), configured independently of `production-migrations`
- [ ] **Wait timer:** 5 minutes (recommended)
- [ ] **Prevent self-review:** enable if additional maintainers are added later
- [ ] **Deployment branches and tags:** Selected branches → `main` only

### Optional cleanup
- [ ] Retire or protect the legacy `production` environment (no longer used by `.github/workflows/deploy.yml`).

---

## 4. Operator Deployment Sequence

1. Merge PR to `main` and confirm CI (`workflow-static`, `backend`, `browser-bridge`, `frontend`) is green on `main`.
2. Confirm both `production-migrations` and `production-worker` environments are created and protected.
3. **Actions → Deploy to Cloudflare → Run workflow** (`ref: main`, `skip_migrations: false`, `workers_only: false`).
4. Gate 1 (`migrate`) pauses at `production-migrations` → owner reviews and approves Gate 1.
5. Gate 1 applies and verifies migrations `0001`, `0002`, `0003`.
6. Gate 2 (`deploy`) pauses at `production-worker` → owner performs a **separate** review and approves Gate 2.
7. Gate 2 re-verifies schema, verifies/builds code, deploys Worker, syncs approved secrets, and runs read-only smoke checks.

If Gate 1 fails, Gate 2 never starts. If the owner rejects/cancels at Gate 2, D1 remains on `0001`+`0002`+`0003` (forward-only, compatible with the old Worker) and the existing production Worker (`902ab618-e7f5-4b6c-96aa-c68cd8be546f`) remains active.

---

## 5. Gate Independence Summary

| Gate | Action | Mechanism / Environment | Approval |
|------|--------|-------------------------|----------|
| **1** | Apply & verify D1 migrations (`0002`, `0003`) | `migrate` job / `production-migrations` | Explicit owner approval |
| **2** | Deploy Worker + sync existing secrets + smoke | `deploy` job / `production-worker` (`needs: [migrate]`) | Fresh independent owner approval |
| **3** | Create, change, or rotate secrets/bindings | Cloudflare Dashboard or `wrangler secret put` | Separate explicit owner approval |
| **4** | Connect OAuth accounts | Dashboard → Social Accounts | Separate owner action |
| **5** | Publish real content | Dashboard Composer → Publish | Separate explicit owner approval |

---

## 6. Static Enforcement

`tests/workflow-static.mjs` (27 assertions) runs in `npm test` and in CI's `workflow-static` job to prevent regression of gate isolation, job dependencies, skip guards, read-vs-write preflight checks, secret handling, or read-only smoke tests:

```bash
node tests/workflow-static.mjs
```
