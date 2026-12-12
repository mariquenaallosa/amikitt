import { env } from 'cloudflare:test';
import schema from '../../migrations/0001_initial.sql?raw';
import checkoutAttemptsSchema from '../../migrations/0002_checkout_attempts.sql?raw';
import orderKitBoxesSchema from '../../migrations/0003_order_kit_boxes.sql?raw';
import orderCustomTotalSchema from '../../migrations/0004_order_custom_total.sql?raw';

const TABLES = [
  'r2_cleanup_queue', 'maintenance_events', 'cron_runs', 'order_events',
  'stock_movements', 'order_item_assignments', 'order_kit_boxes', 'order_items', 'orders',
  'kit_items', 'kits', 'variants', 'products', 'auth_attempts',
  'admin_sessions', 'admin_users', 'app_state', 'checkout_attempts',
];

const SCHEMA_STATEMENTS = `${schema}\n${checkoutAttemptsSchema}\n${orderKitBoxesSchema}\n${orderCustomTotalSchema}`.match(
  /(?:CREATE TRIGGER[\s\S]*?END;|(?:CREATE TABLE|INSERT INTO|CREATE INDEX|ALTER TABLE)[\s\S]*?;)/g,
) ?? [];

export async function resetDb(): Promise<void> {
  await env.DB.exec('PRAGMA foreign_keys = OFF;');
  for (const table of TABLES) await env.DB.exec(`DROP TABLE IF EXISTS ${table};`);
  await env.DB.batch(SCHEMA_STATEMENTS.map((statement) => env.DB.prepare(statement)));
  await env.DB.exec('PRAGMA foreign_keys = ON;');
}

export async function seedVariant(input: { id: string; stock: number; reserved: number }): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO products (id, name, price, active, created_at, updated_at)
     VALUES ('p1', 'Test product', 1000, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order)
     VALUES (?, 'p1', 'Test variant', ?, ?, 1, 0)`,
  ).bind(input.id, input.stock, input.reserved).run();
}
