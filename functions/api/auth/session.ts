import type { Env } from '../../_lib/env';
import { readSession } from '../../_lib/auth/session';
import { jsonError, jsonOk } from '../../_lib/http';

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  const user = await readSession(env.DB, request, new Date());
  return user ? jsonOk({ user }) : jsonError(401, 'unauthorized');
};
