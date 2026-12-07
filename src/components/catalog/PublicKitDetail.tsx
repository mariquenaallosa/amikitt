import { useEffect } from 'react';
import { kitAvailability, kitPhoto } from '../../domain';
import type { KitTemplate } from '../../domain';
import { AvailabilityBadge, CatalogStatus, KitPhoto, PriceLabel, RecipeList, StateMessage, WaveDivider, recipeView, useCatalog } from './parts';
import type { PublicCatalog } from './parts';
import './catalog.css';

/** `/kits/<id>` → `<id>`; the Pages redirect serves the same page for every kit id. */
function kitIdFromPath(): string {
  const match = /^\/kits\/([^/]+)/.exec(window.location.pathname);
  return match ? decodeURIComponent(match[1]) : '';
}

function KitDetail({ kit, catalog }: { kit: KitTemplate; catalog: PublicCatalog }) {
  const { available } = kitAvailability(kit, catalog.kitItems, catalog.products);
  const { lines, hiddenCount } = recipeView(kit, catalog);

  useEffect(() => {
    const previous = document.title;
    document.title = `${kit.name} | Kits AmiKit`;
    return () => {
      document.title = previous;
    };
  }, [kit.name]);

  return (
    <div className="detail-surface" data-available={String(available)}>
      <WaveDivider />
      <div className="container page">
        <nav aria-label="Volver al catálogo" className="breadcrumb">
          <a className="back-link" href="/kits">
            <span aria-hidden="true">&larr;</span> Todos los kits
          </a>
        </nav>

        <div className="layout">
          <div className="photo-column">
            <div className="photo-stage">
              <div className="photo-wrapper">
                <KitPhoto src={kitPhoto(kit)} alt={`Kit ${kit.name}`} caption={kit.size} tilt={-2} eager sizes="(min-width: 48rem) 26rem, 80vw" />
                <span className="sold-out-sticker" aria-hidden="true">
                  Sin stock
                </span>
              </div>
            </div>
          </div>

          <div className="info-column">
            <div className="title-block">
              <span className="size-eyebrow">Tamaño {kit.size}</span>
              <h1>{kit.name}</h1>
            </div>

            <div className="meta-row">
              <PriceLabel price={kit.price} size="lg" />
              <AvailabilityBadge available={available} />
              {kit.season && <span className="season">{kit.season}</span>}
            </div>

            {kit.description && <p className="description">{kit.description}</p>}

            <section className="recipe-box" aria-labelledby="receta">
              <div className="recipe-head">
                <h2 id="receta">Qué lleva</h2>
                <span className="recipe-count">
                  {lines.length + hiddenCount} {lines.length + hiddenCount === 1 ? 'producto' : 'productos'}
                </span>
              </div>
              <RecipeList kit={kit} catalog={catalog} label={`Lista de productos del kit ${kit.name}`} />
              <div className="example-note">
                <span className="example-badge" aria-hidden="true">
                  Ejemplo
                </span>
                <p>Los productos mostrados son de referencia: el contenido final exacto lo confirmamos con vos por WhatsApp.</p>
              </div>
            </section>

            <p className="soldout-note">Este kit no tiene stock por ahora. Podés armar uno parecido con lo que sí hay.</p>

            <div className="actions">
              <a
                className="btn btn-primary"
                href={`/pedido?kit=${kit.id}`}
                aria-disabled={available ? undefined : 'true'}
                tabIndex={available ? undefined : -1}
                onClick={(event) => !available && event.preventDefault()}
              >
                Pedir este kit
              </a>
              <a className="btn btn-outline-editorial" href={`/armar?base=${kit.id}`}>
                Usar como base para armar el mío
              </a>
            </div>

            <p className="base-note">Si lo usás como base, el precio se recalcula como la suma de los productos que elijas.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PublicKitDetail() {
  const state = useCatalog();
  const kitId = kitIdFromPath();
  const kit = state.status === 'ready' ? state.catalog.kits.find((candidate) => candidate.id === kitId && candidate.active) : undefined;

  return (
    <div className="pk">
      {state.status !== 'ready' ? (
        <div className="container page">
          <CatalogStatus state={state} />
        </div>
      ) : kit ? (
        <KitDetail kit={kit} catalog={state.catalog} />
      ) : (
        <div className="container page">
          <StateMessage title="Ese kit ya no está" text="No encontramos el kit que elegiste. Mirá los kits disponibles o armá uno a tu gusto.">
            <div className="order-state-actions">
              <a className="btn btn-primary" href="/armar">
                Armá tu kit
              </a>
              <a className="btn btn-outline" href="/kits">
                Ver kits armados
              </a>
            </div>
          </StateMessage>
        </div>
      )}
    </div>
  );
}
