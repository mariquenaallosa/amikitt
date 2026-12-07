import type { Env } from '../../../../_lib/env';
import { transitionOrder } from '../../../../_lib/db/orders';
import { assertSameOrigin, jsonError, jsonOk } from '../../../../_lib/http';
import { requireAdmin } from '../../_middleware';

const TARGETS = ['Confirmed', 'Assembled', 'Delivered', 'Cancelled', 'Expired'] as const;
type Target = (typeof TARGETS)[number];

export const onRequestPost = async ({ request, env, params }: { request: Request; env: Env; params: { id: string } }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const user = await requireAdmin({ request, env });
    const body = await request.json().catch(() => null) as { status?: unknown } | null;
    if (!body || !TARGETS.includes(body.status as Target)) return jsonError(400, 'invalid_status');
    const result = await transitionOrder(env.DB, params.id, body.status as Target, user.id, new Date());
    if (result.ok) return jsonOk({ order: result.order }, { headers: { 'Cache-Control': 'no-store' } });
    return jsonError(result.code === 'not_found' ? 404 : 409, result.code);
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('order_status_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
