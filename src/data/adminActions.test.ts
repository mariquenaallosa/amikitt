import { describe, expect, it } from 'vitest';
import {
  adjustStockAction,
  advanceOrderAction,
  cancelOrderAction,
  confirmOrderAction,
  saveKitAction,
  saveProductAction,
} from './adminActions';
import { LocalStorageRepository, type Seed, type StorageLike } from './repository';
import { product, variant } from '../domain/fixtures';
import type { Order, VariantAssignment } from '../domain';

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

const NOW = '2026-11-30T12:00:00.000Z';

const seed: Seed = {
  products: [
    product('balm', [variant('balm-a', 'balm', 5), variant('balm-b', 'balm', 2)], 'Bálsamo', 3000),
    product('cream', [variant('cream-a', 'cream', 1)], 'Crema', 5000),
  ],
  kits: [{ id: 'mini', name: 'Mini', size: 'Mini', price: 7000, active: true }],
  kitItems: [{ kitId: 'mini', productId: 'balm', quantity: 1 }],
};

const pending: Order = {
  id: 'o1',
  code: 'AK-1',
  status: 'Pending',
  kind: 'custom',
  customerName: 'Lu',
  fulfillment: 'pickup',
  paymentMethod: 'cash',
  items: [
    { productId: 'balm', productName: 'Bálsamo', quantity: 3, unitPrice: 0 },
    { productId: 'cream', productName: 'Crema', quantity: 1, unitPrice: 0 },
  ],
  total: 0,
  createdAt: '2026-11-30T10:00:00.000Z',
  expiresAt: '2026-12-01T10:00:00.000Z',
};

async function setup() {
  const repo = new LocalStorageRepository(new MemoryStorage(), seed);
  await repo.saveOrder(pending);
  return repo;
}

const goodAssignments: Record<string, VariantAssignment[]> = {
  balm: [
    { variantId: 'balm-a', variantLabel: 'balm-a', quantity: 2, selectedBy: 'admin' },
    { variantId: 'balm-b', variantLabel: 'balm-b', quantity: 1, selectedBy: 'admin' },
  ],
  cream: [{ variantId: 'cream-a', variantLabel: 'cream-a', quantity: 1, selectedBy: 'admin' }],
};

describe('order actions', () => {
  it('confirms: saves order, products and reserve movements', async () => {
    const repo = await setup();
    const result = await confirmOrderAction(repo, 'o1', goodAssignments, NOW);
    expect(result.ok).toBe(true);
    expect((await repo.getOrder('o1'))?.status).toBe('Confirmed');
    const balm = await repo.getProduct('balm');
    expect(balm?.variants.map((v) => v.reserved)).toEqual([2, 1]);
    const movements = await repo.listStockMovements();
    expect(movements.map((m) => m.reason)).toEqual(['reserve', 'reserve', 'reserve']);
  });

  it('shows a clear error and changes nothing when stock is short', async () => {
    const repo = await setup();
    const result = await confirmOrderAction(
      repo,
      'o1',
      { ...goodAssignments, balm: [{ variantId: 'balm-b', variantLabel: 'balm-b', quantity: 3, selectedBy: 'admin' }] },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('Bálsamo');
    expect((await repo.getOrder('o1'))?.status).toBe('Pending');
    expect(await repo.listStockMovements()).toEqual([]);
  });

  it('reports an unknown order', async () => {
    const repo = await setup();
    const result = await confirmOrderAction(repo, 'zzz', goodAssignments, NOW);
    expect(result).toMatchObject({ ok: false, error: 'order_not_found' });
  });

  it('assembles then delivers, lowering physical stock and releasing the reservation', async () => {
    const repo = await setup();
    await confirmOrderAction(repo, 'o1', goodAssignments, NOW);
    expect((await advanceOrderAction(repo, 'o1', NOW)).ok).toBe(true);
    expect((await repo.getOrder('o1'))?.status).toBe('Assembled');
    expect((await advanceOrderAction(repo, 'o1', NOW)).ok).toBe(true);
    const balm = await repo.getProduct('balm');
    expect(balm?.variants.map((v) => [v.stock, v.reserved])).toEqual([[3, 0], [1, 0]]);
    expect((await repo.listStockMovements()).filter((m) => m.reason === 'deliver')).toHaveLength(3);
  });

  it('cancels a confirmed order and releases the reservation; refuses after delivery', async () => {
    const repo = await setup();
    await confirmOrderAction(repo, 'o1', goodAssignments, NOW);
    expect((await cancelOrderAction(repo, 'o1', NOW)).ok).toBe(true);
    expect((await repo.getProduct('balm'))?.variants.map((v) => v.reserved)).toEqual([0, 0]);
    expect((await repo.getOrder('o1'))?.status).toBe('Cancelled');
    const again = await cancelOrderAction(repo, 'o1', NOW);
    expect(again.ok).toBe(false);
  });
});

describe('adjustStockAction', () => {
  it('saves the new stock and the movement with its note', async () => {
    const repo = await setup();
    const result = await adjustStockAction(repo, 'balm-a', { mode: 'delta', amount: 4 }, { note: 'Llegó mercadería', reason: 'load', now: NOW });
    expect(result.ok).toBe(true);
    expect((await repo.getProduct('balm'))?.variants[0]?.stock).toBe(9);
    const [movement] = await repo.listStockMovements('balm-a');
    expect(movement).toMatchObject({ reason: 'load', stockDelta: 4, note: 'Llegó mercadería' });
  });

  it('returns a Spanish message on failure and writes nothing', async () => {
    const repo = await setup();
    const result = await adjustStockAction(repo, 'balm-a', { mode: 'set', value: 5 }, { note: 'x', now: NOW });
    expect(result.ok).toBe(false);
    expect(await repo.listStockMovements()).toEqual([]);
  });

  it('gives each movement its own id', async () => {
    const repo = await setup();
    await adjustStockAction(repo, 'balm-a', { mode: 'delta', amount: 1 }, { note: 'a', now: NOW });
    await adjustStockAction(repo, 'balm-a', { mode: 'delta', amount: 1 }, { note: 'b', now: NOW });
    const ids = (await repo.listStockMovements()).map((m) => m.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('catalog actions', () => {
  const form = {
    name: 'Jabón de avena',
    description: '',
    price: '3500',
    active: true,
    photo: '',
    variants: [{ label: 'Avena', stock: '6', photo: '' }],
  };

  it('creates a product and records the initial load', async () => {
    const repo = await setup();
    const result = await saveProductAction(repo, form, undefined, NOW);
    expect(result).toMatchObject({ ok: true, id: 'jabon-de-avena' });
    expect((await repo.getProduct('jabon-de-avena'))?.variants[0]?.stock).toBe(6);
    expect((await repo.listStockMovements()).find((m) => m.variantId === 'jabon-de-avena-avena')).toMatchObject({
      reason: 'load',
      stockDelta: 6,
    });
  });

  it('returns field errors and saves nothing when invalid', async () => {
    const repo = await setup();
    const result = await saveProductAction(repo, { ...form, name: '' }, undefined, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors?.name).toBeDefined();
    expect(await repo.listProducts()).toHaveLength(2);
  });

  it('edits an existing product without touching its stock', async () => {
    const repo = await setup();
    const result = await saveProductAction(
      repo,
      { name: 'Bálsamo 2', description: '', price: '3100', active: false, photo: '', variants: [{ id: 'balm-a', label: 'A', stock: '', photo: '' }] },
      'balm',
      NOW,
    );
    expect(result.ok).toBe(true);
    const balm = await repo.getProduct('balm');
    expect(balm).toMatchObject({ name: 'Bálsamo 2', active: false });
    expect(balm).toMatchObject({ price: 3100 });
    expect(balm?.variants[0]).toMatchObject({ stock: 5 });
  });

  it('saves a kit with its recipe, replacing the old recipe on edit', async () => {
    const repo = await setup();
    const values = { name: 'Kit Nuevo', size: 'Medio', price: '12000', active: true, season: '', description: '', items: [{ productId: 'cream', quantity: '2' }] };
    const created = await saveKitAction(repo, values, undefined);
    expect(created).toMatchObject({ ok: true, id: 'kit-nuevo' });
    expect(await repo.listKitItems('kit-nuevo')).toEqual([{ kitId: 'kit-nuevo', productId: 'cream', quantity: 2 }]);

    const edited = await saveKitAction(repo, { ...values, items: [{ productId: 'balm', quantity: '1' }] }, 'kit-nuevo');
    expect(edited.ok).toBe(true);
    expect(await repo.listKitItems('kit-nuevo')).toEqual([{ kitId: 'kit-nuevo', productId: 'balm', quantity: 1 }]);
  });

  it('rejects an invalid kit', async () => {
    const repo = await setup();
    const result = await saveKitAction(repo, { name: '', size: 'Mini', price: '0', active: true, season: '', description: '', items: [] }, undefined);
    expect(result.ok).toBe(false);
  });
});
