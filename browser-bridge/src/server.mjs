import http from 'node:http';
import { loadConfig } from './config.mjs';
import { createVerifier } from './auth.mjs';
import { BridgeStore, publicProfile, publicJob } from './store.mjs';
import { runSessionCheck, runVerifyUrl, startReauth, stopProfile } from './runner.mjs';
import { assertAllowedUrl } from './allowlist.mjs';

const PLATFORMS = new Set(['x', 'facebook', 'pinterest']);

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function apiError(res, status, code, message) {
  json(res, status, { error: { code, message } });
}

function publicProfileWithBridge(p) {
  return publicProfile(p);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large.'), { code: 'BODY_TOO_LARGE', status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sanitizeJob(job) {
  return publicJob(job);
}

export function createBridgeServer({ config, store }) {
  const verify = createVerifier({ secret: config.secret, ttlMs: config.signatureTtlMs });
  const rate = new Map();
  const jobsRunning = new Set();

  function rateLimited(ip) {
    const now = Date.now();
    const entry = rate.get(ip);
    if (!entry || now > entry.resetAt) {
      rate.set(ip, { count: 1, resetAt: now + 60000 });
      return false;
    }
    entry.count += 1;
    return entry.count > config.rateLimitPerMinute;
  }

  async function runJob(job) {
    if (jobsRunning.has(job.id)) return;
    jobsRunning.add(job.id);
    store.updateJob(job.id, { status: 'processing' });
    const profile = store.getProfile(job.profileId);
    if (!profile) {
      store.updateJob(job.id, { status: 'failed', errorCode: 'PROFILE_NOT_FOUND', errorMessage: 'Profile no longer exists.' });
      jobsRunning.delete(job.id);
      return;
    }
    try {
      const result = job.kind === 'session_check'
        ? await runSessionCheck(profile, config)
        : await runVerifyUrl(profile, config, job.url);
      const current = store.getJob(job.id);
      if (current?.cancelRequested) {
        store.updateJob(job.id, { status: 'cancelled', resultUrl: result.resultUrl ?? null });
      } else {
        store.updateJob(job.id, {
          status: 'completed',
          resultUrl: result.resultUrl ?? null,
          authenticated: result.authenticated ?? null,
          httpStatus: result.httpStatus ?? null,
          title: result.title ?? null,
          errorCode: null,
          errorMessage: null,
        });
      }
      store.updateProfile(profile.id, {
        status: result.authenticated ? 'ready' : 'reauth_required',
        lastCheckedAt: new Date().toISOString(),
        lastError: result.authenticated ? null : 'Sign-in is required for this profile.',
      });
    } catch (err) {
      const code = err?.code || 'BROWSER_JOB_FAILED';
      const message = String(err?.message || 'Browser job failed.').slice(0, 300);
      store.updateJob(job.id, {
        status: code === 'PROFILE_BUSY' ? 'failed' : 'failed',
        errorCode: code,
        errorMessage: message,
      });
      store.updateProfile(profile.id, {
        status: code === 'PLAYWRIGHT_MISSING' || code === 'HEADED_BROWSER_REQUIRED' ? 'error' : profile.status,
        lastError: message,
      });
    } finally {
      jobsRunning.delete(job.id);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const ip = req.socket.remoteAddress || 'unknown';
      if (rateLimited(ip)) return apiError(res, 429, 'RATE_LIMITED', 'Too many requests.');
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const path = url.pathname;
      const rawBody = req.method === 'GET' || req.method === 'HEAD' ? '' : await readBody(req, config.maxBodyBytes);
      const check = verify({
        timestamp: req.headers['x-bridge-timestamp'],
        nonce: req.headers['x-bridge-nonce'],
        signature: req.headers['x-bridge-signature'],
        method: req.method,
        path,
        body: rawBody,
      });
      if (!check.ok) return apiError(res, 401, check.code || 'UNAUTHORIZED', 'Invalid bridge signature.');

      let body = {};
      if (rawBody) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          return apiError(res, 400, 'INVALID_JSON', 'Request body is not valid JSON.');
        }
      }

      if (req.method === 'GET' && path === '/health') {
        return json(res, 200, {
          ok: true,
          service: 'social-auto-publisher-core-browser-bridge',
          enabled: true,
          profiles: store.listProfiles().length,
          jobs: store.listJobs(200).length,
          time: new Date().toISOString(),
        });
      }

      if (req.method === 'GET' && path === '/profiles') {
        return json(res, 200, { profiles: store.listProfiles().map(publicProfileWithBridge) });
      }

      if (req.method === 'POST' && path === '/profiles') {
        const platform = body.platform;
        if (!PLATFORMS.has(platform)) return apiError(res, 400, 'INVALID_PLATFORM', 'Unsupported platform.');
        const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
        if (!label) return apiError(res, 400, 'MISSING_LABEL', 'A profile label is required.');
        const accountId = typeof body.accountId === 'string' ? body.accountId : null;
        const profile = store.createProfile({ platform, accountId, label });
        return json(res, 201, { profile: publicProfile(profile) });
      }

      const profileMatch = path.match(/^\/profiles\/([0-9a-f-]+)(?:\/(start|stop|reauth))?$/i);
      if (profileMatch) {
        const profile = store.getProfile(profileMatch[1]);
        if (!profile) return apiError(res, 404, 'PROFILE_NOT_FOUND', 'Browser profile not found.');
        const action = profileMatch[2];

        if (req.method === 'DELETE' && !action) {
          await stopProfile(profile.id).catch(() => {});
          store.deleteProfile(profile.id);
          return json(res, 200, { ok: true });
        }

        if (req.method === 'POST' && action === 'stop') {
          await stopProfile(profile.id).catch(() => {});
          const updated = store.updateProfile(profile.id, { status: 'stopped', lastError: null });
          return json(res, 200, { status: updated.status, profile: publicProfile(updated) });
        }

        if (req.method === 'POST' && action === 'start') {
          try {
            const result = await runSessionCheck(profile, config);
            const status = result.authenticated ? 'ready' : 'reauth_required';
            const updated = store.updateProfile(profile.id, {
              status,
              lastCheckedAt: new Date().toISOString(),
              lastError: result.authenticated ? null : 'Sign-in is required for this profile.',
            });
            return json(res, 200, { status, authenticated: result.authenticated, profile: publicProfile(updated) });
          } catch (err) {
            const code = err?.code || 'BROWSER_START_FAILED';
            store.updateProfile(profile.id, { status: 'error', lastError: String(err?.message || 'Start failed.').slice(0, 300) });
            return apiError(res, code === 'PROFILE_BUSY' ? 409 : 502, code, String(err?.message || 'Browser start failed.').slice(0, 300));
          }
        }

        if (req.method === 'POST' && action === 'reauth') {
          try {
            const result = await startReauth(profile, config);
            store.updateProfile(profile.id, { status: 'reauth_required', lastCheckedAt: new Date().toISOString() });
            return json(res, 200, { status: 'reauth_required', ...result });
          } catch (err) {
            const code = err?.code || 'REAUTH_FAILED';
            return apiError(res, code === 'PROFILE_BUSY' ? 409 : 502, code, String(err?.message || 'Reauthentication failed.').slice(0, 300));
          }
        }
      }

      if (req.method === 'GET' && path === '/jobs') {
        return json(res, 200, { jobs: store.listJobs(50).map(sanitizeJob) });
      }

      if (req.method === 'POST' && path === '/jobs') {
        const profile = store.getProfile(body.profileId);
        if (!profile) return apiError(res, 404, 'PROFILE_NOT_FOUND', 'Browser profile not found.');
        const kind = body.kind;
        if (kind !== 'session_check' && kind !== 'verify_url') return apiError(res, 400, 'INVALID_JOB_KIND', 'Unsupported job kind.');
        let targetUrl = null;
        if (kind === 'verify_url') {
          try {
            targetUrl = assertAllowedUrl(profile.platform, body.url);
          } catch (err) {
            return apiError(res, 400, err?.message || 'URL_NOT_ALLOWED', 'The verification URL is not allowed for this platform.');
          }
        }
        if (jobsRunning.size >= 4) return apiError(res, 429, 'BRIDGE_BUSY', 'The bridge is busy. Retry later.');
        const job = store.createJob({ profileId: profile.id, kind, url: targetUrl });
        // Run asynchronously; the API returns immediately.
        setImmediate(() => runJob(job));
        return json(res, 202, { job: sanitizeJob(job) });
      }

      const jobMatch = path.match(/^\/jobs\/([0-9a-f-]+)(?:\/cancel)?$/i);
      if (jobMatch) {
        const job = store.getJob(jobMatch[1]);
        if (!job) return apiError(res, 404, 'JOB_NOT_FOUND', 'Browser job not found.');
        if (req.method === 'GET' && !path.endsWith('/cancel')) {
          return json(res, 200, { job: sanitizeJob(job) });
        }
        if (req.method === 'POST' && path.endsWith('/cancel')) {
          if (job.status === 'pending') {
            store.updateJob(job.id, { status: 'cancelled', cancelRequested: true });
          } else if (job.status === 'processing') {
            store.updateJob(job.id, { cancelRequested: true });
          }
          return json(res, 200, { ok: true, job: sanitizeJob(store.getJob(job.id)) });
        }
      }

      return apiError(res, 404, 'NOT_FOUND', 'Endpoint not found.');
    } catch (err) {
      const status = err?.status || 500;
      const code = err?.code || 'INTERNAL_ERROR';
      if (status >= 500) console.error('Bridge request failed:', code, String(err?.message || '').slice(0, 300));
      return apiError(res, status, code, status >= 500 ? 'The browser bridge request failed.' : String(err?.message || 'Request failed.'));
    }
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  if (!config.enabled) {
    console.error('Browser bridge is disabled. Set BRIDGE_ENABLED=true to start it.');
    process.exit(1);
  }
  if (!config.secret || config.secret.length < 32) {
    console.error('BRIDGE_SECRET must be set to at least 32 characters.');
    process.exit(1);
  }
  const store = new BridgeStore(config.dataDir);
  const server = createBridgeServer({ config, store });
  server.listen(config.port, config.host, () => {
    console.log(`Browser bridge listening on http://${config.host}:${config.port}`);
    console.log(`Data directory: ${config.dataDir} (profile contents are never returned by the API)`);
  });
}
