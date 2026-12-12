import { availableStock } from './availability';
import { customKitTotal, productPrice } from './pricing';
import type {
  KitTemplate,
  KitTemplateItem,
  Order,
  OrderItem,
  OrderKitBox,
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

export type OrderDraftError = 'unknown_product' | 'unknown_kit' | 'insufficient_stock' | 'variant_required' | 'unknown_variant' | 'invalid_dedication';

export interface KitBoxInput {
  kitId: string;
  dedication?: string;
}

export type CheckoutSource =
  | { type: 'kit'; kitId: string }
  | { type: 'kits'; boxes: KitBoxInput[] }
  | { type: 'mixed'; boxes: KitBoxInput[]; dedication?: string }
  | { type: 'custom' };

const DEDICATION_MAX_LENGTH = 160;

function normalizeBoxDedication(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  const dedication = value.replace(/\r\n?/g, '\n').trim();
  if (dedication.length > DEDICATION_MAX_LENGTH) return null;
  return dedication || undefined;
}

export interface OrderDraftItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  assignments: VariantAssignment[];
}

/** Everything an order freezes at checkout: names, prices and the variants that cover each line. */
export interface OrderDraft {
  kind: 'kit' | 'custom';
  kitTemplateId?: string;
  kitName?: string;
  kitPrice?: number;
  kitBoxes?: OrderKitBox[];
  customTotal?: number;
  customDedication?: string;
  items: OrderDraftItem[];
  total: number;
}

/**
 * Pure checkout snapshot. Custom lines must name a variant; kit lines may omit it and the stock is
 * allocated by the system. Duplicate product lines are aggregated before allocation.
 */
export function buildOrderDraft(input: {
  source: CheckoutSource;
  lines: CustomKitLine[];
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}): { ok: true; draft: OrderDraft } | { ok: false; code: OrderDraftError } {
  const productsById = new Map(input.products.map((product) => [product.id, product]));
  const kitsById = new Map(input.kits.map((candidate) => [candidate.id, candidate]));
  const source = input.source;
  const kit = source.type === 'kit' ? input.kits.find((candidate) => candidate.id === source.kitId && candidate.active) : undefined;
  if (source.type === 'kit' && !kit) return { ok: false, code: 'unknown_kit' };

  let kitBoxes: OrderKitBox[] | undefined;
  let boxesTotal = 0;
  let customDedication: string | undefined;
  let rawLines: CustomKitLine[];
  if (source.type === 'kits' || source.type === 'mixed') {
    if (source.boxes.length === 0) return { ok: false, code: 'unknown_kit' };
    if (source.type === 'mixed') {
      if (input.lines.length === 0 || input.lines.some((line) => !line.variantId)) return { ok: false, code: 'variant_required' };
      const normalized = normalizeBoxDedication(source.dedication);
      if (normalized === null) return { ok: false, code: 'invalid_dedication' };
      customDedication = normalized;
    }
    kitBoxes = [];
    rawLines = [];
    for (const [sortOrder, box] of source.boxes.entries()) {
      const boxKit = box.kitId ? kitsById.get(box.kitId) : undefined;
      if (!boxKit || !boxKit.active) return { ok: false, code: 'unknown_kit' };
      const dedication = normalizeBoxDedication(box.dedication);
      if (dedication === null) return { ok: false, code: 'invalid_dedication' };
      kitBoxes.push({
        kitTemplateId: boxKit.id,
        kitName: boxKit.name,
        kitPrice: boxKit.price,
        ...(dedication ? { dedication } : {}),
        sortOrder,
      });
      boxesTotal += boxKit.price;
      for (const item of input.kitItems.filter((candidate) => candidate.kitId === boxKit.id)) {
        rawLines.push({
          productId: item.productId,
          quantity: item.quantity,
          variantId: source.type === 'mixed' ? undefined : input.lines.find((line) => line.productId === item.productId)?.variantId,
        });
      }
    }
    if (source.type === 'mixed') rawLines.push(...input.lines);
  } else {
    rawLines = kit
      ? input.kitItems
          .filter((item) => item.kitId === kit.id)
          .map((item) => ({ productId: item.productId, quantity: item.quantity, variantId: input.lines.find((line) => line.productId === item.productId)?.variantId }))
      : input.lines;
  }
  // One group per product and variant; a custom order can split a product across variants.
  const merged = new Map<string, CustomKitLine>();
  for (const line of rawLines) {
    const key = `${line.productId}\u0000${line.variantId ?? ''}`;
    const current = merged.get(key);
    merged.set(key, { productId: line.productId, quantity: (current?.quantity ?? 0) + line.quantity, variantId: line.variantId });
  }
  // A product's groups become one item, so the order keeps one line per product with its assignments.
  const groups = new Map<string, CustomKitLine[]>();
  for (const line of merged.values()) groups.set(line.productId, [...(groups.get(line.productId) ?? []), line]);
  const items: OrderDraftItem[] = [];
  for (const [productId, productLines] of groups) {
    const product = productsById.get(productId);
    if (!product || !product.active) return { ok: false, code: 'unknown_product' };
    const assignments: VariantAssignment[] = [];
    // Reserve customer-chosen variants first, then allocate the remaining
    // (predefined) units against what is left of the same product's stock.
    const remaining = new Map(product.variants.map((variant) => [variant.id, availableStock(variant)]));
    const orderedLines = [...productLines.filter((line) => line.variantId), ...productLines.filter((line) => !line.variantId)];
    for (const line of orderedLines) {
      if (source.type === 'custom' && !line.variantId) return { ok: false, code: 'variant_required' };
      if (line.variantId && !product.variants.some((variant) => variant.id === line.variantId)) return { ok: false, code: 'unknown_variant' };
      if (line.variantId) {
        if ((remaining.get(line.variantId) ?? 0) < line.quantity) return { ok: false, code: 'insufficient_stock' };
        remaining.set(line.variantId, (remaining.get(line.variantId) ?? 0) - line.quantity);
        assignments.push({ variantId: line.variantId, variantLabel: product.variants.find((variant) => variant.id === line.variantId)!.label, quantity: line.quantity, selectedBy: 'customer' });
      } else {
        const poolProduct: Product = {
          ...product,
          variants: product.variants.map((variant) => ({ ...variant, stock: variant.stock - ((product.variants.find((candidate) => candidate.id === variant.id) ? availableStock(variant) - (remaining.get(variant.id) ?? 0) : 0)) })),
        };
        const allocated = allocateVariants(poolProduct, line.quantity);
        if (!allocated) return { ok: false, code: 'insufficient_stock' };
        for (const assignment of allocated) remaining.set(assignment.variantId, (remaining.get(assignment.variantId) ?? 0) - assignment.quantity);
        assignments.push(...allocated);
      }
    }
    const quantity = productLines.reduce((sum, line) => sum + line.quantity, 0);
    // One assignment row per variant (DB uniqueness): predefined system units and
    // customer-chosen units of the same variant in a mixed order merge into one row.
    const mergedAssignments = new Map<string, VariantAssignment>();
    for (const assignment of assignments) {
      const current = mergedAssignments.get(assignment.variantId);
      mergedAssignments.set(assignment.variantId, current
        ? { ...current, quantity: current.quantity + assignment.quantity, selectedBy: assignment.selectedBy === 'customer' ? 'customer' : current.selectedBy }
        : assignment);
    }
    items.push({ productId: product.id, productName: product.name, quantity, unitPrice: product.price, lineTotal: product.price * quantity, assignments: [...mergedAssignments.values()] });
  }
  const customTotal = source.type === 'mixed'
    ? input.lines.reduce((sum, line) => sum + (productsById.get(line.productId)?.price ?? 0) * line.quantity, 0)
    : undefined;
  const total = source.type === 'kits' || source.type === 'mixed' ? boxesTotal + (customTotal ?? 0) : kit ? kit.price : items.reduce((sum, item) => sum + item.lineTotal, 0);
  return {
    ok: true,
    draft: {
      kind: source.type === 'custom' ? 'custom' : 'kit',
      kitTemplateId: kit?.id,
      kitName: kit?.name,
      kitPrice: kit?.price,
      kitBoxes,
      customTotal,
      customDedication,
      items,
      total,
    },
  };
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
    order.kitBoxes && order.kitBoxes.length > 0
      ? order.kitBoxes.reduce((sum, box) => sum + box.kitPrice, 0) + (order.customTotal ?? 0)
      : order.kind === 'kit' && order.kitPrice !== undefined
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
