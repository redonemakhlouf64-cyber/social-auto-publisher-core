# Optional Isolated Browser Bridge

The browser bridge is a **separate, optional Node.js service**. It is not part of
the Cloudflare Worker and is disabled by default. Official API publishing for X,
Facebook Pages, and Pinterest never depends on it.

## Scope and safety boundary

The bridge currently supports only:

- `session_check`: open the platform home page in an isolated profile and report
  whether an authenticated session exists.
- `verify_url`: open an allow-listed platform URL (for example a published post)
  and return its final URL, HTTP status, and title.

It intentionally does **not** publish through browser automation or private
endpoints. X, Facebook, and Pinterest all have official publishing APIs in this
project, so browser publishing would add risk without a legitimate need.

The bridge does not:

- read the user's personal Chrome/ Chromium profile;
- extract cookies or passwords from another profile;
- bypass CAPTCHA, 2FA, anti-bot controls, or rate limits;
- accept arbitrary URLs or shell commands;
- return raw cookies or profile contents through its API.

Browser automation can violate platform terms if used to bypass developer
requirements. Do not enable it for a workflow that the platform's official API
already supports.

## Architecture

```
Dashboard
   │
   ▼
Cloudflare Worker  ── HMAC-signed HTTPS ──►  browser-bridge (Node + Playwright)
   │                                              │
   ├── D1 metadata mirror                         ├── data/profiles.json (0600)
   ├── R2 media                                   ├── data/jobs.json (0600)
   └── official APIs                              └── data/profiles/<id>/ (0700)
```

- Each profile has a dedicated persistent Chromium user-data directory.
- Profile metadata is mirrored in D1, but profile contents stay on the bridge host.
- The Worker treats the bridge as an external dependency that can fail.
- If the bridge is offline, `/api/v1/browser/status` reports `offline`/`disabled`;
  all official API publishing continues normally.

## Service authentication

Every Worker → bridge request is signed:

```
HMAC-SHA256(
  BRIDGE_SECRET,
  timestamp + "." + nonce + "." + METHOD + "." + path + "." + rawBody
)
```

Headers:

```http
X-Bridge-Timestamp: <unix-ms>
X-Bridge-Nonce: <uuid>
X-Bridge-Signature: <hex>
```

The bridge rejects stale timestamps (default 5 minutes), reused nonces, invalid
signatures, oversized bodies, and requests above the rate limit. Rotate the
secret by updating both sides and restarting the bridge.

## Environment

Bridge process:

| Variable | Required | Purpose |
|---|---|---|
| `BRIDGE_ENABLED=true` | Yes | Explicit opt-in; the process refuses to start without it |
| `BRIDGE_SECRET` | Yes | Shared HMAC secret, at least 32 characters |
| `BRIDGE_HOST` | No | Default `127.0.0.1`; bind to a private interface |
| `BRIDGE_PORT` | No | Default `8788` |
| `BRIDGE_DATA_DIR` | No | Default `./data`; must be private |
| `BRIDGE_HEADLESS` | No | Default `true`; set `false` for interactive reauth with a display |
| `BRIDGE_CHROMIUM_EXECUTABLE` | No | Explicit Chromium path |
| `BRIDGE_RATE_LIMIT_PER_MINUTE` | No | Default `60` |
| `BRIDGE_JOB_TIMEOUT_MS` | No | Default `120000` |

Worker secrets:

| Variable | Purpose |
|---|---|
| `BROWSER_BRIDGE_ENABLED` | Must be exactly `true` to enable proxying |
| `BROWSER_BRIDGE_URL` | Private bridge URL, for example `https://bridge.internal` |
| `BROWSER_BRIDGE_SECRET` | Same shared secret |

Never put these values in frontend code or repository files.

## Run locally

```bash
cd browser-bridge
npm install
npx playwright install chromium

export BRIDGE_ENABLED=true
export BRIDGE_SECRET="$(openssl rand -hex 32)"
export BRIDGE_DATA_DIR="$HOME/.local/share/sap-browser-bridge"
export BRIDGE_HEADLESS=true
npm start
```

Then configure the Worker secrets and enable the bridge in **Browser Bridge** in
the dashboard. Create a profile, run a session check, and use reauthentication
only on a host with a display (or an isolated VNC/Xvfb session).

## Tests

```bash
cd browser-bridge
npm test
```

The tests cover HMAC signing/replay rejection, URL allow-listing, profile
directory isolation/permissions, path redaction, and restart recovery marking
interrupted jobs `uncertain`, not successful. They do not launch Chromium.

## Deployment notes

- Run on a Linux VPS or container with Chromium and a persistent private volume.
- A minimal image is provided in `browser-bridge/Dockerfile`; it installs
  Chromium and refuses to start unless `BRIDGE_ENABLED=true`. Mount `/data` as a
  private volume and pass `BRIDGE_SECRET` at runtime, never in the image.

  ```bash
  docker build -t sap-browser-bridge ./browser-bridge
  docker run --rm -p 127.0.0.1:8788:8788 \
    -e BRIDGE_ENABLED=true -e BRIDGE_SECRET="$(openssl rand -hex 32)" \
    -e BRIDGE_HEADLESS=true -v sap-bridge-data:/data sap-browser-bridge
  ```
- Do not expose the bridge port publicly. Use a private network, Cloudflare
  Tunnel, or an authenticated private service.
- The bridge must be able to reach the platform domains used for session checks.
- A headed reauthentication needs a display (Xvfb or VNC). Headless reauth is
  refused with `HEADED_BROWSER_REQUIRED`.
- Back up only profile metadata if needed; profile directories are credentials
  and must be protected like secrets. Deleting a profile removes its directory.
- `jobs.json` marks pending/processing jobs as `uncertain` after a restart; the
  operator must verify the platform before retrying.

## Known limitations

- Browser-based publishing is intentionally not implemented.
- Session-check heuristics use the presence of platform auth cookies internally;
  cookie values are never returned or logged.
- The bridge is not production-verified in the current Cloudflare-only
  environment because Playwright/Chromium is not installed on the Worker host.
- Platform approval and account eligibility still apply to official APIs.
