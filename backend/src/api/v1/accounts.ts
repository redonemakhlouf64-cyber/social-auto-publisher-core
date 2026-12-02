/**
 * /api/v1/accounts — connected social accounts.
 * GET    /accounts              List accounts
 * GET    /accounts/:id          One account (no tokens)
 * GET    /accounts/:id/boards   Pinterest boards
 * PATCH  /accounts/:id          Select a Pinterest board
 * POST   /accounts/connect      Start OAuth connection
 * DELETE /accounts/:id          Disconnect an account
 */

import type { Env, Platform } from '../../types';
import { PLATFORMS } from '../../types';
import { Router, json } from './router';
import { ApiError, withAuthAndRateLimit } from '../middleware';
import { AccountService } from '../../services/accounts';
import { AdapterRegistry } from '../../adapters/registry';

export function accountsRoutes(env: Env) {
  const encSecret = env.ENCRYPTION_KEY ?? '';
  const r = new Router();
  const service = (c: { db: any; userId: string }) =>
    new AccountService(c.db, new AdapterRegistry(env), encSecret, c.userId);

  r.get('/', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const accounts = await service(c).listAccounts();
      return json({ accounts: accounts.map(AccountService.publicAccount) });
    });
  });

  r.post('/connect', async (_req, _ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await parseJsonObject(_innerReq);
      if (!PLATFORMS.includes(body.platform as Platform)) throw new ApiError(400, 'INVALID_PLATFORM', 'Unsupported platform.');
      if (body.state !== undefined && typeof body.state !== 'string') {
        throw new ApiError(400, 'INVALID_STATE', 'state must be a string.');
      }
      const state = typeof body.state === 'string' && body.state ? body.state : crypto.randomUUID();
      const svc = service(c);
      const { authorizationUrl } = await svc.connect(body.platform as Platform, state);
      return json({ authorizationUrl, state });
    });
  });

  r.get('/:id/boards', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const svc = service(c);
      const account = await svc.getAccount(ctx.params.id);
      if (!account) throw new ApiError(404, 'NOT_FOUND', 'Account not found.');
      if (account.platform !== 'pinterest') throw new ApiError(400, 'NOT_PINTEREST', 'Boards are only available for Pinterest accounts.');
      const boards = await svc.listBoards(account);
      return json({ boards });
    });
  });

  r.get('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const account = await service(c).getAccount(ctx.params.id);
      if (!account) throw new ApiError(404, 'NOT_FOUND', 'Account not found.');
      return json({ account: AccountService.publicAccount(account) });
    });
  });

  r.patch('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const body = await parseJsonObject(_innerReq);
      for (const key of Object.keys(body)) {
        if (key !== 'selectedBoardId') {
          throw new ApiError(400, 'UNSUPPORTED_FIELD', `Field "${key}" is not supported by this endpoint.`);
        }
      }
      const svc = service(c);
      const account = await svc.getAccount(ctx.params.id);
      if (!account) throw new ApiError(404, 'NOT_FOUND', 'Account not found.');
      if (account.platform !== 'pinterest') throw new ApiError(400, 'NOT_PINTEREST', 'Only Pinterest accounts have board settings.');
      const boardId = typeof body.selectedBoardId === 'string' ? body.selectedBoardId.trim() : '';
      if (!boardId) throw new ApiError(400, 'MISSING_BOARD_ID', 'selectedBoardId is required.');
      if (boardId.length > 200) throw new ApiError(400, 'INVALID_BOARD_ID', 'selectedBoardId is too long.');
      await svc.setSelectedBoard(account, boardId);
      const updated = await svc.getAccount(account.id);
      return json({ account: updated ? AccountService.publicAccount(updated) : null });
    });
  });

  r.delete('/:id', async (_req, ctx) => {
    return withAuthAndRateLimit(env, _req, async (_innerReq, c) => {
      const ok = await service(c).disconnect(ctx.params.id);
      if (!ok) throw new ApiError(404, 'NOT_FOUND', 'Account not found.');
      return json({ ok: true });
    });
  });

  return r;
}

async function parseJsonObject(req: Request): Promise<Record<string, unknown>> {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new ApiError(415, 'INVALID_CONTENT_TYPE', 'Content-Type must be application/json.');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}
