# Production Approval Gates

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Workflow:** `.github/workflows/deploy.yml`
**Status:** two-gate architecture implemented on branch
`fix/deployment-approval-gates`; GitHub Environment protection still requires
manual owner configuration.

This document explains how the deployment workflow enforces independent owner
approvals and what must be configured outside the repository.

---

## 1. Why the previous design was insufficient

The original workflow had a single job:

```yaml
jobs:
  deploy:
    environment: production
```

That job applied migrations, deployed the Worker, synced secrets, and ran smoke
tests. GitHub evaluates `environment:` **once, before the job starts**, so a
single approval covered all four actions. There was no second checkpoint
between Gate 1 (migrations) and Gate 2 (Worker deployment).

---

## 2. Current design

Two independent jobs, each on its own protected environment:

```yaml
jobs:
  migrate:                       # Gate 1
    environment: production-migrations
    steps:                       # apply + verify remote D1 migrations only

  deploy:                        # Gate 2
    environment: production-worker
    needs: [migrate]
    if: ${{ !inputs.skip_migrations }}
    steps:                       # verify schema, build, deploy, sync secrets, smoke
```

### Gate 1 — `production-migrations`

- Runs only via manual `workflow_dispatch`.
- Applies `0002_unified_publishing.sql` and `0003_rate_limits.sql` with
  `wrangler d1 migrations apply ... --remote`.
- Verifies both filenames are present in the applied `d1_migrations` ledger via
  `wrangler d1 execute ... --remote --json --command "SELECT name FROM d1_migrations"`.
  (`wrangler d1 migrations list` only reports pending migrations, so it cannot
  prove what is already applied.)
- Contains **no** `wrangler deploy` and **no** `wrangler secret put`.
- Hard-fails if the operator sets `skip_migrations=true`; skipping is not a
  supported path for a gated deployment.

### Gate 2 — `production-worker`

- Declares `needs: [migrate]`, so it does not start if Gate 1 fails or is
  skipped.
- Declares `if: ${{ !inputs.skip_migrations }}` as defence in depth.
- Re-reads the applied `d1_migrations` ledger via
  `wrangler d1 execute ... --remote --json` and refuses to deploy if `0002` or
  `0003` is missing.
- Runs backend/frontend typecheck, lint, tests, and build.
- Deploys the Worker, syncs approved secrets, and runs a read-only
  `GET /api/v1/health` smoke test.
- Contains **no** `d1 migrations apply`.

### Independent approvals

Because `migrate` and `deploy` are separate jobs on separate environments,
GitHub pauses twice:

1. Reviewer approves the run for `production-migrations`.
2. Gate 1 runs.
3. Reviewer is asked again for `production-worker`; Gate 1 approval does **not**
   carry over.
4. Gate 2 runs only after that second approval.

---

## 3. Manual GitHub Environment setup (required)

Nothing below can be enforced from the repository alone. Perform it once in
GitHub:

**Settings → Environments → New environment**

### `production-migrations`

- [ ] Required reviewers: the owner account (at least one).
- [ ] Prevent self-review: enabled if more than one maintainer exists.
- [ ] Wait timer: 5 minutes (recommended).
- [ ] Deployment branches: `main` only.
- [ ] Environment secrets: none required beyond the repository-level secrets.

### `production-worker`

- [ ] Required reviewers: the owner account (at least one), configured
      **separately** from `production-migrations`.
- [ ] Prevent self-review: enabled if more than one maintainer exists.
- [ ] Wait timer: 5 minutes (recommended).
- [ ] Deployment branches: `main` only.

### Repository secrets (names only — never print values)

| Secret | Used by | Required |
|--------|---------|----------|
| `CLOUDFLARE_API_TOKEN` | Gate 1, Gate 2 | Yes |
| `CLOUDFLARE_ACCOUNT_ID` | Gate 1, Gate 2 | Yes |
| `SAP_API_KEY` | Gate 2 secret sync | Yes |
| `ENCRYPTION_KEY` | Gate 2 secret sync | Yes, must not be rotated |
| `TWITTER_CONSUMER_KEY/SECRET` | Gate 2 (optional) | If X is enabled |
| `FACEBOOK_APP_ID/SECRET` | Gate 2 (optional) | If Facebook is enabled |
| `PINTEREST_APP_ID/SECRET` | Gate 2 (optional) | If Pinterest is enabled |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | Gate 2 (optional) | If AI is enabled |
| `BROWSER_BRIDGE_*` | Gate 2 (optional) | If the bridge is enabled |
| `APP_URL` | Gate 2 (optional) | Falls back to the deploy URL |

### Verify protection (owner, in the UI)

- [ ] `production-migrations` shows a reviewer and a `main`-only branch rule.
- [ ] `production-worker` shows a reviewer and a `main`-only branch rule.
- [ ] A test run reaches "Waiting for review" in **both** environments (do not
      approve; cancel instead).

Until these boxes are checked, the workflow is correctly *structured* but
GitHub will not *enforce* the two approvals.

---

## 4. Operator sequence

```text
1. Merge the workflow change to main; wait for CI (includes workflow-static).
2. Actions → Deploy to Cloudflare → Run workflow
     ref: main
     skip_migrations: false
     workers_only: false
3. Gate 1 pauses for production-migrations review  → owner approves.
4. Gate 1 applies and verifies migrations.
5. Gate 2 pauses for production-worker review       → owner approves separately.
6. Gate 2 builds, deploys, syncs secrets, runs health smoke test.
```

Approving Gate 1 is **not** approval for Gate 2. Cancelling at Gate 2 leaves
the migrations applied (forward-only) and the previous Worker running.

---

## 5. Gate independence

| Gate | Action | Mechanism | Approval |
|------|--------|-----------|----------|
| 1 | Apply D1 migrations | `migrate` job / `production-migrations` | Separate owner review |
| 2 | Deploy Worker + sync secrets + smoke | `deploy` job / `production-worker`, `needs: [migrate]` | Separate owner review |
| 3 | Change secrets/bindings outside a deploy | Cloudflare dashboard / Wrangler | Separate owner approval |
| 4 | Connect OAuth accounts | Dashboard | Owner action |
| 5 | Publish real content | Dashboard | Separate owner approval |

Gate 2 syncs the secrets that already exist as GitHub secrets; it does not
authorise creating, rotating, or changing their values. Those remain Gate 3.

---

## 6. Static enforcement test

`tests/workflow-static.mjs` fails CI if any of these regress:

- workflow becomes triggerable by push/PR;
- the two jobs/environments disappear;
- `deploy` stops depending on `migrate`;
- `deploy` stops guarding on `skip_migrations`;
- `migrate` gains `wrangler deploy` or `wrangler secret put`;
- `deploy` gains `d1 migrations apply`;
- required-secret guards, `printf`-piped secret sync, or the read-only health
  smoke test are removed;
- the smoke test becomes conditional (a missing deploy URL must fail, not skip);
- platform secret names are dropped;
- CI starts deploying.

Run locally with:

```bash
node tests/workflow-static.mjs
```

D1 recovery is covered separately by the isolated logical dump/restore test:

```bash
node tests/d1-backup-restore.mjs
```

It proves schema/data round-trip safety without touching production. The
Wrangler/remote transport remains a staging-only validation item.
