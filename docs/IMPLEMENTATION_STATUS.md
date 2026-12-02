# Implementation Status

Date: 2026-12-02
Branch: `integration/research-and-secure-browser-bridge`
Base: `main` @ `2758f7b`

This work is **not merged and not deployed**. `main` and production remain
unchanged pending authorization.

## Status by feature

| Feature | Status | Evidence / limitation |
|---|---|---|
| Reference repository comparison | IMPLEMENTED | `docs/REFERENCE_REPOSITORIES_ANALYSIS.md` |
| Unified post request (`platforms` / `targets`) | IMPLEMENTED AND TESTED | `backend/src/services/publishing.ts`, `backend/tests/publishing.test.ts` |
| Per-platform overrides | IMPLEMENTED AND TESTED | `posts.platform_overrides`, adapter resolution, validation tests |
| Independent delivery records | IMPLEMENTED AND TESTED | Targets + `delivery_attempts` + deliveries endpoint |
| Partial success reporting | IMPLEMENTED AND TESTED | `partial` computed from per-target states |
| Idempotent post creation | IMPLEMENTED AND TESTED | Unique idempotency key + replay test |
| Idempotent job creation | IMPLEMENTED AND TESTED | Deterministic per-target job keys |
| Retry/backoff/DLQ | IMPLEMENTED AND TESTED | Existing scheduler retained, attempt history added |
| Uncertain timeout handling | IMPLEMENTED AND TESTED | `uncertain` target state, DLQ, no auto-retry, explicit confirmation |
| Media upload (R2) | IMPLEMENTED BUT NOT PRODUCTION-VERIFIED | multipart endpoint, private R2 write, unguessable read route; remote deploy not run |
| Integrations status API | IMPLEMENTED AND TESTED | `/api/v1/integrations`; configuration/account status |
| Pinterest board selection | IMPLEMENTED | boards endpoint + `PATCH /accounts/:id` + composer board picker; no live OAuth test |
| Unified composer UI | IMPLEMENTED | Typecheck, lint, build pass; not production-verified |
| Delivery monitor UI | IMPLEMENTED | Per-platform states, attempts, remote URL, safe retry |
| API documentation page | IMPLEMENTED | `/dashboard` page + `docs/API.md` |
| Optional browser bridge | IMPLEMENTED BUT NOT PRODUCTION-VERIFIED | Node/Playwright service, HMAC auth, isolated profiles, tests; Chromium not run here |
| Browser bridge dashboard | IMPLEMENTED | status, profiles, lifecycle, jobs; disabled state shown clearly |
| D1 migration 0002 | IMPLEMENTED | Applied to a local SQLite copy of 0001 successfully; not applied remotely |
| CI update | IMPLEMENTED | Added bridge test job; not yet run on GitHub |
| Deploy workflow secret sync | IMPLEMENTED | Optional bridge secrets added; deployment not run |
| Production deployment | NOT RUN | Requires explicit authorization; no secrets added here |
| Live OAuth account connection | BLOCKED BY EXTERNAL CREDENTIALS | No X/Meta/Pinterest developer credentials configured |
| Live publish test | BLOCKED BY EXTERNAL CREDENTIALS + AUTHORIZATION | No connected account; no explicit permission to publish |
| AI generation | BLOCKED BY EXTERNAL CREDENTIALS | No OpenAI/Anthropic/Gemini key configured |
| Meta/Pinterest app review | BLOCKED BY PLATFORM APPROVAL | External review process |
| Browser publishing automation | NOT IMPLEMENTED (intentional) | Official APIs exist; private/undocumented endpoints are out of scope |

## Verification performed

```text
backend:  typecheck pass, lint pass, 71/71 tests pass
frontend: typecheck pass, lint pass, 11/11 tests pass, production build pass
browser-bridge: 6/6 node:test tests pass
migration 0001+0002: applied successfully to a local SQLite test database
```

Not performed:

- no deployment;
- no remote D1 migration;
- no live OAuth;
- no real public post;
- no Playwright/Chromium session;
- no production screenshot of the new views.

## Required secrets for full operation

Worker / GitHub Secrets:

- Required: `SAP_API_KEY`, `ENCRYPTION_KEY`
- Platform (add only the ones you use):
  - `TWITTER_CONSUMER_KEY`, `TWITTER_CONSUMER_SECRET`
  - `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`
  - `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET`
- AI (at least one if using AI features): `OPENAI_API_KEY` or
  `ANTHROPIC_API_KEY` or `GEMINI_API_KEY`
- Optional browser bridge: `BROWSER_BRIDGE_ENABLED=true`,
  `BROWSER_BRIDGE_URL`, `BROWSER_BRIDGE_SECRET`

Bridge process:

- `BRIDGE_ENABLED=true`, `BRIDGE_SECRET` (same value as Worker), private
  `BRIDGE_DATA_DIR`.

## Next steps (needs user action)

1. Review and merge the PR after CI passes.
2. Add OAuth app credentials and register callbacks:
   `https://<worker-host>/api/v1/auth/{x|facebook|pinterest}/callback`.
3. Add an AI key if AI generation is required.
4. Run the manual **Deploy to Cloudflare** workflow to apply migration 0002 and
   sync secrets.
5. Connect accounts, select a Pinterest board, and run one controlled publish
   test only after explicit authorization.
6. If browser session verification is genuinely required, deploy the separate
   bridge on a private host and enable it; never expose it publicly.
