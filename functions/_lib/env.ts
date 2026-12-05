// @ts-nocheck
export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  SESSION_PEPPER: string;
  ENVIRONMENT: 'development' | 'preview' | 'production' | 'test';
}
