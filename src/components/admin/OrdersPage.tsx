import { useEffect, useMemo, useState } from 'react';
import {
  ORDER_STATUSES,
  ORDER_STATUS_LABEL,
  countByStatus,
  filterOrders,
  formatARS,
  relativeTime,
  sortOrders,
} from '../../domain';
import type { Order, OrderStatus } from '../../domain';
import { AdminGate } from './AdminGate';
import { Modal } from './Modal';
import { OrderDetail } from './OrderDetail';
import { Live, Pagination, ReservedTag, StatusBadge } from './ui';

const PAGE_SIZE = 20;
import type { Notice } from './ui';
import { useAdminData } from './useAdminData';

function initialStatus(): OrderStatus | 'all' {
  const wanted = new URLSearchParams(window.location.search).get('estado');
  return ORDER_STATUSES.find((s) => s === wanted) ?? 'all';
}

function Content() {
  const { data, reload } = useAdminData();
  const [status, setStatus] = useState<OrderStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  useEffect(() => setStatus(initialStatus()), []);

  const orders = data?.orders ?? [];
  const counts = useMemo(() => countByStatus(orders), [orders]);
  const visible = useMemo(() => sortOrders(filterOrders(orders, { status, query })), [orders, status, query]);
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = visible.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const open = orders.find((o) => o.id === openId);

  if (!data) return <p className="ad-wrap ad-loading">Cargando…</p>;

  const now = new Date();
  const describe = (order: Order) =>
    `${order.fulfillment === 'delivery' ? 'Envío' : 'Retiro'} · ${order.items.length} ${order.items.length === 1 ? 'producto' : 'productos'} · ${relativeTime(order.createdAt, now)}`;

  return (
    <div className="ad-wrap">
      <div className="ad-head">
        <h1>Pedidos</h1>
      </div>

      <div className="ad-toolbar orders-toolbar">
        <div className="ad-field order-search">
          <label htmlFor="order-search">Buscar por código o nombre</label>
          <input
            id="order-search"
            className="ad-input"
            type="search"
            value={query}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="AK-… o nombre"
          />
        </div>
        <div className="ad-chips" role="group" aria-label="Filtrar por estado">
          <button
            type="button"
            className="ad-chip"
            aria-pressed={status === 'all'}
            onClick={() => {
              setStatus('all');
              setPage(1);
            }}
          >
            Todos <span className="num">{orders.length}</span>
          </button>
          {ORDER_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className="ad-chip"
              aria-pressed={status === s}
              onClick={() => {
                setStatus(s);
                setPage(1);
              }}
            >
              {ORDER_STATUS_LABEL[s]} <span className="num">{counts[s]}</span>
            </button>
          ))}
        </div>
      </div>

      <Live notice={notice} />

      {data.errors.orders && (
        <div className="ad-alert" role="alert">
          {data.errors.orders}{' '}
          <button type="button" className="ad-btn" onClick={() => void reload()}>
            Reintentar
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="ad-empty">
          <strong>{orders.length === 0 ? 'Todavía no hay pedidos.' : 'No hay pedidos con ese filtro.'}</strong>
          {orders.length === 0
            ? 'Cuando alguien pida desde el sitio, el pedido aparece acá como Pendiente.'
            : 'Probá con otro estado o borrá la búsqueda.'}
        </div>
      ) : (
        <>
          <div className="order-cols" aria-hidden="true">
            <span>Código</span>
            <span>Estado</span>
            <span>Cliente</span>
            <span>Fecha</span>
            <span>Entrega</span>
            <span className="order-cols-total">Total</span>
            <span />
          </div>
        <ul className="ad-list order-list">
          {paged.map((order) => (
            <li key={order.id} className="ad-card">
              <button type="button" className="order-open" onClick={() => setOpenId(order.id)}>
                <span className="order-code num">{order.code}</span>
                <span className="order-badges">
                  <StatusBadge status={order.status} />
                  <ReservedTag order={order} />
                </span>
                <span className="order-customer">{order.customerName}</span>
                <span className="order-date num">
                  {new Date(order.createdAt).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                </span>
                <span className="order-delivery">{order.fulfillment === 'delivery' ? 'Envío' : 'Retiro'}</span>
                <span className="order-meta">{describe(order)}</span>
                <span className="order-total num">{formatARS(order.total)}</span>
                <span className="order-go" aria-hidden="true">›</span>
              </button>
            </li>
          ))}
        </ul>
        <Pagination page={safePage} totalPages={totalPages} total={visible.length} onPage={setPage} />
        </>
      )}

      <Modal open={Boolean(open)} onClose={() => setOpenId(null)} labelledBy="order-title" variant="sheet">
        {open && (
          <OrderDetail
            order={open}
            products={data.products}
            movements={data.movements}
            movementsError={data.errors.movements}
            onChanged={async (message) => {
              await reload();
              setNotice(message);
            }}
            onClose={() => setOpenId(null)}
          />
        )}
      </Modal>
    </div>
  );
}

export default function OrdersPage() {
  return (
    <AdminGate>
      <Content />
    </AdminGate>
  );
}
