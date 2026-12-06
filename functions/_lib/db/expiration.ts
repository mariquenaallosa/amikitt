import { transitionOrder } from './orders';

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[]; meta?: { changes?: number } }[]>;
}

/** One run handles at most this many orders; the 15-minute cron picks up the rest. */
const BATCH_LIMIT = 500;

/**
 * Expires every Pending order whose deadline has passed, releasing its reservation through the same
 * `transitionOrder` path the admin uses. A run that loses the race for an order (`invalid_transition`)
 * counts it as zero, so overlapping runs and retries are idempotent. One failing order never stops the rest.
 */
export async function expirePendingOrders(db: Database, now: Date): Promise<{ expired: number }> {
  const runId = crypto.randomUUID();
  await db.prepare(`INSERT INTO cron_runs (id, started_at, status, expired_count) VALUES (?, ?, 'running', 0)`).bind(runId, now.toISOString()).run();

  let expired = 0;
  let failed = 0;
  let total = 0;
  let errorMessage: string | null = null;
  try {
    const due = await db.prepare(`SELECT id FROM orders WHERE status = 'Pending' AND expires_at <= ? ORDER BY expires_at, id LIMIT ?`)
      .bind(now.toISOString(), BATCH_LIMIT).all<{ id: string }>();
    total = due.results.length;
    const failedIds: string[] = [];
    for (const { id } of due.results) {
      try {
        const result = await transitionOrder(db, id, 'Expired', null, now);
        if (result.ok) expired += 1;
        else if (result.code !== 'invalid_transition' && result.code !== 'not_found') {
          failed += 1;
          failedIds.push(id);
        }
      } catch {
        failed += 1;
        failedIds.push(id);
      }
    }
    if (failed > 0) errorMessage = `${failed} of ${total} orders failed to expire: ${failedIds.slice(0, 5).join(', ')}${failedIds.length > 5 ? ', …' : ''}`;
    return { expired };
  } catch (error) {
    errorMessage = `expiration run failed before finishing (${error instanceof Error ? error.name : 'Error'})`;
    throw error;
  } finally {
    // Always close the run so it never stays 'running', even when the work above threw.
    await db.prepare(`UPDATE cron_runs SET status = ?, expired_count = ?, error_message = ?, finished_at = ? WHERE id = ?`)
      .bind(errorMessage ? 'failed' : 'ok', expired, errorMessage, new Date().toISOString(), runId).run();
  }
}
