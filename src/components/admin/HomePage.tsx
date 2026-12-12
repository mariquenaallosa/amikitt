import { useEffect, useState } from 'react';
import { LOW_STOCK_THRESHOLD } from '../../config';
import { apiFetch } from '../../data/api';
import { adminCounters, formatARS, sortOrders } from '../../domain';
import { AdminGate } from './AdminGate';
import { StatusBadge, formatDateTime } from './ui';
import type { AdminSessionUser } from './AdminGate';
import { useAdminData } from './useAdminData';

const tileIconProps = {
  width: 22,
  height: 22,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" {...tileIconProps}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" {...tileIconProps}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" {...tileIconProps}>
      <path d="M12 3.5 21 20H3z" />
      <path d="M12 10v4.5M12 17.2v.01" />
    </svg>
  );
}

interface Usage {
  limits: { dbStorageBytes: number; r2StorageBytes: number; d1WritesPerDay: number };
  dbBytes: number | null;
  images: { objects: number; bytes: number; truncated: boolean };
  ordersTotal: number;
  ordersLast24h: number;
  movementsLast24h: number;
  writesLast24hApprox: number;
  products: number;
  kits: number;
  variants: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1).replace('.', ',')} ${units[unit]}`;
}

const usageLevel = (pct: number) => (pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok');

/** Free-plan meters measured from the app's own data; alerts at 70%+ of each ceiling. */
function UsagePanel() {
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    let alive = true;
    void apiFetch<Usage>('/api/admin/usage')
      .then((data) => {
        if (alive) setUsage(data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!usage) return null;

  const meters = [
    usage.dbBytes === null
      ? null
      : {
          label: 'Base de datos',
          pct: Math.min(100, Math.round((usage.dbBytes / usage.limits.dbStorageBytes) * 100)),
          detail: `${formatBytes(usage.dbBytes)} de 5 GB`,
        },
    {
      label: 'Imágenes',
      pct: Math.min(100, Math.round((usage.images.bytes / usage.limits.r2StorageBytes) * 100)),
      detail: `${usage.images.objects}${usage.images.truncated ? '+' : ''} archivos · ${formatBytes(usage.images.bytes)} de 10 GB`,
    },
    {
      label: 'Escrituras (24 h, aprox.)',
      pct: Math.min(100, Math.round((usage.writesLast24hApprox / usage.limits.d1WritesPerDay) * 100)),
      detail: `${usage.writesLast24hApprox.toLocaleString('es-AR')} de 100.000/día`,
    },
  ].filter((meter) => meter !== null);

  const alert = meters.find((meter) => usageLevel(meter.pct) !== 'ok');

  return (
    <section className="usage" aria-labelledby="usage-title">
      <h2 id="usage-title">Uso del plan gratuito</h2>
      {alert && (
        <p className="usage-alert" data-level={usageLevel(alert.pct)} role="alert">
          <AlertIcon />
          <span>
            {usageLevel(alert.pct) === 'crit' ? 'Límite casi alcanzado: ' : 'Cerca del límite gratuito: '}
            {alert.label} al {alert.pct}%.
          </span>
        </p>
      )}
      <ul className="usage-meters">
        {meters.map((meter) => (
          <li key={meter.label}>
            <div className="usage-meter-label">
              <span>{meter.label}</span>
              <span className="num">{meter.detail}</span>
            </div>
            <span className="usage-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter.pct} aria-label={`${meter.label}: ${meter.detail}`}>
              <span className="usage-bar-fill" data-level={usageLevel(meter.pct)} style={{ width: `${meter.pct}%` }} />
            </span>
          </li>
        ))}
      </ul>
      <p className="ad-hint usage-note">
        Pedidos totales: {usage.ordersTotal.toLocaleString('es-AR')} · últimas 24 h: {usage.ordersLast24h.toLocaleString('es-AR')}. Las lecturas de la base y las visitas al sitio no se
        pueden medir desde la app: están en el dashboard de Cloudflare (Workers/Pages y D1).
      </p>
    </section>
  );
}

function Content({ user }: { user: AdminSessionUser }) {
  const { data } = useAdminData();
  if (!data) return <p className="ad-wrap ad-loading">Cargando…</p>;
  const counters = adminCounters(data.orders, data.products, LOW_STOCK_THRESHOLD);
  const today = new Date().toDateString();
  const todaysOrders = data.orders.filter((order) => new Date(order.createdAt).toDateString() === today);
  const todaysSales = todaysOrders.filter((order) => order.status !== 'Cancelled').reduce((sum, order) => sum + order.total, 0);

  const rows = [
    { href: '/admin/pedidos?estado=Pending', label: 'Pedidos pendientes de validar', count: counters.pending, icon: <ClockIcon /> },
    { href: '/admin/pedidos?estado=Confirmed', label: 'Confirmados, para armar', count: counters.confirmed, icon: <CheckIcon /> },
    { href: '/admin/stock?bajo=1', label: 'Variantes con poco stock', count: counters.lowStock, icon: <AlertIcon /> },
  ];

  return (
    <div className="ad-wrap">
      <h1>Administración</h1>
      <p className="ad-lead">
        Los pedidos nuevos aparecen acá solos apenas llegan, y el stock se actualiza con cada venta y cada ajuste.
      </p>
      <ul className="dash-stats" aria-label="Resumen de hoy">
        <li className="dash-stat">
          <span className="dash-stat-label">Pedidos de hoy</span>
          <span className="dash-stat-value num">{todaysOrders.length}</span>
        </li>
        <li className="dash-stat">
          <span className="dash-stat-label">Ventas de hoy</span>
          <span className="dash-stat-value num">{formatARS(todaysSales)}</span>
        </li>
      </ul>
      <section className="dash-pending" aria-labelledby="dash-pending-title">
        <h2 id="dash-pending-title">Tareas pendientes</h2>
        <ul className="home-links dash-pending-links" aria-label="Pendientes">
          {rows.map((row) => (
            <li key={row.href}>
              <a className="home-link" href={row.href}>
                <span className="home-link-icon" aria-hidden="true">{row.icon}</span>
                <span>{row.label}</span>
                <span className="count num" data-alert={row.count > 0}>
                  {row.count}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section className="dash-recents" aria-labelledby="recents-title">
        <div className="dash-section-head">
          <h2 id="recents-title">Pedidos recientes</h2>
          <a href="/admin/pedidos">Ver todos los pedidos →</a>
        </div>
        {data.orders.length === 0 ? (
          <div className="ad-empty">
            <strong>Todavía no hay pedidos.</strong>
            Cuando alguien pida desde el sitio, el pedido aparece acá como Pendiente.
          </div>
        ) : (
          <div className="dash-table-wrap">
            <table className="dash-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Cliente</th>
                  <th>Estado</th>
                  <th>Entrega</th>
                  <th>Total</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {sortOrders(data.orders).slice(0, 5).map((order) => (
                  <tr key={order.id}>
                    <td>
                      <a className="dash-code num" href="/admin/pedidos">{order.code}</a>
                    </td>
                    <td>{order.customerName}</td>
                    <td><StatusBadge status={order.status} /></td>
                    <td>{order.fulfillment === 'delivery' ? 'Envío' : 'Retiro'}</td>
                    <td className="num">{formatARS(order.total)}</td>
                    <td className="num">{formatDateTime(order.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dash-catalog" aria-labelledby="dash-cat-title">
        <div className="dash-section-head">
          <h2 id="dash-cat-title">Catálogo y stock</h2>
        </div>
        <div className="catalog-summary">
          <a className="dash-stat" href="/admin/catalogo">
            <span className="dash-stat-label">Productos</span>
            <span className="dash-stat-value num">{data.products.length}</span>
            <span className="dash-stat-link">Ver productos →</span>
          </a>
          <a className="dash-stat" href="/admin/catalogo?tab=kits">
            <span className="dash-stat-label">Kits</span>
            <span className="dash-stat-value num">{data.kits.length}</span>
            <span className="dash-stat-link">Ver kits →</span>
          </a>
          <a className="dash-stat" href="/admin/stock">
            <span className="dash-stat-label">Stock por variante</span>
            <span className="dash-stat-value num">{data.products.reduce((sum, p) => sum + p.variants.length, 0)}</span>
            <span className="dash-stat-link">Ver stock →</span>
          </a>
          <a className="dash-stat" href="/admin/stock?vista=historial">
            <span className="dash-stat-label">Movimientos</span>
            <span className="dash-stat-value num">{data.movements.length}</span>
            <span className="dash-stat-link">Ver historial →</span>
          </a>
        </div>
      </section>
      <UsagePanel />
    </div>
  );
}

export default function HomePage() {
  return (
    <AdminGate>{(user) => <Content user={user} />}</AdminGate>
  );
}
