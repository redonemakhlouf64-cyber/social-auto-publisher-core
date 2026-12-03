import { useState, useEffect } from 'react';
import { Card, CardTitle, CardContent, Badge } from './ui';
import { api } from '../api';
import { t } from '../i18n';

export default function Overview({ locale }: { locale: string }) {
  const [stats, setStats] = useState<any>(null);
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const [postsData, accountsData] = await Promise.all([
          api.posts.list({ limit: 100 }),
          api.accounts.list(),
        ]);
        const recentPosts = (postsData.posts || []).slice(0, 10);
        setPosts(recentPosts);
        const allPosts = postsData.posts || [];
        const total = allPosts.length;
        const published = allPosts.filter((p: any) => p.status === 'published').length;
        const scheduled = allPosts.filter((p: any) => p.status === 'scheduled').length;
        const failed = allPosts.filter((p: any) => p.status === 'failed').length;
        const connectedAccounts = (accountsData.accounts || []).filter((a: any) => a.isActive).length;
        setStats({
          totalPosts: total,
          publishedPosts: published,
          scheduledPosts: scheduled,
          failedPosts: failed,
          connectedAccounts,
        });
      } catch (err: any) {
        setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
      return () => { cancelled = true; };
    })();
  }, [locale]);

  if (loading) return <div className="p-4">{t(locale as any, 'loading')}</div>;
  if (error) return <div className="p-4 text-red-600">{error}</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t(locale as any, 'overview')}</h1>
          <p className="text-gray-500">{t(locale as any, 'noPosts')}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: t(locale as any, 'totalPosts'), value: stats?.totalPosts ?? 0, color: 'blue' },
          { label: t(locale as any, 'published'), value: stats?.publishedPosts ?? 0, color: 'green' },
          { label: t(locale as any, 'scheduled'), value: stats?.scheduledPosts ?? 0, color: 'amber' },
          { label: t(locale as any, 'failed'), value: stats?.failedPosts ?? 0, color: 'red' },
          { label: t(locale as any, 'connectedAccounts'), value: stats?.connectedAccounts ?? 0, color: 'purple' },
        ].map((s) => (
          <Card key={s.label}>
            <CardTitle className="text-sm text-gray-500">{s.label}</CardTitle>
            <CardContent>
              <div className="text-2xl font-bold">{s.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardTitle className="text-lg font-semibold">{t(locale as any, 'recentPosts') ?? 'Recent Posts'}</CardTitle>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 font-medium text-gray-600">{t(locale as any, 'title') ?? 'Title'}</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-2 font-medium text-gray-600">Created</th>
                </tr>
              </thead>
              <tbody>
                {(posts.length ? posts : []).map((p: any) => (
                  <tr key={p.id} className="border-b border-gray-100">
                    <td className="px-4 py-2">{p.title ?? p.body.slice(0, 40)}</td>
                    <td className="px-4 py-2"><Badge status={p.status}>{p.status}</Badge></td>
                    <td className="px-4 py-2 text-gray-500">{new Date(p.createdAt).toLocaleDateString()}</td>
                  </tr>
                ))}
                {!posts.length && <tr><td colSpan={3} className="px-4 py-4 text-center text-gray-500">{t(locale as any, 'noPosts')}</td></tr>}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
