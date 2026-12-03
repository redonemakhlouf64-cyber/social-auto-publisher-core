/**
 * AI engine tests: provider selection, fail-loudly when unconfigured,
 * platform-differentiated output.
 */

import { describe, it, expect } from 'vitest';
import { AIEngine } from '../../src/ai/engine';
import { NotConfiguredProviderError, AIProviderError } from '../../src/ai/providers/base';

class FakeProvider {
  id = 'fake';
  name = 'Fake Provider';
  calls: string[] = [];
  shouldFail = false;
  async generateText(prompt: string) {
    this.calls.push(prompt);
    if (this.shouldFail) throw new Error('provider down');
    if (prompt.includes('Adapt the following article')) {
      return 'FAKE(X: short punchy post. Facebook Pages: warm community post. Pinterest: inspirational pin post.)';
    }
    let platform = 'x';
    if (prompt.includes('Write ONE facebook post')) platform = 'facebook';
    else if (prompt.includes('Write ONE pinterest post')) platform = 'pinterest';
    return `FAKE(${platform.toUpperCase()}:${prompt.slice(0, 15)}...)`;
  }
}

function makeEngine() {
  const engine = new AIEngine({ defaultProvider: 'fake', openaiApiKey: undefined });
  const fake = new FakeProvider();
  (engine as any).register(fake);
  return { engine, fake };
}

describe('AI engine', () => {
  it('generates text via the default provider', async () => {
    const { engine, fake } = makeEngine();
    const res = await engine.generateText('Write a caption', { locale: 'en', platform: 'x' });
    expect(res.provider).toBe('fake');
    expect(res.text).toContain('FAKE(');
    expect(fake.calls.length).toBe(1);
  });

  it('generates post ideas', async () => {
    const { engine } = makeEngine();
    const res = await engine.generatePostIdeas({ topic: 'Launch', locale: 'en' });
    expect(typeof res.text).toBe('string');
    expect(res.text.length).toBeGreaterThan(0);
  });

  it('writes platform-specific captions', async () => {
    const { engine } = makeEngine();
    const x = await engine.writeCaption({ topic: 'Launch', platform: 'x', locale: 'en' });
    const fb = await engine.writeCaption({ topic: 'Launch', platform: 'facebook', locale: 'en' });
    const pt = await engine.writeCaption({ topic: 'Launch', platform: 'pinterest', locale: 'en' });
    // All three must differ (no blind copying).
    expect(x.text).not.toBe(fb.text);
    expect(x.text).not.toBe(pt.text);
    expect(fb.text).not.toBe(pt.text);
  });

  it('adapts one article into three different platform posts', async () => {
    const { engine } = makeEngine();
    const res = await engine.adaptArticle({ article: 'Our new product launches tomorrow.', locale: 'en' });
    const t = res.text;
    expect(t).toContain('X');
    expect(t).toContain('Facebook Pages');
    expect(t).toContain('Pinterest');
  });

  it('generates hashtags', async () => {
    const { engine } = makeEngine();
    const res = await engine.generateHashtags({ topic: 'Launch', platform: 'pinterest', locale: 'en' });
    expect(typeof res.text).toBe('string');
    expect(res.text.length).toBeGreaterThan(0);
  });

  it('suggests publish times', async () => {
    const { engine } = makeEngine();
    const res = await engine.suggestPublishTimes({ platform: 'x', timezone: 'UTC', locale: 'en' });
    expect(typeof res.text).toBe('string');
  });

  it('creates a content calendar', async () => {
    const { engine } = makeEngine();
    const res = await engine.createContentCalendar({ topic: 'Launch', platforms: ['x', 'facebook', 'pinterest'], locale: 'en' });
    expect(typeof res.text).toBe('string');
  });

  it('fails loudly when no provider is configured', async () => {
    const engine = new AIEngine({ defaultProvider: 'openai', openaiApiKey: undefined });
    await expect(engine.generateText('hello')).rejects.toBeInstanceOf(NotConfiguredProviderError);
  });

  it('supports Arabic locale', async () => {
    const { engine } = makeEngine();
    const res = await engine.generatePostIdeas({ topic: 'إطلاق منتج جديد', locale: 'ar' });
    expect(typeof res.text).toBe('string');
  });

  it('rejects an empty provider response instead of returning blank content', async () => {
    const { engine } = makeEngine();
    (engine as any).register({
      id: 'fake',
      name: 'Fake Provider',
      generateText: async () => '   ',
    });
    await expect(engine.generateText('hello')).rejects.toBeInstanceOf(AIProviderError);
  });

  it('wraps provider failures as a stable provider error', async () => {
    const { engine, fake } = makeEngine();
    fake.shouldFail = true;
    await expect(engine.generateText('hello')).rejects.toMatchObject({
      name: 'AIProviderError',
      statusCode: 502,
    });
  });

  it('builds platform- and locale-specific hashtag and image prompts', async () => {
    const { engine, fake } = makeEngine();
    await engine.generateHashtags({ topic: 'Launch', platform: 'pinterest', locale: 'ar', count: 4 });
    await engine.generateImagePrompt({ topic: 'Launch', platform: 'pinterest', locale: 'ar', style: 'editorial' });
    expect(fake.calls[0]).toContain('Generate 4 relevant hashtags');
    expect(fake.calls[0]).toContain('Arabic');
    expect(fake.calls[0]).toContain('pinterest');
    expect(fake.calls[1]).toContain('editorial');
    expect(fake.calls[1]).toContain('Pinterest');
    expect(fake.calls[1]).toContain('Arabic');
  });

  it('supports short and long English content without truncating the prompt', async () => {
    const { engine, fake } = makeEngine();
    await engine.writeCaption({ topic: 'Hi', platform: 'x', locale: 'en' });
    const longArticle = 'A'.repeat(8_000);
    await engine.rewriteContent({ original: longArticle, platform: 'facebook', locale: 'en' });
    expect(fake.calls[0]).toContain('Write ONE x post');
    expect(fake.calls[1]).toContain(longArticle);
  });

  it('selects an explicitly requested provider', async () => {
    const { engine } = makeEngine();
    const other = {
      id: 'other',
      name: 'Other',
      generateText: async () => 'OTHER',
    };
    (engine as any).register(other);
    const res = await engine.generateText('hello', undefined, 'other');
    expect(res.provider).toBe('other');
    expect(res.text).toBe('OTHER');
  });

  it('applies DEFAULT_AI_MODEL only to the default provider', async () => {
    const engine = new AIEngine({ defaultProvider: 'fake', defaultModel: 'model-default' });
    const seen: Array<string | undefined> = [];
    engine.register({
      id: 'fake',
      name: 'Fake',
      generateText: async (_prompt, opts) => {
        seen.push(opts?.model);
        return 'ok';
      },
    });
    engine.register({
      id: 'other',
      name: 'Other',
      generateText: async (_prompt, opts) => {
        seen.push(opts?.model);
        return 'ok';
      },
    });
    await engine.generateText('hello');
    await engine.generateText('hello', undefined, 'other');
    expect(seen).toEqual(['model-default', undefined]);
  });

  it('returns model and usage metadata from structured provider responses', async () => {
    const engine = new AIEngine({ defaultProvider: 'fake' });
    engine.register({
      id: 'fake',
      name: 'Fake',
      generateText: async () => ({
        text: 'metadata text',
        model: 'fake-model',
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      }),
    });
    const res = await engine.generateText('hello');
    expect(res).toMatchObject({
      text: 'metadata text',
      provider: 'fake',
      model: 'fake-model',
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    });
  });
});
