import type { Env } from '../../_lib/env';
import { verifyPassword } from '../../_lib/auth/password';
import { clearLoginFailures, consumeLoginAttempt, recordLoginFailure } from '../../_lib/auth/rateLimit';
import { createSession, sessionCookie } from '../../_lib/auth/session';
import { findUserByUsername } from '../../_lib/db/users';
import { jsonError, jsonOk, readJson } from '../../_lib/http';

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  const body = await readJson<{ username?: string; password?: string }>(request);
  const username = body.username?.trim().toLowerCase() ?? '';
  const password = body.password ?? '';
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!username || !password) return jsonError(400, 'invalid_credentials');
  const now = new Date();
  const [usernameLimit, ipLimit] = await Promise.all([
    consumeLoginAttempt(env.DB, 'username', username, now),
    consumeLoginAttempt(env.DB, 'ip', ip, now),
  ]);
  if (!usernameLimit.allowed || !ipLimit.allowed) return jsonError(429, 'too_many_attempts');
  const user = await findUserByUsername(env.DB, username);
  if (!user || user.active !== 1 || !(await verifyPassword(password, user, env.SESSION_PEPPER))) {
    await Promise.all([recordLoginFailure(env.DB, 'username', username, now), recordLoginFailure(env.DB, 'ip', ip, now)]);
    return jsonError(401, 'invalid_credentials');
  }
  await clearLoginFailures(env.DB, 'username', username);
  const session = await createSession(env.DB, user.id, request, now);
  return jsonOk({ user: { id: user.id, username: user.username, role: user.role } }, {
    headers: { 'Set-Cookie': sessionCookie(session.token, session.expiresAt, env.ENVIRONMENT === 'production' || env.ENVIRONMENT === 'preview') },
  });
};
