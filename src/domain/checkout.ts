import { availableStock, productAvailable } from './availability';
import type { CustomKitLine } from './pricing';
import type { CustomerInput } from './orders';
import type { KitTemplateItem, Product } from './types';

/** Longest dedication the customer can write (after trimming). */
export const DEDICATION_MAX = 160;
const NAME_MAX = 80;
const ADDRESS_MAX = 160;

/** Demo-level rate guard: minimum time between two submit attempts. */
export const MIN_SUBMIT_GAP_MS = 2000;

export type FormField = 'customerName' | 'fulfillment' | 'address' | 'dedication' | 'paymentMethod';

/** Raw values as they come out of the form controls. */
export interface OrderFormValues {
  customerName: string;
  fulfillment: string;
  address: string;
  dedication: string;
  paymentMethod: string;
}

export type FormErrors = Partial<Record<FormField, string>>;

export type FormValidation =
  | { ok: true; value: CustomerInput }
  | { ok: false; errors: FormErrors };

/**
 * Validates the five order fields. Messages are customer-facing (es-AR) and say
 * both the problem and what to do. Errors come back in the order of the form.
 */
export function validateOrderForm(values: OrderFormValues): FormValidation {
  const errors: FormErrors = {};

  const name = values.customerName.trim();
  if (!name) errors.customerName = 'Escribí tu nombre para que sepamos a quién entregar el kit.';
  else if (name.length > NAME_MAX) errors.customerName = `El nombre es muy largo. Usá hasta ${NAME_MAX} caracteres.`;

  const fulfillment = values.fulfillment;
  if (fulfillment !== 'pickup' && fulfillment !== 'delivery') {
    errors.fulfillment = 'Elegí si retirás o preferís envío a domicilio.';
  }

  const address = values.address.trim();
  if (fulfillment === 'delivery') {
    if (!address) errors.address = 'Escribí la dirección de entrega en Posadas.';
    else if (address.length > ADDRESS_MAX) errors.address = `La dirección es muy larga. Usá hasta ${ADDRESS_MAX} caracteres.`;
  }

  const dedication = values.dedication.replace(/\r\n?/g, '\n').trim();
  if (dedication.length > DEDICATION_MAX) {
    errors.dedication = `La dedicatoria puede tener hasta ${DEDICATION_MAX} caracteres. Acortala un poco.`;
  }

  const payment = values.paymentMethod;
  if (payment !== 'transfer' && payment !== 'cash') {
    errors.paymentMethod = 'Elegí cómo vas a pagar: transferencia o efectivo.';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      customerName: name,
      fulfillment: fulfillment as CustomerInput['fulfillment'],
      address: fulfillment === 'delivery' ? address : undefined,
      dedication: dedication || undefined,
      paymentMethod: payment as CustomerInput['paymentMethod'],
    },
  };
}

export type SubmitGuard =
  | { allowed: true }
  | { allowed: false; reason: 'honeypot' }
  | { allowed: false; reason: 'too_fast'; retryInMs: number };

/**
 * Demo-level anti-spam: a hidden field only bots fill in, and a minimum gap
 * between attempts. A real deployment needs server-side checks as well.
 */
export function guardSubmit(input: { honeypot: string; lastAttemptAt: number | null; now: number }): SubmitGuard {
  if (input.honeypot.trim() !== '') return { allowed: false, reason: 'honeypot' };
  if (input.lastAttemptAt !== null) {
    const elapsed = input.now - input.lastAttemptAt;
    if (elapsed < MIN_SUBMIT_GAP_MS) {
      return { allowed: false, reason: 'too_fast', retryInMs: MIN_SUBMIT_GAP_MS - elapsed };
    }
  }
  return { allowed: true };
}

/**
 * Merges duplicated lines and drops invalid quantities, keeping first-seen order. A line is a product
 * plus the variant the customer chose, so 3 lavender and 2 aloe of one product stay two lines.
 */
export function aggregateLines(lines: CustomKitLine[]): CustomKitLine[] {
  const merged = new Map<string, CustomKitLine>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) continue;
    const key = `${line.productId}\u0000${line.variantId ?? ''}`;
    const current = merged.get(key);
    merged.set(key, {
      productId: line.productId,
      quantity: (current?.quantity ?? 0) + line.quantity,
      ...(line.variantId ? { variantId: line.variantId } : {}),
    });
  }
  return [...merged.values()];
}

export interface Shortage {
  productId: string;
  name: string;
  required: number;
  available: number;
}

/**
 * What the current catalog can no longer cover. Used both when the page opens and again right before
 * the order is saved, because stock moves meanwhile. A chosen variant is checked against its own stock;
 * otherwise the product's total is.
 */
export function findShortages(lines: CustomKitLine[], products: Product[]): Shortage[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const perProduct = new Map<string, CustomKitLine[]>();
  for (const line of aggregateLines(lines)) {
    perProduct.set(line.productId, [...(perProduct.get(line.productId) ?? []), line]);
  }
  const shortages: Shortage[] = [];
  for (const [productId, productLines] of perProduct) {
    const product = byId.get(productId);
    const active = product !== undefined && product.active;
    const name = product?.name ?? 'Un producto';
    const short: Shortage[] = [];
    for (const { quantity, variantId } of productLines) {
      if (!variantId) continue;
      const variant = active ? product.variants.find((candidate) => candidate.id === variantId) : undefined;
      const available = variant ? availableStock(variant) : 0;
      if (available < quantity) short.push({ productId, name: variant ? `${name} (${variant.label})` : name, required: quantity, available });
    }
    if (short.length > 0) {
      shortages.push(...short);
      continue;
    }
    const required = productLines.reduce((sum, line) => sum + line.quantity, 0);
    const available = active ? productAvailable(product) : 0;
    if (available < required) shortages.push({ productId, name, required, available });
  }
  return shortages;
}

/** Customer-facing list of what is short, or '' when nothing is. */
export interface CartStockInput {
  boxes: { kitId: string }[];
  kitItems: KitTemplateItem[];
  customLines: CustomKitLine[];
  products: Product[];
}

/** Consolidated product demand: every predefined box recipe plus the personalized box lines. */
export function expandedCartLines(input: CartStockInput): CustomKitLine[] {
  const expanded: CustomKitLine[] = [];
  for (const box of input.boxes) {
    for (const item of input.kitItems.filter((candidate) => candidate.kitId === box.kitId)) {
      expanded.push({ productId: item.productId, quantity: item.quantity });
    }
  }
  return aggregateLines([...expanded, ...input.customLines]);
}

export function cartShortages(input: CartStockInput): Shortage[] {
  return findShortages(expandedCartLines(input), input.products);
}

/** True only if adding one more box of `kitId` still fits the consolidated stock. */
export function canAddKitBox(kitId: string, input: CartStockInput): boolean {
  if (!kitId || !input.kitItems.some((item) => item.kitId === kitId)) return false;
  return cartShortages({ ...input, boxes: [...input.boxes, { kitId }] }).length === 0;
}

export function describeShortages(shortages: Shortage[]): string {
  return shortages
    .map((s) => (s.available === 0 ? `${s.name} (sin stock)` : `${s.name} (pedís ${s.required}, quedan ${s.available})`))
    .join('; ');
}
