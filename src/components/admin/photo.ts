export type UploadKind = 'products' | 'kits';

/** 1 MiB: the server rejects anything bigger, so the browser optimizes first. */
export const MAX_UPLOAD_BYTES = 1024 * 1024;
/** Longest side after resizing. */
export const MAX_IMAGE_SIDE = 2000;
const ACCEPTED_TYPES = ['image/jpeg', 'image/webp'];
const QUALITIES = [0.85, 0.7, 0.55, 0.4];

export interface UploadedImage {
  key: string;
  url: string;
}

const ERRORS: Record<string, string> = {
  unsupported_image: 'Ese archivo no es una imagen JPG o WebP válida.',
  file_too_large: 'La foto pesa más de 1 MB incluso después de optimizarla. Elegí una más chica.',
  unauthorized: 'Tu sesión venció. Volvé a ingresar para subir fotos.',
  invalid_kind: 'No pudimos identificar dónde va la foto. Recargá la página.',
  file_required: 'Elegí un archivo de imagen.',
};

const IMAGE_ROUTE = '/api/images/';

/** Public URL used to preview an uploaded image from its R2 key. */
export const imageUrlForKey = (key: string): string => `${IMAGE_ROUTE}${key}`;

/** The R2 key behind an uploaded image URL, or null for any other photo reference. */
export function imageKeyFromUrl(photo: string): string | null {
  return photo.startsWith(IMAGE_ROUTE) ? photo.slice(IMAGE_ROUTE.length) : null;
}

function messageFor(status: number, body: string): string {
  try {
    const code = (JSON.parse(body) as { error?: string }).error;
    if (code && ERRORS[code]) return ERRORS[code];
  } catch {
    // Fall through to the status-based message.
  }
  if (status === 401) return ERRORS.unauthorized;
  if (status === 413) return ERRORS.file_too_large;
  if (status === 415) return ERRORS.unsupported_image;
  return 'No pudimos subir la foto. Probá de nuevo en un rato.';
}

function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No pudimos leer esa imagen. Probá con otra JPG o WebP.'));
    };
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
}

/**
 * Checks the source type, resizes to at most 2000 px on the longest side and re-encodes as WebP,
 * lowering the quality until the result fits in 1 MiB. Rejects with a Spanish message otherwise.
 */
export async function optimizeImage(file: File): Promise<File> {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    throw new Error(file.type === 'image/png' ? 'Las fotos PNG no se aceptan. Usá una imagen JPG o WebP.' : 'Elegí una imagen JPG o WebP.');
  }
  let image: ImageBitmap | HTMLImageElement;
  try {
    image = await decode(file);
  } catch (error) {
    throw error instanceof Error && error.message.startsWith('No pudimos') ? error : new Error('No pudimos leer esa imagen. Probá con otra JPG o WebP.');
  }
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Tu navegador no pudo procesar la imagen.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if ('close' in image) image.close();
  for (const quality of QUALITIES) {
    const blob = await toBlob(canvas, quality);
    if (!blob || blob.type !== 'image/webp') throw new Error('Tu navegador no puede preparar fotos WebP. Probá con otro navegador.');
    if (blob.size <= MAX_UPLOAD_BYTES) return new File([blob], 'photo.webp', { type: 'image/webp' });
  }
  throw new Error(ERRORS.file_too_large);
}

/**
 * Optimizes a chosen JPEG/WebP and uploads it to R2 through the admin API (multipart, never base64).
 * Reports progress as a 0-100 percentage and rejects with a Spanish message; nothing is uploaded on failure.
 */
export async function uploadImage(source: File, kind: UploadKind, onProgress?: (percent: number) => void): Promise<UploadedImage> {
  const file = await optimizeImage(source);
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.set('kind', kind);
    form.set('file', file);
    const request = new XMLHttpRequest();
    request.open('POST', '/api/admin/uploads');
    request.withCredentials = true;
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () => reject(new Error('No hay conexión. Revisá internet y probá de nuevo.'));
    request.onload = () => {
      if (request.status !== 201) return reject(new Error(messageFor(request.status, request.responseText)));
      try {
        resolve(JSON.parse(request.responseText) as UploadedImage);
      } catch {
        reject(new Error(messageFor(500, '')));
      }
    };
    request.send(form);
  });
}
