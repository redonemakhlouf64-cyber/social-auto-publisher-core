/**
 * social-auto-publisher-core — Cloudflare Worker entry point.
 *
 * Event handlers:
 *   fetch      — REST API (HTTP)
 *   scheduled  — cron trigger: enqueue due publishing jobs
 *   queue      — consume publish jobs from PUBLISH_QUEUE
 */

import { createV1Router } from './api/v1';
import { QueueProcessor } from './services/queue';
import { Scheduler } from './services/scheduler';
import { Database } from './db';
import { AdapterRegistry } from './adapters/registry';
import type { Env } from './types';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    // Health
    if (url.pathname === '/health' || url.pathname === '/api/v1/health') {
      const r = await createV1Router().handle(request, { params: {} });
      return r;
    }

    // API routes
    if (url.pathname.startsWith('/api/v1')) {
      return createV1Router().handle(request, { params: {} });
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

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Cron triggers are invoked by Cloudflare's platform (authenticated by the
    // platform itself). No user-supplied secret is required here. CRON_SECRET
    // is reserved for optional manual HTTP-based cron invocation.
    const db = new Database(env.DB);
    const registry = new AdapterRegistry(env);
    const scheduler = new Scheduler(db, registry, { DEFAULT_TIMEZONE: env.DEFAULT_TIMEZONE });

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
        try { await scheduler.processJob(job as any, workerId, []); } catch (err) {
          console.error(`Inline processing failed for job ${job.id}:`, err);
        }
      }
    }
  },

  async queue(batch: MessageBatch, env: Env, ctx: ExecutionContext): Promise<void> {
    const workerId = `queue-${crypto.randomUUID()}`;
    const processor = new QueueProcessor(
      env.PUBLISH_QUEUE,
      env.MEDIA,
      new Database(env.DB),
      new AdapterRegistry(env),
      workerId,
    );
    await processor.consume(batch as any, env);
  },
} as ExportedHandler<Env>;

// MessageBatch type shim (may differ across @cloudflare/workers-types versions)
interface MessageBatch {
  messages: Array<{ id: string; body: unknown; ack: () => void }>;
}
