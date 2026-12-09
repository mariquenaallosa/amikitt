import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browserStorage, type StorageLike } from '../../data/repository';
import { createRepository } from '../../data';
import { catalogFailureCopy, classifyCatalogFailure, type CatalogFailureCopy } from '../../data/catalogFailure';
import { clearDraft, getDraft, setDraft } from '../../data/draft';
import {
  PAGE_SIZE,
  availableStock,
  baseLinesFromKit,
  customKitTotal,
  describeAdjustments,
  filterProducts,
  formatARS,
  paginate,
  productAvailable,
  quantityOf,
  reconcileLines,
  setLineQuantity,
  totalUnits,
} from '../../domain';
import type { CustomKitLine, Product } from '../../domain';
import { BoxPanel } from './BoxPanel';
import { BuilderProgress } from './BuilderProgress';
import { GiftIcon, SearchIcon } from './icons';
import { ProductCard } from './ProductCard';
import './builder.css';

interface BaseKit {
  id: string;
  name: string;
  price: number;
}

/** Products that can be sold: active and with at least one variant (so they have a price). */
function sellable(products: Product[]): Product[] {
  return products.filter((p) => p.active && p.variants.length > 0);
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Puts back the variant a customer picked, but only while that variant still has stock. */
function keepVariants(lines: CustomKitLine[], wanted: CustomKitLine[], products: Product[]): CustomKitLine[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  return lines.map((line) => {
    const variantId = wanted.find((w) => w.productId === line.productId)?.variantId;
    const variant = variantId ? byId.get(line.productId)?.variants.find((v) => v.id === variantId) : undefined;
    return variant && availableStock(variant) > 0 ? { ...line, variantId: variant.id } : line;
  });
}

export default function Builder() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [failure, setFailure] = useState<CatalogFailureCopy | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [lines, setLines] = useState<CustomKitLine[]>([]);
  const [baseKit, setBaseKit] = useState<BaseKit | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const storageRef = useRef<StorageLike | null>(null);
  const gridTop = useRef<HTMLHeadingElement>(null);

  // Load the catalog, then the base kit or the saved draft. Nothing is saved before this ends.
  useEffect(() => {
    let cancelled = false;
    const storage = browserStorage();
    storageRef.current = storage;
    const repository = createRepository();
    setLoadState('loading');

    (async () => {
      const [all, kits, kitItems] = await Promise.all([
        repository.listProducts(),
        repository.listKits(),
        repository.listKitItems(),
      ]);
      if (cancelled) return;
      const catalog = sellable(all);
      setProducts(catalog);
      setLoadState('ready');

      const toBase = (id: string | undefined): BaseKit | null => {
        const kit = id ? kits.find((k) => k.id === id && k.active) : undefined;
        return kit ? { id: kit.id, name: kit.name, price: kit.price } : null;
      };

      const params = new URLSearchParams(window.location.search);
      const requestedBase = params.get('base');
      const draft = getDraft(storage);
      const base = toBase(requestedBase ?? undefined);

      if (requestedBase && base) {
        // Kit recipe lines carry no variant: the server allocates stock when the order is placed.
        const result = baseLinesFromKit(base.id, kitItems, catalog);
        setLines(result.lines);
        setBaseKit(base);
        setNotice(describeAdjustments(result.adjustments, all));
        // Drop ?base so a reload keeps the customer's edits instead of resetting them.
        window.history.replaceState(null, '', window.location.pathname);
      } else {
        if (requestedBase) {
          setNotice(
            draft
              ? 'No encontramos ese kit. Seguís con la caja que tenías.'
              : 'No encontramos ese kit. Podés armar el tuyo desde cero.',
          );
          window.history.replaceState(null, '', window.location.pathname);
        }
        if (draft) {
          const result = reconcileLines(draft.lines, catalog);
          setLines(keepVariants(result.lines, draft.lines, catalog));
          setBaseKit(toBase(draft.baseKitId));
          if (!requestedBase) setNotice(describeAdjustments(result.adjustments, all));
        }
      }
      setReady(true);
    })().catch((error: unknown) => {
      // No seed fallback: a failed load is shown to the customer with a retry button.
      if (cancelled) return;
      setFailure(catalogFailureCopy(classifyCatalogFailure(error).kind));
      setLoadState('error');
    });

    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Keep the draft in sync once the first load is done.
  useEffect(() => {
    if (!ready) return;
    setDraft(storageRef.current, { lines, baseKitId: baseKit?.id });
  }, [lines, baseKit, ready]);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const total = useMemo(() => customKitTotal(lines, products), [lines, products]);
  const units = totalUnits(lines);

  const filtered = useMemo(() => filterProducts(products, query), [products, query]);
  const current = paginate(filtered, page, PAGE_SIZE);
  const hasExamples = products.some((p) => p.example);

  const changeQuantity = useCallback(
    (productId: string, quantity: number, variantId?: string) => {
      const product = byId.get(productId);
      if (!product) return;
      setLines((previous) => {
        const chosen = variantId ?? previous.find((line) => line.productId === productId)?.variantId;
        const variant = chosen ? product.variants.find((v) => v.id === chosen) : undefined;
        const max = variant ? availableStock(variant) : productAvailable(product);
        const next = setLineQuantity(previous, productId, quantity, max);
        // setLineQuantity rebuilds the touched line without its variant, so put it back.
        return variant ? next.map((line) => (line.productId === productId ? { ...line, variantId: variant.id } : line)) : next;
      });
    },
    [byId],
  );

  const clearBox = () => {
    setLines([]);
    setBaseKit(null);
    setNotice('');
    setOpen(false);
    clearDraft(storageRef.current);
  };

  const goToPage = (next: number) => {
    setPage(next);
    gridTop.current?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  };

  const liveSummary =
    units === 0
      ? 'Tu caja está vacía.'
      : `${units === 1 ? '1 producto' : `${units} productos`} en tu caja. Total ${formatARS(total)}.`;
  const resultsSummary =
    query.trim() === ''
      ? ''
      : current.total === 0
        ? 'No hay productos que coincidan con la búsqueda.'
        : `${current.total === 1 ? '1 producto' : `${current.total} productos`} para la búsqueda.`;

  if (loadState !== 'ready') {
    return (
      <div className="builder-surface">
        <div className="builder container">
          {loadState === 'loading' ? (
            <p className="order-loading" role="status">
              Cargando el catálogo…
            </p>
          ) : failure?.calm ? (
            <div className="catalog-error catalog-error-calm" role="status">
              <h2>{failure.title}</h2>
              <p>{failure.text}</p>
              <button type="button" className="btn catalog-error-retry" onClick={() => setAttempt((value) => value + 1)}>
                {failure.retryLabel}
              </button>
            </div>
          ) : (
            <div className="catalog-error" role="alert">
              <h2>No pudimos cargar el catálogo</h2>
              <p>Revisá tu conexión y probá de nuevo. Si sigue igual, escribinos por WhatsApp.</p>
              <button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>
                Reintentar
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="builder-surface">
      <div className="builder container" data-has-items={units > 0 ? 'true' : undefined}>
        {/* Step Progress Indicator */}
        <BuilderProgress units={units} boxOpen={open} onOpenBox={() => setOpen(true)} />

        <div className="builder-intro">
          <span className="builder-eyebrow">Personalización total</span>
          <h1>Armá tu kit</h1>
          <p>
            Elegí los productos y mirá el total mientras sumás. El precio es la suma de lo que elijas, sin costo extra por la caja.
          </p>
          <p className="builder-variant-note">
            Si un producto viene en varias opciones (aroma, sabor o tono), elegimos una al armar tu caja y te lo confirmamos por WhatsApp.
          </p>
        </div>

        {baseKit && (
          <div className="notice notice-base" role="note">
            <GiftIcon />
            <p>
              Partís del kit <strong>{baseKit.name}</strong>. El precio ahora es la suma de los productos:{' '}
              <strong className="num">{formatARS(total)}</strong> (el kit armado cuesta{' '}
              <span className="num">{formatARS(baseKit.price)}</span>).
            </p>
          </div>
        )}

        {notice && (
          <div className="notice notice-warn" role="status">
            <p>{notice}</p>
            <button type="button" className="notice-close" onClick={() => setNotice('')}>
              Entendido
            </button>
          </div>
        )}

        <div className="builder-layout">
          <section className="builder-catalog" aria-labelledby="productos-titulo">
            <h2 id="productos-titulo" className="visually-hidden" ref={gridTop} tabIndex={-1}>
              Productos
            </h2>

            <div className="search">
              <label htmlFor="buscar-producto">Buscar un producto</label>
              <div className="search-field">
                <SearchIcon />
                <input
                  id="buscar-producto"
                  type="search"
                  value={query}
                  autoComplete="off"
                  placeholder="Por ejemplo: crema, coco, protector..."
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </div>

            {units === 0 && (
              <p className="builder-start">
                Tu caja está vacía. Sumá el primer producto y empezá a armarla.
              </p>
            )}
            {hasExamples && (
              <p className="builder-example-note">
                “Muestra” marca productos de referencia: el contenido final lo confirmamos con vos por WhatsApp.
              </p>
            )}

            {current.total === 0 ? (
              <div className="no-results">
                <p>
                  {query.trim() === ''
                    ? 'Todavía no hay productos para mostrar.'
                    : `No encontramos productos para “${query.trim()}”. Probá con otra palabra o mirá todo el catálogo.`}
                </p>
                {query.trim() !== '' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setQuery('');
                      setPage(1);
                    }}
                  >
                    Borrar búsqueda
                  </button>
                )}
              </div>
            ) : (
              <ul className="product-grid">
                {current.items.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    quantity={quantityOf(lines, product.id)}
                    selectedVariantId={lines.find((line) => line.productId === product.id)?.variantId}
                    onChange={changeQuantity}
                  />
                ))}
              </ul>
            )}

            {current.showPagination && (
              <nav className="pagination" aria-label="Paginación de productos">
                <button
                  type="button"
                  className="page-btn"
                  disabled={current.page <= 1}
                  onClick={() => goToPage(current.page - 1)}
                  aria-label="Página anterior"
                >
                  Anterior
                </button>
                <span className="page-status num" aria-current="page">
                  Página {current.page} de {current.pageCount}
                </span>
                <button
                  type="button"
                  className="page-btn"
                  disabled={current.page >= current.pageCount}
                  onClick={() => goToPage(current.page + 1)}
                  aria-label="Página siguiente"
                >
                  Siguiente
                </button>
              </nav>
            )}
          </section>

          <BoxPanel
            lines={lines}
            products={byId}
            units={units}
            total={total}
            open={open}
            onToggle={() => setOpen((value) => !value)}
            onChange={changeQuantity}
            onClear={clearBox}
          />
        </div>

        <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {liveSummary} {resultsSummary}
        </div>
      </div>
    </div>
  );
}
