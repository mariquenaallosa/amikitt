import { describe, expect, it } from 'vitest';
import {
  availabilityLabel,
  groupKitsBySize,
  kitPhoto,
  kitRecipe,
  sortKitsBySize,
  startingPriceBySize,
} from './kits';
import type { KitTemplate, KitTemplateItem, Product } from './types';

function kit(partial: Partial<KitTemplate> & { id: string }): KitTemplate {
  return { name: partial.id, size: 'Mini', price: 1000, active: true, ...partial };
}

function product(id: string, name: string): Product {
  return { id, name, price: 0, active: true, variants: [] };
}

describe('sortKitsBySize', () => {
  it('orders Mini, Medio, Premium, then unknown sizes, keeping input order within a size', () => {
    const kits = [
      kit({ id: 'p1', size: 'Premium' }),
      kit({ id: 'x1', size: 'Gigante' }),
      kit({ id: 'm2', size: 'Medio' }),
      kit({ id: 'n1', size: 'Mini' }),
      kit({ id: 'm1', size: 'Medio' }),
    ];
    expect(sortKitsBySize(kits).map((k) => k.id)).toEqual(['n1', 'm2', 'm1', 'p1', 'x1']);
  });

  it('does not mutate the input', () => {
    const kits = [kit({ id: 'b', size: 'Premium' }), kit({ id: 'a', size: 'Mini' })];
    sortKitsBySize(kits);
    expect(kits.map((k) => k.id)).toEqual(['b', 'a']);
  });

  it('drops inactive kits only when asked', () => {
    const kits = [kit({ id: 'a' }), kit({ id: 'b', active: false })];
    expect(sortKitsBySize(kits).map((k) => k.id)).toEqual(['a', 'b']);
    expect(sortKitsBySize(kits, { activeOnly: true }).map((k) => k.id)).toEqual(['a']);
  });
});

describe('groupKitsBySize', () => {
  it('groups in size order and skips empty sizes', () => {
    const groups = groupKitsBySize([
      kit({ id: 'p1', size: 'Premium' }),
      kit({ id: 'n1', size: 'Mini' }),
      kit({ id: 'n2', size: 'Mini' }),
    ]);
    expect(groups.map((g) => g.size)).toEqual(['Mini', 'Premium']);
    expect(groups[0].kits.map((k) => k.id)).toEqual(['n1', 'n2']);
  });
});

describe('startingPriceBySize', () => {
  it('returns the lowest price of each size', () => {
    const result = startingPriceBySize([
      kit({ id: 'a', size: 'Mini', price: 15000 }),
      kit({ id: 'b', size: 'Mini', price: 14000 }),
      kit({ id: 'c', size: 'Premium', price: 30000 }),
    ]);
    expect(result).toEqual([
      { size: 'Mini', price: 14000 },
      { size: 'Premium', price: 30000 },
    ]);
  });
});

describe('kitPhoto', () => {
  it('returns the kit photo when present', () => {
    expect(kitPhoto(kit({ id: 'a', photo: '/img/a.jpg' }))).toBe('/img/a.jpg');
  });

  it('returns null when the kit has no photo, so the page shows the placeholder', () => {
    expect(kitPhoto(kit({ id: 'a' }))).toBeNull();
    expect(kitPhoto(kit({ id: 'a', photo: '  ' }))).toBeNull();
  });
});

describe('kitRecipe', () => {
  const products = [product('p1', 'Crema'), product('p2', 'Jabón')];
  const items: KitTemplateItem[] = [
    { kitId: 'k1', productId: 'p1', quantity: 2 },
    { kitId: 'k1', productId: 'p2', quantity: 1 },
    { kitId: 'k2', productId: 'p1', quantity: 5 },
  ];

  it('lists product names and quantities for one kit only', () => {
    expect(kitRecipe('k1', items, products)).toEqual([
      { productId: 'p1', name: 'Crema', quantity: 2 },
      { productId: 'p2', name: 'Jabón', quantity: 1 },
    ]);
  });

  it('skips items whose product is unknown', () => {
    expect(
      kitRecipe('k1', [{ kitId: 'k1', productId: 'zz', quantity: 1 }], products),
    ).toEqual([]);
  });
});

describe('availabilityLabel', () => {
  it('uses the shop wording for both states', () => {
    expect(availabilityLabel(true)).toBe('Disponible');
    expect(availabilityLabel(false)).toBe('Sin stock');
  });
});
