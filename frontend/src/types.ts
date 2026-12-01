export type Platform = 'x' | 'facebook' | 'pinterest';
export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';
export type JobStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'dlq';

export type SocialAccount = {
  id: string;
  platform: Platform;
  platformAccountName?: string | null;
  isActive: boolean;
  connectedAt: string;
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
