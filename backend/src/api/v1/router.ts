/**
 * Minimal regex-based router for the Worker.
 * Supports GET/POST/PATCH/DELETE with path params like /:id.
 */

export type RouteHandler = (req: Request, ctx: { params: Record<string, string> }) => Promise<Response> | Response;

export class Router {
  private routes: Array<{ method: string; regex: RegExp; keys: string[]; handler: RouteHandler }> = [];

  use(path: string, sub: Router): void {
    for (const route of sub.routes) {
      const regex = new RegExp(`^${path}${route.regex.source.slice(1)}`);
      this.routes.push({
        method: route.method,
        regex,
        keys: route.keys,
        handler: async (req, ctx) => {
          const m = req.url.match(regex);
          if (!m) return sub.handle(req, { ...ctx, params: {} });
          const params: Record<string, string> = {};
          route.keys.forEach((k, i) => { params[k] = m[i + 1]; });
          return sub.handle(req, { ...ctx, params });
        },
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

  async handle(req: Request, ctx: { params: Record<string, string> } = { params: {} }): Promise<Response> {
    const url = new URL(req.url);
    const pathname = url.pathname;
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
  let pattern = '^';
  const parts = path.split('/');
  for (const part of parts) {
    pattern += '/';
    if (part.startsWith(':')) {
      keys.push(part.slice(1));
      pattern += '([^/]+)';
    } else {
      pattern += part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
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
