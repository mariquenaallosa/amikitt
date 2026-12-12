import type { Env } from '../../_lib/env';
import { consumeCheckoutAttempt, hashClientIp, releaseCheckoutAttempt } from '../../_lib/db/checkoutAttempts';
import { createOrder, orderExistsForKey, type CheckoutErrorCode, type CheckoutInput } from '../../_lib/db/orders';
import { assertSameOrigin, jsonError, jsonOk } from '../../_lib/http';
import { validateOrderForm } from '../../../src/domain/checkout';
import type { KitBoxInput } from '../../../src/domain/orders';

const STATUS: Record<CheckoutErrorCode, number> = {
  unknown_product: 400,
  unknown_kit: 400,
  unknown_variant: 400,
  variant_required: 400,
  invalid_dedication: 400,
  insufficient_stock: 409,
  maintenance: 503,
};

const KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_LINES = 50;
const MAX_QUANTITY = 99;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function parseCheckout(body: unknown): CheckoutInput | null {
  const raw = (body ?? {}) as Record<string, unknown>;
  if (typeof raw.idempotencyKey !== 'string' || !KEY_PATTERN.test(raw.idempotencyKey)) return null;
  const source = raw.source as Record<string, unknown> | undefined;
  const lines = Array.isArray(raw.lines) ? raw.lines as Record<string, unknown>[] : null;
  if (!source || !lines || lines.length > MAX_LINES) return null;
  const parsedLines: CheckoutInput['lines'] = [];
  for (const line of lines) {
    const quantity = line?.quantity;
    if (typeof line?.productId !== 'string' || !line.productId || !Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY) return null;
    if (line.variantId !== undefined && (typeof line.variantId !== 'string' || !line.variantId)) return null;
    parsedLines.push({ productId: line.productId, quantity: quantity as number, variantId: line.variantId as string | undefined });
  }
  const customer = (raw.customer ?? {}) as Record<string, unknown>;
  const validation = validateOrderForm({
    customerName: text(customer.customerName), fulfillment: text(customer.fulfillment) as never, address: text(customer.address),
    dedication: text(customer.dedication), paymentMethod: text(customer.paymentMethod) as never,
  });
  if (!validation.ok) return null;
  if (source.type === 'kit') {
    if (typeof source.kitId !== 'string' || !source.kitId) return null;
    return { idempotencyKey: raw.idempotencyKey, source: { type: 'kit', kitId: source.kitId }, lines: parsedLines, customer: validation.value };
  }
  if (source.type === 'kits' || source.type === 'mixed') {
    const boxes = Array.isArray(source.boxes) ? (source.boxes as Record<string, unknown>[]) : null;
    if (!boxes || boxes.length === 0 || boxes.length > MAX_LINES) return null;
    if (source.type === 'mixed' && parsedLines.length === 0) return null;
    if (source.dedication !== undefined && typeof source.dedication !== 'string') return null;
    const parsedBoxes: KitBoxInput[] = [];
    for (const box of boxes) {
      if (typeof box?.kitId !== 'string' || !box.kitId) return null;
      if (box.dedication !== undefined && typeof box.dedication !== 'string') return null;
      parsedBoxes.push({ kitId: box.kitId, ...(typeof box.dedication === 'string' && box.dedication.trim() ? { dedication: box.dedication } : {}) });
    }
    const mixedDedication = source.type === 'mixed' && typeof source.dedication === 'string' && source.dedication.trim() ? source.dedication : undefined;
    return {
      idempotencyKey: raw.idempotencyKey,
      source: source.type === 'mixed' ? { type: 'mixed', boxes: parsedBoxes, dedication: mixedDedication } : { type: 'kits', boxes: parsedBoxes },
      lines: parsedLines,
      customer: validation.value,
    };
  }
  if (source.type === 'custom' && parsedLines.length > 0) return { idempotencyKey: raw.idempotencyKey, source: { type: 'custom' }, lines: parsedLines, customer: validation.value };
  return null;
}

/** Gives a consumed slot back; a failure here must never hide the real response, so it is only logged. */
async function releaseQuietly(db: Env['DB'], consumed: { ipHash: string; now: Date } | null): Promise<void> {
  if (!consumed) return;
  try {
    await releaseCheckoutAttempt(db, consumed.ipHash, consumed.now);
  } catch (error) {
    console.error('checkout_release_failed', error instanceof Error ? error.message : 'unknown');
  }
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const body = await request.json().catch(() => null);
    const input = parseCheckout(body);
    if (!input) return jsonError(400, 'invalid_order');
    // Rate limit design: a retry of an order that already exists is looked up first and never touches the
    // limiter, so it still works from a blocked IP. Only a request for a NEW order consumes a slot, and the
    // slot is given back unless that order was really created (replay race, stock, maintenance, error).
    // The limiter is an anti-bot control, not part of taking an order: if its own storage fails (missing
    // table before the migration, a D1 error) the order goes through unprotected and the failure is logged.
    let consumed: { ipHash: string; now: Date } | null = null;
    try {
      if (!(await orderExistsForKey(env.DB, input.idempotencyKey))) {
        const ipHash = await hashClientIp(request);
        const now = new Date();
        const attempt = await consumeCheckoutAttempt(env.DB, ipHash, now);
        if (!attempt.allowed) {
          return jsonOk(
            { error: 'too_many_orders', retryAfterSeconds: attempt.retryAfterSeconds },
            { status: 429, headers: { 'Retry-After': String(attempt.retryAfterSeconds), 'Cache-Control': 'no-store' } },
          );
        }
        consumed = { ipHash, now };
      }
    } catch (error) {
      console.error('checkout_limiter_failed', error instanceof Error ? error.message : 'unknown');
    }
    let result;
    try {
      result = await createOrder(env.DB, input);
    } catch (error) {
      await releaseQuietly(env.DB, consumed);
      throw error;
    }
    if (!result.ok || result.replayed) await releaseQuietly(env.DB, consumed);
    if (!result.ok) return jsonError(STATUS[result.code], result.code);
    return jsonOk(
      { order: result.order, confirmationToken: result.confirmationToken, replayed: result.replayed },
      { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('checkout_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
