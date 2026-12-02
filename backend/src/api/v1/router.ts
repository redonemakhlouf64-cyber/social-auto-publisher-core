/**
 * Minimal regex-based router for the Worker.
 * Supports GET/POST/PATCH/DELETE with path params like /:id.
 *
 * Mounting is prefix-aware: `use('/accounts', router)` copies the child
 * routes under the prefix. `handle()` can be given an explicit pathname so a
 * parent can strip a version prefix (e.g. `/api/v1`) before matching.
 */

export type RouteHandler = (req: Request, ctx: { params: Record<string, string> }) => Promise<Response> | Response;

type Route = { method: string; regex: RegExp; keys: string[]; handler: RouteHandler };

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

export class Router {
  private routes: Route[] = [];

  use(prefix: string, sub: Router): void {
    const mount = prefix.replace(/\/+$/, '');
    const escapedMount = mount.replace(REGEX_SPECIAL, '\\$&');
    for (const route of sub.routes) {
      // Child regexes start with `^`; keep everything after it so the mount
      // prefix is prepended exactly once.
      const regex = new RegExp(`^${escapedMount}${route.regex.source.slice(1)}`);
      this.routes.push({
        method: route.method,
        regex,
        keys: route.keys,
        handler: route.handler,
      });
    }
  }

  route(method: string, path: string, handler: RouteHandler): void {
    const keys: string[] = [];
    const regexp = pathToRegex(path, keys);
    this.routes.push({ method, regex: regexp, keys, handler });
  }

  get(path: string, handler: RouteHandler): void { this.route('GET', path, handler); }
  post(path: string, handler: RouteHandler): void { this.route('POST', path, handler); }
  patch(path: string, handler: RouteHandler): void { this.route('PATCH', path, handler); }
  delete(path: string, handler: RouteHandler): void { this.route('DELETE', path, handler); }

  async handle(
    req: Request,
    ctx: { params: Record<string, string> } = { params: {} },
    pathnameOverride?: string,
  ): Promise<Response> {
    const pathname = pathnameOverride ?? new URL(req.url).pathname;
    for (const route of this.routes) {
      if (route.method !== req.method && !(route.method === 'GET' && req.method === 'HEAD')) continue;
      const m = pathname.match(route.regex);
      if (!m) continue;
      const params: Record<string, string> = { ...ctx.params };
      route.keys.forEach((k, i) => { params[k] = m[i + 1]; });
      return route.handler(req, { params });
    }
    return json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } }, 404);
  }
}

function pathToRegex(path: string, keys: string[]): RegExp {
  // Normalize leading/trailing slashes so `/`, `''`, `/health/` all produce
  // a single canonical pattern instead of double slashes.
  const trimmed = path.replace(/^\/+|\/+$/g, '');
  const parts = trimmed === '' ? [] : trimmed.split('/');
  let pattern = '^';
  for (const part of parts) {
    pattern += '/';
    if (part.startsWith(':')) {
      keys.push(part.slice(1));
      pattern += '([^/]+)';
    } else {
      pattern += part.replace(REGEX_SPECIAL, '\\$&');
    }
  }
  pattern += '/?$';
  return new RegExp(pattern);
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
