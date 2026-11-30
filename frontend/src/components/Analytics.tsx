/**
 * Analytics: publishing history and platform performance (API-returned metrics only).
 */

import { useState, useEffect } from 'react';
import { Card, CardTitle, CardContent, Badge } from './ui';
import { api } from '../api';
import { t } from '../i18n';

type Locale = 'en' | 'ar' | 'fr' | 'de';

export default function Analytics({ locale }: { locale: Locale }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const d = await api.analytics();
        setData(d);
      } catch (err: any) {
        setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
      return () => { cancelled = true; };
    })();
  }, [locale]);

  if (loading) return <div className="p-4">{t(locale, 'loading')}</div>;
  if (error) return <div className="p-4 text-red-600">{error}</div>;

  const totals = data?.totals || [];
  const byPlatform = data?.byPlatform || [];
  const recent = data?.recent || [];

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'analytics')}</CardTitle>
        <CardContent>
          <p className="text-sm text-gray-500 mb-4">Range: {data?.from ?? '—'} → {data?.to ?? '—'}</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {totals.map((t: any) => (
              <div key={t.status} className="bg-white rounded-xl border border-gray-200 p-4">
                <div className="text-xs font-semibold text-gray-500 uppercase">{t.status}</div>
                <div className="text-2xl font-bold">{t.cnt}</div>
              </div>
            ))}
            {totals.length === 0 && (
              <div className="col-span-4 bg-white rounded-xl border border-gray-200 p-4 text-center text-gray-500">
                No publish logs yet.
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardTitle className="text-sm font-semibold text-gray-600 mb-3">By platform</CardTitle>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 font-medium text-gray-600">Platform</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Count</th>
                </tr>
              </thead>
              <tbody>
                {byPlatform.map((b: any) => (
                  <tr key={`${b.platform}-${b.status}`} className="border-b border-gray-100">
                    <td className="px-4 py-2">{b.platform}</td>
                    <td className="px-4 py-2"><Badge status={b.status}>{b.status}</Badge></td>
                    <td className="px-4 py-2">{b.cnt}</td>
                  </tr>
                ))}
                {!byPlatform.length && <tr><td colSpan="3" className="px-4 py-6 text-center text-gray-500">No data.</td></tr>}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardTitle className="text-sm font-semibold text-gray-600 mb-3">Recent publish activity</CardTitle>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 font-medium text-gray-600">Platform</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Post ID</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Time</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r: any) => (
                  <tr key={`${r.platform}-${r.created_at}`} className="border-b border-gray-100">
                    <td className="px-4 py-2">{r.platform}</td>
                    <td className="px-4 py-2"><Badge status={r.status}>{r.status}</Badge></td>
                    <td className="px-4 py-2 text-gray-600 text-xs">{r.platformPostId ?? '—'}</td>
                    <td className="px-4 py-2 text-gray-600 text-xs">{new Date(r.created_at).toLocaleString()}</td>
                  </tr>
                ))}
                {!recent.length && <tr><td colSpan="4" className="px-4 py-6 text-center text-gray-500">No activity.</td></tr>}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
