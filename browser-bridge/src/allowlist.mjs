export const PLATFORM_URLS = {
  x: { login: 'https://x.com/i/flow/login', home: 'https://x.com/home', hosts: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'] },
  facebook: { login: 'https://www.facebook.com/login', home: 'https://www.facebook.com/', hosts: ['facebook.com', 'www.facebook.com', 'm.facebook.com'] },
  pinterest: { login: 'https://www.pinterest.com/login/', home: 'https://www.pinterest.com/', hosts: ['pinterest.com', 'www.pinterest.com'] },
};

export const AUTH_COOKIES = {
  x: ['auth_token'],
  facebook: ['c_user'],
  pinterest: ['_auth', '_pinterest_sess'],
};

export function platformForUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  for (const [platform, cfg] of Object.entries(PLATFORM_URLS)) {
    if (cfg.hosts.includes(host)) return platform;
  }
  return null;
}

export function assertAllowedUrl(platform, rawUrl) {
  const cfg = PLATFORM_URLS[platform];
  if (!cfg) throw new Error('UNKNOWN_PLATFORM');
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_URL');
  }
  if (url.protocol !== 'https:') throw new Error('HTTPS_REQUIRED');
  if (!cfg.hosts.includes(url.hostname.toLowerCase())) throw new Error('URL_NOT_ALLOWED');
  return url.toString();
}
