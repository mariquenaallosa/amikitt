import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { ApiRepository, resetCatalogCache } from './apiRepository';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const catalog = {
  products: [{ id: 'p1', name: 'Crema', price: 1000, active: true, variants: [{ id: 'v1', productId: 'p1', label: 'Coco', stock: 3, reserved: 1 }] }],
  kits: [{ id: 'k1', name: 'Mini', size: 'Mini', price: 5000, active: true }],
  kitItems: [{ kitId: 'k1', productId: 'p1', quantity: 2 }],
};

beforeEach(() => resetCatalogCache());
afterEach(() => vi.unstubAllGlobals());

describe('ApiRepository catalog reads', () => {
  it('throws an explicit error instead of falling back to seed data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'unavailable' }, 503)));
    const repo = new ApiRepository('/api');
    await expect(repo.listProducts()).rejects.toMatchObject({ status: 503, code: 'unavailable' });
    await expect(repo.listProducts()).rejects.toBeInstanceOf(ApiError);
  });

  it('maps the public catalog response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(catalog)));
    const repo = new ApiRepository('/api');
    await expect(repo.listProducts()).resolves.toHaveLength(1);
    await expect(repo.getProduct('p1')).resolves.toMatchObject({ name: 'Crema' });
    await expect(repo.getKit('k1')).resolves.toMatchObject({ name: 'Mini' });
    await expect(repo.getKit('nope')).resolves.toBeUndefined();
    await expect(repo.listKitItems('k1')).resolves.toEqual(catalog.kitItems);
    await expect(repo.listKitItems('other')).resolves.toEqual([]);
  });

  it('shares one catalog request across products, kits and kit items and sends same-origin credentials', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json(catalog));
    vi.stubGlobal('fetch', fetchMock);
    const repo = new ApiRepository('/api');
    await Promise.all([repo.listProducts(), repo.listKits(), repo.listKitItems(), new ApiRepository('/api').listKits()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/catalog', expect.objectContaining({ credentials: 'same-origin' }));
  });

  it('retries after a failed catalog request instead of caching the failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: 'maintenance' }, 503)).mockResolvedValueOnce(json(catalog));
    vi.stubGlobal('fetch', fetchMock);
    const repo = new ApiRepository('/api');
    await expect(repo.listKits()).rejects.toMatchObject({ code: 'maintenance' });
    await expect(repo.listKits()).resolves.toHaveLength(1);
  });

  it('reports non-JSON failures with a request_failed code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 502 })));
    await expect(new ApiRepository('/api').listProducts()).rejects.toMatchObject({ status: 502, code: 'request_failed' });
  });
});

describe('ApiRepository admin writes', () => {
  it('calls POST /api/admin/reset', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await new ApiRepository('/api').reset();
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/reset', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
  });

  it('posts stock movements and throws ApiError on failure', async () => {
    const movement = { id: 'm1', variantId: 'v1', reason: 'load', stockDelta: 1, reservedDelta: 0, createdAt: '2026-12-04T00:00:00Z' };
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ ok: true })).mockResolvedValueOnce(json({ error: 'stock_invariant' }, 409));
    vi.stubGlobal('fetch', fetchMock);
    const repo = new ApiRepository('/api');
    await repo.saveStockMovements([movement] as never);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/stock-movements');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ movements: [movement] });
    await expect(repo.saveStockMovements([movement] as never)).rejects.toMatchObject({ status: 409, code: 'stock_invariant' });
  });

  it('updates a product through the admin API and creates it when it does not exist yet', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(json({ product: { id: 'new' } }, 201))
      .mockResolvedValueOnce(json({ product: { id: 'p1' } }));
    vi.stubGlobal('fetch', fetchMock);
    const repo = new ApiRepository('/api');
    const product = { id: 'p1', name: 'Crema', price: 1000, active: true, photo: '/api/images/products/a.webp', variants: [{ id: 'v1', productId: 'p1', label: 'Coco', stock: 3, reserved: 0 }] };
    await repo.saveProduct(product as never);
    expect(fetchMock.mock.calls.map((call) => [call[1].method, call[0]])).toEqual([['PUT', '/api/admin/products/p1'], ['POST', '/api/admin/products']]);
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body).toMatchObject({ name: 'Crema', price: 1000, active: true, imageKey: 'products/a.webp', variants: [{ id: 'v1', label: 'Coco', stock: 3 }] });
    await repo.saveProduct(product as never);
    expect(fetchMock.mock.calls[2][1].method).toBe('PUT');
  });
});
