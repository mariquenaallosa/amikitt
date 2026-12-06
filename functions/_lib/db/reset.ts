interface Result { results: unknown[]; meta?: { changes?: number }; }
interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
}
interface Images { delete(keys: string[]): Promise<void>; }

export type ResetResult = { ok: true } | { ok: false; code: 'maintenance_required' | 'invalid_credentials' };

/** Clears test data without ever removing the active superadmin or maintenance state. */
export async function resetTestData(db: Database, images: Images, actorId: string, currentSessionHash: string, now: Date): Promise<ResetResult> {
  const actor = await db.prepare(`SELECT role, active FROM admin_users WHERE id = ?`).bind(actorId).first<{ role: string; active: number }>();
  if (!actor || actor.role !== 'superadmin' || actor.active !== 1) return { ok: false, code: 'invalid_credentials' };
  const state = await db.prepare(`SELECT value FROM app_state WHERE key = 'maintenance_mode'`).first<{ value: string }>();
  if (state?.value !== 'on') return { ok: false, code: 'maintenance_required' };

  const keys = (await db.prepare(
    `SELECT image_key AS key FROM products WHERE image_key IS NOT NULL
     UNION SELECT image_key AS key FROM variants WHERE image_key IS NOT NULL
     UNION SELECT image_key AS key FROM kits WHERE image_key IS NOT NULL`,
  ).all<{ key: string }>()).results.map(({ key }) => key);
  const timestamp = now.toISOString();

  const resetAllowed = `EXISTS (SELECT 1 FROM app_state WHERE key = 'maintenance_mode' AND value = 'on')
    AND EXISTS (SELECT 1 FROM admin_sessions WHERE token_hash = ?)`;
  const results = await db.batch([
    ...keys.map((key) => db.prepare(`INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) SELECT ?, ? WHERE ${resetAllowed}`).bind(key, timestamp, currentSessionHash)),
    db.prepare(`DELETE FROM order_item_assignments WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM order_items WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM order_events WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM stock_movements WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM orders WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM kit_items WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM kits WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM variants WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM products WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM auth_attempts WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM admin_sessions WHERE token_hash <> ? AND ${resetAllowed}`).bind(currentSessionHash, currentSessionHash),
    db.prepare(`DELETE FROM admin_users WHERE id <> ? AND ${resetAllowed}`).bind(actorId, currentSessionHash),
    db.prepare(`DELETE FROM cron_runs WHERE ${resetAllowed}`).bind(currentSessionHash),
    db.prepare(`INSERT INTO maintenance_events (id, actor_user_id, action, detail_json, created_at) SELECT ?, ?, 'test_data_reset', NULL, ? WHERE ${resetAllowed}`).bind(crypto.randomUUID(), actorId, timestamp, currentSessionHash),
  ]);
  if ((results.at(-1)?.meta?.changes ?? 0) !== 1) {
    const session = await db.prepare(`SELECT 1 FROM admin_sessions WHERE token_hash = ?`).bind(currentSessionHash).first();
    return { ok: false, code: session ? 'maintenance_required' : 'invalid_credentials' };
  }

  if (keys.length === 0) return { ok: true };
  try {
    await images.delete(keys);
    await db.batch(keys.map((key) => db.prepare(`UPDATE r2_cleanup_queue SET deleted_at = ? WHERE key = ?`).bind(timestamp, key)));
  } catch {
    // Queue rows were committed with the reset, so a failed external deletion remains recoverable.
  }
  return { ok: true };
}
