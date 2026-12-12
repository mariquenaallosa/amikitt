import { aggregateLines, findShortages } from '../domain';
import type { CheckoutSource, CustomKitLine, CustomerInput, Order, Shortage } from '../domain';
import { ApiError } from './api';
import { submitCheckout } from './apiRepository';
import { clearCart } from './cart';
import { clearDraft, getDraft } from './draft';
import type { Repository, StorageLike } from './repository';

export type OrderSource = CheckoutSource;

export type PlaceOrderResult =
  | { ok: true; order: Order; confirmationToken: string | null; replayed: boolean }
  | { ok: false; reason: 'kit_not_found' | 'empty_draft' | 'maintenance' }
  | { ok: false; reason: 'shortage'; shortages: Shortage[] };

export interface PlaceOrderParams {
  repo: Repository;
  storage: StorageLike | null;
  source: OrderSource;
  input: CustomerInput;
  /** API base; the production site always uses `/api`. */
  apiBase?: string;
}

/**
 * Customer-facing text for the `too_many_orders` (HTTP 429) checkout error. `details` is the parsed
 * response body of the ApiError; the wait is rounded up to whole minutes when the server sent one.
 */
export function tooManyOrdersMessage(details: unknown): string {
  const seconds = (details as { retryAfterSeconds?: unknown } | null | undefined)?.retryAfterSeconds;
  const base = 'Hiciste muchos pedidos en poco tiempo. Probá de nuevo en';
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return `${base} unos minutos.`;
  const minutes = Math.ceil(seconds / 60);
  return `${base} ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
}

/** Normalizes what a customer typed or a link carried: trimmed and upper-case. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

export const CHECKOUT_KEY = 'amikit:v1:checkout-key';

/** One key per checkout attempt, kept across retries so a lost response never creates a second order. */
export function checkoutKey(storage: StorageLike | null): string {
  try {
    const saved = storage?.getItem(CHECKOUT_KEY);
    if (saved) return saved;
  } catch {
    // Storage blocked: fall through to a fresh key.
  }
  const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `checkout-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    storage?.setItem(CHECKOUT_KEY, key);
  } catch {
    // The key still works for this attempt.
  }
  return key;
}

function forgetCheckoutKey(storage: StorageLike | null): void {
  try {
    storage?.removeItem(CHECKOUT_KEY);
  } catch {
    // Nothing to clean up if storage is blocked.
  }
}

/** Draft lines merged per product and variant, so a product split across variants stays split. */
function draftLines(storage: StorageLike | null): CustomKitLine[] {
  return aggregateLines(getDraft(storage)?.lines ?? []);
}

/**
 * Sends the order to the server, which re-checks stock and reserves it atomically. There is no local
 * fallback: unexpected failures are thrown as ApiError so the page can say what went wrong.
 * A custom order also clears the draft; a pre-designed kit leaves it alone.
 */
export async function placeOrder(params: PlaceOrderParams): Promise<PlaceOrderResult> {
  const { repo, storage, source, input, apiBase = '/api' } = params;

  let lines: CustomKitLine[];
  let shortageLines: CustomKitLine[] | null = null;
  if (source.type === 'kit') {
    const kit = await repo.getKit(source.kitId);
    if (!kit || !kit.active) return { ok: false, reason: 'kit_not_found' };
    lines = (await repo.listKitItems(kit.id)).map((item) => ({ productId: item.productId, quantity: item.quantity }));
  } else if (source.type === 'kits' || source.type === 'mixed') {
    if (source.boxes.length === 0) return { ok: false, reason: 'kit_not_found' };
    const expanded: CustomKitLine[] = [];
    for (const box of source.boxes) {
      const kit = await repo.getKit(box.kitId);
      if (!kit || !kit.active) return { ok: false, reason: 'kit_not_found' };
      for (const item of await repo.listKitItems(kit.id)) expanded.push({ productId: item.productId, quantity: item.quantity });
    }
    if (source.type === 'mixed') {
      const customLines = draftLines(storage);
      if (customLines.length === 0) return { ok: false, reason: 'empty_draft' };
      // The API contract sends only the personalized lines; predefined recipes
      // are re-expanded server-side. Keep the consolidated demand for shortage errors.
      lines = customLines;
      shortageLines = aggregateLines([...expanded, ...customLines]);
    } else {
      lines = aggregateLines(expanded);
    }
  } else {
    lines = draftLines(storage);
    if (lines.length === 0) return { ok: false, reason: 'empty_draft' };
  }

  let created;
  try {
    created = await submitCheckout(apiBase, { idempotencyKey: checkoutKey(storage), source, lines, customer: input });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === 'maintenance') return { ok: false, reason: 'maintenance' };
    if (error.code === 'unknown_kit') return { ok: false, reason: 'kit_not_found' };
    if (error.code === 'unknown_product') return { ok: false, reason: 'empty_draft' };
    if (error.code === 'insufficient_stock') {
      const shortages = findShortages(shortageLines ?? lines, await repo.listProducts());
      if (shortages.length > 0) return { ok: false, reason: 'shortage', shortages };
    }
    throw error;
  }

  // The order exists now: the next checkout starts with a fresh key and a custom box is emptied.
  forgetCheckoutKey(storage);
  if (source.type === 'custom') clearDraft(storage);
  if (source.type === 'kits' || source.type === 'mixed') clearCart(storage);
  if (source.type === 'mixed') clearDraft(storage);
  return { ok: true, order: created.order, confirmationToken: created.confirmationToken, replayed: created.replayed };
}

/** Prefix of the per-order flag that remembers WhatsApp was already opened for it. */
export const WA_OPENED_PREFIX = 'amikit:v1:wa-opened:';

/**
 * True the first time it is asked for a given order code. The confirmation page
 * opens WhatsApp by itself only once, so a reload or the back button never
 * throws the customer into the chat again. Without storage we cannot remember,
 * so we do not auto-open at all (the button is still there).
 */
export function shouldAutoOpenWhatsApp(storage: StorageLike | null, code: string): boolean {
  if (!storage) return false;
  const key = WA_OPENED_PREFIX + normalizeCode(code);
  try {
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, '1');
    return true;
  } catch {
    return false;
  }
}
