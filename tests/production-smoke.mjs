/**
 * Authenticated, non-publishing production smoke test.
 *
 * Run by .github/workflows/production-smoke.yml with SAP_API_KEY injected by
 * GitHub Actions. The key is never printed. This script creates one draft and
 * one image, verifies the draft/media/calendar/queue APIs, verifies that a
 * destination-less post cannot be scheduled or published, then removes both
 * artifacts. It never publishes and never creates a scheduled job.
 */

const BASE_URL = (process.env.PRODUCTION_BASE_URL || 'https://social-auto-publisher-core.makhloufmohssine43.workers.dev').replace(/\/$/, '');
const API_KEY = process.env.SAP_API_KEY || '';
const MARKER = '[production-smoke]';
const RUN_ID = process.env.GITHUB_RUN_ID || crypto.randomUUID();
const MARKER_LINE = `${MARKER} ${RUN_ID}`;
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==';

if (!API_KEY) {
  console.error('SAP_API_KEY is not present in the workflow environment.');
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function errorCode(payload) {
  return payload?.error?.code ?? payload?.code ?? 'UNKNOWN';
}

async function request(path, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    auth = true,
    expected = [200],
  } = options;
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(auth && API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
      ...headers,
    },
    body,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${path}: expected HTTP ${expected.join('/')} but got ${response.status} (${errorCode(payload)})`);
  }
  return { response, payload, text };
}

async function jsonRequest(path, method, value, expected = [200]) {
  return request(path, {
    method,
    body: JSON.stringify(value),
    headers: { 'Content-Type': 'application/json' },
    expected,
  });
}

async function cleanupStaleSmokeData() {
  const posts = await request('/api/v1/posts?limit=100');
  for (const post of posts.payload?.posts ?? []) {
    if (!String(post.body || '').startsWith(MARKER)) continue;
    if (!['draft', 'cancelled', 'failed'].includes(post.status)) continue;
    await request(`/api/v1/posts/${encodeURIComponent(post.id)}`, {
      method: 'DELETE',
      expected: [200, 404],
    });
  }

  const media = await request('/api/v1/media');
  for (const item of media.payload?.media ?? []) {
    if (!String(item.filename || '').startsWith('production-smoke-')) continue;
    await request(`/api/v1/media/${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
      expected: [200, 404],
    });
  }
}

let postId = null;
let mediaId = null;

try {
  console.log(`Production smoke run ${RUN_ID}`);

  const health = await request('/health', { auth: false });
  assert(health.payload?.status === 'ok', 'Health endpoint did not report ok.');
  console.log('PASS health');

  const unauthenticated = await request('/api/v1/posts?limit=1', { auth: false, expected: [401] });
  assert(unauthenticated.response.status === 401, 'Unauthenticated API request was not rejected.');
  console.log('PASS unauthenticated API request rejected');

  await request('/api/v1/posts?limit=1');
  console.log('PASS bearer API key authentication');

  await cleanupStaleSmokeData();

  const integrations = await request('/api/v1/integrations');
  assert(Array.isArray(integrations.payload?.integrations), 'Integrations response is missing integrations[].');
  console.log('PASS integrations status');

  const ai = await request('/api/v1/ai/providers', { auth: false });
  assert(Array.isArray(ai.payload?.providers), 'AI provider response is missing providers[].');
  console.log('PASS AI provider status');

  const admin = await request('/api/v1/auth/admin/session', { auth: false });
  assert(typeof admin.payload?.passwordConfigured === 'boolean', 'Admin session response is missing passwordConfigured.');
  console.log('PASS admin session status');

  const mediaBytes = Buffer.from(PNG_1X1, 'base64');
  const form = new FormData();
  form.append('file', new Blob([mediaBytes], { type: 'image/png' }), `production-smoke-${RUN_ID}.png`);
  const uploaded = await request('/api/v1/media', {
    method: 'POST',
    body: form,
    expected: [201],
  });
  mediaId = uploaded.payload?.media?.id ?? null;
  assert(mediaId, 'Media upload did not return a media ID.');
  assert(uploaded.payload.media.contentType === 'image/png', 'Uploaded media content type was not persisted.');
  assert(typeof uploaded.payload.media.r2Url === 'string' && uploaded.payload.media.r2Url.startsWith('http'), 'Media upload did not return a public URL.');
  const publicMedia = await fetch(uploaded.payload.media.r2Url);
  assert(publicMedia.status === 200, `Uploaded media URL returned HTTP ${publicMedia.status}.`);
  assert((publicMedia.headers.get('content-type') || '').includes('image/png'), 'Uploaded media URL did not return image/png.');
  console.log('PASS R2 media upload and public URL');

  const created = await jsonRequest('/api/v1/posts', 'POST', {
    title: 'Production smoke draft',
    body: `${MARKER_LINE} draft`,
    status: 'draft',
    mediaIds: [mediaId],
    idempotencyKey: `production-smoke-${RUN_ID}`,
  }, [201]);
  postId = created.payload?.post?.id ?? null;
  assert(postId, 'Draft creation did not return a post ID.');
  assert(created.payload.post.status === 'draft', 'Created post is not a draft.');
  assert(created.payload.post.body === `${MARKER_LINE} draft`, 'Draft body was not persisted.');
  assert(Array.isArray(created.payload.post.mediaIds) && created.payload.post.mediaIds.includes(mediaId), 'Draft media was not persisted.');
  assert(Array.isArray(created.payload.targets) && created.payload.targets.length === 0, 'Platform-independent draft unexpectedly has targets.');
  console.log('PASS platform-independent draft creation with media');

  await jsonRequest(`/api/v1/posts/${encodeURIComponent(postId)}`, 'PATCH', {
    body: `${MARKER_LINE} edited`,
    title: 'Production smoke draft edited',
  });
  const edited = await request(`/api/v1/posts/${encodeURIComponent(postId)}`);
  assert(edited.payload?.post?.body === `${MARKER_LINE} edited`, 'Draft edit was not persisted.');
  assert(edited.payload.post.title === 'Production smoke draft edited', 'Draft title edit was not persisted.');
  console.log('PASS draft edit');

  const schedule = await jsonRequest(
    `/api/v1/posts/${encodeURIComponent(postId)}/schedule`,
    'POST',
    { scheduledAt: new Date(Date.now() + 3600_000).toISOString() },
    [400],
  );
  assert(errorCode(schedule.payload) === 'MISSING_TARGETS', `Unexpected scheduling guard: ${errorCode(schedule.payload)}.`);
  console.log('PASS destination guard blocks scheduling');

  const publish = await jsonRequest(
    `/api/v1/posts/${encodeURIComponent(postId)}/publish`,
    'POST',
    {},
    [400],
  );
  assert(errorCode(publish.payload) === 'MISSING_TARGETS', `Unexpected publishing guard: ${errorCode(publish.payload)}.`);
  console.log('PASS destination guard blocks publishing');

  const deliveries = await request(`/api/v1/posts/${encodeURIComponent(postId)}/deliveries`);
  assert(deliveries.payload && typeof deliveries.payload === 'object', 'Delivery history response is invalid.');
  console.log('PASS delivery history read');

  const calendar = await request('/api/v1/calendar');
  assert(Array.isArray(calendar.payload?.calendar), 'Calendar response is missing calendar[].');
  assert(!calendar.payload.calendar.some((row) => row.id === postId), 'Unscheduled draft appeared on the publishing calendar.');
  console.log('PASS calendar read excludes unscheduled draft');

  const queue = await request('/api/v1/queue');
  assert(Array.isArray(queue.payload?.queue), 'Queue response is missing queue[].');
  assert(Array.isArray(queue.payload?.recent), 'Queue response is missing recent[].');
  const dlq = await request('/api/v1/queue/dlq');
  assert(Array.isArray(dlq.payload?.deadLetter), 'DLQ response is missing deadLetter[].');
  console.log('PASS publishing queue and DLQ read');

  const recent = await request('/api/v1/posts/deliveries/recent?limit=5');
  assert(Array.isArray(recent.payload?.deliveries), 'Recent deliveries response is missing deliveries[].');
  console.log('PASS recent delivery history read');

  const analytics = await request('/api/v1/analytics');
  assert(Array.isArray(analytics.payload?.totals), 'Analytics response is missing totals[].');
  console.log('PASS analytics read');

  const cancelled = await jsonRequest(`/api/v1/posts/${encodeURIComponent(postId)}/cancel`, 'POST', {});
  assert(cancelled.payload?.ok === true, 'Draft cancellation did not return ok.');
  const afterCancel = await request(`/api/v1/posts/${encodeURIComponent(postId)}`);
  assert(afterCancel.payload?.post?.status === 'cancelled', 'Cancelled draft status was not persisted.');
  console.log('PASS draft cancellation');

  console.log(JSON.stringify({
    runId: RUN_ID,
    integrations: (integrations.payload.integrations || []).map((item) => ({
      platform: item.platform,
      configured: item.configured,
      connected: item.connected,
      accountCount: item.accountCount,
    })),
    ai: {
      defaultProvider: ai.payload.default ?? null,
      defaultModel: ai.payload.defaultModel ?? null,
      providers: (ai.payload.providers || []).map((provider) => ({
        id: provider.id,
        configured: provider.configured,
      })),
    },
    admin: {
      passwordConfigured: admin.payload.passwordConfigured,
      authenticated: admin.payload.authenticated,
    },
  }, null, 2));
} finally {
  if (postId) {
    try {
      await request(`/api/v1/posts/${encodeURIComponent(postId)}`, {
        method: 'DELETE',
        expected: [200, 404, 409],
      });
      console.log('CLEANUP post removed');
    } catch (err) {
      console.error(`CLEANUP post failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (mediaId) {
    try {
      await request(`/api/v1/media/${encodeURIComponent(mediaId)}`, {
        method: 'DELETE',
        expected: [200, 404],
      });
      console.log('CLEANUP media removed');
    } catch (err) {
      console.error(`CLEANUP media failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
