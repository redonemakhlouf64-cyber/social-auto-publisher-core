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
    // Keep a one-time CSRF state server-side. Facebook/Pinterest echo it back;
    // X OAuth 1.0a does not, so its callback is protected by the request token.
    await this.db.setSetting(`oauth_state:${state}`, JSON.stringify({ platform, createdAt: Date.now() }));
    return { authorizationUrl, state };
  }

  private async verifyOAuthState(platform: Platform, callbackParams: Record<string, string>): Promise<void> {
    if (platform === 'x') return;
    const state = callbackParams.state;
    if (!state) throw new Error('MISSING_OAUTH_STATE');
    const raw = await this.db.getSetting(`oauth_state:${state}`);
    if (!raw) throw new Error('INVALID_OAUTH_STATE');
    await this.db.deleteSetting(`oauth_state:${state}`);
    let stored: { platform?: string; createdAt?: number };
    try {
      stored = JSON.parse(raw) as { platform?: string; createdAt?: number };
    } catch {
      throw new Error('INVALID_OAUTH_STATE');
    }
    if (stored.platform !== platform) throw new Error('INVALID_OAUTH_STATE');
    if (!stored.createdAt || Date.now() - stored.createdAt > 15 * 60 * 1000) {
      throw new Error('EXPIRED_OAUTH_STATE');
    }
  }

  async completeConnect(
    platform: Platform,
    callbackParams: Record<string, string>,
  ): Promise<SocialAccount> {
    await this.verifyOAuthState(platform, callbackParams);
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

  /** Persist a Pinterest board selection in account metadata (never a token). */
  async setSelectedBoard(account: SocialAccount, boardId: string): Promise<void> {
    let metadata: Record<string, unknown> = {};
    if (account.metadata) {
      try {
        const parsed = JSON.parse(account.metadata);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
      } catch {
        metadata = {};
      }
    }
    metadata.selectedBoardId = boardId;
    await this.db.updateAccountTokens(account.id, { metadata: JSON.stringify(metadata) });
  }

  /** List Pinterest boards through the official API. */
  async listBoards(account: SocialAccount): Promise<Array<{ id: string; name: string }>> {
    if (account.platform !== 'pinterest') throw new Error('Boards are only available for Pinterest accounts.');
    const adapter = this.registry.get('pinterest');
    if (!adapter.listBoards) throw new Error('Pinterest board listing is unavailable.');
    const token = await this.getAccessToken(account);
    return adapter.listBoards(token);
  }

  /** Public account shape: encrypted tokens are always removed. */
  static publicAccount(account: SocialAccount) {
    const {
      accessTokenEncrypted: _accessTokenEncrypted,
      refreshTokenEncrypted: _refreshTokenEncrypted,
      ...safe
    } = account;
    return safe;
  }
}
