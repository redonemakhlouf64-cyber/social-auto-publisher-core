/**
 * AI provider interface. Providers are swappable; none is hardcoded.
 * Each provider must fail loudly (throw) when credentials are missing.
 */

import type { AIProvider, AIGenerateOpts } from '../../types';

export abstract class BaseAIProvider implements AIProvider {
  abstract readonly id: string;
  abstract readonly name: string;

  async generateText(_prompt: string, _opts?: AIGenerateOpts): Promise<string> {
    throw new Error(`Provider ${this.id} does not support text generation`);
  }
}

export class NotConfiguredProviderError extends Error {
  constructor(providerId: string) {
    super(`AI provider "${providerId}" is not configured. Set its API key (e.g. OPENAI_API_KEY). Generation will not work until a provider credential is configured.`);
    this.name = 'NotConfiguredProviderError';
  }
}

export class AIProviderError extends Error {
  constructor(providerId: string, message: string, public readonly statusCode?: number, public readonly retryable: boolean = false) {
    super(`[${providerId}] ${message}`);
    this.name = 'AIProviderError';
  }
}
