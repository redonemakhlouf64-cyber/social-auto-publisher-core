/**
 * /api/v1/integrations — platform configuration and OAuth status.
 *
 * Reports whether official developer credentials are configured. It never
 * reports credential values. Browser automation is never used to replace an
 * available official API.
 */

import type { Env, Platform, SocialAccount } from '../../types';
import { PLATFORMS } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { AccountService } from '../../services/accounts';
import { AdapterRegistry } from '../../adapters/registry';
import { BrowserBridgeClient } from '../../services/browserBridge';

type Capability = 'text' | 'images' | 'pages' | 'boards' | 'link';

const PLATFORM_META: Record<Platform, { name: string; capabilities: Capability[]; notes: string[] }> = {
  x: {
    name: 'X / Twitter',
    capabilities: ['text', 'images', 'link'],
    notes: ['Official X API v2 + OAuth 1.0a.', 'Up to four images per post.', 'No browser login or private endpoints.'],
  },
  facebook: {
    name: 'Facebook Pages',
    capabilities: ['text', 'images', 'pages', 'link'],
    notes: ['Official Meta Graph API.', 'Pages only; personal profiles are not supported.', 'App review may be required before public use.'],
  },
  pinterest: {
    name: 'Pinterest',
    capabilities: ['images', 'boards', 'link'],
    notes: ['Official Pinterest API v5.', 'A board must be selected.', 'Pins require an image.'],
  },
};

function configured(env: Env, platform: Platform): boolean {
  if (platform === 'x') return Boolean(env.TWITTER_CONSUMER_KEY && env.TWITTER_CONSUMER_SECRET);
  if (platform === 'facebook') return Boolean(env.FACEBOOK_APP_ID && env.FACEBOOK_APP_SECRET);
  return Boolean(env.PINTEREST_APP_ID && env.PINTEREST_APP_SECRET);
}

function callbackUrl(env: Env, platform: Platform): string | null {
  if (!env.APP_URL) return null;
  return `${env.APP_URL.replace(/\/$/, '')}/api/v1/auth/${platform}/callback`;
}

function accountView(a: SocialAccount) {
  return {
    id: a.id,
    platform: a.platform,
    platformAccountId: a.platformAccountId,
    platformAccountName: a.platformAccountName,
    isActive: a.isActive,
    connectedAt: a.connectedAt,
    updatedAt: a.updatedAt,
    accessTokenExpiresAt: a.accessTokenExpiresAt ?? null,
    tokenExpired: a.accessTokenExpiresAt ? Date.parse(a.accessTokenExpiresAt) <= Date.now() : null,
  };
}

function platformView(env: Env, platform: Platform, accounts: SocialAccount[]) {
  const meta = PLATFORM_META[platform];
  const platformAccounts = accounts.filter((a) => a.platform === platform);
  return {
    platform,
    name: meta.name,
    configured: configured(env, platform),
    connected: platformAccounts.some((a) => a.isActive),
    accountCount: platformAccounts.filter((a) => a.isActive).length,
    accounts: platformAccounts.map(accountView),
    capabilities: meta.capabilities,
    callbackUrl: callbackUrl(env, platform),
    notes: meta.notes,
    publishingMethod: 'official-api',
  };
}

export function integrationsRoutes(env: Env) {
  const r = new Router();
  const accountService = (c: { db: any; userId: string }) =>
    new AccountService(c.db, new AdapterRegistry(env), env.ENCRYPTION_KEY ?? '', c.userId);

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const accounts = await c.db.listAccounts(c.userId);
      return json({
        integrations: PLATFORMS.map((p) => platformView(env, p, accounts)),
        browserBridge: {
          enabled: BrowserBridgeClient.enabled(env),
          configured: Boolean(env.BROWSER_BRIDGE_URL && env.BROWSER_BRIDGE_SECRET),
          optional: true,
        },
      });
    });
  });

  r.get('/:platform', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const platform = ctx.params.platform as Platform;
      if (!PLATFORMS.includes(platform)) throw new ApiError(404, 'NOT_FOUND', 'Unknown platform.');
      const accounts = await c.db.listAccounts(c.userId);
      return json({ integration: platformView(env, platform, accounts) });
    });
  });

  r.post('/:platform/connect', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const platform = ctx.params.platform as Platform;
      if (!PLATFORMS.includes(platform)) throw new ApiError(404, 'NOT_FOUND', 'Unknown platform.');
      if (!configured(env, platform)) {
        throw new ApiError(503, 'PLATFORM_NOT_CONFIGURED', `${PLATFORM_META[platform].name} developer credentials are not configured.`);
      }
      const body = (await _innerReq.json().catch(() => ({}))) as Record<string, unknown>;
      const state = typeof body.state === 'string' && body.state ? body.state : crypto.randomUUID();
      const { authorizationUrl } = await accountService(c).connect(platform, state);
      return json({ authorizationUrl, state });
    });
  });

  r.post('/:platform/disconnect', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const platform = ctx.params.platform as Platform;
      if (!PLATFORMS.includes(platform)) throw new ApiError(404, 'NOT_FOUND', 'Unknown platform.');
      const body = (await _innerReq.json().catch(() => ({}))) as Record<string, unknown>;
      const accountId = typeof body.accountId === 'string' ? body.accountId : '';
      if (!accountId) throw new ApiError(400, 'MISSING_ACCOUNT_ID', 'accountId is required to disconnect an account.');
      const svc = accountService(c);
      const account = await svc.getAccount(accountId);
      if (!account || account.platform !== platform) throw new ApiError(404, 'NOT_FOUND', 'Account not found.');
      await svc.disconnect(account.id);
      return json({ ok: true });
    });
  });

  return r;
}
