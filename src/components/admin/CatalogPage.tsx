import { useEffect, useState } from 'react';
import { apiFetch, apiSend } from '../../data/api';
import { saveKitAction, saveProductAction, setKitActiveAction, setProductActiveAction } from '../../data/adminActions';
import {
  emptyKitForm,
  emptyProductForm,
  formatARS,
  kitAvailability,
  kitPhoto,
  kitToForm,
  productAvailable,
  productPrice,
  productToForm,
  sortKitsBySize,
} from '../../domain';
import type { KitTemplate, Product } from '../../domain';
import { AdminGate, type AdminSessionUser } from './AdminGate';
import { KitForm, ProductForm } from './CatalogForms';
import { ConfirmDialog } from './Modal';
import { ActionMenu, Live, Pagination } from './ui';

const PAGE_SIZE = 20;
import type { Notice } from './ui';
import { useAdminData } from './useAdminData';

type Editing = { kind: 'product'; id?: string } | { kind: 'kit'; id?: string } | null;

/** Small catalog thumbnail: the real photo when there is one, the brand gift placeholder otherwise. */
export function ProductThumb({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className="cat-thumb" aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="8" width="18" height="4" rx="1" />
          <path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8" />
          <path d="M12 8v13" />
          <path d="M12 8s-4.5.2-4.5-2.3C7.5 3.4 10 3 11 5c.6 1.2 1 3 1 3Z" />
          <path d="M12 8s4.5.2 4.5-2.3C16.5 3.4 14 3 13 5c-.6 1.2-1 3-1 3Z" />
        </svg>
      )}
    </span>
  );
}

/** Accent-insensitive, case-insensitive search text ("limon" finds "Limón"). */
const searchText = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function Content({ user }: { user: AdminSessionUser }) {
  const { repo, data, reload } = useAdminData();
  const [tab, setTab] = useState<'products' | 'kits'>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'kits' ? 'kits' : 'products',
  );
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [maintenance, setMaintenance] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    if (user.role === 'superadmin') void apiFetch<{ enabled: boolean }>('/api/admin/maintenance').then(({ enabled }) => setMaintenance(enabled)).catch(() => undefined);
  }, [user.role]);

  if (!data) return <p className="ad-wrap ad-loading">Cargando…</p>;
  const { products, kits, kitItems } = data;
  const editingProduct = editing?.kind === 'product' && editing.id ? products.find((p) => p.id === editing.id) : undefined;
  const editingKit = editing?.kind === 'kit' && editing.id ? kits.find((k) => k.id === editing.id) : undefined;

  const done = async (text: string) => {
    await reload();
    setEditing(null);
    setNotice({ kind: 'ok', text });
  };

  const toggleProduct = async (product: Product) => {
    const result = await setProductActiveAction(product.id, !product.active);
    await reload();
    setNotice(
      result.ok
        ? { kind: 'ok', text: `${product.name} ${product.active ? 'desactivado' : 'activado'}.` }
        : { kind: 'error', text: result.message },
    );
  };

  const toggleKit = async (kit: KitTemplate) => {
    const result = await setKitActiveAction(kit.id, !kit.active);
    await reload();
    setNotice(
      result.ok ? { kind: 'ok', text: `Kit ${kit.name} ${kit.active ? 'desactivado' : 'activado'}.` } : { kind: 'error', text: result.message },
    );
  };

  const switchTab = (next: 'products' | 'kits') => {
    setTab(next);
    setEditing(null);
    setQuery('');
    setPage(1);
  };

  const needle = searchText(query.trim());
  const visibleProducts = needle
    ? products.filter((p) => searchText(`${p.name} ${p.variants.map((v) => v.label).join(' ')}`).includes(needle))
    : products;
  const visibleKits = needle
    ? kits.filter((k) => searchText(`${k.name} ${k.size}`).includes(needle))
    : kits;
  const activeList = tab === 'products' ? visibleProducts : visibleKits;
  const totalPages = Math.max(1, Math.ceil(activeList.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedProducts = visibleProducts.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const pagedKits = sortKitsBySize(visibleKits).slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="ad-wrap">
      <div className="ad-head">
        <h1>Catálogo</h1>
        <div className="ad-chips" role="group" aria-label="Sección">
          <button type="button" className="ad-chip" aria-pressed={tab === 'products'} onClick={() => switchTab('products')}>
            Productos <span className="num">{products.length}</span>
          </button>
          <button type="button" className="ad-chip" aria-pressed={tab === 'kits'} onClick={() => switchTab('kits')}>
            Kits <span className="num">{kits.length}</span>
          </button>
        </div>
      </div>

      <Live notice={notice} />

      <div className="cat-layout" data-editing={editing ? 'true' : 'false'}>
        <div className="cat-list">
          <div className="cat-toolbar">
            <div className="ad-field cat-search">
              <label htmlFor="cat-query">Buscar {tab === 'products' ? 'productos' : 'kits'}</label>
              <input
                id="cat-query"
                className="ad-input"
                type="search"
                value={query}
                placeholder={tab === 'products' ? 'Nombre o variante…' : 'Nombre o tamaño…'}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
              />
            </div>
            <button type="button" className="ad-btn" data-kind="primary" onClick={() => setEditing({ kind: tab === 'products' ? 'product' : 'kit' })}>
              {tab === 'products' ? 'Nuevo producto' : 'Nuevo kit'}
            </button>
          </div>
          {needle && (tab === 'products' ? visibleProducts.length === 0 : visibleKits.length === 0) && (
            <p className="ad-empty">Sin resultados para “{query.trim()}”.</p>
          )}
          <div className="cat-cols" aria-hidden="true">
            <span />
            <span>{tab === 'products' ? 'Producto' : 'Kit'}</span>
            <span>{tab === 'products' ? 'Variantes' : 'Tamaño'}</span>
            <span>Precio</span>
            <span>{tab === 'products' ? 'Stock disponible' : 'Disponibilidad'}</span>
            <span>Estado</span>
            <span />
          </div>

          {tab === 'products' ? (
            <ul className="ad-list" aria-label="Productos">
              {pagedProducts.map((product) => (
                <li key={product.id} className="ad-card cat-row" data-selected={editing?.kind === 'product' && editing.id === product.id}>
                  <ProductThumb src={product.photo?.trim() || product.variants.find((v) => v.photo?.trim())?.photo?.trim() || null} />
                  <div className="cat-main">
                    <h3>
                      {product.name}
                      {product.example && (
                        <span className="ad-badge" data-tone="info">
                          Ejemplo
                        </span>
                      )}
                      {!product.active && <span className="ad-badge">Inactivo</span>}
                    </h3>
                    <p
                      className="meta"
                      title={`${product.variants.length} ${product.variants.length === 1 ? 'variante' : 'variantes'}${product.variants.length > 0 ? ` · ${formatARS(productPrice(product))}` : ''} · ${productAvailable(product)} disponibles`}
                    >
                      {product.variants.length} {product.variants.length === 1 ? 'variante' : 'variantes'}
                      {product.variants.length > 0 && ` · ${formatARS(productPrice(product))}`} · {productAvailable(product)} disponibles
                    </p>
                  </div>
                  <span className="cat-cell">
                    {product.variants.length} {product.variants.length === 1 ? 'variante' : 'variantes'}
                  </span>
                  <span className="cat-cell num">{product.variants.length > 0 ? formatARS(productPrice(product)) : '—'}</span>
                  <span className="cat-cell num">{productAvailable(product)} disponibles</span>
                  <span className="cat-cell">
                    <span className="ad-badge" data-tone={product.active ? 'ok' : undefined}>
                      {product.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </span>
                  <div className="cat-row-actions">
                    <button type="button" className="ad-btn" aria-label={`Editar ${product.name}`} onClick={() => setEditing({ kind: 'product', id: product.id })}>
                      Editar
                    </button>
                    <ActionMenu label={`Acciones para ${product.name}`}>
                      <button type="button" className="ad-btn ad-menu-danger" aria-label={`${product.active ? 'Desactivar' : 'Activar'} ${product.name}`} onClick={() => toggleProduct(product)}>
                        {product.active ? 'Desactivar' : 'Activar'}
                      </button>
                    </ActionMenu>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="ad-list" aria-label="Kits">
              {pagedKits.map((kit) => {
                const available = kitAvailability(kit, kitItems, products).available;
                const limitingItem = kitItems.find((i) => {
                  if (i.kitId !== kit.id) return false;
                  const p = products.find((x) => x.id === i.productId);
                  return !p || productAvailable(p) < i.quantity;
                });
                const limitingName = limitingItem ? (products.find((p) => p.id === limitingItem.productId)?.name ?? null) : null;
                const availabilityText = available ? 'Disponible hoy' : limitingName ? `Sin stock · falta ${limitingName}` : 'Sin stock hoy';
                return (
                  <li key={kit.id} className="ad-card cat-row" data-selected={editing?.kind === 'kit' && editing.id === kit.id}>
                    <ProductThumb src={kitPhoto(kit)} />
                    <div className="cat-main">
                      <h3>
                        {kit.name}
                        <span className="ad-badge" data-tone="info">
                          {kit.size}
                        </span>
                        {!kit.active && <span className="ad-badge">Inactivo</span>}
                      </h3>
                      <p className="meta" title={`${formatARS(kit.price)} · ${availabilityText}`}>
                        {formatARS(kit.price)} · {availabilityText}
                      </p>
                    </div>
                    <span className="cat-cell">{kit.size}</span>
                    <span className="cat-cell num">{formatARS(kit.price)}</span>
                    <span className="cat-cell">{availabilityText}</span>
                    <span className="cat-cell">
                      <span className="ad-badge" data-tone={kit.active ? 'ok' : undefined}>
                        {kit.active ? 'Activo' : 'Inactivo'}
                      </span>
                    </span>
                    <div className="cat-row-actions">
                      <button type="button" className="ad-btn" aria-label={`Editar kit ${kit.name}`} onClick={() => setEditing({ kind: 'kit', id: kit.id })}>
                        Editar
                      </button>
                      <ActionMenu label={`Acciones para el kit ${kit.name}`}>
                        <button type="button" className="ad-btn ad-menu-danger" aria-label={`${kit.active ? 'Desactivar' : 'Activar'} kit ${kit.name}`} onClick={() => toggleKit(kit)}>
                          {kit.active ? 'Desactivar' : 'Activar'}
                        </button>
                      </ActionMenu>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Pagination page={safePage} totalPages={totalPages} total={activeList.length} onPage={setPage} />
        </div>

        {editing?.kind === 'product' && (
          <ProductForm
            key={editing.id ?? 'new-product'}
            initial={editingProduct ? productToForm(editingProduct) : emptyProductForm()}
            existing={editingProduct}
            onCancel={() => setEditing(null)}
            onSave={async (values) => {
              const result = await saveProductAction(repo, values, editing.id, new Date().toISOString());
              if (result.ok) await done(`${values.name.trim()} guardado.`);
              return result;
            }}
          />
        )}
        {editing?.kind === 'kit' && (
          <KitForm
            key={editing.id ?? 'new-kit'}
            initial={editingKit ? kitToForm(editingKit, kitItems) : emptyKitForm()}
            existingName={editingKit?.name}
            products={products}
            onCancel={() => setEditing(null)}
            onSave={async (values) => {
              const result = await saveKitAction(repo, values, editing.id);
              if (result.ok) await done(`Kit ${values.name.trim()} guardado.`);
              return result;
            }}
          />
        )}
      </div>

      {user.role === 'superadmin' && (
        <section className="reset-box" aria-labelledby="reset-title">
          <h2 id="reset-title">Mantenimiento y datos de prueba</h2>
          <p>El mantenimiento pausa el catálogo y las compras. El restablecimiento borra catálogo, pedidos e historial, y mantiene esta cuenta y el mantenimiento activos.</p>
          <p>Antes de eliminar datos, exportá una copia de D1 si necesitás conservar el historial.</p>
          <button type="button" className="ad-btn" onClick={async () => {
            const enabled = !maintenance;
            try {
              await apiSend('/api/admin/maintenance', 'POST', { enabled });
              setMaintenance(enabled);
              setNotice({ kind: 'ok', text: enabled ? 'Mantenimiento activado.' : 'Mantenimiento desactivado.' });
            } catch {
              setNotice({ kind: 'error', text: 'No pudimos cambiar el mantenimiento.' });
            }
          }}>{maintenance ? 'Desactivar mantenimiento' : 'Activar mantenimiento'}</button>
          <button type="button" className="ad-btn" data-kind="danger" disabled={!maintenance} onClick={() => setConfirmReset(true)}>Restablecer datos de prueba</button>
        </section>
      )}

      <ConfirmDialog open={confirmReset} title="¿Restablecer los datos de prueba?" confirmLabel="Eliminar datos" onClose={() => setConfirmReset(false)} onConfirm={async () => {
        try {
          await apiSend('/api/admin/reset', 'POST', { password: resetPassword, confirmation });
          setConfirmReset(false);
          setResetPassword('');
          setConfirmation('');
          setEditing(null);
          await reload();
          setNotice({ kind: 'ok', text: 'Los datos de prueba fueron eliminados. El mantenimiento sigue activo.' });
        } catch {
          setNotice({ kind: 'error', text: 'No pudimos restablecer los datos. Verificá la contraseña y la confirmación.' });
        }
      }}>
        <p>Esta acción no se puede deshacer. Escribí tu contraseña y <strong>ELIMINAR DATOS</strong> para confirmar.</p>
        <label className="ad-field">Contraseña<input className="ad-input" type="password" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} /></label>
        <label className="ad-field">Confirmación<input className="ad-input" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
      </ConfirmDialog>
    </div>
  );
}

export default function CatalogPage() {
  return (
    <AdminGate>{(user) => <Content user={user} />}</AdminGate>
  );
}
