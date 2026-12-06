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
