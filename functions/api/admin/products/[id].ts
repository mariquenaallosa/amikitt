import type { Env } from '../../../_lib/env';
import { deleteProduct, failureStatus, listAdminCatalog, parseProductInput, saveProduct, setProductActive } from '../../../_lib/db/catalogAdmin';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

type Context = { request: Request; env: Env; params: { id: string } };

async function respondWithProduct(env: Env, id: string): Promise<Response> {
  const product = (await listAdminCatalog(env.DB)).products.find((candidate) => candidate.id === id);
  return jsonOk({ product });
}

async function guarded(context: Context, handler: (now: string) => Promise<Response>): Promise<Response> {
  try {
    await requireAdmin(context);
    return await handler(new Date().toISOString());
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
}

export const onRequestPut = (context: Context): Promise<Response> => guarded(context, async (now) => {
  const input = parseProductInput(await readJson<unknown>(context.request));
  if (!input) return jsonError(400, 'invalid_product');
  let saved;
  try {
    saved = await saveProduct(context.env.DB, input, now, context.params.id);
  } catch {
    return jsonError(409, 'variant_conflict');
  }
  return typeof saved === 'string' ? jsonError(failureStatus(saved), saved) : respondWithProduct(context.env, saved.id);
});

export const onRequestPatch = (context: Context): Promise<Response> => guarded(context, async (now) => {
  const body = await readJson<{ active?: unknown }>(context.request);
  if (typeof body.active !== 'boolean') return jsonError(400, 'invalid_product');
  const result = await setProductActive(context.env.DB, context.params.id, body.active, now);
  return result === 'ok' ? respondWithProduct(context.env, context.params.id) : jsonError(failureStatus(result), result);
});

export const onRequestDelete = (context: Context): Promise<Response> => guarded(context, async (now) => {
  const result = await deleteProduct(context.env.DB, context.params.id, now);
  return result === 'ok' ? jsonOk({ ok: true }) : jsonError(failureStatus(result), result);
});
