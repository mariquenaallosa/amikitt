import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  consumeCheckoutAttempt,
  hashClientIp,
  releaseCheckoutAttempt,
} from '../../functions/_lib/db/checkoutAttempts';
import { resetDb } from './setup';

const HOUR_MS = 3_600_000;
const T0 = new Date('2026-12-09T10:00:00.000Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

beforeEach(resetDb);

describe('consumeCheckoutAttempt', () => {
  it('allows the first five attempts and refuses the sixth with a bounded retry delay', async () => {
    for (let i = 1; i <= 5; i += 1) {
      expect((await consumeCheckoutAttempt(env.DB, 'h1', T0)).allowed).toBe(true);
    }
    const sixth = await consumeCheckoutAttempt(env.DB, 'h1', later(60_000));
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSeconds).toBeGreaterThan(0);
    expect(sixth.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(sixth.retryAfterSeconds).toBe(3540);
  });

  it('keeps different hashes independent', async () => {
    for (let i = 0; i < 6; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    expect((await consumeCheckoutAttempt(env.DB, 'h2', T0)).allowed).toBe(true);
  });

  it('resets the window once it has expired', async () => {
    for (let i = 0; i < 6; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(HOUR_MS - 1))).allowed).toBe(false);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(HOUR_MS))).allowed).toBe(true);
  });

  it('does not extend the block with refused attempts', async () => {
    for (let i = 0; i < 5; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    for (let i = 1; i <= 10; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', later(i * 60_000));
    const row = await env.DB.prepare('SELECT window_start, count FROM checkout_attempts WHERE ip_hash = ?')
      .bind('h1').first<{ window_start: string; count: number }>();
    expect(row?.window_start).toBe(T0.toISOString());
    expect(row?.count).toBe(6);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(HOUR_MS))).allowed).toBe(true);
  });

  it('honours custom limit and window options', async () => {
    const options = { limit: 2, windowMs: 1000 };
    expect((await consumeCheckoutAttempt(env.DB, 'h1', T0, options)).allowed).toBe(true);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', T0, options)).allowed).toBe(true);
    const refused = await consumeCheckoutAttempt(env.DB, 'h1', T0, options);
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(1000), options)).allowed).toBe(true);
  });

  it('allows exactly the limit under concurrent calls', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => consumeCheckoutAttempt(env.DB, 'burst', T0)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });
});

describe('releaseCheckoutAttempt', () => {
  it('gives a slot back', async () => {
    for (let i = 0; i < 5; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    await releaseCheckoutAttempt(env.DB, 'h1', later(1000));
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(2000))).allowed).toBe(true);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(3000))).allowed).toBe(false);
  });

  it('frees exactly one slot even after refused attempts', async () => {
    for (let i = 0; i < 9; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    await releaseCheckoutAttempt(env.DB, 'h1', later(1000));
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(2000))).allowed).toBe(true);
    expect((await consumeCheckoutAttempt(env.DB, 'h1', later(3000))).allowed).toBe(false);
  });

  it('never drops the count below zero and ignores unknown hashes', async () => {
    await releaseCheckoutAttempt(env.DB, 'missing', T0);
    await consumeCheckoutAttempt(env.DB, 'h1', T0);
    await releaseCheckoutAttempt(env.DB, 'h1', T0);
    await releaseCheckoutAttempt(env.DB, 'h1', T0);
    const row = await env.DB.prepare('SELECT count FROM checkout_attempts WHERE ip_hash = ?')
      .bind('h1').first<{ count: number }>();
    expect(row?.count).toBe(0);
  });

  it('does not touch a window that already rolled over', async () => {
    for (let i = 0; i < 5; i += 1) await consumeCheckoutAttempt(env.DB, 'h1', T0);
    await releaseCheckoutAttempt(env.DB, 'h1', later(HOUR_MS));
    const row = await env.DB.prepare('SELECT count FROM checkout_attempts WHERE ip_hash = ?')
      .bind('h1').first<{ count: number }>();
    expect(row?.count).toBe(5);
  });
});

describe('hashClientIp', () => {
  const requestFrom = (ip?: string) =>
    new Request('https://example.test/api/orders', ip ? { headers: { 'CF-Connecting-IP': ip } } : {});

  it('stores a hash, never the raw address', async () => {
    const hash = await hashClientIp(requestFrom('203.0.113.7'));
    expect(hash).not.toContain('203.0.113.7');
    expect(hash).toBe(await hashClientIp(requestFrom('203.0.113.7')));
    expect(hash).not.toBe(await hashClientIp(requestFrom('203.0.113.8')));

    await consumeCheckoutAttempt(env.DB, hash, T0);
    const rows = await env.DB.prepare('SELECT ip_hash FROM checkout_attempts').all<{ ip_hash: string }>();
    expect(rows.results.map((r) => r.ip_hash)).toEqual([hash]);
    expect(JSON.stringify(rows.results)).not.toContain('203.0.113.7');
  });

  it('uses a shared unknown bucket when the header is missing', async () => {
    expect(await hashClientIp(requestFrom())).toBe(await hashClientIp(requestFrom()));
    expect(await hashClientIp(requestFrom())).not.toBe(await hashClientIp(requestFrom('203.0.113.7')));
  });
});
