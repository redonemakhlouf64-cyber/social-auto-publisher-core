/**
 * /api/v1/auth — OAuth callback endpoints.
 * GET /auth/:platform/callback — completes OAuth and stores the account.
 * Redirects back to the dashboard with success/failure.
 */

import type { Env } from '../../types';
import { Router } from './router';
import { AdapterRegistry } from '../../adapters/registry';
import { AccountService } from '../../services/accounts';
import { Database } from '../../db';
import { withPublicRateLimit } from '../middleware';

export function authRoutes(env: Env) {
  const encSecret = env.ENCRYPTION_KEY ?? '';
  const appUrl = env.APP_URL ?? 'http://localhost:8788';
  const r = new Router();

  r.get('/:platform/callback', async (req, ctx) => {
    return withPublicRateLimit(env, req, async () => {
      const platform = ctx.params.platform as 'x' | 'facebook' | 'pinterest';
      const url = new URL(req.url);
      const params: Record<string, string> = {};
      url.searchParams.forEach((v, k) => { params[k] = v; });

      const db = new Database(env.DB as any);
      const registry = new AdapterRegistry(env as any);
      const svc = new AccountService(db, registry, encSecret, 'owner');

      try {
        const account = await svc.completeConnect(platform, params);
        const dashboardUrl = new URL(`${appUrl}/dashboard/accounts`);
        dashboardUrl.searchParams.set('connected', platform);
        dashboardUrl.searchParams.set('accountId', account.id);
        return Response.redirect(dashboardUrl.toString(), 302);
      } catch (err) {
        const dashboardUrl = new URL(`${appUrl}/dashboard/accounts`);
        dashboardUrl.searchParams.set('error', 'oauth_failed');
        dashboardUrl.searchParams.set('platform', platform);
        dashboardUrl.searchParams.set('message', err instanceof Error ? err.message : String(err));
        return Response.redirect(dashboardUrl.toString(), 302);
      }
    });
  });

  return r;
}
