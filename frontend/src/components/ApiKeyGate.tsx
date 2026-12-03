/**
 * First-run API key gate. The dashboard cannot call authenticated endpoints
 * until the Worker API key is entered. Verifying before leaving this screen
 * avoids showing "Unauthorized" errors across every page.
 */

import { useState } from 'react';
import { Card, CardTitle, CardContent, Input, Button } from './ui';
import { getApiKey, setApiKey, verifyApiKey } from '../api';
import { t, Locale } from '../i18n';

export default function ApiKeyGate({
  locale,
  onAuthenticated,
  onUsePassword,
}: {
  locale: Locale;
  onAuthenticated: () => void;
  onUsePassword?: () => void;
}) {
  const [key, setKey] = useState(getApiKey() ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = key.trim();
    if (!cleaned) {
      setError('Enter the Worker SAP_API_KEY.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Verify first so a typo is never persisted.
      await verifyApiKey(cleaned);
      setApiKey(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The API key was rejected.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto mt-10">
      <Card>
        <CardTitle>{t(locale, 'apiKey')}</CardTitle>
        <CardContent className="space-y-4">
          <p className="text-sm text-gray-600">
            Enter the <code>SAP_API_KEY</code> configured on the Cloudflare Worker.
            It is stored only in this browser and sent as a Bearer header to your
            own Worker. It is never included in URLs or sent to any other service.
          </p>
          <form onSubmit={submit} className="space-y-3">
            <Input
              id="sap-api-key"
              label={t(locale, 'apiKey')}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              type="password"
              placeholder="Enter the Worker API key"
              disabled={busy}
            />
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={busy || !key.trim()}>
                {busy ? 'Verifying…' : t(locale, 'save')}
              </Button>
              <span className="text-xs text-gray-500">
                Leading/trailing spaces are ignored.
              </span>
            </div>
          </form>
          {error && (
            <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">
              {error}
            </div>
          )}
          {onUsePassword && (
            <div className="border-t border-gray-100 pt-3 text-sm">
              <button type="button" className="text-blue-700 hover:underline" onClick={onUsePassword}>
                Sign in with owner email and password
              </button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
