import { availableStock } from './availability';
import { customKitTotal, productPrice } from './pricing';
import type {
  KitTemplate,
  KitTemplateItem,
  Order,
  OrderItem,
  Product,
  StockMovement,
  VariantAssignment,
} from './types';
import type { CustomKitLine } from './pricing';

/*
 * Stock lifecycle decision (documented per the T1 brief):
 *   Confirmed  -> reserved += qty        (stock is promised, still on the shelf)
 *   Assembled  -> no stock change        (items are boxed but not gone yet)
 *   Delivered  -> stock -= qty, reserved -= qty   (physical stock leaves)
 *   Cancelled  -> reserved -= qty if it was Confirmed or Assembled
 * Deducting on Delivered keeps "available = stock - reserved" correct at every
 * step, and a cancellation after assembly only has to release a reservation.
 * Every change is recorded as a StockMovement so history is never lost.
 */

export type OrderError =
  | 'invalid_status'
  | 'missing_assignment'
  | 'unknown_variant'
  | 'insufficient_stock';

export type OrderTransition =
  | {
      ok: true;
      order: Order;
      /** New product list; the input is never mutated. */
      products: Product[];
      movements: StockMovement[];
    }
  | { ok: false; error: OrderError; detail?: string };

export interface CustomerInput {
  customerName: string;
  fulfillment: 'pickup' | 'delivery';
  address?: string;
  dedication?: string;
  paymentMethod: 'transfer' | 'cash';
}

export interface OrderMeta {
  id: string;
  code: string;
  now: string;
}

export function allocateVariants(product: Product, quantity: number, variantId?: string): VariantAssignment[] | null {
  if (variantId) {
    const variant = product.variants.find((candidate) => candidate.id === variantId);
    if (!variant || availableStock(variant) < quantity) return null;
    return [{ variantId: variant.id, variantLabel: variant.label, quantity, selectedBy: 'customer' }];
  }

  const available = product.variants
    .map((variant) => ({ variant, count: availableStock(variant) }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.variant.label.localeCompare(b.variant.label));
  let remaining = quantity;
  const assignments: VariantAssignment[] = [];
  for (const entry of available) {
    if (remaining === 0) break;
    const quantity = Math.min(remaining, entry.count);
    assignments.push({
      variantId: entry.variant.id,
      variantLabel: entry.variant.label,
      quantity,
      selectedBy: 'system',
    });
    remaining -= quantity;
  }
  return remaining === 0 ? assignments : null;
}

function baseOrder(input: CustomerInput, meta: OrderMeta): Omit<Order, 'kind' | 'items' | 'total'> {
  if (input.fulfillment === 'delivery' && !input.address?.trim()) {
    throw new Error('An address is required for delivery');
  }
  return {
    id: meta.id,
    code: meta.code,
    status: 'Pending',
    customerName: input.customerName.trim(),
    fulfillment: input.fulfillment,
    address: input.fulfillment === 'delivery' ? input.address?.trim() : undefined,
    dedication: input.dedication?.trim() || undefined,
    paymentMethod: input.paymentMethod,
    createdAt: meta.now,
    expiresAt: new Date(new Date(meta.now).getTime() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function nameOf(products: Product[], productId: string): string {
  const product = products.find((p) => p.id === productId);
  if (!product) throw new Error(`Unknown product: ${productId}`);
  return product.name;
}

/** Pre-designed kit order: fixed kit price, items copied from the recipe. */
export function createKitOrder(
  kit: KitTemplate,
  recipe: KitTemplateItem[],
  products: Product[],
  input: CustomerInput,
  meta: OrderMeta,
): Order {
  const items: OrderItem[] = recipe
    .filter((r) => r.kitId === kit.id)
    .map((r) => ({
      productId: r.productId,
      productName: nameOf(products, r.productId),
      quantity: r.quantity,
      unitPrice: 0,
    }));
  return {
    ...baseOrder(input, meta),
    kind: 'kit',
    kitTemplateId: kit.id,
    kitName: kit.name,
    kitPrice: kit.price,
    items,
    total: kit.price,
  };
}

/** Custom kit order: total is the sum of the chosen products. */
export function createCustomOrder(
  lines: CustomKitLine[],
  products: Product[],
  input: CustomerInput,
  meta: OrderMeta,
): Order {
  if (lines.length === 0) throw new Error('A custom kit needs at least one product');
  const items: OrderItem[] = lines.map((l) => ({
    productId: l.productId,
    productName: nameOf(products, l.productId),
    quantity: l.quantity,
    unitPrice: 0,
  }));
  return {
    ...baseOrder(input, meta),
    kind: 'custom',
    items,
    total: customKitTotal(lines, products),
  };
}

/**
 * Business rule 9: stamps the current unit price on every item. Called on
 * confirmation. A pre-designed kit keeps its fixed kit price as total; a
 * custom kit total is recomputed from the frozen unit prices.
 */
export function priceFreeze(order: Order, products: Product[]): Order {
  const byId = new Map(products.map((p) => [p.id, p]));
  const items = order.items.map((item) => {
    const product = byId.get(item.productId);
    if (!product) throw new Error(`Unknown product: ${item.productId}`);
    return { ...item, unitPrice: productPrice(product) };
  });
  const total =
    order.kind === 'kit' && order.kitPrice !== undefined
      ? order.kitPrice
      : items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  return { ...order, items, total };
}

function cloneProducts(products: Product[]): Product[] {
  return products.map((p) => ({ ...p, variants: p.variants.map((v) => ({ ...v })) }));
}

function movement(
  reason: StockMovement['reason'],
  orderId: string,
  variantId: string,
  stockDelta: number,
  reservedDelta: number,
  timestamp: string,
): StockMovement {
  return {
    id: `${reason}:${orderId}:${variantId}`,
    variantId,
    orderId,
    reason,
    stockDelta,
    reservedDelta,
    timestamp,
  };
}

/** Total assigned quantity per variant, in first-seen order. */
function quantityByVariant(order: Order): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of order.items) {
    for (const a of item.assignments ?? []) {
      totals.set(a.variantId, (totals.get(a.variantId) ?? 0) + a.quantity);
    }
  }
  return totals;
}

function applyDeltas(
  order: Order,
  products: Product[],
  reason: StockMovement['reason'],
  stockSign: 0 | -1,
  reservedSign: 1 | -1,
  now: string,
): { products: Product[]; movements: StockMovement[] } {
  const next = cloneProducts(products);
  const variants = new Map(next.flatMap((p) => p.variants).map((v) => [v.id, v]));
  const movements: StockMovement[] = [];
  for (const [variantId, qty] of quantityByVariant(order)) {
    const v = variants.get(variantId);
    if (!v) continue;
    v.stock += stockSign * qty;
    v.reserved += reservedSign * qty;
    movements.push(movement(reason, order.id, variantId, stockSign * qty, reservedSign * qty, now));
  }
  return { products: next, movements };
}

/**
 * Admin confirmation: validates one assignment set per product, checks stock,
 * freezes prices and reserves the assigned variants.
 * `assignments` is keyed by productId; each list must add up to the item quantity.
 */
export function confirmOrder(
  order: Order,
  products: Product[],
  assignments: Record<string, VariantAssignment[]>,
  now: string,
): OrderTransition {
  if (order.status !== 'Pending') return { ok: false, error: 'invalid_status' };

  const variantOwner = new Map<string, Product>();
  for (const p of products) for (const v of p.variants) variantOwner.set(v.id, p);

  const assignedItems: OrderItem[] = [];
  for (const item of order.items) {
    const list = assignments[item.productId];
    const total = list?.reduce((s, a) => s + a.quantity, 0) ?? 0;
    if (!list || list.length === 0 || total !== item.quantity) {
      return { ok: false, error: 'missing_assignment', detail: item.productId };
    }
    for (const a of list) {
      if (a.quantity <= 0 || variantOwner.get(a.variantId)?.id !== item.productId) {
        return { ok: false, error: 'unknown_variant', detail: a.variantId };
      }
    }
    assignedItems.push({ ...item, assignments: list.map((a) => ({ ...a })) });
  }

  const frozen = priceFreeze({ ...order, items: assignedItems }, products);

  for (const [variantId, qty] of quantityByVariant(frozen)) {
    const variant = variantOwner.get(variantId)!.variants.find((v) => v.id === variantId)!;
    if (availableStock(variant) < qty) {
      return { ok: false, error: 'insufficient_stock', detail: variantId };
    }
  }

  const { products: nextProducts, movements } = applyDeltas(frozen, products, 'reserve', 0, 1, now);
  return {
    ok: true,
    order: { ...frozen, status: 'Confirmed', confirmedAt: now },
    products: nextProducts,
    movements,
  };
}

/** Confirmed -> Assembled -> Delivered. Delivery deducts physical stock. */
export function advanceOrder(order: Order, products: Product[], now: string): OrderTransition {
  if (order.status === 'Confirmed') {
    return {
      ok: true,
      order: { ...order, status: 'Assembled', assembledAt: now },
      products: cloneProducts(products),
      movements: [],
    };
  }
  if (order.status === 'Assembled') {
    const { products: next, movements } = applyDeltas(order, products, 'deliver', -1, -1, now);
    return {
      ok: true,
      order: { ...order, status: 'Delivered', deliveredAt: now },
      products: next,
      movements,
    };
  }
  return { ok: false, error: 'invalid_status' };
}

/** Cancels before delivery; releases the reservation if one exists. */
export function cancelOrder(order: Order, products: Product[], now: string): OrderTransition {
  if (order.status === 'Pending') {
    return {
      ok: true,
      order: { ...order, status: 'Cancelled', cancelledAt: now },
      products: cloneProducts(products),
      movements: [],
    };
  }
  if (order.status === 'Confirmed' || order.status === 'Assembled') {
    const { products: next, movements } = applyDeltas(order, products, 'release', 0, -1, now);
    return {
      ok: true,
      order: { ...order, status: 'Cancelled', cancelledAt: now },
      products: next,
      movements,
    };
  }
  return { ok: false, error: 'invalid_status' };
}
