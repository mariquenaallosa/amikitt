import { afterEach, describe, expect, it, vi } from 'vitest';
import { CART_KEY, addKitBox, getCartBoxes, setKitBoxDedication } from './cart';
import { DRAFT_KEY, setDraft } from './draft';
import { ApiError } from './api';
import { CHECKOUT_KEY, WA_OPENED_PREFIX, placeOrder, shouldAutoOpenWhatsApp, tooManyOrdersMessage } from './orderFlow';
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
    { id: 'medio', name: 'Medio', size: 'Medio', price: 9000, active: true },
    { id: 'off', name: 'Apagado', size: 'Mini', price: 1000, active: false },
  ],
  kitItems: [
    { kitId: 'mini', productId: 'balm', quantity: 1 },
    { kitId: 'mini', productId: 'cream', quantity: 2 },
    { kitId: 'medio', productId: 'balm', quantity: 1 },
    { kitId: 'medio', productId: 'cream', quantity: 1 },
    { kitId: 'off', productId: 'cream', quantity: 1 },
  ],
};

const input: CustomerInput = {
  customerName: 'Lucía',
  fulfillment: 'pickup',
  paymentMethod: 'transfer',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const order = { id: 'o1', code: 'AK-ABCD', status: 'Pending', kind: 'custom', items: [], total: 0 };

function setup() {
  const storage = new MemoryStorage();
  return { storage, repo: new LocalStorageRepository(storage, seed) };
}

afterEach(() => vi.unstubAllGlobals());

describe('placeOrder', () => {
  it('posts the draft with its variants and returns the confirmation token, then clears the draft and key', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'balm', quantity: 2, variantId: 'balm-a' }, { productId: 'balm', quantity: 1, variantId: 'balm-a' }] });
    const fetchMock = vi.fn().mockResolvedValue(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);
    const result = await placeOrder({ repo, storage, source: { type: 'custom' }, input });
    expect(result).toMatchObject({ ok: true, confirmationToken: 'tok', replayed: false });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/orders');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ source: { type: 'custom' }, lines: [{ productId: 'balm', quantity: 3, variantId: 'balm-a' }], customer: input });
    expect(typeof body.idempotencyKey).toBe('string');
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
    expect(storage.getItem(CHECKOUT_KEY)).toBeNull();
  });

  it('posts one line per variant when the customer split a product', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'balm', quantity: 3, variantId: 'balm-a' }, { productId: 'balm', quantity: 2, variantId: 'balm-b' }] });
    const fetchMock = vi.fn().mockResolvedValue(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);
    await placeOrder({ repo, storage, source: { type: 'custom' }, input });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.lines).toEqual([
      { productId: 'balm', quantity: 3, variantId: 'balm-a' },
      { productId: 'balm', quantity: 2, variantId: 'balm-b' },
    ]);
  });

  it('posts a kit recipe and keeps the builder draft', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 1, variantId: 'cream-a' }] });
    const fetchMock = vi.fn().mockResolvedValue(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);
    await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'mini' }, input });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.lines).toEqual([{ productId: 'balm', quantity: 1 }, { productId: 'cream', quantity: 2 }]);
    expect(storage.getItem(DRAFT_KEY)).not.toBeNull();
  });

  it('posts repeated and mixed kit boxes with aggregated lines, then clears the cart', async () => {
    const { storage, repo } = setup();
    addKitBox(storage, 'mini');
    addKitBox(storage, 'mini');
    addKitBox(storage, 'medio');
    setKitBoxDedication(storage, 0, 'Para vos');
    setKitBoxDedication(storage, 1, 'Gracias');
    const fetchMock = vi.fn().mockResolvedValue(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);

    const source = { type: 'kits' as const, boxes: [{ kitId: 'mini', dedication: 'Para vos' }, { kitId: 'mini', dedication: 'Gracias' }, { kitId: 'medio' }] };
    const result = await placeOrder({ repo, storage, source, input });
    expect(result).toMatchObject({ ok: true, confirmationToken: 'tok' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.source).toEqual(source);
    expect(body.lines).toEqual([{ productId: 'balm', quantity: 3 }, { productId: 'cream', quantity: 5 }]);
    expect(storage.getItem(CART_KEY)).toBeNull();
    expect(storage.getItem(CHECKOUT_KEY)).toBeNull();
  });

  it('posts a mixed order with cart boxes plus the custom draft, then clears both', async () => {
    const { storage, repo } = setup();
    addKitBox(storage, 'mini');
    addKitBox(storage, 'medio');
    setKitBoxDedication(storage, 0, 'Para vos');
    setDraft(storage, { lines: [{ productId: 'balm', quantity: 1, variantId: 'balm-a' }] });
    const fetchMock = vi.fn().mockResolvedValue(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);

    const source = { type: 'mixed' as const, boxes: getCartBoxes(storage), dedication: 'Para la custom' };
    const result = await placeOrder({ repo, storage, source, input });
    expect(result).toMatchObject({ ok: true, confirmationToken: 'tok' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.source).toEqual(source);
    expect(body.lines).toEqual([{ productId: 'balm', quantity: 1, variantId: 'balm-a' }]);
    expect(storage.getItem(CART_KEY)).toBeNull();
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('reports a replayed order without a token', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 1, variantId: 'cream-a' }] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ order, confirmationToken: null, replayed: true })));
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input })).toMatchObject({ ok: true, confirmationToken: null, replayed: true });
  });

  it('keeps the same idempotency key across a failed attempt and a retry', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 1, variantId: 'cream-a' }] });
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: 'internal_error' }, 500)).mockResolvedValueOnce(json({ order, confirmationToken: 'tok', replayed: false }, 201));
    vi.stubGlobal('fetch', fetchMock);
    await expect(placeOrder({ repo, storage, source: { type: 'custom' }, input })).rejects.toBeInstanceOf(ApiError);
    expect(storage.getItem(DRAFT_KEY)).not.toBeNull();
    await placeOrder({ repo, storage, source: { type: 'custom' }, input });
    const keys = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('maps stock, maintenance and unknown errors without any local fallback', async () => {
    const { storage, repo } = setup();
    setDraft(storage, { lines: [{ productId: 'cream', quantity: 9, variantId: 'cream-a' }] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'insufficient_stock' }, 409)));
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input })).toMatchObject({ ok: false, reason: 'shortage', shortages: [{ productId: 'cream', required: 9, available: 3 }] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'maintenance' }, 503)));
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input })).toEqual({ ok: false, reason: 'maintenance' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'unknown_kit' }, 400)));
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input })).toEqual({ ok: false, reason: 'kit_not_found' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    await expect(placeOrder({ repo, storage, source: { type: 'custom' }, input })).rejects.toBeInstanceOf(TypeError);
    expect(storage.getItem(DRAFT_KEY)).not.toBeNull();
  });

  it('does not call the API for unknown or inactive kits and empty drafts', async () => {
    const { storage, repo } = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'nope' }, input })).toEqual({ ok: false, reason: 'kit_not_found' });
    expect(await placeOrder({ repo, storage, source: { type: 'kit', kitId: 'off' }, input })).toEqual({ ok: false, reason: 'kit_not_found' });
    expect(await placeOrder({ repo, storage, source: { type: 'custom' }, input })).toEqual({ ok: false, reason: 'empty_draft' });
    expect(fetchMock).not.toHaveBeenCalled();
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

describe('tooManyOrdersMessage', () => {
  it('rounds the wait up to whole minutes', () => {
    expect(tooManyOrdersMessage({ retryAfterSeconds: 1 })).toBe('Hiciste muchos pedidos en poco tiempo. Probá de nuevo en 1 minuto.');
    expect(tooManyOrdersMessage({ retryAfterSeconds: 60 })).toBe('Hiciste muchos pedidos en poco tiempo. Probá de nuevo en 1 minuto.');
    expect(tooManyOrdersMessage({ retryAfterSeconds: 61 })).toBe('Hiciste muchos pedidos en poco tiempo. Probá de nuevo en 2 minutos.');
    expect(tooManyOrdersMessage({ retryAfterSeconds: 3600 })).toBe('Hiciste muchos pedidos en poco tiempo. Probá de nuevo en 60 minutos.');
  });

  it('falls back to a generic wait when the server gave no usable number', () => {
    const generic = 'Hiciste muchos pedidos en poco tiempo. Probá de nuevo en unos minutos.';
    for (const details of [undefined, null, {}, { retryAfterSeconds: 'x' }, { retryAfterSeconds: 0 }, { retryAfterSeconds: -5 }, { retryAfterSeconds: Number.NaN }, 'oops']) {
      expect(tooManyOrdersMessage(details)).toBe(generic);
    }
  });
});
