import type { Env } from '../../_lib/env';
import { adjustStock } from '../../_lib/db/stock';
import { assertSameOrigin, jsonError, jsonOk } from '../../_lib/http';
import { requireAdmin } from './_middleware';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const NOTE_MAX = 200;
const AMOUNT_MAX = 1_000_000;

const STATUS = { unknown_variant: 404, below_reserved: 409, invalid_amount: 400 } as const;

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const user = await requireAdmin({ request, env });
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const { operationId, variantId, mode, amount, note } = body ?? {};
    const trimmedNote = typeof note === 'string' ? note.trim() : '';
    if (
      typeof operationId !== 'string' || !ID_PATTERN.test(operationId) ||
      typeof variantId !== 'string' || !ID_PATTERN.test(variantId) ||
      (mode !== 'delta' && mode !== 'set') ||
      typeof amount !== 'number' || !Number.isInteger(amount) || Math.abs(amount) > AMOUNT_MAX ||
      !trimmedNote || trimmedNote.length > NOTE_MAX
    ) {
      return jsonError(400, 'invalid_request');
    }
    const result = await adjustStock(env.DB, { operationId, variantId, mode, amount, note: trimmedNote, actorId: user.id, now: new Date().toISOString() });
    return result.ok ? jsonOk({ ok: true }, { headers: { 'Cache-Control': 'no-store' } }) : jsonError(STATUS[result.code], result.code);
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('stock_adjust_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
