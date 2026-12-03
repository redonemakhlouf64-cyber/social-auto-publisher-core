/**
 * Unified publishing input normalisation and platform validation.
 *
 * The API accepts one logical post with multiple platform destinations and
 * optional per-platform content. This module resolves connected accounts,
 * validates platform limits, and produces the service-layer input. It never
 * fetches remote URLs: media must be uploaded to R2 first, which avoids SSRF.
 */

import type { Database } from '../db';
import type {
  Platform,
  PlatformOverride,
  PlatformOverrides,
  SocialAccount,
  Media,
  Post,
  PostPlatformTarget,
} from '../types';
import { PLATFORMS } from '../types';
import { ApiError } from '../api/middleware';
import type { CreatePostInput } from './posts';

const X_MAX_TEXT = 280;
const FACEBOOK_MAX_TEXT = 63_206;
const PINTEREST_MAX_TITLE = 100;
const PINTEREST_MAX_DESCRIPTION = 500;

type RawTarget = { platform?: unknown; accountId?: unknown; scheduledAt?: unknown };
type RawMedia = { mediaId?: unknown; id?: unknown; url?: unknown; type?: unknown };

function bad(code: string, message: string, details?: unknown): never {
  throw new ApiError(400, code, message, details);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asOptionalString(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return trimmed ? trimmed : undefined;
}

function validateUrl(value: string, field: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      bad('INVALID_URL', `${field} must use http or https.`);
    }
    return url.toString();
  } catch {
    bad('INVALID_URL', `${field} must be a valid URL.`);
  }
}

function parseMetadata(account: SocialAccount): Record<string, unknown> {
  if (!account.metadata) return {};
  try {
    const parsed = JSON.parse(account.metadata);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function overrideString(platform: Platform, raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    bad('INVALID_OVERRIDE', `platformOverrides.${platform}.${key} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normaliseOverride(platform: Platform, raw: unknown): PlatformOverride {
  if (!isRecord(raw)) bad('INVALID_OVERRIDE', `platformOverrides.${platform} must be an object.`);
  const allowed = new Set(['text', 'title', 'description', 'link', 'boardId', 'board_id']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      bad('INVALID_OVERRIDE', `platformOverrides.${platform}.${key} is not a supported field.`);
    }
  }
  const out: PlatformOverride = {};
  const text = overrideString(platform, raw, 'text');
  const title = overrideString(platform, raw, 'title');
  const description = overrideString(platform, raw, 'description');
  const link = overrideString(platform, raw, 'link');
  const boardId = overrideString(platform, raw, 'boardId') ?? overrideString(platform, raw, 'board_id');
  if (text !== undefined) out.text = text;
  if (title !== undefined) out.title = title;
  if (description !== undefined) out.description = description;
  if (link !== undefined) out.link = validateUrl(link, `platformOverrides.${platform}.link`);
  if (boardId !== undefined) out.boardId = boardId;
  return out;
}

function normaliseOverrides(rawOverrides: unknown): PlatformOverrides {
  if (rawOverrides === undefined || rawOverrides === null) return {};
  if (!isRecord(rawOverrides)) bad('INVALID_OVERRIDE', 'platformOverrides must be an object.');
  const platformOverrides: PlatformOverrides = {};
  for (const [key, value] of Object.entries(rawOverrides)) {
    if (!PLATFORMS.includes(key as Platform)) bad('INVALID_PLATFORM', `Unknown platform override: ${key}.`);
    platformOverrides[key as Platform] = normaliseOverride(key as Platform, value);
  }
  return platformOverrides;
}

function normaliseMedia(payload: Record<string, unknown>): string[] {
  const ids: string[] = [];
  if (payload.mediaIds !== undefined) {
    if (!Array.isArray(payload.mediaIds)) bad('INVALID_MEDIA', 'mediaIds must be an array.');
    for (const id of payload.mediaIds) {
      if (typeof id !== 'string' || !id.trim()) bad('INVALID_MEDIA', 'mediaIds must contain media IDs.');
      ids.push(id.trim());
    }
  }
  if (payload.media !== undefined) {
    if (!Array.isArray(payload.media)) bad('INVALID_MEDIA', 'media must be an array.');
    for (const item of payload.media as RawMedia[]) {
      if (typeof item === 'string') {
        ids.push(item);
        continue;
      }
      if (!isRecord(item)) bad('INVALID_MEDIA', 'Each media item must be an object or media ID.');
      const id = asOptionalString(item.mediaId ?? item.id);
      if (!id) {
        if (item.url !== undefined) {
          bad(
            'MEDIA_UPLOAD_REQUIRED',
            'Remote media URLs are not fetched by the API. Upload the file to /api/v1/media and pass its media ID.',
          );
        }
        bad('INVALID_MEDIA', 'Each media item needs a mediaId.');
      }
      ids.push(id);
    }
  }
  return [...new Set(ids)];
}

export function normaliseMediaIdList(raw: unknown): string[] {
  if (raw === undefined) return [];
  return normaliseMedia({ mediaIds: raw });
}

export async function assertMediaOwned(db: Database, userId: string, mediaIds: string[]): Promise<Media[]> {
  const out: Media[] = [];
  for (const id of mediaIds) {
    const media = await db.getMediaById(id);
    if (!media || media.userId !== userId) {
      bad('MEDIA_NOT_FOUND', `Media ${id} was not found for this user.`);
    }
    out.push(media);
  }
  return out;
}

/**
 * Resolve targets from either explicit `targets` or a `platforms` list. If a
 * platform has exactly one active account it is selected automatically;
 * multiple accounts require an explicit accountId.
 */
function resolveTargets(
  payload: Record<string, unknown>,
  accounts: SocialAccount[],
  opts: { allowEmpty?: boolean } = {},
): Array<{ accountId: string; platform: Platform; scheduledAt: string | null }> {
  const active = accounts.filter((a) => a.isActive);
  const rawTargets: RawTarget[] = [];

  if (payload.targets !== undefined) {
    if (!Array.isArray(payload.targets)) {
      bad('INVALID_TARGETS', 'targets must be an array.');
    }
    if (payload.targets.length === 0) {
      if (opts.allowEmpty) return [];
      bad('MISSING_TARGETS', 'At least one target is required.');
    }
    rawTargets.push(...(payload.targets as RawTarget[]));
  } else if (payload.platforms !== undefined) {
    if (!Array.isArray(payload.platforms)) {
      bad('INVALID_PLATFORMS', 'platforms must be an array.');
    }
    if (payload.platforms.length === 0) {
      if (opts.allowEmpty) return [];
      bad('MISSING_TARGETS', 'At least one platform is required.');
    }
    for (const platform of payload.platforms) rawTargets.push({ platform });
  } else {
    if (opts.allowEmpty) return [];
    bad('MISSING_TARGETS', 'Provide platforms or targets.');
  }

  if (rawTargets.length > 10) bad('TOO_MANY_TARGETS', 'At most 10 targets are allowed per post.');

  const targets: Array<{ accountId: string; platform: Platform; scheduledAt: string | null }> = [];
  const seen = new Set<string>();

  for (const raw of rawTargets) {
    const platform = asOptionalString(raw.platform) as Platform | undefined;
    if (!platform || !PLATFORMS.includes(platform)) {
      bad('INVALID_PLATFORM', `Unsupported platform. Allowed: ${PLATFORMS.join(', ')}.`);
    }
    const explicitId = asOptionalString(raw.accountId);
    let account: SocialAccount | undefined;
    if (explicitId) {
      account = active.find((a) => a.id === explicitId && a.platform === platform);
      if (!account) bad('ACCOUNT_NOT_CONNECTED', `No active ${platform} account with that ID is connected.`);
    } else {
      const candidates = active.filter((a) => a.platform === platform);
      if (candidates.length === 0) bad('ACCOUNT_NOT_CONNECTED', `Connect a ${platform} account before publishing.`);
      if (candidates.length > 1) {
        bad('ACCOUNT_SELECTION_REQUIRED', `Multiple ${platform} accounts are connected; provide accountId.`);
      }
      account = candidates[0];
    }
    const key = `${account.id}:${platform}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const scheduledAt = asOptionalString(raw.scheduledAt) ?? null;
    if (scheduledAt && Number.isNaN(Date.parse(scheduledAt))) {
      bad('INVALID_SCHEDULED_AT', 'scheduledAt must be an ISO-8601 timestamp.');
    }
    targets.push({ accountId: account.id, platform, scheduledAt });
  }

  return targets;
}

function validateResolvedContent(input: {
  body: string;
  media: Media[];
  targets: Array<{ platform: Platform; accountId: string }>;
  accounts: SocialAccount[];
  platformOverrides: PlatformOverrides;
  /**
   * Drafts may deliberately be incomplete (for example a Pinterest pin with no
   * image or board yet). Character/media-count limits are still enforced, but
   * destination requirements are checked when the post is scheduled/published.
   */
  enforceRequired?: boolean;
}): void {
  const { body, media, targets, accounts, platformOverrides, enforceRequired = true } = input;
  for (const target of targets) {
    const override = platformOverrides[target.platform];
    const effectiveText = override?.text ?? body;
    const mediaForTarget = media;

    if (target.platform === 'x') {
      if ([...effectiveText].length > X_MAX_TEXT) {
        bad('PLATFORM_VALIDATION', `X text must be ${X_MAX_TEXT} characters or fewer.`, { platform: 'x' });
      }
      if (mediaForTarget.length > 4) {
        bad('PLATFORM_VALIDATION', 'X accepts at most 4 images per post.', { platform: 'x' });
      }
    }

    if (target.platform === 'facebook') {
      if ([...effectiveText].length > FACEBOOK_MAX_TEXT) {
        bad('PLATFORM_VALIDATION', 'Facebook text is too long.', { platform: 'facebook' });
      }
    }

    if (target.platform === 'pinterest') {
      const account = accounts.find((a) => a.id === target.accountId);
      const meta = account ? parseMetadata(account) : {};
      const boardId = override?.boardId ?? asOptionalString(meta.selectedBoardId ?? meta.boardId ?? meta.board_id);
      if (enforceRequired && !boardId) {
        bad('PLATFORM_VALIDATION', 'Select a Pinterest board (platformOverrides.pinterest.boardId) before publishing.', {
          platform: 'pinterest',
        });
      }
      if (enforceRequired && mediaForTarget.length === 0) {
        bad('PLATFORM_VALIDATION', 'Pinterest requires at least one uploaded image.', { platform: 'pinterest' });
      }
      const title = override?.title ?? '';
      if ([...title].length > PINTEREST_MAX_TITLE) {
        bad('PLATFORM_VALIDATION', `Pinterest title must be ${PINTEREST_MAX_TITLE} characters or fewer.`, {
          platform: 'pinterest',
        });
      }
      const description = override?.description ?? override?.text ?? body;
      if ([...description].length > PINTEREST_MAX_DESCRIPTION) {
        bad('PLATFORM_VALIDATION', `Pinterest description must be ${PINTEREST_MAX_DESCRIPTION} characters or fewer.`, {
          platform: 'pinterest',
        });
      }
    }
  }
}

export type NormalisedPostInput = CreatePostInput;

export async function normalisePostPayload(
  db: Database,
  userId: string,
  payload: unknown,
): Promise<NormalisedPostInput> {
  if (!isRecord(payload)) bad('INVALID_BODY', 'Request body must be a JSON object.');

  const body = asOptionalString(payload.body ?? payload.text);
  if (!body) bad('MISSING_BODY', 'body or text is required.');

  const accounts = await db.listAccounts(userId);
  const topLevelScheduledAt = asOptionalString(payload.scheduledAt);
  const looksScheduled = payload.status === 'scheduled' || (payload.status === undefined && Boolean(topLevelScheduledAt));
  // Platform-independent drafts are allowed when no destination was supplied.
  // A target/platform list, scheduled status, or scheduledAt still requires a
  // real connected account and is validated below.
  const targets = resolveTargets(payload, accounts, { allowEmpty: !looksScheduled });
  const mediaIds = normaliseMedia(payload);
  const media = await assertMediaOwned(db, userId, mediaIds);

  const rawOverrides = payload.platformOverrides ?? payload.platform_overrides;
  const platformOverrides = normaliseOverrides(rawOverrides);

  const targetScheduledAt = targets
    .map((t) => t.scheduledAt)
    .filter((v): v is string => Boolean(v))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const requestedScheduledAt = asOptionalString(payload.scheduledAt) ?? targetScheduledAt;
  if (requestedScheduledAt && Number.isNaN(Date.parse(requestedScheduledAt))) {
    bad('INVALID_SCHEDULED_AT', 'scheduledAt must be an ISO-8601 timestamp.');
  }

  let status: 'draft' | 'scheduled' = 'draft';
  if (payload.status === 'scheduled') status = 'scheduled';
  else if (payload.status === undefined && requestedScheduledAt) status = 'scheduled';
  if (payload.status !== undefined && payload.status !== 'draft' && payload.status !== 'scheduled') {
    bad('INVALID_STATUS', 'status must be draft or scheduled. Use /publish to publish now.');
  }
  if (status === 'scheduled') {
    if (!requestedScheduledAt) bad('MISSING_SCHEDULED_AT', 'scheduledAt is required when status is scheduled.');
    if (Date.parse(requestedScheduledAt) <= Date.now()) bad('INVALID_SCHEDULED_AT', 'scheduledAt must be in the future.');
    for (const target of targets) {
      if (target.scheduledAt && Date.parse(target.scheduledAt) <= Date.now()) {
        bad('INVALID_SCHEDULED_AT', 'Each target scheduledAt must be in the future.');
      }
    }
  }
  const scheduledAt = status === 'scheduled' ? requestedScheduledAt! : null;

  validateResolvedContent({
    body,
    media,
    targets,
    accounts,
    platformOverrides,
    enforceRequired: status === 'scheduled',
  });

  const idempotencyKey = asOptionalString(payload.idempotencyKey) ?? crypto.randomUUID();

  return {
    userId,
    title: asOptionalString(payload.title) ?? null,
    body,
    status,
    scheduledAt: scheduledAt ?? null,
    language: asOptionalString(payload.language) ?? null,
    brandVoice: asOptionalString(payload.brandVoice) ?? null,
    mediaIds,
    aiGenerated: payload.aiGenerated === true,
    aiPrompt: asOptionalString(payload.aiPrompt) ?? null,
    idempotencyKey,
    platformOverrides: Object.keys(platformOverrides).length ? platformOverrides : null,
    targets,
  };
}

export type PostPatch = Partial<
  Pick<
    Post,
    | 'title'
    | 'body'
    | 'status'
    | 'scheduledAt'
    | 'language'
    | 'brandVoice'
    | 'mediaIds'
    | 'aiPrompt'
    | 'platformOverrides'
  >
>;

const PATCH_FIELDS = new Set([
  'title',
  'body',
  'status',
  'scheduledAt',
  'language',
  'brandVoice',
  'mediaIds',
  'aiPrompt',
  'platformOverrides',
]);

function patchNullableString(
  payload: Record<string, unknown>,
  key: string,
  opts: { allowEmpty?: boolean } = {},
): string | null | undefined {
  if (payload[key] === undefined) return undefined;
  if (payload[key] === null) return null;
  if (typeof payload[key] !== 'string') bad('INVALID_FIELD', `${key} must be a string or null.`);
  const trimmed = (payload[key] as string).trim();
  if (!trimmed && !opts.allowEmpty) return null;
  return trimmed || null;
}

/**
 * Validate an update through the same rules as creation. Unknown fields,
 * malformed overrides, platform-limit violations, and foreign media IDs are
 * rejected before anything is written.
 */
export async function normalisePostPatch(input: {
  db: Database;
  userId: string;
  post: Post;
  targets: PostPlatformTarget[];
  payload: unknown;
}): Promise<PostPatch> {
  const { db, userId, post, targets, payload } = input;
  if (!isRecord(payload)) bad('INVALID_BODY', 'Request body must be a JSON object.');

  for (const key of Object.keys(payload)) {
    if (!PATCH_FIELDS.has(key)) bad('UNSUPPORTED_FIELD', `Field "${key}" is not supported by this endpoint.`);
  }

  const updates: PostPatch = {};
  let changed = false;

  if (payload.title !== undefined) {
    updates.title = patchNullableString(payload, 'title');
    changed = true;
  }
  if (payload.body !== undefined) {
    const body = patchNullableString(payload, 'body');
    if (!body) bad('MISSING_BODY', 'body cannot be empty.');
    updates.body = body;
    changed = true;
  }
  if (payload.language !== undefined) {
    updates.language = patchNullableString(payload, 'language');
    changed = true;
  }
  if (payload.brandVoice !== undefined) {
    updates.brandVoice = patchNullableString(payload, 'brandVoice');
    changed = true;
  }
  if (payload.aiPrompt !== undefined) {
    updates.aiPrompt = patchNullableString(payload, 'aiPrompt');
    changed = true;
  }
  if (payload.status !== undefined) {
    if (payload.status !== 'scheduled') {
      bad('INVALID_STATUS', 'Only status=scheduled is supported for updates. Create a new draft instead.');
    }
    updates.status = 'scheduled';
    changed = true;
  }

  let effectiveScheduledAt = post.scheduledAt ?? null;
  if (payload.scheduledAt !== undefined) {
    const value = patchNullableString(payload, 'scheduledAt');
    if (!value || Number.isNaN(Date.parse(value))) {
      bad('INVALID_SCHEDULED_AT', 'scheduledAt must be an ISO-8601 timestamp.');
    }
    if (Date.parse(value) <= Date.now()) {
      bad('INVALID_SCHEDULED_AT', 'scheduledAt must be in the future.');
    }
    updates.scheduledAt = value;
    effectiveScheduledAt = value;
    changed = true;
  }

  const effectiveStatus = updates.status ?? post.status;
  if (effectiveStatus === 'scheduled') {
    if (targets.length === 0) {
      bad('MISSING_TARGETS', 'Attach at least one platform account before scheduling.');
    }
    if (!effectiveScheduledAt || Number.isNaN(Date.parse(effectiveScheduledAt))) {
      bad('MISSING_SCHEDULED_AT', 'scheduledAt must be an ISO-8601 timestamp when scheduling.');
    }
    if (Date.parse(effectiveScheduledAt) <= Date.now()) {
      bad('INVALID_SCHEDULED_AT', 'scheduledAt must be in the future.');
    }
  }

  let effectiveMediaIds = post.mediaIds ?? [];
  if (payload.mediaIds !== undefined) {
    effectiveMediaIds = normaliseMediaIdList(payload.mediaIds);
    updates.mediaIds = effectiveMediaIds;
    changed = true;
  }
  // Always verify the effective set, including media that was already attached.
  const media = await assertMediaOwned(db, userId, effectiveMediaIds);

  let effectiveOverrides: PlatformOverrides = {};
  if (payload.platformOverrides !== undefined) {
    if (payload.platformOverrides === null) {
      updates.platformOverrides = null;
      effectiveOverrides = {};
    } else {
      effectiveOverrides = normaliseOverrides(payload.platformOverrides);
      updates.platformOverrides = Object.keys(effectiveOverrides).length ? effectiveOverrides : null;
    }
    changed = true;
  } else {
    effectiveOverrides = normaliseOverrides(post.platformOverrides ?? {});
  }

  if (!changed) bad('EMPTY_UPDATE', 'No supported fields were supplied.');

  const accounts = (
    await Promise.all(targets.map((target) => db.getAccount(target.accountId)))
  ).filter((account): account is SocialAccount => Boolean(account));

  validateResolvedContent({
    body: updates.body ?? post.body,
    media,
    targets: targets.map((target) => ({ platform: target.platform, accountId: target.accountId })),
    accounts,
    platformOverrides: effectiveOverrides,
    enforceRequired: effectiveStatus === 'scheduled',
  });

  return updates;
}
