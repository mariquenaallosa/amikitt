import { LOW_STOCK_THRESHOLD } from '../../config';
import { adminCounters, formatARS } from '../../domain';
import { AdminGate } from './AdminGate';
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
      <ul className="home-links" aria-label="Pendientes">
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
      <ul className="home-links" aria-label="Secciones">
        <li>
          <a className="home-link" href="/admin/pedidos">
            <span>Todos los pedidos</span>
          </a>
        </li>
        <li>
          <a className="home-link" href="/admin/stock">
            <span>Stock por variante</span>
          </a>
        </li>
        <li>
          <a className="home-link" href="/admin/stock?vista=historial">
            <span>Historial de movimientos de stock</span>
          </a>
        </li>
        <li>
          <a className="home-link" href="/admin/catalogo">
            <span>Catálogo: productos y kits</span>
          </a>
        </li>
        {user.role === 'superadmin' && (
          <li>
            <a className="home-link" href="/admin/usuarios">
              <span>Usuarios del panel</span>
            </a>
          </li>
        )}
      </ul>
    </div>
  );
}

export default function HomePage() {
  return (
    <AdminGate>{(user) => <Content user={user} />}</AdminGate>
  );
}
