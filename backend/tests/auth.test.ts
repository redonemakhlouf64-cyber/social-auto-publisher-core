import { describe, it, expect } from 'vitest';
import { verifyApiKeyAsync } from '../src/auth';

describe('auth', () => {
  const env = { SAP_API_KEY: 'test-api-key-12345' } as any;

  it('accepts a valid bearer token', async () => {
    expect(await verifyApiKeyAsync(env, 'Bearer test-api-key-12345')).toBe(true);
  });

  it('accepts a token without Bearer prefix', async () => {
    expect(await verifyApiKeyAsync(env, 'test-api-key-12345')).toBe(true);
  });

  it('rejects a wrong token', async () => {
    expect(await verifyApiKeyAsync(env, 'Bearer wrong-key')).toBe(false);
  });

  it('rejects missing token', async () => {
    expect(await verifyApiKeyAsync(env, undefined)).toBe(false);
  });

  it('rejects when server key not configured', async () => {
    expect(await verifyApiKeyAsync({} as any, 'Bearer anything')).toBe(false);
  });
});
