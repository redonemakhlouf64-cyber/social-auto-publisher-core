# REST API Reference

Base URL: `https://<worker-host>/api/v1`

All endpoints except `GET /health` and the public auth probes require one of:

```http
Authorization: Bearer <SAP_API_KEY>
```

or a valid owner session cookie. Dashboard browsers use the session cookie plus
`X-CSRF-Token` on unsafe methods. The API key is stored as a Worker secret. It
is never returned by the API and must never be embedded in frontend source or
URLs. Never paste a key into a query string or issue tracker.

## Error format

```json
{
  "error": {
    "code": "PLATFORM_VALIDATION",
    "message": "X text must be 280 characters or fewer.",
    "details": { "platform": "x" }
  }
}
```

Messages are sanitized. Raw OAuth tokens, cookies, upstream response bodies, and
stack traces are not returned. Common codes:

| Code | HTTP | Meaning |
|---|---:|---|
| `VALIDATION_ERROR` | 400 | Request validation failed |
| `PLATFORM_VALIDATION` | 400 | Platform-specific limit/requirement failed |
| `ACCOUNT_NOT_CONNECTED` | 400 | No active account for the platform |
| `ACCOUNT_SELECTION_REQUIRED` | 400 | Multiple accounts connected; pass `accountId` |
| `MEDIA_UPLOAD_REQUIRED` | 400 | Remote media URLs are not fetched; upload first |
| `NOT_FOUND` | 404 | Resource not found or not owned by the caller |
| `UNCERTAIN_DELIVERY` | 409 | Retrying may duplicate a post; confirm explicitly |
| `FILE_TOO_LARGE` | 413 | Image exceeds 10 MB |
| `PLATFORM_RATE_LIMITED` | 429 | Provider rate limit; retry later |
| `RATE_LIMITED` | 429 | Authentication/API rate limit; retry later |
| `CSRF_REQUIRED` | 403 | Cookie-authenticated write lacked a valid CSRF token |
| `INVALID_CREDENTIALS` | 401 | Generic login failure (does not reveal which field failed) |
| `MISSING_TARGETS` | 400 | A draft has no destination yet; attach an account first |
| `PLATFORM_NOT_CONFIGURED` | 503 | Missing developer credentials |
| `BROWSER_BRIDGE_DISABLED` | 503 | Optional bridge is disabled |

## Health

`GET /health` (also `GET /api/v1/health`)

```json
{
  "status": "ok",
  "checks": { "database": "ok", "r2": "ok", "queue": "ok" }
}
```

## Owner authentication

| Method | Path | Purpose |
|---|---|---|
| GET | `/auth/admin/session` | Public `{authenticated, passwordConfigured}` probe |
| POST | `/auth/admin/setup` | First-time password setup; requires Bearer `SAP_API_KEY` |
| POST | `/auth/admin/login` | `{email,password}`; sets session + CSRF cookies |
| POST | `/auth/admin/logout` | Revokes the current session; session + CSRF |
| POST | `/auth/admin/reset` | Emergency reset; Bearer `SAP_API_KEY`; revokes all sessions |
| PATCH | `/auth/admin/password` | Change password; session + CSRF + `currentPassword` |

Passwords must be at least 12 characters and include three of: lowercase,
uppercase, number, symbol. Login is limited per IP and per account. Tokens and
password hashes are never returned. Setup is unavailable after the first
credential exists; use reset or the authenticated password-change endpoint.

Cookie-authenticated unsafe requests must echo the readable `sap_csrf` cookie in
`X-CSRF-Token`. The session cookie itself is HttpOnly. Browser clients must send
credentials with same-origin requests.

## Accounts

| Method | Path | Purpose |
|---|---|---|
| GET | `/accounts` | List connected accounts, tokens removed |
| GET | `/accounts/:id` | One account |
| GET | `/accounts/:id/boards` | Pinterest boards |
| PATCH | `/accounts/:id` | `{ "selectedBoardId": "..." }` for Pinterest |
| POST | `/accounts/connect` | `{ "platform": "x", "state": "..." }`; returns authorization URL |
| DELETE | `/accounts/:id` | Disconnect and delete stored credentials |

OAuth callbacks (public, protected by OAuth state/request token):

`GET /api/v1/auth/{x|facebook|pinterest}/callback`

## Integrations

| Method | Path | Purpose |
|---|---|---|
| GET | `/integrations` | Configuration, capabilities, connection counts, bridge status |
| GET | `/integrations/:platform` | One platform with account metadata |
| POST | `/integrations/:platform/connect` | Start OAuth |
| POST | `/integrations/:platform/disconnect` | `{ "accountId": "..." }` |

Platforms are always reported as `official-api`. Browser automation is never used
as a substitute for an available official API.

## Media

Media must be uploaded before it is referenced by a post.

### Upload

```http
POST /api/v1/media
Content-Type: multipart/form-data

file=<image>
```

Allowed: JPEG, PNG, WebP, GIF; maximum 10 MB. Returns:

```json
{ "media": { "id": "...", "filename": "image.jpg", "contentType": "image/jpeg", "r2Url": "https://.../media/media/..." } }
```

The media content URL is unguessable (random R2 key) and read-only. Media
listing and deletion require authentication. Remote media URLs are rejected by
post creation to prevent server-side request forgery.

| Method | Path | Purpose |
|---|---|---|
| GET | `/media` | List caller's media |
| GET | `/media/:id` | Media metadata |
| DELETE | `/media/:id` | Delete R2 object and metadata |

## Create a unified post

`POST /posts`

Headers: `Idempotency-Key` (optional; body `idempotencyKey` also accepted).

```json
{
  "text": "Our new product is now available.",
  "platforms": ["x", "facebook", "pinterest"],
  "mediaIds": ["media-id"],
  "scheduledAt": null,
  "platformOverrides": {
    "x": { "text": "Short version for X." },
    "facebook": { "text": "Longer Facebook description.", "link": "https://example.com" },
    "pinterest": {
      "title": "Product title",
      "description": "Pinterest description",
      "boardId": "board-id",
      "link": "https://example.com/product"
    }
  }
}
```

Instead of `platforms`, explicit targets may be supplied:

```json
{
  "targets": [
    { "platform": "x", "accountId": "account-id" },
    { "platform": "facebook", "accountId": "page-account-id" }
  ]
}
```

Rules:

- At least one platform/target is required.
- If exactly one active account exists for a platform it is selected
  automatically. Multiple accounts require `accountId`.
- X text ≤ 280 characters, at most 4 images.
- Facebook text ≤ 63,206 characters.
- Pinterest requires at least one uploaded image, a board ID, a title ≤ 100
  characters, and a description ≤ 500 characters.
- `scheduledAt` must be a future ISO-8601 timestamp. If present, the post is
  scheduled. Use `POST /publish` or `POST /posts/:id/publish` for immediate
  publishing.
- The same idempotency key never creates a second post; the existing post is
  returned with `idempotentReplay: true`.

Response (`201` for a new post, `200` for replay):

```json
{
  "post": { "id": "...", "status": "draft" },
  "targets": [{ "id": "...", "platform": "x", "accountId": "..." }],
  "jobIds": [],
  "idempotentReplay": false
}
```

| Method | Path | Purpose |
|---|---|---|
| GET | `/posts?status=&limit=&offset=` | List posts |
| GET | `/posts/:id` | One post |
| PATCH | `/posts/:id` | Update content/schedule/overrides |
| DELETE | `/posts/:id` | Delete post |
| POST | `/posts/:id/publish` | Publish now |
| POST | `/posts/:id/schedule` | `{ "scheduledAt": "..." }` |
| POST | `/posts/:id/cancel` | Cancel pending deliveries; returns `409 ACTIVE_DELIVERY` if a worker holds a fresh claim |
| GET | `/posts/:id/deliveries` | Per-platform delivery records |
| GET | `/posts/deliveries/recent?limit=` | Recent delivery feed |
| POST | `/posts/:id/deliveries/:targetId/retry` | Retry one delivery |

## One-shot publish

`POST /publish`

Either:

```json
{ "postId": "existing-post-id" }
```

or the same body accepted by `POST /posts`. If `scheduledAt` or
`status: "scheduled"` is present, the post is scheduled. Otherwise it is created
and published immediately.

`GET /publish/:jobId` returns the job, post, and its current delivery.

## Delivery states

| State | Meaning |
|---|---|
| `draft` | Not scheduled or published |
| `scheduled` | Durable job exists, not yet due |
| `queued` | Enqueued / due soon |
| `processing` | Adapter is publishing |
| `published` | Platform returned a remote post ID/URL |
| `failed` | Terminal provider failure |
| `retrying` | Backoff retry pending |
| `cancelled` | Cancelled by user |
| `uncertain` | No response received; the platform may have accepted the post |

`GET /posts/:id/deliveries`:

```json
{
  "post": { "id": "..." },
  "partial": true,
  "deliveries": [
    {
      "target": { "platform": "x", "status": "published", "platformUrl": "https://x.com/..." },
      "state": "published",
      "job": { "status": "completed", "attempt": 1, "maxAttempts": 5 },
      "attempts": [
        { "attempt": 1, "status": "started", "startedAt": "..." },
        { "attempt": 1, "status": "success", "startedAt": "...", "finishedAt": "..." }
      ]
    },
    {
      "target": { "platform": "pinterest", "status": "failed", "uncertainAt": "..." },
      "state": "uncertain",
      "job": { "status": "dlq", "attempt": 1, "maxAttempts": 5 },
      "attempts": [{ "attempt": 1, "status": "uncertain", "errorCode": "UNCERTAIN" }]
    }
  ]
}
```

`partial` is true when at least one target succeeded and at least one failed.

## Retries

Normal retryable failures use exponential backoff (1m, 2m, 4m, 8m, 16m, capped
at 1h, maximum 5 attempts). A terminal failure or exhausted retry moves the job
to the DLQ.

An `uncertain` delivery is **never retried automatically**. To retry explicitly:

```http
POST /api/v1/posts/:id/deliveries/:targetId/retry
Content-Type: application/json

{ "confirmUncertain": true }
```

The dashboard asks for confirmation first. This protects against duplicate
public posts after a timeout. Explicit `POST /posts/:id/publish` or
`POST /posts/:id/schedule` also recovers terminal DLQ jobs while preserving the
same job ID and idempotency key; recovery is refused and marked `uncertain` if
an open platform attempt exists.

Queue endpoints:

| Method | Path | Purpose |
|---|---|---|
| GET | `/queue` | Caller-scoped counts and recent jobs |
| GET | `/queue/dlq` | Caller-scoped terminal DLQ jobs with target uncertainty metadata |
| POST | `/queue/retry/:id` | Retry a failed/DLQ job; `confirmUncertain` required for uncertain |

## Optional browser bridge

The bridge is disabled by default. These endpoints return a disabled status when
not configured. They never expose cookies, profile files, or bridge credentials.

| Method | Path | Purpose |
|---|---|---|
| GET | `/browser/status` | Enabled/configured/online status |
| GET | `/browser/profiles` | Profile metadata |
| POST | `/browser/profiles` | `{ "platform": "x", "label": "..." }` |
| POST | `/browser/profiles/:id/{start|stop|reauth}` | Session lifecycle |
| DELETE | `/browser/profiles/:id` | Close and delete isolated profile |
| GET | `/browser/jobs` | Recent browser jobs |
| POST | `/browser/jobs` | `{ "profileId": "...", "kind": "session_check" }` or `verify_url` with allow-listed URL |
| GET | `/browser/jobs/:id` | Job status |
| POST | `/browser/jobs/:id/cancel` | Cancel |

See [BROWSER_BRIDGE.md](./BROWSER_BRIDGE.md).

## Idempotency

- `POST /posts` and `POST /publish` accept `Idempotency-Key` or
  `idempotencyKey`.
- Post creation is protected by a unique D1 key.
- Publish jobs use a deterministic per-target key
  (`<postId>:target:<targetId>`), so repeated publish/schedule calls do not
  create duplicate jobs.
- Queue redelivery is safe: completed/DLQ/uncertain jobs are skipped.
