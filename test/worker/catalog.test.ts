import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { getPublicKit, listPublicCatalog } from '../../functions/_lib/db/catalog';
import { isMaintenance } from '../../functions/_lib/db/appState';
import { onRequestGet as getCatalog } from '../../functions/api/catalog';
import { onRequestGet as getImage } from '../../functions/api/images/[...key]';
import { availableStock, kitAvailability } from '../../src/domain/availability';
import { productPrice } from '../../src/domain/pricing';
import { resetDb } from './setup';

const TS = '2026-12-04T00:00:00Z';

const product = (id: string, active = 1, imageKey: string | null = null) =>
  env.DB.prepare(`INSERT INTO products (id, name, price, active, image_key, created_at, updated_at) VALUES (?, ?, 1000, ?, ?, '${TS}', '${TS}')`).bind(id, `Name ${id}`, active, imageKey);
const variant = (id: string, productId: string, label: string, stock: number, reserved: number, active = 1, sort = 0) =>
  env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, productId, label, stock, reserved, active, sort);
const kit = (id: string, active = 1) =>
  env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, created_at, updated_at) VALUES (?, ?, 'Mini', 5000, ?, '${TS}', '${TS}')`).bind(id, `Kit ${id}`, active);
const kitItem = (kitId: string, productId: string, quantity: number) =>
  env.DB.prepare(`INSERT INTO kit_items (kit_id, product_id, quantity) VALUES (?, ?, ?)`).bind(kitId, productId, quantity);

beforeEach(resetDb);

describe('listPublicCatalog', () => {
  it('hides zero-available variants and inactive products and variants', async () => {
    await env.DB.batch([
      product('p1'), product('p2', 0), product('p3'),
      variant('v1', 'p1', 'Coco', 1, 1),
      variant('v2', 'p1', 'Vainilla', 2, 0, 1, 1),
      variant('v3', 'p1', 'Oculta', 5, 0, 0, 2),
      variant('v4', 'p2', 'Inactivo', 5, 0),
      variant('v5', 'p3', 'Agotado', 1, 1),
    ]);
    const catalog = await listPublicCatalog(env.DB);
    expect(catalog.products.map((p) => p.id)).toEqual(['p1']);
    expect(catalog.products[0].variants.map((v) => v.label)).toEqual(['Vainilla']);
    expect(availableStock(catalog.products[0].variants[0])).toBe(2);
    expect(productPrice(catalog.products[0])).toBe(1000);
    expect(catalog.products[0].active).toBe(true);
  });

  it('maps image keys to image URLs', async () => {
    await env.DB.batch([product('p1', 1, 'products/a.webp'), variant('v1', 'p1', 'Coco', 2, 0)]);
    const [first] = (await listPublicCatalog(env.DB)).products;
    expect(first.photo).toBe('/api/images/products/a.webp');
  });

  it('returns active kits with recipes and availability from visible stock', async () => {
    await env.DB.batch([
      product('p1'), product('p2'),
      variant('v1', 'p1', 'Coco', 3, 0),
      variant('v2', 'p2', 'Menta', 1, 0),
      kit('k1'), kit('k2'), kit('k3', 0),
      kitItem('k1', 'p1', 2), kitItem('k1', 'p2', 1),
      kitItem('k2', 'p2', 2), kitItem('k3', 'p1', 1),
    ]);
    const catalog = await listPublicCatalog(env.DB);
    expect(catalog.kits.map((k) => k.id)).toEqual(['k1', 'k2']);
    expect(catalog.kitItems).toHaveLength(3);
    const byId = new Map(catalog.kits.map((k) => [k.id, k]));
    expect(kitAvailability(byId.get('k1')!, catalog.kitItems, catalog.products).available).toBe(true);
    expect(kitAvailability(byId.get('k2')!, catalog.kitItems, catalog.products)).toMatchObject({ available: false, shortages: [{ productId: 'p2', required: 2, available: 1 }] });
  });
});

describe('getPublicKit', () => {
  it('returns an active kit with its recipe and availability, or null', async () => {
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 1, 0), kit('k1'), kit('k2', 0), kitItem('k1', 'p1', 2)]);
    const found = await getPublicKit(env.DB, 'k1');
    expect(found?.kit.id).toBe('k1');
    expect(found?.items).toEqual([{ kitId: 'k1', productId: 'p1', quantity: 2 }]);
    expect(found?.availability).toMatchObject({ available: false });
    expect(await getPublicKit(env.DB, 'k2')).toBeNull();
    expect(await getPublicKit(env.DB, 'missing')).toBeNull();
  });
});

describe('GET /api/catalog', () => {
  const call = () => getCatalog({ request: new Request('https://amikit.test/api/catalog'), env } as never);

  it('returns the catalog with no-store caching', async () => {
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 2, 0)]);
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ products: [{ id: 'p1' }], kits: [], kitItems: [] });
  });

  it('returns 503 while maintenance mode is on', async () => {
    expect(await isMaintenance(env.DB)).toBe(false);
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    expect(await isMaintenance(env.DB)).toBe(true);
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'maintenance' });
  });
});

describe('GET /api/images/<key>', () => {
  const get = (key: string[]) => getImage({ request: new Request(`https://amikit.test/api/images/${key.join('/')}`), env, params: { key } } as never);

  it('serves an R2 image with immutable cache headers', async () => {
    await env.IMAGES.put('products/test.webp', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/webp' } });
    const response = await get(['products', 'test.webp']);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('returns 404 for missing objects', async () => {
    expect((await get(['products', 'nope.webp'])).status).toBe(404);
  });

  it('rejects keys outside products/ and kits/ and path traversal', async () => {
    await env.IMAGES.put('secret/x.webp', new Uint8Array([9]));
    expect((await get(['secret', 'x.webp'])).status).toBe(404);
    expect((await get(['products', '..', 'secret', 'x.webp'])).status).toBe(404);
    expect((await get([])).status).toBe(404);
  });
});
