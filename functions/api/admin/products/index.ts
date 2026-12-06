import type { Env } from '../../../_lib/env';
import { failureStatus, listAdminCatalog, parseProductInput, saveProduct } from '../../../_lib/db/catalogAdmin';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    const input = parseProductInput(await readJson<unknown>(request));
    if (!input) return jsonError(400, 'invalid_product');
    let saved;
    try {
      saved = await saveProduct(env.DB, input, new Date().toISOString());
    } catch {
      return jsonError(409, 'variant_conflict');
    }
    if (typeof saved === 'string') return jsonError(failureStatus(saved), saved);
    const product = (await listAdminCatalog(env.DB)).products.find((candidate) => candidate.id === saved.id);
    return jsonOk({ product }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
