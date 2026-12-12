import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPasswordVerifier } from '../../functions/_lib/auth/password';
import { createOrder, reassignOrder, transitionOrder, type CheckoutInput } from '../../functions/_lib/db/orders';
import { adjustStock } from '../../functions/_lib/db/stock';
import { onRequestPost as stockApi } from '../../functions/api/admin/stock';
import { onRequestGet as movementsApi } from '../../functions/api/admin/stock-movements/index';
import { onRequestPost as login } from '../../functions/api/auth/login';
import { onRequestGet as listOrdersApi } from '../../functions/api/admin/orders/index';
import { onRequestPost as statusApi } from '../../functions/api/admin/orders/[id]/status';
import { onRequestPost as assignmentsApi } from '../../functions/api/admin/orders/[id]/assignments';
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

  it('creates one multi-kit order with per-box dedications and aggregated stock', async () => {
    await seedCatalogForCheckout({ stock: 5 });
    await env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, created_at, updated_at) VALUES ('k2', 'Medio', 'Medio', 6000, 1, '${TS}', '${TS}')`).run();
    await env.DB.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('k2', 'p1', 1)`).run();

    const created = await createOrder(env.DB, {
      idempotencyKey: 'multi-kit-1',
      source: {
        type: 'kits',
        boxes: [
          { kitId: 'k1', dedication: 'Para vos' },
          { kitId: 'k1', dedication: 'Gracias' },
          { kitId: 'k2' },
        ],
      },
      lines: [],
      customer: CUSTOMER,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('expected success');
    expect(created.order).toMatchObject({ kind: 'kit', total: 14000 });
    expect(created.order.kitBoxes).toEqual([
      { kitTemplateId: 'k1', kitName: 'Mini', kitPrice: 4000, dedication: 'Para vos', sortOrder: 0 },
      { kitTemplateId: 'k1', kitName: 'Mini', kitPrice: 4000, dedication: 'Gracias', sortOrder: 1 },
      { kitTemplateId: 'k2', kitName: 'Medio', kitPrice: 6000, sortOrder: 2 },
    ]);
    expect(created.order.items[0]).toMatchObject({ productName: 'Crema', quantity: 7 });
    expect(created.order.items[0].assignments?.reduce((sum, a) => sum + a.quantity, 0)).toBe(7);
    expect(await stockOf('v1')).toEqual({ stock: 5, reserved: 5 });
    expect(await stockOf('v2')).toEqual({ stock: 2, reserved: 2 });
    expect((await env.DB.prepare(`SELECT kit_template_id, dedication, sort_order FROM order_kit_boxes ORDER BY sort_order`).all()).results).toEqual([
      { kit_template_id: 'k1', dedication: 'Para vos', sort_order: 0 },
      { kit_template_id: 'k1', dedication: 'Gracias', sort_order: 1 },
      { kit_template_id: 'k2', dedication: null, sort_order: 2 },
    ]);
  });

  it('creates one mixed order with predefined boxes plus a personalized box', async () => {
    await seedCatalogForCheckout({ stock: 5 });
    await env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, created_at, updated_at) VALUES ('k2', 'Medio', 'Medio', 6000, 1, '${TS}', '${TS}')`).run();
    await env.DB.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('k2', 'p1', 1)`).run();

    const created = await createOrder(env.DB, {
      idempotencyKey: 'mixed-1',
      source: { type: 'mixed', boxes: [{ kitId: 'k1', dedication: 'Para vos' }], dedication: 'Para la custom' },
      lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }],
      customer: CUSTOMER,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('expected success');
    expect(created.order).toMatchObject({ kind: 'kit', total: 5000, customTotal: 1000, dedication: 'Para la custom' });
    expect(created.order.kitBoxes).toEqual([{ kitTemplateId: 'k1', kitName: 'Mini', kitPrice: 4000, dedication: 'Para vos', sortOrder: 0 }]);
    expect(created.order.items[0]).toMatchObject({ productName: 'Crema', quantity: 4 });
    expect(created.order.items[0].assignments).toEqual([
      expect.objectContaining({ selectedBy: 'customer', variantId: 'v1', quantity: 4 }),
    ]);
    expect((await env.DB.prepare(`SELECT custom_total FROM orders`).first()).custom_total).toBe(1000);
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

  it('accepts a multi-kit order with boxes and per-box dedications', async () => {
    await seedCatalogForCheckout({ stock: 5 });
    await env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, created_at, updated_at) VALUES ('k2', 'Medio', 'Medio', 6000, 1, '${TS}', '${TS}')`).run();
    await env.DB.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('k2', 'p1', 1)`).run();

    const response = await postOrder({ request: postRequest(apiBody('api-multi-kit-1', {
      source: { type: 'kits', boxes: [{ kitId: 'k1', dedication: 'Para vos' }, { kitId: 'k1', dedication: 'Gracias' }, { kitId: 'k2' }] },
      lines: [],
    })), env } as never);

    expect(response.status).toBe(201);
    const body = await response.json() as { order: { kind: string; total: number; kitBoxes?: unknown } };
    expect(body.order).toMatchObject({ kind: 'kit', total: 14000 });
    expect(body.order.kitBoxes).toHaveLength(3);
  });

  it('accepts a mixed order through the public API', async () => {
    await seedCatalogForCheckout({ stock: 5 });
    const response = await postOrder({ request: postRequest(apiBody('api-mixed-1', {
      source: { type: 'mixed', boxes: [{ kitId: 'k1', dedication: 'Para vos' }], dedication: 'Para la custom' },
      lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }],
    })), env } as never);
    expect(response.status).toBe(201);
    const body = await response.json() as { order: { kind: string; total: number; customTotal?: number; dedication?: string } };
    expect(body.order).toMatchObject({ kind: 'kit', total: 5000, customTotal: 1000, dedication: 'Para la custom' });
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

const T1 = new Date('2026-12-04T01:00:00Z');

async function seedAdmin(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('u1', 'admin', 'hmac-sha256-v1', 's', 'v', 'admin', 1, '${TS}', '${TS}', '${TS}')`,
  ).run();
}

async function newOrder(key: string, quantity = 1, variantId = 'v1'): Promise<string> {
  const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: key, quantity, variantId }));
  if (!created.ok) throw new Error('seed order failed');
  return created.order.id;
}

const movementIds = async () => (await env.DB.prepare(`SELECT id FROM stock_movements ORDER BY id`).all<{ id: string }>()).results.map((row) => row.id);

describe('transitionOrder', () => {
  it('releases the reservation on cancellation and never releases twice', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('cancel-1');
    expect(await transitionOrder(env.DB, orderId, 'Cancelled', 'u1', T1)).toMatchObject({ ok: true, order: { status: 'Cancelled', cancelledAt: T1.toISOString() } });
    expect(await transitionOrder(env.DB, orderId, 'Cancelled', 'u1', new Date('2026-12-04T01:00:01Z'))).toEqual({ ok: false, code: 'invalid_transition' });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 0 });
    expect(await movementIds()).toEqual([`release:${orderId}:v1`, `reserve:${orderId}:v1`]);
    const events = await env.DB.prepare(`SELECT event_type, actor_user_id, payload_json FROM order_events WHERE order_id = ?`).bind(orderId).all<{ event_type: string; actor_user_id: string; payload_json: string }>();
    expect(events.results).toHaveLength(1);
    expect(events.results[0]).toMatchObject({ event_type: 'status_changed', actor_user_id: 'u1' });
    expect(JSON.parse(events.results[0].payload_json)).toEqual({ from: 'Pending', to: 'Cancelled' });
  });

  it('walks Pending -> Confirmed -> Assembled -> Delivered and only Delivered moves physical stock', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('deliver-1');
    expect(await transitionOrder(env.DB, orderId, 'Confirmed', 'u1', T1)).toMatchObject({ ok: true });
    expect(await transitionOrder(env.DB, orderId, 'Assembled', 'u1', T1)).toMatchObject({ ok: true });
    expect(await movementIds()).toEqual([`reserve:${orderId}:v1`]);
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 1 });
    expect(await transitionOrder(env.DB, orderId, 'Delivered', 'u1', T1)).toMatchObject({ ok: true, order: { status: 'Delivered', confirmedAt: T1.toISOString(), assembledAt: T1.toISOString(), deliveredAt: T1.toISOString() } });
    expect(await stockOf('v1')).toEqual({ stock: 1, reserved: 0 });
    expect(await movementIds()).toEqual([`deliver:${orderId}:v1`, `reserve:${orderId}:v1`]);
    expect(await env.DB.prepare(`SELECT stock_delta, reserved_delta FROM stock_movements WHERE id = ?`).bind(`deliver:${orderId}:v1`).first()).toEqual({ stock_delta: -1, reserved_delta: -1 });
  });

  it('rejects transitions outside the allowed graph without touching stock', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('graph-1');
    for (const next of ['Assembled', 'Delivered', 'Pending'] as const) {
      expect(await transitionOrder(env.DB, orderId, next, 'u1', T1)).toEqual({ ok: false, code: 'invalid_transition' });
    }
    await transitionOrder(env.DB, orderId, 'Confirmed', 'u1', T1);
    expect(await transitionOrder(env.DB, orderId, 'Expired', 'u1', T1)).toEqual({ ok: false, code: 'invalid_transition' });
    await transitionOrder(env.DB, orderId, 'Cancelled', 'u1', T1);
    expect(await transitionOrder(env.DB, orderId, 'Confirmed', 'u1', T1)).toEqual({ ok: false, code: 'invalid_transition' });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 0 });
    expect(await transitionOrder(env.DB, 'missing', 'Cancelled', 'u1', T1)).toEqual({ ok: false, code: 'not_found' });
  });

  it('expires a Pending order and releases its reservation once, with no actor', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('expire-1');
    expect(await transitionOrder(env.DB, orderId, 'Expired', null, T1)).toMatchObject({ ok: true, order: { status: 'Expired' } });
    expect(await transitionOrder(env.DB, orderId, 'Expired', null, T1)).toEqual({ ok: false, code: 'invalid_transition' });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 0 });
    expect(await env.DB.prepare(`SELECT expired_at FROM orders WHERE id = ?`).bind(orderId).first()).toEqual({ expired_at: T1.toISOString() });
  });

  it('lets only one of two concurrent cancellations release stock', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('concurrent-cancel');
    const results = await Promise.all([transitionOrder(env.DB, orderId, 'Cancelled', 'u1', T1), transitionOrder(env.DB, orderId, 'Cancelled', 'u1', T1)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 0 });
  });
});

describe('reassignOrder', () => {
  const to = (variantId: string, quantity = 1) => ({ variantId, variantLabel: 'x', quantity, selectedBy: 'admin' as const });

  it('moves a reservation to another variant in one transaction', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('reassign-1');
    const result = await reassignOrder(env.DB, orderId, [to('v2')], 'u1', T1, 'req-1');
    expect(result).toMatchObject({ ok: true, replayed: false });
    expect((await env.DB.prepare(`SELECT id, stock, reserved FROM variants WHERE product_id = 'p1' ORDER BY id`).all()).results).toEqual([
      { id: 'v1', stock: 2, reserved: 0 },
      { id: 'v2', stock: 2, reserved: 1 },
    ]);
    expect((await env.DB.prepare(`SELECT variant_id, variant_label, quantity, selected_by FROM order_item_assignments`).all()).results).toEqual([
      { variant_id: 'v2', variant_label: 'Menta', quantity: 1, selected_by: 'admin' },
    ]);
    const ids = await movementIds();
    expect(ids.filter((id) => id.startsWith('reassign-release:'))).toHaveLength(1);
    expect(ids.filter((id) => id.startsWith('reassign-reserve:'))).toHaveLength(1);
    expect(ids.find((id) => id.startsWith('reassign-release:'))?.endsWith(':v1')).toBe(true);
    expect(ids.find((id) => id.startsWith('reassign-reserve:'))?.endsWith(':v2')).toBe(true);
  });

  it('splits a line across variants and can reuse its own reserved units', async () => {
    await seedCatalogForCheckout({ stock: 2 });
    const orderId = await newOrder('reassign-split', 2);
    expect(await reassignOrder(env.DB, orderId, [to('v1'), to('v2')], null, T1, 'req-split')).toMatchObject({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 1 });
    expect(await stockOf('v2')).toEqual({ stock: 2, reserved: 1 });
    expect(await reassignOrder(env.DB, orderId, [to('v1', 2)], null, T1, 'req-back')).toMatchObject({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 2 });
    expect(await stockOf('v2')).toEqual({ stock: 2, reserved: 0 });
  });

  it('validates coverage, ownership and availability without changing anything', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('reassign-bad');
    const before = JSON.stringify([await stockOf('v1'), await stockOf('v2'), await movementIds()]);
    expect(await reassignOrder(env.DB, orderId, [to('v2', 2)], null, T1, 'a')).toEqual({ ok: false, code: 'quantity_mismatch' });
    expect(await reassignOrder(env.DB, orderId, [], null, T1, 'b')).toEqual({ ok: false, code: 'quantity_mismatch' });
    expect(await reassignOrder(env.DB, orderId, [to('v3')], null, T1, 'c')).toEqual({ ok: false, code: 'unknown_variant' });
    expect(await reassignOrder(env.DB, orderId, [to('ghost')], null, T1, 'd')).toEqual({ ok: false, code: 'unknown_variant' });
    expect(await reassignOrder(env.DB, orderId, [to('v2', 0)], null, T1, 'e')).toEqual({ ok: false, code: 'invalid_assignments' });
    await env.DB.prepare(`UPDATE variants SET reserved = 2 WHERE id = 'v2'`).run();
    expect(await reassignOrder(env.DB, orderId, [to('v2')], null, T1, 'f')).toEqual({ ok: false, code: 'insufficient_stock' });
    expect(await reassignOrder(env.DB, 'missing', [to('v2')], null, T1, 'g')).toEqual({ ok: false, code: 'not_found' });
    await env.DB.prepare(`UPDATE variants SET reserved = 0 WHERE id = 'v2'`).run();
    expect(JSON.stringify([await stockOf('v1'), await stockOf('v2'), await movementIds()])).toBe(before);
  });

  it('is idempotent for a replayed request key', async () => {
    await seedCatalogForCheckout();
    await seedAdmin();
    const orderId = await newOrder('reassign-idem');
    expect(await reassignOrder(env.DB, orderId, [to('v2')], 'u1', T1, 'same-key')).toMatchObject({ ok: true, replayed: false });
    expect(await reassignOrder(env.DB, orderId, [to('v2')], 'u1', T1, 'same-key')).toMatchObject({ ok: true, replayed: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 0 });
    expect(await stockOf('v2')).toEqual({ stock: 2, reserved: 1 });
    expect((await movementIds()).filter((id) => id.startsWith('reassign-'))).toHaveLength(2);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM order_events WHERE event_type = 'assignments_changed'`).first<{ n: number }>())?.n).toBe(1);
  });

  it('refuses closed orders', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('reassign-closed');
    await transitionOrder(env.DB, orderId, 'Cancelled', null, T1);
    expect(await reassignOrder(env.DB, orderId, [to('v2')], null, T1, 'closed')).toEqual({ ok: false, code: 'invalid_status' });
  });
});

describe('admin order API', () => {
  async function adminCookie(): Promise<string> {
    const verifier = await createPasswordVerifier('secret', env.SESSION_PEPPER);
    await env.DB.prepare(
      `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
       VALUES ('u1', 'admin', ?, ?, ?, 'admin', 1, '${TS}', '${TS}', '${TS}')`,
    ).bind(verifier.scheme, verifier.salt, verifier.verifier).run();
    const response = await login({
      request: new Request('https://amikit.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, body: JSON.stringify({ username: 'admin', password: 'secret' }) }),
      env,
    } as never);
    return response.headers.get('Set-Cookie') ?? '';
  }

  const post = (url: string, cookie: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`https://amikit.test${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

  it('lists orders with items and assignments for admins only', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('api-list');
    expect((await listOrdersApi({ request: new Request('https://amikit.test/api/admin/orders'), env } as never)).status).toBe(401);
    const cookie = await adminCookie();
    const response = await listOrdersApi({ request: new Request('https://amikit.test/api/admin/orders', { headers: { Cookie: cookie } }), env } as never);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const { orders } = await response.json() as { orders: { id: string; status: string; items: { productName: string; assignments: { variantLabel: string }[] }[] }[] };
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ id: orderId, status: 'Pending' });
    expect(orders[0].items[0]).toMatchObject({ productName: 'Crema', assignments: [{ variantLabel: 'Coco' }] });
  });

  it('maps status transitions to HTTP statuses', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('api-status');
    const cookie = await adminCookie();
    const call = async (id: string, body: unknown, c = cookie, headers?: Record<string, string>) => (await statusApi({ request: post(`/api/admin/orders/${id}/status`, c, body, headers), env, params: { id } } as never)).status;
    expect(await call(orderId, { status: 'Confirmed' }, '')).toBe(401);
    expect(await call(orderId, { status: 'Confirmed' }, cookie, { Origin: 'https://evil.example' })).toBe(403);
    expect(await call(orderId, '{nope')).toBe(400);
    expect(await call(orderId, { status: 'Pending' })).toBe(400);
    expect(await call(orderId, { status: 'Bogus' })).toBe(400);
    expect(await call('missing', { status: 'Confirmed' })).toBe(404);
    expect(await call(orderId, { status: 'Delivered' })).toBe(409);
    expect(await call(orderId, { status: 'Confirmed' })).toBe(200);
    expect(await call(orderId, { status: 'Confirmed' })).toBe(409);
    expect(await env.DB.prepare(`SELECT actor_user_id FROM order_events WHERE order_id = ?`).bind(orderId).first()).toEqual({ actor_user_id: 'u1' });
  });

  it('maps reassignment results to HTTP statuses and replays by idempotency key', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('api-assign');
    const cookie = await adminCookie();
    const call = async (id: string, body: unknown, c = cookie) => assignmentsApi({ request: post(`/api/admin/orders/${id}/assignments`, c, body), env, params: { id } } as never);
    const ok = { idempotencyKey: 'client-key-1', assignments: [{ variantId: 'v2', quantity: 1 }] };
    expect((await call(orderId, ok, '')).status).toBe(401);
    expect((await call(orderId, '{nope')).status).toBe(400);
    expect((await call(orderId, { assignments: ok.assignments })).status).toBe(400);
    expect((await call(orderId, { ...ok, idempotencyKey: 'k2', assignments: [{ variantId: 'v2', quantity: 5 }] })).status).toBe(400);
    expect((await call(orderId, { ...ok, idempotencyKey: 'k3', assignments: [{ variantId: 'v3', quantity: 1 }] })).status).toBe(400);
    expect((await call('missing', ok)).status).toBe(404);
    const first = await call(orderId, ok);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ replayed: false, order: { id: orderId, items: [{ assignments: [{ variantId: 'v2', selectedBy: 'admin' }] }] } });
    const again = await call(orderId, ok);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ replayed: true });
    await env.DB.prepare(`UPDATE variants SET reserved = stock WHERE id = 'v1'`).run();
    expect((await call(orderId, { idempotencyKey: 'k4', assignments: [{ variantId: 'v1', quantity: 1 }] })).status).toBe(409);
  });

  it('does not leak internals on unexpected failures', async () => {
    await seedCatalogForCheckout();
    const orderId = await newOrder('api-500');
    const cookie = await adminCookie();
    await env.DB.exec('DROP TABLE order_events;');
    const response = await statusApi({ request: post(`/api/admin/orders/${orderId}/status`, cookie, { status: 'Confirmed' }), env, params: { id: orderId } } as never);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });
});

describe('adjustStock', () => {
  const input = (overrides: Record<string, unknown> = {}) => ({ operationId: 'stock-op-1', variantId: 'v1', mode: 'delta' as const, amount: -1, note: 'Rotura', actorId: 'u1', now: '2026-12-04T00:00:00Z', ...overrides });
  const movement = (id: string) => env.DB.prepare(`SELECT variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, note, created_at FROM stock_movements WHERE id = ?`).bind(id).first();

  async function seedReserved(stock = 3, reserved = 2): Promise<void> {
    await seedCatalogForCheckout({ stock });
    await seedAdmin();
    await env.DB.prepare(`UPDATE variants SET reserved = ? WHERE id = 'v1'`).bind(reserved).run();
  }

  it('rejects an adjustment that would leave stock below reserved', async () => {
    await seedReserved();
    expect(await adjustStock(env.DB, input({ operationId: 'stock-1', mode: 'set', amount: 1, note: 'Recuento' }))).toEqual({ ok: false, code: 'below_reserved' });
    expect(await adjustStock(env.DB, input({ operationId: 'stock-1b', amount: -2 }))).toEqual({ ok: false, code: 'below_reserved' });
    expect(await stockOf('v1')).toEqual({ stock: 3, reserved: 2 });
    expect(await movement('adjust:stock-1')).toBeNull();
  });

  it('records a valid delta as one movement and lets the trigger update the stock', async () => {
    await seedReserved();
    expect(await adjustStock(env.DB, input())).toEqual({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 2 });
    expect(await movement('adjust:stock-op-1')).toEqual({ variant_id: 'v1', order_id: null, reason: 'adjust', stock_delta: -1, reserved_delta: 0, actor_user_id: 'u1', note: 'Rotura', created_at: '2026-12-04T00:00:00Z' });
  });

  it('supports set mode and uses the load reason only for positive Ingreso notes', async () => {
    await seedReserved();
    expect(await adjustStock(env.DB, input({ operationId: 'set-1', mode: 'set', amount: 10, note: 'Recuento o corrección' }))).toEqual({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 10, reserved: 2 });
    expect(await movement('adjust:set-1')).toMatchObject({ reason: 'adjust', stock_delta: 7 });
    expect(await adjustStock(env.DB, input({ operationId: 'load-1', amount: 5, note: 'Ingreso de mercadería: proveedor' }))).toEqual({ ok: true });
    expect(await movement('adjust:load-1')).toMatchObject({ reason: 'load', stock_delta: 5 });
    expect(await adjustStock(env.DB, input({ operationId: 'load-2', amount: -1, note: 'Ingreso mal cargado' }))).toEqual({ ok: true });
    expect(await movement('adjust:load-2')).toMatchObject({ reason: 'adjust' });
    expect(await adjustStock(env.DB, input({ operationId: 'adj-3', amount: 1, note: 'Otro motivo' }))).toEqual({ ok: true });
    expect(await movement('adjust:adj-3')).toMatchObject({ reason: 'adjust' });
  });

  it('is idempotent for a replayed operation id, even when it would now be rejected', async () => {
    await seedReserved();
    expect(await adjustStock(env.DB, input())).toEqual({ ok: true });
    expect(await adjustStock(env.DB, input())).toEqual({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 2 });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE id = 'adjust:stock-op-1'`).first<{ n: number }>())?.n).toBe(1);
    expect(await adjustStock(env.DB, input({ amount: -5 }))).toEqual({ ok: true });
    expect(await stockOf('v1')).toEqual({ stock: 2, reserved: 2 });
  });

  it('applies a set adjustment against the stock at insert time', async () => {
    await seedReserved();
    const results = await Promise.all([adjustStock(env.DB, input({ operationId: 'race-1', mode: 'set', amount: 6 })), adjustStock(env.DB, input({ operationId: 'race-2', mode: 'set', amount: 6 }))]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(await stockOf('v1')).toEqual({ stock: 6, reserved: 2 });
  });

  it('rejects unknown variants and invalid amounts', async () => {
    await seedReserved();
    expect(await adjustStock(env.DB, input({ variantId: 'ghost' }))).toEqual({ ok: false, code: 'unknown_variant' });
    expect(await adjustStock(env.DB, input({ amount: 1.5 }))).toEqual({ ok: false, code: 'invalid_amount' });
    expect(await adjustStock(env.DB, input({ amount: Number.NaN }))).toEqual({ ok: false, code: 'invalid_amount' });
    expect(await adjustStock(env.DB, input({ mode: 'set', amount: -1 }))).toEqual({ ok: false, code: 'below_reserved' });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM stock_movements`).first<{ n: number }>())?.n).toBe(0);
  });
});

describe('admin stock API', () => {
  async function adminCookie(): Promise<string> {
    const verifier = await createPasswordVerifier('secret', env.SESSION_PEPPER);
    await env.DB.prepare(
      `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
       VALUES ('u1', 'admin', ?, ?, ?, 'admin', 1, '${TS}', '${TS}', '${TS}')`,
    ).bind(verifier.scheme, verifier.salt, verifier.verifier).run();
    const response = await login({
      request: new Request('https://amikit.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' }, body: JSON.stringify({ username: 'admin', password: 'secret' }) }),
      env,
    } as never);
    return response.headers.get('Set-Cookie') ?? '';
  }

  const body = (overrides: Record<string, unknown> = {}) => ({ operationId: 'api-stock-1', variantId: 'v1', mode: 'delta', amount: 2, note: 'Ingreso de mercadería', ...overrides });
  const post = (cookie: string, payload: unknown, headers: Record<string, string> = {}) =>
    stockApi({ request: new Request('https://amikit.test/api/admin/stock', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) }), env } as never);

  it('adjusts stock for admins and maps errors to HTTP statuses', async () => {
    await seedCatalogForCheckout();
    const cookie = await adminCookie();
    expect((await post('', body())).status).toBe(401);
    expect((await post(cookie, body(), { Origin: 'https://evil.example' })).status).toBe(403);
    for (const bad of ['{nope', body({ operationId: '' }), body({ operationId: 'bad id!' }), body({ mode: 'add' }), body({ amount: 1.5 }), body({ amount: '2' }), body({ amount: 10_000_000 }), body({ note: ' ' }), body({ note: 'x'.repeat(201) }), body({ variantId: '' })]) {
      expect((await post(cookie, bad)).status).toBe(400);
    }
    expect((await post(cookie, body({ variantId: 'ghost' }))).status).toBe(404);
    const first = await post(cookie, body());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    expect((await post(cookie, body())).status).toBe(200);
    expect(await stockOf('v1')).toEqual({ stock: 4, reserved: 0 });
    expect(await env.DB.prepare(`SELECT reason, actor_user_id FROM stock_movements WHERE id = 'adjust:api-stock-1'`).first()).toEqual({ reason: 'load', actor_user_id: 'u1' });
    const below = await post(cookie, body({ operationId: 'api-stock-2', mode: 'set', amount: 0 }));
    expect(below.status).toBe(200);
    await env.DB.prepare(`UPDATE variants SET reserved = 1 WHERE id = 'v1'`).run();
    const blocked = await post(cookie, body({ operationId: 'api-stock-3', mode: 'set', amount: 0 }));
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'below_reserved' });
  });

  it('does not leak internals on unexpected failures', async () => {
    await seedCatalogForCheckout();
    const cookie = await adminCookie();
    await env.DB.exec('DROP TABLE stock_movements;');
    const response = await post(cookie, body());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });

  it('lists movements newest first for admins only, optionally by variant', async () => {
    await seedCatalogForCheckout();
    const cookie = await adminCookie();
    await adjustStock(env.DB, { operationId: 'm-1', variantId: 'v1', mode: 'delta', amount: 1, note: 'Ingreso de mercadería', actorId: 'u1', now: '2026-12-04T01:00:00Z' });
    await adjustStock(env.DB, { operationId: 'm-2', variantId: 'v2', mode: 'delta', amount: -1, note: 'Rotura', actorId: 'u1', now: '2026-12-04T02:00:00Z' });
    const get = (query: string, c = cookie) => movementsApi({ request: new Request(`https://amikit.test/api/admin/stock-movements${query}`, { headers: { Cookie: c } }), env } as never);
    expect((await get('', '')).status).toBe(401);
    const all = await get('');
    expect(all.status).toBe(200);
    expect(all.headers.get('Cache-Control')).toBe('no-store');
    const { movements } = await all.json() as { movements: { id: string; variantId: string; reason: string; stockDelta: number; reservedDelta: number; timestamp: string; note?: string }[] };
    expect(movements.map((m) => m.id)).toEqual(['adjust:m-2', 'adjust:m-1']);
    expect(movements[1]).toEqual({ id: 'adjust:m-1', variantId: 'v1', reason: 'load', stockDelta: 1, reservedDelta: 0, timestamp: '2026-12-04T01:00:00Z', note: 'Ingreso de mercadería' });
    const filtered = await (await get('?variantId=v1')).json() as { movements: { id: string }[] };
    expect(filtered.movements.map((m) => m.id)).toEqual(['adjust:m-1']);
  });
});
