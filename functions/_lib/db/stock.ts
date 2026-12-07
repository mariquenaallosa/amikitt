import type { StockMovement } from '../../../src/domain/types';

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
interface Database { prepare(query: string): Statement }

export interface StockAdjustmentInput {
  /** Client-generated id; retrying the same operation never applies it twice. */
  operationId: string;
  variantId: string;
  mode: 'delta' | 'set';
  amount: number;
  note: string;
  actorId: string | null;
  now: string;
}

export type StockAdjustmentResult = { ok: true } | { ok: false; code: 'below_reserved' | 'unknown_variant' | 'invalid_amount' };

/**
 * Records a manual stock change as one `stock_movements` row. The movement triggers apply it to the
 * variant and refuse anything that would leave stock below the reserved units. The id is deterministic
 * (`adjust:<operationId>`) and the insert is `OR IGNORE`, so a replay changes nothing and still succeeds.
 */
export async function adjustStock(db: Database, input: StockAdjustmentInput): Promise<StockAdjustmentResult> {
  if (!Number.isSafeInteger(input.amount)) return { ok: false, code: 'invalid_amount' };
  const movementId = `adjust:${input.operationId}`;
  if (await db.prepare(`SELECT 1 AS found FROM stock_movements WHERE id = ?`).bind(movementId).first()) return { ok: true };

  const variant = await db.prepare(`SELECT stock, reserved FROM variants WHERE id = ?`).bind(input.variantId).first<{ stock: number; reserved: number }>();
  if (!variant) return { ok: false, code: 'unknown_variant' };
  const nextStock = input.mode === 'delta' ? variant.stock + input.amount : input.amount;
  if (nextStock < variant.reserved) return { ok: false, code: 'below_reserved' };

  const reason = nextStock > variant.stock && input.note.startsWith('Ingreso') ? 'load' : 'adjust';
  // Set mode computes its delta from the stock at insert time, so two concurrent sets cannot drift apart.
  const delta = input.mode === 'delta' ? '?' : '? - v.stock';
  try {
    await db.prepare(
      `INSERT OR IGNORE INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, note, created_at)
       SELECT ?, v.id, NULL, ?, ${delta}, 0, ?, ?, ? FROM variants v WHERE v.id = ?`,
    ).bind(movementId, reason, input.amount, input.actorId, input.note, input.now, input.variantId).run();
  } catch (error) {
    if (error instanceof Error && error.message.includes('stock_invariant')) return { ok: false, code: 'below_reserved' };
    throw error;
  }
  return { ok: true };
}

interface MovementRow {
  id: string; variant_id: string; order_id: string | null; reason: StockMovement['reason'];
  stock_delta: number; reserved_delta: number; note: string | null; created_at: string;
}

/** Newest first. Bounded so the admin screen never pulls the whole history. */
export async function listStockMovements(db: Database, variantId?: string, limit = 500): Promise<StockMovement[]> {
  const rows = await db.prepare(
    `SELECT id, variant_id, order_id, reason, stock_delta, reserved_delta, note, created_at FROM stock_movements
     ${variantId ? 'WHERE variant_id = ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(...(variantId ? [variantId, limit] : [limit])).all<MovementRow>();
  return rows.results.map((row) => ({
    id: row.id,
    variantId: row.variant_id,
    ...(row.order_id ? { orderId: row.order_id } : {}),
    reason: row.reason,
    stockDelta: row.stock_delta,
    reservedDelta: row.reserved_delta,
    timestamp: row.created_at,
    ...(row.note ? { note: row.note } : {}),
  }));
}
