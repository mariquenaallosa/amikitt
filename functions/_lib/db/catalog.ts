import { kitAvailability, type KitAvailability } from '../../../src/domain/availability';
import type { KitTemplate, KitTemplateItem, Product, Variant } from '../../../src/domain/types';

interface Statement {
  bind(...values: unknown[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
}

interface Database {
  prepare(query: string): Statement;
  batch<T = unknown>(statements: Statement[]): Promise<{ results: T[] }[]>;
}

export interface PublicCatalog {
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}

export interface PublicKit {
  kit: KitTemplate;
  items: KitTemplateItem[];
  availability: KitAvailability;
}

export interface ProductRow {
  id: string; name: string; description: string | null; category: string | null;
  price: number; image_key: string | null;
}
export interface VariantRow {
  id: string; product_id: string; label: string; stock: number; reserved: number; image_key: string | null;
}
export interface KitRow {
  id: string; name: string; size: string; price: number; season: string | null;
  description: string | null; image_key: string | null; max_units: number | null;
}
export interface KitItemRow { kit_id: string; product_id: string; quantity: number }

export const imageUrl = (key: string | null): string | undefined => (key ? `/api/images/${key}` : undefined);

export function mapVariant(row: VariantRow): Variant {
  return { id: row.id, productId: row.product_id, label: row.label, photo: imageUrl(row.image_key), stock: row.stock, reserved: row.reserved };
}

export function mapProduct(row: ProductRow, variants: Variant[], active = true): Product {
  return {
    id: row.id, name: row.name, description: row.description ?? undefined, category: row.category ?? undefined,
    price: row.price, active, photo: imageUrl(row.image_key), variants,
  };
}

export function mapKit(row: KitRow, active = true): KitTemplate {
  return {
    id: row.id, name: row.name, size: row.size, price: row.price, active,
    season: row.season ?? undefined, description: row.description ?? undefined,
    photo: imageUrl(row.image_key), maxUnits: row.max_units ?? undefined,
  };
}

const PRODUCTS_SQL = `SELECT id, name, description, category, price, image_key FROM products WHERE active = 1 ORDER BY name, id`;
const VARIANTS_SQL = `SELECT v.id, v.product_id, v.label, v.stock, v.reserved, v.image_key
  FROM variants v JOIN products p ON p.id = v.product_id
  WHERE v.active = 1 AND p.active = 1 AND v.stock - v.reserved > 0
  ORDER BY v.sort_order, v.label`;
const KITS_SQL = `SELECT id, name, size, price, season, description, image_key, max_units FROM kits WHERE active = 1 ORDER BY name, id`;
const KIT_ITEMS_SQL = `SELECT ki.kit_id, ki.product_id, ki.quantity FROM kit_items ki JOIN kits k ON k.id = ki.kit_id WHERE k.active = 1 ORDER BY ki.kit_id, ki.product_id`;

/** Visible catalog: only available variants are exposed, never stock of inactive products. */
export async function listPublicCatalog(db: Database): Promise<PublicCatalog> {
  const [products, variants, kits, kitItems] = await db.batch([
    db.prepare(PRODUCTS_SQL), db.prepare(VARIANTS_SQL), db.prepare(KITS_SQL), db.prepare(KIT_ITEMS_SQL),
  ]);
  const variantsByProduct = new Map<string, Variant[]>();
  for (const row of variants.results as VariantRow[]) {
    const list = variantsByProduct.get(row.product_id) ?? [];
    list.push(mapVariant(row));
    variantsByProduct.set(row.product_id, list);
  }
  return {
    products: (products.results as ProductRow[])
      .filter((row) => variantsByProduct.has(row.id))
      .map((row) => mapProduct(row, variantsByProduct.get(row.id)!)),
    kits: (kits.results as KitRow[]).map((row) => mapKit(row)),
    kitItems: (kitItems.results as KitItemRow[]).map((row) => ({ kitId: row.kit_id, productId: row.product_id, quantity: row.quantity })),
  };
}

export async function getPublicKit(db: Database, id: string): Promise<PublicKit | null> {
  const catalog = await listPublicCatalog(db);
  const kit = catalog.kits.find((candidate) => candidate.id === id);
  if (!kit) return null;
  const items = catalog.kitItems.filter((item) => item.kitId === id);
  return { kit, items, availability: kitAvailability(kit, items, catalog.products) };
}
