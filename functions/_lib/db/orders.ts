import { generateOrderCode } from '../../../src/domain/orderCode';
import { buildOrderDraft, type CustomerInput, type OrderDraftError } from '../../../src/domain/orders';
import type { CustomKitLine } from '../../../src/domain/pricing';
import type { KitTemplate, KitTemplateItem, Order, OrderItem, Product, VariantAssignment } from '../../../src/domain/types';
import { isMaintenance } from './appState';
import { mapKit, mapProduct, mapVariant, type KitItemRow, type KitRow, type ProductRow, type VariantRow } from './catalog';

interface Result { results: unknown[] }
interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
}

export type CheckoutSource = { type: 'kit'; kitId: string } | { type: 'custom' };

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
  payment_method: Order['paymentMethod']; total: number; created_at: string; expires_at: string; confirmed_at: string | null;
  assembled_at: string | null; delivered_at: string | null; cancelled_at: string | null;
}

const ORDER_COLUMNS = `id, code, status, kind, kit_template_id, kit_name, kit_price, customer_name, fulfillment, address, dedication, payment_method, total, created_at, expires_at, confirmed_at, assembled_at, delivered_at, cancelled_at`;

async function readSnapshot(db: Database, row: OrderRow): Promise<Order> {
  const [items, assignments] = await db.batch([
    db.prepare(`SELECT id, product_id, product_name, quantity, unit_price FROM order_items WHERE order_id = ? ORDER BY sort_order`).bind(row.id),
    db.prepare(`SELECT a.order_item_id, a.variant_id, a.variant_label, a.quantity, a.selected_by FROM order_item_assignments a JOIN order_items i ON i.id = a.order_item_id WHERE i.order_id = ? ORDER BY a.created_at, a.variant_label`).bind(row.id),
  ]);
  const byItem = new Map<string, VariantAssignment[]>();
  for (const a of assignments.results as { order_item_id: string; variant_id: string; variant_label: string; quantity: number; selected_by: VariantAssignment['selectedBy'] }[]) {
    byItem.set(a.order_item_id, [...(byItem.get(a.order_item_id) ?? []), { variantId: a.variant_id, variantLabel: a.variant_label, quantity: a.quantity, selectedBy: a.selected_by }]);
  }
  return {
    id: row.id, code: row.code, status: row.status, kind: row.kind,
    kitTemplateId: row.kit_template_id ?? undefined, kitName: row.kit_name ?? undefined, kitPrice: row.kit_price ?? undefined,
    customerName: row.customer_name, fulfillment: row.fulfillment, address: row.address ?? undefined, dedication: row.dedication ?? undefined,
    paymentMethod: row.payment_method,
    items: (items.results as { id: string; product_id: string; product_name: string; quantity: number; unit_price: number }[]).map((item): OrderItem => ({
      productId: item.product_id, productName: item.product_name, quantity: item.quantity, unitPrice: item.unit_price, assignments: byItem.get(item.id) ?? [],
    })),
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
        `INSERT INTO orders (id, code, idempotency_key, confirmation_token_hash, status, kind, kit_template_id, kit_name, kit_price, customer_name, fulfillment, address, dedication, payment_method, total, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(orderId, code, input.idempotencyKey, tokenHash, draft.kind, draft.kitTemplateId ?? null, draft.kitName ?? null, draft.kitPrice ?? null,
        customer.customerName, customer.fulfillment, customer.address ?? null, customer.dedication ?? null, customer.paymentMethod, draft.total, createdAt, createdAt, expiresAt),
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
