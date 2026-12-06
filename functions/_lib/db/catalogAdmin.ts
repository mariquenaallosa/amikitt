import { mapKit, mapProduct, mapVariant, type KitItemRow, type KitRow, type ProductRow, type VariantRow } from './catalog';
import type { KitTemplate, KitTemplateItem, Product } from '../../../src/domain/types';

interface Result { results: unknown[]; meta?: { changes?: number } }
interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<Result>;
}
interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
}

export interface AdminCatalog { products: Product[]; kits: KitTemplate[]; kitItems: KitTemplateItem[] }
export interface VariantInput { id?: string; label: string; stock?: number; imageKey?: string | null; active?: boolean }
export interface ProductInput { name: string; description?: string | null; price: number; active: boolean; imageKey?: string | null; variants: VariantInput[] }
export interface KitInput {
  name: string; size: string; price: number; active: boolean; season?: string | null; description?: string | null;
  imageKey?: string | null; maxUnits?: number | null; items: { productId: string; quantity: number }[];
}
export type Failure = 'not_found' | 'invalid' | 'kit_reference' | 'history_exists';

const imageKeyPattern = (prefix: 'products' | 'kits') => new RegExp(`^${prefix}/[0-9a-zA-Z._-]+\\.(jpg|jpeg|webp)$`);
const isWhole = (value: unknown, min: number): value is number => Number.isInteger(value) && (value as number) >= min;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const optional = (value: unknown): string | null => text(value) || null;
const imageKeyOf = (value: unknown, prefix: 'products' | 'kits'): string | null | undefined =>
  value === null || value === undefined || value === '' ? null : typeof value === 'string' && imageKeyPattern(prefix).test(value) && !value.includes('..') ? value : undefined;

export function parseProductInput(body: unknown): ProductInput | null {
  const raw = (body ?? {}) as Record<string, unknown>;
  const imageKey = imageKeyOf(raw.imageKey, 'products');
  const rawVariants = Array.isArray(raw.variants) ? raw.variants as Record<string, unknown>[] : [];
  if (!text(raw.name) || !isWhole(raw.price, 0) || imageKey === undefined || rawVariants.length === 0) return null;
  const variants: VariantInput[] = [];
  for (const variant of rawVariants) {
    const variantImage = imageKeyOf(variant.imageKey, 'products');
    const stock = variant.stock === undefined ? 0 : variant.stock;
    if (!text(variant.label) || !isWhole(stock, 0) || variantImage === undefined) return null;
    variants.push({ id: typeof variant.id === 'string' && variant.id ? variant.id : undefined, label: text(variant.label), stock, imageKey: variantImage, active: variant.active === false ? false : true });
  }
  if (new Set(variants.map((v) => v.label.toLowerCase())).size !== variants.length) return null;
  return { name: text(raw.name), description: optional(raw.description), price: raw.price, active: raw.active !== false, imageKey, variants };
}

export function parseKitInput(body: unknown): KitInput | null {
  const raw = (body ?? {}) as Record<string, unknown>;
  const imageKey = imageKeyOf(raw.imageKey, 'kits');
  const items = Array.isArray(raw.items) ? raw.items as Record<string, unknown>[] : [];
  const maxUnits = raw.maxUnits === undefined || raw.maxUnits === null ? null : raw.maxUnits;
  if (!text(raw.name) || !text(raw.size) || !isWhole(raw.price, 0) || imageKey === undefined || items.length === 0 || (maxUnits !== null && !isWhole(maxUnits, 1))) return null;
  const lines = items.map((item) => ({ productId: text(item.productId), quantity: item.quantity }));
  if (lines.some((line) => !line.productId || !isWhole(line.quantity, 1)) || new Set(lines.map((l) => l.productId)).size !== lines.length) return null;
  return {
    name: text(raw.name), size: text(raw.size), price: raw.price, active: raw.active !== false, season: optional(raw.season),
    description: optional(raw.description), imageKey, maxUnits: maxUnits as number | null, items: lines as KitInput['items'],
  };
}

export async function listAdminCatalog(db: Database): Promise<AdminCatalog> {
  const [products, variants, kits, kitItems] = await db.batch([
    db.prepare(`SELECT id, name, description, category, price, image_key, active FROM products ORDER BY name, id`),
    db.prepare(`SELECT id, product_id, label, stock, reserved, image_key FROM variants ORDER BY sort_order, label`),
    db.prepare(`SELECT id, name, size, price, season, description, image_key, max_units, active FROM kits ORDER BY name, id`),
    db.prepare(`SELECT kit_id, product_id, quantity FROM kit_items ORDER BY kit_id, product_id`),
  ]);
  const byProduct = new Map<string, ReturnType<typeof mapVariant>[]>();
  for (const row of variants.results as VariantRow[]) byProduct.set(row.product_id, [...(byProduct.get(row.product_id) ?? []), mapVariant(row)]);
  return {
    products: (products.results as (ProductRow & { active: number })[]).map((row) => mapProduct(row, byProduct.get(row.id) ?? [], row.active === 1)),
    kits: (kits.results as (KitRow & { active: number })[]).map((row) => mapKit(row, row.active === 1)),
    kitItems: (kitItems.results as KitItemRow[]).map((row) => ({ kitId: row.kit_id, productId: row.product_id, quantity: row.quantity })),
  };
}

const exists = async (db: Database, table: 'products' | 'kits', id: string): Promise<boolean> =>
  (await db.prepare(`SELECT 1 AS found FROM ${table} WHERE id = ?`).bind(id).first()) !== null;

const queueReplacedImage = (db: Database, table: 'products' | 'kits', id: string, imageKey: string | null, now: string) =>
  db.prepare(`INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) SELECT image_key, ? FROM ${table} WHERE id = ? AND image_key IS NOT NULL AND image_key IS NOT ?`).bind(now, id, imageKey);

/** Atomic guard: an active kit recipe still using the product blocks deactivation. */
async function deactivateProduct(db: Database, id: string, now: string): Promise<'ok' | 'kit_reference'> {
  const result = await db.prepare(
    `UPDATE products SET active = 0, updated_at = ?
      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM kit_items ki JOIN kits k ON k.id = ki.kit_id WHERE ki.product_id = ? AND k.active = 1)`,
  ).bind(now, id, id).run();
  return (result.meta?.changes ?? 0) > 0 ? 'ok' : 'kit_reference';
}

export async function setProductActive(db: Database, id: string, active: boolean, now: string): Promise<'ok' | Failure> {
  const current = await db.prepare(`SELECT active FROM products WHERE id = ?`).bind(id).first<{ active: number }>();
  if (!current) return 'not_found';
  if (!active) return current.active === 0 ? 'ok' : deactivateProduct(db, id, now);
  await db.prepare(`UPDATE products SET active = 1, updated_at = ? WHERE id = ?`).bind(now, id).run();
  return 'ok';
}

/** Creates (no id) or updates a product. Stock of existing variants is never rewritten here. */
export async function saveProduct(db: Database, input: ProductInput, now: string, id?: string): Promise<{ id: string } | Failure> {
  const existing = id !== undefined;
  if (existing && !(await exists(db, 'products', id))) return 'not_found';
  const productId = id ?? crypto.randomUUID();
  if (existing && !input.active) {
    const guarded = await setProductActive(db, productId, false, now);
    if (guarded !== 'ok') return guarded;
  }
  const statements: Statement[] = [];
  if (existing) {
    statements.push(
      queueReplacedImage(db, 'products', productId, input.imageKey ?? null, now),
      db.prepare(`UPDATE products SET name = ?, description = ?, price = ?, active = ?, image_key = ?, updated_at = ? WHERE id = ?`)
        .bind(input.name, input.description ?? null, input.price, input.active ? 1 : 0, input.imageKey ?? null, now, productId),
    );
  } else {
    statements.push(db.prepare(`INSERT INTO products (id, name, description, price, active, image_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(productId, input.name, input.description ?? null, input.price, input.active ? 1 : 0, input.imageKey ?? null, now, now));
  }
  input.variants.forEach((variant, index) => {
    if (variant.id) {
      statements.push(db.prepare(`UPDATE variants SET label = ?, image_key = ?, active = ?, sort_order = ? WHERE id = ? AND product_id = ?`)
        .bind(variant.label, variant.imageKey ?? null, variant.active === false ? 0 : 1, index, variant.id, productId));
      return;
    }
    const variantId = crypto.randomUUID();
    const stock = variant.stock ?? 0;
    // Stock starts at 0; the `load` movement below is applied to the variant by the stock_movements_apply trigger.
    statements.push(db.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, image_key, active, sort_order) VALUES (?, ?, ?, 0, 0, ?, ?, ?)`)
      .bind(variantId, productId, variant.label, variant.imageKey ?? null, variant.active === false ? 0 : 1, index));
    if (stock > 0) {
      statements.push(db.prepare(`INSERT INTO stock_movements (id, variant_id, reason, stock_delta, reserved_delta, note, created_at) VALUES (?, ?, 'load', ?, 0, 'Initial stock', ?)`)
        .bind(crypto.randomUUID(), variantId, stock, now));
    }
  });
  await db.batch(statements);
  return { id: productId };
}

export async function deleteProduct(db: Database, id: string, now: string): Promise<'ok' | Failure> {
  if (!(await exists(db, 'products', id))) return 'not_found';
  const history = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM order_items WHERE product_id = ?1)
       + (SELECT COUNT(*) FROM order_item_assignments a JOIN variants v ON v.id = a.variant_id WHERE v.product_id = ?1)
       + (SELECT COUNT(*) FROM stock_movements m JOIN variants v ON v.id = m.variant_id WHERE v.product_id = ?1) AS n`,
  ).bind(id).first<{ n: number }>();
  if ((history?.n ?? 0) > 0) return 'history_exists';
  const referenced = await db.prepare(`SELECT COUNT(*) AS n FROM kit_items WHERE product_id = ?`).bind(id).first<{ n: number }>();
  if ((referenced?.n ?? 0) > 0) return 'kit_reference';
  try {
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) SELECT image_key, ? FROM products WHERE id = ? AND image_key IS NOT NULL`).bind(now, id),
      db.prepare(`INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) SELECT image_key, ? FROM variants WHERE product_id = ? AND image_key IS NOT NULL`).bind(now, id),
      db.prepare(`DELETE FROM variants WHERE product_id = ?`).bind(id),
      db.prepare(`DELETE FROM products WHERE id = ?`).bind(id),
    ]);
  } catch {
    // A concurrent order, movement or kit recipe tripped a foreign key after the checks above.
    return 'history_exists';
  }
  return 'ok';
}

const kitStatements = (db: Database, kitId: string, input: KitInput): Statement[] => [
  db.prepare(`DELETE FROM kit_items WHERE kit_id = ?`).bind(kitId),
  ...input.items.map((item) => db.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES (?, ?, ?)`).bind(kitId, item.productId, item.quantity)),
];

export async function saveKit(db: Database, input: KitInput, now: string, id?: string): Promise<{ id: string } | Failure> {
  const existing = id !== undefined;
  if (existing && !(await exists(db, 'kits', id))) return 'not_found';
  const kitId = id ?? crypto.randomUUID();
  const fields = [input.name, input.size, input.price, input.active ? 1 : 0, input.season ?? null, input.description ?? null, input.imageKey ?? null, input.maxUnits ?? null];
  const statements: Statement[] = existing
    ? [
        queueReplacedImage(db, 'kits', kitId, input.imageKey ?? null, now),
        db.prepare(`UPDATE kits SET name = ?, size = ?, price = ?, active = ?, season = ?, description = ?, image_key = ?, max_units = ?, updated_at = ? WHERE id = ?`).bind(...fields, now, kitId),
      ]
    : [db.prepare(`INSERT INTO kits (name, size, price, active, season, description, image_key, max_units, id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...fields, kitId, now, now)];
  try {
    await db.batch([...statements, ...kitStatements(db, kitId, input)]);
  } catch {
    return 'invalid';
  }
  return { id: kitId };
}

export async function deleteKit(db: Database, id: string, now: string): Promise<'ok' | Failure> {
  if (!(await exists(db, 'kits', id))) return 'not_found';
  const orders = await db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE kit_template_id = ?`).bind(id).first<{ n: number }>();
  if ((orders?.n ?? 0) > 0) return 'history_exists';
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO r2_cleanup_queue (key, created_at) SELECT image_key, ? FROM kits WHERE id = ? AND image_key IS NOT NULL`).bind(now, id),
    db.prepare(`DELETE FROM kit_items WHERE kit_id = ?`).bind(id),
    db.prepare(`DELETE FROM kits WHERE id = ?`).bind(id),
  ]);
  return 'ok';
}

export async function setKitActive(db: Database, id: string, active: boolean, now: string): Promise<'ok' | Failure> {
  if (!(await exists(db, 'kits', id))) return 'not_found';
  await db.prepare(`UPDATE kits SET active = ?, updated_at = ? WHERE id = ?`).bind(active ? 1 : 0, now, id).run();
  return 'ok';
}

export const failureStatus = (failure: Failure): number => (failure === 'not_found' ? 404 : failure === 'invalid' ? 400 : 409);
