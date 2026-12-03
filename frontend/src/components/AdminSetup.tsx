/**
 * First-run owner password setup. Bootstrapped with the existing Worker API key
 * so there is no public admin registration and no default credential.
 */

import { useState } from 'react';
import { ShieldCheck, KeyRound } from 'lucide-react';
import { Card, CardTitle, CardContent, Input, Button } from './ui';
import { adminAuth } from '../api';

export default function AdminSetup({
  onAuthenticated,
  onUseApiKey,
}: {
  onAuthenticated: () => void;
  onUseApiKey: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError('The password confirmation does not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await adminAuth.setup(email, password, apiKey);
      setPassword('');
      setConfirm('');
      setApiKey('');
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto mt-10">
      <Card>
        <CardTitle>
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" /> Secure the owner account
          </span>
        </CardTitle>
        <CardContent className="space-y-4">
          <p className="text-sm text-gray-600">
            No owner password is configured yet. Choose a password now. Setup is
            authorized by the existing Worker <code>SAP_API_KEY</code>; the key is
            used once and is not stored by this screen.
          </p>
          <form onSubmit={submit} className="space-y-3">
            <Input
              id="setup-email"
              label="Owner email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@example.com"
              disabled={busy}
            />
            <Input
              id="setup-password"
              label="New password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 12 characters, 3 character classes"
              disabled={busy}
            />
            <Input
              id="setup-confirm"
              label="Confirm password"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              disabled={busy}
            />
            <Input
              id="setup-api-key"
              label="Worker SAP_API_KEY"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Enter the existing Worker API key"
              disabled={busy}
            />
            <Button type="submit" disabled={busy || !email.trim() || !password || !confirm || !apiKey.trim()}>
              {busy ? 'Saving…' : 'Set password and sign in'}
            </Button>
          </form>
          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}
          <div className="border-t border-gray-100 pt-3 text-sm">
            <button type="button" className="inline-flex items-center gap-1 text-gray-600 hover:underline" onClick={onUseApiKey}>
              <KeyRound className="h-3.5 w-3.5" /> Continue with API key only
            </button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
