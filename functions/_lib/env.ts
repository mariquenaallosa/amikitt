// @ts-nocheck
export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  SESSION_PEPPER: string;
  /** Shared with the expiration Worker; guards /api/internal/expire. */
  CRON_SECRET: string;
  ENVIRONMENT: 'development' | 'preview' | 'production' | 'test';
}
