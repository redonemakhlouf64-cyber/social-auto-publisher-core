/**
 * Publishing Calendar: lists scheduled posts across platforms.
 */

import { useState, useEffect } from 'react';
import { Card, CardTitle, CardContent, Badge, Button } from './ui';
import { api } from '../api';
import { t } from '../i18n';
import { PostStatus } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';

export default function Calendar({ locale }: { locale: Locale }) {
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await api.posts.list({ status: 'scheduled' as PostStatus, limit: 100 });
        setPosts(data.posts || []);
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

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'calendar')}</CardTitle>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 font-medium text-gray-600">Post</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Scheduled at</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Action</th>
                </tr>
              </thead>
              <tbody>
                {(posts.length ? posts : []).map((p) => (
                  <tr key={p.id} className="border-b border-gray-100">
                    <td className="px-4 py-2">{p.title ?? p.body.slice(0, 50)}</td>
                    <td className="px-4 py-2 text-gray-600">{p.scheduledAt ? new Date(p.scheduledAt).toLocaleString() : '—'}</td>
                    <td className="px-4 py-2"><Badge status={p.status}>{p.status}</Badge></td>
                    <td className="px-4 py-2">
                      <Button variant="ghost" size="sm" onClick={() => {}}>Edit</Button>
                    </td>
                  </tr>
                ))}
                {!posts.length && <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-500">No scheduled posts.</td></tr>}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
