import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { assertSameOrigin } from '../../functions/_lib/http';
import { createPasswordVerifier, verifyPassword } from '../../functions/_lib/auth/password';
import { createSession, readSession, revokeSession, sessionCookie } from '../../functions/_lib/auth/session';
import { clearLoginFailures, consumeLoginAttempt, recordLoginFailure } from '../../functions/_lib/auth/rateLimit';
import { resetDb } from './setup';

const PEPPER = 'test-pepper-with-at-least-32-bytes';
const NOW = new Date('2026-12-04T00:00:00.000Z');

beforeEach(resetDb);

async function insertUser(active = 1): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('u1', 'ana', 'hmac-sha256-v1', 'salt', 'verifier', 'superadmin', ?, ?, ?, ?)`,
  ).bind(active, NOW.toISOString(), NOW.toISOString(), NOW.toISOString()).run();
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
    for (let i = 0; i < 4; i++) await recordLoginFailure(env.DB, 'username', 'before-boundary', start);
    await recordLoginFailure(env.DB, 'username', 'before-boundary', beforeBoundary);
    const before = await env.DB.prepare(`SELECT failures, window_start FROM auth_attempts WHERE scope = 'username' AND identifier = 'before-boundary'`).first<{ failures: number; window_start: string }>();
    expect(before).toEqual({ failures: 5, window_start: start.toISOString() });

    const atBoundary = new Date('2026-12-04T00:15:00.999Z');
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
