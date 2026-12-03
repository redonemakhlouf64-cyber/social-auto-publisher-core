# Deployment runbook

This document covers everything needed to take `social-auto-publisher-core`
from the verified CI state to a live Cloudflare deployment.

> **Current state:**
> - **Live URL (main baseline):** https://social-auto-publisher-core.makhloufmohssine43.workers.dev
> - The unified publishing work is on `integration/research-and-secure-browser-bridge` and is **not deployed**.
> - CI baseline is green; local branch checks: 71 backend tests, 11 frontend tests, 6 bridge tests.
> - `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured and have
>   the write permissions needed for Workers, D1, R2 and Queues. The
>   diagnostics workflow passed Worker upload/delete and R2 object probes.
> - Remote D1 has 11 tables, 12 indexes, the owner seed, and
>   `0001_initial.sql` recorded in `d1_migrations`.
> - R2 bucket `social-auto-publisher-core-media` exists and passed a
>   write/read/delete probe.
> - Queue `social-publish-queue` has the Worker as producer and consumer.
> - The Worker, dashboard assets, runtime secrets and cron trigger
>   (`*/5 * * * *`) are deployed; the health check is green.
> - `SAP_API_KEY` and `ENCRYPTION_KEY` GitHub Secrets are set, and
>   `APP_URL` is set to the live URL.
> - Remaining work is third-party configuration: OAuth apps, an AI provider
>   key, and account authorization. No social account is connected yet.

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

## 4. Deploy

GitHub → **Actions** → **Deploy to Cloudflare** → **Run workflow**, or:

```bash
gh workflow run deploy.yml
```

The workflow:

1. Verifies credentials, then verifies D1 / R2 / Queues / Workers scopes.
2. Runs backend and frontend checks and builds the dashboard.
3. Applies pending D1 migrations (idempotent). Migration `0002_unified_publishing.sql` adds overrides, attempt history, idempotency keys, uncertain state, and browser metadata tables.
4. Deploys the Worker and assets and captures the `workers.dev` URL.
5. Syncs Worker runtime secrets from GitHub Secrets.
6. Sets `APP_URL` to the deployed URL unless an `APP_URL` secret is set.
7. Smoke-tests `/api/v1/health` with retries.

Advanced inputs (only when managing infrastructure out-of-band):

- `skip_migrations=true` — skip the remote D1 migration step.
- `workers_only=true` — only verify Workers scope (skip D1/R2/Queues checks).

## 5. D1 migrations

The remote database already has `0001_initial.sql` applied and recorded in
`d1_migrations`. Migration `0002_unified_publishing.sql` is additive and must be
applied before deploying this branch. The workflow runs:

```bash
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
```

This is idempotent and only applies pending files. Existing posts, accounts,
jobs, and tokens are preserved; the migration only adds columns/tables. Inspect
status with:

```bash
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

Database: `social-auto-publisher-core` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`).

> The initial migration previously failed because SQLite/D1 requires
> `DEFAULT (datetime('now'))` (parenthesized) instead of
> `DEFAULT datetime('now')`. This is fixed in `0001_initial.sql`.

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

For a repeatable authenticated check that does not publish, run the
**Production Smoke** workflow with `confirm=RUN_PRODUCTION_SMOKE`. It uses the
existing `SAP_API_KEY` secret without printing it, creates and deletes one
draft and one image, verifies the destination guards, calendar, queue, DLQ,
delivery history and analytics, and never schedules or publishes content.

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

- [x] Deploy the Worker and dashboard; health check and authenticated endpoints pass.
- [x] Apply D1 migrations; verify R2, queue producer/consumer and cron.
- [ ] Review/merge the Phase 3 PR and run **Deploy to Cloudflare** through both protected gates; Gate 1 applies/verifies `0004_admin_auth.sql`.
- [ ] Open the dashboard and complete first-run owner password setup using the existing `SAP_API_KEY` (see `docs/PHASE3_ACTIVATION.md`).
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
