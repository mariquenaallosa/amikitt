import type { Env } from '../../_lib/env';
import { findOrderByToken } from '../../_lib/db/orders';
import { jsonError, jsonOk } from '../../_lib/http';

/** The only public way to read an order: the unguessable token from the checkout response. */
export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    const token = new URL(request.url).searchParams.get('token') ?? '';
    const order = await findOrderByToken(env.DB, token);
    if (!order) return jsonError(404, 'not_found');
    return jsonOk({ order }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('confirmation_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
