import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { getPublicKit, listPublicCatalog } from '../../functions/_lib/db/catalog';
import { isMaintenance } from '../../functions/_lib/db/appState';
import { onRequestGet as getCatalog } from '../../functions/api/catalog';
import { onRequestGet as getImage } from '../../functions/api/images/[...key]';
import { availableStock, kitAvailability } from '../../src/domain/availability';
import { productPrice } from '../../src/domain/pricing';
import { createPasswordVerifier } from '../../functions/_lib/auth/password';
import { onRequestPost as login } from '../../functions/api/auth/login';
import { onRequestPost as upload } from '../../functions/api/admin/uploads';
import { onRequestGet as adminCatalog } from '../../functions/api/admin/catalog';
import { onRequestPost as createProduct } from '../../functions/api/admin/products/index';
import { onRequestDelete as deleteProduct, onRequestPatch as patchProduct, onRequestPut as updateProduct } from '../../functions/api/admin/products/[id]';
import { onRequestPost as createKit } from '../../functions/api/admin/kits/index';
import { onRequestDelete as deleteKit, onRequestPut as updateKit } from '../../functions/api/admin/kits/[id]';
import { resetDb, seedVariant } from './setup';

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
    expect(catalog.kits.every((k) => k.active)).toBe(true);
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

async function adminCookie(): Promise<string> {
  const verifier = await createPasswordVerifier('secret', env.SESSION_PEPPER);
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('admin1', 'admin', ?, ?, ?, 'admin', 1, '${TS}', '${TS}', '${TS}')`,
  ).bind(verifier.scheme, verifier.salt, verifier.verifier).run();
  const response = await login({
    request: new Request('https://amikit.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' }, body: JSON.stringify({ username: 'admin', password: 'secret' }) }),
    env,
  } as never);
  return response.headers.get('Set-Cookie') ?? '';
}

const json = (method: string, url: string, cookie: string, body?: unknown) =>
  new Request(`https://amikit.test${url}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
const WEBP = [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3];
const MAX_IMAGE_BYTES = 1024 * 1024;

function uploadRequest(cookie: string, bytes: number[] | Uint8Array, kind: string | null = 'products', name = 'x.jpg', type = 'image/jpeg'): Request {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(bytes)], name, { type }));
  if (kind) form.set('kind', kind);
  return new Request('https://amikit.test/api/admin/uploads', { method: 'POST', headers: { Cookie: cookie }, body: form });
}

function padded(signature: number[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(signature);
  return bytes;
}

describe('POST /api/admin/uploads', () => {
  it('requires an admin session', async () => {
    expect((await upload({ request: uploadRequest('', JPEG), env } as never)).status).toBe(401);
  });

  it('rejects a non-image signature with 415', async () => {
    const cookie = await adminCookie();
    const response = await upload({ request: uploadRequest(cookie, new TextEncoder().encode('not an image')), env } as never);
    expect(response.status).toBe(415);
  });

  it('rejects PNG even with a valid signature and an image/png type', async () => {
    const cookie = await adminCookie();
    const before = (await env.IMAGES.list()).objects.length;
    const response = await upload({ request: uploadRequest(cookie, PNG, 'products', 'x.png', 'image/png'), env } as never);
    expect(response.status).toBe(415);
    expect((await env.IMAGES.list()).objects).toHaveLength(before);
  });

  it('rejects files over 1 MiB with 413 and accepts exactly 1 MiB', async () => {
    const cookie = await adminCookie();
    const tooBig = await upload({ request: uploadRequest(cookie, padded(JPEG, MAX_IMAGE_BYTES + 1)), env } as never);
    expect(tooBig.status).toBe(413);
    const exact = await upload({ request: uploadRequest(cookie, padded(JPEG, MAX_IMAGE_BYTES)), env } as never);
    expect(exact.status).toBe(201);
  });

  it('keeps kind validation', async () => {
    const cookie = await adminCookie();
    expect((await upload({ request: uploadRequest(cookie, JPEG, 'orders'), env } as never)).status).toBe(400);
    expect((await upload({ request: uploadRequest(cookie, JPEG, null), env } as never)).status).toBe(400);
  });

  it('stores a JPEG in R2 under a generated .jpg key', async () => {
    const cookie = await adminCookie();
    const response = await upload({ request: uploadRequest(cookie, JPEG, 'kits', 'evil.exe', 'application/octet-stream'), env } as never);
    expect(response.status).toBe(201);
    const { key, url } = await response.json() as { key: string; url: string };
    expect(key).toMatch(/^kits\/[0-9a-f-]{36}\.jpg$/);
    expect(url).toBe(`/api/images/${key}`);
    const stored = await env.IMAGES.get(key);
    expect(stored?.httpMetadata?.contentType).toBe('image/jpeg');
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(new Uint8Array(JPEG));
  });

  it('stores a WebP in R2 under a generated .webp key', async () => {
    const cookie = await adminCookie();
    const response = await upload({ request: uploadRequest(cookie, WEBP, 'products', 'x.webp', 'image/webp'), env } as never);
    expect(response.status).toBe(201);
    const { key } = await response.json() as { key: string };
    expect(key).toMatch(/^products\/[0-9a-f-]{36}\.webp$/);
    expect((await env.IMAGES.get(key))?.httpMetadata?.contentType).toBe('image/webp');
  });
});

describe('admin products', () => {
  const productBody = { name: 'Crema', description: 'Rica', price: 1500, active: true, imageKey: 'products/11111111-1111-1111-1111-111111111111.webp', variants: [{ label: 'Coco', stock: 4 }, { label: 'Menta', stock: 0 }] };

  it('creates a product with variants, load movements and one price', async () => {
    const cookie = await adminCookie();
    const response = await createProduct({ request: json('POST', '/api/admin/products', cookie, productBody), env } as never);
    expect(response.status).toBe(201);
    const { product } = await response.json() as { product: { id: string } };
    const row = await env.DB.prepare(`SELECT price, image_key FROM products WHERE id = ?`).bind(product.id).first();
    expect(row).toEqual({ price: 1500, image_key: productBody.imageKey });
    const movements = await env.DB.prepare(`SELECT reason, stock_delta FROM stock_movements`).all();
    expect(movements.results).toEqual([{ reason: 'load', stock_delta: 4 }]);
    expect((await env.DB.prepare(`SELECT label, stock FROM variants ORDER BY label`).all()).results).toEqual([{ label: 'Coco', stock: 4 }, { label: 'Menta', stock: 0 }]);
    const catalog = await (await adminCatalog({ request: json('GET', '/api/admin/catalog', cookie), env } as never)).json() as { products: { variants: unknown[] }[] };
    expect(catalog.products[0].variants).toHaveLength(2);
  });

  it('rejects malformed product input and image keys', async () => {
    const cookie = await adminCookie();
    for (const body of [{ ...productBody, name: ' ' }, { ...productBody, price: -1 }, { ...productBody, imageKey: '../secret.png' }, { ...productBody, imageKey: 'products/a.png' }, { ...productBody, variants: [{ label: 'Coco', stock: 1, imageKey: 'products/v.png' }] }, { ...productBody, variants: [] }]) {
      expect((await createProduct({ request: json('POST', '/api/admin/products', cookie, body), env } as never)).status).toBe(400);
    }
  });

  it('upserts variants by id without overwriting stock and queues replaced images', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1', 1, 'products/old.webp'), variant('v1', 'p1', 'Coco', 7, 2)]);
    const response = await updateProduct({ request: json('PUT', '/api/admin/products/p1', cookie, { name: 'Nueva', price: 2000, active: true, imageKey: null, variants: [{ id: 'v1', label: 'Coco XL', stock: 99 }, { label: 'Nuevo', stock: 3 }] }), env, params: { id: 'p1' } } as never);
    expect(response.status).toBe(200);
    const variants = await env.DB.prepare(`SELECT label, stock, reserved FROM variants ORDER BY label`).all();
    expect(variants.results).toEqual([{ label: 'Coco XL', stock: 7, reserved: 2 }, { label: 'Nuevo', stock: 3, reserved: 0 }]);
    expect((await env.DB.prepare(`SELECT key FROM r2_cleanup_queue`).all()).results).toEqual([{ key: 'products/old.webp' }]);
    expect((await updateProduct({ request: json('PUT', '/api/admin/products/missing', cookie, productBody), env, params: { id: 'missing' } } as never)).status).toBe(404);
  });

  it('blocks deactivation while an active kit uses the product, and always allows reactivation', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 3, 0), kit('k1'), kitItem('k1', 'p1', 1)]);
    const patch = (active: boolean) => patchProduct({ request: json('PATCH', '/api/admin/products/p1', cookie, { active }), env, params: { id: 'p1' } } as never);
    const blocked = await patch(false);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'kit_reference' });
    await env.DB.prepare(`UPDATE kits SET active = 0 WHERE id = 'k1'`).run();
    expect((await patch(false)).status).toBe(200);
    await env.DB.prepare(`UPDATE kits SET active = 1 WHERE id = 'k1'`).run();
    expect((await patch(true)).status).toBe(200);
    expect(await env.DB.prepare(`SELECT active FROM products WHERE id = 'p1'`).first()).toEqual({ active: 1 });
  });

  it('blocks deletion when a product has stock history', async () => {
    const cookie = await adminCookie();
    await seedVariant({ id: 'v1', stock: 1, reserved: 0 });
    await env.DB.prepare(`INSERT INTO stock_movements (id, variant_id, reason, stock_delta, reserved_delta, created_at) VALUES ('m1', 'v1', 'load', 1, 0, '${TS}')`).run();
    const response = await deleteProduct({ request: json('DELETE', '/api/admin/products/p1', cookie), env, params: { id: 'p1' } } as never);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'history_exists' });
  });

  it('blocks deletion when order items reference the product', async () => {
    const cookie = await adminCookie();
    await seedVariant({ id: 'v1', stock: 1, reserved: 0 });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO orders (id, code, idempotency_key, confirmation_token_hash, status, kind, customer_name, fulfillment, payment_method, total, created_at, updated_at, expires_at) VALUES ('o1', 'AK-1', 'i1', 't1', 'Pending', 'custom', 'Ana', 'pickup', 'cash', 1000, '${TS}', '${TS}', '${TS}')`),
      env.DB.prepare(`INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, line_total, sort_order) VALUES ('oi1', 'o1', 'p1', 'Test product', 1, 1000, 1000, 0)`),
    ]);
    const response = await deleteProduct({ request: json('DELETE', '/api/admin/products/p1', cookie), env, params: { id: 'p1' } } as never);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'history_exists' });
  });

  it('blocks deletion while a kit recipe references the product', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 3, 0), kit('k1'), kitItem('k1', 'p1', 1)]);
    const response = await deleteProduct({ request: json('DELETE', '/api/admin/products/p1', cookie), env, params: { id: 'p1' } } as never);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'kit_reference' });
  });

  it('deletes a clean product and queues its image keys for R2 cleanup', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([
      product('p1', 1, 'products/a.webp'),
      env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, image_key, active, sort_order) VALUES ('v1', 'p1', 'Coco', 3, 0, 'products/b.webp', 1, 0)`),
    ]);
    const response = await deleteProduct({ request: json('DELETE', '/api/admin/products/p1', cookie), env, params: { id: 'p1' } } as never);
    expect(response.status).toBe(200);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM products`).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM variants`).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare(`SELECT key FROM r2_cleanup_queue ORDER BY key`).all()).results).toEqual([{ key: 'products/a.webp' }, { key: 'products/b.webp' }]);
    expect((await deleteProduct({ request: json('DELETE', '/api/admin/products/p1', cookie), env, params: { id: 'p1' } } as never)).status).toBe(404);
  });
});

describe('optional image keys', () => {
  it('accepts jpg, jpeg and webp keys, stores variant keys and allows variants without photos', async () => {
    const cookie = await adminCookie();
    const body = { name: 'Crema', price: 1500, active: true, imageKey: 'products/a.jpeg', variants: [{ label: 'Coco', stock: 1, imageKey: 'products/b.jpg' }, { label: 'Menta', stock: 1 }] };
    const response = await createProduct({ request: json('POST', '/api/admin/products', cookie, body), env } as never);
    expect(response.status).toBe(201);
    expect((await env.DB.prepare(`SELECT label, image_key FROM variants ORDER BY label`).all()).results).toEqual([{ label: 'Coco', image_key: 'products/b.jpg' }, { label: 'Menta', image_key: null }]);
    const noPhotos = await createProduct({ request: json('POST', '/api/admin/products', cookie, { name: 'Sin foto', price: 10, variants: [{ label: 'Unica', stock: 0 }] }), env } as never);
    expect(noPhotos.status).toBe(201);
    const webp = await createKit({ request: json('POST', '/api/admin/kits', cookie, { name: 'K', size: 'Mini', price: 1, imageKey: 'kits/a.webp', items: [{ productId: (await (await env.DB.prepare(`SELECT id FROM products LIMIT 1`).first<{ id: string }>())!.id), quantity: 1 }] }), env } as never);
    expect(webp.status).toBe(201);
  });
});

describe('admin kits', () => {
  it('creates a kit and replaces its recipe on update in one batch', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1'), product('p2'), variant('v1', 'p1', 'Coco', 3, 0), variant('v2', 'p2', 'Menta', 3, 0)]);
    const created = await createKit({ request: json('POST', '/api/admin/kits', cookie, { name: 'Mini', size: 'Mini', price: 5000, active: true, items: [{ productId: 'p1', quantity: 2 }] }), env } as never);
    expect(created.status).toBe(201);
    const { kit: made } = await created.json() as { kit: { id: string } };
    const updated = await updateKit({ request: json('PUT', `/api/admin/kits/${made.id}`, cookie, { name: 'Mini 2', size: 'Mini', price: 6000, active: true, items: [{ productId: 'p2', quantity: 1 }] }), env, params: { id: made.id } } as never);
    expect(updated.status).toBe(200);
    expect((await env.DB.prepare(`SELECT product_id, quantity FROM kit_items WHERE kit_id = ?`).bind(made.id).all()).results).toEqual([{ product_id: 'p2', quantity: 1 }]);
    expect(await env.DB.prepare(`SELECT name, price FROM kits WHERE id = ?`).bind(made.id).first()).toEqual({ name: 'Mini 2', price: 6000 });
  });

  it('rejects empty recipes, unknown products and duplicate lines', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 3, 0)]);
    const base = { name: 'Mini', size: 'Mini', price: 5000, active: true };
    for (const items of [[], [{ productId: 'ghost', quantity: 1 }], [{ productId: 'p1', quantity: 1 }, { productId: 'p1', quantity: 2 }], [{ productId: 'p1', quantity: 0 }]]) {
      expect((await createKit({ request: json('POST', '/api/admin/kits', cookie, { ...base, items }), env } as never)).status).toBe(400);
    }
  });

  it('deletes a kit without order history and keeps kits that orders reference', async () => {
    const cookie = await adminCookie();
    await env.DB.batch([product('p1'), variant('v1', 'p1', 'Coco', 3, 0), kit('k1'), kitItem('k1', 'p1', 1), kit('k2'), kitItem('k2', 'p1', 1)]);
    await env.DB.prepare(`INSERT INTO orders (id, code, idempotency_key, confirmation_token_hash, status, kind, kit_template_id, customer_name, fulfillment, payment_method, total, created_at, updated_at, expires_at) VALUES ('o1', 'AK-1', 'i1', 't1', 'Pending', 'kit', 'k2', 'Ana', 'pickup', 'cash', 1000, '${TS}', '${TS}', '${TS}')`).run();
    expect((await deleteKit({ request: json('DELETE', '/api/admin/kits/k1', cookie), env, params: { id: 'k1' } } as never)).status).toBe(200);
    const blocked = await deleteKit({ request: json('DELETE', '/api/admin/kits/k2', cookie), env, params: { id: 'k2' } } as never);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'history_exists' });
  });
});
