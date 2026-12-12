import { useEffect, useMemo, useRef, useState } from 'react';
import { advanceOrderAction, cancelOrderAction, confirmOrderAction, reassignOrderAction } from '../../data/adminActions';
import {
  availableStock,
  describeAssignmentIssue,
  formatARS,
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

/** Orders hold their stock from checkout until they are delivered, cancelled or expired. */
const holdsStock = (order: Order): boolean => order.status === 'Pending' || order.status === 'Confirmed' || order.status === 'Assembled';

interface Props {
  order: Order;
  products: Product[];
  movements: StockMovement[];
  /** Why the stock history could not be loaded, if it could not. */
  movementsError?: string;
  onChanged: (notice: Notice) => Promise<void>;
  onClose: () => void;
}

export function OrderDetail({ order, products, movements, movementsError, onChanged, onClose }: Props) {
  const [assigning, setAssigning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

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
              <dd>{order.kitBoxes?.length ? `${order.kitBoxes.length} ${order.kitBoxes.length === 1 ? 'caja de kits' : 'cajas de kits'}` : order.kind === 'kit' ? `Kit ${order.kitName ?? ''}` : 'Kit armado por el cliente'}</dd>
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
            {order.dedication && !(order.kitBoxes && order.kitBoxes.length > 0) && (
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

        {order.kitBoxes && order.kitBoxes.length > 0 && (
          <section className="sheet-section" aria-labelledby="boxes-title">
            <h3 id="boxes-title">Cajas</h3>
            <ul className="ad-lines">
              {[...order.kitBoxes].sort((a, b) => a.sortOrder - b.sortOrder).map((box) => (
                <li key={`${box.kitTemplateId}-${box.sortOrder}`}>
                  <span>{box.kitName}</span>
                  <span className="sub">{box.dedication ? `Dedicatoria: ${box.dedication}` : 'Sin dedicatoria'}</span>
                  <span className="num">{formatARS(box.kitPrice)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="sheet-section" aria-labelledby="items-title">
          <h3 id="items-title">Productos</h3>
          <ul className="ad-lines">
            {order.items.map((item) => (
              <li key={item.productId}>
                <span className="num">{item.quantity}×</span>
                <span>{item.productName}</span>
                <span className="num">{item.unitPrice > 0 ? formatARS(item.unitPrice * item.quantity) : ''}</span>
                {item.assignments && item.assignments.length > 0 && (
                  <span className="sub">{item.assignments.map((a) => `${a.variantLabel} ×${a.quantity}`).join(', ')}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="ad-total">
            <span>Total</span>
            <span className="num">{formatARS(order.total)}</span>
          </p>
          <p className="ad-hint">
            Precios fijados cuando el cliente hizo el pedido. Si el catálogo cambia después, este pedido no se modifica.
          </p>
        </section>

        {error && (
          <div className="ad-alert" role="alert" tabIndex={-1} ref={errorRef}>
            {error}
          </div>
        )}

        {assigning && holdsStock(order) ? (
          <AssignmentStep
            order={order}
            products={products}
            busy={busy}
            onBack={() => {
              setAssigning(false);
              setError('');
            }}
            onSubmit={(assignments, key) =>
              run(() => reassignOrderAction(order.id, Object.values(assignments).flat(), key), `Pedido ${order.code}: variantes actualizadas.`)
            }
            onInvalid={setError}
          />
        ) : (
          <section className="sheet-section" aria-labelledby="actions-title">
            <h3 id="actions-title">Acciones</h3>
            {order.status === 'Pending' && (
              <div className="ad-actions">
                <button
                  type="button"
                  className="ad-btn"
                  data-kind="primary"
                  disabled={busy}
                  aria-busy={busy || undefined}
                  onClick={() => run(() => confirmOrderAction(order.id), `Pedido ${order.code} confirmado.`)}
                >
                  Confirmar pedido
                </button>
              </div>
            )}
            {holdsStock(order) && (
              <div className="ad-actions">
                <button type="button" className="ad-btn" onClick={() => setAssigning(true)}>
                  Cambiar variantes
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
                  onClick={() => run(() => advanceOrderAction(order), nextAction.done)}
                >
                  {nextAction.label}
                </button>
              </div>
            )}
            {holdsStock(order) && (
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
          {movementsError ? (
            <p className="ad-alert" role="alert">
              {movementsError}
            </p>
          ) : history.length === 0 ? (
            <p className="ad-hint">Todavía no movió stock.</p>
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
            () => cancelOrderAction(order.id),
            `Pedido ${order.code} cancelado. Se liberó el stock reservado.`,
          );
          if (done) setConfirmCancel(false);
        }}
      >
        <p>
          Se libera el stock que estaba reservado para este pedido. No se puede deshacer.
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
  /** `key` identifies this exact payload: retrying it can never reserve twice. */
  onSubmit: (assignments: Record<string, VariantAssignment[]>, key: string) => Promise<boolean>;
  onInvalid: (message: string) => void;
}

type Draft = Record<string, Record<string, string>>;

/** Starts from what the order already reserves. */
function currentDraft(items: OrderItem[]): Draft {
  const draft: Draft = {};
  for (const item of items) {
    draft[item.productId] = {};
    for (const a of item.assignments ?? []) draft[item.productId]![a.variantId] = String(a.quantity);
  }
  return draft;
}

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

/** The order's own reservation is available to itself, so give those units back before checking stock. */
function releaseOwnStock(products: Product[], order: Order): Product[] {
  const own = new Map<string, number>();
  for (const item of order.items) for (const a of item.assignments ?? []) own.set(a.variantId, (own.get(a.variantId) ?? 0) + a.quantity);
  return products.map((p) => ({ ...p, variants: p.variants.map((v) => ({ ...v, reserved: Math.max(0, v.reserved - (own.get(v.id) ?? 0)) })) }));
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

function AssignmentStep({ order, products: liveProducts, busy, onBack, onSubmit, onInvalid }: StepProps) {
  const products = useMemo(() => releaseOwnStock(liveProducts, order), [liveProducts, order]);
  const [draft, setDraft] = useState<Draft>(() => currentDraft(order.items));
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<{ payload: string; key: string } | null>(null);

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
      onInvalid(`No se puede guardar todavía. ${problems.join(' ')}`);
      return;
    }
    // A new key per distinct payload; resubmitting the same one after a lost response reuses it.
    const payload = JSON.stringify(result);
    if (request.current?.payload !== payload) request.current = { payload, key: crypto.randomUUID() };
    await onSubmit(result, request.current.key);
  };

  return (
    <section className="sheet-section" aria-labelledby="assign-title">
      <h3 id="assign-title" tabIndex={-1} ref={heading}>
        Cambiá las variantes de cada producto
      </h3>
      <p className="ad-hint">
        Repartí la cantidad pedida entre las variantes que hay en stock. Podés dividirla. Al guardar se libera la reserva anterior y se
        reserva la nueva.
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
          Guardar variantes
        </button>
        <button type="button" className="ad-btn" onClick={onBack} disabled={busy}>
          Volver
        </button>
      </div>
    </section>
  );
}
