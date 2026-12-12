import { useCallback, useEffect, useMemo, useState } from 'react';
import { clearCart, getCartBoxes, removeKitBox, type CartBox } from '../../data/cart';
import { clearDraft, getDraft, setDraft } from '../../data/draft';
import { browserStorage } from '../../data/repository';
import { aggregateLines, cartShortages, describeShortages, formatARS } from '../../domain';
import type { CustomKitLine } from '../../domain';
import { Stepper } from '../builder/Stepper';
import { TrashIcon } from '../builder/icons';
import { useCatalog } from '../catalog/parts';
import './CartTab.css';

function readLines(): CustomKitLine[] {
  return aggregateLines(getDraft(browserStorage())?.lines ?? []);
}

/**
 * Global cart tab: header icon + right drawer on desktop; builder-style
 * bottom bar opening the same drawer upward on the catalog (mobile).
 * Predefined kits display as single boxes; the personalized box expands
 * to its product/variant lines. Stock is validated consolidated.
 */
export function CartTab() {
  const catalogState = useCatalog();
  const [boxes, setBoxes] = useState<CartBox[]>(() => getCartBoxes(browserStorage()));
  const [lines, setLines] = useState<CustomKitLine[]>(() => readLines());
  const [open, setOpen] = useState(false);
  const [stockWarning, setStockWarning] = useState('');
  const [isKitsPage] = useState(() => typeof window !== 'undefined' && window.location.pathname.startsWith('/kits'));

  const sync = useCallback(() => {
    setBoxes(getCartBoxes(browserStorage()));
    setLines(readLines());
  }, []);

  useEffect(() => {
    sync();
    window.addEventListener('amikit:cart-changed', sync);
    window.addEventListener('amikit:draft-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('amikit:cart-changed', sync);
      window.removeEventListener('amikit:draft-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, [sync]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  const catalog = catalogState.status === 'ready' ? catalogState.catalog : null;
  const kitsById = useMemo(() => new Map((catalog?.kits ?? []).map((kit) => [kit.id, kit])), [catalog]);
  const productsById = useMemo(() => new Map((catalog?.products ?? []).map((product) => [product.id, product])), [catalog]);

  const kitsTotal = boxes.reduce((sum, box) => sum + (kitsById.get(box.kitId)?.price ?? 0), 0);
  const customTotal = lines.reduce((sum, line) => sum + (productsById.get(line.productId)?.price ?? 0) * line.quantity, 0);
  const total = kitsTotal + customTotal;
  const boxCount = boxes.length + (lines.length > 0 ? 1 : 0);
  const shortages = catalog ? cartShortages({ boxes, kitItems: catalog.kitItems, customLines: lines, products: catalog.products }) : [];
  const ctaHref = boxes.length > 0 && lines.length > 0 ? '/pedido?source=mixed' : boxes.length > 0 ? '/pedido?source=cart' : '/pedido?source=custom';
  const countLabel = boxCount === 1 ? '1 caja' : `${boxCount} cajas`;

  const updateCustomLine = (index: number, quantity: number) => {
    if (!catalog) return;
    const current = lines[index];
    if (!current) return;
    const next = lines.map((line, position) => (position === index ? { ...line, quantity } : line)).filter((line) => line.quantity > 0);
    if (quantity > current.quantity) {
      const nextShortages = cartShortages({ boxes, kitItems: catalog.kitItems, customLines: next, products: catalog.products });
      if (nextShortages.length > 0) {
        setStockWarning(`No hay stock suficiente: ${describeShortages(nextShortages)}.`);
        return;
      }
    }
    setStockWarning('');
    setDraft(browserStorage(), { lines: next, baseKitId: getDraft(browserStorage())?.baseKitId });
    sync();
  };

  const removeBox = (index: number) => {
    setBoxes(removeKitBox(browserStorage(), index));
  };

  const clearCustom = () => {
    clearDraft(browserStorage());
    sync();
  };

  return (
    <>
      <button
        type="button"
        className="cart-tab-btn"
        aria-label={boxCount > 0 ? `Ver pedido (${countLabel})` : 'Ver pedido'}
        hidden={boxCount === 0}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M3 4h2l2.4 12.2a1.5 1.5 0 0 0 1.47 1.2h7.9a1.5 1.5 0 0 0 1.46-1.15L20 8H6" />
          <circle cx="9.5" cy="20.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="17" cy="20.5" r="1" fill="currentColor" stroke="none" />
        </svg>
        <span className="cart-tab-badge num">{boxCount}</span>
      </button>

      {isKitsPage && boxCount > 0 && (
        <div className="cart-tab-mobile-bar">
          <button type="button" className="cart-tab-mobile-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            <span className="cart-tab-mobile-toggle-text">
              <span className="cart-tab-mobile-count">{countLabel}</span>
              <span className="cart-tab-mobile-total num">{formatARS(total)}</span>
            </span>
            <span className="cart-tab-mobile-chevron" data-open={open ? 'true' : undefined} aria-hidden="true">⌃</span>
            <span className="visually-hidden">{open ? 'Ocultar detalle del pedido' : 'Ver detalle del pedido'}</span>
          </button>
          {!open && <a className="cart-tab-mobile-cta" href={ctaHref}>Continuar con el pedido</a>}
        </div>
      )}

      {open && (
        <>
          <div className="cart-tab-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />
          <aside className="cart-tab-drawer" role="dialog" aria-modal="true" aria-label="Tu pedido">
            <div className="cart-tab-head">
              <h2>Tu pedido</h2>
              <button type="button" className="cart-tab-close" aria-label="Cerrar carrito" onClick={() => setOpen(false)}>×</button>
            </div>

            <div className="cart-tab-content">
              <section aria-labelledby="cart-kits-title">
                <h3 id="cart-kits-title">Kits prearmados</h3>
                {boxes.length === 0 ? (
                  <p className="cart-tab-empty">Todavía no agregaste kits prearmados.</p>
                ) : (
                  <ul className="cart-tab-list">
                    {boxes.map((box, index) => {
                      const kit = kitsById.get(box.kitId);
                      return (
                        <li key={`${box.kitId}-${index}`} className="cart-tab-box">
                          <div className="cart-tab-box-head">
                            <strong>{kit?.name ?? box.kitId}</strong>
                            <span className="num">{kit ? formatARS(kit.price) : ''}</span>
                            <button type="button" className="cart-tab-remove" aria-label={`Sacar ${kit?.name ?? box.kitId} de tu pedido`} onClick={() => removeBox(index)}>
                              <TrashIcon />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {boxes.length > 0 && (
                  <button type="button" className="cart-tab-clear" onClick={() => { clearCart(browserStorage()); sync(); }}>Vaciar kits prearmados</button>
                )}
              </section>

              <section aria-labelledby="cart-custom-title">
                <h3 id="cart-custom-title">Kit personalizado</h3>
                {lines.length === 0 ? (
                  <p className="cart-tab-empty">Todavía no armaste un kit personalizado.</p>
                ) : (
                  <>
                    <ul className="cart-tab-list">
                      {lines.map((line, index) => {
                        const product = productsById.get(line.productId);
                        const variant = product?.variants.find((candidate) => candidate.id === line.variantId);
                        const name = variant ? `${product?.name ?? line.productId}, ${variant.label}` : (product?.name ?? line.productId);
                        return (
                          <li key={`${line.productId}:${line.variantId ?? ''}:${index}`} className="cart-tab-custom-line">
                            <div className="cart-tab-custom-info">
                              <strong>{name}</strong>
                              <span className="num">{product ? formatARS(product.price * line.quantity) : ''}</span>
                            </div>
                            <Stepper name={name} quantity={line.quantity} max={99} onChange={(quantity) => updateCustomLine(index, quantity)} />
                          </li>
                        );
                      })}
                    </ul>
                    <button type="button" className="cart-tab-clear" onClick={clearCustom}>Vaciar kit personalizado</button>
                  </>
                )}
              </section>

              {(stockWarning || shortages.length > 0) && (
                <p className="cart-tab-stock" role="alert">
                  {stockWarning || `No hay stock suficiente: ${describeShortages(shortages)}.`}
                </p>
              )}
            </div>

            <footer className="cart-tab-foot">
              <p className="cart-tab-totals">
                <span>Total</span>
                <strong className="num">{formatARS(total)}</strong>
              </p>
              <a className="btn btn-primary cart-tab-cta" href={ctaHref}>Continuar con el pedido</a>
            </footer>
          </aside>
        </>
      )}
    </>
  );
}
