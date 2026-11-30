import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, sha256Hex, constantTimeEqual } from '../src/crypto';

const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('crypto', () => {
  it('encrypts and decrypts a value', async () => {
    const plaintext = 'super-secret-token-123';
    const ciphertext = await encrypt(SECRET, plaintext);
    expect(ciphertext).not.toBe(plaintext);
    const decrypted = await decrypt(SECRET, ciphertext);
    expect(decrypted).toBe(plaintext);
  });

  it('produces different ciphertexts for the same plaintext (random IV)', async () => {
    const a = await encrypt(SECRET, 'hello');
    const b = await encrypt(SECRET, 'hello');
    expect(a).not.toBe(b);
    expect(await decrypt(SECRET, a)).toBe('hello');
    expect(await decrypt(SECRET, b)).toBe('hello');
  });

  it('fails to decrypt with the wrong key', async () => {
    const ciphertext = await encrypt(SECRET, 'data');
    await expect(decrypt('wrong-key-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', ciphertext)).rejects.toThrow();
  });

  it('sha256Hex is deterministic', async () => {
    const a = await sha256Hex('abc');
    const b = await sha256Hex('abc');
    expect(a).toBe(b);
    expect(a.length).toBe(64);
  });

  it('constantTimeEqual works', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});
