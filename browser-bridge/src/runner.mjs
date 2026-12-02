import { assertAllowedUrl, AUTH_COOKIES, PLATFORM_URLS } from './allowlist.mjs';

const activeLocks = new Set();
const activeContexts = new Map();

function withLock(profileId, fn) {
  if (activeLocks.has(profileId)) {
    const err = new Error('This profile already has a running browser job.');
    err.code = 'PROFILE_BUSY';
    throw err;
  }
  activeLocks.add(profileId);
  return fn().finally(() => activeLocks.delete(profileId));
}

async function importPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const err = new Error('Playwright is not installed. Run npm install and npx playwright install chromium.');
    err.code = 'PLAYWRIGHT_MISSING';
    throw err;
  }
}

async function launch(profile, config, headless) {
  const { chromium } = await importPlaywright();
  return chromium.launchPersistentContext(profile.dir, {
    headless,
    executablePath: config.chromiumExecutable,
    viewport: { width: 1280, height: 800 },
    locale: 'en-US',
    args: ['--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check'],
  });
}

async function authenticated(context, platform) {
  const cookies = await context.cookies();
  const names = AUTH_COOKIES[platform] ?? [];
  return cookies.some((cookie) => names.includes(cookie.name) && cookie.value);
}

export async function runSessionCheck(profile, config) {
  return withLock(profile.id, async () => {
    const context = await launch(profile, config, config.headless);
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(PLATFORM_URLS[profile.platform].home, { waitUntil: 'domcontentloaded', timeout: config.jobTimeoutMs });
      const isAuthenticated = await authenticated(context, profile.platform);
      return { authenticated: isAuthenticated, resultUrl: page.url() };
    } finally {
      await context.close().catch(() => {});
    }
  });
}

export async function runVerifyUrl(profile, config, rawUrl) {
  const url = assertAllowedUrl(profile.platform, rawUrl);
  return withLock(profile.id, async () => {
    const context = await launch(profile, config, config.headless);
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.jobTimeoutMs });
      const title = await page.title().catch(() => '');
      return {
        authenticated: await authenticated(context, profile.platform),
        resultUrl: page.url(),
        httpStatus: response?.status() ?? null,
        title: title.slice(0, 200),
      };
    } finally {
      await context.close().catch(() => {});
    }
  });
}

export async function startReauth(profile, config) {
  if (config.headless) {
    const err = new Error('Reauthentication requires a headed browser (set BRIDGE_HEADLESS=false with a display).');
    err.code = 'HEADED_BROWSER_REQUIRED';
    throw err;
  }
  if (activeLocks.has(profile.id)) {
    const err = new Error('This profile already has a running browser job.');
    err.code = 'PROFILE_BUSY';
    throw err;
  }
  activeLocks.add(profile.id);
  let context;
  try {
    context = await launch(profile, config, false);
    activeContexts.set(profile.id, context);
    context.on('close', () => {
      activeContexts.delete(profile.id);
      activeLocks.delete(profile.id);
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(PLATFORM_URLS[profile.platform].login, { waitUntil: 'domcontentloaded', timeout: config.jobTimeoutMs });
    return {
      manualSignInRequired: true,
      loginUrl: page.url(),
      note: 'Complete sign-in in the dedicated browser window. The window closes when the profile is stopped or deleted.',
    };
  } catch (err) {
    await context?.close().catch(() => {});
    activeContexts.delete(profile.id);
    activeLocks.delete(profile.id);
    throw err;
  }
}

export async function stopProfile(profileId) {
  const context = activeContexts.get(profileId);
  if (context) {
    await context.close().catch(() => {});
    activeContexts.delete(profileId);
    activeLocks.delete(profileId);
    return true;
  }
  return false;
}

export function isProfileBusy(profileId) {
  return activeLocks.has(profileId);
}
