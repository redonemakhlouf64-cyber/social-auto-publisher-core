/**
 * Social Accounts: connect X, Facebook Pages, Pinterest; show status; disconnect.
 */

import { useState, useEffect } from 'react';
import { Card, CardTitle, CardContent, Button, Badge } from './ui';
import { api } from '../api';
import { t } from '../i18n';
import { Platform } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';

type Account = { id: string; platform: Platform; platformAccountName?: string | null; isActive: boolean; connectedAt: string };

const PLATFORM_LABELS: Record<Platform, string> = {
  x: 'X / Twitter',
  facebook: 'Facebook Page',
  pinterest: 'Pinterest',
};

const CONNECT_ACTIONS: Record<Platform, () => void> = {};

export default function Accounts({ locale }: { locale: Locale }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<Platform | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await api.accounts.list();
        setAccounts(data.accounts || []);
      } catch (err: any) {
        setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
      return () => { cancelled = true; };
    })();
  }, [locale]);

  const handleConnect = async (platform: Platform) => {
    setConnecting(platform);
    setError(null);
    try {
      const state = crypto.randomUUID();
      const data = await api.accounts.connect(platform, state);
      // Open the OAuth URL in the same tab (platform redirects back to /api/v1/auth/:platform/callback)
      window.location.href = data.authorizationUrl;
    } catch (err: any) {
      setError(err.message);
    } finally {
      setConnecting(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    if (!window.confirm(t(locale, 'disconnect'))) return;
    try {
      await api.accounts.disconnect(id);
      setAccounts(accounts.filter((a) => a.id !== id));
    } catch (err: any) {
      setError(err.message);
    }
  };

  if (loading) return <div className="p-4">{t(locale, 'loading')}</div>;
  if (error) return <div className="p-4 text-red-600">{error}</div>;

  const platforms: Platform[] = ['x', 'facebook', 'pinterest'];

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'accounts')}</CardTitle>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {platforms.map((p) => {
              const connected = accounts.some((a) => a.platform === p);
              return (
                <Card key={p} className="p-4">
                  <div className="flex items-center justify-between mb-3">
                    <span className="font-medium">{PLATFORM_LABELS[p]}</span>
                    <Badge status={connected ? 'published' : 'draft'}>{connected ? t(locale, 'connected') : '—'}</Badge>
                  </div>
                  <Button
                    variant={connected ? 'secondary' : 'primary'}
                    onClick={() => handleConnect(p)}
                    disabled={connecting === p}
                  >
                    {connected ? t(locale, 'disconnect') : t(locale, { x: 'connectX', facebook: 'connectFacebook', pinterest: 'connectPinterest' }[p])}
                  </Button>
                </Card>
              );
            })}
          </div>

          <div className="border-t border-gray-200 pt-4">
            <CardTitle className="text-sm font-semibold text-gray-600 mb-3">Connected accounts</CardTitle>
            <div className="space-y-2">
              {accounts.length ? (
                accounts.map((a) => (
                  <div key={a.id} className="flex items-center justify-between p-2 bg-gray-50 rounded">
                    <div>
                      <div className="text-sm font-medium">{a.platformAccountName ?? a.platform}</div>
                      <div className="text-xs text-gray-500">{a.platform} • {new Date(a.connectedAt).toLocaleDateString()}</div>
                    </div>
                    <Button variant="danger" size="sm" onClick={() => handleDisconnect(a.id)}>
                      {t(locale, 'disconnect')}
                    </Button>
                  </div>
                ))
              ) : (
                <p className="text-sm text-gray-500">No accounts connected yet.</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
