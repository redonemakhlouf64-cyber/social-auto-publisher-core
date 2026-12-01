# Deployment runbook

This document covers everything needed to take `social-auto-publisher-core`
from the verified CI state to a live Cloudflare deployment.

> **Current state (commit `596258a`):** CI is green. The GitHub Actions secrets
> `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are **not configured**, so
> no deployment has been performed and no Worker URL exists yet.

Never paste credentials into chat or commit them. Use GitHub Secrets for CI and
`wrangler secret put` (or the Cloudflare dashboard) for Worker runtime secrets.

---

## 1. Create a scoped Cloudflare API token

1. Open <https://dash.cloudflare.com/profile/api-tokens>.
2. **Create Token** → use the **Edit Cloudflare Workers** template, or create a
   custom token with these account permissions:
   - Workers Scripts: **Edit**
   - D1: **Edit** (needed to apply migrations)
   - Queues: **Edit**
   - Workers R2 Storage: **Edit**
3. Scope it to your account (and the custom domain zone if you use one).
4. Copy the token **once** — it cannot be shown again.

## 2. Find your Account ID

Open <https://dash.cloudflare.com> → **Workers & Pages**. The **Account ID** is
shown in the right-hand sidebar (also visible in any zone's overview URL).

## 3. Add the GitHub Actions secrets

Repository → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**:

| Secret name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | token from step 1 |
| `CLOUDFLARE_ACCOUNT_ID` | account ID from step 2 |

If the `production` environment has its own secret scope, add the same two
secrets under **Settings → Environments → production → Environment secrets**.

The deploy workflow (`deploy.yml`) validates both are present and fails fast
without printing them.

## 4. Create the Worker runtime secrets

These are read by the Worker at runtime. They are **not** the Cloudflare API
token. The Worker must already exist before `wrangler secret put` works, so do
the first deploy in step 6 first, then come back here. Set them from a machine
with Wrangler access (or via the Cloudflare dashboard → Worker → Settings →
Variables and Secrets):

```bash
# Required
openssl rand -hex 32 | wrangler secret put SAP_API_KEY
openssl rand -hex 32 | wrangler secret put ENCRYPTION_KEY
# APP_URL is known after the first deploy (see step 6)
wrangler secret put APP_URL

# Optional but recommended
wrangler secret put CRON_SECRET
```

| Variable | Purpose | Notes |
|---|---|---|
| `SAP_API_KEY` | Bearer token for `/api/v1` writes | generate with `openssl rand -hex 32`; enter in dashboard Settings |
| `ENCRYPTION_KEY` | AES-GCM key for OAuth tokens at rest | 64 hex chars; **never rotate without reconnecting accounts** |
| `APP_URL` | Base URL used to build OAuth callbacks | e.g. `https://social-auto-publisher-core.<subdomain>.workers.dev` or your custom domain; no trailing slash |
| `DEFAULT_AI_PROVIDER` | `openai` \| `anthropic` \| `gemini` | optional; defaults to `openai` |
| `DEFAULT_AI_MODEL` | provider model id | optional |

### OAuth credentials (set only for platforms you will use)

```bash
wrangler secret put TWITTER_CONSUMER_KEY
wrangler secret put TWITTER_CONSUMER_SECRET
wrangler secret put FACEBOOK_APP_ID
wrangler secret put FACEBOOK_APP_SECRET
wrangler secret put PINTEREST_APP_ID
wrangler secret put PINTEREST_APP_SECRET
```

### AI provider (at least one)

```bash
wrangler secret put OPENAI_API_KEY
# or
wrangler secret put ANTHROPIC_API_KEY
# or
wrangler secret put GEMINI_API_KEY
```

Without a provider key, AI endpoints return a clear "provider not configured"
error — they never fake generation.

## 5. Register OAuth callback URLs

`APP_URL` is the single source of truth. The adapters build callbacks as
`${APP_URL}/api/v1/auth/<platform>/callback`, so the URLs below must match
**exactly** (scheme, host, path, no trailing slash).

Assuming `APP_URL=https://social-auto-publisher-core.<subdomain>.workers.dev`:

| Platform | Callback URL | Permissions / scopes |
|---|---|---|
| X / Twitter | `https://social-auto-publisher-core.<subdomain>.workers.dev/api/v1/auth/x/callback` | OAuth 1.0a user context, **Read and write** |
| Facebook Page | `https://social-auto-publisher-core.<subdomain>.workers.dev/api/v1/auth/facebook/callback` | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` |
| Pinterest | `https://social-auto-publisher-core.<subdomain>.workers.dev/api/v1/auth/pinterest/callback` | `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read` |

- X Developer Portal → your Project/App → **User authentication settings** →
  callback URL, and set app permissions to **Read and write**.
- Meta for Developers → your App → **Facebook Login** → Valid OAuth Redirect
  URIs. Some permissions require App Review before publishing to pages you do
  not own.
- Pinterest Developers → your App → Redirect URIs.

If you use a custom domain, set `APP_URL` to that domain and register the same
paths there.

## 6. First deploy (chicken-and-egg for `APP_URL`)

1. Run the deploy once **without** `APP_URL` to obtain the `workers.dev` URL:
   - GitHub → **Actions** → **Deploy to Cloudflare** → **Run workflow**, or
   - `gh workflow run deploy.yml`
2. The workflow applies pending D1 migrations, deploys the Worker and the built
   dashboard, then prints the deployed URL and smoke-tests `/api/v1/health`.
3. Copy the URL from the run summary, then set the runtime secrets from step 4,
   including `APP_URL` = that URL (workers.dev URL or your custom domain).
   `wrangler secret put` updates the running Worker immediately; a redeploy is
   not required, though re-running the workflow is harmless.
4. Register the OAuth callbacks from step 5.

Alternatively, attach a custom domain to the Worker first and set `APP_URL` to
it before the first deploy.

## 7. D1 migrations

The deploy workflow runs:

```bash
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
```

This is idempotent: Wrangler tracks applied migrations in `d1_migrations` and
only applies pending files. To inspect status without changing anything:

```bash
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

Repository: `social-auto-publisher-core` (`26e76cd2-a075-4867-a66e-69aa0afcdd43`).

## 8. Verify the deployment

Replace `BASE` with the deployed URL and export the API key locally (never
commit it):

```bash
export BASE="https://social-auto-publisher-core.<subdomain>.workers.dev"
export SAP_API_KEY="the value you generated"

curl -fsS "$BASE/api/v1/health"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/queue"
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/analytics"
```

Then verify manually:

- **Dashboard:** open `$BASE/` — the React app should load and the API key should
  be accepted in Settings.
- **D1:** `wrangler d1 execute social-auto-publisher-core --remote --command "SELECT name FROM sqlite_master WHERE type='table'"`
  should list `posts`, `social_accounts`, `post_platform_targets`, `publish_jobs`,
  `publish_logs`, `media`, `api_keys`, `settings`, `audit_logs`.
- **R2:** upload an image through the media/API flow, then confirm the object
  exists with `wrangler r2 object get social-auto-publisher-core-media <key> --remote`.
- **Queue:** `wrangler queues info social-publish-queue` (or the dashboard) and
  confirm `PUBLISH_QUEUE` producer/consumer are bound.
- **Cron:** Worker → Triggers should show `*/5 * * * *`; check Worker logs for
  `Cron: N due publishing jobs` every five minutes.
- **OAuth:** connect each platform from **Social Accounts** and confirm the
  callback redirects back with `?connected=<platform>`.
- **Publishing:** create and schedule a test post, wait for the cron/queue
  cycle, and confirm the target becomes `published` in **Analytics/Queue**.

## Troubleshooting deployment errors

The deploy workflow now checks service scopes before doing anything. If it
fails during the preflight, edit the API token in the Cloudflare dashboard and
add the missing account permissions.

| Error | Missing permission |
|---|---|
| `A request to the Cloudflare API (/accounts/***/d1/database/...) failed` with `code: 7403` | **D1: Edit** |
| `Authentication error` when listing D1 databases | **D1: Edit** (or Read) |
| `Authentication error` when listing R2 buckets | **Workers R2 Storage: Edit** |
| `Authentication error` when listing queues | **Queues: Edit** |
| `Unauthorized to access requested resource` (`code: 9109`) when reading the account | **Account Settings: Read** (optional for deploy, useful for diagnostics) |

After updating the token, update the `CLOUDFLARE_API_TOKEN` GitHub secret and
re-run **Deploy to Cloudflare**. The token value is never printed by the
workflow or the diagnostics workflow.

## 9. Current outstanding items

- [ ] Add `CLOUDFLARE_API_TOKEN` to GitHub Actions secrets.
- [ ] Add `CLOUDFLARE_ACCOUNT_ID` to GitHub Actions secrets.
- [ ] Add the Worker runtime secrets from step 4.
- [ ] Run the deploy workflow and record the URL.
- [ ] Set `APP_URL` and redeploy.
- [ ] Create X / Meta / Pinterest developer apps and register callbacks.
- [ ] Add at least one AI provider key.
- [ ] Complete the verification checklist in step 8.
