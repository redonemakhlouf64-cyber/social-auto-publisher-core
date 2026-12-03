/**
 * /api/v1 router. Mounts all versioned endpoint groups.
 */

import type { Env } from '../../types';
import { Router } from './router';
import { accountsRoutes } from './accounts';
import { adminAuthRoutes } from './adminAuth';
import { authRoutes } from './auth';
import { postsRoutes } from './posts';
import { aiRoutes } from './ai';
import { calendarRoutes } from './calendar';
import { queueRoutes } from './queue';
import { analyticsRoutes } from './analytics';
import { healthRoutes } from './health';
import { mediaRoutes } from './media';
import { publishRoutes } from './publish';
import { integrationsRoutes } from './integrations';
import { browserRoutes } from './browser';

export function createV1Router(env: Env) {
  const r = new Router();
  r.use('/accounts', accountsRoutes(env));
  r.use('/auth/admin', adminAuthRoutes(env));
  r.use('/auth', authRoutes(env));
  r.use('/posts', postsRoutes(env));
  r.use('/publish', publishRoutes(env));
  r.use('/media', mediaRoutes(env));
  r.use('/integrations', integrationsRoutes(env));
  r.use('/browser', browserRoutes(env));
  r.use('/ai', aiRoutes(env));
  r.use('/calendar', calendarRoutes(env));
  r.use('/queue', queueRoutes(env));
  r.use('/analytics', analyticsRoutes(env));
  r.use('/health', healthRoutes());
  return r;
}
