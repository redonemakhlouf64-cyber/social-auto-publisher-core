/**
 * Google Gemini provider (Generative Language API).
 * Endpoint: https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
 */

import type { AIGenerateOpts } from '../../types';
import { BaseAIProvider, AIProviderError, NotConfiguredProviderError, aiProviderFetch } from './base';

export class GeminiProvider extends BaseAIProvider {
  readonly id = 'gemini';
  readonly name = 'Google Gemini';

  constructor(private readonly apiKey?: string, private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta') {
    super();
  }

  async generateText(prompt: string, opts?: AIGenerateOpts): Promise<string> {
    if (!this.apiKey) throw new NotConfiguredProviderError(this.id);
    const model = 'gemini-1.5-flash-latest';
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: opts?.temperature ?? 0.7,
        ...(opts?.maxTokens ? { maxOutputTokens: opts.maxTokens } : {}),
      },
    };

    const res = await aiProviderFetch(this.id, `${this.baseUrl}/models/${model}:generateContent?key=${this.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIProviderError(this.id, `Gemini API error ${res.status}: ${text.slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: unknown;
    };
    if (data.error) {
      throw new AIProviderError(this.id, JSON.stringify(data.error), undefined, true);
    }
    return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  }
}
