/**
 * /api/v1/browser — optional isolated browser bridge.
 *
 * Disabled by default. When BROWSER_BRIDGE_ENABLED=true and a URL/secret are
 * configured, this proxies only allow-listed profile and session-verification
 * operations. It never exposes bridge credentials, cookies, or profile files.
 */

import type { Env, BrowserProfile, Platform } from '../../types';
import { PLATFORMS } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { BrowserBridgeClient, BridgeError } from '../../services/browserBridge';

type BridgeProfile = {
  id?: string;
  label?: string;
  platform?: string;
  status?: string;
  accountId?: string | null;
  lastCheckedAt?: string | null;
  lastError?: string | null;
};

function sanitizeProfile(p: BrowserProfile, bridge?: BridgeProfile | null) {
  return {
    id: p.id,
    platform: p.platform,
    accountId: p.accountId ?? null,
    label: p.label,
    status: p.status,
    lastCheckedAt: p.lastCheckedAt ?? null,
    lastError: p.lastError ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    bridgeStatus: bridge?.status ?? null,
  };
}

function mapStatus(value: unknown): BrowserProfile['status'] {
  switch (value) {
    case 'ready':
    case 'starting':
    case 'reauth_required':
    case 'error':
    case 'stopped':
      return value;
    default:
      return 'stopped';
  }
}

export function browserRoutes(env: Env) {
  const r = new Router();
  const bridge = new BrowserBridgeClient(env);

  const disabledResponse = (status = 200) =>
    json(
      {
        enabled: false,
        configured: BrowserBridgeClient.enabled(env),
        status: 'disabled',
        message: 'The optional browser bridge is disabled. Official API publishing works without it.',
      },
      status,
    );

  const requireBridge = () => {
    if (!BrowserBridgeClient.enabled(env)) {
      throw new ApiError(
        503,
        'BROWSER_BRIDGE_DISABLED',
        'The optional browser bridge is disabled. Set BROWSER_BRIDGE_ENABLED=true and configure its URL and secret.',
      );
    }
  };

  r.get('/status', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async () => {
      if (!BrowserBridgeClient.enabled(env)) return disabledResponse();
      try {
        const health = await bridge.health();
        return json({ enabled: true, configured: true, status: 'online', health });
      } catch (err) {
        const e = err as BridgeError;
        return json({
          enabled: true,
          configured: true,
          status: 'offline',
          error: { code: e.code || 'BRIDGE_OFFLINE', message: e.message || 'Browser bridge is offline.' },
        });
      }
    });
  });

  r.get('/profiles', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const stored = await c.db.listBrowserProfiles(c.userId);
      if (!BrowserBridgeClient.enabled(env)) {
        return json({ enabled: false, profiles: stored.map((p) => sanitizeProfile(p)) });
      }
      let bridgeProfiles: BridgeProfile[] = [];
      try {
        const result = await bridge.listProfiles();
        bridgeProfiles = Array.isArray(result.profiles) ? (result.profiles as BridgeProfile[]) : [];
      } catch {
        // Keep the D1 mirror readable while the bridge is offline.
      }
      return json({
        enabled: true,
        profiles: stored.map((p) =>
          sanitizeProfile(p, bridgeProfiles.find((bp) => bp.id === p.bridgeProfileId) ?? null),
        ),
      });
    });
  });

  r.post('/profiles', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      requireBridge();
      const body = await readJson(_innerReq);
      const platform = body.platform as Platform;
      if (!PLATFORMS.includes(platform)) throw new ApiError(400, 'INVALID_PLATFORM', 'Unsupported platform.');
      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
      if (!label) throw new ApiError(400, 'MISSING_LABEL', 'A profile label is required.');
      const accountId = typeof body.accountId === 'string' ? body.accountId : null;
      if (accountId) {
        const account = await c.db.getAccount(accountId);
        if (!account || account.userId !== c.userId || account.platform !== platform) {
          throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Connected account not found.');
        }
      }
      let created: { profile?: BridgeProfile };
      try {
        created = await bridge.createProfile({ platform, accountId, label });
      } catch (err) {
        throw bridgeError(err);
      }
      const bp = created.profile;
      if (!bp?.id) throw new ApiError(502, 'BRIDGE_ERROR', 'Browser bridge did not return a profile.');
      const id = await c.db.createBrowserProfile({
        userId: c.userId,
        platform,
        accountId,
        label,
        bridgeProfileId: bp.id,
        status: mapStatus(bp.status),
        lastCheckedAt: bp.lastCheckedAt ?? null,
        lastError: bp.lastError ?? null,
      });
      const profile = await c.db.getBrowserProfile(id);
      return json({ profile: profile ? sanitizeProfile(profile, bp) : null }, 201);
    });
  });

  r.post('/profiles/:id/:action', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      requireBridge();
      const action = ctx.params.action;
      if (!['start', 'stop', 'reauth'].includes(action)) throw new ApiError(404, 'NOT_FOUND', 'Unknown profile action.');
      const profile = await c.db.getBrowserProfile(ctx.params.id);
      if (!profile || profile.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Browser profile not found.');
      let result: Record<string, unknown>;
      try {
        result = await bridge.profileAction(profile.bridgeProfileId, action as 'start' | 'stop' | 'reauth');
      } catch (err) {
        throw bridgeError(err);
      }
      const newStatus = action === 'start' ? mapStatus(result.status ?? 'ready') : action === 'reauth' ? 'reauth_required' : 'stopped';
      await c.db.updateBrowserProfile(profile.id, {
        status: newStatus,
        lastError: null,
        lastCheckedAt: new Date().toISOString(),
      });
      const updated = await c.db.getBrowserProfile(profile.id);
      return json({ profile: updated ? sanitizeProfile(updated) : null, result });
    });
  });

  r.delete('/profiles/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const profile = await c.db.getBrowserProfile(ctx.params.id);
      if (!profile || profile.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Browser profile not found.');
      if (BrowserBridgeClient.enabled(env)) {
        try {
          await bridge.deleteProfile(profile.bridgeProfileId);
        } catch (err) {
          const e = err as BridgeError;
          if (e.code !== 'BRIDGE_OFFLINE' && e.code !== 'BRIDGE_TIMEOUT') throw bridgeError(err);
        }
      }
      await c.db.deleteBrowserProfile(profile.id);
      return json({ ok: true });
    });
  });

  r.get('/jobs', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      return json({ jobs: await c.db.listBrowserJobs(c.userId) });
    });
  });

  r.post('/jobs', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      requireBridge();
      const body = await readJson(_innerReq);
      const kind = body.kind;
      if (kind !== 'session_check' && kind !== 'verify_url') {
        throw new ApiError(400, 'INVALID_JOB_KIND', 'kind must be session_check or verify_url.');
      }
      const profile = await c.db.getBrowserProfile(body.profileId);
      if (!profile || profile.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Browser profile not found.');
      if (kind === 'verify_url') {
        const url = typeof body.url === 'string' ? body.url : '';
        if (!url) throw new ApiError(400, 'MISSING_URL', 'A URL is required for verify_url.');
      }
      let postId: string | null = null;
      let targetId: string | null = null;
      if (typeof body.postId === 'string' && body.postId) {
        const post = await c.db.getPost(body.postId);
        if (!post || post.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Post not found.');
        postId = post.id;
      }
      if (typeof body.targetId === 'string' && body.targetId) {
        const target = await c.db.getTarget(body.targetId);
        if (!target || (postId && target.postId !== postId)) throw new ApiError(404, 'NOT_FOUND', 'Delivery not found.');
        targetId = target.id;
      }
      let created: { job?: { id?: string; status?: string } };
      try {
        created = await bridge.createJob({
          profileId: profile.bridgeProfileId,
          kind,
          url: typeof body.url === 'string' ? body.url : undefined,
        });
      } catch (err) {
        throw bridgeError(err);
      }
      const bridgeJob = created.job;
      if (!bridgeJob?.id) throw new ApiError(502, 'BRIDGE_ERROR', 'Browser bridge did not return a job.');
      const id = await c.db.createBrowserJob({
        userId: c.userId,
        profileId: profile.id,
        postId,
        targetId,
        kind,
        status: 'pending',
        bridgeJobId: bridgeJob.id,
        resultUrl: null,
        errorCode: null,
        errorMessage: null,
      });
      return json({ job: await c.db.getBrowserJob(id) }, 201);
    });
  });

  r.get('/jobs/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const job = await c.db.getBrowserJob(ctx.params.id);
      if (!job || job.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Browser job not found.');
      let bridgeJob: Record<string, unknown> | null = null;
      if (BrowserBridgeClient.enabled(env) && job.bridgeJobId) {
        try {
          const result = await bridge.getJob(job.bridgeJobId);
          bridgeJob = result.job ?? null;
          if (bridgeJob) {
            const rawStatus = String(bridgeJob.status ?? '');
            const status =
              rawStatus === 'completed' ? 'completed'
              : rawStatus === 'failed' ? 'failed'
              : rawStatus === 'uncertain' ? 'uncertain'
              : rawStatus === 'cancelled' ? 'cancelled'
              : rawStatus === 'processing' ? 'processing'
              : 'pending';
            await c.db.updateBrowserJob(job.id, {
              status,
              resultUrl: typeof bridgeJob.resultUrl === 'string' ? bridgeJob.resultUrl : undefined,
              errorCode: typeof bridgeJob.errorCode === 'string' ? bridgeJob.errorCode : undefined,
              errorMessage: typeof bridgeJob.errorMessage === 'string' ? bridgeJob.errorMessage : undefined,
            });
          }
        } catch {
          // Return the D1 mirror if the bridge is temporarily offline.
        }
      }
      const updated = (await c.db.getBrowserJob(job.id)) ?? job;
      return json({ job: updated, bridgeJob });
    });
  });

  r.post('/jobs/:id/cancel', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const job = await c.db.getBrowserJob(ctx.params.id);
      if (!job || job.userId !== c.userId) throw new ApiError(404, 'NOT_FOUND', 'Browser job not found.');
      if (BrowserBridgeClient.enabled(env) && job.bridgeJobId) {
        try {
          await bridge.cancelJob(job.bridgeJobId);
        } catch (err) {
          const e = err as BridgeError;
          if (e.code !== 'BRIDGE_OFFLINE' && e.code !== 'BRIDGE_TIMEOUT') throw bridgeError(err);
        }
      }
      await c.db.updateBrowserJob(job.id, { status: 'cancelled' });
      return json({ ok: true });
    });
  });

  return r;
}

function bridgeError(err: unknown): ApiError {
  const e = err as BridgeError;
  if (e?.code === 'BRIDGE_NOT_CONFIGURED') return new ApiError(503, 'BROWSER_BRIDGE_DISABLED', e.message);
  return new ApiError(502, e?.code || 'BROWSER_BRIDGE_ERROR', 'The browser bridge request failed.');
}

async function readJson(req: Request): Promise<Record<string, any>> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new ApiError(415, 'INVALID_CONTENT_TYPE', 'Content-Type must be application/json.');
  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
    return body as Record<string, any>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
  }
}
