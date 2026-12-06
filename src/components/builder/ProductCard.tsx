import { memo, useEffect, useRef } from 'react';
import { availabilityLabel, availableStock, formatARS, productAvailable } from '../../domain';
import type { Product } from '../../domain';
import { PlusIcon } from './icons';
import { Stepper } from './Stepper';

interface Props {
  product: Product;
  quantity: number;
  onChange: (productId: string, quantity: number) => void;
}

function photoOf(product: Product): string | null {
  return product.photo?.trim() || product.variants.find((v) => v.photo?.trim())?.photo?.trim() || null;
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

export const ProductCard = memo(function ProductCard({ product, quantity, onChange }: Props) {
  const max = productAvailable(product);
  const soldOut = max === 0;
  const price = product.price;
  const inStockLabels = product.variants.filter((v) => availableStock(v) > 0).map((v) => v.label);
  const photo = photoOf(product);

  // Keep keyboard focus on the control that replaces the one just pressed.
  const plusRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<'plus' | 'add' | null>(null);
  useEffect(() => {
    if (pendingFocus.current === 'plus') plusRef.current?.focus();
    if (pendingFocus.current === 'add') addRef.current?.focus();
    pendingFocus.current = null;
  }, [quantity]);

  const change = (next: number) => {
    if (quantity === 0 && next > 0) pendingFocus.current = 'plus';
    if (quantity > 0 && next === 0) pendingFocus.current = 'add';
    onChange(product.id, next);
  };

  return (
    <li className="product" data-sold-out={soldOut ? 'true' : undefined}>
      <div className="product-photo">
        {photo ? (
          <picture>
            {photo.endsWith('.jpg') && (
              <source srcSet={photo.replace(/\.jpg$/, '.webp')} type="image/webp" />
            )}
            <img src={photo} alt="" width="240" height="240" loading="lazy" decoding="async" />
          </picture>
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
          <span className="product-price num">
            {formatARS(price)}
          </span>
          <span className="product-stock" data-state={soldOut ? 'out' : 'in'}>
            <span className="product-stock-dot" aria-hidden="true" />
            <span>{availabilityLabel(!soldOut)}</span>
          </span>
        </p>

        {inStockLabels.length > 0 && (
          <div className="product-variants">
            <span className="product-variants-lead">Disponible en:</span>
            <ul aria-label={`Variantes de ${product.name}`}>
              {inStockLabels.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="product-action">
          {soldOut ? (
            <button type="button" className="product-add" disabled>
              Sin stock
            </button>
          ) : quantity === 0 ? (
            <button
              type="button"
              className="product-add"
              ref={addRef}
              aria-label={`Sumar ${product.name} a mi caja`}
              onClick={() => change(1)}
            >
              <PlusIcon />
              <span>Sumar a mi caja</span>
            </button>
          ) : (
            <div className="product-stepper-wrap">
              <Stepper ref={plusRef} name={product.name} quantity={quantity} max={max} onChange={change} />
              {quantity >= max && <span className="product-max">Es todo lo que hay</span>}
            </div>
          )}
        </div>
      </div>
    </li>
  );
});
