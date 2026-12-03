/**
 * Unified composer: one post, multiple platform targets, optional per-platform
 * overrides, uploaded R2 media, draft/schedule/publish now.
 */

import { useEffect, useMemo, useState } from 'react';
import { ImagePlus, Send, Save, CalendarClock, X, AlertTriangle } from 'lucide-react';
import { Card, CardTitle, Button, Textarea, Input, Badge } from './ui';
import { api } from '../api';
import { Platform, SocialAccount } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';
type Override = { text?: string; title?: string; description?: string; boardId?: string; link?: string };
type MediaItem = { id: string; filename: string; contentType: string; r2Url: string; sizeBytes: number };

const PLATFORMS: Platform[] = ['x', 'facebook', 'pinterest'];
const LABELS: Record<Platform, string> = { x: 'X / Twitter', facebook: 'Facebook Page', pinterest: 'Pinterest' };
const LIMITS: Record<Platform, number> = { x: 280, facebook: 63206, pinterest: 500 };

export default function Composer({ locale: _locale }: { locale: Locale }) {
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [mediaLibrary, setMediaLibrary] = useState<MediaItem[]>([]);
  const [selected, setSelected] = useState<Platform[]>([]);
  const [accountChoice, setAccountChoice] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const [body, setBody] = useState('');
  const [title, setTitle] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [scheduledAt, setScheduledAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [boards, setBoards] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [a, m] = await Promise.all([api.accounts.list(), api.media.list()]);
        if (cancelled) return;
        const list: SocialAccount[] = a.accounts || [];
        setAccounts(list);
        const choices: Record<string, string> = {};
        for (const platform of PLATFORMS) {
          const first = list.find((x) => x.platform === platform && x.isActive);
          if (first) choices[platform] = first.id;
        }
        setAccountChoice(choices);
        setMediaLibrary(m.media || []);
      } catch (err: any) {
        if (!cancelled) setError(err.message);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const accountId = accountChoice.pinterest;
    if (!selected.includes('pinterest') || !accountId) { setBoards([]); return; }
    let cancelled = false;
    api.accounts.boards(accountId).then((r) => {
      if (!cancelled) setBoards(r.boards || []);
    }).catch(() => { if (!cancelled) setBoards([]); });
    return () => { cancelled = true; };
  }, [accountChoice.pinterest, selected]);

  const accountFor = (p: Platform) => accounts.filter((a) => a.platform === p && a.isActive);
  const defaultPinterestBoard = useMemo(() => {
    const accountId = accountChoice.pinterest;
    const account = accounts.find((a) => a.id === accountId) as (SocialAccount & { metadata?: string | null }) | undefined;
    if (!account?.metadata) return '';
    try {
      const parsed = JSON.parse(account.metadata) as Record<string, unknown>;
      return typeof parsed.selectedBoardId === 'string' ? parsed.selectedBoardId : '';
    } catch {
      return '';
    }
  }, [accountChoice.pinterest, accounts]);
  const togglePlatform = (p: Platform) => {
    setSelected((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]);
  };
  const setOverride = (p: Platform, key: keyof Override, value: string) => {
    setOverrides((prev) => ({ ...prev, [p]: { ...(prev[p] ?? {}), [key]: value } }));
  };
  const effectiveText = (p: Platform) => overrides[p]?.text ?? body;

  const selectedMedia = useMemo(
    () => mediaIds.map((id) => mediaLibrary.find((m) => m.id === id)).filter(Boolean) as MediaItem[],
    [mediaIds, mediaLibrary],
  );

  const upload = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const res = await api.media.upload(file);
      const media = res.media as MediaItem;
      setMediaLibrary((prev) => [media, ...prev]);
      setMediaIds((prev) => [...prev, media.id]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  };

  const buildPayload = (status?: 'draft' | 'scheduled', publishNow = false) => {
    if (!body.trim()) throw new Error('Write the post text first.');
    const isDraft = status === 'draft';
    if (!isDraft && selected.length === 0) throw new Error('Select at least one platform.');

    // Drafts may intentionally be platform-independent. Only retain targets
    // for platforms that have a connected account; the backend then accepts a
    // text-only draft instead of returning ACCOUNT_NOT_CONNECTED.
    const draftPlatforms = selected.filter((platform) => accountFor(platform).length > 0);
    const targetPlatforms = isDraft ? draftPlatforms : selected;
    const targets = targetPlatforms.map((platform) => {
      const accountId = accountChoice[platform] || accountFor(platform)[0]?.id;
      if (!accountId) throw new Error(`Connect a ${LABELS[platform]} account first.`);
      return { platform, accountId };
    });

    const cleanOverrides: Record<string, Override> = {};
    for (const p of targetPlatforms) {
      const o = overrides[p];
      if (!o) continue;
      const cleaned = Object.fromEntries(Object.entries(o).filter(([, v]) => v && String(v).trim())) as Override;
      if (Object.keys(cleaned).length) cleanOverrides[p] = cleaned;
    }
    if (!isDraft) {
      if (targetPlatforms.includes('pinterest') && !cleanOverrides.pinterest?.boardId && !defaultPinterestBoard) {
        throw new Error('Select a Pinterest board before publishing.');
      }
      if (targetPlatforms.includes('pinterest') && mediaIds.length === 0) {
        throw new Error('Pinterest requires an uploaded image.');
      }
    }
    return {
      title: title || undefined,
      text: body,
      body,
      platforms: targetPlatforms,
      targets,
      mediaIds,
      platformOverrides: cleanOverrides,
      scheduledAt: publishNow ? null : scheduledAt ? new Date(scheduledAt).toISOString() : null,
      status,
      publishNow,
      idempotencyKey,
    };
  };

  const submit = async (mode: 'draft' | 'schedule' | 'publish') => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const payload = buildPayload(
        mode === 'draft' ? 'draft' : mode === 'schedule' ? 'scheduled' : undefined,
        mode === 'publish',
      );
      if (mode === 'schedule' && !scheduledAt) throw new Error('Choose a future date and time.');
      const res = mode === 'publish'
        ? await api.publish.create(payload)
        : await api.posts.create(payload);
      setResult(res);
      setIdempotencyKey(crypto.randomUUID());
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold text-gray-900">Composer</h1>
        <p className="text-sm text-gray-500">One post, multiple platforms, independent delivery records.</p>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle className="h-4 w-4 mt-0.5" /><span>{error}</span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-6">
          <Card>
            <CardTitle>Content</CardTitle>
            <Input label="Internal title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Product launch" />
            <div className="mt-4">
              <Textarea id="composer-body" label="Post text" value={body} onChange={(e) => setBody(e.target.value)} rows={7} placeholder="Write once. Customize per platform below." />
              <div className="mt-1 text-xs text-gray-500">{body.length} characters</div>
            </div>

            <div className="mt-5">
              <div className="text-sm font-medium text-gray-700 mb-2">Platforms</div>
              <div className="flex flex-wrap gap-2">
                {PLATFORMS.map((p) => {
                  const active = selected.includes(p);
                  const available = accountFor(p).length > 0;
                  return (
                    <button key={p} type="button" onClick={() => togglePlatform(p)}
                      className={`rounded-lg border px-3 py-2 text-sm ${active ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-300 bg-white text-gray-700'} ${available ? '' : 'opacity-60'}`}>
                      {LABELS[p]} {available ? '' : '(not connected)'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5">
              <div className="text-sm font-medium text-gray-700 mb-2">Media</div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
                <ImagePlus className="h-4 w-4" />
                {uploading ? 'Uploading...' : 'Upload image'}
                <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" disabled={uploading}
                  onChange={(e) => upload(e.target.files?.[0] ?? null)} />
              </label>
              {selectedMedia.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {selectedMedia.map((m) => (
                    <div key={m.id} className="relative h-20 w-20 overflow-hidden rounded-lg border border-gray-200">
                      <img src={m.r2Url} alt={m.filename} className="h-full w-full object-cover" />
                      <button type="button" onClick={() => setMediaIds((prev) => prev.filter((id) => id !== m.id))}
                        className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white" aria-label="Remove media">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {mediaLibrary.length > 0 && (
                <div className="mt-3 text-xs text-gray-500">Reuse an uploaded image:</div>
              )}
              {mediaLibrary.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-2">
                  {mediaLibrary.slice(0, 12).map((m) => (
                    <button key={m.id} type="button" onClick={() => setMediaIds((prev) => prev.includes(m.id) ? prev : [...prev, m.id])}
                      className={`h-12 w-12 overflow-hidden rounded border ${mediaIds.includes(m.id) ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200'}`}>
                      <img src={m.r2Url} alt={m.filename} className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <Input label="Schedule (optional)" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
              <div className="flex items-end gap-2">
                <Button variant="secondary" onClick={() => submit('draft')} disabled={busy}><Save className="h-4 w-4" /> Save draft</Button>
                {scheduledAt && <Button variant="secondary" onClick={() => submit('schedule')} disabled={busy}><CalendarClock className="h-4 w-4" /> Schedule</Button>}
              </div>
            </div>
          </Card>

          <Card>
            <CardTitle>Per-platform overrides</CardTitle>
            {selected.length === 0 && <p className="text-sm text-gray-500">Select a platform to customize its content.</p>}
            <div className="space-y-5">
              {selected.map((p) => (
                <div key={p} className="rounded-lg border border-gray-200 p-4">
                  <div className="flex items-center justify-between">
                    <div className="font-medium text-gray-900">{LABELS[p]}</div>
                    <Badge status="draft">{effectiveText(p).length}/{LIMITS[p]}</Badge>
                  </div>
                  <div className="mt-3">
                    <Textarea id={`override-${p}`} label="Text" rows={p === 'x' ? 3 : 4} value={overrides[p]?.text ?? ''}
                      onChange={(e) => setOverride(p, 'text', e.target.value)} placeholder={`Leave blank to use the main text`} />
                  </div>
                  {p === 'facebook' && (
                    <div className="mt-3"><Input label="Link (optional)" value={overrides.facebook?.link ?? ''} onChange={(e) => setOverride('facebook', 'link', e.target.value)} placeholder="https://example.com" /></div>
                  )}
                  {p === 'pinterest' && (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <Input label="Pin title" value={overrides.pinterest?.title ?? ''} onChange={(e) => setOverride('pinterest', 'title', e.target.value)} />
                      <Input label="Destination link" value={overrides.pinterest?.link ?? ''} onChange={(e) => setOverride('pinterest', 'link', e.target.value)} placeholder="https://example.com" />
                      <div className="space-y-1">
                        <label className="text-sm font-medium text-gray-700">Board</label>
                        {boards.length > 0 ? (
                          <select value={overrides.pinterest?.boardId ?? defaultPinterestBoard} onChange={(e) => setOverride('pinterest', 'boardId', e.target.value)}
                            className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900">
                            <option value="">Select a board</option>
                            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                          </select>
                        ) : (
                          <Input value={overrides.pinterest?.boardId ?? defaultPinterestBoard} onChange={(e) => setOverride('pinterest', 'boardId', e.target.value)} placeholder="Board ID" />
                        )}
                      </div>
                      <div className="sm:col-span-2">
                        <Textarea id="pinterest-description" label="Description" rows={3} value={overrides.pinterest?.description ?? ''}
                          onChange={(e) => setOverride('pinterest', 'description', e.target.value)} placeholder="Pinterest description" />
                      </div>
                    </div>
                  )}
                  {accountFor(p).length > 1 && (
                    <div className="mt-3">
                      <label className="text-sm font-medium text-gray-700">Account</label>
                      <select value={accountChoice[p] ?? ''} onChange={(e) => setAccountChoice((prev) => ({ ...prev, [p]: e.target.value }))}
                        className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900">
                        {accountFor(p).map((a) => <option key={a.id} value={a.id}>{a.platformAccountName || a.platformAccountId || a.id}</option>)}
                      </select>
                    </div>
                  )}
                  {accountFor(p).length === 0 && (
                    <p className="mt-3 text-xs text-amber-700">Connect this platform in Social Accounts before publishing.</p>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardTitle>Publish</CardTitle>
            <p className="text-sm text-gray-500">Each platform gets an independent delivery. One failure does not cancel the others.</p>
            <div className="mt-4 space-y-2">
              <Button className="w-full" onClick={() => submit('publish')} disabled={busy || selected.length === 0}>
                <Send className="h-4 w-4" /> {busy ? 'Working...' : 'Publish now'}
              </Button>
              <p className="text-xs text-gray-500">Publishing is queued immediately. Refresh the Delivery Monitor for final platform status.</p>
            </div>
          </Card>

          <Card>
            <CardTitle>Targets</CardTitle>
            <div className="space-y-2">
              {selected.map((p) => (
                <div key={p} className="flex items-center justify-between text-sm">
                  <span className="text-gray-700">{LABELS[p]}</span>
                  <Badge status={accountFor(p).length ? 'scheduled' : 'failed'}>{accountFor(p).length ? 'ready' : 'no account'}</Badge>
                </div>
              ))}
              {selected.length === 0 && <p className="text-sm text-gray-500">No platforms selected.</p>}
            </div>
          </Card>

          {result && (
            <Card>
              <CardTitle>Created</CardTitle>
              <div className="space-y-2 text-sm text-gray-700">
                <div>Post: <span className="font-mono text-xs">{result.post?.id}</span></div>
                {result.jobIds && <div>Jobs: <span className="font-mono text-xs">{result.jobIds.join(', ')}</span></div>}
                {result.scheduled && <div className="text-amber-700">Scheduled for {result.post?.scheduledAt}</div>}
                {result.idempotentReplay && <div className="text-blue-700">Idempotent replay: no duplicate post was created.</div>}
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
