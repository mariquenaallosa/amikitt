import { formatARS, groupKitsBySize, kitAvailability, kitPhoto, startingPriceBySize } from '../../domain';
import type { KitTemplate } from '../../domain';
import { AvailabilityBadge, CatalogStatus, KitPhoto, PriceLabel, RecipeList, StateMessage, WaveDivider, useCatalog } from './parts';
import type { PublicCatalog } from './parts';
import PublicKitDetail from './PublicKitDetail';

function KitEntry({ kit, index, catalog }: { kit: KitTemplate; index: number; catalog: PublicCatalog }) {
  const { available } = kitAvailability(kit, catalog.kitItems, catalog.products);
  const tilt = index % 2 === 0 ? -2 : 1.5;
  return (
    <article className="entry" data-available={String(available)}>
      <div className="entry-photo">
        <a href={`/kits/${kit.id}`} tabIndex={-1} aria-hidden="true">
          <KitPhoto src={kitPhoto(kit)} alt={`Kit ${kit.name}`} tilt={tilt} sizes="(min-width: 48rem) 20rem, 60vw" />
        </a>
        <span className="sold-out-sticker" aria-hidden="true">
          Sin stock
        </span>
      </div>

      <div className="entry-body">
        <div className="entry-head">
          <h3>
            <a href={`/kits/${kit.id}`}>{kit.name}</a>
          </h3>
          {kit.season && <span className="season">{kit.season}</span>}
        </div>

        <div className="entry-meta">
          <PriceLabel price={kit.price} />
          <AvailabilityBadge available={available} />
        </div>

        <RecipeList kit={kit} catalog={catalog} label={`Contenido del kit ${kit.name}`} />

        <div className="entry-actions">
          <a
            className="btn btn-primary btn-order"
            href={`/pedido?kit=${kit.id}`}
            aria-disabled={available ? undefined : 'true'}
            tabIndex={available ? undefined : -1}
            onClick={(event) => !available && event.preventDefault()}
          >
            Pedir este kit
          </a>
          <a className="text-link" href={`/kits/${kit.id}`}>
            Ver kit
          </a>
        </div>
      </div>
    </article>
  );
}

const SIZE_DESCRIPTIONS: Record<string, { subtitle: string; hint: string }> = {
  Mini: { subtitle: 'El detalle perfecto para dar las gracias o un mimo rápido.', hint: '3 productos seleccionados' },
  Medio: { subtitle: 'Nuestra combinación más elegida: rutina completa de cuidado diario.', hint: '4 productos esenciales' },
  Premium: { subtitle: 'Experiencia completa de spa y cuidado personal para ocasiones memorables.', hint: '6 productos y accesorios exclusivos' },
};

function KitList({ catalog }: { catalog: PublicCatalog }) {
  const groups = groupKitsBySize(catalog.kits, { activeOnly: true });
  const startingPrices = new Map(startingPriceBySize(catalog.kits, { activeOnly: true }).map((s) => [s.size, s.price]));
  if (groups.length === 0) {
    return <StateMessage title="Todavía no hay kits armados" text="Estamos preparando los próximos. Mientras tanto podés armar el tuyo producto por producto.">
      <a className="btn btn-primary" href="/armar">Armá tu kit</a>
    </StateMessage>;
  }
  let index = 0;
  return (
    <>
      <nav aria-label="Navegación por tamaños" className="size-jump">
        {groups.map((g) => (
          <a key={g.size} href={`#${g.size.toLowerCase()}`} className="size-pill">
            <span className="size-pill-name">{g.size}</span>
            <span className="size-pill-price">desde {formatARS(startingPrices.get(g.size) ?? 0)}</span>
          </a>
        ))}
      </nav>
      <div className="catalog-groups">
        {groups.map((group) => (
          <section key={group.size} className={`size-group size-group-${group.size.toLowerCase()}`} id={group.size.toLowerCase()} aria-labelledby={`h-${group.size.toLowerCase()}`}>
            <div className="size-head">
              <div className="size-head-main">
                <div className="size-title-row">
                  <h2 id={`h-${group.size.toLowerCase()}`}>{group.size}</h2>
                  {SIZE_DESCRIPTIONS[group.size]?.hint && <span className="size-hint">{SIZE_DESCRIPTIONS[group.size].hint}</span>}
                </div>
                {SIZE_DESCRIPTIONS[group.size]?.subtitle && <p className="size-desc">{SIZE_DESCRIPTIONS[group.size].subtitle}</p>}
              </div>
              <div className="size-price-tag">
                <span className="size-price-prefix">desde</span>
                <span className="size-price-val num">{formatARS(startingPrices.get(group.size) ?? 0)}</span>
              </div>
            </div>
            <div className="size-list">
              {group.kits.map((kit) => (
                <KitEntry key={kit.id} kit={kit} index={index++} catalog={catalog} />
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
  return (
    <div className="pk">
      <div className="catalog-surface">
        <WaveDivider />
        <div className="container catalog-container">
          <header className="catalog-header">
            <span className="catalog-eyebrow">Catálogo de regalos</span>
            <h1>Kits armados</h1>
            <p className="catalog-subtitle">
              Elegí un tamaño y pedilo tal cual, o usalo como base para armar el tuyo. Cada kit muestra con total transparencia qué lleva y si hay stock hoy.
            </p>
          </header>
          {state.status === 'ready' ? <KitList catalog={state.catalog} /> : <CatalogStatus state={state} />}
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
