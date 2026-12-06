import type { Env } from '../../_lib/env';

const notFound = (): Response => new Response('not_found', { status: 404 });

export const onRequestGet = async ({ env, params }: { request: Request; env: Env; params: { key?: string | string[] } }): Promise<Response> => {
  const segments = Array.isArray(params.key) ? params.key : params.key ? [params.key] : [];
  const key = segments.join('/');
  if (!/^(products|kits)\//.test(key) || segments.some((segment) => segment === '..' || segment === '.' || segment === '')) return notFound();
  const object = await env.IMAGES.get(key);
  if (!object) return notFound();
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(object.body, { headers });
};
