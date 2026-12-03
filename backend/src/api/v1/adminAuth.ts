/**
 * /api/v1/auth/admin — owner password setup, login, session, logout, reset.
 *
 * The existing Bearer SAP_API_KEY remains a high-privilege API credential.
 * Password setup/reset requires that key; normal dashboard use requires a
 * revocable session cookie.
 */

import type { Env } from '../../types';
import { Router } from './router';
import {
  ApiError,
  authenticate,
  json,
  parseBody,
  rateLimited,
  withAuthAndRateLimit,
  withPublicRateLimit,
} from '../middleware';
import { Database } from '../../db';
import { sha256Hex } from '../../crypto';
import {
  appendSetCookies,
  assertSessionCsrf,
  clearSessionCookieHeaders,
  clientIp,
  getAdminSessionFromRequest,
  hashPassword,
  issueAdminSession,
  normaliseEmail,
  passwordConfigured,
  validatePassword,
  verifyAdminCredentials,
  verifyPassword,
} from '../../services/adminAuth';
import {
  consumeRateLimit,
  loginAccountPolicy,
  loginIpPolicy,
  rateLimitHeaders,
} from '../../services/rateLimit';

export function adminAuthRoutes(env: Env) {
  const r = new Router();

  /** Public status/session probe used by the dashboard login screen. */
  r.get('/session', async (req) => {
    return withPublicRateLimit(env, req, async () => {
      const db = new Database(env.DB);
      const configured = await passwordConfigured(db);
      const session = await getAdminSessionFromRequest(db, req);
      if (!session) {
        return json(
          { authenticated: false, passwordConfigured: configured },
          200,
          { 'Cache-Control': 'no-store' },
        );
      }
      const credential = await db.getAdminCredential(session.userId);
      return json(
        {
          authenticated: true,
          passwordConfigured: configured,
          user: { id: session.userId, email: credential?.email ?? null },
        },
        200,
        { 'Cache-Control': 'no-store' },
      );
    });
  });

  /**
   * First-time password setup. Protected by the existing API key so there is
   * no public admin registration and no default password.
   */
  r.post('/setup', async (req) => {
    return withPublicRateLimit(env, req, async () => {
      // Deliberately API-key only; this endpoint cannot be bootstrapped from a
      // session cookie because none exists before the first password is set.
      await authenticate(env, req.headers);
      const db = new Database(env.DB);
      if (await passwordConfigured(db)) {
        throw new ApiError(409, 'PASSWORD_ALREADY_CONFIGURED', 'An administrator password is already configured. Use reset.');
      }
      const body = await parseBody<Record<string, unknown>>(req);
      const email = normaliseEmail(body.email);
      const password = validatePassword(body.password, email);
      const passwordHash = await hashPassword(password);
      await db.ensureOwnerUser('owner', email);
      await db.createAdminCredential({ userId: 'owner', email, passwordHash });
      const issued = await issueAdminSession(db, 'owner', req);
      return appendSetCookies(
        json(
          { ok: true, user: { id: 'owner', email }, csrfToken: issued.csrfToken },
          200,
          { 'Cache-Control': 'no-store' },
        ),
        issued.setCookie,
      );
    });
  });

  r.post('/login', async (req) => {
    return withPublicRateLimit(env, req, async () => {
      const db = new Database(env.DB);
      const body = await parseBody<Record<string, unknown>>(req);
      const email = normaliseEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password || password.length > 128) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const ip = clientIp(req);
      const ipLimit = await consumeRateLimit(db, `login-ip:${ip}`, loginIpPolicy());
      if (!ipLimit.allowed) return rateLimited(ipLimit);
      const accountKey = await sha256Hex(email);
      const accountLimit = await consumeRateLimit(db, `login-account:${accountKey}`, loginAccountPolicy());
      if (!accountLimit.allowed) return rateLimited(accountLimit);

      const user = await verifyAdminCredentials(db, email, password);
      if (!user) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }
      const issued = await issueAdminSession(db, user.userId, req);
      const res = json(
        { ok: true, user: { id: user.userId, email: user.email }, csrfToken: issued.csrfToken },
        200,
        { ...rateLimitHeaders(accountLimit), 'Cache-Control': 'no-store' },
      );
      return appendSetCookies(res, issued.setCookie);
    });
  });

  /**
   * Logout is idempotent: an already-expired/revoked session is simply cleared.
   * A valid session still requires the CSRF header so another origin cannot
   * force a logout.
   */
  r.post('/logout', async (req) => {
    return withPublicRateLimit(env, req, async () => {
      const db = new Database(env.DB);
      const session = await getAdminSessionFromRequest(db, req);
      if (session) {
        await assertSessionCsrf(req, env, session);
        await db.revokeAdminSession(session.sessionId);
      }
      return appendSetCookies(
        json({ ok: true }, 200, { 'Cache-Control': 'no-store' }),
        clearSessionCookieHeaders(),
      );
    });
  });

  /**
   * Emergency password reset. Requires the Bearer SAP_API_KEY and revokes every
   * existing browser session. It never creates a password without the owner
   * supplying one through a secure client.
   */
  r.post('/reset', async (req) => {
    return withAuthAndRateLimit(env, req, async (innerReq, c) => {
      if (c.authMethod !== 'api-key') {
        throw new ApiError(403, 'API_KEY_REQUIRED', 'Password reset requires the Bearer SAP_API_KEY.');
      }
      const credential = await c.db.getAdminCredential(c.userId);
      if (!credential) {
        throw new ApiError(409, 'PASSWORD_NOT_CONFIGURED', 'No administrator password is configured. Use setup.');
      }
      const body = await parseBody<Record<string, unknown>>(innerReq);
      const password = validatePassword(body.password, credential.email);
      const passwordHash = await hashPassword(password);
      await c.db.updateAdminPassword(c.userId, passwordHash);
      await c.db.revokeAllAdminSessions(c.userId);
      return appendSetCookies(
        json({ ok: true, reauthenticate: true }, 200, { 'Cache-Control': 'no-store' }),
        clearSessionCookieHeaders(),
      );
    });
  });

  /** Change password from an authenticated browser session. */
  r.patch('/password', async (req) => {
    return withAuthAndRateLimit(env, req, async (innerReq, c) => {
      if (c.authMethod !== 'session') {
        throw new ApiError(403, 'SESSION_REQUIRED', 'Use an authenticated browser session to change the password.');
      }
      const credential = await c.db.getAdminCredential(c.userId);
      if (!credential) {
        throw new ApiError(409, 'PASSWORD_NOT_CONFIGURED', 'No administrator password is configured.');
      }
      const body = await parseBody<Record<string, unknown>>(innerReq);
      if (typeof body.currentPassword !== 'string' || !body.currentPassword) {
        throw new ApiError(400, 'CURRENT_PASSWORD_REQUIRED', 'currentPassword is required.');
      }
      if (!(await verifyPassword(body.currentPassword, credential.passwordHash))) {
        throw new ApiError(401, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect.');
      }
      const password = validatePassword(body.newPassword, credential.email);
      const passwordHash = await hashPassword(password);
      await c.db.updateAdminPassword(c.userId, passwordHash);
      await c.db.revokeAllAdminSessions(c.userId);
      return appendSetCookies(
        json({ ok: true, reauthenticate: true }, 200, { 'Cache-Control': 'no-store' }),
        clearSessionCookieHeaders(),
      );
    });
  });

  return r;
}
