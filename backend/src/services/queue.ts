/**
 * Queue processor for background publishing.
 *
 * Consumes messages from PUBLISH_QUEUE. Each message contains a publish_job id.
 * The processor fetches media from R2, then delegates to the Scheduler which
 * handles locking, publishing, retries, and idempotency.
 */

import type { MessageBatch, Queue, R2Bucket } from '@cloudflare/workers-types';
import type { Database } from '../db';
import type {
  MediaForPublish,
  Post,
  PostPlatformTarget,
  PublishJob,
  SocialAccount,
} from '../types';
import { Scheduler } from './scheduler';
import { sanitizeErrorText } from '../security/redact';

export class QueueProcessor {
  constructor(
    private readonly queue: Queue,
    private readonly r2: R2Bucket,
    private readonly db: Database,
    private readonly scheduler: Scheduler,
    private readonly workerId: string,
  ) {}

  /** Handle a batch of queue messages (Cloudflare Queues batch consumer). */
  async consume(batch: MessageBatch, _env: unknown): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const body = msg.body as { jobId?: string } | null;
        const jobId = body?.jobId;
        if (!jobId) {
          await msg.ack();
          continue;
        }
        await this.processOne(jobId);
        await msg.ack();
      } catch (err) {
        // Do not ack so the message can be retried / sent to DLQ by the queue.
        console.error(`Queue processing failed for message ${msg.id}:`, sanitizeErrorText(err));
      }
    }
  }

  /** Process a single job from the queue. */
  async processOne(jobId: string): Promise<void> {
    const job = await this.db.getJob(jobId);
    if (!job) return;

    const enriched = await this.enrichJob(job);
    if (!enriched) return;

    const media = await this.fetchMedia(enriched.post);

    await this.scheduler.processJob({ ...job, ...enriched }, this.workerId, media);

    // If the job still needs retrying (failed with backoff), re-enqueue it.
    const updated = await this.db.getJob(jobId);
    if (updated && updated.status === 'failed' && updated.attempt < (updated.maxAttempts ?? 5)) {
      const delayMs = this.schedulerBackoffMs(updated.attempt ?? 0);
      await this.queue.send(
        { jobId },
        { delaySeconds: Math.ceil(delayMs / 1000) },
      );
    }
  }

  private async enrichJob(
    job: PublishJob,
  ): Promise<{ post: Post; account: SocialAccount; target: PostPlatformTarget } | null> {
    const post = await this.db.getPost(job.postId);
    const account = await this.db.getAccount(job.accountId);
    if (!post || !account) return null;
    const target = (await this.db.listTargetsByPost(job.postId)).find(
      (x: PostPlatformTarget) => x.platform === job.platform && x.accountId === job.accountId,
    );
    if (!target) return null;
    return { post, account, target };
  }

  private async fetchMedia(post: Post): Promise<MediaForPublish[]> {
    if (!post.mediaIds || post.mediaIds.length === 0) return [];
    const out: MediaForPublish[] = [];
    for (const mediaId of post.mediaIds) {
      const media = await this.db.getMediaById(mediaId);
      if (!media) {
        // Fail closed: publishing without an explicitly attached media object
        // could publish the wrong content or silently drop requested media.
        throw new Error(`Attached media ${mediaId} no longer exists.`);
      }
      if (media.userId !== post.userId) {
        throw new Error(`Attached media ${mediaId} does not belong to this post owner.`);
      }
      const obj = await this.r2.get(media.r2Key);
      if (!obj) throw new Error(`Attached media ${mediaId} is missing from storage.`);
      const body = await obj.arrayBuffer();
      out.push({
        filename: media.filename,
        contentType: media.contentType,
        data: new Uint8Array(body),
        r2Url: media.r2Url ?? null,
      });
    }
    return out;
  }

  private schedulerBackoffMs(attempt: number): number {
    return Math.min(60_000 * Math.pow(2, attempt - 1), 60 * 60 * 1000);
  }
}
