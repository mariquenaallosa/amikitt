import type { Env } from '../../../_lib/env';
import { listStockMovements } from '../../../_lib/db/stock';
import { jsonError, jsonOk } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    const variantId = new URL(request.url).searchParams.get('variantId') ?? undefined;
    return jsonOk({ movements: await listStockMovements(env.DB, variantId || undefined) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('stock_movements_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
