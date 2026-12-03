# Phase 3 activation and publishing readiness

This checklist is intentionally value-free. Never paste a secret into an issue,
chat, pull request, log, or shell history. Status below reflects the last
authorized production inspection; re-check names with `wrangler secret list`
(which shows names and timestamps, not values) before deployment.

## 1. Owner authentication

The branch adds:

- PBKDF2-HMAC-SHA256 password hashing (600,000 iterations, random 128-bit salt).
- Revocable server-side sessions stored in D1, with a 12-hour absolute lifetime
  and a 30-minute idle timeout.
- HttpOnly, Secure, SameSite=Lax session cookies.
- Double-submit CSRF protection for cookie-authenticated unsafe requests.
- Per-IP and per-account login rate limiting.
- API-key-protected first-time setup and emergency reset; no public registration
  and no default password.
- Existing `Authorization: Bearer <SAP_API_KEY>` clients remain supported.

First-time setup, after the migration and Worker deploy:

1. Open the dashboard on the Worker origin.
2. The first-run screen asks for an owner email, a password, and the existing
   `SAP_API_KEY`. The key is used only to authorize setup.
3. Sign in with the new email/password. The API key fallback remains available
   under “Use API key instead”.
4. Store the owner password in the owner's password manager. Do not send it by
   chat or email.

Password reset requires `SAP_API_KEY` and revokes every browser session. A
signed-in owner can change the password by supplying the current password.

Endpoint summary:

| Method | Path | Authorization |
|---|---|---|
| GET | `/api/v1/auth/admin/session` | Public status probe |
| POST | `/api/v1/auth/admin/setup` | Bearer `SAP_API_KEY`, only before first setup |
| POST | `/api/v1/auth/admin/login` | Public, rate-limited |
| POST | `/api/v1/auth/admin/logout` | Session + CSRF, idempotent |
| POST | `/api/v1/auth/admin/reset` | Bearer `SAP_API_KEY` |
| PATCH | `/api/v1/auth/admin/password` | Session + CSRF + current password |

## 2. Credential readiness

Inspect names only. Do not print values.

| Purpose | Name | Last known production state |
|---|---|---|
| Worker origin | `APP_URL` | Configured |
| Token encryption | `ENCRYPTION_KEY` | Configured — never rotate casually |
| API/machine auth | `SAP_API_KEY` | Configured |
| AI | `OPENAI_API_KEY` | Missing |
| AI | `ANTHROPIC_API_KEY` | Missing |
| AI | `GEMINI_API_KEY` | Missing |
| AI selection | `DEFAULT_AI_PROVIDER` | Optional |
| AI model | `DEFAULT_AI_MODEL` | Optional |
| X OAuth 1.0a | `TWITTER_CONSUMER_KEY` | Missing |
| X OAuth 1.0a | `TWITTER_CONSUMER_SECRET` | Missing |
| Facebook Pages | `FACEBOOK_APP_ID` | Missing |
| Facebook Pages | `FACEBOOK_APP_SECRET` | Missing |
| Pinterest | `PINTEREST_APP_ID` | Missing |
| Pinterest | `PINTEREST_APP_SECRET` | Missing |

At least one AI provider and at least one social platform are required for live
generation/publishing. Do not configure credentials for platforms you do not
intend to use.

## 3. OAuth application registration

Register these exact callback URLs in the official developer consoles:

- X: `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/x/callback`
  - OAuth 1.0a user context, read and write.
- Facebook Pages: `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/facebook/callback`
  - `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
  - Only Pages the owner administers.
- Pinterest: `https://social-auto-publisher-core.makhloufmohssine43.workers.dev/api/v1/auth/pinterest/callback`
  - `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read`.

If `APP_URL` is a custom domain, use that origin instead and keep the same paths.

## 4. Activation sequence

1. Add the missing secrets through the protected deployment workflow or
   `wrangler secret put <NAME>`. Never write values into the repository.
2. Deploy the reviewed commit through the two protected gates:
   `production-migrations` then `production-worker`.
3. Open the dashboard and complete owner password setup.
4. Confirm `/api/v1/ai/providers` shows the intended provider as configured.
5. Connect exactly one social account through the official OAuth flow.
6. Verify the account identity, scopes, encrypted persistence, and board/page
   selection. Do not expose tokens.
7. Create a draft, attach isolated test media, verify the calendar/schedule,
   cancel it, and verify no real post was published.
8. Propose exactly one live post and wait for explicit owner approval.

## 5. Live publishing approval template

Approval of a phase, a prompt, or “go ahead” is not approval to publish. The
owner must approve the exact values below.

```text
Platform:
Connected account (name / id):
Destination (Page / board / profile):
Exact text:
Media (file name and checksum):
Visibility:
Publish immediately or scheduled time (with timezone):
Approved by:
Approval timestamp:
```

If the platform result is ambiguous after an attempt, do not retry blindly.
Inspect the platform, then use the explicit reconcile endpoint with the real
platform post ID only after checking.

## 6. Known non-credential limitations

- The dashboard's API-key mode deliberately remains available as a fallback.
- Pinterest drafts may be incomplete; scheduling/publishing requires a board and
  at least one image.
- A platform-independent draft must have a target added before scheduling.
  Recreate it with the intended connected account if no target was selected.
- Token revocation is local deletion; platform-side revocation depends on the
  provider's official endpoints and owner action.
- No live AI or social integration can be called operational until real
  credentials and an owner-authorized account connection exist.
