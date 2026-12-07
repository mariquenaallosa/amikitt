import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { expirePendingOrders } from '../../functions/_lib/db/expiration';
import { createOrder, transitionOrder, type CheckoutInput } from '../../functions/_lib/db/orders';
import { onRequestPost as expireApi } from '../../functions/api/internal/expire';
import { resetDb } from './setup';

const TS = '2026-12-04T00:00:00Z';
const NOW = new Date('2026-12-04T00:00:00.000Z');
const CUSTOMER = { customerName: 'Lucía', fulfillment: 'pickup' as const, paymentMethod: 'cash' as const };

beforeEach(resetDb);

async function seedCatalog(stock = 5): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (id, name, price, active, created_at, updated_at) VALUES ('p1', 'Crema', 1000, 1, '${TS}', '${TS}')`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v1', 'p1', 'Coco', ?, 0, 1, 0)`).bind(stock),
  ]);
}

function checkout(key: string): CheckoutInput {
  return { idempotencyKey: key, source: { type: 'custom' }, lines: [{ productId: 'p1', quantity: 1, variantId: 'v1' }], customer: CUSTOMER };
}

async function newOrder(key: string, expiresAt: string): Promise<string> {
  const created = await createOrder(env.DB, checkout(key));
  if (!created.ok) throw new Error('seed order failed');
  await env.DB.prepare(`UPDATE orders SET expires_at = ? WHERE id = ?`).bind(expiresAt, created.order.id).run();
  return created.order.id;
}

const stockOf = () => env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first();
const statusOf = async (id: string) => (await env.DB.prepare(`SELECT status FROM orders WHERE id = ?`).bind(id).first<{ status: string }>())?.status;
const runs = async () => (await env.DB.prepare(`SELECT status, expired_count, error_message, finished_at FROM cron_runs ORDER BY started_at, id`).all<{ status: string; expired_count: number; error_message: string | null; finished_at: string | null }>()).results;

describe('expirePendingOrders', () => {
  it('expires an overdue Pending order, releases its reservation once and records the run', async () => {
    await seedCatalog();
    const id = await newOrder('expire-1', '2026-12-03T00:00:00Z');
    expect(await stockOf()).toEqual({ stock: 5, reserved: 1 });
    expect(await expirePendingOrders(env.DB, NOW)).toEqual({ expired: 1 });
    expect(await statusOf(id)).toBe('Expired');
    expect(await stockOf()).toEqual({ stock: 5, reserved: 0 });
    expect(await env.DB.prepare(`SELECT id FROM stock_movements WHERE id = ?`).bind(`release:${id}:v1`).first()).not.toBeNull();
    expect(await env.DB.prepare(`SELECT actor_user_id FROM order_events WHERE order_id = ? AND event_type = 'status_changed'`).bind(id).first()).toEqual({ actor_user_id: null });
    const [run] = await runs();
    expect(run).toMatchObject({ status: 'ok', expired_count: 1, error_message: null });
    expect(run.finished_at).toBeTruthy();
  });

  it('is idempotent: a second run expires nothing and releases nothing', async () => {
    await seedCatalog();
    await newOrder('expire-2', '2026-12-03T00:00:00Z');
    expect(await expirePendingOrders(env.DB, NOW)).toEqual({ expired: 1 });
    expect(await expirePendingOrders(env.DB, new Date('2026-12-04T00:01:00Z'))).toEqual({ expired: 0 });
    expect(await stockOf()).toEqual({ stock: 5, reserved: 0 });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE reason = 'release'`).first<{ n: number }>())?.n).toBe(1);
    expect((await runs()).map((run) => [run.status, run.expired_count])).toEqual([['ok', 1], ['ok', 0]]);
  });

  it('leaves not-yet-due, Confirmed and Delivered orders untouched', async () => {
    await seedCatalog();
    const future = await newOrder('future', '2026-12-05T00:00:00Z');
    const confirmed = await newOrder('confirmed', '2026-12-03T00:00:00Z');
    const delivered = await newOrder('delivered', '2026-12-03T00:00:00Z');
    await transitionOrder(env.DB, confirmed, 'Confirmed', null, NOW);
    await transitionOrder(env.DB, delivered, 'Confirmed', null, NOW);
    await transitionOrder(env.DB, delivered, 'Assembled', null, NOW);
    await transitionOrder(env.DB, delivered, 'Delivered', null, NOW);
    expect(await expirePendingOrders(env.DB, NOW)).toEqual({ expired: 0 });
    expect(await statusOf(future)).toBe('Pending');
    expect(await statusOf(confirmed)).toBe('Confirmed');
    expect(await statusOf(delivered)).toBe('Delivered');
    expect(await stockOf()).toEqual({ stock: 4, reserved: 2 });
  });

  it('expires an order due exactly now', async () => {
    await seedCatalog();
    await newOrder('boundary', NOW.toISOString());
    expect(await expirePendingOrders(env.DB, NOW)).toEqual({ expired: 1 });
  });

  it('counts a concurrent run that loses the race as zero, not a failure', async () => {
    await seedCatalog();
    await newOrder('race', '2026-12-03T00:00:00Z');
    const results = await Promise.all([expirePendingOrders(env.DB, NOW), expirePendingOrders(env.DB, NOW)]);
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(1);
    expect(await stockOf()).toEqual({ stock: 5, reserved: 0 });
    expect((await runs()).every((run) => run.status === 'ok')).toBe(true);
  });

  it('records a failing order without stopping the others', async () => {
    await seedCatalog();
    const bad = await newOrder('bad', '2026-12-03T00:00:00Z');
    const good = await newOrder('good', '2026-12-03T00:00:01Z');
    await env.DB.exec(`CREATE TRIGGER block_bad BEFORE UPDATE OF status ON orders WHEN NEW.id = '${bad}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    expect(await expirePendingOrders(env.DB, NOW)).toEqual({ expired: 1 });
    expect(await statusOf(good)).toBe('Expired');
    expect(await statusOf(bad)).toBe('Pending');
    expect(await stockOf()).toEqual({ stock: 5, reserved: 1 });
    const [run] = await runs();
    expect(run).toMatchObject({ status: 'failed', expired_count: 1 });
    expect(run.error_message).toContain('1 of 2');
    expect(run.error_message).not.toContain('boom');
  });

  it('marks the run failed and rethrows when the work cannot start', async () => {
    await env.DB.exec('DROP TABLE orders;').catch(() => undefined);
    await expect(expirePendingOrders(env.DB, NOW)).rejects.toBeDefined();
    const [run] = await runs();
    expect(run).toMatchObject({ status: 'failed' });
  });
});

describe('POST /api/internal/expire', () => {
  const call = (authorization?: string, secret: string | undefined = env.CRON_SECRET) =>
    expireApi({
      request: new Request('https://amikit.test/api/internal/expire', { method: 'POST', headers: authorization === undefined ? {} : { Authorization: authorization } }),
      env: { ...env, CRON_SECRET: secret },
    } as never);

  it('rejects missing, empty and wrong secrets with 401 and does no work', async () => {
    await seedCatalog();
    const id = await newOrder('api-expire-1', '2026-12-03T00:00:00Z');
    expect((await call()).status).toBe(401);
    expect((await call('')).status).toBe(401);
    expect((await call('Bearer ')).status).toBe(401);
    expect((await call('Bearer wrong-secret')).status).toBe(401);
    expect((await call(`Bearer ${env.CRON_SECRET}`, '')).status).toBe(401);
    expect((await call('Basic abc')).status).toBe(401);
    expect(await statusOf(id)).toBe('Pending');
    expect(await runs()).toEqual([]);
  });

  it('expires overdue orders with the right secret and returns the count without caching', async () => {
    await seedCatalog();
    const id = await newOrder('api-expire-2', '2026-12-03T00:00:00Z');
    const response = await call(`Bearer ${env.CRON_SECRET}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ expired: 1 });
    expect(await statusOf(id)).toBe('Expired');
    expect(await (await call(`Bearer ${env.CRON_SECRET}`)).json()).toEqual({ expired: 0 });
  });

  it('returns a plain 500 without internals when the work fails', async () => {
    await env.DB.exec('DROP TABLE cron_runs;');
    const response = await call(`Bearer ${env.CRON_SECRET}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });
});
