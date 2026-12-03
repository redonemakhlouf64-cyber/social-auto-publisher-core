# social-auto-publisher-core

Centralized, AI-powered social media publishing platform. Generate, edit, approve, schedule, publish, and monitor content across **X / Twitter**, **Facebook Pages**, and **Pinterest** from one dashboard and one REST API — self-hosted on **Cloudflare Workers + D1 + R2 + Queues**.

> **Status:** Unified publishing, per-platform deliveries, media upload, integrations status, delivery monitor, and an optional isolated browser bridge are implemented on the `integration/research-and-secure-browser-bridge` branch. They are not merged or deployed yet. See [Deployment status](#deployment-status) and [docs/IMPLEMENTATION_STATUS.md](./docs/IMPLEMENTATION_STATUS.md).

## Supported networks (official APIs only)

| Platform | Auth | Publish text | Publish images | Publish links | Scheduling | Status |
|----------|------|--------------|----------------|---------------|------------|--------|
| X / Twitter | OAuth 1.0a (user context) | ✅ | ✅ (up to 4 images) | ✅ | ✅ | Implemented |
| Facebook Pages | Meta Graph API OAuth 2.0 | ✅ | ✅ (single image) | ✅ | ✅ | Implemented |
| Pinterest | Pinterest OAuth 2.0 | ✅ (pin description) | ✅ (pin image) | ✅ (destination URL) | ✅ | Implemented |

No browser-login simulation. No aggregator middleman. You bring your own developer credentials.

## Architecture

```
┌─────────────┐      HTTPS         ┌──────────────────────────┐
│ Dashboard   │◄───────────────────►│ Cloudflare Worker (API)  │
│ (React)     │      (REST /api/v1)│  • Auth & sessions       │
└─────────────┘                    │  • REST API (versioned)  │
                                   │  • AI engine             │
                                   │  • Scheduler + cron      │
                                   └──────────┬───────────────┘
                                              │ D1 / R2 / Queues
                          optional separate service
                          ┌──────────────────▼──────────────────┐
                          │ Node + Playwright browser bridge    │
                          │ isolated profiles · session checks  │
                          │ disabled by default · HMAC-signed   │
                          └─────────────────────────────────────┘
                                  ┌───────────▼───────────────┐
                                  │  D1 (posts, accounts,     │
                                  │   jobs, logs, settings)   │
                                  │  R2 (media)               │
                                  │  Queues (publish jobs)    │
                                  └───────────┬───────────────┘
                                              │ official APIs
                                  ┌───────────▼───────────────┐
                                  │  X · Facebook · Pinterest │
                                  └───────────────────────────┘
```

- **Backend:** Cloudflare Workers, TypeScript, REST API, modular service architecture.
- **Database:** Cloudflare D1 (SQLite-compatible), migrations, persistent records.
- **Media:** Cloudflare R2 (images, uploads, generated media, metadata).
- **Background:** Cloudflare Queues + Cron Triggers, retry with exponential backoff, idempotent publishing.
- **Frontend:** React + TypeScript, responsive dashboard, English + Arabic (RTL).

## Reference repository research

The requested references were reviewed directly and recorded in
[docs/REFERENCE_REPOSITORIES_ANALYSIS.md](./docs/REFERENCE_REPOSITORIES_ANALYSIS.md):

- **FreeSurf Post** (MIT): multi-platform request shape, per-platform results,
  partial success, media pipeline. Its hosted Bundle.social publishing
  dependency was not imported.
- **OpenPublish** (AGPL-3.0): per-platform content JSON, independent delivery
  status, retries, token state, URL guard. Treated as reference-only; no AGPL
  source was copied into this MIT project.
- **Crossposter** (MIT): isolated persistent browser profiles, explicit sign-in,
  session checks and verification. No personal Chrome cookies or browser
  publishing scripts were copied.

The unified engine, delivery tracking, and bridge were implemented independently
with tests. Browser automation is limited to optional session/URL verification;
official APIs remain the publishing path.

## Getting started

### Prerequisites
- Node.js ≥ 20
- A Cloudflare account (Workers, D1, R2, Queues, Cron Triggers)
- Developer apps for the networks you want: X Developer Portal, Meta for Developers, Pinterest Developers
- At least one AI provider key (OpenAI, Anthropic, or Gemini) — generation fails loudly if none configured

### Install

```bash
git clone https://github.com/redonemakhlouf64-cyber/social-auto-publisher-core.git
cd social-auto-publisher-core
npm run setup
```

### Configure

Copy the environment template and fill in your values:

```bash
cp .env.example .env
# edit .env with your API keys and OAuth credentials
```

Never commit real secrets. `.env` is gitignored. In production, set secrets via `wrangler secret put <NAME>` or GitHub repository secrets.

### Infrastructure (Cloudflare)

```bash
# Create D1 database
wrangler d1 create social-auto-publisher-core
# Copy the returned database_id into wrangler.toml [[d1_databases]].database_id

# Create R2 bucket
wrangler r2 bucket create social-auto-publisher-core-media

# Create publish queue
wrangler queue create social-publish-queue

# Apply migrations
wrangler d1 migrations apply social-auto-publisher-core --local   # local
wrangler d1 migrations apply social-auto-publisher-core --remote   # production

# Set secrets
wrangler secret put TWITTER_CONSUMER_KEY
wrangler secret put TWITTER_CONSUMER_SECRET
wrangler secret put FACEBOOK_APP_ID
wrangler secret put FACEBOOK_APP_SECRET
wrangler secret put PINTEREST_APP_ID
wrangler secret put PINTEREST_APP_SECRET
wrangler secret put OPENAI_API_KEY          # or ANTHROPIC_API_KEY / GEMINI_API_KEY
wrangler secret put SAP_API_KEY
wrangler secret put ENCRYPTION_KEY
wrangler secret put CRON_SECRET
```

> **Platform note:** `wrangler` (`workerd`) does not support Android arm64, so `wrangler dev`/`deploy` cannot run in this development environment. Run wrangler commands on a Linux/macOS/Windows machine, or via GitHub Actions (`.github/workflows/deploy.yml`) which runs on Linux runners.

### Develop

```bash
# Backend (requires wrangler; not available on Android arm64)
cd backend && npx wrangler dev --port 8788

# Frontend
cd frontend && npx vite dev --port 5173
```

### Test

```bash
npm test            # backend + frontend test suites
npm run typecheck   # TypeScript across both trees
npm run lint        # ESLint across both trees
```

## REST API (versioned)

Base path: `/api/v1`

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/v1/ai/generate` | Generate post ideas/captions |
| POST | `/api/v1/ai/rewrite` | Rewrite existing content |
| POST | `/api/v1/ai/image-prompt` | Generate an image prompt |
| GET | `/api/v1/accounts` | List connected social accounts |
| POST | `/api/v1/accounts/connect` | Start OAuth connection for a platform |
| GET | `/api/v1/auth/:platform/callback` | OAuth callback |
| DELETE | `/api/v1/accounts/:id` | Disconnect an account |
| POST | `/api/v1/media` | Upload an image to R2 (multipart) |
| GET | `/api/v1/media` | List uploaded media |
| POST | `/api/v1/posts` | Create a unified draft/scheduled post |
| GET | `/api/v1/posts` | List posts |
| GET | `/api/v1/posts/:id/deliveries` | Per-platform delivery status and attempts |
| POST | `/api/v1/posts/:id/publish` | Publish immediately |
| POST | `/api/v1/posts/:id/schedule` | Schedule for later |
| POST | `/api/v1/posts/:id/cancel` | Cancel pending deliveries |
| POST | `/api/v1/publish` | Create + publish in one call |
| GET | `/api/v1/integrations` | Platform configuration/status |
| GET | `/api/v1/accounts/:id/boards` | Pinterest board selection |
| GET | `/api/v1/calendar` | Publishing calendar |
| GET | `/api/v1/queue` | Publish queue status |
| GET | `/api/v1/analytics` | Engagement metrics |
| GET | `/api/v1/browser/status` | Optional browser bridge status |
| GET | `/api/v1/health` | Health check |

All write endpoints require authentication. Dashboard users sign in with the owner email/password and receive a revocable HttpOnly session cookie; API clients may continue using `Authorization: Bearer <SAP_API_KEY>`. Cookie-authenticated writes require the CSRF header. Secret tokens are never returned in API responses. First-run setup, credential readiness, and live-publish approval steps are in [docs/PHASE3_ACTIVATION.md](./docs/PHASE3_ACTIVATION.md). Full request/response examples are in [docs/API.md](./docs/API.md).

## Security

- Secure OAuth flows with state validation and PKCE where applicable.
- OAuth tokens and credentials encrypted at rest in D1 (AES-256-GCM, key from `ENCRYPTION_KEY`).
- Token expiration handling and refresh.
- Secrets managed through Cloudflare secrets (`wrangler secret put`), never in code or frontend.
- API key authentication, input validation, request rate limiting.
- Audit logs for publishing actions.
- Secure error handling (no stack traces or secrets leaked).

See [SECURITY.md](./SECURITY.md) for the full policy and how to report vulnerabilities.

## Dashboard

Sections: Overview, Composer (multi-platform, overrides, media upload, schedule/publish), Content Studio (AI), Publishing Calendar, Social Accounts (Pinterest board selection), Delivery Monitor, Publishing Queue, Browser Bridge (optional), Analytics, API Docs, Settings.

Locales: English (default), Arabic (RTL), French, German.

## Deployment status

- Public URL: **https://social-auto-publisher-core.makhloufmohssine43.workers.dev**
- GitHub repository: ✅ `https://github.com/redonemakhlouf64-cyber/social-auto-publisher-core` (`main`)
- Deployment: ✅ manual **Deploy to Cloudflare** workflow is green (Worker, assets, D1 migrations, runtime secret sync, health check).
- Backend checks: ✅ typecheck, lint, 71/71 local tests pass (63 original + 8 new unified publishing).
- Frontend checks: ✅ typecheck, lint, 11/11 tests, production build pass locally.
- Browser bridge checks: ✅ 6/6 Node tests pass (HMAC/replay, URL allow-list, profile isolation, restart recovery).
- Dashboard: ✅ production shell from `main` verified. New Composer/Delivery Monitor/Browser Bridge/API Docs views are implemented on the branch and pass local typecheck/lint/build; they are **not deployed**.
- API: ✅ `/api/v1/health`, auth (401 without key, 200 with key), accounts, calendar, posts, queue, analytics, and AI provider status verified against production.
- Database: ✅ remote D1 has `0001_initial.sql`. Migration `0002_unified_publishing.sql` is created and validated against a local SQLite copy; it is **not applied remotely**.
- Deployment: ⏸ Not run for this branch. `main` remains the last deployed revision; deploy requires explicit authorization.
- R2: ✅ write → read → delete probe succeeds against `social-auto-publisher-core-media`.
- Queue: ✅ `social-publish-queue` has the Worker as both producer and consumer.
- Cron: ✅ `*/5 * * * *` trigger installed and observed running with no errors.
- Runtime secrets: ✅ `APP_URL`, `SAP_API_KEY`, `ENCRYPTION_KEY` present in the Worker.
- Token handling: ✅ account tokens are encrypted at rest and decrypted at the adapter boundary; OAuth state is verified for Facebook/Pinterest; X OAuth 1.0a request tokens are persisted instead of kept in memory.
- X / Facebook / Pinterest: adapters, scopes, token storage and publishing paths implemented and unit-tested. **No live account is connected** because no developer-app credentials are configured yet.
- AI: ✅ provider abstraction and error handling implemented. **No provider key is configured**, so generation returns HTTP 503 `AI_PROVIDER_NOT_CONFIGURED` instead of faking output.

## Deployment

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the complete runbook: Cloudflare API
token, GitHub Secrets, Worker runtime secrets, OAuth callback URLs, remote D1
migrations, and post-deploy verification.

## Remaining user actions

1. **OAuth apps and credentials:** create X, Meta (Facebook Pages) and Pinterest developer apps, then add `TWITTER_CONSUMER_KEY/SECRET`, `FACEBOOK_APP_ID/SECRET`, `PINTEREST_APP_ID/SECRET` as GitHub Secrets. Register these exact callbacks:
   - `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/x/callback`
   - `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/facebook/callback`
   - `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/pinterest/callback`
   Then run **Deploy to Cloudflare** to sync the new secrets and use **Social Accounts → Connect**.
2. **AI provider key:** add one of `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY` as a GitHub Secret and redeploy. Until then `/api/v1/ai/*` returns a clear `AI_PROVIDER_NOT_CONFIGURED` error.
3. **Meta/Pinterest app review:** some Pages/Pinterest permissions require review before publishing to accounts other than your own.
4. **Media upload:** implemented on the branch with R2 storage and Composer UI. Production verification requires a deployment.
5. **Optional browser bridge:** run the separate service only if session verification is genuinely needed; see [docs/BROWSER_BRIDGE.md](./docs/BROWSER_BRIDGE.md). It is disabled by default.
6. **wrangler on Android arm64:** `workerd` is not compiled for Android arm64, so deploy through GitHub Actions Linux runners.

## Exact next steps for connecting social accounts

1. Create a `.env` from `.env.example` and set your `SAP_API_KEY`, `ENCRYPTION_KEY`, `APP_URL`.
2. Register OAuth apps:
   - **X:** X Developer Portal → Project & App → User auth settings → Callback URL `${APP_URL}/api/v1/auth/x/callback`. Enable "Read and write" user auth.
   - **Facebook Pages:** Meta for Developers → App → Facebook Login → Add `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` → Callback `${APP_URL}/api/v1/auth/facebook/callback`.
   - **Pinterest:** Pinterest Developers → App → Add scopes `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read` → Callback `${APP_URL}/api/v1/auth/pinterest/callback`.
3. Set the corresponding secrets via `wrangler secret put`.
4. Deploy the Worker, apply D1 migrations, open the dashboard, and connect accounts under Social Accounts.
5. Configure an AI provider key under Settings, then generate and schedule content.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
