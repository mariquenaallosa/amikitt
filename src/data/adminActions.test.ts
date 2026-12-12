import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  adjustStockAction,
  advanceOrderAction,
  cancelOrderAction,
  confirmOrderAction,
  reassignOrderAction,
  saveKitAction,
  saveProductAction,
  setProductActiveAction,
} from './adminActions';
import { ApiError } from './api';
import { LocalStorageRepository, type Seed, type StorageLike } from './repository';
import { product, variant } from '../domain/fixtures';
import type { Order } from '../domain';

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

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('order actions (thin API clients)', () => {
  it('posts status changes to the admin API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ order: {} }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await confirmOrderAction('o1')).toEqual({ ok: true, id: 'o1' });
    expect(await cancelOrderAction('o1')).toEqual({ ok: true, id: 'o1' });
    expect(await advanceOrderAction({ id: 'o1', status: 'Confirmed' })).toEqual({ ok: true, id: 'o1' });
    expect(await advanceOrderAction({ id: 'o1', status: 'Assembled' })).toEqual({ ok: true, id: 'o1' });
    expect(fetchMock.mock.calls.map((call) => [call[0], JSON.parse(call[1].body).status])).toEqual([
      ['/api/admin/orders/o1/status', 'Confirmed'],
      ['/api/admin/orders/o1/status', 'Cancelled'],
      ['/api/admin/orders/o1/status', 'Assembled'],
      ['/api/admin/orders/o1/status', 'Delivered'],
    ]);
  });

  it('refuses to advance orders that have no next step without calling the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await advanceOrderAction({ id: 'o1', status: 'Pending' })).toMatchObject({ ok: false, error: 'invalid_transition' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns API and network failures into Spanish messages', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'invalid_transition' }, 409)));
    expect(await cancelOrderAction('o1')).toMatchObject({ ok: false, error: 'invalid_transition', message: expect.stringContaining('cambió de estado') });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'insufficient_stock' }, 409)));
    expect(await reassignOrderAction('o1', [], 'k')).toMatchObject({ ok: false, error: 'insufficient_stock' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(await cancelOrderAction('o1')).toMatchObject({ ok: false, error: 'network' });
  });

  it('sends reassignments with the idempotency key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ order: {}, replayed: false }));
    vi.stubGlobal('fetch', fetchMock);
    await reassignOrderAction('o1', [{ variantId: 'v2', variantLabel: 'Menta', quantity: 2, selectedBy: 'admin' }], 'key-1');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/orders/o1/assignments');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ idempotencyKey: 'key-1', assignments: [{ variantId: 'v2', quantity: 2 }] });
  });
});

describe('adjustStockAction (thin API client)', () => {
  it('posts the adjustment with a stable operation id and changes nothing locally', async () => {
    const repo = await setup();
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await adjustStockAction('balm-a', { mode: 'delta', amount: 4 }, { note: 'Ingreso de mercadería', operationId: 'op-1' });
    expect(result).toEqual({ ok: true, id: 'balm-a' });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/stock');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ operationId: 'op-1', variantId: 'balm-a', mode: 'delta', amount: 4, note: 'Ingreso de mercadería' });
    expect((await repo.getProduct('balm'))?.variants[0]?.stock).toBe(5);
    expect(await repo.listStockMovements()).toEqual([]);
  });

  it('sends set adjustments as the new amount and generates a fresh id per call by default', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await adjustStockAction('balm-a', { mode: 'set', value: 9 }, { note: 'Recuento' });
    await adjustStockAction('balm-a', { mode: 'set', value: 9 }, { note: 'Recuento' });
    const [first, second] = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(first).toMatchObject({ mode: 'set', amount: 9 });
    expect(first.operationId).not.toBe(second.operationId);
  });

  it('turns API and network failures into Spanish messages', async () => {
    const fail = async (response: Response | Error) => {
      vi.stubGlobal('fetch', response instanceof Error ? vi.fn().mockRejectedValue(response) : vi.fn().mockResolvedValue(response));
      return adjustStockAction('balm-a', { mode: 'delta', amount: -1 }, { note: 'Rotura' });
    };
    expect(await fail(json({ error: 'below_reserved' }, 409))).toMatchObject({ ok: false, error: 'below_reserved', message: expect.stringContaining('reservado') });
    expect(await fail(json({ error: 'unknown_variant' }, 404))).toMatchObject({ ok: false, error: 'unknown_variant' });
    expect(await fail(json({ error: 'invalid_request' }, 400))).toMatchObject({ ok: false, error: 'invalid_request' });
    expect(await fail(json({ error: 'internal_error' }, 500))).toMatchObject({ ok: false, message: expect.stringContaining('Probá de nuevo') });
    expect(await fail(new TypeError('offline'))).toMatchObject({ ok: false, error: 'network' });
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

  it('creates a product without posting its own initial-load movement (the product API records it)', async () => {
    const repo = await setup();
    const saveMovements = vi.spyOn(repo, 'saveStockMovements');
    const result = await saveProductAction(repo, form, undefined, NOW);
    expect(result).toMatchObject({ ok: true, id: 'jabon-de-avena' });
    expect((await repo.getProduct('jabon-de-avena'))?.variants[0]?.stock).toBe(6);
    expect(saveMovements).not.toHaveBeenCalled();
    expect(await repo.listStockMovements()).toEqual([]);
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

  it('turns a kit_reference conflict on save into a Spanish message instead of throwing', async () => {
    const repo = await setup();
    vi.spyOn(repo, 'saveProduct').mockRejectedValue(new ApiError(409, 'kit_reference', 'kit_reference'));
    const result = await saveProductAction(repo, { ...form, active: false }, 'balm', NOW);
    expect(result).toMatchObject({ ok: false, error: 'kit_reference' });
    if (!result.ok) expect(result.message).toContain('kit activo');
  });

  it('maps the active-toggle conflict to the same message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'kit_reference' }, 409)));
    const blocked = await setProductActiveAction('balm', false);
    expect(blocked).toMatchObject({ ok: false, error: 'kit_reference' });
    if (!blocked.ok) expect(blocked.message).toContain('kit activo');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ product: { id: 'cream' } })));
    expect(await setProductActiveAction('cream', false)).toMatchObject({ ok: true, id: 'cream' });
  });
});
