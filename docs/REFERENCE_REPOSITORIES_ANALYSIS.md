# Reference Repository Analysis

Date: 2026-12-02

This document records the review of the three requested repositories and the
independent implementation choices made for `social-auto-publisher-core`. No
source code was copied from any reference repository.

## Summary

| Repository | License / state | Core stack | Useful patterns | Reuse decision |
|---|---|---|---|---|
| [freesurf-ecosystem/freesurf-post](https://github.com/freesurf-ecosystem/freesurf-post) | MIT | Cloudflare Worker, static dashboard, Supabase, hosted Bundle.social publishing | `platforms` array, `platformTargets`, `Promise.all` per-platform results, media pipeline, partial success | Architectural ideas only. Its hosted aggregator dependency is not suitable for a self-hosted official-API publisher. |
| [azeemkafridi/openpublish](https://github.com/azeemkafridi/openpublish) | AGPL-3.0; treat as reference-only | Next.js, PostgreSQL/Drizzle, worker jobs | Per-platform content JSON, per-platform status, job retries, channel token status, URL guard, semaphores | Do not copy or import source. Reimplemented compatible ideas independently under MIT. |
| [apoorvdarshan/crossposter](https://github.com/apoorvdarshan/crossposter) | MIT | Local Node app, Playwright/Python browser scripts, filesystem scheduler | Isolated persistent browser profiles, explicit sign-in, session checks, post-publish verification, uncertain-result handling | Architecture only. We did not copy browser publishing scripts or add personal-cookie import. |

## FreeSurf Post

### What it does well

- A single post request accepts multiple platforms and optional
  `platformTargets` (for example a Page ID or board ID).
- It executes platform deliveries concurrently and keeps a result per platform,
  so one failure does not erase another platform's success.
- Media references are separated from post text and resolved by a media
  pipeline before publishing.
- It has explicit per-platform rate-limit handling and user-facing partial
  failure messages.

### Relevant ideas adopted independently

- The unified `platforms` and `targets` request shape.
- Per-target delivery records and partial-success reporting.
- A clear separation between post content, media IDs, and platform overrides.
- Platform-specific validation before enqueueing.

### Dependencies and constraints

- Publishing is documented as depending on **Bundle.social** hosted
  integrations and Supabase. That does not meet this project's requirement for
  self-hosted official API publishing, so its publishing dependency was not
  imported.
- Its Cloudflare Worker + static dashboard shape is useful as an architectural
  comparison, but this repository already had its own Worker/D1/R2/Queue core.

## OpenPublish

### What it does well

- `posts.platformContent` stores a per-platform override JSON object.
- Each platform target has an independent status and error state.
- Background workers implement retries, token refresh, and a per-platform
  semaphore to avoid stampedes.
- Channel token state is tracked explicitly (valid, expiring, revoked).
- A server-side URL guard exists for externally supplied URLs.

### License decision

OpenPublish is **AGPL-3.0**. It is useful as an architectural reference, but its
source was not copied, translated, or vendored into this MIT repository. Any
future direct reuse would require an explicit licensing decision and a separate
legal review.

### Relevant ideas adopted independently

- `posts.platform_overrides` JSON for per-platform text/title/description/link/
  board values.
- Independent target status plus append-only `delivery_attempts` history.
- Deterministic job idempotency keys and database-backed duplicate prevention.
- A conservative `uncertain` result for requests that may have reached the
  platform but received no response.
- URL validation and rejection of remote media URLs in the API (media must be
  uploaded to R2 first) to avoid SSRF.

## Crossposter

### What it does well

- Uses a **per-profile persistent browser user-data directory** instead of the
  user's personal Chrome profile.
- Explicit interactive sign-in, then headless reuse of the isolated profile.
- Session presence checks before a browser operation.
- Post-publish verification and an explicit warning not to retry outcomes that
  may already have been accepted.
- Local execution keeps browser data on the operator's machine.

### Important restrictions

- Crossposter performs browser publishing for some platforms. This project does
  **not** use browser automation to replace available official APIs.
- We did not copy its browser scripts, cookie extraction code, Chrome profile
  reading, or any personal session data.
- Browser automation can violate platform terms if used to bypass developer
  requirements, CAPTCHA, 2FA, anti-bot controls, or rate limits. Those actions
  are explicitly out of scope.

### Relevant ideas adopted independently

- A separate optional service, not a browser inside the Worker.
- Dedicated isolated Chromium profiles under a restricted data directory.
- Explicit reauthentication and profile deletion.
- Session-check and published-URL verification jobs only.
- A bridge that can be offline without affecting official API publishing.
- HMAC service authentication, replay protection, URL allow-lists, and no raw
  cookie exposure.

## What already existed in this project

Before this change:

- Cloudflare Worker + versioned `/api/v1` router.
- D1 schema for accounts, posts, targets, jobs, logs, media, settings, users,
  API keys, and audit events.
- Official X OAuth 1.0a/API v2, Facebook Pages Graph API, and Pinterest API v5
  adapters.
- Encrypted token storage, OAuth state verification, token refresh for
  Pinterest, queue consumer, cron scheduler, retries, DLQ, and adapter tests.
- React dashboard with overview, AI studio, calendar, accounts, queue,
  analytics, and settings.

## Gaps found and addressed on the implementation branch

| Gap | Resolution |
|---|---|
| Post creation could not resolve a `platforms` list or multiple deliveries in one request | Added unified normalisation with `platforms`/`targets`, connected-account resolution, and per-platform overrides |
| No per-platform delivery inspection | Added `GET /posts/:id/deliveries`, recent-delivery feed, attempt history |
| No append-only attempt history | Added `delivery_attempts` migration and writes from the scheduler |
| Job duplication possible on repeated publish/schedule calls | Added deterministic per-target idempotency keys and database deduplication |
| Timeout after a request could be retried and create a duplicate public post | Added `uncertain` delivery state, DLQ, and explicit `confirmUncertain` retry |
| No media upload route | Added authenticated multipart upload, R2 storage, listing/deletion, and an unguessable media content route |
| No integrations status endpoint | Added `/integrations` and per-platform configuration/capability reporting |
| No browser bridge | Added an optional separate Node/Playwright bridge with signed requests, isolated profiles, and session checks |
| No browser bridge dashboard | Added status/profile/job controls clearly marked optional |
| Dashboard had no unified composer or delivery monitor | Added both, plus API documentation page |
| Remote media URL could enable SSRF | The API rejects media URLs and requires an uploaded media ID |

## Remaining differences and limitations

- No live OAuth app credentials are configured in the current environment, so
  account connection and real publishing cannot be verified here.
- The browser bridge is implemented and unit-tested for auth/isolation/storage,
  but Playwright/Chromium execution is not production-verified in this
  environment. It is disabled by default.
- Pinterest/Meta app review and platform approval remain external requirements.
- The bridge intentionally supports only session verification and URL
  verification; it does not publish through private/browser endpoints.
