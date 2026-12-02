/**
 * Optional browser bridge status and controls. This page is useful only when
 * the operator explicitly enables the separate bridge service. Official API
 * publishing is independent and never depends on it.
 */

import { useEffect, useState } from 'react';
import { RefreshCw, Play, Square, KeyRound, Trash2, ShieldAlert, Globe } from 'lucide-react';
import { Card, CardTitle, Button, Badge, Input } from './ui';
import { api } from '../api';
import { Platform, SocialAccount } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';
type Profile = { id: string; platform: Platform; label: string; status: string; bridgeStatus?: string | null; lastError?: string | null; accountId?: string | null };
type BrowserJob = { id: string; kind: string; status: string; resultUrl?: string | null; errorMessage?: string | null; createdAt: string };

const PLATFORMS: Platform[] = ['x', 'facebook', 'pinterest'];

export default function BrowserBridge({ locale: _locale }: { locale: Locale }) {
  const [status, setStatus] = useState<any>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [jobs, setJobs] = useState<BrowserJob[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [platform, setPlatform] = useState<Platform>('x');
  const [label, setLabel] = useState('');
  const [accountId, setAccountId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, p, j, a] = await Promise.all([
        api.browser.status(),
        api.browser.profiles(),
        api.browser.jobs(),
        api.accounts.list(),
      ]);
      setStatus(s);
      setProfiles(p.profiles || []);
      setJobs(j.jobs || []);
      setAccounts(a.accounts || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const run = async (id: string, fn: () => Promise<any>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const createProfile = async () => {
    if (!label.trim()) { setError('Enter a profile label.'); return; }
    await run('create', async () => {
      await api.browser.createProfile({ platform, label, accountId: accountId || null });
      setLabel('');
      setAccountId('');
    });
  };

  const createCheck = async (p: Profile) => {
    await run(`check-${p.id}`, async () => {
      const res = await api.browser.createJob({ profileId: p.id, kind: 'session_check' });
      // Poll briefly so the status is visible without a manual refresh.
      const jobId = res.job?.id;
      if (jobId) {
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const j = await api.browser.job(jobId);
          if (['completed', 'failed', 'uncertain', 'cancelled'].includes(j.job?.status)) break;
        }
      }
    });
  };

  const enabled = status?.enabled === true;
  const online = status?.status === 'online';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Browser Bridge</h1>
          <p className="text-sm text-gray-500">Optional, isolated session verification. Official API publishing continues if this service is offline.</p>
        </div>
        <Button variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-4 w-4" /> Refresh</Button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="mb-0">Service status</CardTitle>
          <Badge status={!enabled ? 'disabled' : online ? 'online' : 'offline'}>{!enabled ? 'disabled' : status?.status}</Badge>
          {enabled && status?.health?.version && <span className="text-xs text-gray-500">version {String(status.health.version)}</span>}
        </div>
        {!enabled && (
          <p className="mt-3 text-sm text-gray-600">
            The bridge is disabled. Set <code className="rounded bg-gray-100 px-1">BROWSER_BRIDGE_ENABLED=true</code>,
            <code className="rounded bg-gray-100 px-1">BROWSER_BRIDGE_URL</code> and
            <code className="rounded bg-gray-100 px-1">BROWSER_BRIDGE_SECRET</code> on the Worker, then start the separate bridge service.
          </p>
        )}
        {enabled && !online && <p className="mt-3 text-sm text-amber-700">The bridge is configured but currently unreachable.</p>}
        <p className="mt-3 flex items-start gap-2 text-xs text-gray-500">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          The bridge never receives personal Chrome profiles. Each profile is a dedicated persistent Chromium profile. Cookies and profile files are never returned by the API.
        </p>
      </Card>

      {enabled && (
        <Card>
          <CardTitle>Create isolated profile</CardTitle>
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <label className="text-sm font-medium text-gray-700">Platform</label>
              <select value={platform} onChange={(e) => setPlatform(e.target.value as Platform)} className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900">
                {PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <Input label="Label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="X account A" />
            <div className="space-y-1">
              <label className="text-sm font-medium text-gray-700">Connected account (optional)</label>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900">
                <option value="">None</option>
                {accounts.filter((a) => a.platform === platform).map((a) => <option key={a.id} value={a.id}>{a.platformAccountName || a.id}</option>)}
              </select>
            </div>
            <div className="flex items-end"><Button onClick={createProfile} disabled={busy === 'create'}>Create profile</Button></div>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Profiles</CardTitle>
          {profiles.length === 0 && <p className="text-sm text-gray-500">No browser profiles.</p>}
          <div className="space-y-3">
            {profiles.map((p) => (
              <div key={p.id} className="rounded-lg border border-gray-200 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-gray-900">{p.label}</span>
                  <Badge status={p.status}>{p.status}</Badge>
                  <span className="text-xs text-gray-500">{p.platform}</span>
                </div>
                {p.lastError && <div className="mt-1 text-xs text-amber-700">{p.lastError}</div>}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={() => run(`start-${p.id}`, () => api.browser.action(p.id, 'start'))} disabled={!!busy}><Play className="h-3.5 w-3.5" /> Start</Button>
                  <Button size="sm" variant="secondary" onClick={() => run(`stop-${p.id}`, () => api.browser.action(p.id, 'stop'))} disabled={!!busy}><Square className="h-3.5 w-3.5" /> Stop</Button>
                  <Button size="sm" variant="secondary" onClick={() => run(`reauth-${p.id}`, () => api.browser.action(p.id, 'reauth'))} disabled={!!busy}><KeyRound className="h-3.5 w-3.5" /> Reauth</Button>
                  <Button size="sm" variant="secondary" onClick={() => createCheck(p)} disabled={!!busy}><Globe className="h-3.5 w-3.5" /> Session check</Button>
                  <Button size="sm" variant="danger" onClick={() => { if (window.confirm('Delete this isolated profile and its browser data?')) run(`del-${p.id}`, () => api.browser.removeProfile(p.id)); }} disabled={!!busy}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardTitle>Recent browser jobs</CardTitle>
          {jobs.length === 0 && <p className="text-sm text-gray-500">No browser jobs.</p>}
          <div className="space-y-2">
            {jobs.slice(0, 10).map((j) => (
              <div key={j.id} className="flex items-start justify-between gap-3 rounded-lg border border-gray-200 p-2 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-2"><span className="font-mono text-xs">{j.id.slice(0, 8)}</span><Badge status={j.status}>{j.status}</Badge><span className="text-gray-600">{j.kind}</span></div>
                  {j.errorMessage && <div className="mt-1 text-xs text-red-700">{j.errorMessage}</div>}
                  {j.resultUrl && <a className="mt-1 block truncate text-xs text-blue-600 hover:underline" href={j.resultUrl} target="_blank" rel="noreferrer">{j.resultUrl}</a>}
                </div>
                <span className="shrink-0 text-xs text-gray-400">{new Date(j.createdAt).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
