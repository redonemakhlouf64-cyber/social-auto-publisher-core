# social-auto-publisher-core

Centralized, AI-powered social media publishing platform. Generate, edit, approve, schedule, publish, and monitor content across **X / Twitter**, **Facebook Pages**, and **Pinterest** from one dashboard and one REST API — self-hosted on **Cloudflare Workers + D1 + R2 + Queues**.

> **Status:** Under active development. Core adapters, AI engine, scheduling, REST API, dashboard, tests, and CI/CD are implemented. See [Deployment status](#deployment-status) and [Remaining blockers](#remaining-blockers).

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

## Repository research & code reuse

Before writing code, I investigated mature open-source social publishers:

- **social0-oss** (`Abhishek-B-R/social0-oss`) — Cloudflare-native, TypeScript/React, supports X (OAuth 1.0a), Facebook Pages (Meta OAuth), Pinterest (OAuth). AGPL-3.0.
- **letmepost.dev** (`letmepost/letmepost.dev`) — Apache 2.0, idempotent publishing, transparent errors, X / Facebook Pages / Pinterest.
- **chentaymane/Postly** — AGPL-3.0, Vercel + Neon (not Cloudflare).
- **trypostit/trypost** — AGPL-3.0, PHP/Laravel + Vue (not Cloudflare).

**Decision:** This project is written from scratch under the **MIT** license. Architectural ideas (platform registry, adapter interface, idempotent jobs, presign→upload media flow) were inspired by the references above; no AGPL-licensed source was copied, to keep this project permissively licensed and safe for commercial self-hosting.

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
| POST | `/api/v1/posts` | Create a post (draft) |
| GET | `/api/v1/posts` | List posts |
| GET | `/api/v1/posts/:id` | Get a post |
| PATCH | `/api/v1/posts/:id` | Update a post |
| DELETE | `/api/v1/posts/:id` | Delete a post |
| POST | `/api/v1/posts/:id/publish` | Publish immediately |
| POST | `/api/v1/posts/:id/schedule` | Schedule for later |
| GET | `/api/v1/calendar` | Publishing calendar |
| GET | `/api/v1/queue` | Publish queue status |
| GET | `/api/v1/analytics` | Engagement metrics |
| GET | `/api/v1/health` | Health check |

All write endpoints require authentication (`Authorization: Bearer <SAP_API_KEY>` or session cookie). Secret tokens are never returned in API responses.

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

Sections: Overview, Content Studio (AI generator, editor, image preview, hashtags, per-platform previews), Publishing Calendar (daily/weekly/monthly), Social Accounts, Publishing Queue, Analytics, Settings.

Locales: English (default), Arabic (RTL), French, German.

## Deployment status

- GitHub repository: ✅ `https://github.com/redonemakhlouf64-cyber/social-auto-publisher-core` (pushed, `main` branch)
- Code committed & organized: ✅
- Backend checks: ✅ typecheck, lint, 36/36 tests passing in CI
- Frontend checks: ✅ typecheck, lint, 6/6 tests, production build passing in CI
- Database migrations: ✅ applied to remote D1 (`0001_initial.sql`, 11 tables / 12 indexes, recorded in `d1_migrations`). The initial migration had a SQLite syntax bug (`DEFAULT datetime('now')`) that is now fixed.
- Cloudflare resources: ✅ D1 `social-auto-publisher-core`, R2 `social-auto-publisher-core-media`, Queue `social-publish-queue` exist (verified read-only via API)
- Cloudflare configuration: ✅ `wrangler.toml` (D1, R2, Queues, Cron, assets binding)
- API documentation: ✅ (this README + inline OpenAPI-style docs)
- Tests: ✅ written (vitest, mock adapters)
- X adapter: ✅ implemented
- Facebook Pages adapter: ✅ implemented
- Pinterest adapter: ✅ implemented
- AI integration: ✅ implemented
- Scheduling: ✅ implemented
- Security: ✅ implemented (encryption, OAuth state, auth, rate limiting, audit logs)
- Deployment verified: ⏳ not yet — CI is green and both Cloudflare GitHub secrets are configured, but the API token is **read-only** (Worker upload returns `403`). No Worker or public URL exists. Follow [DEPLOYMENT.md](./DEPLOYMENT.md) to replace the token with one that has Workers/D1/R2/Queues **Edit** permissions.

## Deployment

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the complete runbook: Cloudflare API
token, GitHub Secrets, Worker runtime secrets, OAuth callback URLs, remote D1
migrations, and post-deploy verification.

## Remaining blockers

1. **Cloudflare API token is read-only (hard blocker):** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` exist, but the token can only read. Worker upload/delete and the Worker secrets endpoint return `403 No access to the specified resource`. Replace the token with one that has **Workers Scripts: Edit**, **D1: Edit**, **Workers R2 Storage: Edit**, and **Queues: Edit** (see [DEPLOYMENT.md](./DEPLOYMENT.md)). No Worker or public URL exists until this is done.
2. **wrangler on Android arm64:** `workerd` is not compiled for Android arm64, so `wrangler dev`/`deploy` cannot run locally. Deploy through GitHub Actions Linux runners.
3. **OAuth credentials:** You must create your own X, Meta (Facebook Pages), and Pinterest developer apps and set `TWITTER_CONSUMER_KEY/SECRET`, `FACEBOOK_APP_ID/SECRET`, `PINTEREST_APP_ID/SECRET` as GitHub Secrets (the deploy workflow syncs them to the Worker), plus callback URLs.
4. **AI provider key:** Set at least one of `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` as a GitHub Secret. Without one, `/api/v1/ai/*` returns a clear "no provider configured" error rather than faking generation.
5. **Meta/Pinterest app review:** Some Facebook Pages and Pinterest permissions require app review before publishing to accounts other than your own. Adapters handle permission errors and expired tokens gracefully.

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
