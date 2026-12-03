/**
 * Publishing Queue: pending/processing/success/failed jobs with retry.
 */

import { useState, useEffect } from 'react';
import { Card, CardTitle, CardContent, Badge, Button } from './ui';
import { api } from '../api';
import { t } from '../i18n';

type Locale = 'en' | 'ar' | 'fr' | 'de';

export default function Queue({ locale }: { locale: Locale }) {
  const [queue, setQueue] = useState<any>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await api.queue.list();
        setQueue(data.queue || []);
        setRecent(data.recent || []);
      } catch (err: any) {
        setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
      return () => { cancelled = true; };
    })();
  }, [locale]);

  const handleRetry = async (id: string) => {
    try {
      await api.queue.retry(id);
      setRecent(recent.map((j) => (j.id === id ? { ...j, status: 'pending' } : j)));
    } catch (err: any) {
      setError(err.message);
    }
  };

  if (loading) return <div className="p-4">{t(locale, 'loading')}</div>;
  if (error) return <div className="p-4 text-red-600">{error}</div>;

  const total = queue.reduce((sum: number, q: any) => sum + Number(q.cnt || 0), 0);

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'queue')}</CardTitle>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {queue.map((q: any) => (
              <div key={q.status} className="bg-white rounded-xl border border-gray-200 p-4">
                <div className="text-xs font-semibold text-gray-500 uppercase">{q.status}</div>
                <div className="text-2xl font-bold">{q.cnt}</div>
              </div>
            ))}
            <div className="bg-white rounded-xl border border-gray-200 p-4">
              <div className="text-xs font-semibold text-gray-500 uppercase">total</div>
              <div className="text-2xl font-bold">{total}</div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardTitle className="text-sm font-semibold text-gray-600 mb-3">Recent jobs</CardTitle>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 font-medium text-gray-600">Job</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Platform</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Next run</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Last error</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Action</th>
                </tr>
              </thead>
              <tbody>
                {(recent.length ? recent : []).map((j: any) => (
                  <tr key={j.id} className="border-b border-gray-100">
                    <td className="px-4 py-2">{j.id.slice(0, 8)}</td>
                    <td className="px-4 py-2">{j.platform}</td>
                    <td className="px-4 py-2"><Badge status={j.status}>{j.status}</Badge></td>
                    <td className="px-4 py-2 text-gray-600 text-xs">
                      {j.next_run_at || j.nextRunAt ? new Date(j.next_run_at || j.nextRunAt).toLocaleString() : '—'}
                    </td>
                    <td className="px-4 py-2 text-gray-600 text-xs">{j.last_error ?? j.lastError ?? '—'}</td>
                    <td className="px-4 py-2">
                      {(j.status === 'failed' || j.status === 'dlq') && (
                        <Button variant="danger" size="sm" onClick={() => handleRetry(j.id)}>
                          {t(locale, 'retry')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {!recent.length && <tr><td colSpan={6} className="px-4 py-6 text-center text-gray-500">No jobs.</td></tr>}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
