import { describe, expect, it } from 'vitest';
import { summaryFromKit, summaryFromLines, summaryFromOrder } from './model';
import { createKitOrder } from '../../domain';
import { kit, recipe, product, variant } from '../../domain/fixtures';

const products = [
  { ...product('balm', [variant('b1', 'balm', 5)], 'Bálsamo', 3000), example: true },
  product('mouthwash', [variant('m1', 'mouthwash', 5)], 'Enjuague', 2000),
];

describe('order summary model', () => {
  it('a pre-designed kit shows the fixed kit price and the recipe without line prices', () => {
    const model = summaryFromKit(kit, recipe, products);
    expect(model.kind).toBe('kit');
    expect(model.title).toBe('Test kit');
    expect(model.total).toBe(15000);
    expect(model.lines.map((l) => [l.name, l.quantity, l.unitPrice])).toEqual([
      ['Bálsamo', 1, undefined],
      ['Enjuague', 2, undefined],
    ]);
    expect(model.lines[0].example).toBe(true);
  });

  it('a custom kit sums the lines and shows unit prices', () => {
    const model = summaryFromLines(
      [
        { productId: 'balm', quantity: 2 },
        { productId: 'mouthwash', quantity: 1 },
      ],
      products,
    );
    expect(model.kind).toBe('custom');
    expect(model.total).toBe(8000);
    expect(model.lines[0].unitPrice).toBe(3000);
  });

  it('a custom kit with an unknown product still renders and leaves it out of the total', () => {
    const model = summaryFromLines([{ productId: 'ghost', quantity: 1 }, { productId: 'balm', quantity: 1 }], products);
    expect(model.total).toBe(3000);
    expect(model.lines[0].name).toBe('Producto que ya no está');
  });

  it('a custom kit line shows the variant the customer chose', () => {
    const withVariants = [product('balm', [variant('aloe', 'balm', 5), variant('coco', 'balm', 5)], 'Bálsamo', 3000)];
    const model = summaryFromLines([{ productId: 'balm', quantity: 1, variantId: 'coco' }], withVariants);
    expect(model.lines[0].variant).toBe('coco');
  });

  it('a custom kit line without a chosen variant shows none', () => {
    const model = summaryFromLines([{ productId: 'balm', quantity: 1 }], products);
    expect(model.lines[0].variant).toBeUndefined();
  });

  it('a saved order shows the variants the customer chose, not the ones the system assigned', () => {
    const base = createKitOrder(kit, recipe, products, { customerName: 'A', fulfillment: 'pickup', paymentMethod: 'cash' }, {
      id: 'ord-2',
      code: 'AK-BBBB',
      now: '2026-11-30T00:00:00.000Z',
    });
    const order = {
      ...base,
      kind: 'custom' as const,
      items: [
        { productId: 'balm', productName: 'Bálsamo', quantity: 2, unitPrice: 3000, assignments: [{ variantId: 'b1', variantLabel: 'Aloe', quantity: 2, selectedBy: 'customer' as const }] },
        { productId: 'mouthwash', productName: 'Enjuague', quantity: 1, unitPrice: 2000, assignments: [{ variantId: 'm1', variantLabel: 'Menta', quantity: 1, selectedBy: 'system' as const }] },
      ],
    };
    const model = summaryFromOrder(order, products);
    expect(model.lines.map((l) => l.variant)).toEqual(['Aloe', undefined]);
  });

  it('two variants of one product are two lines with their own keys', () => {
    const lip = [product('lip', [variant('aloe', 'lip', 5), variant('coco', 'lip', 5)], 'Bálsamo', 3000)];
    const model = summaryFromLines(
      [
        { productId: 'lip', quantity: 3, variantId: 'aloe' },
        { productId: 'lip', quantity: 2, variantId: 'coco' },
      ],
      lip,
    );
    expect(model.lines.map((l) => [l.variant, l.quantity])).toEqual([['aloe', 3], ['coco', 2]]);
    expect(new Set(model.lines.map((l) => l.key)).size).toBe(2);
    expect(model.total).toBe(15000);
  });

  it('a saved order shows one line per variant the customer chose', () => {
    const base = createKitOrder(kit, recipe, products, { customerName: 'A', fulfillment: 'pickup', paymentMethod: 'cash' }, {
      id: 'ord-3',
      code: 'AK-CCCC',
      now: '2026-11-30T00:00:00.000Z',
    });
    const order = {
      ...base,
      kind: 'custom' as const,
      items: [
        {
          productId: 'balm',
          productName: 'Bálsamo',
          quantity: 5,
          unitPrice: 3000,
          assignments: [
            { variantId: 'b1', variantLabel: 'Lavanda', quantity: 3, selectedBy: 'customer' as const },
            { variantId: 'b2', variantLabel: 'Aloe', quantity: 2, selectedBy: 'customer' as const },
          ],
        },
      ],
    };
    const model = summaryFromOrder(order, products);
    expect(model.lines.map((l) => [l.name, l.variant, l.quantity])).toEqual([
      ['Bálsamo', 'Lavanda', 3],
      ['Bálsamo', 'Aloe', 2],
    ]);
    expect(new Set(model.lines.map((l) => l.key)).size).toBe(2);
  });

  it('rebuilds the summary from a saved order', () => {
    const order = createKitOrder(kit, recipe, products, { customerName: 'A', fulfillment: 'pickup', paymentMethod: 'cash' }, {
      id: 'ord-1',
      code: 'AK-AAAA',
      now: '2026-11-30T00:00:00.000Z',
    });
    const model = summaryFromOrder(order, products);
    expect(model.kind).toBe('kit');
    expect(model.total).toBe(15000);
    expect(model.lines).toHaveLength(2);
  });
});
