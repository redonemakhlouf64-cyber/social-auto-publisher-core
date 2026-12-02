/**
 * Delivery Monitor: per-platform status for recent posts, attempt history,
 * remote links, sanitized errors, and safe retries (uncertain requires confirm).
 */

import { useEffect, useState } from 'react';
import { RefreshCw, ExternalLink, RotateCcw, AlertTriangle } from 'lucide-react';
import { Card, Button, Badge } from './ui';
import { api } from '../api';
import { Delivery } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';

const PLATFORM_LABELS: Record<string, string> = { x: 'X / Twitter', facebook: 'Facebook Page', pinterest: 'Pinterest' };
const STATE_STATUS: Record<string, string> = {
  draft: 'draft', scheduled: 'scheduled', queued: 'queued', processing: 'processing',
  published: 'published', failed: 'failed', retrying: 'retrying', cancelled: 'cancelled', uncertain: 'uncertain',
};

export default function DeliveryMonitor({ locale: _locale }: { locale: Locale }) {
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.posts.recentDeliveries(100);
      setDeliveries(data.deliveries || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const retry = async (d: Delivery) => {
    if (d.state === 'uncertain' && !window.confirm('The platform may already have accepted this post. Retrying can create a duplicate. Continue?')) return;
    setRetrying(d.target.id);
    setError(null);
    try {
      await api.posts.retryDelivery(d.target.postId, d.target.id, d.state === 'uncertain');
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setRetrying(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Delivery Monitor</h1>
          <p className="text-sm text-gray-500">One row per platform delivery. Partial success is visible, never hidden.</p>
        </div>
        <Button variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-4 w-4" /> Refresh</Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle className="h-4 w-4 mt-0.5" /><span>{error}</span>
        </div>
      )}

      {loading && <p className="text-sm text-gray-500">Loading deliveries...</p>}
      {!loading && deliveries.length === 0 && (
        <Card><p className="text-sm text-gray-500">No deliveries yet. Create a post in the Composer.</p></Card>
      )}

      <div className="space-y-3">
        {deliveries.map((d) => {
          const lastAttempt = d.attempts[d.attempts.length - 1];
          const canRetry = d.state === 'failed' || d.state === 'uncertain';
          return (
            <Card key={d.target.id}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-gray-900">{PLATFORM_LABELS[d.target.platform] ?? d.target.platform}</span>
                    <Badge status={STATE_STATUS[d.state] ?? d.state}>{d.state}</Badge>
                    {d.job && <span className="text-xs text-gray-500">attempt {d.job.attempt}/{d.job.maxAttempts}</span>}
                    {d.target.uncertainAt && <span className="text-xs text-amber-700">uncertain since {new Date(d.target.uncertainAt).toLocaleString()}</span>}
                  </div>
                  <div className="mt-1 text-xs text-gray-500">
                    Post <span className="font-mono">{d.target.postId}</span>
                    {d.target.scheduledAt ? ` · scheduled ${new Date(d.target.scheduledAt).toLocaleString()}` : ''}
                    {d.target.publishedAt ? ` · published ${new Date(d.target.publishedAt).toLocaleString()}` : ''}
                  </div>
                  {(d.target.errorMessage || lastAttempt?.errorMessage) && (
                    <div className="mt-2 rounded border border-red-100 bg-red-50 p-2 text-xs text-red-700">
                      {d.target.errorCode ? `${d.target.errorCode}: ` : ''}{d.target.errorMessage || lastAttempt?.errorMessage}
                    </div>
                  )}
                  {d.attempts.length > 0 && (
                    <details className="mt-2 text-xs text-gray-500">
                      <summary className="cursor-pointer">Attempt history ({d.attempts.length})</summary>
                      <ul className="mt-1 space-y-1">
                        {d.attempts.map((a) => (
                          <li key={a.id}>#{a.attempt} {a.status} {a.errorCode ? `— ${a.errorCode}` : ''} · {new Date(a.startedAt).toLocaleString()}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {d.target.platformUrl && (
                    <a href={d.target.platformUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline">
                      <ExternalLink className="h-4 w-4" /> Open
                    </a>
                  )}
                  {canRetry && (
                    <Button size="sm" variant="secondary" onClick={() => retry(d)} disabled={retrying === d.target.id}>
                      <RotateCcw className="h-3.5 w-3.5" /> {retrying === d.target.id ? 'Retrying...' : 'Retry'}
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
