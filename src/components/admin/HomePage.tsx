import { LOW_STOCK_THRESHOLD } from '../../config';
import { adminCounters } from '../../domain';
import { AdminGate } from './AdminGate';
import type { AdminSessionUser } from './AdminGate';
import { useAdminData } from './useAdminData';

function Content({ user }: { user: AdminSessionUser }) {
  const { data } = useAdminData();
  if (!data) return <p className="ad-wrap ad-loading">Cargando…</p>;
  const counters = adminCounters(data.orders, data.products, LOW_STOCK_THRESHOLD);

  const rows = [
    { href: '/admin/pedidos?estado=Pending', label: 'Pedidos pendientes de validar', count: counters.pending },
    { href: '/admin/pedidos?estado=Confirmed', label: 'Confirmados, para armar', count: counters.confirmed },
    { href: '/admin/stock?bajo=1', label: 'Variantes con poco stock', count: counters.lowStock },
  ];

  return (
    <div className="ad-wrap">
      <h1>Administración</h1>
      <p className="ad-lead">
        Panel de demostración. Los datos viven en este navegador: los pedidos que hagas en el sitio aparecen acá solos.
      </p>
      <ul className="home-links" aria-label="Pendientes">
        {rows.map((row) => (
          <li key={row.href}>
            <a className="home-link" href={row.href}>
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
