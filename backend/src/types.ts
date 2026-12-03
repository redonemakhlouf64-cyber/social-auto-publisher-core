/**
 * Shared types for social-auto-publisher-core.
 * Kept dependency-free so they can be imported by the Worker, tests, and (via
 * the OpenAPI-style docs) the frontend.
 */

export type Platform = 'x' | 'facebook' | 'pinterest';
export const PLATFORMS: Platform[] = ['x', 'facebook', 'pinterest'];

export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';
export type DeliveryState =
  | 'draft'
  | 'scheduled'
  | 'queued'
  | 'processing'
  | 'published'
  | 'failed'
  | 'retrying'
  | 'cancelled'
  | 'uncertain';
export const POST_STATUS_VALUES: PostStatus[] = [
  'draft',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'cancelled',
];

export type JobStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'dlq';
export const JOB_STATUS_VALUES: JobStatus[] = ['pending', 'processing', 'completed', 'failed', 'dlq'];

export type PublishResult = {
  platform: Platform;
  status: 'success' | 'failed';
  platformPostId?: string | null;
  platformUrl?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  rawResponse?: string | null;
  publishedAt?: string | null;
};

export type PlatformOverride = {
  /** Platform-specific body/caption. */
  text?: string;
  /** Pinterest title; also used as a title where the provider supports one. */
  title?: string;
  /** Pinterest description. */
  description?: string;
  /** Destination URL for link-capable platforms. */
  link?: string;
  /** Pinterest board selected for this post. */
  boardId?: string;
};

export type PlatformOverrides = Partial<Record<Platform, PlatformOverride>>;

export type SocialAccount = {
  id: string;
  userId: string;
  platform: Platform;
  platformAccountId: string;
  platformAccountName?: string | null;
  accessTokenEncrypted: string;
  accessTokenExpiresAt?: string | null;
  refreshTokenEncrypted?: string | null;
  scope?: string | null;
  metadata?: string | null; // JSON
  isActive: boolean;
  connectedAt: string;
  updatedAt: string;
};

export type Post = {
  id: string;
  userId: string;
  title?: string | null;
  body: string;
  status: PostStatus;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  timezone?: string | null;
  language?: string | null;
  brandVoice?: string | null;
  mediaIds?: string[]; // JSON array stored as text
  aiGenerated: boolean;
  aiPrompt?: string | null;
  idempotencyKey: string;
  platformOverrides?: PlatformOverrides | null;
  createdAt: string;
  updatedAt: string;
};

export type PostPlatformTarget = {
  id: string;
  postId: string;
  accountId: string;
  platform: Platform;
  status: PostStatus;
  platformPostId?: string | null;
  platformUrl?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  retryCount: number;
  maxRetries: number;
  lastAttemptAt?: string | null;
  uncertainAt?: string | null;
  idempotencyKey?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PublishJob = {
  id: string;
  postId: string;
  accountId: string;
  platform: Platform;
  status: JobStatus;
  attempt: number;
  maxAttempts: number;
  nextRunAt: string;
  lockedBy?: string | null;
  lockedAt?: string | null;
  lastError?: string | null;
  idempotencyKey?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Media = {
  id: string;
  userId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  r2Key: string;
  r2Url?: string | null;
  width?: number | null;
  height?: number | null;
  platformVariants?: string | null; // JSON
  usageCount: number;
  createdAt: string;
};

export type DeliveryAttempt = {
  id: string;
  targetId: string;
  jobId?: string | null;
  postId: string;
  platform: Platform;
  attempt: number;
  status: 'started' | 'success' | 'failed' | 'uncertain' | 'skipped';
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt: string;
  finishedAt?: string | null;
  createdAt: string;
};

export type BrowserProfile = {
  id: string;
  userId: string;
  platform: Platform;
  accountId?: string | null;
  label: string;
  bridgeProfileId: string;
  status: 'stopped' | 'starting' | 'ready' | 'reauth_required' | 'error';
  lastCheckedAt?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BrowserJob = {
  id: string;
  userId: string;
  profileId: string;
  postId?: string | null;
  targetId?: string | null;
  kind: 'session_check' | 'verify_url';
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'uncertain' | 'cancelled';
  bridgeJobId?: string | null;
  resultUrl?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MediaForPublish = {
  filename: string;
  contentType: string;
  data: Uint8Array;
  r2Url?: string | null;
};

export type Setting = {
  key: string;
  value: string;
  updatedAt: string;
};

export type AuditLog = {
  id: string;
  userId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null; // JSON-serialised
  ip?: string | null;
  userAgent?: string | null;
  createdAt: string;
};

export type ApiKey = {
  id: string;
  name: string;
  keyHash: string;
  isActive: boolean;
  lastUsedAt?: string | null;
  createdAt: string;
};

export type AdminCredential = {
  userId: string;
  email: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
};

export type AdminSession = {
  id: string;
  userId: string;
  csrfHash: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt?: string | null;
  userAgent?: string | null;
  ip?: string | null;
};

export type Env = {
  DB: D1Database;
  MEDIA: R2Bucket;
  PUBLISH_QUEUE: Queue;
  ASSETS?: Fetcher;
  // Secrets (set via wrangler secret put / GitHub secrets):
  TWITTER_CONSUMER_KEY?: string;
  TWITTER_CONSUMER_SECRET?: string;
  FACEBOOK_APP_ID?: string;
  FACEBOOK_APP_SECRET?: string;
  PINTEREST_APP_ID?: string;
  PINTEREST_APP_SECRET?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  SAP_API_KEY?: string;
  ENCRYPTION_KEY?: string;
  APP_URL?: string;
  // Optional isolated browser bridge (disabled unless explicitly enabled).
  BROWSER_BRIDGE_ENABLED?: string;
  BROWSER_BRIDGE_URL?: string;
  BROWSER_BRIDGE_SECRET?: string;
  CRON_SECRET?: string;
  DEFAULT_TIMEZONE?: string;
  DEFAULT_LOCALE?: string;
  DEFAULT_AI_PROVIDER?: string;
  DEFAULT_AI_MODEL?: string;
};

export type AdapterPublishInput = {
  account: SocialAccount;
  post: Post;
  target: PostPlatformTarget;
  media?: MediaForPublish[];
};

export type AdapterTokenResult = {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
  scope?: string | null;
  platformAccountId: string;
  platformAccountName?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type AdapterConnectResult = {
  authorizationUrl: string;
  state: string;
  codeVerifier?: string;
};

export type SocialAdapter = {
  platform: Platform;
  /** OAuth: build the authorization URL the user is redirected to (async to allow request-token steps). */
  connect(state: string, codeVerifier?: string): Promise<AdapterConnectResult>;
  /** OAuth: exchange the callback code/verifier for tokens. */
  handleCallback(params: Record<string, string>): Promise<AdapterTokenResult>;
  /** Refresh an expired access token if the platform supports it. */
  refreshToken?(account: SocialAccount): Promise<AdapterTokenResult>;
  /** Publish a post to this platform. */
  publish(input: AdapterPublishInput): Promise<PublishResult>;
  /** Validate credentials are still usable (best effort). */
  validateCredentials?(account: SocialAccount): Promise<{ valid: boolean; reason?: string }>;
  /** Pinterest: list boards for board selection. */
  listBoards?(accessToken: string): Promise<Array<{ id: string; name: string }>>;
};

export type AIProviderUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};

export type AIProviderResponse = {
  text: string;
  model?: string;
  usage?: AIProviderUsage;
};

export type AIProvider = {
  id: string;
  name: string;
  /** Providers may return structured metadata; the engine also accepts a bare string. */
  generateText(prompt: string, opts?: AIGenerateOpts): Promise<string | AIProviderResponse>;
};

export type AIGenerateOpts = {
  temperature?: number;
  maxTokens?: number;
  locale?: string;
  brandVoice?: string;
  platform?: Platform;
  /** Provider model override. DEFAULT_AI_MODEL is applied by the engine. */
  model?: string;
};

export type AIEngineResult = {
  text: string;
  provider: string;
  model?: string | null;
  usage?: Record<string, unknown> | null;
};
