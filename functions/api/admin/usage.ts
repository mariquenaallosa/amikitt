import type { Env } from '../../_lib/env';
import { jsonOk } from '../../_lib/http';
import { requireAdmin } from './_middleware';

/** Cloudflare free-plan ceilings this panel can honestly measure from inside the app. */
export const USAGE_LIMITS = {
  dbStorageBytes: 5 * 1024 ** 3,
  r2StorageBytes: 10 * 1024 ** 3,
  d1WritesPerDay: 100_000,
} as const;

const R2_LIST_CAP = 10_000;

async function count(env: Env, sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Approximate free-plan usage for the admin home alert.
 * Storage is measured exactly (D1 page count, R2 listing); writes in the last
 * 24 h are estimated from stock movements plus ~5 counted writes per order.
 * Reads (D1) and total requests (Pages/Workers) cannot be measured from inside
 * the app — those live in the Cloudflare dashboard.
 */
export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const [ordersTotal, ordersLast24h, movementsLast24h, products, kits, variants] = await Promise.all([
      count(env, 'SELECT count(*) AS n FROM orders'),
      count(env, 'SELECT count(*) AS n FROM orders WHERE created_at >= ?', since),
      count(env, 'SELECT count(*) AS n FROM stock_movements WHERE created_at >= ?', since),
      count(env, 'SELECT count(*) AS n FROM products'),
      count(env, 'SELECT count(*) AS n FROM kits'),
      count(env, 'SELECT count(*) AS n FROM variants'),
    ]);

    let dbBytes: number | null = null;
    try {
      // D1 answers the pragma table-valued functions; bare PRAGMA statements return no row.
      const pageCount = await env.DB.prepare('SELECT page_count FROM pragma_page_count()').first<{ page_count: number }>();
      const pageSize = await env.DB.prepare('SELECT page_size FROM pragma_page_size()').first<{ page_size: number }>();
      if (pageCount && pageSize) dbBytes = pageCount.page_count * pageSize.page_size;
    } catch {
      dbBytes = null;
    }
    if (dbBytes === null) {
      try {
        const execResult = await env.DB.exec('PRAGMA page_count; PRAGMA page_size;');
        const rows = (execResult.results ?? []) as Array<Array<Record<string, number>>>;
        const pageCount = rows[0]?.[0]?.page_count;
        const pageSize = rows[1]?.[0]?.page_size;
        if (typeof pageCount === 'number' && typeof pageSize === 'number') dbBytes = pageCount * pageSize;
      } catch {
        dbBytes = null;
      }
    }

    let objects = 0;
    let bytes = 0;
    let truncated = false;
    let cursor: string | undefined;
    do {
      const page = await env.IMAGES.list({ limit: 1000, cursor });
      objects += page.objects.length;
      bytes += page.objects.reduce((sum: number, object: { size: number }) => sum + object.size, 0);
      truncated = page.truncated;
      cursor = page.truncated ? page.cursor : undefined;
      if (objects >= R2_LIST_CAP) break;
    } while (cursor);

    return jsonOk({
      limits: USAGE_LIMITS,
      dbBytes,
      images: { objects, bytes, truncated },
      ordersTotal,
      ordersLast24h,
      movementsLast24h,
      writesLast24hApprox: movementsLast24h + ordersLast24h * 5,
      products,
      kits,
      variants,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
