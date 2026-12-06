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

  const activeMaintenance = `EXISTS (SELECT 1 FROM app_state WHERE key = 'maintenance_mode' AND value = 'on')`;
  const results = await db.batch([
    db.prepare(`DELETE FROM order_item_assignments WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM order_items WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM order_events WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM stock_movements WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM orders WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM kit_items WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM kits WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM variants WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM products WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM auth_attempts WHERE ${activeMaintenance}`),
    db.prepare(`DELETE FROM admin_sessions WHERE token_hash <> ? AND ${activeMaintenance}`).bind(currentSessionHash),
    db.prepare(`DELETE FROM admin_users WHERE id <> ? AND ${activeMaintenance}`).bind(actorId),
    db.prepare(`DELETE FROM cron_runs WHERE ${activeMaintenance}`),
    db.prepare(`INSERT INTO maintenance_events (id, actor_user_id, action, detail_json, created_at) SELECT ?, ?, 'test_data_reset', NULL, ? WHERE ${activeMaintenance}`).bind(crypto.randomUUID(), actorId, timestamp),
  ]);
  if ((results.at(-1)?.meta?.changes ?? 0) !== 1) return { ok: false, code: 'maintenance_required' };

  if (keys.length === 0) return { ok: true };
  try {
    await images.delete(keys);
  } catch {
    await db.batch(keys.map((key) => db.prepare(
      `INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) VALUES (?, ?)`,
    ).bind(key, timestamp)));
  }
  return { ok: true };
}
