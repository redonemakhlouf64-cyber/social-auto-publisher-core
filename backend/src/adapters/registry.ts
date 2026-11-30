/**
 * Adapter registry. Maps platform names to adapter instances and resolves
 * credentials from environment variables / bindings.
 */

import type { SocialAdapter, Platform, Env, AdapterConnectResult } from '../types';
import { PLATFORMS } from '../types';
import { XAdapter } from './x';
import { FacebookAdapter } from './facebook';
import { PinterestAdapter } from './pinterest';
import { NotConfiguredError } from './base';

export class AdapterRegistry {
  private adapters = new Map<Platform, SocialAdapter>();

  constructor(private readonly env: Env) {}

  private get platformCreds() {
    return {
      x: { key: this.env.TWITTER_CONSUMER_KEY, secret: this.env.TWITTER_CONSUMER_SECRET },
      facebook: { key: this.env.FACEBOOK_APP_ID, secret: this.env.FACEBOOK_APP_SECRET },
      pinterest: { key: this.env.PINTEREST_APP_ID, secret: this.env.PINTEREST_APP_SECRET },
    };
  }

  private requireConfigured(platform: Platform): void {
    const credentials = this.platformCreds[platform];
    if (!credentials.key || !credentials.secret) {
      throw new NotConfiguredError(platform);
    }
  }

  get(platform: Platform): SocialAdapter {
    const existing = this.adapters.get(platform);
    if (existing) return existing;

    this.requireConfigured(platform);

    let adapter: SocialAdapter;
    switch (platform) {
      case 'x':
        adapter = new XAdapter(this.env);
        break;
      case 'facebook':
        adapter = new FacebookAdapter(this.env);
        break;
      case 'pinterest':
        adapter = new PinterestAdapter(this.env);
        break;
      default:
        throw new NotConfiguredError(platform, `Unknown platform ${platform}`);
    }

    this.adapters.set(platform, adapter);
    return adapter;
  }

  async connect(platform: Platform, state: string): Promise<AdapterConnectResult> {
    return this.get(platform).connect(state);
  }

  has(platform: Platform): boolean {
    const credentials = this.platformCreds[platform];
    return Boolean(credentials.key && credentials.secret);
  }

  configuredPlatforms(): Platform[] {
    return PLATFORMS.filter((platform) => this.has(platform));
  }
}
