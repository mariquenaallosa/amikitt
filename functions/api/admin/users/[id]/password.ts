import type { Env } from '../../../../_lib/env';
import { createPasswordVerifier } from '../../../../_lib/auth/password';
import { currentSessionHash } from '../../../../_lib/auth/session';
import { findUserById, resetPasswordAndRevokeSessions } from '../../../../_lib/db/users';
import { requireSuperadmin } from '../../_middleware';
import { validatePassword } from '../../../../../src/domain/passwordPolicy';
import { jsonError, jsonOk, readJson } from '../../../../_lib/http';

export const onRequestPost = async ({ params, request, env }: { params: { id: string }; request: Request; env: Env }): Promise<Response> => {
  try {
    const actor = await requireSuperadmin({ request, env });
    if (!await findUserById(env.DB, params.id)) return jsonError(404, 'user_not_found');
    const body = await readJson<{ password?: string }>(request);
    if (!body.password) return jsonError(400, 'invalid_password');
    const check = validatePassword(body.password);
    if (!check.ok) return jsonError(400, 'invalid_password', { reasons: check.reasons });
    const verifier = await createPasswordVerifier(body.password, env.SESSION_PEPPER);
    // Old cookies must stop working; spare only the caller's own session when resetting their own password.
    const keep = actor.id === params.id ? await currentSessionHash(request) : null;
    await resetPasswordAndRevokeSessions(env.DB, params.id, { ...verifier, now: new Date().toISOString() }, keep);
    return jsonOk({ ok: true });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
