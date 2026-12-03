# Deployment runbook

This document covers everything needed to take `social-auto-publisher-core`
from the verified CI state to a live Cloudflare deployment.

> **Current state (2026-12-03):**
> - **Live URL (pre-PR#1 baseline):** https://social-auto-publisher-core.makhloufmohssine43.workers.dev (Version ID `902ab618-e7f5-4b6c-96aa-c68cd8be546f`, deployed `2026-12-02T10:35:02Z` from `2758f7b`)
> - PR #1 (`integration/research-and-secure-browser-bridge`) is merged into `main` (`cdd5c46`), but **not yet deployed** to the production Worker.
> - GitHub Actions Secrets present (names only): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SAP_API_KEY`, `ENCRYPTION_KEY`.
> - Historical `Cloudflare Diagnostics` run `46855087933` (`2026-12-02`) passed read checks, temporary Worker upload/delete probe, and R2 write/read/delete probe.
> - Remote D1 (`social-auto-publisher-core`, `26e76cd2-a075-4867-a66e-69aa0afcdd43`) has `0001_initial.sql` applied; `0002_unified_publishing.sql` and `0003_rate_limits.sql` are **pending Gate 1**.
> - R2 bucket `social-auto-publisher-core-media` and Queue `social-publish-queue` exist.
> - See [`docs/UNIFIED_PRODUCTION_READINESS_REPORT.md`](./docs/UNIFIED_PRODUCTION_READINESS_REPORT.md) and [`docs/PRODUCTION_APPROVAL_GATES.md`](./docs/PRODUCTION_APPROVAL_GATES.md) for the two-gate approval workflow (`production-migrations` -> `production-worker`).
> - Remaining third-party configuration: OAuth apps, an AI provider key, and account authorization. No social account is connected yet.

Never paste credentials into chat or commit them. Use GitHub Secrets for CI and
Cloudflare secret management for Worker runtime secrets.

---

## 1. Cloudflare API token (verify, or rotate if needed)

The current token has the write permissions below and the diagnostics workflow
passes. If you rotate it, create a token with these **account** permissions:

| Permission | Level | Why |
|---|---|---|
| Workers Scripts | **Edit** | Upload the Worker and set secrets |
| D1 | **Edit** | Apply migrations |
| Workers R2 Storage | **Edit** | Use the media bucket |
| Queues | **Edit** | Bind the producer/consumer |
| Account Settings | Read (optional) | Diagnostics |

Steps:

1. Open <https://dash.cloudflare.com/profile/api-tokens>.
2. **Create Token** → **Create Custom Token**.
3. Add the account permissions above and scope them to this account.
4. Copy the token **once** — it cannot be shown again.
5. GitHub → **Settings** → **Secrets and variables** → **Actions** → update
   `CLOUDFLARE_API_TOKEN`.

> Do not use the **Read all resources** template; it cannot deploy.

## 2. Confirm the Account ID

GitHub → **Settings** → **Secrets and variables** → **Actions** →
`CLOUDFLARE_ACCOUNT_ID`. It must belong to the same account as the token.
The diagnostics workflow verifies this without printing the value.

## 3. GitHub Actions secrets

Repository → **Settings** → **Secrets and variables** → **Actions**.

### Required (already configured)

| Secret | Purpose |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare deployment credential (must be replaced with an Edit token) |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account |
| `SAP_API_KEY` | Bearer token for `/api/v1` writes. Generated; a copy is stored locally with `600` permissions |
| `ENCRYPTION_KEY` | AES-GCM key for OAuth tokens at rest. Generated; **never rotate it once accounts are connected** |

### OAuth credentials (set only for platforms you use)

| Secret | Where to get it |
|---|---|
| `TWITTER_CONSUMER_KEY` | X Developer Portal → App → Keys and tokens |
| `TWITTER_CONSUMER_SECRET` | Same |
| `FACEBOOK_APP_ID` | Meta for Developers → App → Settings → Basic |
| `FACEBOOK_APP_SECRET` | Same |
| `PINTEREST_APP_ID` | Pinterest Developers → App |
| `PINTEREST_APP_SECRET` | Same |

### AI provider (at least one)

| Secret | Notes |
|---|---|
| `OPENAI_API_KEY` | Used when `DEFAULT_AI_PROVIDER=openai` |
| `ANTHROPIC_API_KEY` | Used when `DEFAULT_AI_PROVIDER=anthropic` |
| `GEMINI_API_KEY` | Used when `DEFAULT_AI_PROVIDER=gemini` |
| `DEFAULT_AI_PROVIDER` | Optional: `openai` \| `anthropic` \| `gemini` |
| `DEFAULT_AI_MODEL` | Optional model id |

Without a provider key, `/api/v1/ai/*` returns a clear "provider not
configured" error; it never fakes generation.

### Optional

| Secret | Purpose |
|---|---|
| `APP_URL` | Override the auto-detected `workers.dev` URL (e.g. a custom domain). No trailing slash. |
| `CRON_SECRET` | Optional shared secret for cron-related tooling |
| `BROWSER_BRIDGE_ENABLED` | `true` only when the separate bridge is deployed and reachable |
| `BROWSER_BRIDGE_URL` | Private bridge URL (never public) |
| `BROWSER_BRIDGE_SECRET` | Shared HMAC secret; same value in the bridge process, at least 32 chars |

The deploy workflow reads these GitHub Secrets and pushes them to the Worker
after each deploy. Values are never printed.

## 4. Deploy (Two-Gate Approval Workflow)

GitHub → **Actions** → **Deploy to Cloudflare** → **Run workflow** on `main` (with `skip_migrations=false`).

The workflow enforces two separate jobs on two separate protected GitHub Environments (see [`docs/PRODUCTION_APPROVAL_GATES.md`](./docs/PRODUCTION_APPROVAL_GATES.md)):

1. **Gate 1 (`migrate` job, environment `production-migrations`):**
   - Rejects `skip_migrations=true` (cannot bypass Gate 1).
   - Verifies Cloudflare credential secrets and executes **read-only** API `GET` checks (note: read checks do not prove write permissions).
   - Applies pending remote D1 migrations (`0002_unified_publishing.sql`, `0003_rate_limits.sql`) and confirms `0001`, `0002`, and `0003` appear in `wrangler d1 migrations list --remote`.
   - Never deploys Worker code or writes secrets.
2. **Gate 2 (`deploy` job, environment `production-worker`, `needs: [migrate]`):**
   - Requires a **fresh, independent owner approval** after Gate 1 succeeds.
   - Re-verifies migrations (`0001`, `0002`, `0003`) are applied, runs backend/frontend checks and build, deploys Worker + assets, syncs existing GitHub Secrets (`APP_URL` falls back to `DEPLOY_URL`), and runs read-only `/api/v1/health` and `/` smoke checks.
   - Never runs `d1 migrations apply`.

Input notes:
- `skip_migrations=true` is rejected by Gate 1 and blocks Gate 2.
- `workers_only=true` limits Gate 2's optional R2/Queues read-only preflight checks (Gate 1 always checks D1 read access).

## 5. D1 migrations

The remote database already has `0001_initial.sql` applied and recorded in
`d1_migrations`. Additive migrations `0002_unified_publishing.sql` and
`0003_rate_limits.sql` must be applied via Gate 1 before deploying the new Worker:

```bash
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
```

Wrangler's `d1_migrations` ledger ensures each migration file runs only once
(`ALTER TABLE ... ADD COLUMN` is not idempotent if re-executed manually). Inspect
status with:

```bash
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

Database: `social-auto-publisher-core` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`).

> Note: D1 has no user-initiated snapshots, and the documented `.dump`/restore recovery procedure is currently **NOT TESTED** in staging (see `docs/FINAL_OPERATIONAL_VALIDATION.md`).

## 6. OAuth callback URLs

`APP_URL` is the single source of truth. The adapters build callbacks as
`${APP_URL}/api/v1/auth/<platform>/callback`, so register these **exactly**
(scheme, host, path, no trailing slash):

| Platform | Callback URL | Scopes |
|---|---|---|
| X / Twitter | `<APP_URL>/api/v1/auth/x/callback` | OAuth 1.0a user context, **Read and write** |
| Facebook Page | `<APP_URL>/api/v1/auth/facebook/callback` | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` |
| Pinterest | `<APP_URL>/api/v1/auth/pinterest/callback` | `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read` |

- X Developer Portal → Project/App → **User authentication settings**.
- Meta for Developers → App → **Facebook Login** → Valid OAuth Redirect URIs.
  Some permissions require App Review.
- Pinterest Developers → App → Redirect URIs.

## 7. Verify the deployment

Replace `BASE` with the URL from the workflow summary. Use the local copy of
`SAP_API_KEY` (never commit it):

```bash
export BASE="https://social-auto-publisher-core.makhloufmohssine43.workers.dev"
export SAP_API_KEY="$(cat "$HOME/.config/social-auto-publisher/SAP_API_KEY")"

curl -fsS "$BASE/api/v1/health"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/queue"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/analytics"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/integrations"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/posts/deliveries/recent?limit=5"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/browser/status"
```

Then verify manually:

- **Dashboard:** open `$BASE/`; the React app should load and accept the API
  key in Settings.
- **D1:** `wrangler d1 execute social-auto-publisher-core --remote --command "SELECT name FROM sqlite_master WHERE type='table'"`.
- **R2:** upload media through the dashboard, then confirm the object in
  `social-auto-publisher-core-media`.
- **Queue:** `wrangler queues info social-publish-queue`; confirm one producer
  and one consumer bound to the Worker.
- **Cron:** Worker → Triggers should show `*/5 * * * *`.
- **OAuth:** connect each platform from **Social Accounts**; the callback
  should return with `?connected=<platform>`.
- **Publishing:** schedule a test post and confirm it reaches `published`
  without publishing to a real account unless you explicitly authorize it.

## 8. Troubleshooting

| Error | Meaning / fix |
|---|---|
| `403 No access to the specified resource` on `PUT /workers/scripts/...` | Token lacks **Workers Scripts: Edit**. Replace the token. |
| `403 No access` on `GET /workers/scripts/.../secrets` | Same: token lacks Worker script write/secret access. |
| D1 `code: 7403` / `Authentication error` | Token lacks **D1: Edit** |
| R2 `Authentication error` | Token lacks **Workers R2 Storage: Edit** |
| Queues `Authentication error` | Token lacks **Queues: Edit** |
| `Unauthorized to access requested resource` (`9109`) | Optional **Account Settings: Read** |

The `Cloudflare Diagnostics` workflow (`.github/workflows/cloudflare-diagnostics.yml`)
prints only non-secret metadata. Set `probe_worker=true` to test temporary
Worker upload/delete permission; the probe Worker is deleted in the same run.

## 9. Outstanding user configuration

- [x] Baseline pre-PR#1 Worker (`902ab618-e7f5-4b6c-96aa-c68cd8be546f`) and `0001_initial.sql` deployed.
- [ ] Merge the approval-gate/readiness PR to `main` and configure protected GitHub Environments `production-migrations` and `production-worker`.
- [ ] Run **Deploy to Cloudflare** (`skip_migrations=false`): approve Gate 1 (`0002` + `0003`), then separately approve Gate 2 (Worker deploy + secret sync + smoke test).
- [ ] Add OAuth credentials for the platforms you will use and register the callbacks listed below.
- [ ] Add at least one AI provider key.
- [ ] Connect accounts, select a Pinterest board, and run a controlled publish test (only after OAuth credentials are configured and you explicitly authorize publishing).
- [ ] Optionally deploy the browser bridge on a private host and enable it; it is disabled by default. See `docs/BROWSER_BRIDGE.md`.
- [ ] Meta/Pinterest app review if publishing to accounts you do not own.

Exact callbacks:

```
https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/x/callback
https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/facebook/callback
https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/pinterest/callback
```
