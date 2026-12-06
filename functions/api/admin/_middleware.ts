import type { Env } from '../../_lib/env';
import { readSession, type AuthUser } from '../../_lib/auth/session';
import { assertSameOrigin, jsonError } from '../../_lib/http';

type Context = { request: Request; env: Env; next: () => Promise<Response> };

export async function requireAdmin(context: Pick<Context, 'request' | 'env'>): Promise<AuthUser> {
  const user = await readSession(context.env.DB, context.request, new Date());
  if (!user) throw jsonError(401, 'unauthorized');
  return user;
}

export async function requireSuperadmin(context: Pick<Context, 'request' | 'env'>): Promise<AuthUser> {
  const user = await requireAdmin(context);
  if (user.role !== 'superadmin') throw jsonError(403, 'forbidden');
  return user;
}

export const onRequest = async (context: Context): Promise<Response> => {
  try {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(context.request.method)) assertSameOrigin(context.request);
    await requireAdmin(context);
    return await context.next();
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
