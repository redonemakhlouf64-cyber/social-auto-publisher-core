/**
 * GET /api/v1/health — health check.
 */

import { Router } from './router';
import { json } from './router';

export function healthRoutes() {
  const r = new Router();
  r.get('/', async () => json({ status: 'ok', service: 'social-auto-publisher-core', time: new Date().toISOString() }));
  return r;
}
