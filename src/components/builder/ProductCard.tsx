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
      <svg viewBox="0 0 160 160" aria-hidden="true" focusable="false" className="placeholder-svg">
        <rect width="160" height="160" fill="#f4f6fd" />
        <circle cx="80" cy="80" r="54" fill="#e7ebf8" opacity="0.8" />
        {/* Miniature yellow box */}
        <rect x="52" y="66" width="56" height="42" rx="4" fill="#f5d90a" stroke="#1b1a3a" strokeWidth="2" />
        <rect x="74" y="66" width="12" height="42" fill="#1f3fbf" />
        {/* Lid */}
        <rect x="48" y="58" width="64" height="12" rx="3" fill="#f5d90a" stroke="#1b1a3a" strokeWidth="2" />
        <rect x="74" y="58" width="12" height="12" fill="#1f3fbf" />
        {/* Ribbon bow */}
        <path d="M80 58 C72 48 64 54 78 57 Z" fill="#1f3fbf" stroke="#1b1a3a" strokeWidth="1.5" />
        <path d="M80 58 C88 48 96 54 82 57 Z" fill="#1f3fbf" stroke="#1b1a3a" strokeWidth="1.5" />
        <circle cx="80" cy="58" r="3" fill="#c0e64c" />
        {/* Confetti & sparkles */}
        <text x="116" y="54" fontSize="14" fill="#1f3fbf" fontWeight="bold">✦</text>
        <text x="34" y="76" fontSize="12" fill="#c0e64c" fontWeight="bold">✦</text>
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
