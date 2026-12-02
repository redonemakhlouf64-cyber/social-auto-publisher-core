/**
 * Media management service (R2).
 * Uploads images to R2, stores metadata in D1, generates platform variants.
 */

import type { Database } from '../db';
import type { Media } from '../types';

export class MediaService {
  constructor(
    private readonly db: Database,
    private readonly r2: R2Bucket,
    private readonly userId: string,
    private readonly publicUrl: string,
  ) {}

  async upload(input: {
    filename: string;
    contentType: string;
    data: Uint8Array;
  }): Promise<Media> {
    this.validate(input.filename, input.contentType, input.data.byteLength);

    const safeName = input.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'upload';
    const key = `media/${this.userId}/${crypto.randomUUID()}/${safeName}`;
    await this.r2.put(key, input.data, {
      httpMetadata: { contentType: input.contentType },
    });

    const r2Url = `${this.publicUrl.replace(/\/$/, '')}/media/${key}`;
    const id = await this.db.createMedia({
      userId: this.userId,
      filename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.data.byteLength,
      r2Key: key,
      r2Url,
      usageCount: 0,
    });

    const media = await this.db.getMediaById?.(id);
    if (!media) {
      // Fallback: return a minimal media object without width/height.
      return {
        id,
        userId: this.userId,
        filename: input.filename,
        contentType: input.contentType,
        sizeBytes: input.data.byteLength,
        r2Key: key,
        r2Url,
        width: null,
        height: null,
        platformVariants: null,
        usageCount: 0,
        createdAt: '',
      };
    }
    return media;
  }

  async listMedia(): Promise<Media[]> {
    return this.db.listMedia(this.userId);
  }

  async getMediaUrl(mediaId: string): Promise<string | null> {
    const media = await this.db.getMediaById?.(mediaId);
    return media?.r2Url ?? null;
  }

  async incrementUsage(mediaId: string): Promise<void> {
    await this.db.incrementMediaUsage(mediaId);
  }

  /** Validate file format and size. */
  private validate(filename: string, contentType: string, sizeBytes: number): void {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(contentType)) {
      throw new Error(`Unsupported image format: ${contentType}. Allowed: ${allowedTypes.join(', ')}`);
    }
    const maxBytes = 10 * 1024 * 1024; // 10 MB
    if (sizeBytes > maxBytes) {
      throw new Error(`Image too large: ${sizeBytes} bytes (max ${maxBytes})`);
    }
    const ext = filename.toLowerCase().slice(filename.lastIndexOf('.'));
    if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
      throw new Error(`Unsupported file extension: ${ext}`);
    }
  }
}
