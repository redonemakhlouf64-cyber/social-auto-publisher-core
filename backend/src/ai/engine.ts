/**
 * Central AI content generation engine.
 *
 * Providers are configurable and swappable — none is hardcoded as the sole
 * source. If no provider credential is configured, every generation method
 * throws NotConfiguredProviderError (fails loudly; never fakes generation).
 */

import type {
  AIProvider,
  AIGenerateOpts,
  AIEngineResult,
  Platform,
} from '../types';
import { OpenAIProvider } from './providers/openai';
import { AnthropicProvider } from './providers/anthropic';
import { GeminiProvider } from './providers/gemini';
import { NotConfiguredProviderError, AIProviderError } from './providers/base';
import {
  postIdeas,
  writeCaption,
  rewriteContent,
  adaptArticle,
  generateHashtags,
  generateImagePrompt,
  suggestPublishTimes,
  createContentCalendar,
  Locale,
} from './prompts';

export type AIEngineConfig = {
  defaultProvider?: string;
  defaultModel?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  geminiApiKey?: string;
};

export class AIEngine {
  private providers = new Map<string, AIProvider>();
  private configured = new Set<string>();
  private defaultProvider: string;
  private defaultModel?: string;

  constructor(config: AIEngineConfig = {}) {
    this.defaultProvider = config.defaultProvider ?? 'openai';
    this.defaultModel = config.defaultModel?.trim() || undefined;
    this.registerBuiltin(new OpenAIProvider(config.openaiApiKey), Boolean(config.openaiApiKey));
    this.registerBuiltin(new AnthropicProvider(config.anthropicApiKey), Boolean(config.anthropicApiKey));
    this.registerBuiltin(new GeminiProvider(config.geminiApiKey), Boolean(config.geminiApiKey));
  }

  private registerBuiltin(provider: AIProvider, configured: boolean): void {
    this.providers.set(provider.id, provider);
    if (configured) this.configured.add(provider.id);
  }

  /** Register a custom provider (used by tests/integrations with their own credential check). */
  register(provider: AIProvider): void {
    this.providers.set(provider.id, provider);
    this.configured.add(provider.id);
  }

  /** List providers that actually have credentials configured. */
  configuredProviders(): Array<{ id: string; name: string }> {
    const out: Array<{ id: string; name: string }> = [];
    for (const p of this.providers.values()) {
      if (this.configured.has(p.id)) out.push({ id: p.id, name: p.name });
    }
    return out;
  }

  /** True if the given provider id is registered and has a credential. */
  hasProviderCredentials(providerId: string): boolean {
    return this.configured.has(providerId);
  }

  private getProvider(id?: string): AIProvider {
    const providerId = id ?? this.defaultProvider;
    const p = this.providers.get(providerId);
    if (!p) {
      throw new NotConfiguredProviderError(providerId ?? '(none)');
    }
    return p;
  }

  async generateText(
    prompt: string,
    opts?: AIGenerateOpts,
    providerId?: string,
  ): Promise<AIEngineResult> {
    const provider = this.getProvider(providerId);
    // The owner-configured default model only applies to the default provider;
    // explicitly selecting another provider must not silently use a foreign
    // model name. Per-call opts.model always wins.
    const useDefaultModel = !providerId || providerId === this.defaultProvider;
    const model = opts?.model ?? (useDefaultModel ? this.defaultModel : undefined);
    const resolvedOpts = model ? { ...opts, model } : opts;
    try {
      const response = await provider.generateText(prompt, resolvedOpts);
      const text = typeof response === 'string' ? response : response.text;
      if (typeof text !== 'string' || !text.trim()) {
        throw new AIProviderError(provider.id, 'The AI provider returned an empty response.', 502, false);
      }
      const metadata = typeof response === 'string' ? null : response;
      return {
        text: text.trim(),
        provider: provider.id,
        model: metadata?.model ?? model ?? null,
        usage: metadata?.usage ?? null,
      };
    } catch (err) {
      if (err instanceof NotConfiguredProviderError) throw err;
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError(provider.id, 'The AI provider request failed.', 502, true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public generation methods                                          */
  /* ------------------------------------------------------------------ */

  async generatePostIdeas(opts: {
    topic: string;
    locale?: string | null;
    brandVoice?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = postIdeas(opts.topic, locale, opts.brandVoice ?? null);
    return this.generateText(prompt, { locale, maxTokens: 600 }, opts.providerId);
  }

  async writeCaption(opts: {
    topic: string;
    platform: Platform;
    locale?: string | null;
    brandVoice?: string | null;
    imageDescription?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = writeCaption({
      topic: opts.topic,
      platform: opts.platform,
      locale,
      brandVoice: opts.brandVoice ?? null,
      imageDescription: opts.imageDescription ?? null,
    });
    return this.generateText(prompt, { locale, maxTokens: 500, platform: opts.platform }, opts.providerId);
  }

  async rewriteContent(opts: {
    original: string;
    platform: Platform;
    locale?: string | null;
    brandVoice?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = rewriteContent({
      original: opts.original,
      platform: opts.platform,
      locale,
      brandVoice: opts.brandVoice ?? null,
    });
    return this.generateText(prompt, { locale, maxTokens: 500, platform: opts.platform }, opts.providerId);
  }

  async adaptArticle(opts: {
    article: string;
    locale?: string | null;
    brandVoice?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = adaptArticle({ article: opts.article, locale, brandVoice: opts.brandVoice ?? null });
    return this.generateText(prompt, { locale, maxTokens: 900 }, opts.providerId);
  }

  async generateHashtags(opts: {
    topic: string;
    platform: Platform;
    locale?: string | null;
    count?: number;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = generateHashtags({ topic: opts.topic, platform: opts.platform, locale, count: opts.count });
    return this.generateText(prompt, { locale, maxTokens: 200 }, opts.providerId);
  }

  async generateImagePrompt(opts: {
    topic: string;
    platform: Platform;
    locale?: string | null;
    style?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = generateImagePrompt({ topic: opts.topic, platform: opts.platform, locale, style: opts.style ?? null });
    return this.generateText(prompt, { locale, maxTokens: 300 }, opts.providerId);
  }

  async suggestPublishTimes(opts: {
    platform: Platform;
    timezone: string;
    locale?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = suggestPublishTimes({ platform: opts.platform, timezone: opts.timezone, locale });
    return this.generateText(prompt, { locale, maxTokens: 300 }, opts.providerId);
  }

  async createContentCalendar(opts: {
    topic: string;
    platforms: Platform[];
    locale?: string | null;
    brandVoice?: string | null;
    providerId?: string;
  }): Promise<AIEngineResult> {
    const locale = localeName(opts.locale);
    const prompt = createContentCalendar({
      topic: opts.topic,
      platforms: opts.platforms,
      locale,
      brandVoice: opts.brandVoice ?? null,
    });
    return this.generateText(prompt, { locale, maxTokens: 1000 }, opts.providerId);
  }
}

function localeName(locale?: string | null): Locale {
  const l = (locale ?? 'en') as Locale;
  return ['en', 'ar', 'fr', 'de'].includes(l) ? l : 'en';
}
