/**
 * AI provider interface. Providers are swappable; none is hardcoded.
 * Each provider must fail loudly (throw) when credentials are missing.
 */

import type { AIProvider, AIGenerateOpts, AIProviderResponse } from '../../types';
import { externalRequestSignal, isTimeoutError } from '../../security/http';

export abstract class BaseAIProvider implements AIProvider {
  abstract readonly id: string;
  abstract readonly name: string;

  async generateText(_prompt: string, _opts?: AIGenerateOpts): Promise<string | AIProviderResponse> {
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

/**
 * Bounded outbound request for AI providers. Timeouts and network failures are
 * converted to a stable provider error so the API never hangs or leaks raw
 * upstream details.
 */
export async function aiProviderFetch(
  providerId: string,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await fetch(input, {
      ...init,
      signal: externalRequestSignal(init?.signal),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new AIProviderError(providerId, 'The AI provider request timed out.', 504, true);
    }
    throw new AIProviderError(providerId, 'The AI provider request failed.', 502, true);
  }
}
