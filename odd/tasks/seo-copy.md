# seo-copy — AmiKit (branch exp/taste-skill-home)

Objective: cut repeated copy and make the site indexable. Two independent units: copy (T1) and technical SEO (T2).
Branch: exp/taste-skill-home · Worktree: /home/quena/Documentos/amikit-worktrees/taste-home · Checks: `npm run build`, `npm test`, `npm run typecheck`, copy-lint and design consistency.
Delivery: human-owned. No commits, no push.

## Specs

S1 (user, verbatim): "podemos reveer el contenido de la web en general apra no ser tan repetitivo y que esté bien de SEO ?"

S2 (user, verbatim): "lanza uno para el copy y otro para el tecnico , se peude ?"

S3 Home copy — one job per section. Remove the repetition of the same model (elegís → WhatsApp → entregamos):
- Delete the whole "Entrega y pago" section (`<section class="facts container">`, h2 `id="entrega"`, the 3 fact cards) and its now-dead CSS.
- Replace it with one line under the steps: "Entrega en Posadas, pago por transferencia o efectivo." (no second "por WhatsApp" sentence).
- Closing section: keep the h2 "Armemos tu próximo regalo" but replace the sentence that repeats the hero ("Elegí un kit armado o creá una combinación propia en minutos") with a new reason: "Contanos para quién es y te armamos una opción en el día." Keep the two CTAs.
- Footer: one line, no repeated pitch: "Kits de cuidado personal, hechos en Posadas. Entregamos en mano." Keep the nav links and Instagram.
- Keep the H1 "Kits de cuidado personal listos para regalar en Posadas" (it carries keyword + place).
- Invariants: keep `:global(.cards-grid) { grid-template-columns: repeat(3, minmax(0, 1fr)) }`, keep `.hero-photo` `aspect-ratio: 3/4` + `max-width: calc(62svh * 0.75)`, keep the hero without the "desde $X" sticker. All `h3` on the page must use one single size: `var(--text-xl)` (set `.step-content h3` and any remaining h3 rules to it; the gate rejects 3 different h3 sizes).

S4 /kits must ship indexable HTML (today 20 words, H1 only after hydration):
- Add a static, semantic intro section in `src/pages/kits/index.astro`: `<h1>3 kits armados en Posadas: Mini, Medio y Premium</h1>` + one paragraph + three static size summaries (Mini / Medio / Premium), each with one line on "para quién es" and one on "qué trae" (generic text; no prices, no stock — those stay in React). Include one real product photo and one CTA to `/armar`; keep the summaries as text, not decorative cards.
- The island currently renders its own `<h1>Kits armados</h1>` (`PublicKits.tsx:124`). Remove that `<h1>` (keep the eyebrow and subtitle) so the page has exactly one H1 after hydration. Preserve the visual size/weight of the removed title by giving the static H1 the same typography (`.pk h1` uses `font-size: var(--text-2xl); font-weight: 800; color: var(--ink-deep); line-height: 1.08`).
- Size navigation and group headings show repeated `desde` prices and aggregate product-count hints. Remove those size-level price/count indicators from the navigation pills and group header; keep the individual kit-card prices and product lists unchanged.
- Remove card navigation to the individual detail route from the photo, kit name, and `Ver kit` action; retain the card contents, price, and `Pedir este kit` action.

S5 /armar must ship an H1 and a short intro in HTML:
- Add static `<h1>Armá tu kit producto por producto</h1>` + 3 short rules: "Stock real: te confirmamos qué hay antes de armar", "Total a la vista mientras sumás", "Dedicatoria y entrega coordinadas por WhatsApp".
- `Builder.tsx:222` renders `<h1>Armá tu kit</h1>` after hydration: demote it to `<h2>` (or remove it) and keep its look (check the CSS that targets it in `builder.css`; do not change sizes).

S6 /terminos is legal only: remove the commercial pitch sentence "AmiKit arma y vende kits de cuidado personal listos para regalar en Posadas, Misiones." Replace with "AmiKit vende kits de cuidado personal en Posadas, Misiones." Keep every legal section and the price/stock/delivery clauses.

S7 Metadata (exact strings, replace the current ones):
| page | title | description |
|---|---|---|
| / | AmiKit \| Kits de cuidado personal en Posadas | Kits armados en Posadas: tres tamaños, productos reales y entrega en mano. Elegí uno o armá el tuyo. |
| /kits | Kits armados en Posadas: Mini, Medio y Premium \| AmiKit | Compará qué trae cada tamaño y para quién es. Entrega en Posadas y pedido por WhatsApp. |
| /armar | Armá tu kit producto por producto \| AmiKit | Elegí productos, mirá el total mientras sumás y confirmá por WhatsApp. Stock real, entrega en Posadas. |
| /pedido | Tu pedido \| AmiKit | Revisá tu kit, completá tus datos y enviá el pedido por WhatsApp. |
| /pedido/confirmado | Pedido recibido \| AmiKit | Tu pedido quedó registrado. Enviá el mensaje por WhatsApp y lo confirmamos. |
| /terminos | Términos y condiciones \| AmiKit | Precios, entrega en Posadas, pago, cancelaciones y datos personales. |

S8 Technical SEO (T2):
- `astro.config.mjs`: add `site: 'https://amikit.pages.dev'` (ASSUMPTION: no domain exists in the repo; flag it in the report).
- `src/layouts/Base.astro`: `rel=canonical` from `Astro.site` + `Astro.url.pathname`; `og:title`, `og:description`, `og:url`, `og:type=website`, `og:site_name=AmiKit`, `og:locale=es_AR`, `og:image` (absolute URL of `/img/kit-box-heart-window-citrus-masks.jpg`), `twitter:card=summary_large_image`; `noindex, nofollow` when the path starts with `/pedido` or `/admin`.
- `public/robots.txt`: allow all (including noindex pages so crawlers can read their meta tags); include `Sitemap: https://amikit.pages.dev/sitemap.xml`.
- `src/pages/sitemap.xml.ts`: static endpoint with the 4 public URLs that exist, absolute, no `/pedido*` and no `/admin*`.

S9 (user, verbatim): "podemos mejorar esa página ? con taste"
- Scope: improve the public checkout `/pedido` only (not `/admin/pedidos`), keeping kit selection, validation, order submission, payment/fulfillment choices and WhatsApp handoff unchanged.
- Active checkout H1: "Completá tu pedido"; lead: "Revisá el resumen, elegí entrega y pago, y enviá el pedido por WhatsApp."
- Remove repeated fulfillment guidance from the form while preserving choice-specific details. Keep the summary notice "El envío no está incluido." and payment helper "No se paga en el sitio. El pago se coordina por WhatsApp al confirmar el pedido."
- Keep the order summary prominent on desktop and before the form on mobile; do not send a real order during verification.

## Tasks

- T1 copy — delegated (worker) with parent inline L7/L10-L11 follow-ups, complete — surfaces: `src/pages/index.astro`, `src/pages/kits/index.astro`, `src/pages/armar.astro`, `src/pages/terminos.astro`, `src/pages/pedido/index.astro`, `src/pages/pedido/confirmado.astro`, `src/components/catalog/PublicKits.tsx`, `src/components/builder/Builder.tsx`, `src/components/catalog/catalog.css`, `src/components/builder/builder.css`, `src/components/ui/BrandFooter.astro` — specs S3-S7; `Risk: none`; no commit (user constraint); RED/GREEN rendered-page assertions and suite evidence in L8/L12.
- T2 seo — delegated (worker), partial pending production-domain confirmation — surfaces: `src/layouts/Base.astro`, `astro.config.mjs`, `public/robots.txt`, `src/pages/sitemap.xml.ts` — spec S8; `Risk: none`; RED: robots assertion found `/pedido/` and `/admin/` blocked before correction; GREEN: built-output check verified crawlable noindex pages and a valid sitemap (L6). No commit (user constraint); `https://amikit.pages.dev` remains an assumption and native review assessment was unassessable due to untracked inventory.
- T3 checkout refinement — inline (parent), complete — surfaces: `src/components/order/OrderPage.tsx`, `src/components/order/OrderSummary.tsx` — spec S9; `Risk: none`; no commit (user constraint); RED/GREEN rendered-page assertions, build, suite, typecheck and screenshots in L15.

## Log

L1 (user, verbatim): "podemos reveer el contenido de la web en general apra no ser tan repetitivo y que esté bien de SEO ?"
L2 (user, verbatim): "lanza uno para el copy y otro para el tecnico , se peude ?"
L3 evidence (gate reports4, before copy/SEO): home 97F/68W, kits 32F/25W, armar 46F/35W. Fixed by parent: grid overflow (off-viewport 3→0, cut-text 2→0), stock contrast (armar text-contrast 11→7), focus (parent adds `!important` halo because `.btn-primary` own box-shadow wins the cascade). Remaining then: muted #6f79a8 4.04:1 (out of scope); `/kits` catalog data remains client-only but the new static summary is crawlable.
Constraints: no installs or commits; delegated workers do not build, while the parent ran `npm run build` for verification. Do not touch wrangler configs or `dist/`; UI copy stays es-AR. Parent-owned focus fixes are in `src/styles/global.css` and `src/styles/tokens.css`.
L4 verification discovery: Google Search Central says a page must not be blocked by robots.txt for Googlebot to see its `noindex` meta tag (https://developers.google.com/search/docs/crawling-indexing/block-indexing). The initial robots file disallowed both `/pedido/` and `/admin/`, even though both layouts emit `noindex`; changed robots to allow crawling and rely on the meta directive. The sitemap contains 4 public routes, not 6.
L5 copy/visual refinement: the first quick consistency run showed the new `/kits` HTML intro created a text-only section, three text-only cards, no hero action, duplicate heading levels, and a non-semantic wrapper. Reworked it as a semantic hero with a real kit photo, a unique `/armar` CTA, a plain `dl` summary, explicit count and Posadas for local relevance, and a balanced two-column split. Remaining `/kits` heading-scale findings are present in reports4 before this change.
L6 final evidence: `npm run build` built 11 routes; `npm test` passed 286 unit + 159 worker tests; `npm run typecheck` returned 0 errors, 0 warnings, 14 hints; `git diff --check` passed. `copy-lint` on six public HTML pages had no findings except an INFO rhythm note on `/terminos`. Built-output readback verified exact title/H1, one H1 and absolute canonical on six routes, noindex on `/pedido*` and all five `/admin*` routes, crawlable noindex pages in robots, and valid sitemap XML with the 4 public routes. Quick visual consistency ran on all six public pages at 1440/1024/820/768/390; no `focus-visible` failures remain. Existing findings remain (including `/kits` catalog heading-scale, 320px `/armar` progress overflow and other project-wide rhythm/container checks); quick mode skipped scroll-linked/reveal, hover-spill/move, hidden-visual, loop-pause, forms and reduced-motion checks. `gentle-ai review assess --cwd ... --agent opencode --json` returned `unassessable` because the worktree has untracked paths (including pre-existing `node_modules` and the two intended new SEO files); per native contract, no review transition was inferred or started. No commits or pushes.
L7 (user, verbatim): "lkos desde y cantidad de productos es muy confuso  y si lo sacamos ?" Accepted follow-up design: remove the repeated size-level `desde` and aggregate count indicators from size navigation and group headers, while preserving each individual kit card's exact price and product list. Reopened T1 only.
L8 T1 RED/GREEN: `consistency.mjs` captured `/kits` after hydration; the RED assertion found both `desde $...` labels and aggregate product-count hints. After removing the size-level labels, the same assertion passed while confirming an individual kit card still showed `$15.000` and "Pedir este kit". 1440px and 390px screenshots read back; quick consistency had 17F/7W at 1440 and 5F/5W at 390 (remaining findings are existing catalog/design checks). Final `npm run build` built 11 routes, `npm test` passed 286 + 159 tests, `npm run typecheck` returned 0 errors/0 warnings/14 hints, and `git diff --check` passed.
L9 Native assessment after L7 again returned `unassessable`: the current untracked inventory was not declared. No review transition was inferred or started; no commit or push.
L10 (user, verbatim): "las cards ya tienen la foto y lo que contiene para mi no es necesario el ver kit"
L11 (user selection, exact): "Quitar todos (Recommended)". Accepted design removes the photo/title/detail links from each catalog card and keeps only `Pedir este kit` as the card action.
L12 T1 RED/GREEN: browser-rendered `/kits` HTML showed six `/kits/<id>` detail links and six `Ver kit` actions before the change. After removing all three card link targets, the same assertion passed: no detail links or `Ver kit`, with six `Pedir este kit` actions retained. 1440px and 390px screenshots read back. `npm run build` built 11 routes; `npm test` passed 286 + 159; `npm run typecheck` returned 0 errors/0 warnings/14 hints; `git diff --check` passed. Quick consistency remains open: 18F/7W at 1440 and 5F/5W at 390; remaining `/kits` design findings include a screen-level `button-styles` check involving the size-nav pills and “Foto próximamente” labels, visually inspected and left outside this change.
L13 Current native assessment again returned `unassessable` because untracked inventory needs a canonical declaration; no review lifecycle was started. Direct `/kits/<id>` paths remain broken if entered manually; all in-card detail links have been removed per the user-approved design.
L14 (user, verbatim): "podemos mejorar esa página ? con taste". User approved the bounded checkout design with "Sí, aplicar diseño". T3 limits changes to `/pedido` presentation/copy; no order submission or workflow change is authorized.
L15 T3 RED/GREEN: rendered checkout with `?kit=mini-1` originally had the generic H1, repeated delivery/shipping copy, and the long payment note. After the change it shows the approved H1/lead, one short summary shipping note, choice-specific delivery details, and the final payment helper "El pago se coordina por WhatsApp al confirmar el pedido; no se paga en el sitio."; empty `/pedido` state still works. Build built 11 routes; `npm test` passed 286 + 159; typecheck 0 errors/0 warnings/14 hints; `git diff --check` passed; desktop/mobile screenshots were read. Final `copy-lint` on the active checkout returned no findings; quick consistency remains open at 23F/8W (1440) and 1F/5W (390), including form-flow checks skipped in quick mode. No order was submitted.
L16 Native assessment after T3 again returned `unassessable` because untracked inventory requires a canonical declaration; no review lifecycle was started. No commits or pushes.
