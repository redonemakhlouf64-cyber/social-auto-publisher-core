/**
 * Social account service: connect (OAuth), list, disconnect.
 */

import type { Database } from '../db';
import type { Platform, SocialAccount } from '../types';
import { AdapterRegistry } from '../adapters/registry';
import { encrypt, decrypt } from '../crypto';

export class AccountService {
  constructor(
    private readonly db: Database,
    private readonly registry: AdapterRegistry,
    private readonly encryptionSecret: string,
    private readonly userId: string,
  ) {}

  async connect(platform: Platform, state: string): Promise<{ authorizationUrl: string; state: string }> {
    const adapter = this.registry.get(platform);
    const { authorizationUrl } = await adapter.connect(state);
    return { authorizationUrl, state };
  }

  async completeConnect(
    platform: Platform,
    callbackParams: Record<string, string>,
  ): Promise<SocialAccount> {
    const adapter = this.registry.get(platform);
    const tokens = await adapter.handleCallback(callbackParams);

    const encrypted = await encrypt(this.encryptionSecret, tokens.accessToken);
    const encryptedRefresh = tokens.refreshToken ? await encrypt(this.encryptionSecret, tokens.refreshToken) : undefined;

    const metadata = tokens.metadata ? JSON.stringify(tokens.metadata) : null;

    const id = await this.db.createAccount({
      userId: this.userId,
      platform,
      platformAccountId: tokens.platformAccountId,
      platformAccountName: tokens.platformAccountName ?? null,
      accessTokenEncrypted: encrypted,
      accessTokenExpiresAt: tokens.expiresInSeconds
        ? new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString()
        : null,
      refreshTokenEncrypted: encryptedRefresh ?? null,
      scope: tokens.scope ?? null,
      metadata,
      isActive: true,
    });

    const account = await this.db.getAccount(id);
    if (!account) throw new Error('Failed to persist social account');
    return account;
  }

  async listAccounts(): Promise<SocialAccount[]> {
    return this.db.listAccounts(this.userId);
  }

  async getAccount(id: string): Promise<SocialAccount | null> {
    const account = await this.db.getAccount(id);
    if (!account || account.userId !== this.userId) return null;
    return account;
  }

  async disconnect(id: string): Promise<boolean> {
    const account = await this.getAccount(id);
    if (!account) return false;
    await this.db.deleteAccount(id);
    return true;
  }

  /** Decrypt an account's access token (caller must be authorized for the account). */
  async getAccessToken(account: SocialAccount): Promise<string> {
    return decrypt(this.encryptionSecret, account.accessTokenEncrypted);
  }
}
