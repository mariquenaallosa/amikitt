import { ApiError } from './api';

export type CatalogFailureKind = 'maintenance' | 'unavailable' | 'offline' | 'generic';

export interface CatalogFailureCopy {
  title: string;
  text: string;
  retryLabel: string;
  /** Calm failures (the site is being worked on) are not an alarm: neutral look, no `role="alert"`. */
  calm: boolean;
}

/** Tells why the catalog could not be loaded so the customer sees an honest message. */
export function classifyCatalogFailure(error: unknown): { kind: CatalogFailureKind } {
  if (error instanceof ApiError) {
    if (error.code === 'maintenance') return { kind: 'maintenance' };
    if (error.status >= 500) return { kind: 'unavailable' };
    if (error.status === 0) return { kind: 'offline' };
    return { kind: 'generic' };
  }
  // `fetch` rejects with a TypeError when there is no connection.
  if (error instanceof Error) return { kind: 'offline' };
  return { kind: 'generic' };
}

const MAINTENANCE_COPY: CatalogFailureCopy = {
  title: 'Estamos en mantenimiento',
  text: 'Estamos haciendo mejoras en el sitio. Volvé en unos minutos.',
  retryLabel: 'Probar de nuevo',
  calm: true,
};

const CONNECTION_COPY: CatalogFailureCopy = {
  title: 'No pudimos cargar los kits',
  text: 'Revisá tu conexión y probá de nuevo.',
  retryLabel: 'Reintentar',
  calm: false,
};

export function catalogFailureCopy(kind: CatalogFailureKind): CatalogFailureCopy {
  return kind === 'maintenance' || kind === 'unavailable' ? MAINTENANCE_COPY : CONNECTION_COPY;
}
