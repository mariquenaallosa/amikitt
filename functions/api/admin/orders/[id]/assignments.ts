import type { Env } from '../../../../_lib/env';
import { reassignOrder } from '../../../../_lib/db/orders';
import { assertSameOrigin, jsonError, jsonOk } from '../../../../_lib/http';
import type { VariantAssignment } from '../../../../../src/domain/types';
import { requireAdmin } from '../../_middleware';

const KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_ASSIGNMENTS = 100;

const STATUS = { not_found: 404, invalid_status: 409, insufficient_stock: 409, invalid_assignments: 400, unknown_variant: 400, quantity_mismatch: 400 } as const;

export const onRequestPost = async ({ request, env, params }: { request: Request; env: Env; params: { id: string } }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const user = await requireAdmin({ request, env });
    const body = await request.json().catch(() => null) as { idempotencyKey?: unknown; assignments?: unknown } | null;
    if (!body || typeof body.idempotencyKey !== 'string' || !KEY_PATTERN.test(body.idempotencyKey)) return jsonError(400, 'invalid_request');
    if (!Array.isArray(body.assignments) || body.assignments.length === 0 || body.assignments.length > MAX_ASSIGNMENTS) return jsonError(400, 'invalid_assignments');
    const assignments: VariantAssignment[] = [];
    for (const raw of body.assignments as Record<string, unknown>[]) {
      if (typeof raw?.variantId !== 'string' || !raw.variantId || !Number.isInteger(raw.quantity)) return jsonError(400, 'invalid_assignments');
      assignments.push({ variantId: raw.variantId, variantLabel: '', quantity: raw.quantity as number, selectedBy: 'admin' });
    }
    const result = await reassignOrder(env.DB, params.id, assignments, user.id, new Date(), body.idempotencyKey);
    if (result.ok) return jsonOk({ order: result.order, replayed: result.replayed }, { headers: { 'Cache-Control': 'no-store' } });
    return jsonError(STATUS[result.code], result.code);
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('order_assignments_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
