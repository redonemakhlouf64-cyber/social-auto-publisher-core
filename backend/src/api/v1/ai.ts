/**
 * /api/v1/ai — AI content generation.
 * POST /ai/generate        Generate post ideas / caption
 * POST /ai/rewrite         Rewrite content for a platform
 * POST /ai/image-prompt    Generate an image generation prompt
 */

import { Router } from './router';
import { json } from './router';
import { withAuthAndRateLimit } from '../middleware';
import { AIEngine } from '../../ai/engine';

export function aiRoutes(env: { OPENAI_API_KEY?: string; ANTHROPIC_API_KEY?: string; GEMINI_API_KEY?: string; DEFAULT_AI_PROVIDER?: string; DEFAULT_AI_MODEL?: string; [key: string]: unknown }) {
  const r = new Router();

  const engine = new AIEngine({
    defaultProvider: env.DEFAULT_AI_PROVIDER ?? 'openai',
    defaultModel: env.DEFAULT_AI_MODEL,
    openaiApiKey: env.OPENAI_API_KEY,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    geminiApiKey: env.GEMINI_API_KEY,
  });

  r.post('/generate', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = (await _req.json()) as any;
      const { type = 'caption', topic, platform, locale, brandVoice, imageDescription, article, providerId } = body;
      let result;
      switch (type) {
        case 'ideas':
          result = await engine.generatePostIdeas({ topic: body.topic, locale, brandVoice, providerId });
          break;
        case 'caption':
          if (!topic || !platform) throw new Error('MISSING_TOPIC_OR_PLATFORM');
          result = await engine.writeCaption({ topic, platform, locale, brandVoice, imageDescription, providerId });
          break;
        case 'hashtags':
          if (!topic || !platform) throw new Error('MISSING_TOPIC_OR_PLATFORM');
          result = await engine.generateHashtags({ topic, platform, locale, count: body.count, providerId });
          break;
        case 'image-prompt':
          if (!topic || !platform) throw new Error('MISSING_TOPIC_OR_PLATFORM');
          result = await engine.generateImagePrompt({ topic, platform, locale, style: body.style, providerId });
          break;
        case 'publish-times':
          if (!platform) throw new Error('MISSING_PLATFORM');
          result = await engine.suggestPublishTimes({ platform, timezone: body.timezone ?? 'UTC', locale, providerId });
          break;
        case 'calendar':
          if (!topic) throw new Error('MISSING_TOPIC');
          result = await engine.createContentCalendar({ topic, platforms: body.platforms ?? ['x', 'facebook', 'pinterest'], locale, brandVoice, providerId });
          break;
        default:
          throw new Error('UNKNOWN_GENERATE_TYPE');
      }
      return json({ result, provider: result.provider });
    });
  });

  r.post('/rewrite', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = (await _req.json()) as any;
      if (!body.original || !body.platform) throw new Error('MISSING_ORIGINAL_OR_PLATFORM');
      const result = await engine.rewriteContent({
        original: body.original,
        platform: body.platform,
        locale: body.locale,
        brandVoice: body.brandVoice,
        providerId: body.providerId,
      });
      return json({ result, provider: result.provider });
    });
  });

  r.post('/adapt', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = (await _req.json()) as any;
      if (!body.article) throw new Error('MISSING_ARTICLE');
      const result = await engine.adaptArticle({
        article: body.article,
        locale: body.locale,
        brandVoice: body.brandVoice,
        providerId: body.providerId,
      });
      return json({ result, provider: result.provider });
    });
  });

  r.post('/image-prompt', async (req, ctx) => {
    return withAuthAndRateLimit(env as any, req, async (_req, c) => {
      const body = (await _req.json()) as any;
      if (!body.topic || !body.platform) throw new Error('MISSING_TOPIC_OR_PLATFORM');
      const result = await engine.generateImagePrompt({
        topic: body.topic,
        platform: body.platform,
        locale: body.locale,
        style: body.style,
        providerId: body.providerId,
      });
      return json({ result, provider: result.provider });
    });
  });

  r.get('/providers', async () => {
    // Return configured providers without exposing keys.
    const providers = [
      { id: 'openai', name: 'OpenAI', configured: Boolean(env.OPENAI_API_KEY) },
      { id: 'anthropic', name: 'Anthropic', configured: Boolean(env.ANTHROPIC_API_KEY) },
      { id: 'gemini', name: 'Google Gemini', configured: Boolean(env.GEMINI_API_KEY) },
    ];
    return json({ providers, default: env.DEFAULT_AI_PROVIDER ?? 'openai' });
  });

  return r;
}
