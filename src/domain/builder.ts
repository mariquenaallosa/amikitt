import { availableStock, productAvailable } from './availability';
import type { CustomKitLine } from './pricing';
import type { KitTemplateItem, Product } from './types';

/** Products per page in the builder grid. Pagination only shows above this. */
export const PAGE_SIZE = 12;

/** Lowercase, accent-free, single-spaced text for forgiving search. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Keeps the products whose name or variant labels contain every word of the
 * query (accent- and case-insensitive). A blank query keeps everything.
 */
export function filterProducts(products: Product[], query: string): Product[] {
  const words = normalizeText(query).split(' ').filter(Boolean);
  if (words.length === 0) return products;
  return products.filter((product) => {
    const haystack = normalizeText([product.name, ...product.variants.map((v) => v.label)].join(' '));
    return words.every((word) => haystack.includes(word));
  });
}

export interface Page<T> {
  items: T[];
  page: number;
  pageCount: number;
  total: number;
  /** True only when the total exceeds the page size. */
  showPagination: boolean;
}

/** Slices one page (1-based). Out-of-range pages are clamped. */
export function paginate<T>(items: T[], page: number, pageSize: number = PAGE_SIZE): Page<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(pageCount, Math.max(1, Math.trunc(page) || 1));
  const start = (current - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: current,
    pageCount,
    total,
    showPagination: total > pageSize,
  };
}

/** Units of one product in the box, adding up every variant line of it. */
export function quantityOf(lines: CustomKitLine[], productId: string): number {
  return lines.reduce((sum, line) => (line.productId === productId ? sum + line.quantity : sum), 0);
}

/** Units of one variant of a product; without a variant, the line that has none yet. */
export function lineQuantity(lines: CustomKitLine[], productId: string, variantId?: string): number {
  return lines.find((line) => line.productId === productId && line.variantId === variantId)?.quantity ?? 0;
}

export function totalUnits(lines: CustomKitLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

/**
 * Sets the quantity of one line, clamped to 0..max. A line is a product plus, optionally, the variant
 * the customer chose, so one product can have several lines (3 lavender and 2 aloe). Zero removes it.
 * Returns a new array; new lines go to the end so the box keeps its order.
 */
export function setLineQuantity(
  lines: CustomKitLine[],
  productId: string,
  quantity: number,
  max: number,
  variantId?: string,
): CustomKitLine[] {
  const next = Math.min(Math.max(0, Math.trunc(quantity) || 0), Math.max(0, max));
  const same = (line: CustomKitLine) => line.productId === productId && line.variantId === variantId;
  const updated: CustomKitLine = { productId, quantity: next, ...(variantId ? { variantId } : {}) };
  if (next === 0) return lines.filter((line) => !same(line));
  if (!lines.some(same)) return [...lines, updated];
  return lines.map((line) => (same(line) ? updated : line));
}

export interface LineAdjustment {
  productId: string;
  wanted: number;
  got: number;
}

export interface ReconcileResult {
  lines: CustomKitLine[];
  /** Lines that had to shrink or disappear because of stock or catalog changes. */
  adjustments: LineAdjustment[];
}

/**
 * Makes saved or copied lines safe against the current catalog: merges duplicates, ignores invalid
 * quantities, clamps each variant line to that variant's stock (a line without variant to what is left
 * of the product) and drops unknown, inactive or sold-out products. A chosen variant that ran out
 * becomes a line without variant. Reports what changed, per product.
 */
export function reconcileLines(lines: CustomKitLine[], products: Product[]): ReconcileResult {
  const byId = new Map(products.map((p) => [p.id, p]));
  // Product -> variant ("" for none) -> wanted units, in first-seen order.
  const wanted = new Map<string, Map<string, number>>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) continue;
    const perVariant = wanted.get(line.productId) ?? new Map<string, number>();
    const key = line.variantId ?? '';
    perVariant.set(key, (perVariant.get(key) ?? 0) + line.quantity);
    wanted.set(line.productId, perVariant);
  }

  const result: CustomKitLine[] = [];
  const adjustments: LineAdjustment[] = [];
  for (const [productId, perVariant] of wanted) {
    const product = byId.get(productId);
    const usable = product && product.active && product.variants.length > 0;
    const total = [...perVariant.values()].reduce((sum, quantity) => sum + quantity, 0);
    const kept: CustomKitLine[] = [];
    let left = usable ? productAvailable(product) : 0;
    let loose = perVariant.get('') ?? 0;
    for (const [variantKey, quantity] of perVariant) {
      if (variantKey === '') continue;
      const variant = usable ? product.variants.find((candidate) => candidate.id === variantKey) : undefined;
      const stock = variant ? availableStock(variant) : 0;
      if (variant && stock > 0) {
        const got = Math.min(quantity, stock);
        kept.push({ productId, quantity: got, variantId: variant.id });
        left -= got;
      } else {
        loose += quantity; // The variant is gone or sold out: the units keep their place without it.
      }
    }
    const looseGot = Math.min(loose, Math.max(0, left));
    if (looseGot > 0) kept.push({ productId, quantity: looseGot });
    const got = kept.reduce((sum, line) => sum + line.quantity, 0);
    result.push(...kept);
    if (got < total) adjustments.push({ productId, wanted: total, got });
  }
  return { lines: result, adjustments };
}

/** Copies a pre-designed kit recipe (product + quantity) as builder lines. */
export function baseLinesFromKit(
  kitId: string,
  items: KitTemplateItem[],
  products: Product[],
): ReconcileResult {
  const recipe = items
    .filter((item) => item.kitId === kitId)
    .map((item) => ({ productId: item.productId, quantity: item.quantity }));
  return reconcileLines(recipe, products);
}

/** Customer-facing sentence explaining what changed in the box, or '' if nothing did. */
export function describeAdjustments(adjustments: LineAdjustment[], products: Product[]): string {
  if (adjustments.length === 0) return '';
  const names = new Map(products.map((p) => [p.id, p.name]));
  const parts = adjustments.map(({ productId, wanted, got }) => {
    const name = names.get(productId);
    if (!name) return 'Un producto: ya no está disponible, lo sacamos';
    if (got === 0) return `${name}: sin stock, lo sacamos`;
    return `${name}: pediste ${wanted} y quedan ${got}`;
  });
  return `Ajustamos la caja al stock de hoy. ${parts.join('; ')}.`;
}
