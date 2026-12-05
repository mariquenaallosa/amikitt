import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb, seedVariant } from './setup';

beforeEach(resetDb);

describe('stock movement invariants', () => {
  it('reserves stock atomically and rejects overselling', async () => {
    await seedVariant({ id: 'v1', stock: 1, reserved: 0 });

    await env.DB.prepare(
      `INSERT INTO stock_movements
       (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
       VALUES ('reserve:o1:v1', 'v1', NULL, 'reserve', 0, 1, '2026-12-04T00:00:00.000Z')`,
    ).run();

    const row = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first<{ stock: number; reserved: number }>();
    expect(row).toEqual({ stock: 1, reserved: 1 });

    await expect(
      env.DB.prepare(
        `INSERT INTO stock_movements
         (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
         VALUES ('reserve:o2:v1', 'v1', NULL, 'reserve', 0, 1, '2026-12-04T00:00:00.000Z')`,
      ).run(),
    ).rejects.toThrow(/stock_invariant/);
  });

  it('ignores duplicate movement ids', async () => {
    await seedVariant({ id: 'v2', stock: 5, reserved: 1 });
    const statement = env.DB.prepare(
      `INSERT OR IGNORE INTO stock_movements
       (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
       VALUES ('release:o1:v2', 'v2', NULL, 'release', 0, -1, '2026-12-04T00:00:00.000Z')`,
    );

    await env.DB.batch([statement, statement]);
    const row = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v2'`).first<{ stock: number; reserved: number }>();
    expect(row).toEqual({ stock: 5, reserved: 0 });
  });
});
