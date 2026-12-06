import type { Env } from '../../_lib/env';
import { createOrder, type CheckoutErrorCode, type CheckoutInput } from '../../_lib/db/orders';
import { assertSameOrigin, jsonError, jsonOk } from '../../_lib/http';
import { validateOrderForm } from '../../../src/domain/checkout';

const STATUS: Record<CheckoutErrorCode, number> = {
  unknown_product: 400,
  unknown_kit: 400,
  unknown_variant: 400,
  variant_required: 400,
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
  if (source.type === 'custom' && parsedLines.length > 0) return { idempotencyKey: raw.idempotencyKey, source: { type: 'custom' }, lines: parsedLines, customer: validation.value };
  return null;
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const body = await request.json().catch(() => null);
    const input = parseCheckout(body);
    if (!input) return jsonError(400, 'invalid_order');
    const result = await createOrder(env.DB, input);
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
