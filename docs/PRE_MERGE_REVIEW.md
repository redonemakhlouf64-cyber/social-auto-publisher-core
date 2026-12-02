# Pre-Merge Review — Unified Publishing and Optional Browser Bridge (PR #1)

- **Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
- **PR:** #1 — `integration/research-and-secure-browser-bridge`
- **Head reviewed:** `81f41c8d90330bad78c15041d98f584f9f05ed9a`
- **Base:** `main` at `2758f7bd08dbf3fbcb36330e3212dab36c1304f8`
- **Review date:** 2026-12-02
- **Review type:** read-only pre-merge security and production-readiness review
- **Phase 2 remediation date:** 2026-12-02
- **Phase 3 remediation date:** 2026-12-02
- **Remediation commit:** Phase 3 commit on the PR branch (see PR #1 latest commit)
- **Original recommendation:** **NOT READY FOR MERGE**
- **Updated recommendation:** **READY FOR RE-REVIEW**

This review did not merge, deploy, apply migrations remotely, rotate keys, create real posts, or modify production resources or data. Phase 2 and Phase 3 remediation changed code, tests, and documentation only; it did not merge or deploy.

---

## 0. Phase 2 remediation status (C-1–C-4, H-1, H-2, H-5)

The four Critical findings (C-1 through C-4) and H-1, H-2, and H-5 have been remediated with code changes and regression tests. The platform adapter contracts are corrected but still **not live-verified** because no X, Meta, or Pinterest credentials or approvals were available.

| Finding | Root cause | Remediation and code evidence | Regression evidence | Status |
|---|---|---|---|---|
| C-1 | ISO-8601 `locked_at` values were compared lexically with SQLite `datetime()` strings. | `backend/src/db.ts` now compares `julianday(locked_at)` against a JavaScript-generated ISO cutoff in both `listDueJobs()` and `lockJob()`, reclaiming expired, boundary, null, and malformed locks. The same claim predicate refuses cancelled posts. | `backend/tests/db-locks.test.ts` runs against real Node SQLite; covers active, expired, exactly-at-boundary, malformed, never-locked, concurrent claim, and cancellation-vs-claim. | **IMPLEMENTED AND TESTED** |
| C-2 | X create-post used form encoding at `/2/tweets.json`; the official contract is JSON at `POST /2/tweets`. | `backend/src/adapters/x.ts` now uses the official `https://api.x.com/2/tweets` endpoint, `Content-Type: application/json`, a `{text, media:{media_ids}}` body, OAuth 1.0a signing without treating JSON body fields as form parameters, and an uncertain result when a 2xx lacks an ID. | `backend/tests/adapters/x.test.ts` asserts the official URL/content type/JSON body/signature and covers 400, 401, 429, and missing-ID responses. | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** — no X credentials/live call. |
| C-3 | Pinterest token exchange omitted Basic auth, account/pin responses were parsed as envelopes instead of flat v5 objects, and tokens were placed in query strings. | `backend/src/adapters/pinterest.ts` now uses HTTP Basic for code exchange/refresh, Bearer headers for account/boards/pins, flat `Account`/`Pin` parsing, official Pinterest pin URLs, non-empty media checks, and uncertain handling for a 2xx pin without an ID. | `backend/tests/adapters/pinterest.test.ts` asserts Basic/Bearer headers, flat schemas, refresh behavior, board listing, validation/rate limit, missing ID, and media requirements. | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** — no Pinterest credentials/live call. |
| C-4 | A success response followed by a D1 failure entered the generic failure path and could be retried. | `backend/src/services/scheduler.ts` persists the platform result first; any post-`publish()` unknown/5xx/persistence failure becomes `uncertain`, never an automatic retry. A durable `started` delivery attempt is written before the platform call; stale recovery finds it and marks the delivery uncertain. Later log/audit failures no longer downgrade a persisted success. | `backend/tests/scheduler.test.ts` injects a failure on the published-target write after a mocked platform success, asserts uncertainty/DLQ/no republish; covers 5xx uncertainty and interrupted-attempt recovery. | **IMPLEMENTED AND TESTED** |
| H-1 | `createJobsForPost()` ignored terminal `dlq` jobs, so publish/schedule could return zero jobs. | `backend/src/services/scheduler.ts` supports explicit `recoverTerminal`, preserving the same job ID/idempotency key and refusing recovery when an open platform attempt exists. `publishNow()` and rescheduling use it. `GET /queue/dlq` exposes a safe, caller-scoped DLQ view; retry endpoints close open attempts first. `publishNow()` now marks the post failed and returns a blocked result when no delivery is runnable, instead of leaving it `publishing`. | `backend/tests/scheduler.test.ts` covers DLQ recovery identity/idempotency, repeated recovery without a new job, and refusal when an open attempt exists; `backend/tests/publishing.test.ts` covers the blocked/no-runnable path. | **IMPLEMENTED AND TESTED** |
| H-2 | Cancellation could race a worker after its pre-lock check. | `backend/src/db.ts` adds `cancelPostIfUnclaimed()`, a single conditional update that refuses while a fresh processing claim exists; `lockJob()` refuses a cancelled post. The scheduler re-reads post/target after claiming. The API returns 409 `ACTIVE_DELIVERY` instead of racing. | `backend/tests/db-locks.test.ts` interleaves a fresh claim with cancellation and proves exactly one side wins; scheduler test covers a pre-cancelled post. | **IMPLEMENTED AND TESTED** |
| H-5 | A Facebook photo 2xx without an ID returned `null` and fell through to a second feed post. | `backend/src/adapters/facebook.ts` treats missing photo/feed IDs as `UncertainPublishError`, never falls back after a photo request, and classifies network/unknown photo failures as uncertain while preserving definitive 4xx failures. | `backend/tests/adapters/facebook.test.ts` asserts no feed request after ambiguous photo/missing-ID responses, no fallback after 400, uncertain network failure, and feed missing-ID uncertainty. | **IMPLEMENTED AND TESTED** |

---

## 0b. Phase 3 remediation status (H-3, H-4, H-6)

The three remaining High findings have now been remediated with code changes and regression tests.

| Finding | Root cause | Remediation and code evidence | Regression evidence | Status |
|---|---|---|---|---|
| H-3 | `PATCH /posts/:id` accepted `mediaIds` and `platformOverrides` without validating ownership, platform limits, URL protocols, or the override schema. Unknown fields were silently accepted. | `backend/src/services/publishing.ts` adds `normalisePostPatch()` which reuses the create-time validation: strict field allowlist, `assertMediaOwned()` for every media ID, platform text/link limits, URL validation, Pinterest board requirement, and rejection of unknown override fields. `backend/src/api/v1/posts.ts` and `backend/src/api/v1/accounts.ts` now enforce the same schema on PATCH. `backend/src/services/queue.ts` re-validates media ownership before publishing. | `backend/tests/publishing.test.ts`: foreign media rejected, malformed mediaIds rejected, invalid URLs rejected, oversized text rejected, unknown fields rejected, unknown override fields rejected; legitimate updates work. `backend/tests/queue-media.test.ts`: queue processor refuses foreign media. | **IMPLEMENTED AND TESTED** |
| H-4 | Raw upstream platform error bodies (including tokens, cookies, emails, account IDs) were written to `publish_logs`, `delivery_attempts`, and `audit_logs` without redaction. The API docs claimed sanitization that didn't exist. | `backend/src/security/redact.ts` provides `sanitizeErrorText()`, `sanitizeErrorCode()`, `sanitizeRawResponse()`, `sanitizeMetadata()` that bound lengths and redact Bearer tokens, Basic auth, cookies, OAuth parameters, client secrets, emails, and long digit runs. Applied at every write path in `backend/src/db.ts` (targets, jobs, logs, attempts, audit) and `backend/src/adapters/base.ts` (`failResult`, `okResult`). `backend/src/services/scheduler.ts` uses sanitized errors and no longer stores raw response bodies. | `backend/tests/redact.test.ts`: redacts credentials, cookies, query tokens, emails, nested metadata. `backend/tests/scheduler.test.ts`: full-platform error with multiple secret types is redacted in all persisted tables. | **IMPLEMENTED AND TESTED** |
| H-6 | In-memory per-isolate rate limit keyed by raw bearer token before auth; rotating invalid tokens bypassed any limit; no cross-isolate sharing. | `backend/migrations/0003_rate_limits.sql` adds a `rate_limits` table with atomic UPSERT. `backend/src/services/rateLimit.ts` implements `consumeRateLimit()` (D1-backed with in-memory fail-safe), IP-first unauthenticated bucket, post-auth token-digest bucket (no raw token stored), tighter limits for sensitive routes (`/publish`, `/retry`, `/reconcile`, `/media`, `/integrations/*/connect|disconnect`, `/browser`). `backend/src/api/middleware.ts` rewired to apply IP limit before auth, then authenticated-key limit; `withPublicRateLimit()` for OAuth callbacks. | `backend/tests/rate-limit.test.ts`: concurrent atomic counter holds at limit; rotating invalid tokens hit IP bucket; tighter sensitive-key limit enforced; cross-isolate sharing via D1 works. | **IMPLEMENTED AND TESTED** |

Regression totals after Phase 3: backend **17 files / 112 tests**, frontend **2 files / 11 tests**, browser bridge **6 tests**. Backend/frontend typecheck, lint, and production build pass.

---

## 1. Executive assessment

The PR adds a coherent unified publishing layer: additive schema, per-target delivery state and attempt history, deterministic job keys, a media route, platform overrides, a dashboard, and an optional browser bridge that is restricted to session checks rather than browser publishing. The migration is additive and the repository remains clean.

The original review blocked merge on three core-publishing defects: broken stale-lock recovery, non-conforming X/Pinterest contracts, and duplicate-publish risk after a post-success D1 failure. Phase 2 corrected those defects, added durable uncertain-state recovery, fixed terminal DLQ recovery and cancellation races, and removed the Facebook photo/feed duplicate path. Phase 3 remediated the remaining High findings: PATCH validation and media ownership, raw upstream error sanitization, and distributed rate limiting with bearer-token bypass. The tests now include real SQLite lock semantics, fault-injection cases, concurrent rate-limit contention, and full error-redaction coverage.

Passing tests still do **not** establish production readiness. X, Meta, and Pinterest have not been live-verified; the browser bridge has not run on a Chromium host. No live OAuth, publishing, production migration, deployment, or dashboard authentication was performed. The D1 outage scenario after successful external publish remains a documented limitation: the delivery becomes `uncertain` and requires operator reconciliation; exactly-once publishing is not technically guaranteed.

The updated recommendation is **READY FOR RE-REVIEW**, not ready for merge or deployment. A fresh review should inspect the remediation diff and decide whether to accept the remaining known limitations before any merge authorization.

| Finding | Root cause | Remediation and code evidence | Regression evidence | Status |
|---|---|---|---|---|
| C-1 | ISO-8601 `locked_at` values were compared lexically with SQLite `datetime()` strings. | `backend/src/db.ts` now compares `julianday(locked_at)` against a JavaScript-generated ISO cutoff in both `listDueJobs()` and `lockJob()`, reclaiming expired, boundary, null, and malformed locks. The same claim predicate refuses cancelled posts. | `backend/tests/db-locks.test.ts` runs against real Node SQLite; covers active, expired, exactly-at-boundary, malformed, never-locked, concurrent claim, and cancellation-vs-claim. | **IMPLEMENTED AND TESTED** |
| C-2 | X create-post used form encoding at `/2/tweets.json`; the official contract is JSON at `POST /2/tweets`. | `backend/src/adapters/x.ts` now uses the official `https://api.x.com/2/tweets` endpoint, `Content-Type: application/json`, a `{text, media:{media_ids}}` body, OAuth 1.0a signing without treating JSON body fields as form parameters, and an uncertain result when a 2xx lacks an ID. | `backend/tests/adapters/x.test.ts` asserts the official URL/content type/JSON body/signature and covers 400, 401, 429, and missing-ID responses. | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** — no X credentials/live call. |
| C-3 | Pinterest token exchange omitted Basic auth, account/pin responses were parsed as envelopes instead of flat v5 objects, and tokens were placed in query strings. | `backend/src/adapters/pinterest.ts` now uses HTTP Basic for code exchange/refresh, Bearer headers for account/boards/pins, flat `Account`/`Pin` parsing, official Pinterest pin URLs, non-empty media checks, and uncertain handling for a 2xx pin without an ID. | `backend/tests/adapters/pinterest.test.ts` asserts Basic/Bearer headers, flat schemas, refresh behavior, board listing, validation/rate limit, missing ID, and media requirements. | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** — no Pinterest credentials/live call. |
| C-4 | A success response followed by a D1 failure entered the generic failure path and could be retried. | `backend/src/services/scheduler.ts` persists the platform result first; any post-`publish()` unknown/5xx/persistence failure becomes `uncertain`, never an automatic retry. A durable `started` delivery attempt is written before the platform call; stale recovery finds it and marks the delivery uncertain. Later log/audit failures no longer downgrade a persisted success. | `backend/tests/scheduler.test.ts` injects a failure on the published-target write after a mocked platform success, asserts uncertainty/DLQ/no republish; covers 5xx uncertainty and interrupted-attempt recovery. | **IMPLEMENTED AND TESTED** |
| H-1 | `createJobsForPost()` ignored terminal `dlq` jobs, so publish/schedule could return zero jobs. | `backend/src/services/scheduler.ts` supports explicit `recoverTerminal`, preserving the same job ID/idempotency key and refusing recovery when an open platform attempt exists. `publishNow()` and rescheduling use it. `GET /queue/dlq` exposes a safe, caller-scoped DLQ view; retry endpoints close open attempts first. `publishNow()` now marks the post failed and returns a blocked result when no delivery is runnable, instead of leaving it `publishing`. | `backend/tests/scheduler.test.ts` covers DLQ recovery identity/idempotency, repeated recovery without a new job, and refusal when an open attempt exists; `backend/tests/publishing.test.ts` covers the blocked/no-runnable path. | **IMPLEMENTED AND TESTED** |
| H-2 | Cancellation could race a worker after its pre-lock check. | `backend/src/db.ts` adds `cancelPostIfUnclaimed()`, a single conditional update that refuses while a fresh processing claim exists; `lockJob()` refuses a cancelled post. The scheduler re-reads post/target after claiming. The API returns 409 `ACTIVE_DELIVERY` instead of racing. | `backend/tests/db-locks.test.ts` interleaves a fresh claim with cancellation and proves exactly one side wins; scheduler test covers a pre-cancelled post. | **IMPLEMENTED AND TESTED** |
| H-5 | A Facebook photo 2xx without an ID returned `null` and fell through to a second feed post. | `backend/src/adapters/facebook.ts` treats missing photo/feed IDs as `UncertainPublishError`, never falls back after a photo request, and classifies network/unknown photo failures as uncertain while preserving definitive 4xx failures. | `backend/tests/adapters/facebook.test.ts` asserts no feed request after ambiguous photo/missing-ID responses, no fallback after 400, uncertain network failure, and feed missing-ID uncertainty. | **IMPLEMENTED AND TESTED** |

Regression totals after remediation: backend **13 files / 95 tests**, frontend **2 files / 11 tests**, browser bridge **6 tests**. Backend/frontend typecheck, lint, and production build pass.

---

## 1. Executive assessment

The PR adds a coherent unified publishing layer: additive schema, per-target delivery state and attempt history, deterministic job keys, a media route, platform overrides, a dashboard, and an optional browser bridge that is restricted to session checks rather than browser publishing. The migration is additive and the repository remains clean.

The original review blocked merge on three core-publishing defects: broken stale-lock recovery, non-conforming X/Pinterest contracts, and duplicate-publish risk after a post-success D1 failure. Phase 2 corrected those defects, added durable uncertain-state recovery, fixed terminal DLQ recovery and cancellation races, and removed the Facebook photo/feed duplicate path. The tests now include real SQLite lock semantics and fault-injection cases rather than only happy-path mocks.

Passing tests still do **not** establish production readiness. X, Meta, and Pinterest have not been live-verified; the browser bridge has not run on a Chromium host; and the original High findings H-3 (PATCH validation/tenant scoping), H-4 (raw upstream error retention), and H-6 (rate limiting) remain open. No live OAuth, publishing, production migration, deployment, or dashboard authentication was performed.

The updated recommendation is **READY FOR RE-REVIEW**, not ready for merge or deployment. A fresh review should inspect the remediation diff and decide whether to fix the remaining High findings before any merge authorization.

---

## 2. Scope and method

The complete `main...81f41c8` diff was reviewed, including:

- `backend/migrations/0002_unified_publishing.sql`
- Backend API routes for posts, publish, queue, media, integrations, browser, accounts, and analytics
- Backend services for publishing validation, delivery state, scheduling, media/R2, browser bridge, and accounts
- X, Facebook, and Pinterest adapters and their tests
- Authentication, rate limiting, CORS, error handling, and audit logging
- Browser bridge server, HMAC verification, allowlist, runner, store, Dockerfile, and tests
- Dashboard Composer, Delivery Monitor, Browser Bridge, API documentation, navigation, and API client
- CI and deployment workflows, migrations, README, and deployment documentation

The review deliberately did not publish content, connect live accounts, call production mutation endpoints, or use personal browser profiles/cookies/passwords. No CAPTCHA, 2FA, anti-bot, rate-limit, or platform-approval control was bypassed.

---

## 3. Severity-ranked findings

### Severity definitions

- **Critical:** Can silently publish duplicate/wrong content, leave core delivery state unrecoverable, or makes a primary platform integration unusable.
- **High:** Can lose or misreport a delivery, publish after cancellation, or create a security boundary that is unsafe once the documented tenant model is extended.
- **Medium:** Requires a specific condition, has limited current impact, or materially weakens defense-in-depth/operations.
- **Low:** Documentation, hardening, validation, or maintainability gap with no direct publish/security impact in the current single-owner deployment.

### Critical

#### C-1 — Stale job locks never expire because ISO timestamps are compared with SQLite `datetime()` strings

**Evidence**

- `backend/src/db.ts:500-510` — `listDueJobs()` only includes a `processing` job when `locked_at < datetime('now', '-10 minutes')`.
- `backend/src/db.ts:517-527` — `lockJob()` uses the same stale-lock predicate.
- `backend/src/db.ts:518` — `locked_at` is written as `new Date().toISOString()`, e.g. `2026-12-02T11:00:00.000Z`.
- SQLite `datetime('now')` returns `2026-12-02 12:00:00` (space separator, no `Z`).
- Because SQLite compares these values lexicographically, `T` (0x54) is greater than a space (0x20). The ISO value therefore appears newer than any same-day `datetime()` cutoff. A direct SQLite check in this review returned `0` for `'2026-12-02T11:00:00.000Z' < datetime('now', '-10 minutes')`.
- This contradicts the recovery claim in `backend/src/services/scheduler.ts:13-14`.

**Impact**

If a Worker crashes, times out, or is evicted after `lockJob()` at `backend/src/services/scheduler.ts:139`, the job remains `processing`. The cron query will not select it, and `lockJob()` will refuse to take it again even after ten minutes. The target can remain `publishing` indefinitely. A queue retry can also see the job as `processing`, skip it, and acknowledge the message. The documented restart-recovery guarantee is not implemented correctly.

**Required remediation**

- Store `locked_at` in the same format as the SQL comparison, or compare against a cutoff generated in JavaScript with the same ISO format: e.g. `locked_at < ?2` with `new Date(Date.now() - 10 * 60_000).toISOString()`.
- Apply the same fix to both `listDueJobs()` and `lockJob()`.
- Add a database-backed test that creates a `processing` job with an old lock, advances time, and proves cron and the lock path both recover it.
- Do not treat the current fake-DB scheduler test as coverage for this SQL behavior.

#### C-2 — X publishing request does not match the official create-post contract

**Evidence**

- `backend/src/adapters/x.ts:328` — creates the post through `tweets.json` using `client.postForm(...)`.
- `backend/src/adapters/x.ts:121-142` — `postForm()` sets `Content-Type: application/x-www-form-urlencoded` and sends `text`/`media_ids` as form fields.
- The official X create-post documentation specifies a JSON request body for `POST /2/tweets` and media IDs under `media.media_ids`:
  - <https://docs.x.com/x-api/posts/create-post>
- `backend/tests/adapters/x.test.ts:46-63` explicitly asserts the form body and `/tweets.json`, so the test encodes the implementation’s incorrect assumption rather than the official contract.

**Impact**

The primary X publishing path is not contract-verified. Depending on the API tier and current endpoint behavior, X can reject the form body with `400`/`415`, causing every X publish to fail. The test suite cannot detect this because it only mocks the code’s own request shape. This is a core feature failure even though no live X credentials were available to prove the exact response.

**Required remediation**

- Send `POST /2/tweets` with `Content-Type: application/json` and a JSON body such as `{ "text": "...", "media": { "media_ids": ["..."] } }`, with OAuth 1.0a signing appropriate for the request.
- Confirm the media-upload flow against the current official upload endpoints and limits; the adapter still uses the legacy v1.1 simple-upload endpoint.
- Replace the mock-only test with an official-contract fixture test and a sandbox/live verification using a non-production account.
- Keep X behind an explicit “not production-verified” state until that succeeds.

#### C-3 — Pinterest OAuth and response handling do not match the official v5 API

**Evidence**

- `backend/src/adapters/pinterest.ts:97-107` — the token exchange sends `client_id` and `client_secret` in the form body without HTTP Basic authentication. Pinterest’s official authentication documentation specifies HTTP Basic authentication for the token exchange:
  - <https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/>
- `backend/src/adapters/pinterest.ts:123-135` — account discovery expects `{ data: [ ... ] }` and selects `acctData.data[0]`.
- The official `GET /v5/user_account` response schema is a single flat `Account` object, not a `data` array:
  - <https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml>
- `backend/src/adapters/pinterest.ts:235-246` — pin creation expects `{ data: { id, link } }`.
- The official `POST /v5/pins` response is a flat `Pin` object. The code therefore treats a successful pin creation as `PUBLISH_ERROR`.
- `backend/tests/adapters/pinterest.test.ts:42-59` and `:61-69` mock the same incorrect `data` array and `data.data` shapes.
- Additional non-conforming details: account and board calls place the token in the query string at `backend/src/adapters/pinterest.ts:126`, `:254`, and `:266` rather than using `Authorization: Bearer` as documented.

**Impact**

At minimum, Pinterest account connection is likely to fail because the account response is parsed incorrectly. If the token exchange is accepted, a pin can be created successfully and then reported as failed; because the resulting `AdapterError` is non-retryable, the job goes to DLQ and the UI can show a failed delivery for a pin that is live. That creates orphaned public content and a false failure record, which is worse than a clean failure. Pinterest must not be presented as production-ready until corrected and live-tested.

**Required remediation**

- Use HTTP Basic authentication for token exchange and refresh, and `Authorization: Bearer` for API calls.
- Parse `/user_account` as a flat account object and `/pins` as a flat pin object.
- Update the test fixtures to the official schemas rather than the current mock shapes.
- Add an explicit false-success safeguard: if a create request returns success but the response cannot be parsed, do not mark it retryable, and surface an `uncertain` state rather than claiming the pin definitely failed.
- Verify board listing and pin creation with a Pinterest sandbox/non-production board.

#### C-4 — A successful platform publish can be retried after a D1 persistence error, causing duplicate posts

**Evidence**

- `backend/src/services/scheduler.ts:182-187` — the external platform publish returns successfully.
- `backend/src/services/scheduler.ts:189-218` — the success path performs `updateTarget`, `completeJob`, `writePublishLog`, and `writeDeliveryAttempt` as separate, non-transactional writes.
- If `updateTarget` fails after the platform accepted the post, `platformPostId` is not persisted.
- The exception is caught at `backend/src/services/scheduler.ts:230-231` and passed to `handleJobFailure()`.
- `backend/src/services/scheduler.ts:247-248` treats any non-`AdapterError` exception as retryable. A D1 error is a generic `Error`, not an `AdapterError`, so it schedules a retry at `backend/src/services/scheduler.ts:297-300`.
- A later retry sees `target.platformPostId` as null and republishes, because duplicate prevention at `backend/src/services/scheduler.ts:118-128` depends on that persisted ID.

**Impact**

A transient D1 failure immediately after a real platform success can result in a duplicate public post. The same failure pattern can also mark a published target as failed after `completeJob`, or leave a job stuck in `processing` because the failure handler itself writes to D1. The code has an “uncertain” concept for network failures, but it does not cover “platform call succeeded / persistence failed.”

**Required remediation**

- Treat any failure after `adapter.publish()` is entered and before success is durably persisted as `uncertain`, not as an automatic retry, unless the adapter can prove no post was created.
- Persist a durable publish-attempt/outbox record before the external call, with the deterministic target key, and finalize it atomically where possible.
- Reorder the success path so the platform ID is the first durable write; make later logging/audit/attempt writes non-blocking and do not convert a persisted success into a retryable failure.
- Add fault-injection tests that fail D1 after a mocked platform success and assert that no automatic republish occurs.

### High

#### H-1 — Terminal DLQ jobs cannot be recovered by the documented publish or schedule routes

**Evidence**

- `backend/src/services/scheduler.ts:65-71` only reschedules an existing job when its status is `pending` or `failed`; an existing `dlq` job is skipped and no new job is created.
- `backend/src/services/posts.ts:254-264` sets the post to `publishing`, sets targets to `scheduled`, then calls `createJobsForPost()`. If every target’s job is in `dlq`, no jobs are returned.
- `backend/src/services/posts.ts:205-213` does the same when a failed post is scheduled again.
- The POST `/posts/:id/publish` and `/posts/:id/schedule` routes do not reset DLQ jobs. Only `POST /posts/:id/deliveries/:targetId/retry` calls `resetJobForRetry()` at `backend/src/api/v1/posts.ts:180-196`.
- The post can end up with `status='publishing'` and no active job, or `status='scheduled'` with no job.

**Impact**

After max retries, a user following the primary “publish now” or “schedule” workflow may get a successful API response containing zero jobs while the post remains stuck forever. This is a recovery hole in the feature that is supposed to make retries reliable.

**Required remediation**

- On explicit retry/publish/schedule intent, reset terminal DLQ jobs (or create a new attempt job with an attempt-scoped key) and send them to the queue.
- Make `publishNow()` fail clearly if no job is actually runnable, instead of leaving the post in `publishing`.
- Add tests for: failure after max attempts → DLQ → publish now; DLQ → schedule; DLQ → target retry.

#### H-2 — Cancellation can be overwritten by an in-flight publish

**Evidence**

- `backend/src/services/posts.ts:268-281` allows cancellation of a post in `publishing` state; only `published` is rejected.
- `backend/src/db.ts:482-487` moves pending/failed/processing jobs to `dlq` and sets a cancellation error, but it cannot cancel an HTTP request already in flight.
- `backend/src/services/scheduler.ts:131-136` checks cancellation only before locking and before the platform call.
- After the platform call succeeds, `backend/src/services/scheduler.ts:190-199` updates the target to `published` and completes the job regardless of the cancellation that happened in between.
- `backend/src/services/scheduler.ts:309-322` can then finalize the post as `published`, overwriting the cancelled post state.

**Impact**

A user who cancels while a request is in flight can still have the content published, and the UI can show it as published after the cancellation response. This is a user-intent and delivery-state correctness failure.

**Required remediation**

- Either reject cancellation while any target is actively `publishing`, or implement a cancellation generation/lease that is checked immediately before the platform call and again before committing success.
- When an in-flight result is ambiguous, mark it `uncertain` rather than `published` or `cancelled`.
- Add a concurrency test that interleaves cancel with a delayed mocked publish.

#### H-3 — `PATCH /posts/:id` bypasses creation-time normalization and media ownership checks

**Evidence**

- `backend/src/api/v1/posts.ts:82-85` accepts `mediaIds` and `platformOverrides` directly and writes them through the raw update path.
- Creation validation and normalization live in `backend/src/services/publishing.ts`; `assertMediaOwned()` checks `media.userId` at `backend/src/services/publishing.ts:116-125`, but that check is only used during create.
- The PATCH path does not validate media ownership, platform text/link limits, URL protocols, or the override schema.
- `backend/src/services/queue.ts:84-99` loads media by ID without an ownership check, relying on the post to have been validated.
- Current authentication is single-owner (`backend/src/api/middleware.ts:161` returns `userId: 'owner'`), so there is no second real tenant in production today.

**Impact**

The current deployment is protected mainly because there is only one account owner. If the API is ever extended to multiple users, this becomes a cross-tenant media-reference path and an input-validation bypass. Even now, it allows malformed overrides or invalid/foreign IDs to bypass the normal API validation and fail later inside a platform adapter. It also permits changing already-created content in ways the create path intentionally rejects.

**Required remediation**

- Reuse a single validated patch schema for all mutable fields, including media ownership and platform override limits.
- Reject `mediaIds` entries that do not belong to the caller before update and again before queue execution.
- Validate override URLs with the same `http`/`https` rule used at creation.
- Add tests that PATCH foreign media IDs, oversized text, and non-HTTP links.

#### H-4 — Raw upstream platform error bodies are persisted and exposed through delivery/queue APIs

**Evidence**

- `backend/src/adapters/base.ts:103-122` reads the raw platform body and embeds it in `RateLimitError`/`AdapterError` messages.
- `backend/src/services/scheduler.ts:252-269` writes that message into `target.errorMessage` and `publish_logs.errorMessage`.
- `backend/src/services/scheduler.ts:270-288` writes it into `delivery_attempts` and audit metadata.
- `backend/src/services/posts.ts:292-300` returns targets, jobs, and attempts to the dashboard; these contain the stored messages/last errors.
- `docs/API.md:26-27` claims raw upstream response bodies are sanitized and not returned. That statement is not true for the delivery/queue surfaces.
- `backend/src/api/middleware.ts:109` explicitly avoids echoing raw platform responses in API errors, but stored delivery data bypasses that protection.

**Impact**

Platform error bodies can include account identifiers, request IDs, policy messages, or other upstream details. They are exposed to any holder of the dashboard API key and persisted longer than necessary. The documentation currently gives a false assurance about sanitization.

**Required remediation**

- Store a normalized error code and a bounded, sanitized message. Keep any raw body only in a restricted operational log with secret/PII redaction.
- Redact before writing to D1, not only when returning API errors.
- Update `docs/API.md` to match actual behavior.

#### H-5 — Facebook photo upload can fall through to a second feed post when the success response has no ID

**Evidence**

- `backend/src/adapters/facebook.ts:176-190` uploads the first media item as a photo post with the caption already attached.
- `uploadPhotoByUrl()` returns `data.id ?? null` at `backend/src/adapters/facebook.ts:280-284`.
- If the photo request returns a successful/empty/unparseable response without an `id`, `mediaId` is `null` and `publish()` continues to the text/link feed path at `backend/src/adapters/facebook.ts:192-217`.
- The feed path can create a second Page post with the same body/link instead of treating the ambiguous photo result as uncertain.
- The current Facebook unit tests do not cover a successful photo response with a missing ID.

**Impact**

Facebook can receive a photo post followed by a duplicate text/link post. The adapter then returns the feed post ID as the success, so the duplicate photo is not represented in delivery state and cannot be cleaned up automatically. This is a duplicate-publication path similar in impact to C-4.

**Required remediation**

- Treat a successful photo request with no parseable ID as `uncertain`, not as “photo not created.”
- Never fall back to the feed path after a photo request has been sent unless the failure proves no photo was created.
- Add a test for `200` with `{}` after a photo upload and assert that no second feed request occurs.

#### H-6 — Rate limiting is per-isolate and can be bypassed with arbitrary bearer strings

**Evidence**

- `backend/src/api/middleware.ts:15-36` uses an in-memory `Map` with a fixed 120-request window.
- `backend/src/api/middleware.ts:181-191` constructs the rate-limit key from the raw bearer token before authentication.
- An unauthenticated caller can send a different random bearer token on every request and receive a new bucket each time, avoiding any per-IP limit. Horizontal Worker isolates also have independent maps.

**Impact**

The limit does not provide a reliable account-level or IP-level control for authentication attempts or abusive traffic. The API key is high entropy, so this is not an immediate key-brute-force break, but the implementation does not satisfy the stated rate-limit requirement and should not be relied on for abuse protection.

**Required remediation**

- Apply an IP-based unauthenticated bucket before parsing the token, and an authenticated key bucket only after validation.
- Use a durable/shared rate-limit mechanism (Durable Object, KV, D1, or a platform rate-limit binding) if limits must hold across isolates.
- Add tests showing that rotating invalid tokens does not bypass the IP bucket.

### Medium

#### M-1 — Tenant isolation is currently a single-owner assumption, not a general invariant

**Evidence**

- `backend/src/api/middleware.ts:161` always returns `userId: 'owner'`.
- `backend/src/api/v1/analytics.ts:20-37` queries `publish_logs` without any user filter, and the `publish_logs` schema has no `user_id`.
- `backend/src/api/v1/browser.ts:224-227` accepts a `targetId` without checking the target belongs to the caller unless a `postId` was also supplied and mismatches.
- `backend/src/api/v1/posts.ts:82-85` allows unvalidated media IDs as described in H-3.
- `backend/src/services/media.ts:66-69` resolves a media URL by ID without checking `userId`.
- `backend/migrations/0001_initial.sql:65` declares `posts.idempotency_key TEXT NOT NULL UNIQUE`, while `backend/src/db.ts:271-273` looks it up by `user_id`; two future users using the same client key would collide on the global unique index instead of getting isolated idempotency.

**Impact**

These are not currently exploitable across distinct users because the authentication layer is explicitly single-owner. They are, however, direct blockers to any future multi-tenant deployment and are inconsistent with a system described as tenant-aware. The analytics endpoint cannot be scoped without a schema change.

**Required remediation**

- Treat single-owner as a documented deployment constraint, or add user scoping end to end: analytics schema/filter, browser target lookup, media URL lookup, and PATCH media validation.
- Add tests that two synthetic users cannot read each other’s analytics, media, posts, or browser jobs.

#### M-2 — Media type validation trusts client metadata instead of file content

**Evidence**

- `backend/src/services/media.ts:76-88` validates only the declared content type, file size, and filename extension.
- The declared content type is stored directly in R2 at `backend/src/services/media.ts:26-28`.
- The public route serves the object with `Cache-Control: public, max-age=3600`, `X-Content-Type-Options: nosniff`, and `Content-Disposition: inline` at `backend/src/index.ts:39-52`.

**Impact**

`nosniff` prevents a browser from treating a mislabeled object as HTML in normal modern-browser behavior, so this is not a direct stored-XSS finding. However, arbitrary bytes can be uploaded under an image label/extension, platform fetchers may reject them, and the public cache can serve them for an hour. It is a media-integrity and abuse gap rather than a confirmed script-execution issue.

**Required remediation**

- Verify magic bytes and, where practical, decode image dimensions/format server-side.
- Store the validated type independently of the upload header.
- Consider private/short-lived URLs or a cache policy appropriate to user media.

#### M-3 — Browser bridge transport and deployment defaults are not suitable for an untrusted network

**Evidence**

- `browser-bridge/Dockerfile:16-20` sets `BRIDGE_HOST=0.0.0.0` and exposes port `8788`.
- `browser-bridge/src/server.mjs:280-282` logs an `http://` listener. The bridge itself does not terminate TLS.
- `docs/BROWSER_BRIDGE.md:38` describes the Worker-to-bridge link as HMAC-signed HTTPS, but HMAC provides integrity/authentication, not transport encryption.
- `browser-bridge/src/auth.mjs:7` and `browser-bridge/src/runner.mjs:3` keep replay and profile locks in process-local memory. Multiple bridge instances sharing a data directory are not coordinated.

**Impact**

If the bridge is exposed beyond a private network, job metadata and traffic can be observed, and the operator may believe HMAC implies confidentiality. Running multiple instances can allow nonce replay across processes and concurrent access to the same persistent Chromium profile. The bridge is optional and disabled by default, which limits current exposure.

**Required remediation**

- Require a TLS-terminating reverse proxy or private tunnel and bind to loopback by default.
- Document single-instance operation or move replay nonces and profile locks to a shared store.
- Add network-level authentication/allowlisting and an explicit health/readiness check.
- Keep `BRIDGE_ENABLED=false` unless the operator has completed this setup.

#### M-4 — Deployment can place new code ahead of schema, and smoke tests do not verify critical flows

**Evidence**

- `.github/workflows/deploy.yml` exposes a manual `skip_migrations` input; using it can deploy code that references migration `0002` columns before they exist.
- The post-deploy smoke check targets health only; it does not verify authenticated API access, migration presence, queue binding, or media/R2 behavior.
- Worker secret synchronization occurs after deployment. If a secret sync fails, the new code can run with stale or absent configuration.
- The browser bridge tests are not part of the deployment workflow, and the bridge is not deployed by that workflow.

**Impact**

The manual deployment path can create a runtime schema mismatch or silently deploy with incomplete configuration. This is operational risk rather than a direct code vulnerability, but it weakens the production-readiness claim.

**Required remediation**

- Remove or strongly guard `skip_migrations`; default to applying migrations before code deployment and fail closed on schema errors.
- Add authenticated smoke tests for a read-only endpoint and binding checks after deploy.
- Make secret synchronization a precondition, not a post-deploy best-effort step.
- Run browser-bridge tests in CI when bridge files change.

### Low

#### L-1 — Dashboard has no CSP/security headers and stores the API key in `localStorage`

**Evidence**

- `frontend/src/api.ts:16-18` loads the bearer key from `localStorage`.
- `frontend/index.html` has no Content-Security-Policy or related security headers.
- The API allows `Access-Control-Allow-Origin: *` at `backend/src/api/middleware.ts:139-145` (no cookies are used, so this is not a direct CSRF issue).

**Impact**

There is no known XSS in the reviewed React components, and React escapes rendered text. However, if an XSS or malicious dependency is introduced later, a localStorage bearer key is directly stealable and there is no CSP to constrain script execution.

**Required remediation**

- Add a restrictive CSP and standard security headers at the Worker or static-host layer.
- Consider a same-site HTTP-only session or a short-lived token exchange rather than long-lived localStorage bearer storage.
- Restrict CORS to the known dashboard origin where practical.

#### L-2 — OAuth state records and callback errors need tighter hygiene

**Evidence**

- `backend/src/services/accounts.ts:23` stores every connect state in global settings.
- X OAuth 1.0a does not echo the OAuth 2.0 state, so its callback does not consume the stored `oauth_state` record; stale rows accumulate.
- `backend/src/api/v1/auth.ts:34-39` reflects the platform error message into the callback redirect URL.

**Impact**

The current state is random and the deployment is single-owner. The stale records are a small storage/hygiene issue. Reflecting an upstream error string in a URL can expose platform-provided detail in browser history/logs.

**Required remediation**

- Bind state records to the initiating user and expire/delete them consistently.
- Use a fixed error code/redirect message rather than echoing platform-provided text.

#### L-3 — Facebook Graph API version will need an upgrade

**Evidence**

- `backend/src/adapters/facebook.ts:4-14` uses Graph API v21.0 and describes it as current.
- Meta’s published schedule lists v21.0 as available through 2027-01-21, with newer versions already available.
- The code’s comment describing v21.0 as current is time-sensitive.

**Impact**

The adapter is not immediately broken as of this review, but it has a known near-term deprecation date. Live publishing cannot be verified without app review and credentials.

**Required remediation**

- Plan an upgrade to the current supported Graph version and verify page-token publishing after Meta app review.
- Add the version to deployment/config documentation so it is not silently stale.

---

## 4. Area assessments

### 4.1 Diff and backwards compatibility

The diff is additive where it matters: migration `0002` adds columns/tables and does not drop or rewrite existing tables. No existing route was removed, and the browser bridge is optional. Existing API behavior is mostly preserved, but the new PATCH path introduces a second, weaker update contract (H-3), and the delivery/lock logic adds correctness regressions (C-1, C-4, H-1, H-2).

**Assessment:** structurally mergeable, but not safe to merge as production-ready code until the Critical/High correctness findings are fixed.

### 4.2 Migration `0002`

- Adds `posts.platform_overrides`, target/job idempotency and uncertainty columns, `delivery_attempts`, and browser profile/job tables.
- Uses `ALTER TABLE ... ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`, and unique indexes on nullable columns.
- A local SQLite execution of `0001_initial` followed by `0002_unified_publishing` succeeded.
- Legacy posts and multiple targets with `NULL` idempotency keys were accepted after migration.
- No destructive statement or data rewrite was found.

**Assessment:** migration is additive and locally valid. Production deployment still requires a backup/rollback plan and must not use `skip_migrations` in a way that deploys code before the schema (M-4).

### 4.3 Authentication, authorization, and tenant isolation

- Authentication is a single API key; comparison is SHA-256 + constant-time comparison at `backend/src/api/middleware.ts:148-161`.
- Missing `SAP_API_KEY` fails closed with `SERVER_NOT_CONFIGURED`.
- Account token fields are stripped from public account responses (`backend/src/services/accounts.ts:125-133`).
- The actual tenant model is single-owner. Analytics, browser target binding, PATCH media IDs, and media URL lookup do not enforce general user scoping (M-1/H-3).
- No role-based authorization or per-user ownership model exists.

**Assessment:** adequate for the current single-owner deployment, not adequate as a multi-tenant security model.

### 4.4 Secrets and credentials

- No secret values were present in the reviewed diff or documentation. GitHub/Worker secret names were treated as opaque.
- Account access/refresh tokens are encrypted with `ENCRYPTION_KEY`; the deployment documentation says the key must remain stable.
- Browser bridge uses HMAC-SHA256 with timestamp and nonce checks.
- The bridge’s HMAC does not provide transport confidentiality (M-3).
- No real OAuth account or platform credential was used in this review.

**Assessment:** secret handling is reasonable for the current deployment, with the bridge transport and secret-sync caveats noted.

### 4.5 R2, media, and SSRF

- Remote media URLs are rejected by post creation; media must be uploaded through the authenticated endpoint.
- R2 keys contain a random UUID and a user path; the public media route only serves keys under `media/`.
- The public route sets `nosniff`, inline disposition, and public caching; it does not verify content magic bytes (M-2).
- The Worker does not fetch user-supplied override URLs; those are passed to the platform, so no direct Worker SSRF was found.
- The browser bridge has an explicit host allowlist and only supports `session_check`/`verify_url`; it does not publish.

**Assessment:** no confirmed high-impact SSRF or token-exposure path in the reviewed media flow. Media content validation and cache policy remain weaknesses.

### 4.6 Idempotency, queues, retries, and recovery

- Deterministic keys (`post:target:<targetId>`) and unique indexes are a sound direction.
- C-1 is fixed: stale locks use parsed-instant comparison and malformed/null locks are reclaimable.
- C-4 is fixed for observable local failures: the platform ID is persisted first, post-call unknown/5xx/persistence failures become uncertain, and a durable `started` attempt prevents automatic republishing after an interrupted call.
- H-1 is fixed for explicit publish/schedule intent: terminal DLQ jobs retain identity/idempotency and are requeued only when no open platform attempt exists.
- H-2 is fixed by an atomic cancellation-vs-claim update and a post-claim re-read.
- Tests now cover real SQLite lock semantics, concurrent claims, cancellation races, DLQ recovery, post-success D1 failure injection, 5xx uncertainty, and interrupted-attempt recovery.
- Residual limitation: if both the target write and every secondary status write fail during a full D1 outage, the platform ID cannot be recovered locally; the delivery remains recoverable as uncertain, not automatically republished. Queue delivery is still at-least-once, with worker locking as the final duplicate guard.

**Assessment:** the failure model is substantially safer and test-backed. Live D1/queue failure injection remains required before production use.

### 4.7 Platform adapters

- **X:** C-2 contract corrected to JSON `POST /2/tweets`; OAuth signing and error/rate-limit paths are covered by mocks. No live X call.
- **Pinterest:** C-3 corrected to Basic token auth, Bearer API auth, and flat v5 Account/Pin schemas. Board listing and media requirements are covered by mocks. No live Pinterest call.
- **Facebook:** H-5 photo/feed fallback duplicate path is removed and covered by failure-injection tests. No Meta app-review/credential verification; Graph v21.0 remains a near-term deprecation item (L-3).
- Adapter tests now assert official request/response shapes, but remain mock-contract tests; only a sandbox/live call can prove platform acceptance.

**Assessment:** contracts are corrected and regression-tested. Facebook remains externally blocked; X and Pinterest remain not production-verified pending live credentials.

### 4.8 Browser bridge

- Optional and disabled by default (`BRIDGE_ENABLED=false`).
- Supports only `session_check` and allow-listed `verify_url`; no browser publishing.
- Uses isolated persistent profiles and does not read personal Chrome profiles.
- HMAC, timestamp, nonce replay check, body limit, and file permissions are present.
- Plain HTTP/`0.0.0.0`, process-local replay/locks, and no multi-instance coordination are hardening gaps (M-3).
- Unit tests pass, but no Playwright/Chromium host has been provisioned; no browser session has been exercised.

**Assessment:** implementation is bounded and avoids prohibited automation, but is not production-verified. Keep disabled until the host/TLS/single-instance model is documented and tested.

### 4.9 Frontend/dashboard

- Composer, delivery monitor, browser bridge, API docs, and Pinterest board selection are implemented.
- Typecheck, lint, unit tests, and production build passed earlier in this review.
- API key is stored in localStorage; no CSP (L-1).
- No authenticated production dashboard check was completed.

**Assessment:** functionally implemented and locally tested; production authentication and browser security remain unverified.

### 4.10 CI/CD

- Original CI run `46875318390` passed all jobs for the implementation commit.
- Phase 2 CI run `46896295225` passed backend, frontend, and browser-bridge jobs for remediation commit `46d9038`.
- Deployment is manual via `workflow_dispatch` and uses a production environment.
- CI runs the regression suites, but it still does not validate live platform contracts or production D1/Queue failure behavior.
- `skip_migrations` and post-deploy secret sync are operational hazards (M-4).

**Assessment:** CI is useful but not a production-readiness proof.

---

## 5. Test evidence

### Local tests run during this review

| Area | Command | Result |
|---|---|---|
| Backend | `cd backend && npm test` | **13 files / 95 tests passed** |
| Backend typecheck/lint | `cd backend && npm run typecheck && npm run lint` | passed |
| Frontend | `cd frontend && npm test` | 2 files / 11 tests passed |
| Frontend typecheck/build | `cd frontend && npm run typecheck && npm run build` | passed; production build succeeded |
| Browser bridge | `cd browser-bridge && npm test` | 6 tests passed |
| Real SQLite lock/recovery | `backend/tests/db-locks.test.ts` | active/expired/boundary/malformed/null locks, concurrent claim, and cancel-vs-claim passed |
| Post-success D1 failure | `backend/tests/scheduler.test.ts` | mocked platform success + failed target persistence → `uncertain`/DLQ, no republish |
| Migration `0001` + `0002` | local SQLite execution from the original review | both migrations applied; additive schema valid; no new migration was added in Phase 2 |

### CI evidence

- CI run `46875318390` passed all jobs for implementation commit `81f41c8d90330bad78c15041d98f584f9f05ed9a`.
- Phase 2 CI run `46896295225` passed backend, frontend, and browser-bridge jobs for remediation commit `46d9038`.
- Passing CI still does not prove platform API compatibility because the adapter tests use mocks.

### Not tested

- No live OAuth connection for X, Facebook, or Pinterest.
- No real post, pin, page post, or tweet was created.
- No production migration was applied.
- No production deploy was performed.
- No authenticated production dashboard request was verified.
- No Playwright/Chromium browser session was run.
- No live browser bridge was connected to the Worker.
- No image upload to production R2 was performed.

### Test quality caveats

- Adapter tests now assert the corrected official request/response shapes, but they are still mocks and cannot prove live platform acceptance.
- C-1 has a real SQLite regression test; the remaining scheduler tests use the fake D1 database for state-machine behavior.
- C-4, H-1, and H-2 failure/concurrency tests are present; they are local fault-injection tests, not production D1/Queue experiments.
- H-3, H-4, and H-6 remain open and are not mitigated by the Phase 2 tests.

---

## 6. Feature status

Statuses use the required vocabulary only.

| Feature | Status | Basis / blocker |
|---|---|---|
| Unified post creation, targets, per-platform overrides | **IMPLEMENTED AND TESTED** | Unit tests and normalizer coverage; live platform acceptance not tested |
| Delivery state and attempt history | **IMPLEMENTED AND TESTED** | Unit tests; production behavior unverified; raw error retention issue H-4 |
| Idempotent post creation | **IMPLEMENTED AND TESTED** | Creation-key replay tests pass; C-4 post-success persistence failure now becomes uncertain |
| Job locking and restart recovery | **IMPLEMENTED AND TESTED** | Real-SQLite tests cover stale/boundary/malformed locks and concurrent claims; production D1 timing not exercised |
| Retry/backoff/DLQ and uncertain delivery | **IMPLEMENTED AND TESTED** | DLQ inspection/recovery, uncertain confirmation, cancellation/claim races, and interrupted-attempt recovery covered; no live queue test |
| Media upload and public R2 delivery | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | Unit/type checks pass; no production upload; content sniffing/cache gaps M-2 |
| X publishing | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | C-2 contract corrected and mock-tested; no X credentials/live test |
| Facebook publishing | **BLOCKED BY EXTERNAL CREDENTIALS** | No Meta app/page credentials or app-review approval; H-5 duplicate-feed path fixed; no live test |
| Pinterest publishing | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | C-3 contract corrected and mock-tested; no Pinterest credentials/live test |
| Optional browser bridge | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | 6 unit tests pass; no Playwright/Chromium host or live Worker connection; M-3 |
| Dashboard | **IMPLEMENTED AND TESTED** | Typecheck/lint/unit/build pass; authenticated production verification unconfirmed; L-1 |
| AI-assisted generation | **BLOCKED BY EXTERNAL CREDENTIALS** | No AI provider keys |
| CI/CD workflow | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | CI green; no deploy performed; M-4 |
| Browser-based publishing | **NOT IMPLEMENTED** | Intentionally limited to session checks/URL verification; no CAPTCHA/2FA bypass |

---

## 7. External blockers and required approvals

| Dependency | State | What is needed before production verification |
|---|---|---|
| X | **BLOCKED BY EXTERNAL CREDENTIALS** | App consumer key/secret, user access tokens with write permission, and a non-production account or approved test path; fix C-2 first |
| Meta/Facebook | **BLOCKED BY EXTERNAL CREDENTIALS** / **BLOCKED BY PLATFORM APPROVAL** | App ID/secret, page access token, `pages_manage_posts` and related permissions, app review/business verification as required |
| Pinterest | **BLOCKED BY EXTERNAL CREDENTIALS** | App ID/secret and approved scopes/access; fix C-3 first; use a sandbox/non-production board |
| AI provider | **BLOCKED BY EXTERNAL CREDENTIALS** | Provider API key and an approved cost/usage policy |
| Browser bridge host | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | A dedicated Playwright/Chromium host, TLS/private network, bridge secret, allowlist review, and a live Worker-to-bridge check |
| Production dashboard auth | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | A deliberate authenticated request against the production URL using the existing `SAP_API_KEY`, followed by a revocation/rotation plan if the test key is shared |
| Deployment authorization | **IMPLEMENTED BUT NOT PRODUCTION-VERIFIED** | Explicit owner approval for a manual deployment is required; do not treat the presence of Cloudflare secrets as approval |

No credential values were read, printed, or changed during this review.

---

## 8. Required remediation checklist before merge

### Blocking — must be complete before merge

- [x] Fix C-1: make stale-lock comparison format-consistent. Added a real SQLite-backed recovery test.
- [x] Fix C-4: make post-success persistence failure `uncertain` or non-retryable; added fault-injection tests proving no automatic republish.
- [x] Fix C-2: convert X create-post to the official JSON `/2/tweets` contract and assert the official request shape.
- [x] Fix C-3: correct Pinterest OAuth (Basic auth), Bearer token usage, account response, pin response, and official-schema fixtures.
- [x] Fix H-1: explicit publish/schedule now recover terminal DLQ jobs while preserving identity, or refuse when an open attempt exists.
- [x] Fix H-2: cancellation and worker claiming are mutually exclusive; concurrency test added.
- [x] Fix H-3: validate all PATCH fields, including media ownership and platform override limits/URLs.
- [x] Sanitize persisted platform errors (H-4) with bounded, redacted messages before D1 write; update API docs.
- [x] Fix H-5: never fall through to a Facebook feed post after a photo request whose result is ambiguous.
- [x] Fix H-6: make the rate limit effective for unauthenticated requests and across Worker isolates; IP-first bucket, token-digest bucket, D1-backed with atomic UPSERT, sensitive-route tiers.

### Required before production verification

- [ ] Retest with a real D1 database and the actual Queue consumer, including worker crash/stale-lock recovery.
- [ ] Run X/Facebook/Pinterest sandbox or non-production live checks with approved credentials and approvals.
- [ ] Provision and test the optional browser bridge behind TLS/private networking; keep it disabled by default.
- [ ] Verify the authenticated production dashboard and API with a read-only request.
- [ ] Complete Meta/Pinterest app review and any required platform approval.
- [ ] Add deployment backup/rollback steps and remove or tightly guard `skip_migrations`.
- [ ] Add CSP/security headers and review API-key storage (L-1).
- [ ] Add media magic-byte validation and an appropriate public-cache policy (M-2).
- [ ] Document the single-owner constraint or implement full tenant scoping (M-1).

### Re-review gate

- [x] Re-run backend, frontend, and bridge tests after fixes.
- [ ] Re-run migration validation against a copy of production schema (not production data).
- [ ] Review the resulting diff for any new security or idempotency regression.
- [ ] Obtain explicit owner authorization for merge and, separately, deployment.

---

## 9. Merge and deployment position

The Phase 2 remediation (C-1–C-4, H-1, H-2, H-5) and Phase 3 remediation (H-3, H-4, H-6) fix all Critical and High findings with code and regression tests. The branch is ready for a fresh review of the remediation diff. It is not authorized for merge or deployment here.

No merge, deployment, remote migration, key rotation, or real publishing was performed. X/Pinterest/Meta live verification, D1/Queue failure injection, and browser-host validation remain outstanding. The D1 outage scenario after successful external publish is a documented limitation: the delivery becomes `uncertain` and requires operator reconciliation; exactly-once publishing is not technically guaranteed. A merge decision requires explicit owner authorization, and deployment remains a separate authorization step after the remaining live checks are resolved.
