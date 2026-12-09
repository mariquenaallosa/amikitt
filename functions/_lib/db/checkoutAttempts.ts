import { sha256 } from '../auth/session';

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface Database {
  prepare(query: string): D1Statement;
}

export interface CheckoutAttemptOptions {
  limit?: number;
  windowMs?: number;
}

const DEFAULT_LIMIT = 5;
const DEFAULT_WINDOW_MS = 3_600_000;

/** Bucket used when CF-Connecting-IP is absent (local dev, misconfigured proxy): all such clients share it. */
const UNKNOWN_IP = 'unknown';

/** SHA-256 of the client IP, the same approach as admin_sessions.ip_hash. The raw IP is never stored. */
export async function hashClientIp(request: Request): Promise<string> {
  return sha256(request.headers.get('CF-Connecting-IP') ?? UNKNOWN_IP);
}

/**
 * Atomically consumes one checkout attempt in a fixed window that starts at the first attempt.
 * A single upsert with RETURNING decides the outcome, so concurrent calls cannot all pass.
 * Refused attempts never move window_start (a blocked client is freed exactly windowMs after the
 * window opened) and the stored count is capped at limit + 1, so it cannot grow without bound.
 */
export async function consumeCheckoutAttempt(
  db: Database,
  ipHash: string,
  now: Date,
  { limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW_MS }: CheckoutAttemptOptions = {},
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const staleBefore = new Date(now.getTime() - windowMs).toISOString();
  const row = await db.prepare(
    `INSERT INTO checkout_attempts (ip_hash, window_start, count)
     VALUES (?1, ?2, 1)
     ON CONFLICT(ip_hash) DO UPDATE SET
       window_start = CASE WHEN window_start <= ?3 THEN excluded.window_start ELSE window_start END,
       count = CASE WHEN window_start <= ?3 THEN 1 ELSE MIN(count + 1, ?4) END
     RETURNING window_start, count`,
  ).bind(ipHash, now.toISOString(), staleBefore, limit + 1).first<{ window_start: string; count: number }>();
  if (!row) throw new Error('checkout attempt upsert returned no row');
  if (row.count <= limit) return { allowed: true, retryAfterSeconds: 0 };
  const retryAfterMs = Date.parse(row.window_start) + windowMs - now.getTime();
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
}

/**
 * Gives back one slot consumed earlier (idempotent replay, rejected or failed order).
 * Only the live window is touched; a window that already rolled over is left alone.
 * The count is first clamped to the limit so refused attempts do not hide the freed slot.
 */
export async function releaseCheckoutAttempt(
  db: Database,
  ipHash: string,
  now: Date,
  { limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW_MS }: CheckoutAttemptOptions = {},
): Promise<void> {
  const staleBefore = new Date(now.getTime() - windowMs).toISOString();
  await db.prepare(
    `UPDATE checkout_attempts
     SET count = MAX(MIN(count, ?3) - 1, 0)
     WHERE ip_hash = ?1 AND window_start > ?2`,
  ).bind(ipHash, staleBefore, limit).run();
}
