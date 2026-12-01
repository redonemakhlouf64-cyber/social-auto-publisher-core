/**
 * AI engine tests: provider selection, fail-loudly when unconfigured,
 * platform-differentiated output.
 */

import { describe, it, expect } from 'vitest';
import { AIEngine } from '../../src/ai/engine';
import { NotConfiguredProviderError } from '../../src/ai/providers/base';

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
});
