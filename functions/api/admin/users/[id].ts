import type { Env } from '../../../_lib/env';
import { activeSuperadminCount, findUserById, updateAdminUser, type AdminRole } from '../../../_lib/db/users';
import { requireSuperadmin } from '../_middleware';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';

export const onRequestPatch = async ({ params, request, env }: { params: { id: string }; request: Request; env: Env }): Promise<Response> => {
  try {
    await requireSuperadmin({ request, env });
    const user = await findUserById(env.DB, params.id);
    if (!user) return jsonError(404, 'user_not_found');
    const body = await readJson<{ username?: string; role?: AdminRole; active?: boolean }>(request);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : undefined;
    const role = body.role;
    const active = typeof body.active === 'boolean' ? Number(body.active) : undefined;
    if ((role && !['admin', 'superadmin'].includes(role)) || (body.username !== undefined && !username)) return jsonError(400, 'invalid_user');
    const removesLastSuperadmin = user.role === 'superadmin' && user.active === 1 && (role === 'admin' || active === 0);
    if (removesLastSuperadmin && await activeSuperadminCount(env.DB) <= 1) return jsonError(409, 'last_superadmin');
    await updateAdminUser(env.DB, user.id, { username, role, active, now: new Date().toISOString() });
    const updated = await findUserById(env.DB, user.id);
    return jsonOk({ user: updated });
  } catch (error) {
    if (error instanceof Response) return error;
    return jsonError(409, 'username_taken');
  }
};
