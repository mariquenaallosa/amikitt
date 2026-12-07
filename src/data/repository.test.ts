import { beforeEach, describe, expect, it } from 'vitest';
import { LocalStorageRepository, type StorageLike } from './repository';
import type { Order, StockMovement } from '../domain/types';
import { product, variant, kit, recipe } from '../domain/fixtures';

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

class BrokenStorage implements StorageLike {
  getItem(): string | null {
    throw new Error('blocked');
  }
  setItem(): void {
    throw new Error('quota');
  }
  removeItem(): void {
    throw new Error('blocked');
  }
}

const seed = {
  products: [product('balm', [variant('balm-coco', 'balm', 5)], 'Balm')],
  kits: [kit],
  kitItems: recipe,
};

const order: Order = {
  id: 'o1',
  code: 'AK-TEST',
  status: 'Pending',
  kind: 'custom',
  customerName: 'Sofi',
  fulfillment: 'pickup',
  paymentMethod: 'cash',
  items: [],
  total: 0,
  createdAt: '2026-11-30T12:00:00.000Z',
  expiresAt: '2026-12-01T12:00:00.000Z',
};

const movement = (id: string, variantId: string): StockMovement => ({
  id,
  variantId,
  reason: 'load',
  stockDelta: 5,
  reservedDelta: 0,
  timestamp: '2026-11-30T12:00:00.000Z',
});

describe('LocalStorageRepository', () => {
  let storage: MemoryStorage;
  let repo: LocalStorageRepository;

  beforeEach(() => {
    storage = new MemoryStorage();
    repo = new LocalStorageRepository(storage, seed);
  });

  it('serves the seed on first read', async () => {
    expect(await repo.listProducts()).toEqual(seed.products);
    expect(await repo.listKits()).toEqual(seed.kits);
    expect(await repo.listKitItems()).toEqual(seed.kitItems);
    expect(await repo.listOrders()).toEqual([]);
  });

  it('does not let callers mutate stored state through returned objects', async () => {
    const list = await repo.listProducts();
    list[0].name = 'Hacked';
    expect((await repo.listProducts())[0].name).toBe('Balm');
  });

  it('gets by id and returns undefined when missing', async () => {
    expect((await repo.getProduct('balm'))?.name).toBe('Balm');
    expect(await repo.getProduct('ghost')).toBeUndefined();
    expect(await repo.getKit('kit-test')).toBeDefined();
    expect(await repo.getOrder('nope')).toBeUndefined();
  });

  it('saves a product by upserting on id and persists across instances', async () => {
    const edited = { ...seed.products[0], name: 'Balm 2' };
    await repo.saveProduct(edited);
    await repo.saveProduct(product('cream', [variant('c1', 'cream', 3)]));
    const second = new LocalStorageRepository(storage, seed);
    const products = await second.listProducts();
    expect(products.map((p) => p.name)).toEqual(['Balm 2', 'cream']);
  });

  it('replaces the whole product list when saving many', async () => {
    await repo.saveProducts([product('only', [])]);
    expect((await repo.listProducts()).map((p) => p.id)).toEqual(['only']);
  });

  it('filters kit items by kit id', async () => {
    const items = await repo.listKitItems('kit-test');
    expect(items.every((i) => i.kitId === 'kit-test')).toBe(true);
    expect(items).toHaveLength(2);
  });

  it('saves and lists orders, newest first', async () => {
    await repo.saveOrder(order);
    await repo.saveOrder({ ...order, id: 'o2', code: 'AK-TWO', createdAt: '2026-12-01T12:00:00.000Z' });
    await repo.saveOrder({ ...order, status: 'Confirmed' });
    const orders = await repo.listOrders();
    expect(orders.map((o) => o.id)).toEqual(['o2', 'o1']);
    expect((await repo.getOrder('o1'))?.status).toBe('Confirmed');
  });

  it('appends stock movements and filters by variant', async () => {
    await repo.saveStockMovements([movement('m1', 'a'), movement('m2', 'b')]);
    await repo.saveStockMovements([movement('m3', 'a')]);
    expect(await repo.listStockMovements()).toHaveLength(3);
    expect((await repo.listStockMovements('a')).map((m) => m.id)).toEqual(['m1', 'm3']);
  });

  it('falls back to the seed when stored JSON is corrupt', async () => {
    storage.setItem('amikit:v1:products', '{not json');
    expect(await repo.listProducts()).toEqual(seed.products);
  });

  it('falls back to the seed when stored data has the wrong shape', async () => {
    storage.setItem('amikit:v1:products', '{"a":1}');
    expect(await repo.listProducts()).toEqual(seed.products);
  });

  it('reset drops saved data and restores the seed', async () => {
    await repo.saveOrder(order);
    await repo.saveProducts([]);
    await repo.reset();
    expect(await repo.listOrders()).toEqual([]);
    expect(await repo.listProducts()).toEqual(seed.products);
  });

  it('keeps working in memory when storage is missing (SSR)', async () => {
    const memoryOnly = new LocalStorageRepository(null, seed);
    await memoryOnly.saveOrder(order);
    expect(await memoryOnly.listOrders()).toHaveLength(1);
    expect(await memoryOnly.listProducts()).toEqual(seed.products);
  });

  it('never throws when storage reads and writes fail', async () => {
    const broken = new LocalStorageRepository(new BrokenStorage(), seed);
    await expect(broken.saveOrder(order)).resolves.toBeUndefined();
    expect(await broken.listOrders()).toHaveLength(1);
    expect(await broken.listProducts()).toEqual(seed.products);
  });
});
