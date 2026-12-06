import type { Env } from '../../../_lib/env';
import { failureStatus, listAdminCatalog, parseKitInput, saveKit } from '../../../_lib/db/catalogAdmin';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    const input = parseKitInput(await readJson<unknown>(request));
    if (!input) return jsonError(400, 'invalid_kit');
    const saved = await saveKit(env.DB, input, new Date().toISOString());
    if (typeof saved === 'string') return jsonError(failureStatus(saved), saved);
    const kit = (await listAdminCatalog(env.DB)).kits.find((candidate) => candidate.id === saved.id);
    return jsonOk({ kit }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
