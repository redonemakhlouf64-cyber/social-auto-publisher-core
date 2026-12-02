/**
 * In-dashboard API documentation. Keep this page aligned with docs/API.md.
 */

import { Card, CardTitle, Badge } from './ui';

type Locale = 'en' | 'ar' | 'fr' | 'de';

const ENDPOINTS: Array<{ method: string; path: string; description: string }> = [
  { method: 'GET', path: '/api/v1/health', description: 'Public health and binding status.' },
  { method: 'GET', path: '/api/v1/accounts', description: 'List connected accounts (tokens removed).' },
  { method: 'GET', path: '/api/v1/accounts/:id/boards', description: 'List Pinterest boards.' },
  { method: 'PATCH', path: '/api/v1/accounts/:id', description: 'Select a Pinterest board (selectedBoardId).' },
  { method: 'POST', path: '/api/v1/accounts/connect', description: 'Start official OAuth for a platform.' },
  { method: 'DELETE', path: '/api/v1/accounts/:id', description: 'Disconnect an account.' },
  { method: 'GET', path: '/api/v1/integrations', description: 'Platform configuration and connection status.' },
  { method: 'POST', path: '/api/v1/integrations/:platform/connect', description: 'Start OAuth through the integrations route.' },
  { method: 'POST', path: '/api/v1/media', description: 'Upload an image (multipart/form-data, field: file).' },
  { method: 'GET', path: '/api/v1/media', description: 'List uploaded media.' },
  { method: 'POST', path: '/api/v1/posts', description: 'Create a draft or scheduled unified post.' },
  { method: 'GET', path: '/api/v1/posts', description: 'List posts (?status=&limit=&offset=).' },
  { method: 'GET', path: '/api/v1/posts/:id/deliveries', description: 'Per-platform delivery records and attempts.' },
  { method: 'GET', path: '/api/v1/posts/deliveries/recent', description: 'Recent delivery monitor feed.' },
  { method: 'POST', path: '/api/v1/posts/:id/publish', description: 'Publish now (idempotent job creation).' },
  { method: 'POST', path: '/api/v1/posts/:id/schedule', description: 'Reschedule a post.' },
  { method: 'POST', path: '/api/v1/posts/:id/cancel', description: 'Cancel a post and pending jobs.' },
  { method: 'POST', path: '/api/v1/posts/:id/deliveries/:targetId/retry', description: 'Retry one delivery; uncertain requires confirmUncertain=true.' },
  { method: 'POST', path: '/api/v1/publish', description: 'Create + publish in one call, or {postId} to publish existing.' },
  { method: 'GET', path: '/api/v1/publish/:jobId', description: 'Publish job and delivery status.' },
  { method: 'GET', path: '/api/v1/queue', description: 'Queue counts and recent jobs for this user.' },
  { method: 'POST', path: '/api/v1/queue/retry/:id', description: 'Safe manual retry of a failed/DLQ job.' },
  { method: 'GET', path: '/api/v1/browser/status', description: 'Optional bridge status (disabled by default).' },
  { method: 'GET', path: '/api/v1/browser/profiles', description: 'Browser profile metadata (no cookies).' },
  { method: 'POST', path: '/api/v1/browser/jobs', description: 'Allow-listed session_check or verify_url job.' },
];

const METHOD_COLORS: Record<string, string> = {
  GET: 'bg-blue-100 text-blue-700', POST: 'bg-green-100 text-green-700',
  PATCH: 'bg-amber-100 text-amber-700', DELETE: 'bg-red-100 text-red-700',
};

export default function ApiDocs({ locale: _locale }: { locale: Locale }) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">API Documentation</h1>
        <p className="text-sm text-gray-500">Versioned REST API for the unified publisher. Full reference: docs/API.md.</p>
      </div>

      <Card>
        <CardTitle>Authentication</CardTitle>
        <p className="text-sm text-gray-700">
          Every endpoint except <code className="rounded bg-gray-100 px-1">/api/v1/health</code> requires the Worker API key:
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-gray-900 p-3 text-xs text-gray-100">{`Authorization: Bearer <SAP_API_KEY>`}</pre>
        <p className="mt-3 text-xs text-gray-500">The key is stored in the Worker as a secret and is never returned by the API. Dashboard keys live in localStorage only.</p>
      </Card>

      <Card>
        <CardTitle>Create a unified post</CardTitle>
        <pre className="overflow-x-auto rounded-lg bg-gray-900 p-3 text-xs text-gray-100">{`POST /api/v1/posts
Idempotency-Key: 7d6b4c3a-...
Content-Type: application/json

{
  "text": "Our new product is available.",
  "platforms": ["x", "facebook", "pinterest"],
  "mediaIds": ["<uploaded-media-id>"],
  "platformOverrides": {
    "x": { "text": "Short X version" },
    "facebook": { "text": "Longer Facebook version" },
    "pinterest": {
      "title": "Product title",
      "description": "Pinterest description",
      "boardId": "<board-id>",
      "link": "https://example.com/product"
    }
  }
}`}</pre>
        <p className="mt-2 text-xs text-gray-500">Use POST /api/v1/publish with the same body to publish immediately. Scheduling uses scheduledAt (ISO-8601) or POST /posts/:id/schedule.</p>
      </Card>

      <Card>
        <CardTitle>Delivery states and retries</CardTitle>
        <div className="flex flex-wrap gap-2">
          {['draft','scheduled','queued','processing','published','failed','retrying','cancelled','uncertain'].map((s) => <Badge key={s} status={s}>{s}</Badge>)}
        </div>
        <p className="mt-3 text-sm text-gray-700">
          A timeout or reset connection after a publish request is marked <strong>uncertain</strong>. It is not retried automatically because the platform may already have accepted the post. Retry requires <code className="rounded bg-gray-100 px-1">confirmUncertain=true</code>.
        </p>
      </Card>

      <Card>
        <CardTitle>Endpoints</CardTitle>
        <div className="divide-y divide-gray-100">
          {ENDPOINTS.map((e) => (
            <div key={`${e.method}-${e.path}`} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:gap-3">
              <span className={`inline-flex w-16 justify-center rounded px-2 py-0.5 text-xs font-semibold ${METHOD_COLORS[e.method] ?? 'bg-gray-100 text-gray-600'}`}>{e.method}</span>
              <code className="text-xs text-gray-900">{e.path}</code>
              <span className="text-xs text-gray-500 sm:ml-auto">{e.description}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardTitle>Error format</CardTitle>
        <pre className="overflow-x-auto rounded-lg bg-gray-900 p-3 text-xs text-gray-100">{`{ "error": { "code": "PLATFORM_VALIDATION", "message": "X text must be 280 characters or fewer.", "details": { "platform": "x" } } }`}</pre>
        <p className="mt-2 text-xs text-gray-500">Errors are sanitized. Raw OAuth tokens, cookies, and upstream response bodies are never returned.</p>
      </Card>
    </div>
  );
}
