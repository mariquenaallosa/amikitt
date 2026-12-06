import type { Env } from '../../_lib/env';
import { jsonError, jsonOk } from '../../_lib/http';
import { requireAdmin } from './_middleware';

/** 1 MiB: catalog photos must be optimized before upload. */
const MAX_BYTES = 1024 * 1024;
/** Multipart framing overhead allowed on top of the file itself. */
const FORM_OVERHEAD = 64 * 1024;

type ImageType = { extension: 'jpg' | 'webp'; contentType: string };

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0): boolean => signature.every((byte, i) => bytes[offset + i] === byte);

function detectImage(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { extension: 'jpg', contentType: 'image/jpeg' };
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return { extension: 'webp', contentType: 'image/webp' };
  return null;
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  try {
    await requireAdmin({ request, env });
    const declared = Number(request.headers.get('Content-Length'));
    if (declared > MAX_BYTES + FORM_OVERHEAD) return jsonError(413, 'file_too_large');
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonError(400, 'invalid_form');
    }
    const kind = form.get('kind');
    const file = form.get('file');
    if (kind !== 'products' && kind !== 'kits') return jsonError(400, 'invalid_kind');
    if (!(file instanceof File)) return jsonError(400, 'file_required');
    if (file.size > MAX_BYTES) return jsonError(413, 'file_too_large');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const image = detectImage(bytes);
    if (!image) return jsonError(415, 'unsupported_image');
    const key = `${kind}/${crypto.randomUUID()}.${image.extension}`;
    await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: image.contentType } });
    return jsonOk({ key, url: `/api/images/${key}` }, { status: 201 });
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
};
