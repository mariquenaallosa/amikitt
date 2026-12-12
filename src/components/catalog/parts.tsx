import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { apiFetch } from '../../data/api';
import { catalogFailureCopy, classifyCatalogFailure, type CatalogFailureCopy } from '../../data/catalogFailure';
import { availabilityLabel, formatARS, kitRecipe } from '../../domain';
import type { KitTemplate, KitTemplateItem, Product } from '../../domain';
import './catalog.css';

export interface PublicCatalog {
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}

export type CatalogState =
  | { status: 'loading' }
  | ({ status: 'error'; retry: () => void } & CatalogFailureCopy)
  | { status: 'ready'; catalog: PublicCatalog };

/** One `/api/catalog` request per page load, shared by every island on the page. */
let pending: Promise<PublicCatalog> | null = null;

function loadCatalog(): Promise<PublicCatalog> {
  if (!pending) {
    pending = apiFetch<PublicCatalog>('/api/catalog');
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}

export function useCatalog(): CatalogState {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ status: 'loading' } | ({ status: 'error' } & CatalogFailureCopy) | { status: 'ready'; catalog: PublicCatalog }>({ status: 'loading' });
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    loadCatalog().then(
      (catalog) => !cancelled && setState({ status: 'ready', catalog }),
      (error: unknown) => {
        if (cancelled) return;
        setState({ status: 'error', ...catalogFailureCopy(classifyCatalogFailure(error).kind) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return state.status === 'error' ? { ...state, retry } : state;
}

export function StateMessage({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="kit-state" role="status">
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  );
}

export function CatalogStatus({ state }: { state: Exclude<CatalogState, { status: 'ready' }> }) {
  if (state.status === 'loading') {
    return (
      <p className="kit-loading" role="status">
        Cargando los kits…
      </p>
    );
  }
  return (
    <div className={state.calm ? 'kit-state kit-state-maintenance' : 'kit-state kit-state-error'} role={state.calm ? 'status' : 'alert'}>
      <h2>{state.title}</h2>
      <p>{state.text}</p>
      <button type="button" className={state.calm ? 'btn kit-state-retry' : 'btn btn-primary'} onClick={state.retry}>
        {state.retryLabel}
      </button>
    </div>
  );
}

export function WaveDivider() {
  return (
    <div className="wave-divider-wrapper" aria-hidden="true">
      <svg className="wave-svg" viewBox="0 0 1440 72" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none">
        <path d="M0,32 C360,64 720,0 1080,48 C1260,64 1380,48 1440,32 L1440,72 L0,72 Z" fill="var(--paper-warm, #fbfaf4)" />
      </svg>
    </div>
  );
}

/** Polaroid-edged kit photo, or the branded illustrated placeholder when there is none. */
export function KitPhoto({ src, alt, caption, tilt = 0, eager = true, sizes }: { src: string | null; alt: string; caption?: string; tilt?: number; eager?: boolean; sizes?: string }) {
  const webpSrc = src && src.endsWith('.jpg') ? src.replace(/\.jpg$/, '.webp') : null;
  return (
    <figure className="print" style={{ ['--tilt' as string]: `${tilt}deg` }}>
      <div className="frame">
        {src ? (
          <picture>
            {webpSrc && <source srcSet={webpSrc} type="image/webp" sizes={sizes} />}
            <img src={src} alt={alt} width="960" height="1280" sizes={sizes} loading={eager ? 'eager' : 'lazy'} decoding="async" />
          </picture>
        ) : (
          <div className="placeholder" role="img" aria-label={`${alt}. Foto próximamente.`}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="8" width="18" height="4" rx="1" />
              <path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8" />
              <path d="M12 8v13" />
              <path d="M12 8s-4.5.2-4.5-2.3C7.5 3.4 10 3 11 5c.6 1.2 1 3 1 3Z" />
              <path d="M12 8s4.5.2 4.5-2.3C16.5 3.4 14 3 13 5c-.6 1.2-1 3-1 3Z" />
            </svg>
            <span>Foto próximamente</span>
          </div>
        )}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

export function PriceLabel({ price, prefix, size = 'md', variant = 'lime' }: { price: number; prefix?: string; size?: 'sm' | 'md' | 'lg'; variant?: 'lime' | 'yellow' | 'ink' }) {
  return (
    <span className={`price-pill size-${size} variant-${variant}`}>
      {prefix && <span className="price-prefix">{prefix}</span>}
      <span className="price-value num">{formatARS(price)}</span>
    </span>
  );
}

export function AvailabilityBadge({ available }: { available: boolean }) {
  return (
    <span className={`availability-badge status-${available ? 'ready' : 'out_of_stock'}`} role="status">
      <span className="badge-dot" aria-hidden="true" />
      <span className="badge-text">{availabilityLabel(available)}</span>
    </span>
  );
}

export interface RecipeView {
  lines: { key: string; quantity: number; name: string }[];
  hiddenCount: number;
}

/** The public catalog hides sold-out products, so their recipe lines are summarized instead of dropped. */
export function recipeView(kit: KitTemplate, catalog: PublicCatalog): RecipeView {
  const known = kitRecipe(kit.id, catalog.kitItems, catalog.products);
  const total = catalog.kitItems.filter((item) => item.kitId === kit.id).length;
  return { lines: known.map((line) => ({ key: line.productId, quantity: line.quantity, name: line.name })), hiddenCount: total - known.length };
}

export function RecipeList({ kit, catalog, label }: { kit: KitTemplate; catalog: PublicCatalog; label: string }) {
  const { lines, hiddenCount } = recipeView(kit, catalog);
  return (
    <ul className="recipe" aria-label={label}>
      {lines.map((line) => (
        <li key={line.key}>
          <span className="qty num">{line.quantity}</span>
          <span className="recipe-name">{line.name}</span>
        </li>
      ))}
      {hiddenCount > 0 && (
        <li>
          <span className="recipe-name">
            {hiddenCount === 1 ? '1 producto sin stock por ahora' : `${hiddenCount} productos sin stock por ahora`}
          </span>
        </li>
      )}
    </ul>
  );
}
