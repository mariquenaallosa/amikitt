import type { Env } from '../../../_lib/env';
import { createPasswordVerifier } from '../../../_lib/auth/password';
import { insertAdminUser, listAdminUsers, type AdminRole } from '../../../_lib/db/users';
import { requireSuperadmin } from '../_middleware';
import { validatePassword } from '../../../../src/domain/passwordPolicy';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';

function usernameOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireSuperadmin({ request, env });
    return jsonOk({ users: await listAdminUsers(env.DB) });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireSuperadmin({ request, env });
    const body = await readJson<{ username?: string; password?: string; role?: AdminRole }>(request);
    const username = usernameOf(body.username);
    const password = body.password ?? '';
    const role = body.role ?? 'admin';
    if (!username || !password || !['admin', 'superadmin'].includes(role)) return jsonError(400, 'invalid_user');
    const check = validatePassword(password);
    if (!check.ok) return jsonError(400, 'invalid_password', { reasons: check.reasons });
    const now = new Date().toISOString();
    const verifier = await createPasswordVerifier(password, env.SESSION_PEPPER);
    const { scheme, salt, verifier: digest } = verifier;
    const user = {
      id: crypto.randomUUID(),
      username,
      role,
      active: 1,
      ...{ password_scheme: scheme, password_salt: salt, password_verifier: digest },
      created_at: now,
      updated_at: now,
    };
    try {
      await insertAdminUser(env.DB, user);
    } catch {
      return jsonError(409, 'username_taken');
    }
    return jsonOk({ user: { id: user.id, username: user.username, role: user.role, active: user.active } }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
