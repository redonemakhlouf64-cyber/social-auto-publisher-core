import { describe, it, expect } from 'vitest';
import { errorResponse } from '../src/api/middleware';
import { NotConfiguredProviderError, AIProviderError } from '../src/ai/providers/base';
import { AdapterError, NotConfiguredError, RateLimitError } from '../src/adapters/base';

describe('errorResponse', () => {
  it('returns 503 with an actionable message when no AI provider is configured', async () => {
    const res = errorResponse(new NotConfiguredProviderError('openai'));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('AI_PROVIDER_NOT_CONFIGURED');
    expect(body.error.message).toContain('OPENAI_API_KEY');
  });

  it('maps AI provider failures to their HTTP status', async () => {
    const res = errorResponse(new AIProviderError('openai', 'rate limited', 429, true));
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('AI_PROVIDER_ERROR');
  });

  it('returns 400 for validation markers', async () => {
    const res = errorResponse(new Error('MISSING_TOPIC_OR_PLATFORM'));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('topic and platform are required.');
  });

  it('does not leak internal error messages', async () => {
    const res = errorResponse(new Error('secret internal detail'));
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(body)).not.toContain('secret internal detail');
  });

  it('returns 503 with setup guidance when a platform is not configured', async () => {
    const res = errorResponse(new NotConfiguredError('x'));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('PLATFORM_NOT_CONFIGURED');
    expect(body.error.message).toContain('OAuth credentials');
  });

  it('returns 429 for platform rate limits', async () => {
    const res = errorResponse(new RateLimitError('facebook', 'slow down'));
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('PLATFORM_RATE_LIMITED');
  });

  it('does not leak raw platform response bodies', async () => {
    const res = errorResponse(new AdapterError('x', 'API_ERROR', 'token=super-secret-platform-detail', 500, true));
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('PLATFORM_ERROR');
    expect(JSON.stringify(body)).not.toContain('super-secret-platform-detail');
  });

  it('returns 400 for adapter validation errors', async () => {
    const res = errorResponse(new AdapterError('facebook', 'EMPTY_POST', 'Post must contain text, a link, or an image.'));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });
});
