import { describe, it, expect, vi } from 'vitest';
import { AccountService } from '../src/services/accounts';
import type { Database } from '../src/db';
import type { AdapterRegistry } from '../src/adapters/registry';

const ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function harness() {
  const settings = new Map<string, string>();
  const db = {
    setSetting: vi.fn(async (k: string, v: string) => { settings.set(k, v); }),
    getSetting: vi.fn(async (k: string) => settings.get(k) ?? null),
    deleteSetting: vi.fn(async (k: string) => { settings.delete(k); }),
    createAccount: vi.fn(async (a: { accessTokenEncrypted: string }) => {
      expect(a.accessTokenEncrypted).not.toBe('plaintext-access-token');
      return 'acc-1';
    }),
    getAccount: vi.fn(async () => ({
      id: 'acc-1', userId: 'owner', platform: 'facebook',
      platformAccountId: 'page-1', platformAccountName: 'Page',
      accessTokenEncrypted: 'enc', refreshTokenEncrypted: null,
      accessTokenExpiresAt: null, scope: 'pages', metadata: null,
      isActive: true, connectedAt: '', updatedAt: '',
    })),
  };
  const adapter = {
    platform: 'facebook',
    connect: vi.fn(async (state: string) => ({ authorizationUrl: `https://example.com/oauth?state=${state}`, state })),
    handleCallback: vi.fn(async () => ({
      accessToken: 'plaintext-access-token',
      refreshToken: null,
      platformAccountId: 'page-1',
      platformAccountName: 'Page',
      scope: 'pages',
    })),
  };
  const registry = { get: () => adapter } as unknown as AdapterRegistry;
  const svc = new AccountService(db as unknown as Database, registry, ENC_KEY, 'owner');
  return { svc, db, adapter, settings };
}

describe('AccountService OAuth state', () => {
  it('stores a one-time state when starting a connection', async () => {
    const { svc, settings } = harness();
    const res = await svc.connect('facebook', 'state-1');
    expect(res.state).toBe('state-1');
    expect(settings.has('oauth_state:state-1')).toBe(true);
  });

  it('rejects a callback with no state', async () => {
    const { svc } = harness();
    await expect(svc.completeConnect('facebook', { code: 'c' })).rejects.toThrow('MISSING_OAUTH_STATE');
  });

  it('rejects an unknown state', async () => {
    const { svc } = harness();
    await expect(svc.completeConnect('facebook', { code: 'c', state: 'nope' })).rejects.toThrow('INVALID_OAUTH_STATE');
  });

  it('rejects an expired state', async () => {
    const { svc, settings } = harness();
    settings.set('oauth_state:old', JSON.stringify({ platform: 'facebook', createdAt: Date.now() - 16 * 60 * 1000 }));
    await expect(svc.completeConnect('facebook', { code: 'c', state: 'old' })).rejects.toThrow('EXPIRED_OAUTH_STATE');
  });

  it('accepts a valid state, deletes it, and encrypts the token', async () => {
    const { svc, adapter, settings } = harness();
    await svc.connect('facebook', 'state-2');
    const account = await svc.completeConnect('facebook', { code: 'c', state: 'state-2' });
    expect(adapter.handleCallback).toHaveBeenCalled();
    expect(account.id).toBe('acc-1');
    expect(settings.has('oauth_state:state-2')).toBe(false);
  });
});
