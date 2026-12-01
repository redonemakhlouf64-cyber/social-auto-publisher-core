/**
 * /api/v1/accounts — connected social accounts.
 * GET    /accounts          List accounts
 * POST   /accounts/connect  Start OAuth connection (returns authorization URL)
 * DELETE /accounts/:id      Disconnect an account
 */

import type { Env } from '../../types';
import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';
import { AccountService } from '../../services/accounts';
import { AdapterRegistry } from '../../adapters/registry';

export function accountsRoutes(env: Env) {
  const encSecret = env.ENCRYPTION_KEY ?? '';
  const r = new Router();

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = new AccountService(c.db, new AdapterRegistry(env), encSecret, c.userId);
      const accounts = await svc.listAccounts();
      // Never return encrypted tokens to the client.
      return json({
        accounts: accounts.map(
          ({ accessTokenEncrypted: _accessTokenEncrypted, refreshTokenEncrypted: _refreshTokenEncrypted, ...a }) => a,
        ),
      });
    });
  });

  r.post('/connect', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await parseBodySafe(_innerReq);
      const svc = new AccountService(c.db, new AdapterRegistry(env), encSecret, c.userId);
      const { authorizationUrl } = await svc.connect(body.platform as 'x' | 'facebook' | 'pinterest', body.state);
      return json({ authorizationUrl, state: body.state });
    });
  });

  r.delete('/:id', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = new AccountService(c.db, new AdapterRegistry(env), encSecret, c.userId);
      const ok = await svc.disconnect(_ctx.params.id);
      if (!ok) return json({ error: { code: 'NOT_FOUND', message: 'Account not found.' } }, 404);
      return json({ ok: true });
    });
  });

  return r;
}

async function parseBodySafe(req: Request): Promise<{ platform: string; state: string }> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('INVALID_CONTENT_TYPE');
  const body = (await req.json()) as { platform?: string; state?: string };
  if (!body.platform) throw new Error('MISSING_PLATFORM');
  return { platform: body.platform, state: body.state ?? crypto.randomUUID() };
}
