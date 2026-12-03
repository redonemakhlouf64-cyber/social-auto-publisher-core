/**
 * OpenAI provider (Chat Completions API).
 * Endpoint: https://api.openai.com/v1/chat/completions
 */

import type { AIGenerateOpts } from '../../types';
import { BaseAIProvider, AIProviderError, NotConfiguredProviderError, aiProviderFetch } from './base';

export class OpenAIProvider extends BaseAIProvider {
  readonly id = 'openai';
  readonly name = 'OpenAI';

  constructor(private readonly apiKey?: string, private readonly baseUrl = 'https://api.openai.com/v1') {
    super();
  }

  async generateText(prompt: string, opts?: AIGenerateOpts): Promise<string> {
    if (!this.apiKey) throw new NotConfiguredProviderError(this.id);
    const model = opts?.maxTokens ? 'gpt-4o-mini' : 'gpt-4o-mini';
    const body: Record<string, unknown> = {
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: opts?.temperature ?? 0.7,
    };
    if (opts?.maxTokens) body.max_tokens = opts.maxTokens;

    const res = await aiProviderFetch(this.id, `${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIProviderError(this.id, `OpenAI API error ${res.status}: ${text.slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: unknown;
    };
    if (data.error) {
      throw new AIProviderError(this.id, JSON.stringify(data.error), undefined, true);
    }
    return data.choices?.[0]?.message?.content ?? '';
  }
}
