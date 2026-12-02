import { describe, it, expect } from 'vitest';
import { sanitizeErrorCode, sanitizeErrorText, sanitizeMetadata, sanitizeRawResponse } from '../src/security/redact';

describe('error redaction', () => {
  it('redacts credentials, cookies, query tokens, and personal data', () => {
    const text = sanitizeErrorText(
      'Authorization: Bearer sk-live-123\nCookie: session=abc; theme=dark\n' +
      'https://api.example.com/callback?access_token=oauth-secret&state=xyz ' +
      '{"refresh_token":"refresh-secret","client_secret":"client-secret"} ' +
      'owner@example.com account 1234567890123',
    );
    for (const secret of [
      'sk-live-123',
      'session=abc',
      'theme=dark',
      'oauth-secret',
      'refresh-secret',
      'client-secret',
      'owner@example.com',
      '1234567890123',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
    expect(text).toContain('[REDACTED_EMAIL]');
    expect(text).not.toContain('\n');
  });

  it('bounds persisted error text and normalises error codes', () => {
    expect(sanitizeErrorText('x'.repeat(2_000), 64)).toHaveLength(64);
    expect(sanitizeErrorCode('api error<script>')).toBe('API_ERROR_SCRIPT');
    expect(sanitizeErrorCode('')).toBe('UNKNOWN');
  });

  it('redacts nested audit metadata and raw response diagnostics', () => {
    const metadata = sanitizeMetadata({
      platform: 'x',
      error: 'Authorization: Bearer secret-token for owner@example.com',
      nested: { access_token: 'nested-secret' },
    });
    expect(JSON.stringify(metadata)).not.toContain('secret-token');
    expect(JSON.stringify(metadata)).not.toContain('owner@example.com');
    expect(JSON.stringify(metadata)).not.toContain('nested-secret');

    const raw = sanitizeRawResponse({ error: 'invalid token', access_token: 'raw-secret' });
    expect(raw).not.toContain('raw-secret');
  });
});
