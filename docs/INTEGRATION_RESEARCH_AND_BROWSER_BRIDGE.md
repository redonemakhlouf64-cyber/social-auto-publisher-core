# Integration Research: Unified Publishing API and Secure Browser Bridge

Date: 2026-12-02

> **Implementation status:** the unified API, delivery tracking, media upload,
> dashboard views, and optional isolated browser bridge are implemented on
> `integration/research-and-secure-browser-bridge`. See
> [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) for exact verification
> and blockers. The sections below retain the original design rationale.

## Scope

This project already has a Cloudflare-native publishing core:
- Cloudflare Worker REST API under `/api/v1`
- D1 for accounts, posts, jobs and audit data
- R2 for media
- Queues + Cron for background publishing
- Adapter registry and official adapters for X, Facebook Pages and Pinterest

The integration goal is to keep that system as the source of truth and expose one consistent publishing contract. Do not introduce a second scheduler or a second account database.

## Reviewed repositories

| Repository | License / state | Useful ideas | Reuse decision |
|---|---|---|---|
| `freesurf-ecosystem/freesurf-post` | MIT; README says hosted Bundle.social integrations currently hold platform tokens | Single compose-and-publish API, shared scheduler, team/account separation, Cloudflare Worker + dashboard | Use architectural patterns; inspect direct adapters individually before any code reuse |
| `azeemkafridi/openpublish` | AGPL-3.0; archived 2026-09-14 | Per-platform content overrides, encrypted token storage, worker queue, retry/status handling, API docs | Do not copy source into this MIT project without an explicit licensing decision; independently implement compatible ideas |
| `apoorvdarshan/crossposter` | Archived 2026-08-25; mixed official and unofficial integrations | Isolated per-account browser profiles, local publishing bridge, explicit post-result verification, local agent HTTP API | Do not import cookie/session scraping or private API automation. Treat browser mode as a separate, opt-in local bridge only |

## Current implementation found in this repository

- `backend/src/adapters/x.ts`: official X API adapter using OAuth 1.0a.
- `backend/src/adapters/facebook.ts`: Meta OAuth + Graph API, Page-only publishing.
- `backend/src/adapters/pinterest.ts`: Pinterest OAuth 2.0 + API v5.
- `backend/src/adapters/registry.ts`: adapter registry.
- `backend/src/index.ts`: Worker HTTP, scheduled and Queue entry points.
- Existing REST routes are already versioned under `/api/v1`.

This means the immediate work is integration hardening and a consistent external API, not importing three competing application stacks.

## Target architecture

```
Dashboard / External clients
          |
          | HTTPS + Bearer API key
          v
Cloudflare Worker /api/v1
  - Auth, validation, rate limits
  - Unified post contract + per-platform overrides
  - Adapter registry (official API adapters)
  - Idempotency key + audit trail
          |
          +---- D1: accounts, drafts, jobs, delivery attempts
          +---- R2: media and public/signed media references
          +---- Cloudflare Queue + Cron: retries and scheduling
          |
          +---- X API
          +---- Meta Graph API (Facebook Pages)
          +---- Pinterest API v5

Optional, separate trusted local/hosted bridge:
  - Node service + isolated Playwright browser profiles
  - Explicit interactive sign-in by account owner
  - Never reads/imports the user's personal Chrome profile
  - No cookies/tokens sent to GitHub or committed to source
  - Calls a narrowly scoped authenticated Worker endpoint
  - Disabled by default; only enabled for providers/use-cases
    where the platform's terms permit the automation
```

## Unified API contract (target)

Keep existing routes backwards compatible. Add or normalize the following shape:

- `POST /api/v1/posts`: create one logical post with `text`, optional `media`, `platforms[]`, `scheduledAt`, and optional `platformOverrides`.
- `POST /api/v1/posts/:id/publish`: enqueue/publish immediately through the adapter registry.
- `POST /api/v1/posts/:id/schedule`: schedule via existing D1 + Queue/Cron flow.
- `GET /api/v1/posts/:id/deliveries`: per-platform status, remote ID/URL, retryability and sanitized error.
- `GET /api/v1/integrations`: configured provider capabilities and connection state; never return secrets or tokens.
- Require an idempotency key for externally initiated publish operations to prevent duplicate posts after timeouts.

The current API should be inspected before implementing these routes; do not duplicate endpoints that already exist.

## Browser session decision

Cloudflare Workers are not a persistent desktop browser host. Browser automation, if ever enabled, must run as a separate service on a device/VPS/container that supports Chromium. It must use a dedicated isolated profile created for this app and an explicit login flow, not copy browser cookies from the user's everyday Chrome profile.

The bridge must:
- expose no public unauthenticated browser-control endpoint;
- authenticate Worker-to-bridge calls with a rotatable service credential;
- encrypt profile/session data at rest and restrict filesystem permissions;
- redact credentials, cookies, authorization headers and page storage from logs;
- support manual re-authentication and session revocation;
- apply per-account concurrency limits and conservative rate limits;
- return a delivery result that distinguishes confirmed success, confirmed failure and uncertain outcome;
- never automatically retry an uncertain publish (to avoid duplicate posts);
- remain off by default and must not bypass CAPTCHAs, 2FA, anti-bot checks or platform restrictions.

Do not use unofficial browser publishing for Facebook Pages or other providers where it would violate platform terms. Prefer official OAuth adapters.

## Licensing and security guardrails

- Do not copy AGPL-3.0 files from openPublish into this MIT repository.
- FreeSurf Post is MIT, but any copied code must retain required copyright/license notices and be reviewed file-by-file.
- Crossposter browser-session code is not a basis for extracting a user's personal Chrome cookies.
- Never store platform tokens, browser profiles, cookies, app secrets or API keys in GitHub source, issues, logs or build artifacts.
- Keep all production credentials in Cloudflare Worker secrets; use GitHub Actions secrets only as a deployment source where the existing workflow requires them.

## Acceptance criteria for the next implementation phase

1. Existing `npm test`, typecheck, lint and frontend build remain green.
2. One logical post can target X, Facebook Pages and Pinterest with platform-specific validation.
3. Each target has an independent delivery state and sanitized error.
4. Idempotency prevents duplicate queue jobs and duplicate publish attempts.
5. Media references are validated and accessible to each provider before publishing.
6. Integration status endpoint exposes capability/configuration only, never credentials.
7. Browser bridge is a separate optional deployment and cannot affect official API publishing.
8. No real social post is published during tests; use mocked provider responses.
