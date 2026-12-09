import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashClientIp } from '../../functions/_lib/db/checkoutAttempts';
import { onRequestPost as postOrder } from '../../functions/api/orders/index';
import { resetDb } from './setup';

const TS = '2026-12-04T00:00:00Z';
const CUSTOMER = { customerName: 'Lucía', fulfillment: 'pickup' as const, paymentMethod: 'cash' as const };
const IP_A = '203.0.113.50';
const IP_B = '203.0.113.51';

beforeEach(resetDb);

async function seedCatalog(stock = 50): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (id, name, price, active, created_at, updated_at) VALUES ('p1', 'Crema', 1000, 1, '${TS}', '${TS}')`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v1', 'p1', 'Coco', ?, 0, 1, 0)`).bind(stock),
  ]);
}

const body = (idempotencyKey: string, overrides: Record<string, unknown> = {}) => ({
  idempotencyKey,
  source: { type: 'custom' },
  lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }],
  customer: CUSTOMER,
  ...overrides,
});

function place(payload: unknown, ip: string | null = IP_A): Promise<Response> {
  const request = new Request('https://amikit.test/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ip ? { 'CF-Connecting-IP': ip } : {}) },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  return postOrder({ request, env } as never);
}

const orderCount = async () => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>())?.n;

async function attemptCount(ip: string): Promise<number | null> {
  const hash = await hashClientIp(new Request('https://amikit.test', { headers: { 'CF-Connecting-IP': ip } }));
  const row = await env.DB.prepare(`SELECT count FROM checkout_attempts WHERE ip_hash = ?`).bind(hash).first<{ count: number }>();
  return row?.count ?? null;
}

async function fillLimit(ip = IP_A): Promise<void> {
  for (let i = 1; i <= 5; i++) expect((await place(body(`fill-${i}`), ip)).status).toBe(201);
}

describe('POST /api/orders rate limit', () => {
  it('accepts 5 new orders per IP and refuses the 6th with 429, Retry-After and no order', async () => {
    await seedCatalog();
    await fillLimit();
    const refused = await place(body('sixth'));
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Cache-Control')).toBe('no-store');
    const payload = await refused.json() as { error: string; retryAfterSeconds: number };
    expect(payload.error).toBe('too_many_orders');
    expect(payload.retryAfterSeconds).toBeGreaterThan(0);
    expect(payload.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(refused.headers.get('Retry-After')).toBe(String(payload.retryAfterSeconds));
    expect(await orderCount()).toBe(5);
  });

  it('does not affect a different IP', async () => {
    await seedCatalog();
    await fillLimit();
    expect((await place(body('other-ip'), IP_B)).status).toBe(201);
  });

  it('lets an idempotent replay through from a blocked IP without counting it', async () => {
    await seedCatalog();
    await fillLimit();
    expect((await place(body('sixth'))).status).toBe(429);
    const replay = await place(body('fill-1'));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true, confirmationToken: null });
    expect((await place(body('seventh'))).status).toBe(429);
    expect(await orderCount()).toBe(5);
  });

  it('does not count replays below the limit', async () => {
    await seedCatalog();
    expect((await place(body('same'))).status).toBe(201);
    for (let i = 0; i < 6; i++) expect((await place(body('same'))).status).toBe(200);
    expect(await attemptCount(IP_A)).toBe(1);
  });

  it('does not consume a slot for failed orders (out of stock)', async () => {
    await seedCatalog(0);
    for (let i = 0; i < 7; i++) expect((await place(body(`sold-out-${i}`))).status).toBe(409);
    expect(await attemptCount(IP_A)).toBe(0);
    await env.DB.prepare(`UPDATE variants SET stock = 10 WHERE id = 'v1'`).run();
    expect((await place(body('after-restock'))).status).toBe(201);
  });

  it('does not consume a slot for maintenance refusals', async () => {
    await seedCatalog();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    for (let i = 0; i < 6; i++) expect((await place(body(`maint-${i}`))).status).toBe(503);
    expect(await attemptCount(IP_A)).toBe(0);
  });

  it('does not consume a slot for invalid bodies', async () => {
    await seedCatalog();
    for (let i = 0; i < 7; i++) {
      expect((await place('{not json')).status).toBe(400);
      expect((await place(body(`bad-${i}`, { lines: [] }))).status).toBe(400);
    }
    expect(await attemptCount(IP_A)).toBeNull();
    await fillLimit();
  });

  it('releases the slot when order creation throws', async () => {
    await seedCatalog();
    await env.DB.exec('DROP TABLE order_items;');
    for (let i = 0; i < 6; i++) expect((await place(body(`boom-${i}`))).status).toBe(500);
    expect(await attemptCount(IP_A)).toBe(0);
  });

  it('lets the IP order again once the window has passed', async () => {
    await seedCatalog();
    await fillLimit();
    expect((await place(body('blocked'))).status).toBe(429);
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await env.DB.prepare(`UPDATE checkout_attempts SET window_start = ?`).bind(twoHoursAgo).run();
    expect((await place(body('after-window'))).status).toBe(201);
    expect(await attemptCount(IP_A)).toBe(1);
  });

  it('does not store the raw IP', async () => {
    await seedCatalog();
    await place(body('privacy'));
    expect(JSON.stringify((await env.DB.prepare(`SELECT * FROM checkout_attempts`).all()).results)).not.toContain(IP_A);
  });

  it('shares one bucket for requests without a client IP header', async () => {
    await seedCatalog();
    for (let i = 1; i <= 5; i++) expect((await place(body(`anon-${i}`), null)).status).toBe(201);
    expect((await place(body('anon-6'), null)).status).toBe(429);
  });

  it('fails open: when the limiter storage is broken the order is still created and the failure is logged', async () => {
    await seedCatalog();
    await env.DB.exec('DROP TABLE checkout_attempts');
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    try {
      const response = await place(body('open-1'));
      expect(response.status).toBe(201);
      expect(await orderCount()).toBe(1);
    } finally {
      console.error = original;
    }
    expect(errors.some((args) => args[0] === 'checkout_limiter_failed')).toBe(true);
  });
});
