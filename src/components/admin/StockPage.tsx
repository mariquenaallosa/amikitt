import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { LOW_STOCK_THRESHOLD } from '../../config';
import { adjustStockAction } from '../../data/adminActions';
import {
  availableStock,
  filterProducts,
  isLowStock,
  movementRows,
  parseWhole,
  relativeTime,
} from '../../domain';
import type { Product, StockAdjustment, Variant } from '../../domain';
import { AdminGate } from './AdminGate';
import { ProductThumb } from './CatalogPage';
import { MinusIcon, PlusIcon } from '../builder/icons';
import { Modal } from './Modal';
import { Live, Pagination, formatDateTime, signed } from './ui';
import type { Notice } from './ui';
import { useAdminData } from './useAdminData';

const PAGE_SIZE = 20;

/** The server stores a positive change as a `load` only when the note starts with "Ingreso". */
const REASONS = [{ value: 'Ingreso de mercadería' }, { value: 'Recuento o corrección' }, { value: 'Rotura o pérdida' }, { value: 'Otro motivo' }];

interface Target {
  product: Product;
  variant: Variant;
}

function Content() {
  const { data, reload } = useAdminData();
  const [query, setQuery] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [view, setView] = useState<'variants' | 'history'>('variants');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<Notice>(null);
  const [target, setTarget] = useState<Target | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setOnlyLow(params.get('bajo') === '1');
    setView(params.get('vista') === 'historial' ? 'history' : 'variants');
  }, []);

  const products = data?.products ?? [];
  const visible = useMemo(() => {
    const found = filterProducts(products, query);
    if (!onlyLow) return found;
    return found
      .map((p) => ({ ...p, variants: p.variants.filter((v) => isLowStock(v, LOW_STOCK_THRESHOLD)) }))
      .filter((p) => p.active && p.variants.length > 0);
  }, [products, query, onlyLow]);
  const rows = useMemo(
    () => movementRows(data?.movements ?? [], products, data?.orders ?? []),
    [data, products],
  );

  useEffect(() => setPage(1), [query, onlyLow, view]);

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedProducts = visible.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const historyTotalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safeHistoryPage = Math.min(page, historyTotalPages);
  const pagedRows = rows.slice((safeHistoryPage - 1) * PAGE_SIZE, safeHistoryPage * PAGE_SIZE);

  if (!data) return <p className="ad-wrap ad-loading">Cargando…</p>;

  const quick = async (product: Product, variant: Variant, amount: number) => {
    const result = await adjustStockAction(variant.id, { mode: 'delta', amount }, { note: 'Ajuste rápido' });
    await reload();
    setNotice(
      result.ok
        ? { kind: 'ok', text: `${product.name} ${variant.label}: stock físico ${variant.stock + amount}.` }
        : { kind: 'error', text: result.message },
    );
  };

  const now = new Date();

  return (
    <div className="ad-wrap">
      <div className="ad-head">
        <h1>Stock</h1>
        <div className="ad-chips" role="group" aria-label="Vista">
          <button type="button" className="ad-chip" aria-pressed={view === 'variants'} onClick={() => setView('variants')}>
            Variantes
          </button>
          <button type="button" className="ad-chip" aria-pressed={view === 'history'} onClick={() => setView('history')}>
            Historial
          </button>
        </div>
      </div>

      {view === 'variants' && (
        <div className="ad-toolbar">
          <div className="ad-field">
            <label htmlFor="stock-search">Buscar producto o variante</label>
            <input
              id="stock-search"
              className="ad-input"
              type="search"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Crema, Coco…"
            />
          </div>
          <label className="ad-check stock-only-toggle">
            <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} />
            Solo poco stock (hasta {LOW_STOCK_THRESHOLD} disponibles)
          </label>
        </div>
      )}

      <Live notice={notice} />

      {data.errors.movements && (
        <div className="ad-alert" role="alert">
          {data.errors.movements}{' '}
          <button type="button" className="ad-btn" onClick={() => void reload()}>
            Reintentar
          </button>
        </div>
      )}

      {view === 'variants' ? (
        visible.length === 0 ? (
          <div className="ad-empty">
            <strong>No hay variantes para mostrar.</strong>
            {onlyLow ? 'Nada está por debajo del umbral de stock bajo.' : 'Probá con otra búsqueda.'}
          </div>
        ) : (
          <>
          <ul className="ad-list">
            {pagedProducts.map((product) => (
              <li key={product.id} className="ad-card stock-product">
                <header>
                  <ProductThumb src={product.photo?.trim() || product.variants.find((v) => v.photo?.trim())?.photo?.trim() || null} />
                  <h2>{product.name}</h2>
                  {product.example && (
                    <span className="ad-badge" data-tone="info">
                      Ejemplo
                    </span>
                  )}
                  {!product.active && <span className="ad-badge">Inactivo</span>}
                </header>
                <ul className="variant-list">
                  {product.variants.map((variant) => {
                    const available = availableStock(variant);
                    const low = isLowStock(variant, LOW_STOCK_THRESHOLD);
                    return (
                      <li key={variant.id} className="variant-row" data-low={low ? (available === 0 ? 'zero' : 'true') : undefined}>
                        <div className="variant-name">
                          <span>{variant.label}</span>
                          {low && (
                            <span className="ad-badge" data-tone={available === 0 ? 'danger' : 'warn'}>
                              {available === 0 ? 'Sin stock' : 'Poco stock'}
                            </span>
                          )}
                        </div>
                        <dl className="variant-stats">
                          <div>
                            <dt>Físico</dt>
                            <dd className="num">{variant.stock}</dd>
                          </div>
                          <div>
                            <dt>Reservado</dt>
                            <dd className="num">{variant.reserved}</dd>
                          </div>
                          <div>
                            <dt>Disponible</dt>
                            <dd className="num">{available}</dd>
                          </div>
                        </dl>
                        <div className="variant-controls">
                          <button
                            type="button"
                            className="ad-btn"
                            aria-label={`Restar 1 a ${product.name} ${variant.label}`}
                            disabled={variant.stock <= variant.reserved}
                            onClick={() => quick(product, variant, -1)}
                          >
                            <MinusIcon />
                          </button>
                          <button type="button" className="ad-btn" aria-label={`Sumar 1 a ${product.name} ${variant.label}`} onClick={() => quick(product, variant, 1)}>
                            <PlusIcon />
                          </button>
                          <button
                            type="button"
                            className="ad-btn"
                            data-grow
                            aria-label={`Ajustar stock de ${product.name} ${variant.label}`}
                            onClick={() => setTarget({ product, variant })}
                          >
                            Ajustar
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          <Pagination page={safePage} totalPages={totalPages} total={visible.length} onPage={setPage} />
          </>
        )
      ) : rows.length === 0 ? (
        <div className="ad-empty">
          <strong>Todavía no hay movimientos.</strong>
          Cuando confirmes o entregues un pedido, o ajustes el stock, queda registrado acá.
        </div>
      ) : (
        <>
          <ul className="ad-list" aria-label="Historial de movimientos de stock">
            {pagedRows.map((row) => (
              <li key={row.id} className="ad-card history-row">
                <span className="meta" title={formatDateTime(row.timestamp)}>
                  {relativeTime(row.timestamp, now)}
                </span>
                <span className="what">
                  {row.reasonLabel}: {row.productName} ({row.variantLabel})
                </span>
                <span className="deltas num">
                  {row.stockDelta !== 0 && `Físico ${signed(row.stockDelta)}`}
                  {row.stockDelta !== 0 && row.reservedDelta !== 0 && ' · '}
                  {row.reservedDelta !== 0 && `Reservado ${signed(row.reservedDelta)}`}
                </span>
                <span className="meta">{[row.orderCode && `Pedido ${row.orderCode}`, row.note].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
          <Pagination page={safeHistoryPage} totalPages={historyTotalPages} total={rows.length} onPage={setPage} />
        </>
      )}

      <Modal open={Boolean(target)} onClose={() => setTarget(null)} labelledBy="adjust-title">
        {target && (
          <AdjustForm
            target={target}
            onCancel={() => setTarget(null)}
            onSubmit={async (adjustment, note, operationId) => {
              const result = await adjustStockAction(target.variant.id, adjustment, { note, operationId });
              if (!result.ok) return result.message;
              await reload();
              setNotice({ kind: 'ok', text: `${target.product.name} ${target.variant.label}: stock actualizado y registrado en el historial.` });
              setTarget(null);
              return '';
            }}
          />
        )}
      </Modal>
    </div>
  );
}

interface AdjustProps {
  target: Target;
  onCancel: () => void;
  /** `operationId` identifies this exact change: resubmitting it after a lost response is safe. */
  onSubmit: (adjustment: StockAdjustment, note: string, operationId: string) => Promise<string>;
}

function AdjustForm({ target, onCancel, onSubmit }: AdjustProps) {
  const { product, variant } = target;
  const [op, setOp] = useState<'in' | 'out' | 'set'>('in');
  const [amount, setAmount] = useState('');
  const [reasonIndex, setReasonIndex] = useState(0);
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const operation = useRef<{ payload: string; id: string } | null>(null);

  const available = availableStock(variant);
  const parsed = parseWhole(amount.trim());
  const quantity = Number.isNaN(parsed) || parsed < 0 ? null : parsed;
  const previewPhysical = quantity === null ? null : op === 'in' ? variant.stock + quantity : op === 'out' ? variant.stock - quantity : quantity;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (quantity === null) {
      setError('Ingresá un número entero mayor o igual a 0.');
      amountRef.current?.focus();
      return;
    }
    if (op === 'out' && quantity > available) {
      setError(`No podés descontar más que lo disponible (${available}).`);
      amountRef.current?.focus();
      return;
    }
    if (op === 'set' && quantity < variant.reserved) {
      setError(`La cantidad física no puede ser menor que lo reservado (${variant.reserved}).`);
      amountRef.current?.focus();
      return;
    }
    const reason = REASONS[reasonIndex]!;
    const note = detail.trim() ? `${reason.value}: ${detail.trim()}` : reason.value;
    const adjustment: StockAdjustment =
      op === 'set' ? { mode: 'set', value: quantity } : { mode: 'delta', amount: op === 'in' ? quantity : -quantity };
    const payload = JSON.stringify([adjustment, note]);
    if (operation.current?.payload !== payload) operation.current = { payload, id: crypto.randomUUID() };
    setBusy(true);
    const message = await onSubmit(adjustment, note, operation.current.id);
    setBusy(false);
    if (message) {
      setError(message);
      amountRef.current?.focus();
    }
  };

  return (
    <form className="ad-dialog-body" onSubmit={submit} noValidate>
      <h2 id="adjust-title">
        Ajustar stock: {product.name} {variant.label}
      </h2>
      <p className="ad-hint">
        Hoy: {variant.stock} físicas, {variant.reserved} reservadas, {availableStock(variant)} disponibles.
      </p>
      <fieldset className="ad-field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="ad-legend">Tipo de cambio</legend>
        <label className="ad-check">
          <input type="radio" name="adjust-op" checked={op === 'in'} onChange={() => setOp('in')} />
          Ingresar unidades
        </label>
        <label className="ad-check">
          <input type="radio" name="adjust-op" checked={op === 'out'} onChange={() => setOp('out')} />
          Descontar unidades
        </label>
        <label className="ad-check">
          <input type="radio" name="adjust-op" checked={op === 'set'} onChange={() => setOp('set')} />
          Corregir cantidad física
        </label>
      </fieldset>
      <div className="ad-field">
        <label htmlFor="adjust-amount">
          {op === 'in' ? 'Unidades a ingresar' : op === 'out' ? 'Unidades a descontar' : 'Cantidad física nueva'}
        </label>
        <input
          id="adjust-amount"
          ref={amountRef}
          className="ad-input num"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          value={amount}
          aria-invalid={error ? true : undefined}
          aria-describedby="adjust-error"
          onChange={(e) => setAmount(e.target.value)}
        />
        {previewPhysical !== null && !error && (
          <p className="ad-hint" role="status">
            Resultado: {previewPhysical} físicas · {variant.reserved} reservadas · {previewPhysical - variant.reserved} disponibles.
          </p>
        )}
      </div>
      <div className="ad-field">
        <label htmlFor="adjust-reason">Motivo</label>
        <select id="adjust-reason" className="ad-select" value={reasonIndex} onChange={(e) => setReasonIndex(Number(e.target.value))}>
          {REASONS.map((r, i) => (
            <option key={r.value} value={i}>
              {r.value}
            </option>
          ))}
        </select>
      </div>
      <div className="ad-field">
        <label htmlFor="adjust-detail">Detalle (opcional)</label>
        <input id="adjust-detail" className="ad-input" autoComplete="off" value={detail} onChange={(e) => setDetail(e.target.value)} />
      </div>
      <p id="adjust-error" className="ad-error" role="alert">
        {error}
      </p>
      <div className="ad-dialog-actions">
        <button type="button" className="ad-btn" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="ad-btn" data-kind="primary" disabled={busy}>
          Guardar cambio
        </button>
      </div>
    </form>
  );
}

export default function StockPage() {
  return (
    <AdminGate>
      <Content />
    </AdminGate>
  );
}
