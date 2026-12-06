import type { Env } from '../../_lib/env';
import { revokeSession, sessionCookie } from '../../_lib/auth/session';
import { jsonOk } from '../../_lib/http';

function tokenFromCookie(request: Request): string | null {
  for (const cookie of request.headers.get('Cookie')?.split(';') ?? []) {
    const [name, ...value] = cookie.trim().split('=');
    if (name === '__Host-amikit_session' || name === 'amikit_session') return value.join('=') || null;
  }
  return null;
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  const token = tokenFromCookie(request);
  if (token) await revokeSession(env.DB, token, new Date());
  const secure = env.ENVIRONMENT === 'production' || env.ENVIRONMENT === 'preview';
  return jsonOk({}, { headers: { 'Set-Cookie': `${sessionCookie('', new Date(0).toISOString(), secure)}; Max-Age=0` } });
};
