import { memo, useRef } from 'react';
import { availabilityLabel, availableStock, formatARS, lineQuantity, productAvailable } from '../../domain';
import type { CustomKitLine, Product, Variant } from '../../domain';
import { Stepper } from './Stepper';

interface Props {
  product: Product;
  /** This product's lines in the box: one per option the customer chose, plus units with none chosen yet. */
  lines: CustomKitLine[];
  onChange: (productId: string, quantity: number, variantId?: string) => void;
}

/** First chosen option's photo, then the product photo, then the first available option's photo. */
function photoOf(product: Product, lines: CustomKitLine[]): string | null {
  const chosen = lines.map((line) => product.variants.find((v) => v.id === line.variantId)?.photo?.trim()).find(Boolean);
  const firstAvailable = product.variants.find((v: Variant) => availableStock(v) > 0 && v.photo?.trim());
  return chosen || product.photo?.trim() || firstAvailable?.photo?.trim() || null;
}

/** Branded stand-in for products without a photo: AmiKit yellow gift box on soft mist ground. */
function PhotoPlaceholder() {
  return (
    <div className="product-photo-placeholder">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className="placeholder-svg">
        <rect x="3" y="8" width="18" height="4" rx="1" />
        <path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8" />
        <path d="M12 8v13" />
        <path d="M12 8s-4.5.2-4.5-2.3C7.5 3.4 10 3 11 5c.6 1.2 1 3 1 3Z" />
        <path d="M12 8s4.5.2 4.5-2.3C16.5 3.4 14 3 13 5c-.6 1.2-1 3-1 3Z" />
      </svg>
      <span className="product-photo-label">Foto próximamente</span>
    </div>
  );
}

export const ProductCard = memo(function ProductCard({ product, lines, onChange }: Props) {
  const total = productAvailable(product);
  const soldOut = total === 0;
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  const loose = lineQuantity(lines, product.id, undefined);
  // Options with stock, plus any the customer already has in the box so they can still take them out.
  const options = product.variants.filter((v) => availableStock(v) > 0 || lineQuantity(lines, product.id, v.id) > 0);
  const photo = photoOf(product, lines);
  const sheet = useRef<HTMLDialogElement>(null);
  const titleId = `sheet-${product.id}`;

  // What the card says about the box: "Lavanda ×3 · Aloe ×2".
  const summary = [
    ...options
      .map((v) => ({ label: v.label, quantity: lineQuantity(lines, product.id, v.id) }))
      .filter((o) => o.quantity > 0)
      .map((o) => `${o.label} ×${o.quantity}`),
    ...(loose > 0 ? [options.length > 0 ? `Sin elegir ×${loose}` : `×${loose}`] : []),
  ].join(' · ');

  const rows = options.length > 0 ? options.map((v) => ({ id: v.id as string | undefined, label: v.label, max: availableStock(v) })) : [{ id: undefined, label: 'Cantidad', max: total }];

  return (
    <li className="product" data-sold-out={soldOut ? 'true' : undefined}>
      <div className="product-photo">
        {photo ? (
          <img src={photo} alt="" width="240" height="240" loading="lazy" decoding="async" />
        ) : (
          <PhotoPlaceholder />
        )}
      </div>

      <div className="product-body">
        <div className="product-head">
          <h3>{product.name}</h3>
          {product.example && <span className="tag-example">Muestra</span>}
        </div>

        <p className="product-meta">
          <span className="product-price num">{formatARS(product.price)}</span>
          <span className="product-stock" data-state={soldOut ? 'out' : 'in'}>
            <span className="product-stock-dot" aria-hidden="true" />
            <span>{availabilityLabel(!soldOut)}</span>
          </span>
        </p>
      </div>

      <div className="product-pick">
        {soldOut && units === 0 ? (
          <button type="button" className="product-add" disabled>
            Sin stock
          </button>
        ) : (
          <>
            {units > 0 && <p className="product-chosen">{summary}</p>}
            <button
              type="button"
              className="product-add"
              aria-haspopup="dialog"
              onClick={() => sheet.current?.showModal()}
            >
              {units > 0 ? 'Editar' : options.length > 1 ? 'Elegir opciones' : 'Agregar'}
              <span className="visually-hidden"> {product.name}</span>
            </button>
          </>
        )}
      </div>

      <dialog
        className="sheet"
        ref={sheet}
        aria-labelledby={titleId}
        onClick={(event) => {
          // A tap on the dim layer lands on the dialog element itself.
          if (event.target === sheet.current) sheet.current?.close();
        }}
        onKeyDown={(event) => {
          // Escape closes the sheet only, never the box behind it.
          if (event.key === 'Escape') event.stopPropagation();
        }}
      >
        <span className="sheet-grab" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <h3 id={titleId}>{product.name}</h3>
            <p className="sheet-price num">{formatARS(product.price)}</p>
          </div>
          <button type="button" className="sheet-close" aria-label="Cerrar" onClick={() => sheet.current?.close()}>
            ×
          </button>
        </div>

        <ul className="sheet-list">
          {rows.map((row) => {
            const quantity = lineQuantity(lines, product.id, row.id);
            return (
              <li className="sheet-row" key={row.id ?? 'plain'}>
                <span className="sheet-row-label">
                  {row.label}
                  {quantity >= row.max && quantity > 0 && <span className="sheet-row-note">Es todo lo que hay</span>}
                </span>
                <Stepper
                  name={`${product.name}, ${row.label}`}
                  quantity={quantity}
                  max={row.max}
                  onChange={(next) => onChange(product.id, next, row.id)}
                />
              </li>
            );
          })}
          {loose > 0 && options.length > 0 && (
            <li className="sheet-row">
              <span className="sheet-row-label">Sin elegir</span>
              <Stepper
                name={`${product.name}, sin elegir`}
                quantity={loose}
                max={loose}
                onChange={(next) => onChange(product.id, next, undefined)}
              />
            </li>
          )}
        </ul>

        <div className="sheet-foot">
          <button type="button" className="product-add" onClick={() => sheet.current?.close()}>
            {units > 0 ? `Listo · ${units} ${units === 1 ? 'unidad' : 'unidades'}` : 'Listo'}
          </button>
        </div>
      </dialog>
    </li>
  );
});
