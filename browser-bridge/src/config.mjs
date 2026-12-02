import path from 'node:path';

function bool(value) {
  return String(value || '').toLowerCase() === 'true';
}

export function loadConfig(env = process.env) {
  const enabled = bool(env.BRIDGE_ENABLED);
  return {
    enabled,
    host: env.BRIDGE_HOST || '127.0.0.1',
    port: Number(env.BRIDGE_PORT || 8788),
    secret: env.BRIDGE_SECRET || '',
    dataDir: path.resolve(env.BRIDGE_DATA_DIR || path.join(process.cwd(), 'data')),
    headless: env.BRIDGE_HEADLESS !== 'false',
    maxBodyBytes: 1024 * 1024,
    signatureTtlMs: 5 * 60 * 1000,
    rateLimitPerMinute: Number(env.BRIDGE_RATE_LIMIT_PER_MINUTE || 60),
    chromiumExecutable: env.BRIDGE_CHROMIUM_EXECUTABLE || undefined,
    jobTimeoutMs: Number(env.BRIDGE_JOB_TIMEOUT_MS || 120000),
  };
}
