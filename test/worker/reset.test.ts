import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPasswordVerifier } from '../../functions/_lib/auth/password';
import { createSession, currentSessionHash, readSession } from '../../functions/_lib/auth/session';
import { resetTestData } from '../../functions/_lib/db/reset';
import { onRequestPost as setMaintenance } from '../../functions/api/admin/maintenance';
import { onRequestPost as reset } from '../../functions/api/admin/reset';
import { resetDb } from './setup';

const NOW = new Date();

beforeEach(resetDb);

async function seedUser(id: string, username: string, role: 'admin' | 'superadmin', password = 'correct password') {
  const verifier = await createPasswordVerifier(password, env.SESSION_PEPPER);
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(id, username, verifier.scheme, verifier.salt, verifier.verifier, role, NOW.toISOString(), NOW.toISOString(), NOW.toISOString()).run();
}

async function authRequest(userId: string, url: string, body?: unknown): Promise<Request> {
  const session = await createSession(env.DB, userId, new Request(url), NOW);
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `amikit_session=${session.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function sessionHash(userId: string): Promise<string> {
  const session = await createSession(env.DB, userId, new Request('https://amikit.test/api/admin/reset'), NOW);
  const hash = await currentSessionHash(new Request('https://amikit.test/api/admin/reset', { headers: { Cookie: `amikit_session=${session.token}` } }));
  if (!hash) throw new Error('test session hash missing');
  return hash;
}

async function seedBusinessData() {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (id, name, price, active, image_key, created_at, updated_at) VALUES ('p1', 'Producto', 100, 1, 'products/p1.webp', ?, ?)`).bind(NOW.toISOString(), NOW.toISOString()),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, image_key, sort_order) VALUES ('v1', 'p1', 'Única', 2, 0, 1, 'products/v1.webp', 0)`),
    env.DB.prepare(`INSERT INTO kits (id, name, size, price, active, image_key, created_at, updated_at) VALUES ('k1', 'Kit', 'S', 100, 1, 'kits/k1.webp', ?, ?)`).bind(NOW.toISOString(), NOW.toISOString()),
  ]);
}

describe('superadmin maintenance and reset', () => {
  it('preserves only the current superadmin and maintenance records', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedUser('admin-1', 'admin', 'admin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    const tokenHash = await sessionHash('superadmin-1');

    const result = await resetTestData(env.DB, env.IMAGES, 'superadmin-1', tokenHash, NOW);

    expect(result).toEqual({ ok: true });
    expect((await env.DB.prepare(`SELECT id, role FROM admin_users ORDER BY id`).all()).results).toEqual([{ id: 'superadmin-1', role: 'superadmin' }]);
    expect((await env.DB.prepare(`SELECT user_id FROM admin_sessions`).all()).results).toEqual([{ user_id: 'superadmin-1' }]);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM products`).first<{ count: number }>())?.count).toBe(0);
    expect((await env.DB.prepare(`SELECT action FROM maintenance_events`).all()).results).toEqual([{ action: 'test_data_reset' }]);
    expect((await env.DB.prepare(`SELECT value FROM app_state WHERE key = 'maintenance_mode'`).first<{ value: string }>())?.value).toBe('on');
  });

  it('requires maintenance mode before deleting data', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();

    await expect(resetTestData(env.DB, env.IMAGES, 'superadmin-1', await sessionHash('superadmin-1'), NOW)).resolves.toEqual({ ok: false, code: 'maintenance_required' });
  });

  it('keeps only the authorizing session for the current superadmin', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    const older = await createSession(env.DB, 'superadmin-1', new Request('https://amikit.test'), NOW);
    const authorizingHash = await sessionHash('superadmin-1');

    await expect(resetTestData(env.DB, env.IMAGES, 'superadmin-1', authorizingHash, NOW)).resolves.toEqual({ ok: true });

    expect(await readSession(env.DB, new Request('https://amikit.test', { headers: { Cookie: `amikit_session=${older.token}` } }), NOW)).toBeNull();
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM admin_sessions WHERE user_id = 'superadmin-1'`).first<{ count: number }>())?.count).toBe(1);
  });

  it('does not let a second valid reset revoke the authorizing session', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    const firstHash = await sessionHash('superadmin-1');
    const secondHash = await sessionHash('superadmin-1');

    await expect(resetTestData(env.DB, env.IMAGES, 'superadmin-1', firstHash, NOW)).resolves.toEqual({ ok: true });
    await expect(resetTestData(env.DB, env.IMAGES, 'superadmin-1', secondHash, NOW)).resolves.toEqual({ ok: false, code: 'invalid_credentials' });
    expect((await env.DB.prepare(`SELECT token_hash FROM admin_sessions`).all()).results).toHaveLength(1);
  });

  it('queues image cleanup when R2 deletion fails', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    const images = { delete: vi.fn().mockRejectedValue(new Error('R2 unavailable')) };

    await expect(resetTestData(env.DB, images, 'superadmin-1', await sessionHash('superadmin-1'), NOW)).resolves.toEqual({ ok: true });
    expect(images.delete).toHaveBeenCalledWith(['kits/k1.webp', 'products/p1.webp', 'products/v1.webp']);
    expect((await env.DB.prepare(`SELECT key FROM r2_cleanup_queue ORDER BY key`).all()).results).toEqual([
      { key: 'kits/k1.webp' }, { key: 'products/p1.webp' }, { key: 'products/v1.webp' },
    ]);
  });

  it('records successful image cleanup before the catalog rows are forgotten', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
    const images = { delete: vi.fn().mockResolvedValue(undefined) };

    await expect(resetTestData(env.DB, images, 'superadmin-1', await sessionHash('superadmin-1'), NOW)).resolves.toEqual({ ok: true });
    expect((await env.DB.prepare(`SELECT key, deleted_at FROM r2_cleanup_queue ORDER BY key`).all()).results).toEqual([
      { key: 'kits/k1.webp', deleted_at: NOW.toISOString() }, { key: 'products/p1.webp', deleted_at: NOW.toISOString() }, { key: 'products/v1.webp', deleted_at: NOW.toISOString() },
    ]);
  });

  it('allows only a superadmin to change maintenance mode', async () => {
    await seedUser('admin-1', 'admin', 'admin');
    const response = await setMaintenance({ request: await authRequest('admin-1', 'https://amikit.test/api/admin/maintenance', { enabled: true }), env } as never);

    expect(response.status).toBe(403);
  });

  it('requires reauthentication and the exact reset confirmation', async () => {
    await seedUser('superadmin-1', 'super', 'superadmin');
    await seedBusinessData();
    await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();

    const rejected = await reset({ request: await authRequest('superadmin-1', 'https://amikit.test/api/admin/reset', { password: 'correct password', confirmation: 'eliminar datos' }), env } as never);
    expect(rejected.status).toBe(400);

    const accepted = await reset({ request: await authRequest('superadmin-1', 'https://amikit.test/api/admin/reset', { password: 'correct password', confirmation: 'ELIMINAR DATOS' }), env } as never);
    expect(accepted.status).toBe(200);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM products`).first<{ count: number }>())?.count).toBe(0);
  });
});
