import type { Env } from '../../_lib/env';
import { assertSameOrigin, jsonError, jsonOk, readJson } from '../../_lib/http';
import { requireSuperadmin } from './_middleware';

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    assertSameOrigin(request);
    await requireSuperadmin({ request, env });
    const { enabled } = await readJson<{ enabled?: unknown }>(request);
    if (typeof enabled !== 'boolean') return jsonError(400, 'invalid_maintenance_state');
    await env.DB.prepare(`UPDATE app_state SET value = ? WHERE key = 'maintenance_mode'`).bind(enabled ? 'on' : 'off').run();
    return jsonOk({ enabled });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireSuperadmin({ request, env });
    const state = await env.DB.prepare(`SELECT value FROM app_state WHERE key = 'maintenance_mode'`).first<{ value: string }>();
    return jsonOk({ enabled: state?.value === 'on' });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
