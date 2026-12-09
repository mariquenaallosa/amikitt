import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildPassword, compliantPassword } from '../support/passwords';
import { assertSameOrigin } from '../../functions/_lib/http';
import { updateAdminUser } from '../../functions/_lib/db/users';
import { createPasswordVerifier, verifyPassword } from '../../functions/_lib/auth/password';
import { createSession, readSession, revokeSession, revokeUserSessions, sessionCookie, currentSessionHash } from '../../functions/_lib/auth/session';
import { clearLoginFailures, consumeLoginAttempt, recordLoginFailure } from '../../functions/_lib/auth/rateLimit';
import { resetDb } from './setup';
import { onRequestPost as login } from '../../functions/api/auth/login';
import { onRequestPost as logout } from '../../functions/api/auth/logout';
import { onRequestGet as currentSession } from '../../functions/api/auth/session';
import { onRequestGet as listUsers, onRequestPost as createUser } from '../../functions/api/admin/users/index';
import { onRequestPatch as updateUser } from '../../functions/api/admin/users/[id]';
import { onRequestPost as resetPassword } from '../../functions/api/admin/users/[id]/password';

const PEPPER = 'test-pepper-with-at-least-32-bytes';
const NOW = new Date('2026-12-04T00:00:00.000Z');
// Policy-compliant and policy-violating passwords are built at runtime; every constant is distinct.
const STAFF_PASSWORD = compliantPassword(10, 0);
const CREATED_PASSWORD = compliantPassword(10, 3);
const RESET_PASSWORD = compliantPassword(11, 6);
const ORIGINAL_PASSWORD = compliantPassword(10, 9);
const GOOD_PASSWORD = compliantPassword(11, 12);
const OTHER_PASSWORD = compliantPassword(12, 15);
const WEAK_PASSWORD = buildPassword({ lower: 4 });

beforeEach(resetDb);

async function insertUser(active = 1): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('u1', 'ana', 'hmac-sha256-v1', 'salt', 'verifier', 'superadmin', ?, ?, ?, ?)`,
  ).bind(active, NOW.toISOString(), NOW.toISOString(), NOW.toISOString()).run();
}


async function seedAuthUser(input: { id: string; username: string; role: 'superadmin' | 'admin'; password?: string; active?: number }): Promise<void> {
  const verifier = await createPasswordVerifier(input.password ?? 'secret', PEPPER);
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(input.id, input.username, verifier.scheme, verifier.salt, verifier.verifier, input.role, input.active ?? 1, NOW.toISOString(), NOW.toISOString(), NOW.toISOString()).run();
}

async function loginAs(username: string, password = 'secret'): Promise<{ response: Response; cookie: string }> {
  const response = await login({
    request: new Request('https://amikit.test/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
      body: JSON.stringify({ username, password }),
    }),
    env,
  } as never);
  return { response, cookie: response.headers.get('Set-Cookie') ?? '' };
}

describe('password verifier', () => {
  it('stores no plaintext and verifies the right password only', async () => {
    const verifier = await createPasswordVerifier('correct horse', PEPPER);
    expect(verifier).toMatchObject({ scheme: 'hmac-sha256-v1' });
    expect(verifier.salt).not.toContain('correct horse');
    expect(verifier.verifier).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', verifier, PEPPER)).toBe(true);
    expect(await verifyPassword('wrong', verifier, PEPPER)).toBe(false);
    expect(await verifyPassword('correct horse', verifier, 'wrong-pepper')).toBe(false);
    expect(await verifyPassword('correct horse', { ...verifier, password_scheme: 'unsupported' }, PEPPER)).toBe(false);
  });
});

describe('sessions', () => {
  it('stores hashes, reads both cookie names, and revokes sessions', async () => {
    await insertUser();
    const request = new Request('https://amikit.test/api/auth/login', {
      headers: { 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'Worker test' },
    });
    const created = await createSession(env.DB, 'u1', request, NOW);
    expect(created.expiresAt).toBe('2026-12-04T08:00:00.000Z');

    const stored = await env.DB.prepare(
      `SELECT token_hash, ip_hash, user_agent FROM admin_sessions WHERE user_id = 'u1'`,
    ).first<{ token_hash: string; ip_hash: string; user_agent: string }>();
    expect(stored?.token_hash).not.toBe(created.token);
    expect(stored?.ip_hash).not.toBe('203.0.113.9');
    expect(stored?.user_agent).toBe('Worker test');

    for (const name of ['__Host-amikit_session', 'amikit_session']) {
      const authRequest = new Request('https://amikit.test/api/auth/session', {
        headers: { Cookie: `${name}=${created.token}` },
      });
      await expect(readSession(env.DB, authRequest, new Date('2026-12-04T01:00:00.000Z'))).resolves.toMatchObject({ id: 'u1', username: 'ana', role: 'superadmin' });
    }

    await revokeSession(env.DB, created.token, new Date('2026-12-04T01:00:00.000Z'));
    const revokedRequest = new Request('https://amikit.test/api/auth/session', {
      headers: { Cookie: `__Host-amikit_session=${created.token}` },
    });
    await expect(readSession(env.DB, revokedRequest, new Date('2026-12-04T01:00:00.000Z'))).resolves.toBeNull();
  });

  it('rejects expired sessions and inactive users', async () => {
    await insertUser();
    const request = new Request('https://amikit.test', { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
    const created = await createSession(env.DB, 'u1', request, NOW);
    const authRequest = new Request('https://amikit.test', { headers: { Cookie: `__Host-amikit_session=${created.token}` } });
    await expect(readSession(env.DB, authRequest, new Date('2026-12-04T08:00:00.000Z'))).resolves.toBeNull();

    const current = await createSession(env.DB, 'u1', request, NOW);
    await env.DB.prepare(`UPDATE admin_users SET active = 0 WHERE id = 'u1'`).run();
    const inactiveRequest = new Request('https://amikit.test', { headers: { Cookie: `amikit_session=${current.token}` } });
    await expect(readSession(env.DB, inactiveRequest, new Date('2026-12-04T01:00:00.000Z'))).resolves.toBeNull();
  });

  it('uses secure and local cookie names correctly', () => {
    expect(sessionCookie('token', '2026-12-04T08:00:00.000Z', true)).toBe('__Host-amikit_session=token; Expires=Fri, 04 Dec 2026 08:00:00 GMT; Secure; HttpOnly; SameSite=Lax; Path=/');
    expect(sessionCookie('token', '2026-12-04T08:00:00.000Z', false)).toBe('amikit_session=token; Expires=Fri, 04 Dec 2026 08:00:00 GMT; HttpOnly; SameSite=Lax; Path=/');
  });
});

describe('same-origin protection', () => {
  it('allows absent or matching Origin and rejects a different Origin', () => {
    expect(() => assertSameOrigin(new Request('https://amikit.test/api/admin'))).not.toThrow();
    expect(() => assertSameOrigin(new Request('https://amikit.test/api/admin', { headers: { Origin: 'https://amikit.test' } }))).not.toThrow();
    expect(() => assertSameOrigin(new Request('https://amikit.test/api/admin', { headers: { Origin: 'https://evil.test' } }))).toThrow();
  });
});

describe('login rate limits', () => {
  it('blocks a username after five failures and clears the username row', async () => {
    for (let i = 0; i < 5; i++) await recordLoginFailure(env.DB, 'username', 'ana', NOW);
    await expect(consumeLoginAttempt(env.DB, 'username', 'ana', NOW)).resolves.toEqual({ allowed: false, retryAfterSeconds: 900 });
    await clearLoginFailures(env.DB, 'username', 'ana');
    await expect(consumeLoginAttempt(env.DB, 'username', 'ana', NOW)).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('keeps the 15-minute boundary millisecond-accurate', async () => {
    const start = new Date('2026-12-04T00:00:00.999Z');
    const beforeBoundary = new Date('2026-12-04T00:15:00.998Z');
    const atBoundary = new Date('2026-12-04T00:15:00.999Z');

    for (let i = 0; i < 5; i++) await recordLoginFailure(env.DB, 'username', 'lockout-boundary', start);
    await expect(consumeLoginAttempt(env.DB, 'username', 'lockout-boundary', beforeBoundary)).resolves.toEqual({ allowed: false, retryAfterSeconds: 1 });
    await expect(consumeLoginAttempt(env.DB, 'username', 'lockout-boundary', atBoundary)).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });

    for (let i = 0; i < 4; i++) await recordLoginFailure(env.DB, 'username', 'before-boundary', start);
    await recordLoginFailure(env.DB, 'username', 'before-boundary', beforeBoundary);
    const before = await env.DB.prepare(`SELECT failures, window_start FROM auth_attempts WHERE scope = 'username' AND identifier = 'before-boundary'`).first<{ failures: number; window_start: string }>();
    expect(before).toEqual({ failures: 5, window_start: start.toISOString() });

    for (let i = 0; i < 4; i++) await recordLoginFailure(env.DB, 'username', 'at-boundary', start);
    await recordLoginFailure(env.DB, 'username', 'at-boundary', atBoundary);
    const at = await env.DB.prepare(`SELECT failures, window_start, blocked_until FROM auth_attempts WHERE scope = 'username' AND identifier = 'at-boundary'`).first<{ failures: number; window_start: string; blocked_until: string | null }>();
    expect(at).toEqual({ failures: 1, window_start: atBoundary.toISOString(), blocked_until: null });
  });

  it('blocks an IP after twenty failures and resets expired windows', async () => {
    for (let i = 0; i < 20; i++) await recordLoginFailure(env.DB, 'ip', '203.0.113.9', NOW);
    await expect(consumeLoginAttempt(env.DB, 'ip', '203.0.113.9', NOW)).resolves.toEqual({ allowed: false, retryAfterSeconds: 900 });
    const later = new Date('2026-12-04T00:15:00.000Z');
    await expect(consumeLoginAttempt(env.DB, 'ip', '203.0.113.9', later)).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
    await recordLoginFailure(env.DB, 'ip', '203.0.113.9', later);
    const row = await env.DB.prepare(`SELECT failures, window_start, blocked_until FROM auth_attempts WHERE scope = 'ip' AND identifier = '203.0.113.9'`).first<{ failures: number; window_start: string; blocked_until: string | null }>();
    expect(row).toEqual({ failures: 1, window_start: later.toISOString(), blocked_until: null });
  });
});

it('does not lose concurrent failures for the same username', async () => {
  await Promise.all(Array.from({ length: 5 }, () => recordLoginFailure(env.DB, 'username', 'ana', NOW)));
  await expect(consumeLoginAttempt(env.DB, 'username', 'ana', NOW)).resolves.toEqual({ allowed: false, retryAfterSeconds: 900 });
});


describe('auth routes and user management', () => {
  it('returns a generic error for unknown users and throttles repeated failures', async () => {
    for (let i = 0; i < 5; i++) {
      const { response, cookie } = await loginAs(' nobody ', 'wrong');
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'invalid_credentials' });
      expect(cookie).toBe('');
    }
    const { response } = await loginAs('nobody', 'wrong');
    expect(response.status).toBe(429);
    expect(JSON.stringify(await response.json())).not.toContain('nobody');
  });

  it('normalizes login, creates a session, reads it, and logs out', async () => {
    await seedAuthUser({ id: 'super', username: 'ana', role: 'superadmin' });
    const { response, cookie } = await loginAs(' ANA ');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: 'super', username: 'ana', role: 'superadmin' } });
    expect(cookie).toMatch(/^amikit_session=/);
    expect((await currentSession({ request: new Request('https://amikit.test/api/auth/session', { headers: { Cookie: cookie } }), env } as never)).status).toBe(200);
    const loggedOut = await logout({ request: new Request('https://amikit.test/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } }), env } as never);
    expect(loggedOut.status).toBe(200);
    expect(loggedOut.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect((await currentSession({ request: new Request('https://amikit.test/api/auth/session', { headers: { Cookie: cookie } }), env } as never)).status).toBe(401);
  });

  it('forbids admins from listing or mutating users but allows superadmins to manage them', async () => {
    await seedAuthUser({ id: 'super', username: 'super', role: 'superadmin' });
    await seedAuthUser({ id: 'admin', username: 'admin', role: 'admin' });
    const { cookie: adminCookie } = await loginAs('admin');
    const denied = await createUser({ request: new Request('https://amikit.test/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: JSON.stringify({ username: 'nuevo', password: STAFF_PASSWORD }) }), env } as never);
    expect(denied.status).toBe(403);
    expect((await listUsers({ request: new Request('https://amikit.test/api/admin/users', { headers: { Cookie: adminCookie } }), env } as never)).status).toBe(403);

    const { cookie: superCookie } = await loginAs('super');
    expect((await listUsers({ request: new Request('https://amikit.test/api/admin/users', { headers: { Cookie: superCookie } }), env } as never)).status).toBe(200);
    const created = await createUser({ request: new Request('https://amikit.test/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: superCookie }, body: JSON.stringify({ username: ' Nuevo ', password: CREATED_PASSWORD, role: 'admin' }) }), env } as never);
    expect(created.status).toBe(201);
    const createdUser = await created.json() as { user: { id: string; username: string; role: string } };
    expect(createdUser.user).toMatchObject({ username: 'nuevo', role: 'admin' });

    const reset = await resetPassword({ params: { id: createdUser.user.id }, request: new Request('https://amikit.test/api/admin/users/x/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: superCookie }, body: JSON.stringify({ password: RESET_PASSWORD }) }), env } as never);
    expect(reset.status).toBe(200);
    expect((await loginAs('nuevo', RESET_PASSWORD)).response.status).toBe(200);
  });

  describe('password policy on create and reset', () => {
    const violations: Array<[string, string]> = [
      [compliantPassword(7), 'too_short'],
      [compliantPassword(13), 'too_long'],
      [buildPassword({ upper: 7, special: 1, digits: 1 }), 'missing_lowercase'],
      [buildPassword({ lower: 7, special: 1, digits: 1 }), 'missing_uppercase'],
      [buildPassword({ upper: 1, lower: 7, digits: 1 }), 'missing_special'],
    ];

    async function superCookie(): Promise<string> {
      await seedAuthUser({ id: 'super', username: 'super', role: 'superadmin', password: WEAK_PASSWORD });
      return (await loginAs('super', WEAK_PASSWORD)).cookie;
    }

    const create = (cookie: string, password: string) => createUser({ request: new Request('https://amikit.test/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ username: 'nuevo', password }) }), env } as never);
    const reset = (cookie: string, id: string, password: string) => resetPassword({ params: { id }, request: new Request('https://amikit.test/api/admin/users/x/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ password }) }), env } as never);

    it('logs in a seeded user whose password does not meet the policy', async () => {
      await superCookie();
    });

    it.each(violations)('create rejects %s with %s', async (password, reason) => {
      const cookie = await superCookie();
      const response = await create(cookie, password);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_password', reasons: [reason] });
      expect(await env.DB.prepare('SELECT id FROM admin_users WHERE username = ?').bind('nuevo').first()).toBeNull();
    });

    it.each(violations)('reset rejects %s with %s', async (password, reason) => {
      const cookie = await superCookie();
      await seedAuthUser({ id: 'target', username: 'target', role: 'admin', password: ORIGINAL_PASSWORD });
      const response = await reset(cookie, 'target', password);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_password', reasons: [reason] });
      expect((await loginAs('target', ORIGINAL_PASSWORD)).response.status).toBe(200);
    });

    it('keeps 400 for a missing password on both endpoints', async () => {
      const cookie = await superCookie();
      await seedAuthUser({ id: 'target', username: 'target', role: 'admin' });
      expect((await create(cookie, '')).status).toBe(400);
      expect((await reset(cookie, 'target', '')).status).toBe(400);
    });

    it('accepts a compliant password and lets the created user log in', async () => {
      const cookie = await superCookie();
      const created = await create(cookie, GOOD_PASSWORD);
      expect(created.status).toBe(201);
      expect((await loginAs('nuevo', GOOD_PASSWORD)).response.status).toBe(200);
    });
  });

  it('does not deactivate the last active superadmin', async () => {
    await seedAuthUser({ id: 'super', username: 'super', role: 'superadmin' });
    const { cookie } = await loginAs('super');
    const response = await updateUser({ params: { id: 'super' }, request: new Request('https://amikit.test/api/admin/users/super', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ active: false }) }), env } as never);
    expect(response.status).toBe(409);
  });

  it('keeps one active superadmin when two superadmins deactivate each other concurrently', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie: oneCookie } = await loginAs('one');
    const { cookie: twoCookie } = await loginAs('two');
    const patch = (id: string, cookie: string) => updateUser({ params: { id }, request: new Request(`https://amikit.test/api/admin/users/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ active: false }) }), env } as never);
    const statuses = (await Promise.all([patch('two', oneCookie), patch('one', twoCookie)])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM admin_users WHERE role = 'superadmin' AND active = 1`).first<{ count: number }>();
    expect(row?.count).toBe(1);
  });

  it('applies only the requested fields so concurrent edits do not undo each other', async () => {
    await seedAuthUser({ id: 'super', username: 'super', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    await Promise.all([
      updateAdminUser(env.DB, 'staff', { username: 'renamed', now: NOW.toISOString() }),
      updateAdminUser(env.DB, 'staff', { active: 0, now: NOW.toISOString() }),
    ]);
    const row = await env.DB.prepare(`SELECT username, active FROM admin_users WHERE id = 'staff'`).first<{ username: string; active: number }>();
    expect(row).toEqual({ username: 'renamed', active: 0 });
  });
});

describe('user management guards', () => {
  const H = (cookie: string) => ({ 'Content-Type': 'application/json', Cookie: cookie });
  const patch = (cookie: string, id: string, body: unknown) => updateUser({ params: { id }, request: new Request(`https://amikit.test/api/admin/users/${id}`, { method: 'PATCH', headers: H(cookie), body: JSON.stringify(body) }), env } as never);
  const create = (cookie: string, body: unknown) => createUser({ request: new Request('https://amikit.test/api/admin/users', { method: 'POST', headers: H(cookie), body: JSON.stringify(body) }), env } as never);
  const reset = (cookie: string, id: string, body: unknown) => resetPassword({ params: { id }, request: new Request(`https://amikit.test/api/admin/users/${id}/password`, { method: 'POST', headers: H(cookie), body: JSON.stringify(body) }), env } as never);
  const sessionStatus = async (cookie: string) => (await currentSession({ request: new Request('https://amikit.test/api/auth/session', { headers: { Cookie: cookie } }), env } as never)).status;
  const roleOf = async (id: string) => (await env.DB.prepare('SELECT role FROM admin_users WHERE id = ?').bind(id).first<{ role: string }>())?.role;

  it('rejects demoting a superadmin by another superadmin with superadmin_role_locked', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    const response = await patch(cookie, 'two', { role: 'admin' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'superadmin_role_locked' });
    expect(await roleOf('two')).toBe('superadmin');
  });

  it('rejects a superadmin demoting themselves with superadmin_role_locked', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    const response = await patch(cookie, 'one', { role: 'admin' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'superadmin_role_locked' });
    expect(await roleOf('one')).toBe('superadmin');
  });

  it('keeps superadmin_role_locked when two superadmins demote each other concurrently', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie: oneCookie } = await loginAs('one');
    const { cookie: twoCookie } = await loginAs('two');
    const responses = await Promise.all([patch(oneCookie, 'two', { role: 'admin' }), patch(twoCookie, 'one', { role: 'admin' })]);
    expect(responses.map((r) => r.status)).toEqual([409, 409]);
    expect(await Promise.all(responses.map((r) => r.json()))).toEqual([{ error: 'superadmin_role_locked' }, { error: 'superadmin_role_locked' }]);
    expect(await roleOf('one')).toBe('superadmin');
    expect(await roleOf('two')).toBe('superadmin');
  });

  it('treats the same role on a superadmin as a no-op success', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    expect((await patch(cookie, 'one', { role: 'superadmin' })).status).toBe(200);
    expect(await roleOf('one')).toBe('superadmin');
  });

  it('promotes an admin to superadmin', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie } = await loginAs('one');
    expect((await patch(cookie, 'staff', { role: 'superadmin' })).status).toBe(200);
    expect(await roleOf('staff')).toBe('superadmin');
  });

  it('blocks self-deactivation with cannot_modify_self even with another superadmin', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    const response = await patch(cookie, 'one', { active: false });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'cannot_modify_self' });
    expect((await env.DB.prepare('SELECT active FROM admin_users WHERE id = ?').bind('one').first<{ active: number }>())?.active).toBe(1);
  });

  it('still allows deactivating another superadmin', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'two', username: 'two', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    expect((await patch(cookie, 'two', { active: false })).status).toBe(200);
  });

  it('returns 404 user_not_found when patching an unknown id', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    const { cookie } = await loginAs('one');
    const response = await patch(cookie, 'ghost', { active: false });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'user_not_found' });
  });

  it.each([[{ role: 'root' }], [{ username: '   ' }]])('rejects invalid patch %j with invalid_user', async (body) => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie } = await loginAs('one');
    const response = await patch(cookie, 'staff', body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_user' });
  });

  it('rejects a duplicate username on create and on rename with username_taken', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie } = await loginAs('one');
    const created = await create(cookie, { username: ' Staff ', password: GOOD_PASSWORD });
    expect(created.status).toBe(409);
    expect(await created.json()).toEqual({ error: 'username_taken' });
    const renamed = await patch(cookie, 'staff', { username: 'ONE' });
    expect(renamed.status).toBe(409);
    expect(await renamed.json()).toEqual({ error: 'username_taken' });
  });

  it('returns 404 and 400 from the password endpoint', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie } = await loginAs('one');
    const missing = await reset(cookie, 'ghost', { password: GOOD_PASSWORD });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'user_not_found' });
    const invalid = await reset(cookie, 'staff', {});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'invalid_password' });
  });

  it('rejects the session of a deactivated user through the endpoint flow', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie } = await loginAs('one');
    const { cookie: staffCookie } = await loginAs('staff');
    expect(await sessionStatus(staffCookie)).toBe(200);
    expect((await patch(cookie, 'staff', { active: false })).status).toBe(200);
    expect(await sessionStatus(staffCookie)).toBe(401);
  });

  it('revokes every session of the target on password reset', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin', password: ORIGINAL_PASSWORD });
    const { cookie } = await loginAs('one');
    const { cookie: first } = await loginAs('staff', ORIGINAL_PASSWORD);
    const { cookie: second } = await loginAs('staff', ORIGINAL_PASSWORD);
    expect((await reset(cookie, 'staff', { password: GOOD_PASSWORD })).status).toBe(200);
    expect(await sessionStatus(first)).toBe(401);
    expect(await sessionStatus(second)).toBe(401);
    expect(await sessionStatus(cookie)).toBe(200);
    expect((await loginAs('staff', GOOD_PASSWORD)).response.status).toBe(200);
  });

  it('keeps the current session but revokes the other sessions when resetting your own password', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    const { cookie: current } = await loginAs('one');
    const { cookie: other } = await loginAs('one');
    expect((await reset(current, 'one', { password: GOOD_PASSWORD })).status).toBe(200);
    expect(await sessionStatus(current)).toBe(200);
    expect(await sessionStatus(other)).toBe(401);
  });

  const failSessionWrites = () => env.DB.exec(`CREATE TRIGGER fail_session_update BEFORE UPDATE ON admin_sessions BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
  const restoreSessionWrites = () => env.DB.exec('DROP TRIGGER IF EXISTS fail_session_update;');

  it('revokes the sessions of a deactivated user so reactivation cannot revive old cookies', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin', password: GOOD_PASSWORD });
    const { cookie: superCookie } = await loginAs('one');
    const { cookie: staffCookie } = await loginAs('staff', GOOD_PASSWORD);
    expect(await sessionStatus(staffCookie)).toBe(200);
    expect((await patch(superCookie, 'staff', { active: false })).status).toBe(200);
    expect((await patch(superCookie, 'staff', { active: true })).status).toBe(200);
    expect(await sessionStatus(staffCookie)).toBe(401);
    expect((await loginAs('staff', GOOD_PASSWORD)).response.status).toBe(200);
  });

  it('does not revoke sessions when the deactivation is refused or the user stays active', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie: superCookie } = await loginAs('one');
    const { cookie: staffCookie } = await loginAs('staff');
    expect((await patch(superCookie, 'one', { active: false })).status).toBe(409);
    expect((await patch(superCookie, 'staff', { role: 'superadmin' })).status).toBe(200);
    expect(await sessionStatus(superCookie)).toBe(200);
    expect(await sessionStatus(staffCookie)).toBe(200);
  });

  it('keeps the user active when revoking their sessions fails during deactivation', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin' });
    const { cookie: superCookie } = await loginAs('one');
    const { cookie: staffCookie } = await loginAs('staff');
    await failSessionWrites();
    try {
      expect((await patch(superCookie, 'staff', { active: false })).status).not.toBe(200);
    } finally {
      await restoreSessionWrites();
    }
    const row = await env.DB.prepare(`SELECT active FROM admin_users WHERE id = 'staff'`).first<{ active: number }>();
    expect(row?.active).toBe(1);
    expect(await sessionStatus(staffCookie)).toBe(200);
  });

  it('does not change the password when revoking sessions fails during a reset', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    await seedAuthUser({ id: 'staff', username: 'staff', role: 'admin', password: GOOD_PASSWORD });
    const { cookie: superCookie } = await loginAs('one');
    const { cookie: staffCookie } = await loginAs('staff', GOOD_PASSWORD);
    await failSessionWrites();
    try {
      await expect(reset(superCookie, 'staff', { password: OTHER_PASSWORD })).rejects.toBeDefined();
    } finally {
      await restoreSessionWrites();
    }
    expect(await sessionStatus(staffCookie)).toBe(200);
    expect((await loginAs('staff', GOOD_PASSWORD)).response.status).toBe(200);
    expect((await loginAs('staff', OTHER_PASSWORD)).response.status).toBe(401);
  });

  it('revokeUserSessions skips already revoked sessions and the excepted hash', async () => {
    await seedAuthUser({ id: 'one', username: 'one', role: 'superadmin' });
    const a = await createSession(env.DB, 'one', new Request('https://amikit.test'), NOW);
    const b = await createSession(env.DB, 'one', new Request('https://amikit.test'), NOW);
    await revokeUserSessions(env.DB, 'one', new Date('2026-12-04T01:00:00.000Z'), await currentSessionHash(new Request('https://amikit.test', { headers: { Cookie: `amikit_session=${b.token}` } })));
    const rows = await env.DB.prepare('SELECT revoked_at FROM admin_sessions ORDER BY created_at, token_hash').all<{ revoked_at: string | null }>();
    expect(rows.results.filter((r) => r.revoked_at === null)).toHaveLength(1);
    expect(a.token).not.toBe(b.token);
  });
});
