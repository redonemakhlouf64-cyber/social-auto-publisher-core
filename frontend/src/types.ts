export type Platform = 'x' | 'facebook' | 'pinterest';
export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';
export type JobStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'dlq';
export type DeliveryState = 'draft'|'scheduled'|'queued'|'processing'|'published'|'failed'|'retrying'|'cancelled'|'uncertain';

export type SocialAccount = {
  id: string;
  platform: Platform;
  platformAccountId?: string;
  platformAccountName?: string | null;
  isActive: boolean;
  connectedAt: string;
  updatedAt?: string;
  accessTokenExpiresAt?: string | null;
  tokenExpired?: boolean | null;
};

export type Post = {
  id: string;
  title?: string | null;
  body: string;
  status: PostStatus;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  mediaIds?: string[];
  aiGenerated: boolean;
  createdAt: string;
};

export type PlatformTarget = {
  id: string;
  platform: Platform;
  status: PostStatus;
  platformPostId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
};

export type Delivery = {
  target: {
    id: string; postId: string; accountId: string; platform: Platform;
    status: PostStatus | 'publishing'; platformPostId?: string | null; platformUrl?: string | null;
    errorCode?: string | null; errorMessage?: string | null; scheduledAt?: string | null;
    publishedAt?: string | null; retryCount: number; maxRetries: number;
    lastAttemptAt?: string | null; uncertainAt?: string | null;
  };
  state: DeliveryState;
  job: { id: string; status: JobStatus; attempt: number; maxAttempts: number; lastError?: string | null; nextRunAt?: string } | null;
  attempts: Array<{ id: string; attempt: number; status: string; errorCode?: string | null; errorMessage?: string | null; startedAt: string; finishedAt?: string | null }>;
};

export type Stats = {
  totalPosts: number;
  publishedPosts: number;
  scheduledPosts: number;
  failedPosts: number;
  connectedAccounts: number;
};

export type Locale = 'en' | 'ar' | 'fr' | 'de';

export type AnalyticsTotals = {
  status: string;
  cnt: number;
};

export type AnalyticsByPlatform = {
  platform: string;
  status: string;
  cnt: number;
};

export type AnalyticsRecent = {
  platform: string;
  status: string;
  platformPostId: string | null;
  createdAt: string;
};

export type AnalyticsResponse = {
  from: string;
  to: string;
  totals: AnalyticsTotals[];
  byPlatform: AnalyticsByPlatform[];
  recent: AnalyticsRecent[];
};
