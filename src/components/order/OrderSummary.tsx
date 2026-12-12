import type { ReactNode } from 'react';
import { formatARS } from '../../domain';
import { GiftIcon } from '../builder/icons';
import type { SummaryModel } from './model';

interface Props {
  model: SummaryModel;
  /** Links under the list, such as "Editar mi kit". */
  actions?: ReactNode;
  headingId?: string;
  /** Checkout hides these because every box already has its own editable dedication field. */
  showBoxDedications?: boolean;
}

/** Clean white card: what the customer is ordering and what it costs. Shared by /pedido and the confirmation. */
export function OrderSummary({ model, actions, headingId = 'resumen-titulo', showBoxDedications = true }: Props) {
  const isKit = model.kind === 'kit';
  const hasExamples = model.lines.some((line) => line.example);

  return (
    <section className="receipt" aria-labelledby={headingId}>
      <div className="receipt-head">
        <div className="receipt-icon" aria-hidden="true">
          <GiftIcon />
        </div>
        <div className="receipt-head-info">
          <span className="receipt-kind" data-kind={model.kind}>
            {isKit ? 'Kit armado por AmiKit' : 'Kit a tu medida'}
          </span>
          <h2 id={headingId} className="receipt-title">{model.title}</h2>
        </div>
      </div>
      {!model.boxes && (
        <p className="receipt-price-note">
          {isKit
            ? 'Tiene un precio fijo, sin importar los productos que lleve.'
            : 'El precio es la suma de los productos que elegiste, sin costo por la caja.'}
        </p>
      )}

      {model.boxes && (
        <ul className="receipt-boxes" aria-label="Cajas elegidas">
          {model.boxes.map((box, index) => (
            <li key={box.key} className="receipt-box">
              <span className="receipt-box-name">{model.boxes && model.boxes.length > 1 ? `${index + 1}. ${box.title}` : box.title}</span>
              <span className="receipt-box-price num">{formatARS(box.price)}</span>
              {showBoxDedications && (
                <span className="receipt-box-dedication">{box.dedication ? `Dedicatoria: ${box.dedication}` : 'Sin dedicatoria'}</span>
              )}
              {box.lines && box.lines.length > 0 && (
                <ul className="receipt-box-lines">
                  {box.lines.map((line) => (
                    <li key={line.key}>
                      <span className="num">{line.quantity}×</span> {line.name}
                      {line.variant ? ` (${line.variant})` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      {model.boxes && !model.boxes.some((box) => box.lines?.length) ? (
        <details className="receipt-products">
          <summary>Productos en total</summary>
          <ul className="receipt-lines">
            {model.lines.map((line) => (
              <li key={line.key} className="receipt-line">
                <span className="receipt-qty num">{line.quantity}&times;</span>
                <span className="receipt-name">
                  {line.name}
                  {line.example && <span className="tag-example">Ejemplo</span>}
                  {line.variant && <span className="receipt-variant">{line.variant}</span>}
                </span>
                {line.unitPrice !== undefined && (
                  <span className="receipt-money num">{formatARS(line.unitPrice * line.quantity)}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : !model.boxes ? (
        <ul className="receipt-lines">
          {model.lines.map((line) => (
            <li key={line.key} className="receipt-line">
              <span className="receipt-qty num">{line.quantity}&times;</span>
              <span className="receipt-name">
                {line.name}
                {line.example && <span className="tag-example">Ejemplo</span>}
                {line.variant && <span className="receipt-variant">{line.variant}</span>}
              </span>
              {line.unitPrice !== undefined && (
                <span className="receipt-money num">{formatARS(line.unitPrice * line.quantity)}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {hasExamples && (
        <p className="receipt-fine">
          &ldquo;Ejemplo&rdquo; marca productos de muestra: el catálogo final se confirma por WhatsApp.
        </p>
      )}
      {!isKit && model.lines.some((line) => !line.variant) && (
        <p className="receipt-fine">
          Si un producto viene en varias opciones (aroma, sabor o tono), elegimos una al armar tu caja y te lo
          confirmamos por WhatsApp.
        </p>
      )}

      <div className="receipt-total-section">
        <div className="receipt-total">
          <span className="receipt-total-label">Total</span>
          <span className="receipt-total-amount num">{formatARS(model.total)}</span>
        </div>
        <p className="receipt-shipping-notice">
          <span className="receipt-shipping-badge">Posadas</span>
          <span>El envío no está incluido.</span>
        </p>
      </div>

      {actions && <div className="receipt-actions">{actions}</div>}
    </section>
  );
}
