import type { Env } from '../../../_lib/env';
import { listAdminOrders } from '../../../_lib/db/orders';
import { jsonError, jsonOk } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    return jsonOk({ orders: await listAdminOrders(env.DB) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('admin_orders_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
