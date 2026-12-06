import { describe, expect, it } from 'vitest';
import { customKitTotal, formatARS, productPrice } from './pricing';
import type { Product } from './types';

const cream: Product = {
  id: 'cream',
  name: 'Crema',
  price: 4500,
  active: true,
  variants: [{ id: 'c1', productId: 'cream', label: 'Coco', stock: 5, reserved: 0 }],
};
const balm: Product = {
  id: 'balm',
  name: 'Bálsamo',
  price: 3000,
  active: true,
  variants: [
    { id: 'b1', productId: 'balm', label: 'Menta', stock: 5, reserved: 0 },
    { id: 'b2', productId: 'balm', label: 'Coco', stock: 5, reserved: 0 },
  ],
};

describe('productPrice', () => {
  it('returns the single product price', () => {
    expect(productPrice(balm)).toBe(3000);
  });
});

describe('customKitTotal', () => {
  it('is the plain sum of products, with no box fee', () => {
    const total = customKitTotal(
      [
        { productId: 'cream', quantity: 1 },
        { productId: 'balm', quantity: 2 },
      ],
      [cream, balm],
    );
    expect(total).toBe(4500 + 3000 * 2);
  });

  it('is zero for an empty kit', () => {
    expect(customKitTotal([], [cream])).toBe(0);
  });

  it('throws for an unknown product instead of silently undercounting', () => {
    expect(() => customKitTotal([{ productId: 'ghost', quantity: 1 }], [cream])).toThrow(/ghost/);
  });
});

describe('formatARS', () => {
  it('groups thousands with dots and prefixes the peso sign', () => {
    expect(formatARS(15000)).toBe('$15.000');
    expect(formatARS(1234567)).toBe('$1.234.567');
    expect(formatARS(950)).toBe('$950');
    expect(formatARS(0)).toBe('$0');
  });
});
