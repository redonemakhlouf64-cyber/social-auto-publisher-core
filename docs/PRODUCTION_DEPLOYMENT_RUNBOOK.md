# Production Deployment Runbook — social-auto-publisher-core

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Branch:** `main` (post-merge)
**Latest commit:** `d83b4d0`
**Date:** 2026-12-03

This runbook covers **Phase C (Database Migration Plan)** and **Phase D (Worker Release Plan)**.

---

## Phase C — Database Migration Plan

### Migration Order

```text
0001_initial.sql          ← Already applied remotely (baseline)
0002_unified_publishing.sql  ← TO APPLY (additive)
0003_rate_limits.sql         ← TO APPLY (additive)
```

### Pre-Migration Checklist

- [ ] CI green on `main` (`d83b4d0`)
- [ ] Owner explicit approval for **Applying Migrations 0002 + 0003**
- [ ] Cloudflare Dashboard → D1 → `social-auto-publisher-core` → verify current migration status
- [ ] Backup strategy documented (see below)

### Migration Commands

#### Option A: Via Deploy Workflow (Recommended)
```bash
# In GitHub Actions: Run "Deploy to Cloudflare" workflow
# Inputs: skip_migrations = false (default), workers_only = false (default)
# This runs:
#   wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml
```

#### Option B: Manual (if workflow unavailable)
```bash
# Prerequisites:
# - wrangler installed (npm install -g wrangler)
# - CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID env vars set
# - wrangler.toml in repository root

# Apply migrations
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml

# Verify
wrangler d1 migrations list social-auto-publisher-core --remote --config ./wrangler.toml
```

**Expected output after apply:**
```
0001_initial.sql
0002_unified_publishing.sql
0003_rate_limits.sql
```

### Migration Details

#### 0002_unified_publishing.sql — Additive Only

| Change | Type | Risk |
|--------|------|------|
| `ALTER TABLE posts ADD COLUMN platform_overrides TEXT` | Add column | ✅ Low — `NULL` default, app handles `NULL` |
| `ALTER TABLE post_platform_targets ADD COLUMN uncertain_at TEXT` | Add column | ✅ Low — `NULL` default, app treats as "not uncertain" |
| `ALTER TABLE post_platform_targets ADD COLUMN idempotency_key TEXT` | Add column | ✅ Low — `NULL` default, unique index handles duplicates |
| `ALTER TABLE publish_jobs ADD COLUMN idempotency_key TEXT` | Add column | ✅ Low — `NULL` default, unique index handles duplicates |
| `ALTER TABLE publish_logs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0` | Add column | ✅ Low — default 0, existing rows get 0 |
| `CREATE UNIQUE INDEX idx_targets_idempotency` | Add index | ✅ Low — `IF NOT EXISTS` |
| `CREATE UNIQUE INDEX idx_jobs_idempotency` | Add index | ✅ Low — `IF NOT EXISTS` |
| `CREATE TABLE delivery_attempts` | New table | ✅ Low — `IF NOT EXISTS`, no FK to existing data |
| `CREATE TABLE browser_profiles` | New table | ✅ Low — `IF NOT EXISTS` |
| `CREATE TABLE browser_jobs` | New table | ✅ Low — `IF NOT EXISTS` |

**Rollback:** `DROP TABLE delivery_attempts, browser_profiles, browser_jobs; ALTER TABLE posts DROP COLUMN platform_overrides; ...` — but **forward-fix preferred** (see Rollback Runbook).

#### 0003_rate_limits.sql — Additive Only

| Change | Type | Risk |
|--------|------|------|
| `CREATE TABLE rate_limits` | New table | ✅ Low — `IF NOT EXISTS`, no FK dependencies |
| `CREATE INDEX idx_rate_limits_expires` | Add index | ✅ Low — `IF NOT EXISTS` |

**Rollback:** `DROP TABLE rate_limits;` — no data loss (in-memory fallback handles outage).

### Repeated Application Safety

- All `CREATE TABLE` use `IF NOT EXISTS`
- All `ALTER TABLE ... ADD COLUMN` are idempotent on SQLite/D1 (no error if column exists)
- All `CREATE INDEX` use `IF NOT EXISTS`
- Wrangler tracks applied migrations in `d1_migrations` table — only pending migrations run.

### Fresh Local Database Test

```bash
# Create test DB
wrangler d1 create social-auto-publisher-core-test --config ./wrangler.toml
# Update wrangler.toml database_id temporarily, or use --local

# Apply all migrations
wrangler d1 migrations apply social-auto-publisher-core-test --local --config ./wrangler.toml

# Verify schema
wrangler d1 execute social-auto-publisher-core-test --local --command="SELECT name FROM sqlite_master WHERE type='table' ORDER BY name" --config ./wrangler.toml
```

Expected tables:
```
audit_logs
api_keys
browser_jobs
browser_profiles
delivery_attempts
media
posts
post_platform_targets
publish_jobs
publish_logs
rate_limits
settings
social_accounts
users
```

### Staging Database Test (if available)

If a staging D1 database exists:
```bash
wrangler d1 migrations apply social-auto-publisher-core-staging --remote --config ./wrangler.toml
wrangler d1 migrations list social-auto-publisher-core-staging --remote --config ./wrangler.toml
```

### Application Compatibility

| Schema Version | Worker Version | Compatible? |
|----------------|----------------|-------------|
| 0001 only (pre-migration) | Old Worker (no new cols) | ✅ Yes |
| 0001+0002+0003 | Old Worker (no new cols) | ✅ Yes — new cols are `NULL`, app handles gracefully |
| 0001 only | New Worker (writes new cols) | ⚠️ No — Worker expects columns to exist |
| 0001+0002+0003 | New Worker | ✅ Yes — **Target state** |

**Rule:** Apply migrations **before** deploying new Worker. The deploy workflow does this automatically.

### Backup & Restore Procedure

**D1 has no user-initiated snapshots.** Backup strategy:

1. **Schema backup** (always available): Migration files in `backend/migrations/`
2. **Data export** (before migration):
   ```bash
   # Export all tables to SQL
   wrangler d1 execute social-auto-publisher-core --remote --command=".dump" > backup-$(date +%Y%m%d).sql
   ```
3. **Restore to fresh DB:**
   ```bash
   wrangler d1 create social-auto-publisher-core-restore --remote
   wrangler d1 execute social-auto-publisher-core-restore --remote --file=backup-YYYYMMDD.sql
   wrangler d1 migrations apply social-auto-publisher-core-restore --remote
   ```

---

## Phase D — Worker Release Plan

### Build Verification

```bash
cd /data/data/com.termux/files/home/social-auto-publisher-core-inspect

# Backend
cd backend && npm run typecheck && npm run lint && npm test

# Frontend
cd ../frontend && npm run typecheck && npm run lint && npm test && npm run build

# Browser Bridge
cd ../browser-bridge && npm test
```

All must pass (verified: 112 backend, 11 frontend, 6 bridge tests pass).

### Release Artifacts

| Artifact | Location | Built By |
|----------|----------|----------|
| Worker JS | `backend/src/index.ts` → Wrangler bundles | `wrangler deploy` |
| Frontend assets | `frontend/dist/` | `npm run build` (Vite) |
| Browser Bridge | `browser-bridge/` (Docker) | `docker build` (separate deploy) |

### Deployment Methods

#### Method 1: GitHub Actions Deploy Workflow (Standard)

```yaml
# Trigger: workflow_dispatch
# Environment: production (requires approval)
# Inputs:
#   skip_migrations: false
#   workers_only: false
```

**Steps executed by workflow:**
1. Verify `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` secrets
2. Preflight token scopes (D1, R2, Queues, Workers Scripts)
3. Install Wrangler
4. Verify backend (typecheck, lint, test)
5. Build frontend (install, typecheck, lint, test, build)
6. **Apply D1 migrations** (0002, 0003)
7. Deploy Worker: `wrangler deploy --config ./wrangler.toml --minify`
8. Sync Worker secrets from GitHub Secrets
9. Smoke test `/api/v1/health` (5 retries)

**To run:**
```bash
# In GitHub UI: Actions → Deploy to Cloudflare → Run workflow
# Or via gh CLI:
gh workflow run "Deploy to Cloudflare" --ref main
```

#### Method 2: Manual Wrangler Deploy (Emergency / Hotfix)

```bash
# Prerequisites
export CLOUDFLARE_API_TOKEN="..."
export CLOUDFLARE_ACCOUNT_ID="..."

# 1. Apply migrations (if not already)
wrangler d1 migrations apply social-auto-publisher-core --remote --config ./wrangler.toml

# 2. Build frontend
cd frontend && npm install && npm run build

# 3. Deploy Worker
cd ..
wrangler deploy --config ./wrangler.toml --minify

# 4. Sync secrets (run for each secret)
wrangler secret put SAP_API_KEY --config ./wrangler.toml
wrangler secret put ENCRYPTION_KEY --config ./wrangler.toml
wrangler secret put APP_URL --config ./wrangler.toml
# ... platform secrets, AI secrets, bridge secrets

# 5. Smoke test
curl -fsS https://<worker-url>/api/v1/health
```

### Gradual Deployment

**Cloudflare Workers does not support native gradual rollout (canary/percentage).** Options:

| Approach | Description |
|----------|-------------|
| **Full deploy + quick rollback** | Deploy new version; if issues, `wrangler rollback` (instant). |
| **Separate hostname** | Deploy to `staging.<domain>.workers.dev` first, test, then promote. |
| **Feature flags** | Use `FLAGSHIP` binding or KV-based flags to gate new behavior. |

**Current setup:** Full deploy with instant rollback capability. No percentage-based canary configured.

### Version Tracking

**Every deploy creates a new Worker version.**

```bash
# List versions
wrangler versions list --config ./wrangler.toml

# Current version
wrangler versions list --config ./wrangler.toml | head -5
```

**Record:**
- **Old version ID:** (from before deploy)
- **New version ID:** (from deploy output / `wrangler versions list`)

### Smoke Tests (Post-Deploy)

```bash
BASE="https://<worker-url>"

# 1. Health
curl -fsS "$BASE/api/v1/health" | jq '.status == "ok"'

# 2. Auth (requires SAP_API_KEY)
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts" | jq '.integrations'

# 3. D1 connectivity (via accounts list)
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/accounts" | jq 'length >= 0'

# 4. R2 media list (empty is OK)
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/media" | jq '.media | length >= 0'

# 5. Queue status
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/queue" | jq '.queue'

# 6. Rate limit headers
curl -fsS -H "Authorization: Bearer $SAP_API_KEY" "$BASE/api/v1/health" -I | grep -i "x-ratelimit"

# 7. Dashboard loads
curl -fsS "$BASE/" | grep -q "social-auto-publisher-core"
```

All must pass before proceeding.

---

## Approval Gates (MANDATORY)

| Gate | Command / Action | Owner Approval Required |
|------|------------------|-------------------------|
| **1. Apply Migrations 0002+0003** | `wrangler d1 migrations apply ... --remote` | ✅ YES |
| **2. Deploy Worker** | Run Deploy workflow or `wrangler deploy` | ✅ YES |
| **3. Change Secrets/Bindings** | Dashboard or `wrangler secret put` | ✅ YES |
| **4. Connect OAuth Accounts** | Dashboard → Integrations → Connect | ✅ Owner Action |
| **5. Publish Real Content** | Dashboard Composer → Publish | ✅ YES |

**Approval for one gate does not authorize others.**

---

## Next: Phase E — Security and Credential Preflight