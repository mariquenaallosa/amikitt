export type UploadKind = 'products' | 'kits';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export interface UploadedImage {
  key: string;
  url: string;
}

const ERRORS: Record<string, string> = {
  unsupported_image: 'Ese archivo no es una imagen JPG, PNG o WebP válida.',
  file_too_large: 'La foto pesa más de 5 MB. Elegí una más chica.',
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

/**
 * Uploads a chosen image to R2 through the admin API (multipart, never base64).
 * Reports progress as a 0-100 percentage and rejects with a Spanish message.
 */
export function uploadImage(file: File, kind: UploadKind, onProgress?: (percent: number) => void): Promise<UploadedImage> {
  if (!file.type.startsWith('image/')) return Promise.reject(new Error('Elegí un archivo de imagen.'));
  if (file.size > MAX_UPLOAD_BYTES) return Promise.reject(new Error(ERRORS.file_too_large));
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
