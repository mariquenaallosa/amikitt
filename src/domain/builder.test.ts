import { describe, expect, it } from 'vitest';
import {
  PAGE_SIZE,
  baseLinesFromKit,
  describeAdjustments,
  filterProducts,
  normalizeText,
  paginate,
  quantityOf,
  reconcileLines,
  setLineQuantity,
  totalUnits,
} from './builder';
import { product, variant } from './fixtures';
import type { KitTemplateItem, Product } from './types';

const lip: Product = product(
  'lip',
  [variant('lip-coco', 'lip', 3), variant('lip-lav', 'lip', 2)],
  'Bálsamo labial',
);
lip.variants[0].label = 'Coco';
lip.variants[1].label = 'Lavanda';
const cream = product('cream', [variant('cream-a', 'cream', 4)], 'Crema para manos');
const soldOut = product('gone', [variant('gone-a', 'gone', 2, 2)], 'Agotado');
const inactive: Product = { ...product('off', [variant('off-a', 'off', 9)], 'Inactivo'), active: false };

describe('normalizeText', () => {
  it('lowercases, strips accents and collapses whitespace', () => {
    expect(normalizeText('  Bálsamo   LABIAL ')).toBe('balsamo labial');
    expect(normalizeText('Limón')).toBe('limon');
  });
});

describe('filterProducts', () => {
  const all = [lip, cream, soldOut];

  it('returns everything for an empty or blank query', () => {
    expect(filterProducts(all, '')).toEqual(all);
    expect(filterProducts(all, '   ')).toEqual(all);
  });

  it('matches by name ignoring case and accents', () => {
    expect(filterProducts(all, 'BALSAMO').map((p) => p.id)).toEqual(['lip']);
  });

  it('matches by variant label', () => {
    expect(filterProducts(all, 'lavanda').map((p) => p.id)).toEqual(['lip']);
  });

  it('requires every word of the query to match', () => {
    expect(filterProducts(all, 'crema manos').map((p) => p.id)).toEqual(['cream']);
    expect(filterProducts(all, 'crema coco')).toEqual([]);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterProducts(all, 'zzz')).toEqual([]);
  });
});

describe('paginate', () => {
  const items = Array.from({ length: 30 }, (_, i) => i + 1);

  it('uses a page size of 12', () => {
    expect(PAGE_SIZE).toBe(12);
  });

  it('slices the requested page', () => {
    const page = paginate(items, 2, 12);
    expect(page.items).toEqual(items.slice(12, 24));
    expect(page.pageCount).toBe(3);
    expect(page.showPagination).toBe(true);
  });

  it('clamps out-of-range pages', () => {
    expect(paginate(items, 99, 12).page).toBe(3);
    expect(paginate(items, -4, 12).page).toBe(1);
  });

  it('hides pagination when the count does not exceed the page size', () => {
    expect(paginate(items.slice(0, 12), 1, 12).showPagination).toBe(false);
    expect(paginate(items.slice(0, 13), 1, 12).showPagination).toBe(true);
  });

  it('handles an empty list', () => {
    const page = paginate([], 1, 12);
    expect(page).toMatchObject({ items: [], page: 1, pageCount: 1, total: 0, showPagination: false });
  });

  it('defaults to PAGE_SIZE', () => {
    expect(paginate(items, 1).items).toHaveLength(PAGE_SIZE);
  });
});

describe('setLineQuantity', () => {
  it('adds a new line at the end', () => {
    expect(setLineQuantity([{ productId: 'a', quantity: 1 }], 'b', 1, 5)).toEqual([
      { productId: 'a', quantity: 1 },
      { productId: 'b', quantity: 1 },
    ]);
  });

  it('updates an existing line in place', () => {
    const lines = [
      { productId: 'a', quantity: 1 },
      { productId: 'b', quantity: 1 },
    ];
    expect(setLineQuantity(lines, 'a', 3, 5)[0]).toEqual({ productId: 'a', quantity: 3 });
  });

  it('clamps to max and removes the line at zero or below', () => {
    expect(setLineQuantity([], 'a', 9, 4)).toEqual([{ productId: 'a', quantity: 4 }]);
    expect(setLineQuantity([{ productId: 'a', quantity: 2 }], 'a', 0, 4)).toEqual([]);
    expect(setLineQuantity([{ productId: 'a', quantity: 2 }], 'a', -1, 4)).toEqual([]);
  });

  it('never adds a line when max is zero and does not mutate the input', () => {
    const lines = [{ productId: 'a', quantity: 1 }];
    expect(setLineQuantity(lines, 'z', 1, 0)).toEqual(lines);
    expect(lines).toEqual([{ productId: 'a', quantity: 1 }]);
  });
});

describe('quantityOf and totalUnits', () => {
  const lines = [
    { productId: 'a', quantity: 2 },
    { productId: 'b', quantity: 3 },
  ];
  it('reads a product quantity, zero when absent', () => {
    expect(quantityOf(lines, 'b')).toBe(3);
    expect(quantityOf(lines, 'x')).toBe(0);
  });
  it('sums units', () => {
    expect(totalUnits(lines)).toBe(5);
    expect(totalUnits([])).toBe(0);
  });
});

describe('reconcileLines', () => {
  const catalog = [lip, cream, soldOut, inactive];

  it('keeps valid lines untouched', () => {
    const result = reconcileLines([{ productId: 'cream', quantity: 2 }], catalog);
    expect(result.lines).toEqual([{ productId: 'cream', quantity: 2 }]);
    expect(result.adjustments).toEqual([]);
  });

  it('clamps to summed available stock and reports it', () => {
    const result = reconcileLines([{ productId: 'lip', quantity: 9 }], catalog);
    expect(result.lines).toEqual([{ productId: 'lip', quantity: 5 }]);
    expect(result.adjustments).toEqual([{ productId: 'lip', wanted: 9, got: 5 }]);
  });

  it('drops zero-stock, inactive and unknown products and reports them', () => {
    const result = reconcileLines(
      [
        { productId: 'gone', quantity: 1 },
        { productId: 'off', quantity: 1 },
        { productId: 'nope', quantity: 1 },
      ],
      catalog,
    );
    expect(result.lines).toEqual([]);
    expect(result.adjustments.map((a) => a.productId)).toEqual(['gone', 'off', 'nope']);
    expect(result.adjustments.every((a) => a.got === 0)).toBe(true);
  });

  it('ignores invalid quantities silently and merges duplicates', () => {
    const result = reconcileLines(
      [
        { productId: 'cream', quantity: 1 },
        { productId: 'cream', quantity: 2 },
        { productId: 'lip', quantity: 0 },
        { productId: 'lip', quantity: Number.NaN },
      ],
      catalog,
    );
    expect(result.lines).toEqual([{ productId: 'cream', quantity: 3 }]);
  });
});

describe('lines per variant', () => {
  const mix = product('mix', [variant('mix-a', 'mix', 2, 2), variant('mix-b', 'mix', 3)], 'Mix');

  it('setLineQuantity keeps one line per product and variant', () => {
    let lines = setLineQuantity([], 'lip', 3, 3, 'lip-lav');
    lines = setLineQuantity(lines, 'lip', 2, 3, 'lip-coco');
    expect(lines).toEqual([
      { productId: 'lip', quantity: 3, variantId: 'lip-lav' },
      { productId: 'lip', quantity: 2, variantId: 'lip-coco' },
    ]);
    expect(setLineQuantity(lines, 'lip', 1, 3, 'lip-lav')[0]).toEqual({ productId: 'lip', quantity: 1, variantId: 'lip-lav' });
    expect(setLineQuantity(lines, 'lip', 0, 3, 'lip-lav')).toEqual([{ productId: 'lip', quantity: 2, variantId: 'lip-coco' }]);
  });

  it('quantityOf adds up every variant of the product', () => {
    const lines = [
      { productId: 'lip', quantity: 3, variantId: 'lip-lav' },
      { productId: 'lip', quantity: 2, variantId: 'lip-coco' },
    ];
    expect(quantityOf(lines, 'lip')).toBe(5);
  });

  it('reconcileLines keeps each variant line and clamps it to that variant stock', () => {
    const result = reconcileLines(
      [
        { productId: 'lip', quantity: 3, variantId: 'lip-lav' },
        { productId: 'lip', quantity: 2, variantId: 'lip-coco' },
      ],
      [lip],
    );
    expect(result.lines).toEqual([
      { productId: 'lip', quantity: 2, variantId: 'lip-lav' },
      { productId: 'lip', quantity: 2, variantId: 'lip-coco' },
    ]);
    expect(result.adjustments).toEqual([{ productId: 'lip', wanted: 5, got: 4 }]);
  });

  it('reconcileLines falls back to a line without variant when the chosen one has no stock', () => {
    const result = reconcileLines([{ productId: 'mix', quantity: 2, variantId: 'mix-a' }], [mix]);
    expect(result.lines).toEqual([{ productId: 'mix', quantity: 2 }]);
    expect(result.adjustments).toEqual([]);
  });
});

describe('baseLinesFromKit', () => {
  const items: KitTemplateItem[] = [
    { kitId: 'k', productId: 'lip', quantity: 1 },
    { kitId: 'k', productId: 'cream', quantity: 6 },
    { kitId: 'other', productId: 'gone', quantity: 1 },
  ];

  it('copies only the recipe of that kit, clamped to stock', () => {
    const result = baseLinesFromKit('k', items, [lip, cream, soldOut]);
    expect(result.lines).toEqual([
      { productId: 'lip', quantity: 1 },
      { productId: 'cream', quantity: 4 },
    ]);
    expect(result.adjustments).toEqual([{ productId: 'cream', wanted: 6, got: 4 }]);
  });

  it('returns nothing for a kit without items', () => {
    expect(baseLinesFromKit('missing', items, [lip]).lines).toEqual([]);
  });
});

describe('describeAdjustments', () => {
  it('returns an empty string when nothing changed', () => {
    expect(describeAdjustments([], [lip])).toBe('');
  });

  it('names clamped and sold-out products in Argentine Spanish', () => {
    const text = describeAdjustments(
      [
        { productId: 'cream', wanted: 6, got: 4 },
        { productId: 'gone', wanted: 1, got: 0 },
        { productId: 'nope', wanted: 1, got: 0 },
      ],
      [cream, soldOut],
    );
    expect(text).toBe(
      'Ajustamos la caja al stock de hoy. Crema para manos: pediste 6 y quedan 4; Agotado: sin stock, lo sacamos; Un producto: ya no está disponible, lo sacamos.',
    );
  });
});
