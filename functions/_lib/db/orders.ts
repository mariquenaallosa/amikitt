import { generateOrderCode } from '../../../src/domain/orderCode';
import { buildOrderDraft, type CheckoutSource, type CustomerInput, type OrderDraftError } from '../../../src/domain/orders';
import type { CustomKitLine } from '../../../src/domain/pricing';
import type { KitTemplate, KitTemplateItem, Order, OrderItem, OrderKitBox, OrderStatus, Product, VariantAssignment } from '../../../src/domain/types';
import { isMaintenance } from './appState';
import { mapKit, mapProduct, mapVariant, type KitItemRow, type KitRow, type ProductRow, type VariantRow } from './catalog';

interface Result { results: unknown[]; meta?: { changes?: number } }
interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
}

export type { CheckoutSource };

export interface CheckoutInput {
  idempotencyKey: string;
  source: CheckoutSource;
  lines: CustomKitLine[];
  customer: CustomerInput;
  now?: Date;
}

export type CheckoutErrorCode = OrderDraftError | 'maintenance';

export type CreatedOrder =
  | { ok: true; order: Order; confirmationToken: string | null; replayed: boolean }
  | { ok: false; code: CheckoutErrorCode };

const DAY_MS = 24 * 60 * 60 * 1000;

const randomUnit = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashToken(token: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
}

/** 256 random bits, URL-safe. Only its SHA-256 is stored. */
function newConfirmationToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

interface CheckoutCatalog { products: Product[]; kits: KitTemplate[]; kitItems: KitTemplateItem[] }

/**
 * Checkout needs every active product and variant, sold-out ones included, so a shortage is reported
 * as `insufficient_stock` instead of looking like an unknown product (the public catalog hides them).
 */
async function loadCheckoutCatalog(db: Database): Promise<CheckoutCatalog> {
  const [products, variants, kits, kitItems] = await db.batch([
    db.prepare(`SELECT id, name, description, category, price, image_key FROM products WHERE active = 1`),
    db.prepare(`SELECT v.id, v.product_id, v.label, v.stock, v.reserved, v.image_key FROM variants v JOIN products p ON p.id = v.product_id WHERE v.active = 1 AND p.active = 1 ORDER BY v.sort_order, v.label`),
    db.prepare(`SELECT id, name, size, price, season, description, image_key, max_units FROM kits WHERE active = 1`),
    db.prepare(`SELECT ki.kit_id, ki.product_id, ki.quantity FROM kit_items ki JOIN kits k ON k.id = ki.kit_id WHERE k.active = 1`),
  ]);
  const byProduct = new Map<string, ReturnType<typeof mapVariant>[]>();
  for (const row of variants.results as VariantRow[]) byProduct.set(row.product_id, [...(byProduct.get(row.product_id) ?? []), mapVariant(row)]);
  return {
    products: (products.results as ProductRow[]).map((row) => mapProduct(row, byProduct.get(row.id) ?? [])),
    kits: (kits.results as KitRow[]).map((row) => mapKit(row)),
    kitItems: (kitItems.results as KitItemRow[]).map((row) => ({ kitId: row.kit_id, productId: row.product_id, quantity: row.quantity })),
  };
}

interface OrderRow {
  id: string; code: string; status: Order['status']; kind: Order['kind']; kit_template_id: string | null; kit_name: string | null;
  kit_price: number | null; customer_name: string; fulfillment: Order['fulfillment']; address: string | null; dedication: string | null;
  payment_method: Order['paymentMethod']; total: number; custom_total: number | null; created_at: string; expires_at: string; confirmed_at: string | null;
  assembled_at: string | null; delivered_at: string | null; cancelled_at: string | null;
}

const ORDER_COLUMNS = `id, code, status, kind, kit_template_id, kit_name, kit_price, customer_name, fulfillment, address, dedication, payment_method, total, custom_total, created_at, expires_at, confirmed_at, assembled_at, delivered_at, cancelled_at`;

async function readSnapshot(db: Database, row: OrderRow): Promise<Order> {
  const [items, assignments, kitBoxes] = await db.batch([
    db.prepare(`SELECT id, product_id, product_name, quantity, unit_price FROM order_items WHERE order_id = ? ORDER BY sort_order`).bind(row.id),
    db.prepare(`SELECT a.order_item_id, a.variant_id, a.variant_label, a.quantity, a.selected_by FROM order_item_assignments a JOIN order_items i ON i.id = a.order_item_id WHERE i.order_id = ? ORDER BY a.created_at, a.variant_label`).bind(row.id),
    db.prepare(`SELECT kit_template_id, kit_name, kit_price, dedication, sort_order FROM order_kit_boxes WHERE order_id = ? ORDER BY sort_order`).bind(row.id),
  ]);
  const byItem = new Map<string, VariantAssignment[]>();
  for (const a of assignments.results as { order_item_id: string; variant_id: string; variant_label: string; quantity: number; selected_by: VariantAssignment['selectedBy'] }[]) {
    byItem.set(a.order_item_id, [...(byItem.get(a.order_item_id) ?? []), { variantId: a.variant_id, variantLabel: a.variant_label, quantity: a.quantity, selectedBy: a.selected_by }]);
  }
  const boxes = (kitBoxes.results as { kit_template_id: string; kit_name: string; kit_price: number; dedication: string | null; sort_order: number }[]).map((box): OrderKitBox => ({
    kitTemplateId: box.kit_template_id, kitName: box.kit_name, kitPrice: box.kit_price, ...(box.dedication ? { dedication: box.dedication } : {}), sortOrder: box.sort_order,
  }));
  return toOrder(
    row,
    (items.results as { id: string; product_id: string; product_name: string; quantity: number; unit_price: number }[]).map((item): OrderItem => ({
      productId: item.product_id, productName: item.product_name, quantity: item.quantity, unitPrice: item.unit_price, assignments: byItem.get(item.id) ?? [],
    })),
    boxes.length ? boxes : undefined,
  );
}

function toOrder(row: OrderRow, items: OrderItem[], kitBoxes?: OrderKitBox[]): Order {
  return {
    id: row.id, code: row.code, status: row.status, kind: row.kind,
    kitTemplateId: row.kit_template_id ?? undefined, kitName: row.kit_name ?? undefined, kitPrice: row.kit_price ?? undefined,
    ...(kitBoxes ? { kitBoxes } : {}),
    ...(row.custom_total !== null && row.custom_total !== undefined ? { customTotal: row.custom_total } : {}),
    customerName: row.customer_name, fulfillment: row.fulfillment, address: row.address ?? undefined, dedication: row.dedication ?? undefined,
    paymentMethod: row.payment_method,
    items,
    total: row.total, createdAt: row.created_at, expiresAt: row.expires_at,
    confirmedAt: row.confirmed_at ?? undefined, assembledAt: row.assembled_at ?? undefined, deliveredAt: row.delivered_at ?? undefined, cancelledAt: row.cancelled_at ?? undefined,
  };
}

/** The frozen order for a raw confirmation token, or null. The token is only ever compared as a hash. */
export async function findOrderByToken(db: Database, token: string): Promise<Order | null> {
  if (!token) return null;
  const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE confirmation_token_hash = ?`).bind(await hashToken(token)).first<OrderRow>();
  return row ? readSnapshot(db, row) : null;
}

async function findByIdempotencyKey(db: Database, key: string): Promise<Order | null> {
  const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE idempotency_key = ?`).bind(key).first<OrderRow>();
  return row ? readSnapshot(db, row) : null;
}

/** True when an order already exists for this idempotency key (a retry of a finished checkout). */
export async function orderExistsForKey(db: Database, key: string): Promise<boolean> {
  return (await db.prepare(`SELECT 1 AS found FROM orders WHERE idempotency_key = ?`).bind(key).first()) !== null;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function createOrder(db: Database, input: CheckoutInput): Promise<CreatedOrder> {
  if (await isMaintenance(db)) return { ok: false, code: 'maintenance' };
  const existing = await findByIdempotencyKey(db, input.idempotencyKey);
  if (existing) return { ok: true, order: existing, confirmationToken: null, replayed: true };

  const catalog = await loadCheckoutCatalog(db);
  const built = buildOrderDraft({ source: input.source, lines: input.lines, ...catalog });
  if (!built.ok) return { ok: false, code: built.code };
  const { draft } = built;

  const customer = input.customer;
  const now = input.now ?? new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + DAY_MS).toISOString();
  const confirmationToken = newConfirmationToken();
  const tokenHash = await hashToken(confirmationToken);

  for (let attempt = 0; attempt < 2; attempt++) {
    const orderId = crypto.randomUUID();
    const code = generateOrderCode(randomUnit);
    const statements: Statement[] = [
      db.prepare(
        `INSERT INTO orders (id, code, idempotency_key, confirmation_token_hash, status, kind, kit_template_id, kit_name, kit_price, customer_name, fulfillment, address, dedication, payment_method, total, custom_total, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(orderId, code, input.idempotencyKey, tokenHash, draft.kind, draft.kitTemplateId ?? null, draft.kitName ?? null, draft.kitPrice ?? null,
        customer.customerName, customer.fulfillment, customer.address ?? null, draft.customDedication ?? customer.dedication ?? null, customer.paymentMethod, draft.total, draft.customTotal ?? null, createdAt, createdAt, expiresAt),
    ];
    const reserved = new Map<string, number>();
    draft.items.forEach((item, index) => {
      const itemId = crypto.randomUUID();
      statements.push(db.prepare(`INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, line_total, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(itemId, orderId, item.productId, item.productName, item.quantity, item.unitPrice, item.lineTotal, index));
      for (const a of item.assignments) {
        statements.push(db.prepare(`INSERT INTO order_item_assignments (id, order_item_id, variant_id, variant_label, quantity, selected_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(crypto.randomUUID(), itemId, a.variantId, a.variantLabel, a.quantity, a.selectedBy, createdAt));
        reserved.set(a.variantId, (reserved.get(a.variantId) ?? 0) + a.quantity);
      }
    });
    for (const box of draft.kitBoxes ?? []) {
      statements.push(db.prepare(`INSERT INTO order_kit_boxes (id, order_id, kit_template_id, kit_name, kit_price, dedication, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), orderId, box.kitTemplateId, box.kitName, box.kitPrice, box.dedication ?? null, box.sortOrder));
    }
    for (const [variantId, quantity] of reserved) {
      statements.push(db.prepare(`INSERT INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at) VALUES (?, ?, ?, 'reserve', 0, ?, ?)`)
        .bind(`reserve:${orderId}:${variantId}`, variantId, orderId, quantity, createdAt));
    }

    try {
      // One batch is one transaction; the stock_movements guard trigger aborts it when stock ran out.
      await db.batch(statements);
    } catch (error) {
      const message = messageOf(error);
      if (message.includes('stock_invariant')) return { ok: false, code: 'insufficient_stock' };
      if (message.includes('orders.idempotency_key')) {
        const winner = await findByIdempotencyKey(db, input.idempotencyKey);
        if (winner) return { ok: true, order: winner, confirmationToken: null, replayed: true };
      }
      if (message.includes('orders.code') && attempt === 0) continue;
      throw error;
    }
    const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`).bind(orderId).first<OrderRow>();
    if (!row) throw new Error('order_not_found_after_insert');
    return { ok: true, order: await readSnapshot(db, row), confirmationToken, replayed: false };
  }
  throw new Error('order_code_collision');
}

const GRAPH: Record<OrderStatus, OrderStatus[]> = {
  Pending: ['Confirmed', 'Cancelled', 'Expired'],
  Confirmed: ['Assembled', 'Cancelled'],
  Assembled: ['Delivered', 'Cancelled'],
  Delivered: [],
  Cancelled: [],
  Expired: [],
};

/** Statuses that still hold a stock reservation. */
const RESERVING: OrderStatus[] = ['Pending', 'Confirmed', 'Assembled'];

const TIMESTAMP_COLUMN: Partial<Record<OrderStatus, string>> = {
  Confirmed: 'confirmed_at',
  Assembled: 'assembled_at',
  Delivered: 'delivered_at',
  Cancelled: 'cancelled_at',
  Expired: 'expired_at',
};

export type TransitionResult =
  | { ok: true; order: Order }
  | { ok: false; code: 'not_found' | 'invalid_transition' | 'assignment_incomplete' | 'stock_conflict' };

async function readOrderById(db: Database, id: string): Promise<Order | null> {
  const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`).bind(id).first<OrderRow>();
  return row ? readSnapshot(db, row) : null;
}

/**
 * Moves an order along Pending -> Confirmed -> Assembled -> Delivered (or to Cancelled/Expired).
 * The update is guarded by the status that was read, so a concurrent duplicate changes zero rows and its
 * movements collide with the deterministic ids of the winner and are ignored: stock is released once.
 */
export async function transitionOrder(db: Database, id: string, next: OrderStatus, actorId: string | null, now: Date): Promise<TransitionResult> {
  const current = await db.prepare(`SELECT status FROM orders WHERE id = ?`).bind(id).first<{ status: OrderStatus }>();
  if (!current) return { ok: false, code: 'not_found' };
  if (!GRAPH[current.status].includes(next)) return { ok: false, code: 'invalid_transition' };

  const at = now.toISOString();
  const column = TIMESTAMP_COLUMN[next];
  const statements: Statement[] = [
    db.prepare(`UPDATE orders SET status = ?, updated_at = ?${column ? `, ${column} = ?` : ''}, updated_by = ? WHERE id = ? AND status = ?`)
      .bind(...[next, at, ...(column ? [at] : []), actorId, id, current.status]),
    db.prepare(
      `INSERT OR IGNORE INTO order_events (id, order_id, event_type, actor_user_id, payload_json, created_at)
       SELECT ?, o.id, 'status_changed', ?, ?, ? FROM orders o WHERE o.id = ? AND o.status = ? AND o.updated_at = ?`,
    ).bind(`status:${id}:${next}`, actorId, JSON.stringify({ from: current.status, to: next }), at, id, next, at),
  ];
  if (next === 'Cancelled' || next === 'Expired') {
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, created_at)
       SELECT 'release:' || o.id || ':' || a.variant_id, a.variant_id, o.id, 'release', 0, -SUM(a.quantity), ?, ?
       FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN order_item_assignments a ON a.order_item_id = oi.id
       WHERE o.id = ? AND o.status = ? GROUP BY a.variant_id`,
    ).bind(actorId, at, id, next));
  }
  if (next === 'Delivered') {
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, created_at)
       SELECT 'deliver:' || o.id || ':' || a.variant_id, a.variant_id, o.id, 'deliver', -SUM(a.quantity), -SUM(a.quantity), ?, ?
       FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN order_item_assignments a ON a.order_item_id = oi.id
       WHERE o.id = ? AND o.status = 'Delivered' GROUP BY a.variant_id`,
    ).bind(actorId, at, id));
  }

  let results: Result[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    const message = messageOf(error);
    if (message.includes('assignment_sum')) return { ok: false, code: 'assignment_incomplete' };
    if (message.includes('stock_invariant')) return { ok: false, code: 'stock_conflict' };
    throw error;
  }
  if ((results[0].meta?.changes ?? 0) === 0) return { ok: false, code: 'invalid_transition' };
  const order = await readOrderById(db, id);
  if (!order) return { ok: false, code: 'not_found' };
  return { ok: true, order };
}

export type ReassignResult =
  | { ok: true; order: Order; replayed: boolean }
  | { ok: false; code: 'not_found' | 'invalid_status' | 'invalid_assignments' | 'unknown_variant' | 'quantity_mismatch' | 'insufficient_stock' };

interface ItemRow { id: string; product_id: string; quantity: number }
interface OldAssignmentRow { order_item_id: string; variant_id: string; quantity: number }
interface VariantStockRow { id: string; product_id: string; label: string; stock: number; reserved: number; active: number }

/**
 * Replaces the variants that cover an order. One batch: record the request, release the old reservation,
 * delete the old assignment rows, insert the new ones, then reserve them. Replaying the same
 * `requestKey` finds its event and changes nothing.
 */
export async function reassignOrder(
  db: Database,
  orderId: string,
  assignments: VariantAssignment[],
  actorId: string | null,
  now: Date,
  requestKey: string = crypto.randomUUID(),
): Promise<ReassignResult> {
  const order = await db.prepare(`SELECT status FROM orders WHERE id = ?`).bind(orderId).first<{ status: OrderStatus }>();
  if (!order) return { ok: false, code: 'not_found' };
  const eventId = `reassign:${orderId}:${requestKey}`;
  const replay = async (): Promise<ReassignResult | null> => {
    const seen = await db.prepare(`SELECT 1 AS found FROM order_events WHERE id = ?`).bind(eventId).first();
    const current = seen ? await readOrderById(db, orderId) : null;
    return current ? { ok: true, order: current, replayed: true } : null;
  };
  const replayed = await replay();
  if (replayed) return replayed;
  if (!RESERVING.includes(order.status)) return { ok: false, code: 'invalid_status' };

  const wanted = new Map<string, number>();
  for (const a of assignments) {
    if (typeof a.variantId !== 'string' || !a.variantId || !Number.isInteger(a.quantity) || a.quantity < 1) return { ok: false, code: 'invalid_assignments' };
    wanted.set(a.variantId, (wanted.get(a.variantId) ?? 0) + a.quantity);
  }

  const [items, olds, variants] = await db.batch([
    db.prepare(`SELECT id, product_id, quantity FROM order_items WHERE order_id = ? ORDER BY sort_order`).bind(orderId),
    db.prepare(`SELECT a.order_item_id, a.variant_id, a.quantity FROM order_item_assignments a JOIN order_items i ON i.id = a.order_item_id WHERE i.order_id = ?`).bind(orderId),
    db.prepare(`SELECT id, product_id, label, stock, reserved, active FROM variants WHERE product_id IN (SELECT product_id FROM order_items WHERE order_id = ?)`).bind(orderId),
  ]);
  const itemRows = items.results as ItemRow[];
  const oldRows = olds.results as OldAssignmentRow[];
  const variantRows = new Map((variants.results as VariantStockRow[]).map((row) => [row.id, row]));

  const perItem = new Map<string, { variantId: string; quantity: number }[]>();
  for (const [variantId, quantity] of wanted) {
    const variant = variantRows.get(variantId);
    const item = variant && variant.active === 1 ? itemRows.find((candidate) => candidate.product_id === variant.product_id) : undefined;
    if (!variant || !item) return { ok: false, code: 'unknown_variant' };
    perItem.set(item.id, [...(perItem.get(item.id) ?? []), { variantId, quantity }]);
  }
  for (const item of itemRows) {
    const total = (perItem.get(item.id) ?? []).reduce((sum, line) => sum + line.quantity, 0);
    if (total !== item.quantity) return { ok: false, code: 'quantity_mismatch' };
  }

  const oldByVariant = new Map<string, number>();
  for (const row of oldRows) oldByVariant.set(row.variant_id, (oldByVariant.get(row.variant_id) ?? 0) + row.quantity);
  for (const [variantId, quantity] of wanted) {
    const variant = variantRows.get(variantId)!;
    if (variant.stock - variant.reserved + (oldByVariant.get(variantId) ?? 0) < quantity) return { ok: false, code: 'insufficient_stock' };
  }

  const at = now.toISOString();
  const requestId = crypto.randomUUID();
  const statements: Statement[] = [
    db.prepare(`INSERT INTO order_events (id, order_id, event_type, actor_user_id, payload_json, created_at) VALUES (?, ?, 'assignments_changed', ?, ?, ?)`)
      .bind(eventId, orderId, actorId, JSON.stringify({ assignments: [...wanted].map(([variantId, quantity]) => ({ variantId, quantity })) }), at),
  ];
  for (const [variantId, quantity] of oldByVariant) {
    statements.push(db.prepare(`INSERT INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, created_at) VALUES (?, ?, ?, 'release', 0, ?, ?, ?)`)
      .bind(`reassign-release:${requestId}:${variantId}`, variantId, orderId, -quantity, actorId, at));
  }
  statements.push(db.prepare(`DELETE FROM order_item_assignments WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)`).bind(orderId));
  for (const [itemId, lines] of perItem) {
    for (const line of lines) {
      statements.push(db.prepare(`INSERT INTO order_item_assignments (id, order_item_id, variant_id, variant_label, quantity, selected_by, created_at) VALUES (?, ?, ?, ?, ?, 'admin', ?)`)
        .bind(crypto.randomUUID(), itemId, line.variantId, variantRows.get(line.variantId)!.label, line.quantity, at));
    }
  }
  for (const [variantId, quantity] of wanted) {
    statements.push(db.prepare(`INSERT INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, created_at) VALUES (?, ?, ?, 'reserve', 0, ?, ?, ?)`)
      .bind(`reassign-reserve:${requestId}:${variantId}`, variantId, orderId, quantity, actorId, at));
  }

  try {
    await db.batch(statements);
  } catch (error) {
    const message = messageOf(error);
    if (message.includes('order_events.id')) {
      const winner = await replay();
      if (winner) return winner;
    }
    if (message.includes('stock_invariant')) return { ok: false, code: 'insufficient_stock' };
    throw error;
  }
  const updated = await readOrderById(db, orderId);
  if (!updated) return { ok: false, code: 'not_found' };
  return { ok: true, order: updated, replayed: false };
}

/** Newest first, with items and assignments, for the admin screens. */
export async function listAdminOrders(db: Database, limit = 500): Promise<Order[]> {
  const rows = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders ORDER BY created_at DESC, id LIMIT ?`).bind(limit).all<OrderRow>();
  const [items, assignments, kitBoxes] = await db.batch([
    db.prepare(`SELECT id, order_id, product_id, product_name, quantity, unit_price FROM order_items WHERE order_id IN (SELECT id FROM orders ORDER BY created_at DESC, id LIMIT ?) ORDER BY sort_order`).bind(limit),
    db.prepare(`SELECT a.order_item_id, a.variant_id, a.variant_label, a.quantity, a.selected_by FROM order_item_assignments a ORDER BY a.created_at, a.variant_label`),
    db.prepare(`SELECT order_id, kit_template_id, kit_name, kit_price, dedication, sort_order FROM order_kit_boxes WHERE order_id IN (SELECT id FROM orders ORDER BY created_at DESC, id LIMIT ?) ORDER BY sort_order`).bind(limit),
  ]);
  const byItem = new Map<string, VariantAssignment[]>();
  for (const a of assignments.results as { order_item_id: string; variant_id: string; variant_label: string; quantity: number; selected_by: VariantAssignment['selectedBy'] }[]) {
    byItem.set(a.order_item_id, [...(byItem.get(a.order_item_id) ?? []), { variantId: a.variant_id, variantLabel: a.variant_label, quantity: a.quantity, selectedBy: a.selected_by }]);
  }
  const byOrder = new Map<string, OrderItem[]>();
  for (const item of items.results as { id: string; order_id: string; product_id: string; product_name: string; quantity: number; unit_price: number }[]) {
    byOrder.set(item.order_id, [...(byOrder.get(item.order_id) ?? []), { productId: item.product_id, productName: item.product_name, quantity: item.quantity, unitPrice: item.unit_price, assignments: byItem.get(item.id) ?? [] }]);
  }
  const boxesByOrder = new Map<string, OrderKitBox[]>();
  for (const box of kitBoxes.results as { order_id: string; kit_template_id: string; kit_name: string; kit_price: number; dedication: string | null; sort_order: number }[]) {
    boxesByOrder.set(box.order_id, [...(boxesByOrder.get(box.order_id) ?? []), { kitTemplateId: box.kit_template_id, kitName: box.kit_name, kitPrice: box.kit_price, ...(box.dedication ? { dedication: box.dedication } : {}), sortOrder: box.sort_order }]);
  }
  return rows.results.map((row) => toOrder(row, byOrder.get(row.id) ?? [], boxesByOrder.get(row.id)));
}
