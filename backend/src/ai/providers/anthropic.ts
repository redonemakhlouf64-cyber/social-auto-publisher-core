/**
 * Anthropic provider (Messages API).
 * Endpoint: https://api.anthropic.com/v1/messages
 */

import type { AIGenerateOpts } from '../../types';
import { BaseAIProvider, AIProviderError, NotConfiguredProviderError, aiProviderFetch } from './base';

export class AnthropicProvider extends BaseAIProvider {
  readonly id = 'anthropic';
  readonly name = 'Anthropic';

  constructor(private readonly apiKey?: string, private readonly baseUrl = 'https://api.anthropic.com/v1') {
    super();
  }

  async generateText(prompt: string, opts?: AIGenerateOpts): Promise<string> {
    if (!this.apiKey) throw new NotConfiguredProviderError(this.id);
    const body: Record<string, unknown> = {
      model: 'claude-3-haiku-20240307',
      max_tokens: opts?.maxTokens ?? 1000,
      temperature: opts?.temperature ?? 0.7,
      messages: [{ role: 'user', content: prompt }],
    };

    const res = await aiProviderFetch(this.id, `${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIProviderError(this.id, `Anthropic API error ${res.status}: ${text.slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      error?: unknown;
    };
    if (data.error) {
      throw new AIProviderError(this.id, JSON.stringify(data.error), undefined, true);
    }
    return data.content?.[0]?.text ?? '';
  }
}
