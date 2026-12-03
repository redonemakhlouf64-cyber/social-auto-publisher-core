/**
 * Owner password login. Uses an HttpOnly session cookie; the API key remains
 * available as an explicit fallback for existing installations.
 */

import { useState } from 'react';
import { Lock, KeyRound } from 'lucide-react';
import { Card, CardTitle, CardContent, Input, Button } from './ui';
import { adminAuth } from '../api';

export default function AdminLogin({
  onAuthenticated,
  onUseApiKey,
}: {
  onAuthenticated: () => void;
  onUseApiKey: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await adminAuth.login(email, password);
      setPassword('');
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await adminAuth.resetWithApiKey(newPassword, apiKey);
      setNewPassword('');
      setApiKey('');
      setResetMode(false);
      setMessage('Password reset. Sign in with the new password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto mt-10">
      <Card>
        <CardTitle>
          <span className="inline-flex items-center gap-2">
            <Lock className="h-5 w-5" /> {resetMode ? 'Reset owner password' : 'Owner sign in'}
          </span>
        </CardTitle>
        <CardContent className="space-y-4">
          <p className="text-sm text-gray-600">
            {resetMode
              ? 'Reset requires the high-privilege Worker SAP_API_KEY. All browser sessions will be revoked.'
              : 'Sign in with your owner email and password. The session is stored in a secure HttpOnly cookie.'}
          </p>

          {!resetMode ? (
            <form onSubmit={login} className="space-y-3">
              <Input
                id="admin-email"
                label="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@example.com"
                disabled={busy}
              />
              <Input
                id="admin-password"
                label="Password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Owner password"
                disabled={busy}
              />
              <Button type="submit" disabled={busy || !email.trim() || !password}>
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          ) : (
            <form onSubmit={reset} className="space-y-3">
              <Input
                id="admin-new-password"
                label="New password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 12 characters, 3 character classes"
                disabled={busy}
              />
              <Input
                id="admin-reset-key"
                label="Worker SAP_API_KEY"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Enter the Worker API key"
                disabled={busy}
              />
              <Button type="submit" disabled={busy || !newPassword || !apiKey.trim()}>
                {busy ? 'Resetting…' : 'Reset password'}
              </Button>
            </form>
          )}

          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}
          {message && <div className="p-3 rounded-lg bg-green-50 text-green-700 text-sm">{message}</div>}

          <div className="flex flex-wrap items-center gap-4 border-t border-gray-100 pt-3 text-sm">
            {!resetMode ? (
              <button type="button" className="text-blue-700 hover:underline" onClick={() => setResetMode(true)}>
                Forgot password / reset with API key
              </button>
            ) : (
              <button type="button" className="text-blue-700 hover:underline" onClick={() => setResetMode(false)}>
                Back to sign in
              </button>
            )}
            <button type="button" className="inline-flex items-center gap-1 text-gray-600 hover:underline" onClick={onUseApiKey}>
              <KeyRound className="h-3.5 w-3.5" /> Use API key instead
            </button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
