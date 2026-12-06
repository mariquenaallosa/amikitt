import type { Env } from '../../_lib/env';
import { expirePendingOrders } from '../../_lib/db/expiration';
import { jsonError, jsonOk } from '../../_lib/http';

/** Constant-time comparison so the secret cannot be guessed byte by byte from response timing. */
async function sameSecret(received: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([received, expected].map(async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))));
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

/** Called by the expiration Worker on a schedule. Guarded by the shared `CRON_SECRET`. */
export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    const authorization = request.headers.get('Authorization') ?? '';
    if (!env.CRON_SECRET || !authorization.startsWith('Bearer ') || !(await sameSecret(authorization.slice(7), env.CRON_SECRET))) {
      return jsonError(401, 'unauthorized');
    }
    return jsonOk(await expirePendingOrders(env.DB, new Date()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('expiration_failed', error instanceof Error ? error.message : 'unknown');
    return jsonError(500, 'internal_error');
  }
};
