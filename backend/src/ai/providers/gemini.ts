/**
 * Google Gemini provider (Generative Language API).
 * Endpoint: https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
 */

import type { AIGenerateOpts, AIProviderResponse } from '../../types';
import { BaseAIProvider, AIProviderError, NotConfiguredProviderError, aiProviderFetch } from './base';

export class GeminiProvider extends BaseAIProvider {
  readonly id = 'gemini';
  readonly name = 'Google Gemini';

  constructor(private readonly apiKey?: string, private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta') {
    super();
  }

  async generateText(prompt: string, opts?: AIGenerateOpts): Promise<AIProviderResponse> {
    if (!this.apiKey) throw new NotConfiguredProviderError(this.id);
    const model = opts?.model?.trim() || 'gemini-1.5-flash-latest';
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: opts?.temperature ?? 0.7,
        ...(opts?.maxTokens ? { maxOutputTokens: opts.maxTokens } : {}),
      },
    };

    // Send the key in a header, not a query string, so it cannot leak through
    // request URLs, proxy logs, or browser history.
    const res = await aiProviderFetch(this.id, `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AIProviderError(this.id, `Gemini API error ${res.status}: ${text.slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }

    const data = (await res.json()) as {
      modelVersion?: string;
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
      error?: unknown;
    };
    if (data.error) {
      throw new AIProviderError(this.id, JSON.stringify(data.error), undefined, true);
    }
    return {
      text: data.candidates?.[0]?.content?.parts?.[0]?.text ?? '',
      model: data.modelVersion ?? model,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount,
        outputTokens: data.usageMetadata?.candidatesTokenCount,
        totalTokens: data.usageMetadata?.totalTokenCount,
      },
    };
  }
}
