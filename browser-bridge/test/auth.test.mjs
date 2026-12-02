import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifier, signRequest } from '../src/auth.mjs';

const secret = 'test-secret-that-is-long-enough-for-hmac';

test('accepts a correctly signed request', () => {
  const now = () => 1_700_000_000_000;
  const verify = createVerifier({ secret, now });
  const signed = signRequest({ secret, method: 'POST', path: '/jobs', body: '{"a":1}', timestamp: '1700000000000', nonce: 'nonce-1' });
  assert.equal(verify({ ...signed, method: 'POST', path: '/jobs', body: '{"a":1}' }).ok, true);
});

test('rejects a replayed nonce', () => {
  const now = () => 1_700_000_000_000;
  const verify = createVerifier({ secret, now });
  const signed = signRequest({ secret, method: 'GET', path: '/health', body: '', timestamp: '1700000000000', nonce: 'nonce-2' });
  assert.equal(verify({ ...signed, method: 'GET', path: '/health', body: '' }).ok, true);
  const replay = verify({ ...signed, method: 'GET', path: '/health', body: '' });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'REPLAYED_REQUEST');
});

test('rejects stale timestamps and tampered bodies', () => {
  const now = () => 1_700_000_000_000;
  const verify = createVerifier({ secret, now });
  const stale = signRequest({ secret, method: 'GET', path: '/health', body: '', timestamp: '1699990000000', nonce: 'nonce-3' });
  assert.equal(verify({ ...stale, method: 'GET', path: '/health', body: '' }).code, 'STALE_SIGNATURE');
  const signed = signRequest({ secret, method: 'POST', path: '/jobs', body: '{"safe":true}', timestamp: '1700000000000', nonce: 'nonce-4' });
  assert.equal(verify({ ...signed, method: 'POST', path: '/jobs', body: '{"safe":false}' }).code, 'INVALID_SIGNATURE');
});
