import { describe, expect, it } from 'vitest';
import { DRAFT_KEY, setDraft } from './draft';
import { WA_OPENED_PREFIX, findOrderByCode, placeOrder, shouldAutoOpenWhatsApp } from './orderFlow';
import { LocalStorageRepository, type Seed, type StorageLike } from './repository';
import type { CustomerInput } from '../domain/orders';
import { product, variant } from '../domain/fixtures';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

const seed: Seed = {
  products: [
    product('balm', [variant('balm-a', 'balm', 5, 1), variant('balm-b', 'balm', 2)], 'Bálsamo', 3000),
    product('cream', [variant('cream-a', 'cream', 3)], 'Crema', 5000),
  ],
  kits: [
    { id: 'mini', name: 'Mini', size: 'Mini', price: 7000, active: true },
    { id: 'off', name: 'Apagado', size: 'Mini', price: 1000, active: false },
  ],
  kitItems: [
    { kitId: 'mini', productId: 'balm', quantity: 1 },
    { kitId: 'mini', productId: 'cream', quantity: 2 },
    { kitId: 'off', productId: 'cream', quantity: 1 },
  ],
};

const input: CustomerInput = {
  customerName: 'Lucía',
  fulfillment: 'pickup',
  paymentMethod: 'transfer',
};

const now = new Date('2026-11-30T15:00:00Z');

function setup() {
  const storage = new MemoryStorage();
  const repo = new LocalStorageRepository(storage, seed);
  return { storage, repo };
}

describe('placeOrder', () => {
  it('saves a Pending kit order at the kit price without touching stock', async () => {
    const { storage, repo } = setup();
    const before = await repo.listProducts();
    const result = await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.order.status).toBe('Pending');
    expect(result.order.kind).toBe('kit');
    expect(result.order.total).toBe(7000);
    expect(result.order.code).toMatch(/^AK-[A-Z2-9]{4}$/);
    expect(result.order.createdAt).toBe(now.toISOString());
    expect(result.order.items.every((i) => i.assignments === undefined)).toBe(true);

    expect(await repo.getOrder(result.order.id)).toEqual(result.order);
    expect(await repo.listProducts()).toEqual(before);
    expect(await repo.listStockMovements()).toEqual([]);
  });

  it('saves a custom order from the draft, sums the products and clears the draft', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'balm', quantity: 2 }, { productId: 'cream', quantity: 1 }], baseKitId: 'mini' });
    const result = await placeOrder({ repo, storage, source: { type: 'custom' }, input, now });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.order.kind).toBe('custom');
    expect(result.order.total).toBe(2 * 3000 + 5000);
    expect(storage.data.has(DRAFT_KEY)).toBe(false);
  });

  it('keeps the builder draft when a pre-designed kit is ordered', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 1 }] });
    await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now });
    expect(storage.data.has(DRAFT_KEY)).toBe(true);
  });

  it('refuses with the shortages and saves nothing when stock ran out', async () => {
    const { storage, repo } = setup();
    // Someone else's stock change landed after the page opened.
    const products = await repo.listProducts();
    products[1].variants[0].stock = 1; // cream: 1 left, kit needs 2
    await repo.saveProducts(products);

    const result = await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now });
    expect(result).toEqual({
      ok: false,
      reason: 'shortage',
      shortages: [{ productId: 'cream', name: 'Crema', required: 2, available: 1 }],
    });
    expect(await repo.listOrders()).toEqual([]);
  });

  it('keeps the draft when a custom order is blocked by stock', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 9 }] });
    const result = await placeOrder({ repo, storage, source: { type: 'custom' }, input, now });
    expect(result.ok).toBe(false);
    expect(storage.data.has(DRAFT_KEY)).toBe(true);
  });

  it('refuses unknown or inactive kits and empty drafts', async () => {
    const { storage, repo } = setup();
    expect(await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'nope' }, input, now })).toEqual({
      ok: false,
      reason: 'kit_not_found',
    });
    expect(await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'off' }, input, now })).toEqual({
      ok: false,
      reason: 'kit_not_found',
    });
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input, now })).toEqual({
      ok: false,
      reason: 'empty_draft',
    });
  });

  it('never reuses an order code that already exists', async () => {
    const { storage, repo } = setup();
    const first = await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now, random: () => 0 });
    const second = await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now, random: seqRandom() });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.order.code).not.toBe(first.order.code);
      expect(second.order.id).not.toBe(first.order.id);
    }
  });

  it('stores the delivery address and dedication', async () => {
    const { storage, repo } = setup();
    const result = await placeOrder({
      repo,
      storage,
      source: { type: 'kit', kitId: 'mini' },
      input: { ...input, fulfillment: 'delivery', address: 'Colón 123', dedication: 'Feliz cumple' },
      now,
    });
    expect(result.ok && result.order.address).toBe('Colón 123');
    expect(result.ok && result.order.dedication).toBe('Feliz cumple');
  });
});

/** First four draws repeat the first order's code, then it moves on. */
function seqRandom(): () => number {
  let calls = 0;
  return () => (calls++ < 4 ? 0 : 0.5);
}

describe('findOrderByCode', () => {
  it('finds an order ignoring case and spaces, and returns undefined for unknown codes', async () => {
    const { storage, repo } = setup();
    const result = await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input, now });
    if (!result.ok) throw new Error('setup failed');
    const code = result.order.code;
    expect((await findOrderByCode(repo, ` ${code.toLowerCase()} `))?.id).toBe(result.order.id);
    expect(await findOrderByCode(repo, 'AK-ZZZZ')).toBeUndefined();
    expect(await findOrderByCode(repo, '')).toBeUndefined();
  });
});

describe('shouldAutoOpenWhatsApp', () => {
  it('is true once per code, then false', () => {
    const storage = new MemoryStorage();
    expect(shouldAutoOpenWhatsApp(storage, 'AK-ABCD')).toBe(true);
    expect(storage.data.has(WA_OPENED_PREFIX + 'AK-ABCD')).toBe(true);
    expect(shouldAutoOpenWhatsApp(storage, 'AK-ABCD')).toBe(false);
    expect(shouldAutoOpenWhatsApp(storage, 'AK-WXYZ')).toBe(true);
  });

  it('does not auto-open when storage is unavailable (no way to avoid a loop)', () => {
    expect(shouldAutoOpenWhatsApp(null, 'AK-ABCD')).toBe(false);
  });
});
