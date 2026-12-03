/**
 * Provider request shape, model configuration, token usage, and secret-safe
 * endpoint handling.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { OpenAIProvider } from '../../src/ai/providers/openai';
import { AnthropicProvider } from '../../src/ai/providers/anthropic';
import { GeminiProvider } from '../../src/ai/providers/gemini';

const origFetch = globalThis.fetch;
let captured: { url: string; init: RequestInit } | null = null;

function mockFetch(body: unknown) {
  captured = null;
  globalThis.fetch = (async (url: any, init?: RequestInit) => {
    captured = { url: String(url), init: init ?? {} };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

afterEach(() => { globalThis.fetch = origFetch; });

describe('AI provider adapters', () => {
  it('sends the configured model and returns OpenAI usage metadata', async () => {
    mockFetch({
      model: 'gpt-test',
      choices: [{ message: { content: '  hello  ' } }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    });
    const provider = new OpenAIProvider('secret-openai');
    const result = await provider.generateText('prompt', { model: 'gpt-test' });
    const body = JSON.parse(String(captured?.init.body));
    expect(body.model).toBe('gpt-test');
    expect(captured?.url).not.toContain('secret-openai');
    expect(result).toMatchObject({
      text: '  hello  ',
      model: 'gpt-test',
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    });
  });

  it('sends the configured model and returns Anthropic usage metadata', async () => {
    mockFetch({
      model: 'claude-test',
      content: [{ type: 'text', text: 'bonjour' }],
      usage: { input_tokens: 5, output_tokens: 6 },
    });
    const provider = new AnthropicProvider('secret-anthropic');
    const result = await provider.generateText('prompt', { model: 'claude-test' });
    const body = JSON.parse(String(captured?.init.body));
    expect(body.model).toBe('claude-test');
    expect(result).toMatchObject({
      text: 'bonjour',
      model: 'claude-test',
      usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 },
    });
  });

  it('keeps the Gemini key out of the URL and returns usage metadata', async () => {
    mockFetch({
      modelVersion: 'gemini-test',
      candidates: [{ content: { parts: [{ text: 'مرحبا' }] } }],
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 },
    });
    const provider = new GeminiProvider('secret-gemini');
    const result = await provider.generateText('prompt', { model: 'gemini-test' });
    expect(captured?.url).not.toContain('secret-gemini');
    expect((captured?.init.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-gemini');
    expect(result).toMatchObject({
      text: 'مرحبا',
      model: 'gemini-test',
      usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
    });
  });
});
