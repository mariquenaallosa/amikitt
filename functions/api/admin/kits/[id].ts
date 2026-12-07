import type { Env } from '../../../_lib/env';
import { deleteKit, failureStatus, listAdminCatalog, parseKitInput, saveKit, setKitActive } from '../../../_lib/db/catalogAdmin';
import { jsonError, jsonOk, readJson } from '../../../_lib/http';
import { requireAdmin } from '../_middleware';

type Context = { request: Request; env: Env; params: { id: string } };

async function respondWithKit(env: Env, id: string): Promise<Response> {
  const kit = (await listAdminCatalog(env.DB)).kits.find((candidate) => candidate.id === id);
  return jsonOk({ kit });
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
  const input = parseKitInput(await readJson<unknown>(context.request));
  if (!input) return jsonError(400, 'invalid_kit');
  const saved = await saveKit(context.env.DB, input, now, context.params.id);
  return typeof saved === 'string' ? jsonError(failureStatus(saved), saved) : respondWithKit(context.env, saved.id);
});

export const onRequestPatch = (context: Context): Promise<Response> => guarded(context, async (now) => {
  const body = await readJson<{ active?: unknown }>(context.request);
  if (typeof body.active !== 'boolean') return jsonError(400, 'invalid_kit');
  const result = await setKitActive(context.env.DB, context.params.id, body.active, now);
  return result === 'ok' ? respondWithKit(context.env, context.params.id) : jsonError(failureStatus(result), result);
});

export const onRequestDelete = (context: Context): Promise<Response> => guarded(context, async (now) => {
  const result = await deleteKit(context.env.DB, context.params.id, now);
  return result === 'ok' ? jsonOk({ ok: true }) : jsonError(failureStatus(result), result);
});
