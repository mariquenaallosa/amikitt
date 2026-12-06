import type { Env } from '../_lib/env';
import { isMaintenance } from '../_lib/db/appState';
import { listPublicCatalog } from '../_lib/db/catalog';
import { jsonError, jsonOk } from '../_lib/http';

export const onRequestGet = async ({ env }: { request: Request; env: Env }): Promise<Response> => {
  if (await isMaintenance(env.DB)) return jsonError(503, 'maintenance');
  return jsonOk(await listPublicCatalog(env.DB), { headers: { 'Cache-Control': 'no-store' } });
};
