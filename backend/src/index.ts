/**
 * social-auto-publisher-core — Cloudflare Worker entry point.
 *
 * Event handlers:
 *   fetch      — REST API (HTTP)
 *   scheduled  — cron trigger: enqueue due publishing jobs
 *   queue      — consume publish jobs from PUBLISH_QUEUE
 */

import type { MessageBatch } from '@cloudflare/workers-types';
import { createV1Router } from './api/v1';
import { QueueProcessor } from './services/queue';
import { Scheduler } from './services/scheduler';
import { Database } from './db';
import { AdapterRegistry } from './adapters/registry';
import type { Env } from './types';

const API_PREFIX = '/api/v1';

const handler = {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    // Public, unguessable media objects for platform fetchers. R2 keys contain
    // a random UUID and are never listed publicly. Do not expose the bucket.
    if (request.method === 'GET' && url.pathname.startsWith('/media/')) {
      const key = decodeURIComponent(url.pathname.slice('/media/'.length));
      if (!key.startsWith('media/')) {
        return new Response('Not found', { status: 404 });
      }
      const object = await env.MEDIA.get(key);
      if (!object) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set('etag', object.httpEtag);
      headers.set('Cache-Control', 'public, max-age=3600');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Content-Disposition', 'inline');
      return new Response(object.body, { headers });
    }

    // Health (short alias and canonical versioned path)
    if (url.pathname === '/health' || url.pathname === `${API_PREFIX}/health`) {
      return createV1Router(env).handle(request, { params: {} }, '/health');
    }

    // API routes: strip the version prefix before matching the v1 router.
    if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
      const path = url.pathname.slice(API_PREFIX.length) || '/';
      return createV1Router(env).handle(request, { params: {} }, path);
    }

    // Serve the built React dashboard for non-API requests.
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response(
      JSON.stringify({
        service: 'social-auto-publisher-core',
        version: '1.0.0',
        endpoints: { api: '/api/v1', health: '/health' },
        dashboard: 'Build frontend/ and configure the ASSETS binding to serve the dashboard.',
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    // Cron triggers are invoked by Cloudflare's platform (authenticated by the
    // platform itself). No user-supplied secret is required here. CRON_SECRET
    // is reserved for optional manual HTTP-based cron invocation.
    const db = new Database(env.DB);
    const registry = new AdapterRegistry(env);
    const scheduler = new Scheduler(db, registry, env.ENCRYPTION_KEY);

    const dueJobs = await scheduler.listDueJobs(100);
    console.log(`Cron: ${dueJobs.length} due publishing jobs`);

    // Enqueue due jobs to the background queue for processing.
    const queue = env.PUBLISH_QUEUE;
    if (queue) {
      for (const job of dueJobs) {
        await queue.send({ jobId: job.id }, { delaySeconds: 0 });
      }
    } else {
      // Fallback: process inline (no queue configured).
      const workerId = `cron-${crypto.randomUUID()}`;
      for (const job of dueJobs) {
        try {
          await scheduler.processJob(job, workerId, []);
        } catch (err) {
          console.error(`Inline processing failed for job ${job.id}:`, err);
        }
      }
    }
  },

  async queue(batch: MessageBatch, env: Env, _ctx: ExecutionContext): Promise<void> {
    const workerId = `queue-${crypto.randomUUID()}`;
    const db = new Database(env.DB);
    const registry = new AdapterRegistry(env);
    const scheduler = new Scheduler(db, registry, env.ENCRYPTION_KEY);
    const processor = new QueueProcessor(
      env.PUBLISH_QUEUE,
      env.MEDIA,
      db,
      scheduler,
      workerId,
    );
    await processor.consume(batch, env);
  },
};

export default handler;
