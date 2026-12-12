import { useCallback, useEffect, useState } from 'react';
import { addKitBox, getCartBoxes } from '../../data/cart';
import { getDraft } from '../../data/draft';
import { browserStorage } from '../../data/repository';
import { aggregateLines, canAddKitBox, groupKitsBySize, kitAvailability, kitPhoto } from '../../domain';
import type { CustomKitLine } from '../../domain';
import type { KitTemplate } from '../../domain';
import { AvailabilityBadge, CatalogStatus, KitPhoto, PriceLabel, RecipeList, StateMessage, WaveDivider, useCatalog } from './parts';
import type { PublicCatalog } from './parts';
import PublicKitDetail from './PublicKitDetail';

function KitEntry({ kit, catalog, onAdd, canAdd }: { kit: KitTemplate; catalog: PublicCatalog; onAdd: (kitId: string) => void; canAdd: boolean }) {
  const { available } = kitAvailability(kit, catalog.kitItems, catalog.products);
  const addDisabled = !available || !canAdd;
  const tilt = 0;
  return (
    <article className="entry" data-available={String(available)}>
      <div className="entry-photo">
        <KitPhoto src={kitPhoto(kit)} alt={`Kit ${kit.name}`} tilt={tilt} sizes="(min-width: 48rem) 20rem, 60vw" />
        <span className="sold-out-sticker" aria-hidden="true">
          Sin stock
        </span>
      </div>

      <div className="entry-body">
        <div className="entry-head">
          <h3>{kit.name}</h3>
          {kit.season && <span className="season">{kit.season}</span>}
          <span className="entry-head-right">
            <PriceLabel price={kit.price} />
            <AvailabilityBadge available={available} />
          </span>
        </div>

        <RecipeList kit={kit} catalog={catalog} label={`Contenido del kit ${kit.name}`} />

        <div className="entry-actions">
          <button
            type="button"
            className="btn btn-primary btn-order"
            disabled={addDisabled}
            onClick={() => onAdd(kit.id)}
          >
            {!available ? 'Sin stock' : !canAdd ? 'Sin stock suficiente' : 'Agregar al pedido'}
          </button>
        </div>
      </div>
    </article>
  );
}

const SIZE_DESCRIPTIONS: Record<string, { subtitle: string }> = {
  Mini: { subtitle: 'El detalle perfecto para dar las gracias o un mimo rápido.' },
  Medio: { subtitle: 'Nuestra combinación más elegida: rutina completa de cuidado diario.' },
  Premium: { subtitle: 'Experiencia completa de spa y cuidado personal para ocasiones memorables.' },
};

function KitList({ catalog, onAdd, canAddFor }: { catalog: PublicCatalog; onAdd: (kitId: string) => void; canAddFor: (kitId: string) => boolean }) {
  const groups = groupKitsBySize(catalog.kits, { activeOnly: true });
  if (groups.length === 0) {
    return <StateMessage title="Todavía no hay kits armados" text="Estamos preparando los próximos. Mientras tanto podés armar el tuyo producto por producto.">
      <a className="btn btn-primary" href="/armar">Armá tu kit</a>
    </StateMessage>;
  }
  return (
    <>
      <nav aria-label="Navegación por tamaños" className="size-jump">
        {groups.map((g) => (
          <a key={g.size} href={`#${g.size.toLowerCase()}`} className="size-pill">
            <span className="size-pill-name">{g.size}</span>
          </a>
        ))}
      </nav>
      <div className="catalog-groups">
        {groups.map((group) => (
          <section key={group.size} className={`size-group size-group-${group.size.toLowerCase()}`} id={group.size.toLowerCase()} aria-labelledby={`h-${group.size.toLowerCase()}`}>
            <div className="size-head">
              <h2 id={`h-${group.size.toLowerCase()}`}>{group.size}</h2>
              {SIZE_DESCRIPTIONS[group.size]?.subtitle && <p className="size-desc">{SIZE_DESCRIPTIONS[group.size].subtitle}</p>}
            </div>
            <div className="size-list">
              {group.kits.map((kit) => (
                <KitEntry key={kit.id} kit={kit} catalog={catalog} onAdd={onAdd} canAdd={canAddFor(kit.id)} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

/** `/kits` lists the catalog; `/kits/<id>` (served by the Pages redirect) shows one kit. */
export default function PublicKits() {
  const isDetail = typeof window !== 'undefined' && /^\/kits\/[^/]+/.test(window.location.pathname);
  if (isDetail) return <PublicKitDetail />;
  return <KitCatalog />;
}

function KitCatalog() {
  const state = useCatalog();
  const [cartBoxes, setCartBoxes] = useState(() => getCartBoxes(browserStorage()));
  const [customLines, setCustomLines] = useState<CustomKitLine[]>(() => aggregateLines(getDraft(browserStorage())?.lines ?? []));

  const syncStock = useCallback(() => {
    setCartBoxes(getCartBoxes(browserStorage()));
    setCustomLines(aggregateLines(getDraft(browserStorage())?.lines ?? []));
  }, []);

  useEffect(() => {
    syncStock();
    window.addEventListener('amikit:cart-changed', syncStock);
    window.addEventListener('amikit:draft-changed', syncStock);
    window.addEventListener('storage', syncStock);
    return () => {
      window.removeEventListener('amikit:cart-changed', syncStock);
      window.removeEventListener('amikit:draft-changed', syncStock);
      window.removeEventListener('storage', syncStock);
    };
  }, [syncStock]);

  const addToCart = (kitId: string) => {
    addKitBox(browserStorage(), kitId);
    syncStock();
  };
  const canAddFor = (kitId: string) => {
    if (state.status !== 'ready') return false;
    return canAddKitBox(kitId, { boxes: cartBoxes, kitItems: state.catalog.kitItems, customLines, products: state.catalog.products });
  };
  return (
    <div className="pk">
      <div className="catalog-surface">
        <WaveDivider />
        <div className="container catalog-container">
          <header className="catalog-header">
            <span className="catalog-eyebrow">Catálogo de regalos</span>
            <p className="catalog-subtitle">
              Elegí un tamaño y pedilo tal cual, o usalo como base para armar el tuyo. Cada kit muestra con total transparencia qué lleva y si hay stock hoy.
            </p>
          </header>
          {state.status === 'ready' ? <KitList catalog={state.catalog} onAdd={addToCart} canAddFor={canAddFor} /> : <CatalogStatus state={state} />}
          <aside className="catalog-footnote" aria-label="Información sobre los kits">
            <div className="footnote-card">
              <div className="footnote-badge" aria-hidden="true">
                <span>Nota</span>
              </div>
              <div className="footnote-copy">
                <p>
                  <strong>Sobre las fotos y productos:</strong> Las fotos son de armados anteriores: lo que vale es la lista de cada kit. El contenido final lo confirmamos con vos por WhatsApp.
                </p>
                <p className="footnote-secondary">Entregamos únicamente en Posadas, Misiones. Precios expresados en pesos argentinos (ARS).</p>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
