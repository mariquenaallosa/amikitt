import type { Env } from '../../_lib/env';
import { listAdminCatalog } from '../../_lib/db/catalogAdmin';
import { jsonOk } from '../../_lib/http';
import { requireAdmin } from './_middleware';

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    return jsonOk(await listAdminCatalog(env.DB), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
