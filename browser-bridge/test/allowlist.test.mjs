import test from 'node:test';
import assert from 'node:assert/strict';
import { assertAllowedUrl, platformForUrl } from '../src/allowlist.mjs';

test('allows only platform HTTPS origins', () => {
  assert.equal(assertAllowedUrl('x', 'https://x.com/user/status/1'), 'https://x.com/user/status/1');
  assert.equal(assertAllowedUrl('facebook', 'https://www.facebook.com/page/posts/1'), 'https://www.facebook.com/page/posts/1');
  assert.equal(assertAllowedUrl('pinterest', 'https://www.pinterest.com/pin/1/'), 'https://www.pinterest.com/pin/1/');
  assert.throws(() => assertAllowedUrl('x', 'https://evil.example/'), /URL_NOT_ALLOWED/);
  assert.throws(() => assertAllowedUrl('x', 'http://x.com/'), /HTTPS_REQUIRED/);
  assert.throws(() => assertAllowedUrl('x', 'https://x.com.evil.example/'), /URL_NOT_ALLOWED/);
  assert.equal(platformForUrl('https://www.facebook.com/page'), 'facebook');
  assert.equal(platformForUrl('https://evil.example/'), null);
});
