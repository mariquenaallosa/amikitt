import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { onRequestPost as login } from '../../functions/api/auth/login';
import { onRequestGet as usage } from '../../functions/api/admin/usage';
import { createPasswordVerifier } from '../../functions/_lib/auth/password';
import { resetDb, seedVariant } from './setup';

const TS = '2026-12-04T00:00:00.000Z';

async function adminCookie(): Promise<string> {
  const verifier = await createPasswordVerifier('secret', env.SESSION_PEPPER);
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('u1', 'admin', ?, ?, ?, 'admin', 1, ?, ?, ?)`,
  ).bind(verifier.scheme, verifier.salt, verifier.verifier, TS, TS, TS).run();
  const response = await login({
    request: new Request('https://amikit.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, body: JSON.stringify({ username: 'admin', password: 'secret' }) }),
    env,
  } as never);
  return response.headers.get('Set-Cookie') ?? '';
}

const get = (cookie?: string) =>
  usage({
    request: new Request('https://amikit.test/api/admin/usage', { headers: cookie ? { Cookie: cookie } : {} }),
    env,
  } as never);

describe('admin usage endpoint', () => {
  it('rejects anonymous requests', async () => {
    await resetDb();
    expect((await get()).status).toBe(401);
  });

  it('reports measured usage and the free-plan limits for admins', async () => {
    await resetDb();
    await seedVariant({ id: 'v1', stock: 5, reserved: 0 });
    const response = await get(await adminCookie());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      limits: { dbStorageBytes: number; r2StorageBytes: number; d1WritesPerDay: number };
      dbBytes: number | null;
      images: { objects: number; bytes: number; truncated: boolean };
      ordersTotal: number;
      ordersLast24h: number;
      movementsLast24h: number;
      writesLast24hApprox: number;
      products: number;
      kits: number;
      variants: number;
    };
    expect(body.limits).toEqual({ dbStorageBytes: 5 * 1024 ** 3, r2StorageBytes: 10 * 1024 ** 3, d1WritesPerDay: 100_000 });
    expect(body.products).toBe(1);
    expect(body.variants).toBe(1);
    expect(body.kits).toBe(0);
    expect(body.ordersTotal).toBe(0);
    expect(body.ordersLast24h).toBe(0);
    expect(body.movementsLast24h).toBe(0);
    expect(body.writesLast24hApprox).toBe(0);
    expect(body.images.objects).toBe(0);
    expect(body.images.bytes).toBe(0);
    expect(body.images.truncated).toBe(false);
    expect(body.dbBytes === null || body.dbBytes > 0).toBe(true);
  });
});
