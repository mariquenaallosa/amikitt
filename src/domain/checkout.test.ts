import { describe, expect, it } from 'vitest';
import {
  DEDICATION_MAX,
  MIN_SUBMIT_GAP_MS,
  aggregateLines,
  canAddKitBox,
  cartShortages,
  describeShortages,
  findShortages,
  guardSubmit,
  validateOrderForm,
} from './checkout';
import { product, variant } from './fixtures';

const valid = {
  customerName: ' Lucía ',
  fulfillment: 'pickup',
  address: '',
  dedication: '',
  paymentMethod: 'transfer',
};

describe('validateOrderForm', () => {
  it('accepts a pickup order and trims the text', () => {
    const result = validateOrderForm(valid);
    expect(result).toEqual({
      ok: true,
      value: {
        customerName: 'Lucía',
        fulfillment: 'pickup',
        address: undefined,
        dedication: undefined,
        paymentMethod: 'transfer',
      },
    });
  });

  it('requires a name', () => {
    const result = validateOrderForm({ ...valid, customerName: '   ' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.customerName).toMatch(/nombre/i);
  });

  it('requires an address only for delivery', () => {
    expect(validateOrderForm({ ...valid, fulfillment: 'pickup', address: '' }).ok).toBe(true);
    const result = validateOrderForm({ ...valid, fulfillment: 'delivery', address: '  ' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.address).toMatch(/direcci/i);
  });

  it('keeps the address for delivery and drops it for pickup', () => {
    const delivery = validateOrderForm({ ...valid, fulfillment: 'delivery', address: ' Colón 123 ' });
    expect(delivery.ok && delivery.value.address).toBe('Colón 123');
    const pickup = validateOrderForm({ ...valid, fulfillment: 'pickup', address: 'Colón 123' });
    expect(pickup.ok && pickup.value.address).toBeUndefined();
  });

  it('limits the dedication and counts it after trimming', () => {
    expect(validateOrderForm({ ...valid, dedication: 'a'.repeat(DEDICATION_MAX) }).ok).toBe(true);
    expect(validateOrderForm({ ...valid, dedication: ` ${'a'.repeat(DEDICATION_MAX)} ` }).ok).toBe(true);
    const result = validateOrderForm({ ...valid, dedication: 'a'.repeat(DEDICATION_MAX + 1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.dedication).toContain(String(DEDICATION_MAX));
  });

  it('normalizes line breaks in the dedication', () => {
    const result = validateOrderForm({ ...valid, dedication: 'Feliz\r\ncumple' });
    expect(result.ok && result.value.dedication).toBe('Feliz\ncumple');
  });

  it('rejects unknown fulfillment and payment values (no installments)', () => {
    const fulfillment = validateOrderForm({ ...valid, fulfillment: '' });
    expect(!fulfillment.ok && fulfillment.errors.fulfillment).toBeTruthy();
    const payment = validateOrderForm({ ...valid, paymentMethod: 'cuotas' });
    expect(!payment.ok && payment.errors.paymentMethod).toBeTruthy();
  });

  it('reports every problem at once, in form order', () => {
    const result = validateOrderForm({
      customerName: '',
      fulfillment: 'delivery',
      address: '',
      dedication: 'x'.repeat(DEDICATION_MAX + 5),
      paymentMethod: '',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors)).toEqual(['customerName', 'address', 'dedication', 'paymentMethod']);
    }
  });
});

describe('guardSubmit', () => {
  it('blocks a filled honeypot silently', () => {
    expect(guardSubmit({ honeypot: 'http://spam', lastAttemptAt: null, now: 10_000 })).toEqual({
      allowed: false,
      reason: 'honeypot',
    });
  });

  it('allows the first attempt', () => {
    expect(guardSubmit({ honeypot: '', lastAttemptAt: null, now: 10_000 })).toEqual({ allowed: true });
  });

  it('blocks a second attempt inside the minimum gap and says how long to wait', () => {
    const result = guardSubmit({ honeypot: '', lastAttemptAt: 10_000, now: 10_000 + MIN_SUBMIT_GAP_MS - 500 });
    expect(result).toEqual({ allowed: false, reason: 'too_fast', retryInMs: 500 });
  });

  it('allows it again once the gap has passed', () => {
    expect(guardSubmit({ honeypot: '', lastAttemptAt: 10_000, now: 10_000 + MIN_SUBMIT_GAP_MS })).toEqual({
      allowed: true,
    });
  });

  it('uses a gap of two seconds', () => {
    expect(MIN_SUBMIT_GAP_MS).toBe(2000);
  });
});

describe('aggregateLines', () => {
  it('merges duplicates and drops invalid quantities', () => {
    expect(
      aggregateLines([
        { productId: 'a', quantity: 1 },
        { productId: 'b', quantity: 0 },
        { productId: 'a', quantity: 2 },
      ]),
    ).toEqual([{ productId: 'a', quantity: 3 }]);
  });

  it('keeps one line per product and variant', () => {
    expect(
      aggregateLines([
        { productId: 'a', quantity: 1, variantId: 'a-aloe' },
        { productId: 'a', quantity: 2, variantId: 'a-aloe' },
        { productId: 'a', quantity: 1, variantId: 'a-coco' },
        { productId: 'a', quantity: 2 },
        { productId: 'b', quantity: 1 },
      ]),
    ).toEqual([
      { productId: 'a', quantity: 3, variantId: 'a-aloe' },
      { productId: 'a', quantity: 1, variantId: 'a-coco' },
      { productId: 'a', quantity: 2 },
      { productId: 'b', quantity: 1 },
    ]);
  });
});

describe('findShortages by variant', () => {
  const lip = product('lip', [variant('lip-coco', 'lip', 3), variant('lip-lav', 'lip', 2)], 'Bálsamo labial');

  it('reports a variant that cannot cover its line even when the product has more in total', () => {
    expect(findShortages([{ productId: 'lip', quantity: 4, variantId: 'lip-lav' }], [lip])).toEqual([
      { productId: 'lip', name: 'Bálsamo labial (lip-lav)', required: 4, available: 2 },
    ]);
  });

  it('accepts lines that each fit their own variant', () => {
    expect(
      findShortages(
        [
          { productId: 'lip', quantity: 3, variantId: 'lip-coco' },
          { productId: 'lip', quantity: 2, variantId: 'lip-lav' },
        ],
        [lip],
      ),
    ).toEqual([]);
  });
});

describe('findShortages', () => {
  const products = [
    product('balm', [variant('balm-1', 'balm', 5, 1)], 'Bálsamo'), // 4 available
    product('cream', [variant('cream-1', 'cream', 1), variant('cream-2', 'cream', 1)], 'Crema'), // 2
    { ...product('old', [variant('old-1', 'old', 9)], 'Viejo'), active: false },
    product('empty', [], 'Sin variantes'),
  ];

  it('returns nothing when everything is covered by summed variant stock', () => {
    expect(
      findShortages(
        [
          { productId: 'balm', quantity: 4 },
          { productId: 'cream', quantity: 2 },
        ],
        products,
      ),
    ).toEqual([]);
  });

  it('reports products that are short, inactive, without variants or unknown', () => {
    const result = findShortages(
      [
        { productId: 'balm', quantity: 5 },
        { productId: 'old', quantity: 1 },
        { productId: 'empty', quantity: 1 },
        { productId: 'ghost', quantity: 1 },
      ],
      products,
    );
    expect(result).toEqual([
      { productId: 'balm', name: 'Bálsamo', required: 5, available: 4 },
      { productId: 'old', name: 'Viejo', required: 1, available: 0 },
      { productId: 'empty', name: 'Sin variantes', required: 1, available: 0 },
      { productId: 'ghost', name: 'Un producto', required: 1, available: 0 },
    ]);
  });

  it('adds up duplicate lines before comparing', () => {
    const result = findShortages(
      [
        { productId: 'balm', quantity: 3 },
        { productId: 'balm', quantity: 3 },
      ],
      products,
    );
    expect(result).toEqual([{ productId: 'balm', name: 'Bálsamo', required: 6, available: 4 }]);
  });
});

describe('cart stock validation', () => {
  const products = [
    product('balm', [variant('balm-coco', 'balm', 2), variant('balm-lav', 'balm', 1)], 'Bálsamo'),
    product('cream', [variant('cream-1', 'cream', 1)], 'Crema'),
  ];
  const kitItems = [
    { kitId: 'mini', productId: 'balm', quantity: 2 },
    { kitId: 'mini', productId: 'cream', quantity: 1 },
    { kitId: 'medio', productId: 'balm', quantity: 1 },
  ];
  const customLines = [{ productId: 'balm', quantity: 1, variantId: 'balm-lav' }];

  it('allows a box only while predefined recipes plus the personalized box fit stock', () => {
    expect(canAddKitBox('mini', { boxes: [], kitItems, customLines, products })).toBe(true);
    expect(canAddKitBox('mini', { boxes: [{ kitId: 'mini' }], kitItems, customLines, products })).toBe(false);
    expect(canAddKitBox('medio', { boxes: [{ kitId: 'mini' }], kitItems, customLines, products })).toBe(false);
    expect(canAddKitBox('ghost', { boxes: [], kitItems, customLines, products })).toBe(false);
  });

  it('reports consolidated shortages across predefined and personalized lines', () => {
    expect(cartShortages({ boxes: [{ kitId: 'mini' }, { kitId: 'mini' }], kitItems, customLines, products })).toEqual([
      { productId: 'balm', name: 'Bálsamo', required: 5, available: 3 },
      { productId: 'cream', name: 'Crema', required: 2, available: 1 },
    ]);
  });
});

describe('describeShortages', () => {
  it('names each product with what is left', () => {
    const text = describeShortages([
      { productId: 'balm', name: 'Bálsamo', required: 5, available: 4 },
      { productId: 'old', name: 'Viejo', required: 1, available: 0 },
    ]);
    expect(text).toContain('Bálsamo (pedís 5, quedan 4)');
    expect(text).toContain('Viejo (sin stock)');
  });

  it('is empty when nothing is short', () => {
    expect(describeShortages([])).toBe('');
  });
});
