import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createOrder, type CheckoutInput } from '../../functions/_lib/db/orders';
import { onRequestPost as postOrder } from '../../functions/api/orders/index';
import { onRequestGet as getConfirmation } from '../../functions/api/orders/confirmation';
import { buildOrderDraft } from '../../src/domain/orders';
import { resetDb } from './setup';

const TS = '2026-12-04T00:00:00Z';
const CUSTOMER = { customerName: 'Lucía', fulfillment: 'pickup' as const, paymentMethod: 'cash' as const };

beforeEach(resetDb);

async function seedCatalogForCheckout(options: { stock?: number } = {}): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (id, name, price, active, created_at, updated_at) VALUES ('p1', 'Crema', 1000, 1, '${TS}', '${TS}')`),
    env.DB.prepare(`INSERT INTO products (id, name, price, active, created_at, updated_at) VALUES ('p2', 'Oculto', 500, 0, '${TS}', '${TS}')`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v1', 'p1', 'Coco', ?, 0, 1, 0)`).bind(options.stock ?? 2),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v2', 'p1', 'Menta', 2, 0, 1, 1)`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v3', 'p2', 'Inactivo', 5, 0, 1, 0)`),
    env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, created_at, updated_at) VALUES ('k1', 'Mini', 'Mini', 4000, 1, '${TS}', '${TS}')`),
    env.DB.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('k1', 'p1', 3)`),
  ]);
}

function checkoutInput(options: { idempotencyKey: string; quantity: number; variantId?: string | null }): CheckoutInput {
  const variantId = options.variantId === null ? undefined : options.variantId ?? 'v1';
  return {
    idempotencyKey: options.idempotencyKey,
    source: { type: 'custom' },
    lines: [{ productId: 'p1', quantity: options.quantity, variantId }],
    customer: CUSTOMER,
  };
}

const stockOf = (id: string) => env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = ?`).bind(id).first();

describe('createOrder', () => {
  it('creates one order and reserves variants atomically', async () => {
    await seedCatalogForCheckout();
    const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'checkout-1', quantity: 1 }));
    expect(created).toMatchObject({ ok: true, replayed: false });
    if (!created.ok) throw new Error('expected success');
    expect(created.confirmationToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(created.order).toMatchObject({ status: 'Pending', kind: 'custom', total: 1000, customerName: 'Lucía' });
    expect(created.order.code).toMatch(/^AK-[A-Z0-9]{4}$/);
    expect(new Date(created.order.expiresAt).getTime() - new Date(created.order.createdAt).getTime()).toBe(24 * 60 * 60 * 1000);
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 1 });
    expect((await env.DB.prepare(`SELECT reason, stock_delta, reserved_delta, order_id FROM stock_movements`).all()).results).toEqual([
      { reason: 'reserve', stock_delta: 0, reserved_delta: 1, order_id: created.order.id },
    ]);
    expect((await env.DB.prepare(`SELECT variant_id, variant_label, quantity, selected_by FROM order_item_assignments`).all()).results).toEqual([
      { variant_id: 'v1', variant_label: 'Coco', quantity: 1, selected_by: 'customer' },
    ]);
  });

  it('returns the existing order for a retried idempotency key without a second token', async () => {
    await seedCatalogForCheckout();
    const input = checkoutInput({ idempotencyKey: 'checkout-retry', quantity: 1 });
    const first = await createOrder(env.DB, input);
    const second = await createOrder(env.DB, input);
    expect(first.ok && second.ok && first.order.id === second.order.id).toBe(true);
    expect(second).toMatchObject({ ok: true, replayed: true, confirmationToken: null });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>())?.n).toBe(1);
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 1 });
    expect(second.ok && second.order.items).toHaveLength(1);
  });

  it('allows only one of two competing checkouts for the last unit', async () => {
    await seedCatalogForCheckout({ stock: 1 });
    const results = await Promise.all([
      createOrder(env.DB, checkoutInput({ idempotencyKey: 'race-a', quantity: 1 })),
      createOrder(env.DB, checkoutInput({ idempotencyKey: 'race-b', quantity: 1 })),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.code === 'insufficient_stock')).toHaveLength(1);
    expect(await stockOf('v1')).toEqual({ stock: 1, reserved: 1 });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>())?.n).toBe(1);
  });

  it('turns a sold-out variant into insufficient_stock, not unknown_product', async () => {
    await seedCatalogForCheckout({ stock: 0 });
    expect(await createOrder(env.DB, checkoutInput({ idempotencyKey: 'sold-out', quantity: 1 }))).toEqual({ ok: false, code: 'insufficient_stock' });
    expect(await createOrder(env.DB, checkoutInput({ idempotencyKey: 'too-many', quantity: 3, variantId: 'v2' }))).toEqual({ ok: false, code: 'insufficient_stock' });
  });

  it('uses a customer-selected variant and requires one for custom lines', async () => {
    await seedCatalogForCheckout();
    const selected = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'selected-1', quantity: 1, variantId: 'v2' }));
    expect(selected.ok).toBe(true);
    expect((await env.DB.prepare(`SELECT variant_id FROM order_item_assignments`).first())).toEqual({ variant_id: 'v2' });
    expect(await createOrder(env.DB, checkoutInput({ idempotencyKey: 'selected-2', quantity: 1, variantId: null }))).toEqual({ ok: false, code: 'variant_required' });
    expect(await createOrder(env.DB, checkoutInput({ idempotencyKey: 'selected-3', quantity: 1, variantId: 'ghost' }))).toEqual({ ok: false, code: 'unknown_variant' });
  });

  it('rejects unknown and inactive products and unknown kits', async () => {
    await seedCatalogForCheckout();
    const base = checkoutInput({ idempotencyKey: 'unknown-1', quantity: 1 });
    expect(await createOrder(env.DB, { ...base, lines: [{ productId: 'p2', quantity: 1, variantId: 'v3' }] })).toEqual({ ok: false, code: 'unknown_product' });
    expect(await createOrder(env.DB, { ...base, idempotencyKey: 'unknown-2', lines: [{ productId: 'ghost', quantity: 1, variantId: 'v1' }] })).toEqual({ ok: false, code: 'unknown_product' });
    expect(await createOrder(env.DB, { ...base, idempotencyKey: 'unknown-3', source: { type: 'kit', kitId: 'nope' }, lines: [] })).toEqual({ ok: false, code: 'unknown_kit' });
  });

  it('rejects checkout while maintenance mode is on', async () => {
    await seedCatalogForCheckout();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    expect(await createOrder(env.DB, checkoutInput({ idempotencyKey: 'maintenance-1', quantity: 1 }))).toEqual({ ok: false, code: 'maintenance' });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>())?.n).toBe(0);
  });

  it('allocates a kit order with system-selected variants at the kit price', async () => {
    await seedCatalogForCheckout();
    const created = await createOrder(env.DB, { idempotencyKey: 'kit-order-1', source: { type: 'kit', kitId: 'k1' }, lines: [], customer: CUSTOMER });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('expected success');
    expect(created.order).toMatchObject({ kind: 'kit', kitName: 'Mini', kitPrice: 4000, total: 4000 });
    expect(created.order.items[0]).toMatchObject({ productName: 'Crema', quantity: 3, unitPrice: 1000 });
    expect(created.order.items[0].assignments?.every((a) => a.selectedBy === 'system')).toBe(true);
    expect(created.order.items[0].assignments?.reduce((sum, a) => sum + a.quantity, 0)).toBe(3);
  });

  it('stores only a hash of the confirmation token', async () => {
    await seedCatalogForCheckout();
    const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'hash-1', quantity: 1 }));
    if (!created.ok || !created.confirmationToken) throw new Error('expected token');
    const row = await env.DB.prepare(`SELECT confirmation_token_hash AS hash FROM orders`).first<{ hash: string }>();
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.hash).not.toContain(created.confirmationToken);
    const raw = JSON.stringify((await env.DB.prepare(`SELECT * FROM orders`).all()).results);
    expect(raw).not.toContain(created.confirmationToken);
  });
});

describe('buildOrderDraft', () => {
  const products = [{ id: 'p1', name: 'Crema', price: 1000, active: true, variants: [{ id: 'v1', productId: 'p1', label: 'Coco', stock: 5, reserved: 0 }] }];

  it('aggregates duplicate product lines and sums custom totals', () => {
    const result = buildOrderDraft({ source: { type: 'custom' }, lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }, { productId: 'p1', quantity: 2, variantId: 'v1' }], products, kits: [], kitItems: [] });
    expect(result).toMatchObject({ ok: true, draft: { kind: 'custom', total: 3000, items: [{ quantity: 3, lineTotal: 3000 }] } });
  });
});

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://amikit.test/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const apiBody = (idempotencyKey: string, overrides: Record<string, unknown> = {}) => ({
  idempotencyKey,
  source: { type: 'custom' },
  lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }],
  customer: CUSTOMER,
  ...overrides,
});

describe('POST /api/orders', () => {
  it('returns 201 with the raw token for a new order and 200 without a token on replay', async () => {
    await seedCatalogForCheckout();
    const first = await postOrder({ request: postRequest(apiBody('api-order-1')), env } as never);
    expect(first.status).toBe(201);
    const created = await first.json() as { order: { code: string }; confirmationToken: string; replayed: boolean };
    expect(created.confirmationToken).toBeTruthy();
    expect(created.replayed).toBe(false);
    const again = await postOrder({ request: postRequest(apiBody('api-order-1')), env } as never);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ order: { code: created.order.code }, confirmationToken: null, replayed: true });
  });

  it('maps failures to HTTP statuses', async () => {
    await seedCatalogForCheckout({ stock: 0 });
    const status = async (body: unknown, headers?: Record<string, string>) => (await postOrder({ request: postRequest(body, headers), env } as never)).status;
    expect(await status('{not json')).toBe(400);
    expect(await status(apiBody('bad-customer', { customer: { ...CUSTOMER, customerName: ' ' } }))).toBe(400);
    expect(await status(apiBody('no-key', { idempotencyKey: '' }))).toBe(400);
    expect(await status(apiBody('empty-lines', { lines: [] }))).toBe(400);
    expect(await status(apiBody('unknown-kit', { source: { type: 'kit', kitId: 'zzz' }, lines: [] }))).toBe(400);
    expect(await status(apiBody('no-variant', { lines: [{ productId: 'p1', quantity: 1 }] }))).toBe(400);
    expect(await status(apiBody('sold-out'))).toBe(409);
    expect(await status(apiBody('cross-origin'), { Origin: 'https://evil.example' })).toBe(403);
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    expect(await status(apiBody('maintenance'))).toBe(503);
  });

  it('does not leak internals on unexpected failures', async () => {
    await seedCatalogForCheckout();
    await env.DB.exec('DROP TABLE order_items;');
    const response = await postOrder({ request: postRequest(apiBody('boom-1')), env } as never);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });
});

describe('GET /api/orders/confirmation', () => {
  const get = (query: string) => getConfirmation({ request: new Request(`https://amikit.test/api/orders/confirmation${query}`), env } as never);

  async function placeOrderViaApi(): Promise<{ token: string; code: string }> {
    const response = await postOrder({ request: postRequest(apiBody('confirm-1')), env } as never);
    const body = await response.json() as { order: { code: string }; confirmationToken: string };
    return { token: body.confirmationToken, code: body.order.code };
  }

  it('returns the frozen snapshot for a valid token only', async () => {
    await seedCatalogForCheckout();
    const { token, code } = await placeOrderViaApi();
    const response = await get(`?token=${encodeURIComponent(token)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const { order } = await response.json() as { order: { code: string; items: { productName: string; unitPrice: number; assignments: { variantLabel: string }[] }[] } };
    expect(order.code).toBe(code);
    expect(order.items[0]).toMatchObject({ productName: 'Crema', unitPrice: 1000 });
    expect(order.items[0].assignments[0].variantLabel).toBe('Coco');
  });

  it('returns 404 for invalid, missing or code-based lookups', async () => {
    await seedCatalogForCheckout();
    const { code } = await placeOrderViaApi();
    expect((await get('?token=nope')).status).toBe(404);
    expect((await get('')).status).toBe(404);
    expect((await get('?token=')).status).toBe(404);
    expect((await get(`?token=${code}`)).status).toBe(404);
    expect((await get(`?code=${code}`)).status).toBe(404);
  });

  it('keeps item names and prices after a later catalog change', async () => {
    await seedCatalogForCheckout();
    const { token } = await placeOrderViaApi();
    await env.DB.batch([
      env.DB.prepare(`UPDATE products SET name = 'Renombrada', price = 9999 WHERE id = 'p1'`),
      env.DB.prepare(`UPDATE variants SET label = 'Otro' WHERE id = 'v1'`),
    ]);
    const { order } = await (await get(`?token=${encodeURIComponent(token)}`)).json() as { order: { total: number; items: { productName: string; unitPrice: number; lineTotal?: number; assignments: { variantLabel: string }[] }[] } };
    expect(order.total).toBe(1000);
    expect(order.items[0]).toMatchObject({ productName: 'Crema', unitPrice: 1000 });
    expect(order.items[0].assignments[0].variantLabel).toBe('Coco');
  });
});
