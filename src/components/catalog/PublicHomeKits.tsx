import { formatARS, kitRecipe, startingPriceBySize } from '../../domain';
import { CatalogStatus, PriceLabel, StateMessage, useCatalog } from './parts';
import './catalog.css';

interface SizeConfig {
  sticker: string;
  stickerVariant: 'lime' | 'yellow' | 'red' | 'ink';
  stickerTilt: number;
  tagline: string;
  description: string;
  highlight: boolean;
  cta: string;
}

const SIZE_CONFIG: Record<string, SizeConfig> = {
  Mini: { sticker: 'Ideal para agradecer', stickerVariant: 'yellow', stickerTilt: -2, tagline: 'Compacto y ágil', description: 'El detalle perfecto para dar las gracias, un mimo express o celebrar un momento cercano.', highlight: false, cta: 'Ver opciones Mini' },
  Medio: { sticker: 'El favorito', stickerVariant: 'lime', stickerTilt: 2, tagline: 'Equilibrio y variedad', description: 'La combinación más elegida: rutina de cuidado diario con una cuidada selección de productos.', highlight: true, cta: 'Ver opciones Medio' },
  Premium: { sticker: 'Para sorprender', stickerVariant: 'yellow', stickerTilt: -1.5, tagline: 'Abundante y exclusivo', description: 'Nuestra experiencia de cuidado personal más completa y curada, pensada para ocasiones memorables.', highlight: false, cta: 'Ver opciones Premium' },
};

const FALLBACK: SizeConfig = { sticker: 'Especial', stickerVariant: 'lime', stickerTilt: 0, tagline: 'Cuidado y sorpresa', description: 'Armado especial para regalar.', highlight: false, cta: 'Ver opciones' };

interface Props {
  /** `cards` is the three size cards; `cheapest` is the "desde $X" sticker in the hero. */
  part: 'cards' | 'cheapest';
}

export default function PublicHomeKits({ part }: Props) {
  const state = useCatalog();
  const activeKits = state.status === 'ready' ? state.catalog.kits.filter((kit) => kit.active) : [];

  if (part === 'cheapest') {
    if (state.status !== 'ready' || activeKits.length === 0) return null;
    const cheapest = Math.min(...activeKits.map((kit) => kit.price));
    return (
      <div className="pk">
        <span className="sticker-badge variant-lime hero-sticker" style={{ transform: 'rotate(10deg)' }}>
          <span>desde</span> {formatARS(cheapest)}
        </span>
      </div>
    );
  }

  if (state.status !== 'ready') return <div className="pk"><CatalogStatus state={state} /></div>;
  if (activeKits.length === 0) {
    return (
      <div className="pk">
        <StateMessage title="Todavía no hay kits armados" text="Estamos preparando los próximos. Mientras tanto podés armar el tuyo producto por producto." />
      </div>
    );
  }

  const { catalog } = state;
  const sizes = startingPriceBySize(catalog.kits, { activeOnly: true }).map((entry) => {
    const kit = catalog.kits.find((candidate) => candidate.active && candidate.size === entry.size);
    return { ...entry, products: kit ? kitRecipe(kit.id, catalog.kitItems, catalog.products).length : 0 };
  });

  return (
    <div className="pk">
      <div className="cards-grid">
        {sizes.map((s) => {
          const config = SIZE_CONFIG[s.size] ?? FALLBACK;
          return (
            <article key={s.size} className={`kit-card card-${s.size.toLowerCase()}${config.highlight ? ' is-featured' : ''}`}>
              <div className="card-header">
                <span className={`sticker-badge variant-${config.stickerVariant} card-sticker`} style={{ transform: `rotate(${config.stickerTilt}deg)` }}>
                  {config.sticker}
                </span>
                {config.highlight && <span className="highlight-chip">El más elegido</span>}
              </div>
              <div className="card-main">
                <h3 className="card-title">{s.size}</h3>
                <p className="card-tagline">{config.tagline}</p>
                <p className="card-desc">{config.description}</p>
              </div>
              <div className="card-details">
                <div className="card-products-badge">
                  <span className="sparkle-icon" aria-hidden="true">✦</span>
                  <span>
                    Desde <strong>{s.products} productos</strong> seleccionados
                  </span>
                </div>
                <div className="card-price-box">
                  <PriceLabel price={s.price} prefix="desde" size={config.highlight ? 'lg' : 'md'} variant={config.highlight ? 'lime' : 'ink'} />
                </div>
              </div>
              <div className="card-footer">
                <a href={`/kits#${s.size.toLowerCase()}`} className={`card-action-btn ${config.highlight ? 'btn btn-primary' : 'btn btn-card'}`}>
                  <span>{config.cta}</span>
                  <span aria-hidden="true">→</span>
                </a>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
