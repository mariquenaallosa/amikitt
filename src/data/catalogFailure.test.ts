import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { catalogFailureCopy, classifyCatalogFailure } from './catalogFailure';

describe('classifyCatalogFailure', () => {
  it('detects maintenance mode by its server code', () => {
    expect(classifyCatalogFailure(new ApiError(503, 'maintenance', 'x'))).toEqual({ kind: 'maintenance' });
  });

  it('treats other 5xx responses as the server being unavailable', () => {
    expect(classifyCatalogFailure(new ApiError(500, 'internal_error', 'x')).kind).toBe('unavailable');
    expect(classifyCatalogFailure(new ApiError(502, 'request_failed', 'x')).kind).toBe('unavailable');
    expect(classifyCatalogFailure(new ApiError(503, 'request_failed', 'x')).kind).toBe('unavailable');
    expect(classifyCatalogFailure(new ApiError(504, 'request_failed', 'x')).kind).toBe('unavailable');
  });

  it('treats network failures as offline', () => {
    expect(classifyCatalogFailure(new TypeError('Failed to fetch')).kind).toBe('offline');
    expect(classifyCatalogFailure(new Error('boom')).kind).toBe('offline');
    expect(classifyCatalogFailure(new ApiError(0, 'request_failed', 'x')).kind).toBe('offline');
  });

  it('falls back to generic for unexpected 4xx and non-Error values', () => {
    expect(classifyCatalogFailure(new ApiError(404, 'not_found', 'x')).kind).toBe('generic');
    expect(classifyCatalogFailure(new ApiError(429, 'rate_limited', 'x')).kind).toBe('generic');
    expect(classifyCatalogFailure('boom').kind).toBe('generic');
    expect(classifyCatalogFailure(undefined).kind).toBe('generic');
    expect(classifyCatalogFailure(null).kind).toBe('generic');
  });
});

describe('catalogFailureCopy', () => {
  it('shows the calm maintenance copy for maintenance and unavailable', () => {
    for (const kind of ['maintenance', 'unavailable'] as const) {
      const copy = catalogFailureCopy(kind);
      expect(copy.title).toBe('Estamos en mantenimiento');
      expect(copy.retryLabel).toBe('Probar de nuevo');
      expect(copy.text).toContain('Volvé en unos minutos');
      expect(copy.calm).toBe(true);
    }
  });

  it('keeps the connection error copy for offline and generic', () => {
    for (const kind of ['offline', 'generic'] as const) {
      const copy = catalogFailureCopy(kind);
      expect(copy.title).toBe('No pudimos cargar los kits');
      expect(copy.text).toContain('Revisá tu conexión');
      expect(copy.retryLabel).toBe('Reintentar');
      expect(copy.calm).toBe(false);
    }
  });
});
