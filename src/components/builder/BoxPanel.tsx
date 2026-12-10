import { useEffect, useRef } from 'react';
import { availableStock, formatARS, productAvailable, productPrice } from '../../domain';
import type { CustomKitLine, Product } from '../../domain';
import { ChevronUpIcon, TrashIcon } from './icons';
import { Stepper } from './Stepper';
import { GiftBoxPreview } from './GiftBoxPreview';

interface Props {
  lines: CustomKitLine[];
  products: Map<string, Product>;
  units: number;
  total: number;
  open: boolean;
  onToggle: () => void;
  /** Closes the open box (tap outside, Escape or swipe down on a phone). */
  onClose: () => void;
  onChange: (productId: string, quantity: number, variantId?: string) => void;
  onClear: () => void;
}

export const ORDER_HREF = '/pedido?source=custom';

function unitsText(units: number): string {
  return units === 1 ? '1 producto' : `${units} productos`;
}

/**
 * The customer's box.
 * Desktop: a sticky high-contrast panel beside the grid showing live fullness,
 * products, steppers, and order action.
 * Mobile: a floating bottom bar with count, total, toggle and order CTA,
 * expanding upward to review box contents.
 */
/** Swipe down at least this far (px) to close the open box. */
const SWIPE_CLOSE_PX = 60;
const DESKTOP = '(min-width: 64rem)';

export function BoxPanel({ lines, products, units, total, open, onToggle, onClose, onChange, onClear }: Props) {
  const empty = lines.length === 0;
  const hasUnits = units > 0;
  const body = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ y: number; armed: boolean } | null>(null);

  // On a phone the open box closes with Escape; the desktop panel is always visible and ignores it.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !window.matchMedia(DESKTOP).matches) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // A downward swipe closes it, unless the list inside is scrolled (then the swipe scrolls it back up).
  const onTouchStart = (event: React.TouchEvent) => {
    if (!open) return;
    swipe.current = { y: event.touches[0].clientY, armed: (body.current?.scrollTop ?? 0) <= 0 };
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (!open || !start?.armed) return;
    if (event.changedTouches[0].clientY - start.y >= SWIPE_CLOSE_PX) onClose();
  };

  return (
    <>
    {open && !empty && <div className="box-backdrop" onClick={onClose} aria-hidden="true" />}
    <aside
      className="box"
      aria-label="Tu caja"
      data-open={open ? 'true' : undefined}
      data-empty={empty ? 'true' : undefined}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div className="box-body" id="box-body" ref={body}>
        <div className="box-head">
          <div className="box-head-title">
            <h2>Tu caja</h2>
            {hasUnits && <span className="box-units-badge num">{unitsText(units)}</span>}
          </div>
          {!empty && (
            <button
              type="button"
              className="box-clear"
              onClick={onClear}
              aria-label="Vaciar todos los productos de la caja"
            >
              <TrashIcon />
              <span>Vaciar caja</span>
            </button>
          )}
        </div>

        {/* Gift Box Preview: shows the iconic yellow box with wave ribbon & fullness */}
        <GiftBoxPreview units={units} lines={lines} />

        {empty ? (
          <div className="box-empty">
            <p>Elegí productos del catálogo y los vas a ver acá listados con el total en tiempo real.</p>
          </div>
        ) : (
          <ul className="box-lines" aria-label="Productos en tu caja">
            {lines.map((line) => {
              const product = products.get(line.productId);
              if (!product) return null;
              const unit = productPrice(product);
              const chosen = product.variants.find((candidate) => candidate.id === line.variantId);
              return (
                <li key={`${line.productId}:${line.variantId ?? ''}`} className="box-line">
                  <div className="box-line-info">
                    <span className="box-line-name">{product.name}</span>
                    {chosen && <span className="box-line-variant">{chosen.label}</span>}
                    <span className="box-line-price num">
                      {formatARS(unit)}
                    </span>
                  </div>
                  <div className="box-line-controls">
                    <Stepper
                      name={chosen ? `${product.name}, ${chosen.label}` : product.name}
                      quantity={line.quantity}
                      max={chosen ? availableStock(chosen) : productAvailable(product)}
                      onChange={(q) => onChange(product.id, q, line.variantId)}
                    />
                    <button
                      type="button"
                      className="box-remove"
                      aria-label={`Sacar ${chosen ? `${product.name}, ${chosen.label}` : product.name} de la caja`}
                      onClick={() => onChange(product.id, 0, line.variantId)}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="box-bar">
        <button
          type="button"
          className="box-toggle"
          aria-expanded={open}
          aria-controls="box-body"
          onClick={onToggle}
        >
          <span className="box-toggle-text">
            <span className="box-count">{unitsText(units)}</span>
            <span className="box-total num">{formatARS(total)}</span>
          </span>
          <span className="box-chevron" data-open={open ? 'true' : undefined}>
            <ChevronUpIcon />
            <span className="visually-hidden">
              {open ? 'Ocultar detalle de la caja' : 'Ver detalle de la caja'}
            </span>
          </span>
        </button>

        <p className="box-desktop-total">
          <span>Total</span>
          <span className="box-total num">{formatARS(total)}</span>
        </p>
        <p className="box-note">
          Es la suma de los productos. El envío se coordina por WhatsApp.
        </p>

        <a
          className="box-cta"
          href={ORDER_HREF}
          aria-disabled={hasUnits ? undefined : 'true'}
          tabIndex={hasUnits ? undefined : -1}
          onClick={(event) => {
            if (!hasUnits) event.preventDefault();
          }}
        >
          Continuar con el pedido
        </a>
      </div>
    </aside>
    </>
  );
}
