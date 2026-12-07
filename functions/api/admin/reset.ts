import type { Env } from '../../_lib/env';
import { verifyPassword } from '../../_lib/auth/password';
import { currentSessionHash } from '../../_lib/auth/session';
import { findUserByUsername } from '../../_lib/db/users';
import { resetTestData } from '../../_lib/db/reset';
import { assertSameOrigin, jsonError, jsonOk, readJson } from '../../_lib/http';
import { requireSuperadmin } from './_middleware';

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    const user = await requireSuperadmin({ request, env });
    const body = await readJson<{ password?: unknown; confirmation?: unknown }>(request);
    if (body.confirmation !== 'ELIMINAR DATOS') return jsonError(400, 'invalid_confirmation');
    if (typeof body.password !== 'string') return jsonError(400, 'invalid_credentials');
    const credentials = await findUserByUsername(env.DB, user.username);
    if (!credentials || !(await verifyPassword(body.password, credentials, env.SESSION_PEPPER))) return jsonError(401, 'invalid_credentials');
    const tokenHash = await currentSessionHash(request);
    if (!tokenHash) return jsonError(401, 'unauthorized');
    const result = await resetTestData(env.DB, env.IMAGES, user.id, tokenHash, new Date());
    if (!result.ok) return jsonError(result.code === 'maintenance_required' ? 409 : 401, result.code);
    return jsonOk({ ok: true });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
