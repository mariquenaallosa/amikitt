import { useEffect, useRef, useState } from 'react';
import { advanceOrderAction, cancelOrderAction, confirmOrderAction } from '../../data/adminActions';
import type { Repository } from '../../data/repository';
import {
  availableStock,
  describeAssignmentIssue,
  formatARS,
  isReserved,
  movementRows,
  parseWhole,
  suggestAssignments,
  validateAssignment,
} from '../../domain';
import type { Order, OrderItem, Product, StockMovement, VariantAssignment } from '../../domain';
import { ConfirmDialog } from './Modal';
import { ReservedTag, StatusBadge, formatDateTime, signed } from './ui';
import type { Notice } from './ui';

const PAYMENT_LABEL = { transfer: 'Transferencia', cash: 'Efectivo' } as const;

interface Props {
  order: Order;
  products: Product[];
  movements: StockMovement[];
  repo: Repository;
  onChanged: (notice: Notice) => Promise<void>;
  onClose: () => void;
}

export function OrderDetail({ order, products, movements, repo, onChanged, onClose }: Props) {
  const [assigning, setAssigning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const variantLabel = (variantId: string): string => {
    for (const p of products) {
      const v = p.variants.find((x) => x.id === variantId);
      if (v) return v.label;
    }
    return variantId;
  };

  const run = async (action: () => ReturnType<typeof advanceOrderAction>, success: string) => {
    setBusy(true);
    setError('');
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    setAssigning(false);
    await onChanged({ kind: 'ok', text: success });
    return true;
  };

  const history = movementRows(
    movements.filter((m) => m.orderId === order.id),
    products,
    [order],
  );
  const nextAction =
    order.status === 'Confirmed'
      ? { label: 'Marcar como armado', done: `Pedido ${order.code} armado.` }
      : order.status === 'Assembled'
        ? { label: 'Marcar como entregado', done: `Pedido ${order.code} entregado. El stock bajó y se liberó la reserva.` }
        : null;
  const frozen = order.status !== 'Pending' && order.status !== 'Cancelled' && order.confirmedAt;

  return (
    <>
      <div className="sheet-head">
        <div className="sheet-title">
          <h2 id="order-title" className="num">
            {order.code}
          </h2>
          <StatusBadge status={order.status} />
          <ReservedTag order={order} />
        </div>
        <button type="button" className="ad-btn" onClick={onClose}>
          Cerrar
        </button>
      </div>

      <div className="sheet-body">
        <section className="sheet-section" aria-label="Datos del pedido">
          <dl className="ad-dl">
            <div>
              <dt>Cliente</dt>
              <dd>{order.customerName}</dd>
            </div>
            <div>
              <dt>Pedido</dt>
              <dd>{order.kind === 'kit' ? `Kit ${order.kitName ?? ''}` : 'Kit armado por el cliente'}</dd>
            </div>
            <div>
              <dt>Entrega</dt>
              <dd>{order.fulfillment === 'delivery' ? 'Envío (costo a coordinar por WhatsApp)' : 'Retiro en Posadas'}</dd>
            </div>
            {order.address && (
              <div>
                <dt>Dirección</dt>
                <dd>{order.address}</dd>
              </div>
            )}
            <div>
              <dt>Pago</dt>
              <dd>{PAYMENT_LABEL[order.paymentMethod]}</dd>
            </div>
            {order.dedication && (
              <div>
                <dt>Dedicatoria</dt>
                <dd className="ad-dedication">{order.dedication}</dd>
              </div>
            )}
            <div>
              <dt>Recibido</dt>
              <dd>{formatDateTime(order.createdAt)}</dd>
            </div>
          </dl>
        </section>

        <section className="sheet-section" aria-labelledby="items-title">
          <h3 id="items-title">Productos</h3>
          <ul className="ad-lines">
            {order.items.map((item) => (
              <li key={item.productId}>
                <span className="num">{item.quantity}×</span>
                <span>{item.productName}</span>
                <span className="num">{item.unitPrice > 0 ? formatARS(item.unitPrice * item.quantity) : ''}</span>
                {item.assignments && item.assignments.length > 0 && (
                  <span className="sub">{item.assignments.map((a) => `${variantLabel(a.variantId)} ×${a.quantity}`).join(', ')}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="ad-total">
            <span>Total</span>
            <span className="num">{formatARS(order.total)}</span>
          </p>
          <p className="ad-hint">
            {frozen
              ? `Precios fijados al confirmar (${formatDateTime(order.confirmedAt!)}). Si cambian después, este pedido no se modifica.`
              : order.status === 'Pending'
                ? order.kind === 'kit'
                  ? 'Precio fijo del kit. Los precios por producto se fijan al confirmar.'
                  : 'Total estimado con los precios de hoy. Se fija al confirmar.'
                : 'Pedido cancelado.'}
          </p>
        </section>

        {error && (
          <div className="ad-alert" role="alert" tabIndex={-1} ref={errorRef}>
            {error}
          </div>
        )}

        {assigning && order.status === 'Pending' ? (
          <AssignmentStep
            order={order}
            products={products}
            busy={busy}
            onBack={() => {
              setAssigning(false);
              setError('');
            }}
            onSubmit={(assignments) =>
              run(
                () => confirmOrderAction(repo, order.id, assignments, new Date().toISOString()),
                `Pedido ${order.code} confirmado. Se reservó el stock y se fijaron los precios.`,
              )
            }
            onInvalid={setError}
          />
        ) : (
          <section className="sheet-section" aria-labelledby="actions-title">
            <h3 id="actions-title">Acciones</h3>
            {order.status === 'Pending' && (
              <div className="ad-actions">
                <button type="button" className="ad-btn" data-kind="primary" onClick={() => setAssigning(true)}>
                  Validar y confirmar
                </button>
              </div>
            )}
            {nextAction && (
              <div className="ad-actions">
                <button
                  type="button"
                  className="ad-btn"
                  data-kind="primary"
                  disabled={busy}
                  aria-busy={busy || undefined}
                  onClick={() => run(() => advanceOrderAction(repo, order.id, new Date().toISOString()), nextAction.done)}
                >
                  {nextAction.label}
                </button>
              </div>
            )}
            {(order.status === 'Pending' || isReserved(order)) && (
              <div className="ad-actions">
                <button type="button" className="ad-btn" data-kind="danger" onClick={() => setConfirmCancel(true)}>
                  Cancelar pedido
                </button>
              </div>
            )}
            {(order.status === 'Delivered' || order.status === 'Cancelled') && (
              <p className="ad-hint">Este pedido ya está cerrado: no tiene más acciones.</p>
            )}
          </section>
        )}

        <section className="sheet-section" aria-labelledby="mov-title">
          <h3 id="mov-title">Movimientos de stock de este pedido</h3>
          {history.length === 0 ? (
            <p className="ad-hint">Todavía no movió stock. Se reserva al confirmar.</p>
          ) : (
            <ul className="ad-lines">
              {history.map((row) => (
                <li key={row.id}>
                  <span />
                  <span>
                    {row.reasonLabel}: {row.productName} ({row.variantLabel})
                  </span>
                  <span className="num">
                    {row.stockDelta !== 0 && `Físico ${signed(row.stockDelta)}`}
                    {row.stockDelta !== 0 && row.reservedDelta !== 0 && ' · '}
                    {row.reservedDelta !== 0 && `Reservado ${signed(row.reservedDelta)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={confirmCancel}
        title={`¿Cancelar el pedido ${order.code}?`}
        confirmLabel="Sí, cancelar pedido"
        busy={busy}
        onClose={() => setConfirmCancel(false)}
        onConfirm={async () => {
          const done = await run(
            () => cancelOrderAction(repo, order.id, new Date().toISOString()),
            isReserved(order)
              ? `Pedido ${order.code} cancelado. Se liberó el stock reservado.`
              : `Pedido ${order.code} cancelado.`,
          );
          if (done) setConfirmCancel(false);
        }}
      >
        <p>
          {isReserved(order)
            ? 'Se libera el stock que estaba reservado para este pedido. No se puede deshacer.'
            : 'Este pedido todavía no reservó stock. No se puede deshacer.'}
        </p>
      </ConfirmDialog>
    </>
  );
}

interface StepProps {
  order: Order;
  products: Product[];
  busy: boolean;
  onBack: () => void;
  onSubmit: (assignments: Record<string, VariantAssignment[]>) => Promise<boolean>;
  onInvalid: (message: string) => void;
}

type Draft = Record<string, Record<string, string>>;

function suggestDraft(items: OrderItem[], products: Product[]): Draft {
  const draft: Draft = {};
  for (const item of items) {
    const product = products.find((p) => p.id === item.productId);
    draft[item.productId] = {};
    if (!product) continue;
    for (const a of suggestAssignments(item.quantity, product).assignments) {
      draft[item.productId]![a.variantId] = String(a.quantity);
    }
  }
  return draft;
}

function toAssignments(row: Record<string, string> | undefined, product: Product): VariantAssignment[] {
  return Object.entries(row ?? {})
    .map(([variantId, text]) => ({
      variantId,
      variantLabel: product.variants.find((variant) => variant.id === variantId)?.label ?? variantId,
      quantity: text.trim() === '' ? 0 : parseWhole(text),
      selectedBy: 'admin' as const,
    }))
    .filter((assignment) => assignment.quantity !== 0);
}

function AssignmentStep({ order, products, busy, onBack, onSubmit, onInvalid }: StepProps) {
  const [draft, setDraft] = useState<Draft>(() => suggestDraft(order.items, products));
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), []);

  const submit = async () => {
    const result: Record<string, VariantAssignment[]> = {};
    const problems: string[] = [];
    for (const item of order.items) {
      const product = products.find((p) => p.id === item.productId);
      if (!product) {
        problems.push(`${item.productName}: el producto ya no está en el catálogo.`);
        continue;
      }
      const list = toAssignments(draft[item.productId], product);
      result[item.productId] = list;
      for (const issue of validateAssignment(item.quantity, product, list)) {
        problems.push(describeAssignmentIssue(issue, product));
      }
    }
    if (problems.length > 0) {
      onInvalid(`No se puede confirmar todavía. ${problems.join(' ')}`);
      return;
    }
    await onSubmit(result);
  };

  return (
    <section className="sheet-section" aria-labelledby="assign-title">
      <h3 id="assign-title" tabIndex={-1} ref={heading}>
        Elegí las variantes de cada producto
      </h3>
      <p className="ad-hint">
        Repartí la cantidad pedida entre las variantes que hay en stock. Podés dividirla. Al confirmar se reserva ese stock y se
        fijan los precios.
      </p>

      {order.items.map((item) => {
        const product = products.find((p) => p.id === item.productId);
        if (!product) {
          return (
            <p key={item.productId} className="ad-alert">
              {item.productName}: ya no está en el catálogo.
            </p>
          );
        }
        const available = product.variants.filter((v) => availableStock(v) > 0);
        const list = toAssignments(draft[item.productId], product);
        const issues = validateAssignment(item.quantity, product, list);
        const assigned = list.reduce((sum, a) => sum + (Number.isFinite(a.quantity) ? a.quantity : 0), 0);
        const ok = issues.length === 0;
        return (
          <fieldset key={item.productId} className="assign-item">
            <legend>
              {item.quantity}× {item.productName}
            </legend>
            {available.length === 0 && <p className="assign-status" data-ok="false">Sin variantes con stock disponible. Cargá stock o cancelá el pedido.</p>}
            {available.map((variant) => {
              const id = `as-${item.productId}-${variant.id}`;
              return (
                <div className="assign-row" key={variant.id}>
                  <label htmlFor={id}>
                    {variant.label}
                    <small>{availableStock(variant)} disponibles</small>
                  </label>
                  <input
                    id={id}
                    className="ad-input num"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={availableStock(variant)}
                    step={1}
                    value={draft[item.productId]?.[variant.id] ?? ''}
                    placeholder="0"
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [item.productId]: { ...d[item.productId], [variant.id]: e.target.value } }))
                    }
                  />
                </div>
              );
            })}
            <p className="assign-status" data-ok={ok}>
              {ok
                ? `Repartido ${assigned} de ${item.quantity}.`
                : issues.map((issue) => describeAssignmentIssue(issue, product)).join(' ')}
            </p>
            <button
              type="button"
              className="ad-btn"
              onClick={() => setDraft((d) => ({ ...d, ...{ [item.productId]: suggestDraft([item], products)[item.productId]! } }))}
            >
              Sugerir reparto
            </button>
          </fieldset>
        );
      })}

      <div className="ad-actions">
        <button type="button" className="ad-btn" data-kind="primary" onClick={submit} disabled={busy} aria-busy={busy || undefined}>
          Confirmar y reservar stock
        </button>
        <button type="button" className="ad-btn" onClick={onBack} disabled={busy}>
          Volver
        </button>
      </div>
    </section>
  );
}
