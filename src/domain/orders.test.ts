import { describe, expect, it } from 'vitest';
import {
  advanceOrder,
  allocateVariants,
  buildOrderDraft,
  cancelOrder,
  confirmOrder,
  createCustomOrder,
  createKitOrder,
  priceFreeze,
} from './orders';
import { availableStock } from './availability';
import { kit, product, recipe, variant } from './fixtures';
import type { Order, Product } from './types';

const NOW = '2026-11-30T12:00:00.000Z';
const meta = { id: 'o1', code: 'AK-TEST', now: NOW };
const customer = {
  customerName: 'Sofi',
  fulfillment: 'pickup' as const,
  paymentMethod: 'transfer' as const,
};

function catalog(): Product[] {
  return [
    product('balm', [
      variant('balm-coco', 'balm', 2),
      variant('balm-aloe', 'balm', 1),
    ], 'balm', 3000),
    product('mouthwash', [variant('mw-mint', 'mouthwash', 4)], 'mouthwash', 2000),
  ];
}

function pendingKitOrder(): Order {
  return createKitOrder(kit, recipe, catalog(), customer, meta);
}

const goodAssignments = {
  balm: [{ variantId: 'balm-coco', variantLabel: 'balm-coco', quantity: 1, selectedBy: 'admin' as const }],
  mouthwash: [{ variantId: 'mw-mint', variantLabel: 'mw-mint', quantity: 2, selectedBy: 'admin' as const }],
};

describe('allocateVariants', () => {
  it('allocates only available variants and reports an incomplete allocation', () => {
    const product: Product = {
      id: 'p1', name: 'Crema', price: 1000, active: true,
      variants: [
        { id: 'v1', productId: 'p1', label: 'Coco', stock: 1, reserved: 1 },
        { id: 'v2', productId: 'p1', label: 'Vainilla', stock: 2, reserved: 0 },
      ],
    };
    expect(allocateVariants(product, 2)).toEqual([{ variantId: 'v2', variantLabel: 'Vainilla', quantity: 2, selectedBy: 'system' }]);
    expect(allocateVariants(product, 3)).toBeNull();
    expect(allocateVariants(product, 1, 'v2')).toEqual([{ variantId: 'v2', variantLabel: 'Vainilla', quantity: 1, selectedBy: 'customer' }]);
    expect(allocateVariants(product, 1, 'v1')).toBeNull();
  });
});

function stockOf(products: Product[], variantId: string) {
  const v = products.flatMap((p) => p.variants).find((x) => x.id === variantId)!;
  return { stock: v.stock, reserved: v.reserved, available: availableStock(v) };
}

describe('createKitOrder', () => {
  it('stores a Pending order with the fixed kit price and the recipe items', () => {
    const order = pendingKitOrder();
    expect(order.status).toBe('Pending');
    expect(order.kind).toBe('kit');
    expect(order.code).toBe('AK-TEST');
    expect(order.total).toBe(15000);
    expect(order.items.map((i) => [i.productId, i.quantity])).toEqual([
      ['balm', 1],
      ['mouthwash', 2],
    ]);
  });

  it('does not reserve any stock', () => {
    const products = catalog();
    createKitOrder(kit, recipe, products, customer, meta);
    expect(stockOf(products, 'balm-coco').reserved).toBe(0);
  });

  it('requires an address for delivery', () => {
    expect(() =>
      createKitOrder(kit, recipe, catalog(), { ...customer, fulfillment: 'delivery' }, meta),
    ).toThrow(/address/i);
  });
});

describe('buildOrderDraft with several variants of one product', () => {
  const base = { source: { type: 'custom' as const }, products: catalog(), kits: [], kitItems: [] };

  it('turns two variant lines into one item split across them', () => {
    const result = buildOrderDraft({
      ...base,
      lines: [
        { productId: 'balm', quantity: 2, variantId: 'balm-coco' },
        { productId: 'balm', quantity: 1, variantId: 'balm-aloe' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.items).toHaveLength(1);
    expect(result.draft.items[0].quantity).toBe(3);
    expect(result.draft.items[0].assignments).toEqual([
      { variantId: 'balm-coco', variantLabel: 'balm-coco', quantity: 2, selectedBy: 'customer' },
      { variantId: 'balm-aloe', variantLabel: 'balm-aloe', quantity: 1, selectedBy: 'customer' },
    ]);
    expect(result.draft.total).toBe(9000);
  });

  it('adds the lines of the same variant together', () => {
    const result = buildOrderDraft({
      ...base,
      lines: [
        { productId: 'balm', quantity: 1, variantId: 'balm-coco' },
        { productId: 'balm', quantity: 1, variantId: 'balm-coco' },
      ],
    });
    expect(result.ok && result.draft.items[0].assignments).toEqual([
      { variantId: 'balm-coco', variantLabel: 'balm-coco', quantity: 2, selectedBy: 'customer' },
    ]);
  });

  it('refuses a variant line beyond that variant stock even if the product has more in total', () => {
    const result = buildOrderDraft({ ...base, lines: [{ productId: 'balm', quantity: 2, variantId: 'balm-aloe' }] });
    expect(result).toEqual({ ok: false, code: 'insufficient_stock' });
  });

  it('still asks for a variant on every custom line', () => {
    const result = buildOrderDraft({ ...base, lines: [{ productId: 'balm', quantity: 1, variantId: 'balm-coco' }, { productId: 'balm', quantity: 1 }] });
    expect(result).toEqual({ ok: false, code: 'variant_required' });
  });
});

describe('buildOrderDraft with several predefined kits', () => {
  const otherKit = { ...kit, id: 'kit-other', name: 'Other kit', price: 8000 };
  const products = [
    product('balm', [variant('balm-coco', 'balm', 3)], 'Bálsamo', 3000),
    product('mouthwash', [variant('mw-mint', 'mouthwash', 10)], 'Enjuague', 2000),
  ];
  const kitItems = [...recipe, { kitId: 'kit-other', productId: 'balm', quantity: 1 }, { kitId: 'kit-other', productId: 'mouthwash', quantity: 1 }];

  it('combines repeated and mixed kits, snapshots every box dedication and aggregates stock', () => {
    const result = buildOrderDraft({
      source: {
        type: 'kits',
        boxes: [
          { kitId: 'kit-test', dedication: '  Para vos  ' },
          { kitId: 'kit-test', dedication: 'Gracias' },
          { kitId: 'kit-other' },
        ],
      },
      lines: [],
      products,
      kits: [kit, otherKit],
      kitItems,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.kind).toBe('kit');
    expect(result.draft.total).toBe(15000 * 2 + 8000);
    expect(result.draft.kitBoxes).toEqual([
      { kitTemplateId: 'kit-test', kitName: 'Test kit', kitPrice: 15000, dedication: 'Para vos', sortOrder: 0 },
      { kitTemplateId: 'kit-test', kitName: 'Test kit', kitPrice: 15000, dedication: 'Gracias', sortOrder: 1 },
      { kitTemplateId: 'kit-other', kitName: 'Other kit', kitPrice: 8000, sortOrder: 2 },
    ]);
    expect(result.draft.items.map((item) => [item.productId, item.quantity])).toEqual([
      ['balm', 3],
      ['mouthwash', 5],
    ]);
    expect(result.draft.items.every((item) => item.assignments.every((a) => a.selectedBy === 'system'))).toBe(true);
  });

  it('rejects an empty or unknown multi-kit order and aggregated shortages', () => {
    const base = { lines: [], products, kits: [kit, otherKit], kitItems };
    expect(buildOrderDraft({ ...base, source: { type: 'kits', boxes: [] } })).toEqual({ ok: false, code: 'unknown_kit' });
    expect(buildOrderDraft({ ...base, source: { type: 'kits', boxes: [{ kitId: 'missing' }] } })).toEqual({ ok: false, code: 'unknown_kit' });
    const scarce = [product('balm', [variant('balm-coco', 'balm', 2)], 'Bálsamo', 3000), products[1]];
    expect(buildOrderDraft({ ...base, products: scarce, source: { type: 'kits', boxes: [{ kitId: 'kit-test' }, { kitId: 'kit-test' }, { kitId: 'kit-other' }] } })).toEqual({ ok: false, code: 'insufficient_stock' });
  });

  it('builds one mixed order from predefined boxes plus a personalized box', () => {
    const result = buildOrderDraft({
      source: { type: 'mixed', boxes: [{ kitId: 'kit-test', dedication: 'Para vos' }], dedication: 'Para la custom' },
      lines: [{ productId: 'balm', quantity: 1, variantId: 'balm-coco' }],
      products,
      kits: [kit, otherKit],
      kitItems,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.kind).toBe('kit');
    expect(result.draft.total).toBe(15000 + 3000);
    expect(result.draft.customTotal).toBe(3000);
    expect(result.draft.customDedication).toBe('Para la custom');
    expect(result.draft.kitBoxes).toEqual([{ kitTemplateId: 'kit-test', kitName: 'Test kit', kitPrice: 15000, dedication: 'Para vos', sortOrder: 0 }]);
    expect(result.draft.items.map((item) => [item.productId, item.quantity])).toEqual([['balm', 2], ['mouthwash', 2]]);
    expect(result.draft.items[0].assignments).toEqual([
      expect.objectContaining({ selectedBy: 'customer', variantId: 'balm-coco', quantity: 2 }),
    ]);
  });

  it('rejects a mixed order whose consolidated demand exceeds one variant', () => {
    const scarce = [product('balm', [variant('balm-coco', 'balm', 2)], 'Bálsamo', 3000), products[1]];
    expect(buildOrderDraft({
      source: { type: 'mixed', boxes: [{ kitId: 'kit-test' }, { kitId: 'kit-test' }] },
      lines: [{ productId: 'balm', quantity: 1, variantId: 'balm-coco' }],
      products: scarce, kits: [kit, otherKit], kitItems,
    })).toEqual({ ok: false, code: 'insufficient_stock' });
  });

  it('allocates predefined units to other variants when the custom variant is spoken for', () => {
    const twoVariants = [product('balm', [variant('balm-coco', 'balm', 2), variant('balm-lav', 'balm', 2)], 'Bálsamo', 3000), products[1]];
    const result = buildOrderDraft({
      source: { type: 'mixed', boxes: [{ kitId: 'kit-test' }] },
      lines: [{ productId: 'balm', quantity: 2, variantId: 'balm-coco' }],
      products: twoVariants, kits: [kit, otherKit], kitItems,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const balm = result.draft.items.find((item) => item.productId === 'balm')!;
    expect(balm.assignments.filter((a) => a.variantId === 'balm-coco').reduce((sum, a) => sum + a.quantity, 0)).toBe(2);
    expect(balm.assignments.every((a) => a.quantity <= 2)).toBe(true);
  });

  it('rejects inactive kits and overlong dedications, and ignores client line quantities', () => {
    const base = { lines: [], products, kits: [kit], kitItems };
    const inactive = { ...kit, active: false };
    expect(buildOrderDraft({ ...base, kits: [inactive], source: { type: 'kits', boxes: [{ kitId: 'kit-test' }] } })).toEqual({ ok: false, code: 'unknown_kit' });
    expect(buildOrderDraft({ ...base, source: { type: 'kits', boxes: [{ kitId: 'kit-test', dedication: 'x'.repeat(161) }] } })).toEqual({ ok: false, code: 'invalid_dedication' });
    const spoofed = buildOrderDraft({ ...base, lines: [{ productId: 'balm', quantity: 99 }], source: { type: 'kits', boxes: [{ kitId: 'kit-test' }] } });
    expect(spoofed.ok && spoofed.draft.total).toBe(kit.price);
    expect(spoofed.ok && spoofed.draft.items.find((item) => item.productId === 'balm')?.quantity).toBe(1);
  });
});

describe('createCustomOrder', () => {
  it('totals the sum of the chosen products', () => {
    const order = createCustomOrder(
      [{ productId: 'balm', quantity: 2 }, { productId: 'mouthwash', quantity: 1 }],
      catalog(),
      customer,
      meta,
    );
    expect(order.kind).toBe('custom');
    expect(order.total).toBe(3000 * 2 + 2000);
  });

  it('rejects an empty kit', () => {
    expect(() => createCustomOrder([], catalog(), customer, meta)).toThrow();
  });
});

describe('priceFreeze', () => {
  it('stamps current unit prices on the items', () => {
    const frozen = priceFreeze(pendingKitOrder(), catalog());
    expect(frozen.items.map((i) => i.unitPrice)).toEqual([3000, 2000]);
  });
});

describe('confirmOrder', () => {
  it('reserves the assigned variants and freezes prices', () => {
    const result = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.order.status).toBe('Confirmed');
    expect(result.order.confirmedAt).toBe(NOW);
    expect(result.order.items[1].assignments).toEqual([{ variantId: 'mw-mint', variantLabel: 'mw-mint', quantity: 2, selectedBy: 'admin' }]);
    expect(stockOf(result.products, 'balm-coco')).toEqual({ stock: 2, reserved: 1, available: 1 });
    expect(stockOf(result.products, 'mw-mint')).toEqual({ stock: 4, reserved: 2, available: 2 });
    expect(result.movements).toHaveLength(2);
    expect(result.movements[0]).toMatchObject({
      reason: 'reserve',
      orderId: 'o1',
      stockDelta: 0,
      reservedDelta: 1,
    });
  });

  it('keeps the confirmed prices when the catalog price changes later (rule 9)', () => {
    const result = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!result.ok) throw new Error('expected ok');
    const repriced = result.products.map((p) => ({
      ...p,
      price: 99999,
    }));
    expect(repriced[0].price).toBe(99999);
    expect(result.order.items.map((i) => i.unitPrice)).toEqual([3000, 2000]);
    expect(result.order.total).toBe(15000);
  });

  it('does not mutate its inputs', () => {
    const products = catalog();
    const order = pendingKitOrder();
    confirmOrder(order, products, goodAssignments, NOW);
    expect(order.status).toBe('Pending');
    expect(stockOf(products, 'balm-coco').reserved).toBe(0);
  });

  it('refuses when an item has no variant assignment', () => {
    const result = confirmOrder(pendingKitOrder(), catalog(), { balm: goodAssignments.balm }, NOW);
    expect(result).toMatchObject({ ok: false, error: 'missing_assignment' });
  });

  it('refuses when assignment quantities do not add up to the item quantity', () => {
    const result = confirmOrder(
      pendingKitOrder(),
      catalog(),
      { ...goodAssignments, mouthwash: [{ variantId: 'mw-mint', variantLabel: 'mw-mint', quantity: 1, selectedBy: 'admin' }] },
      NOW,
    );
    expect(result).toMatchObject({ ok: false, error: 'missing_assignment' });
  });

  it('refuses a variant that belongs to another product', () => {
    const result = confirmOrder(
      pendingKitOrder(),
      catalog(),
      { ...goodAssignments, balm: [{ variantId: 'mw-mint', variantLabel: 'mw-mint', quantity: 1, selectedBy: 'admin' }] },
      NOW,
    );
    expect(result).toMatchObject({ ok: false, error: 'unknown_variant' });
  });

  it('refuses when stock is insufficient and changes nothing', () => {
    const products = catalog();
    products[1].variants[0].reserved = 3; // only 1 mouthwash left
    const result = confirmOrder(pendingKitOrder(), products, goodAssignments, NOW);
    expect(result).toMatchObject({ ok: false, error: 'insufficient_stock' });
    expect(stockOf(products, 'balm-coco').reserved).toBe(0);
  });

  it('refuses to oversell one variant inside a split assignment', () => {
    const order = createCustomOrder([{ productId: 'balm', quantity: 3 }], catalog(), customer, meta);
    const result = confirmOrder(
      order,
      catalog(),
      {
        balm: [
          { variantId: 'balm-aloe', variantLabel: 'balm-aloe', quantity: 2, selectedBy: 'admin' }, // only 1 aloe on the shelf
          { variantId: 'balm-coco', variantLabel: 'balm-coco', quantity: 1, selectedBy: 'admin' },
        ],
      },
      NOW,
    );
    expect(result).toMatchObject({ ok: false, error: 'insufficient_stock' });
  });

  it('accepts a quantity split across variants when each has stock', () => {
    const order = createCustomOrder([{ productId: 'balm', quantity: 3 }], catalog(), customer, meta);
    const result = confirmOrder(
      order,
      catalog(),
      {
        balm: [
          { variantId: 'balm-aloe', variantLabel: 'balm-aloe', quantity: 1, selectedBy: 'admin' },
          { variantId: 'balm-coco', variantLabel: 'balm-coco', quantity: 2, selectedBy: 'admin' },
        ],
      },
      NOW,
    );
    expect(result.ok).toBe(true);
  });

  it('only confirms Pending orders', () => {
    const first = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!first.ok) throw new Error('expected ok');
    const again = confirmOrder(first.order, first.products, goodAssignments, NOW);
    expect(again).toMatchObject({ ok: false, error: 'invalid_status' });
  });
});

describe('advanceOrder', () => {
  function confirmed() {
    const r = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!r.ok) throw new Error('expected ok');
    return r;
  }

  it('moves Confirmed to Assembled without touching stock', () => {
    const c = confirmed();
    const r = advanceOrder(c.order, c.products, NOW);
    if (!r.ok) throw new Error('expected ok');
    expect(r.order.status).toBe('Assembled');
    expect(r.order.assembledAt).toBe(NOW);
    expect(stockOf(r.products, 'mw-mint')).toEqual({ stock: 4, reserved: 2, available: 2 });
    expect(r.movements).toEqual([]);
  });

  it('on delivery deducts physical stock and releases the reservation', () => {
    const c = confirmed();
    const a = advanceOrder(c.order, c.products, NOW);
    if (!a.ok) throw new Error('expected ok');
    const d = advanceOrder(a.order, a.products, NOW);
    if (!d.ok) throw new Error('expected ok');
    expect(d.order.status).toBe('Delivered');
    expect(stockOf(d.products, 'mw-mint')).toEqual({ stock: 2, reserved: 0, available: 2 });
    expect(stockOf(d.products, 'balm-coco')).toEqual({ stock: 1, reserved: 0, available: 1 });
    expect(d.movements).toHaveLength(2);
    expect(d.movements[0]).toMatchObject({ reason: 'deliver', stockDelta: -1, reservedDelta: -1 });
  });

  it('cannot advance Pending, Delivered or Cancelled orders', () => {
    expect(advanceOrder(pendingKitOrder(), catalog(), NOW)).toMatchObject({
      ok: false,
      error: 'invalid_status',
    });
    const c = confirmed();
    const x = cancelOrder(c.order, c.products, NOW);
    if (!x.ok) throw new Error('expected ok');
    expect(advanceOrder(x.order, x.products, NOW)).toMatchObject({ ok: false });
  });
});

describe('cancelOrder', () => {
  it('cancels a Pending order without any stock movement', () => {
    const r = cancelOrder(pendingKitOrder(), catalog(), NOW);
    if (!r.ok) throw new Error('expected ok');
    expect(r.order.status).toBe('Cancelled');
    expect(r.order.cancelledAt).toBe(NOW);
    expect(r.movements).toEqual([]);
  });

  it('releases reserved stock when cancelling a Confirmed order', () => {
    const c = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!c.ok) throw new Error('expected ok');
    const r = cancelOrder(c.order, c.products, NOW);
    if (!r.ok) throw new Error('expected ok');
    expect(stockOf(r.products, 'mw-mint')).toEqual({ stock: 4, reserved: 0, available: 4 });
    expect(r.movements[0]).toMatchObject({ reason: 'release', stockDelta: 0, reservedDelta: -1 });
  });

  it('releases reserved stock when cancelling an Assembled order', () => {
    const c = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!c.ok) throw new Error('expected ok');
    const a = advanceOrder(c.order, c.products, NOW);
    if (!a.ok) throw new Error('expected ok');
    const r = cancelOrder(a.order, a.products, NOW);
    if (!r.ok) throw new Error('expected ok');
    expect(stockOf(r.products, 'balm-coco')).toEqual({ stock: 2, reserved: 0, available: 2 });
  });

  it('refuses after delivery and when already cancelled', () => {
    const c = confirmOrder(pendingKitOrder(), catalog(), goodAssignments, NOW);
    if (!c.ok) throw new Error('expected ok');
    const a = advanceOrder(c.order, c.products, NOW);
    if (!a.ok) throw new Error('expected ok');
    const d = advanceOrder(a.order, a.products, NOW);
    if (!d.ok) throw new Error('expected ok');
    expect(cancelOrder(d.order, d.products, NOW)).toMatchObject({ ok: false, error: 'invalid_status' });
    const x = cancelOrder(pendingKitOrder(), catalog(), NOW);
    if (!x.ok) throw new Error('expected ok');
    expect(cancelOrder(x.order, catalog(), NOW)).toMatchObject({ ok: false });
  });
});
