import { availableStock } from './availability';
import { normalizeText } from './builder';
import type { OrderError } from './orders';
import type {
  KitTemplate,
  KitTemplateItem,
  Order,
  OrderStatus,
  Product,
  StockMovement,
  StockMovementReason,
  Variant,
  VariantAssignment,
} from './types';

/*
 * Pure rules behind the admin panel. Stock and order transitions themselves
 * live in orders.ts; this module only prepares inputs (assignment suggestions,
 * form validation), derives views (filters, counters, history) and builds the
 * StockMovement for manual adjustments.
 */

/* ------------------------------------------------------------------ orders */

export const ORDER_STATUSES: OrderStatus[] = ['Pending', 'Confirmed', 'Assembled', 'Delivered', 'Cancelled', 'Expired'];

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  Pending: 'Pendiente',
  Confirmed: 'Confirmado',
  Assembled: 'Armado',
  Delivered: 'Entregado',
  Cancelled: 'Cancelado',
  Expired: 'Vencido',
};

export interface OrderFilter {
  status: OrderStatus | 'all';
  query?: string;
}

/** Keeps orders of one status (or all) whose code or customer name matches the query. */
export function filterOrders(orders: Order[], filter: OrderFilter): Order[] {
  const words = normalizeText(filter.query ?? '').split(' ').filter(Boolean);
  return orders.filter((order) => {
    if (filter.status !== 'all' && order.status !== filter.status) return false;
    if (words.length === 0) return true;
    const haystack = normalizeText(`${order.code} ${order.customerName}`);
    return words.every((word) => haystack.includes(word));
  });
}

/** Newest first. Returns a new array. */
export function sortOrders(orders: Order[]): Order[] {
  return [...orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function countByStatus(orders: Order[]): Record<OrderStatus, number> {
  const counts: Record<OrderStatus, number> = { Pending: 0, Confirmed: 0, Assembled: 0, Delivered: 0, Cancelled: 0, Expired: 0 };
  for (const order of orders) counts[order.status] += 1;
  return counts;
}

/** True while the order holds a stock reservation. Checkout reserves while the order is Pending. */
export function isReserved(order: Order): boolean {
  return order.status === 'Pending' || order.status === 'Confirmed' || order.status === 'Assembled';
}

/* --------------------------------------------------------------- low stock */

/** A variant is "low" when what can still be promised is at or under the threshold. */
export function isLowStock(variant: Variant, threshold: number): boolean {
  return availableStock(variant) <= threshold;
}

export interface LowStockEntry {
  product: Product;
  variant: Variant;
}

export function lowStockVariants(products: Product[], threshold: number): LowStockEntry[] {
  const entries: LowStockEntry[] = [];
  for (const product of products) {
    if (!product.active) continue;
    for (const variant of product.variants) {
      if (isLowStock(variant, threshold)) entries.push({ product, variant });
    }
  }
  return entries;
}

export interface AdminCounters {
  pending: number;
  /** Confirmed and waiting to be assembled. */
  confirmed: number;
  lowStock: number;
}

export function adminCounters(orders: Order[], products: Product[], threshold: number): AdminCounters {
  const counts = countByStatus(orders);
  return {
    pending: counts.Pending,
    confirmed: counts.Confirmed,
    lowStock: lowStockVariants(products, threshold).length,
  };
}

/* ------------------------------------------------------ variant assignment */

export interface AssignmentSuggestion {
  assignments: VariantAssignment[];
  /** Units that could not be covered with the available stock. */
  shortfall: number;
}

/**
 * Default suggestion for one order item: a single variant when one covers the
 * whole quantity (first in listing order), otherwise split from the variant
 * with the most available stock down. The team can always change it.
 */
export function suggestAssignments(quantity: number, product: Product): AssignmentSuggestion {
  const withStock = product.variants
    .map((variant, index) => ({ variant, index, available: availableStock(variant) }))
    .filter((entry) => entry.available > 0);

  const single = withStock.find((entry) => entry.available >= quantity);
  if (single) return { assignments: [{ variantId: single.variant.id, variantLabel: single.variant.label, quantity, selectedBy: 'admin' }], shortfall: 0 };

  const assignments: VariantAssignment[] = [];
  let remaining = quantity;
  const byAvailability = [...withStock].sort((a, b) => b.available - a.available || a.index - b.index);
  for (const entry of byAvailability) {
    if (remaining <= 0) break;
    const take = Math.min(entry.available, remaining);
    assignments.push({ variantId: entry.variant.id, variantLabel: entry.variant.label, quantity: take, selectedBy: 'admin' });
    remaining -= take;
  }
  return { assignments, shortfall: remaining };
}

export type AssignmentIssue =
  | { kind: 'sum_mismatch'; expected: number; actual: number }
  | { kind: 'over_available'; variantId: string; available: number; requested: number }
  | { kind: 'unknown_variant'; variantId: string }
  | { kind: 'invalid_quantity'; variantId: string };

/** Checks one item's assignment before handing it to confirmOrder. Empty list means valid. */
export function validateAssignment(
  quantity: number,
  product: Product,
  assignments: VariantAssignment[],
): AssignmentIssue[] {
  const issues: AssignmentIssue[] = [];
  const variants = new Map(product.variants.map((v) => [v.id, v]));
  let actual = 0;
  for (const a of assignments) {
    const variant = variants.get(a.variantId);
    if (!variant) {
      issues.push({ kind: 'unknown_variant', variantId: a.variantId });
      continue;
    }
    if (!Number.isInteger(a.quantity) || a.quantity < 0) {
      issues.push({ kind: 'invalid_quantity', variantId: a.variantId });
      continue;
    }
    actual += a.quantity;
    const available = availableStock(variant);
    if (a.quantity > available) {
      issues.push({ kind: 'over_available', variantId: a.variantId, available, requested: a.quantity });
    }
  }
  if (actual !== quantity) issues.unshift({ kind: 'sum_mismatch', expected: quantity, actual });
  return issues;
}

/** Drops empty rows so only real assignments reach the domain. */
export function normalizeAssignments(assignments: VariantAssignment[]): VariantAssignment[] {
  return assignments.filter((a) => a.quantity !== 0).map((a) => ({ ...a }));
}

function variantLabelOf(products: Product[], variantId: string): { product?: Product; variant?: Variant } {
  for (const product of products) {
    const variant = product.variants.find((v) => v.id === variantId);
    if (variant) return { product, variant };
  }
  return {};
}

export function describeAssignmentIssue(issue: AssignmentIssue, product: Product): string {
  switch (issue.kind) {
    case 'sum_mismatch':
      return `Repartí ${issue.expected} ${issue.expected === 1 ? 'unidad' : 'unidades'} de ${product.name}: ahora van ${issue.actual}.`;
    case 'over_available': {
      const label = product.variants.find((v) => v.id === issue.variantId)?.label ?? issue.variantId;
      return `${product.name} ${label}: pediste ${issue.requested} y hay ${issue.available} disponibles.`;
    }
    case 'unknown_variant':
      return `${product.name}: la variante elegida ya no existe.`;
    case 'invalid_quantity':
      return `${product.name}: la cantidad tiene que ser un número entero.`;
  }
}

/** Spanish text for a failed confirm/advance/cancel. */
export function describeOrderError(error: OrderError, detail: string | undefined, products: Product[]): string {
  switch (error) {
    case 'invalid_status':
      return 'El pedido ya cambió de estado. Actualizá la lista y revisá cómo quedó.';
    case 'missing_assignment': {
      const name = products.find((p) => p.id === detail)?.name ?? 'un producto';
      return `Falta repartir las unidades de ${name} entre sus variantes.`;
    }
    case 'unknown_variant':
      return 'Una de las variantes elegidas ya no existe. Volvé a armar el reparto.';
    case 'insufficient_stock': {
      const { product, variant } = variantLabelOf(products, detail ?? '');
      if (!product || !variant) return 'No alcanza el stock disponible para confirmar este pedido.';
      return `No alcanza el stock de ${product.name} (${variant.label}): hay ${availableStock(variant)} disponibles. Elegí otra variante o ajustá el stock.`;
    }
  }
}

/* -------------------------------------------------------- stock adjustment */

export type StockAdjustment = { mode: 'delta'; amount: number } | { mode: 'set'; value: number };

export type StockAdjustError = 'unknown_variant' | 'reason_required' | 'invalid_amount' | 'no_change' | 'below_reserved';

export type AdjustResult =
  | { ok: true; products: Product[]; movement: StockMovement }
  | { ok: false; error: StockAdjustError };

export interface AdjustMeta {
  /** Why the number changed. Required, shown in the history. */
  note: string;
  reason?: Extract<StockMovementReason, 'adjust' | 'load'>;
  now: string;
  id: string;
}

/** Changes physical stock of one variant and builds the movement that records it. */
export function adjustStock(
  products: Product[],
  variantId: string,
  adjustment: StockAdjustment,
  meta: AdjustMeta,
): AdjustResult {
  const next = products.map((p) => ({ ...p, variants: p.variants.map((v) => ({ ...v })) }));
  const variant = next.flatMap((p) => p.variants).find((v) => v.id === variantId);
  if (!variant) return { ok: false, error: 'unknown_variant' };
  const note = meta.note.trim();
  if (!note) return { ok: false, error: 'reason_required' };

  const target = adjustment.mode === 'set' ? adjustment.value : variant.stock + adjustment.amount;
  const value = adjustment.mode === 'set' ? adjustment.value : adjustment.amount;
  if (!Number.isInteger(value) || !Number.isInteger(target) || target < 0) {
    return { ok: false, error: 'invalid_amount' };
  }
  const delta = target - variant.stock;
  if (delta === 0) return { ok: false, error: 'no_change' };
  if (target < variant.reserved) return { ok: false, error: 'below_reserved' };

  variant.stock = target;
  return {
    ok: true,
    products: next,
    movement: {
      id: meta.id,
      variantId,
      reason: meta.reason ?? 'adjust',
      stockDelta: delta,
      reservedDelta: 0,
      timestamp: meta.now,
      note,
    },
  };
}

export function describeAdjustError(error: StockAdjustError): string {
  switch (error) {
    case 'unknown_variant':
      return 'Esa variante ya no existe.';
    case 'reason_required':
      return 'Escribí el motivo del cambio, queda en el historial.';
    case 'invalid_amount':
      return 'Ingresá un número entero, sin decimales y sin dejar el stock en negativo.';
    case 'no_change':
      return 'Ese valor es el mismo que ya hay: no hay nada para cambiar.';
    case 'below_reserved':
      return 'No podés dejar el stock por debajo de lo reservado para pedidos confirmados.';
  }
}

/* ----------------------------------------------------------------- history */

export const MOVEMENT_REASON_LABEL: Record<StockMovementReason, string> = {
  reserve: 'Reserva',
  release: 'Liberación',
  deliver: 'Entrega',
  load: 'Ingreso',
  adjust: 'Ajuste',
};

export interface MovementRow {
  id: string;
  timestamp: string;
  productName: string;
  variantLabel: string;
  reasonLabel: string;
  stockDelta: number;
  reservedDelta: number;
  orderCode?: string;
  note?: string;
}

/** History view model: names resolved, newest first. */
export function movementRows(movements: StockMovement[], products: Product[], orders: Order[]): MovementRow[] {
  const codes = new Map(orders.map((o) => [o.id, o.code]));
  return [...movements]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .map((m) => {
      const { product, variant } = variantLabelOf(products, m.variantId);
      return {
        id: m.id,
        timestamp: m.timestamp,
        productName: product?.name ?? 'Variante eliminada',
        variantLabel: variant?.label ?? m.variantId,
        reasonLabel: MOVEMENT_REASON_LABEL[m.reason],
        stockDelta: m.stockDelta,
        reservedDelta: m.reservedDelta,
        orderCode: m.orderId ? codes.get(m.orderId) : undefined,
        note: m.note,
      };
    });
}

/** "hace 5 min" style time for lists. After a week it falls back to d/M/yyyy. */
export function relativeTime(iso: string, now: Date): string {
  const then = new Date(iso);
  const seconds = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 1000));
  if (seconds < 60) return 'hace un momento';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 8) return `hace ${days} ${days === 1 ? 'día' : 'días'}`;
  return `${then.getDate()}/${then.getMonth() + 1}/${then.getFullYear()}`;
}

/* -------------------------------------------------------------------- ids */

export function slugify(text: string): string {
  const slug = normalizeText(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'item';
}

/** `base`, or `base-2`, `base-3`... when taken. */
export function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/* ---------------------------------------------------------- catalog forms */

/** Largest accepted data URL for an uploaded photo (about 90 KB of image). */
export const PHOTO_MAX_CHARS = 120_000;

/** Returns a Spanish error, or undefined when the photo reference is fine. */
export function validatePhotoRef(value: string): string | undefined {
  const photo = value.trim();
  if (!photo) return undefined;
  if (photo.startsWith('data:image/')) {
    return photo.length > PHOTO_MAX_CHARS ? 'La foto pesa demasiado para guardarla en este dispositivo. Usá una más chica.' : undefined;
  }
  if (photo.startsWith('/') && !photo.startsWith('//')) return undefined;
  if (/^https:\/\//i.test(photo)) return undefined;
  return 'Usá una ruta del sitio (/img/foto.jpg), un link https o subí un archivo.';
}

export type CatalogErrors = Record<string, string>;
export type CatalogValidation = { ok: true } | { ok: false; errors: CatalogErrors };

/** Whole non-negative number from text, or NaN. */
export function parseWhole(text: string): number {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

export interface VariantFormValues {
  /** Present for variants that already exist. Their stock is changed from Stock, not here. */
  id?: string;
  label: string;
  stock: string;
  photo: string;
}

export interface ProductFormValues {
  name: string;
  price: string;
  description: string;
  active: boolean;
  photo: string;
  variants: VariantFormValues[];
}

export function validateProductForm(values: ProductFormValues): CatalogValidation {
  const errors: CatalogErrors = {};
  if (!values.name.trim()) errors.name = 'Poné un nombre para el producto.';
  if (!(parseWhole(values.price) >= 1)) errors.price = 'Ingresá un precio en pesos, mayor a cero y sin decimales.';
  const photoError = validatePhotoRef(values.photo);
  if (photoError) errors.photo = photoError;
  if (values.variants.length === 0) errors.variants = 'Agregá al menos una variante.';

  const seen = new Set<string>();
  values.variants.forEach((variant, i) => {
    const label = normalizeText(variant.label);
    if (!label) errors[`variants.${i}.label`] = 'Poné el nombre de la variante (por ejemplo, Coco).';
    else if (seen.has(label)) errors[`variants.${i}.label`] = 'Esa variante ya está en la lista.';
    seen.add(label);

    if (!variant.id && Number.isNaN(parseWhole(variant.stock))) {
      errors[`variants.${i}.stock`] = 'Ingresá el stock inicial como número entero (puede ser 0).';
    }
    const photo = validatePhotoRef(variant.photo);
    if (photo) errors[`variants.${i}.photo`] = photo;
  });
  return Object.keys(errors).length === 0 ? { ok: true } : { ok: false, errors };
}

export interface BuiltProduct {
  product: Product;
  /** Initial stock of new variants, to record as "load" movements. */
  loaded: { variantId: string; quantity: number }[];
}

/**
 * Turns a validated form into a Product. Existing variants keep their stock and
 * reserved units; new ones start with the stock typed in the form.
 * `takenIds` holds every product and variant id already in use.
 */
export function buildProduct(values: ProductFormValues, existing: Product | undefined, takenIds: Set<string>): BuiltProduct {
  const taken = new Set(takenIds);
  const productId = existing?.id ?? uniqueId(slugify(values.name), taken);
  taken.add(productId);

  const previous = new Map((existing?.variants ?? []).map((v) => [v.id, v]));
  const loaded: BuiltProduct['loaded'] = [];
  const variants: Variant[] = values.variants.map((form) => {
    const old = form.id ? previous.get(form.id) : undefined;
    const photo = form.photo.trim() || undefined;
    if (old) return { ...old, label: form.label.trim(), photo };
    const id = uniqueId(`${productId}-${slugify(form.label)}`, taken);
    taken.add(id);
    const stock = parseWhole(form.stock);
    if (stock > 0) loaded.push({ variantId: id, quantity: stock });
    return { id, productId, label: form.label.trim(), photo, stock, reserved: 0 };
  });

  const product: Product = {
    ...(existing ?? { id: productId }),
    id: productId,
    name: values.name.trim(),
    price: parseWhole(values.price),
    description: values.description.trim() || undefined,
    active: values.active,
    photo: values.photo.trim() || undefined,
    variants,
  };
  return { product, loaded };
}

export const KIT_SIZES = ['Mini', 'Medio', 'Premium'];

export interface KitItemFormValues {
  productId: string;
  quantity: string;
}

export interface KitFormValues {
  name: string;
  size: string;
  price: string;
  active: boolean;
  season: string;
  description: string;
  /** Optional kit image URL (`/api/images/<key>`). */
  photo?: string;
  items: KitItemFormValues[];
}

export function validateKitForm(values: KitFormValues, products: Product[]): CatalogValidation {
  const errors: CatalogErrors = {};
  const photoError = validatePhotoRef(values.photo ?? '');
  if (photoError) errors.photo = photoError;
  if (!values.name.trim()) errors.name = 'Poné un nombre para el kit.';
  if (!KIT_SIZES.includes(values.size)) errors.size = 'Elegí un tamaño: Mini, Medio o Premium.';
  if (!(parseWhole(values.price) >= 1)) errors.price = 'Ingresá un precio en pesos, mayor a cero y sin decimales.';
  if (values.items.length === 0) errors.items = 'Agregá al menos un producto a la receta.';

  const known = new Set(products.map((p) => p.id));
  const used = new Set<string>();
  values.items.forEach((item, i) => {
    if (!known.has(item.productId)) errors[`items.${i}.productId`] = 'Elegí un producto de la lista.';
    else if (used.has(item.productId)) errors[`items.${i}.productId`] = 'Ese producto ya está en la receta.';
    used.add(item.productId);
    if (!(parseWhole(item.quantity) >= 1)) errors[`items.${i}.quantity`] = 'La cantidad tiene que ser un entero desde 1.';
  });
  return Object.keys(errors).length === 0 ? { ok: true } : { ok: false, errors };
}

export function buildKit(
  values: KitFormValues,
  existing: KitTemplate | undefined,
  takenIds: Set<string>,
): { kit: KitTemplate; items: KitTemplateItem[] } {
  const id = existing?.id ?? uniqueId(slugify(values.name), takenIds);
  const kit: KitTemplate = {
    ...(existing ?? {}),
    id,
    name: values.name.trim(),
    size: values.size,
    price: parseWhole(values.price),
    active: values.active,
    season: values.season.trim() || undefined,
    description: values.description.trim() || undefined,
    photo: values.photo === undefined ? existing?.photo : values.photo.trim() || undefined,
  };
  const items = values.items.map((item) => ({
    kitId: id,
    productId: item.productId,
    quantity: parseWhole(item.quantity),
  }));
  return { kit, items };
}

export function emptyProductForm(): ProductFormValues {
  return { name: '', description: '', price: '', active: true, photo: '', variants: [{ label: '', stock: '0', photo: '' }] };
}

export function productToForm(product: Product): ProductFormValues {
  return {
    name: product.name,
    price: String(product.price),
    description: product.description ?? '',
    active: product.active,
    photo: product.photo ?? '',
    variants: product.variants.map((v) => ({
      id: v.id,
      label: v.label,
      stock: String(v.stock),
      photo: v.photo ?? '',
    })),
  };
}

export function emptyKitForm(): KitFormValues {
  return { name: '', size: 'Mini', price: '', active: true, season: '', description: '', photo: '', items: [] };
}

export function kitToForm(kit: KitTemplate, recipe: KitTemplateItem[]): KitFormValues {
  return {
    name: kit.name,
    size: kit.size,
    price: String(kit.price),
    active: kit.active,
    season: kit.season ?? '',
    description: kit.description ?? '',
    ...(kit.photo ? { photo: kit.photo } : {}),
    items: recipe
      .filter((r) => r.kitId === kit.id)
      .map((r) => ({ productId: r.productId, quantity: String(r.quantity) })),
  };
}
