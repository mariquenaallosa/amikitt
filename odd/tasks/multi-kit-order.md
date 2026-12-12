# multi-kit-order — AmiKit (branch exp/taste-skill-home)

Objective: support repeated units and mixed predefined combos in one order, with a separate dedication per physical box.
Branch: exp/taste-skill-home · Worktree: /home/quena/Documentos/amikit-worktrees/taste-home · Checks: `npm run build`, `npm test`, `npm run typecheck`, browser-rendered `/kits` and `/pedido` assertions/screenshots.
Delivery: human-owned. No commits, no push.

## Specs

S1 (user, verbatim): "tengo otro tema, que pasa si quiero hacer un pedido de varios combos?"
S2 (user, verbatim): "ambos casos , porque por ahi quiero 3 mini y por ahi quiero 1 mini , un medio y un premium"
S3 (user, verbatim): "dedicatoria por cada caja"
S4 (user, verbatim): "si"
S5 (user, verbatim): "En mobile la idea es que se maneje el carrito como lo manejamos con los kits personalizados pero en que desktop tener el ícono de carrito de manera global"
S6 (user, verbatim): "el carrito puede ser una tab como la que usamo en veccino ?  de manera que al armar el kit personalizado o al sumar cajas se vea como un carrito ?"
S7 (user, verbatim): "Un solo pedido mixto" (selected scope: predefined boxes + one custom box in a single order)

Requirements:
- One order can contain repeated units of the same predefined combo and different predefined combos.
- Each physical box is an individual line with its kit snapshot and its own optional dedication.
- One shared customer name, fulfillment/address, payment method and WhatsApp handoff for the order.
- Server recalculates kit snapshots, fixed combo prices, aggregated product quantities and stock reservations atomically; client totals are never trusted.
- Existing single-kit and custom-box orders remain compatible.
- Catalog cards keep photo, contents and exact price visible; adding a box must not reintroduce detail-route links.
- Confirmation and WhatsApp show boxes with dedications plus aggregated products and total.
- Admin order detail shows each box and dedication.
- No real order is submitted during verification.
- Unified cart tab/drawer: desktop global header cart icon opens it on every page; mobile uses the custom-builder pattern (fixed bottom bar that expands upward) on catalog/builder flows.
- The drawer shows predefined boxes (dedication per box) and the personalized box (product/variant lines). When both are present, checkout is one mixed order.
- Mixed order: predefined fixed prices + custom product sum, aggregated stock reservation in one transaction, per-box dedications for predefined boxes and a separate dedication for the custom box.
- Existing single-kit, multi-kit and custom-only orders remain compatible.

## Tasks

- T1 domain/API contract — inline, complete — specs S1-S4; RED/GREEN unit tests for repeated/mixed kits, aggregated stock, inactive/unknown kits, overlong dedications and spoofed client quantities; independent verifier met S1-S4 with no blockers.
- T2 persistence — inline, complete — migration `0003_order_kit_boxes.sql`, snapshot write/read in `functions/_lib/db/orders.ts`; worker tests round-trip boxes, dedications and reservations.
- T3 catalog cart + checkout UI — inline, complete — `Agregar al pedido`, persistent cart, `Ver pedido (n)`, per-box dedication fields/remove/add-another-kit in checkout; browser-rendered catalog assertion and desktop/mobile screenshots read.
- T4 confirmation/WhatsApp/admin projections — inline, complete — grouped boxes with dedications in summary/confirmation, WhatsApp and admin detail; legacy single-kit/custom rendering preserved.
- T5 closeout — inline, complete — build, unit/worker/E2E suites, typecheck, diff check, independent verification, scratch cleanup and Engram mirror; no commit (user constraint).
- T6 unified cart tab + mixed order — inline, complete — specs S5-S7; RED/GREEN at domain/cart/orderFlow/worker/API/model/WhatsApp/browser/E2E levels; independent verifier found one allocation blocker, fixed and rechecked resolved; evidence in L11.

## Log

L1 (user, verbatim): "tengo otro tema, que pasa si quiero hacer un pedido de varios combos?"
L2 (user, verbatim): "ambos casos , porque por ahi quiero 3 mini y por ahi quiero 1 mini , un medio y un premium"
L3 (user, verbatim): "dedicatoria por cada caja"
L4 (user, verbatim): "si"
L5 evidence (read-only diagnosis): `OrderSource` accepts one kit or custom; `summaryFromKit` uses one fixed price; `buildOrderDraft` derives one kit template. A mixed/repeated predefined-combo order therefore needs a new multi-kit source and grouped box snapshots.
Constraints: no installs; UI copy es-AR; no commits/pushes; do not submit a real order during verification.
L6 final evidence: RED first at domain/cart/worker/API/model/WhatsApp/browser-catalog levels, then GREEN. `npm test` passed 295 unit + 161 worker; `npm run test:e2e` passed 13/13 including repeated+mixed kits with per-box dedications and confirmation total; `npm run build` built 11 routes; `npm run typecheck` returned 0 errors/0 warnings/14 hints; `git diff --check` passed. Independent verifier (gentle-ai-verify) returned S1-S4 met with no blockers; its durable probe for inactive kits, >160 dedications and spoofed client quantities was added to `src/domain/orders.test.ts` and passes. Production D1 migration application was not exercised remotely. No commits or pushes.
L7 Native assessment returned `unassessable` because untracked inventory requires a canonical declaration; no review lifecycle was started and no approval was inferred.
L8 Cart visibility follow-up (user: "estoy agregando pero no veo el carrito"): reproduced that `Ver pedido` existed above the viewport (top -89px at scrollY 1183) while the cart was saved correctly. Replaced the catalog-header link with a fixed bottom cart bar showing count and total (`Ver pedido (2) · $30.000`, top 836px in a 900px viewport); E2E now asserts the cart link is inside the viewport after adding. The hung duplicate 4413 preview processes were replaced with one clean `wrangler pages dev` instance serving the rebuilt `dist`.
L9 Summary/cart-pattern follow-up (user verbatim): "el detalle del pedido cuando son varias cajas se ve horrible" and "En mobile la idea es que se maneje el carrito como lo manejamos con los kits personalizados pero en que desktop tener el ícono de carrito de manera global". Multi-box summary is now compact rows (no nested cards or fixed-price note), aggregated products are under a closed `Productos en total` disclosure, and checkout hides duplicated dedications in the summary because each box field is editable there (confirmation still shows them). Mobile catalog uses the custom-builder pattern: fixed bottom bar with count/total, upward expandable drawer with boxes/remove/clear and `Continuar con el pedido`. Desktop shows a global sticky-header cart icon with live count badge. Final check: `npm test` 295+161, E2E 13/13, build 11 routes, typecheck 0/0/14 hints, diff check clean; desktop/mobile screenshots read.
L8 Cart visibility follow-up (user: "estoy agregando pero no veo el carrito"): reproduced that `Ver pedido` existed above the viewport (top -89px at scrollY 1183) while the cart was saved correctly. Replaced the catalog-header link with a fixed bottom cart bar showing count and total (`Ver pedido (2) · $30.000`, top 836px in a 900px viewport); E2E now asserts the cart link is inside the viewport after adding. The hung duplicate 4413 preview processes were replaced with one clean `wrangler pages dev` instance serving the rebuilt `dist`.
L10 (user verbatim): "el carrito puede ser una tab como la que usamo en veccino ?  de manera que al armar el kit personalizado o al sumar cajas se vea como un carrito ?" Scope selected verbatim: "Un solo pedido mixto". Reopened T6; no Vecino project was found in the workspace, so the agreed pattern is the existing builder-style drawer adapted as a global cart tab.

L11 T6 final evidence: mixed source {type:'mixed', boxes, lines(custom only), dedication} totals predefined fixed prices + custom sum, persists kitBoxes + custom_total (migrations 0003+0004), reserves consolidated stock atomically, and keeps legacy kit/kits/custom compatible. Stock is validated at add time (catalog disable + CartTab stepper guard) against recipes + personalized lines combined. CartTab: desktop sticky-header icon with badge opens right drawer; mobile `/kits` bottom bar expands upward (builder pattern) with boxes/dedications/remove/clear, personalized steppers, stock warning and mixed CTA. Checkout summary shows predefined kits as single items and expands only the personalized box products. Verification: `npm test` 304 unit + 163 worker, E2E 14/14, build 11 routes, typecheck 0 errors/0 warnings/14 hints, diff check clean. Independent verifier initially found a same-variant over-allocation blocker; allocation now reserves customer variants first against a shared remaining pool, durable regression tests added, and limited recheck returned resolved with no blockers. Native assess returned `unassessable` (untracked inventory); no review lifecycle started. Production migrations 0003+0004 not applied remotely. No commits or pushes.
L12 Purchase-flow simplification (user: "Revisar el flujo qeu tenemos actual de compra y ver si hay que unificarlo o ajustarlo para que sea sencillo para el ussuario hacer el pedidod"; approved: "Sí, aplicar ajustes (Recommended)"). Audit found the builder CTA always entered as custom-only (silently excluding predefined boxes in the cart) and plain `/pedido` with only a custom draft landing on the empty state. Fixes: checkout source resolution is now inferred from both stores (boxes+draft=mixed, boxes=kits, draft=custom; legacy `?kit=` still wins), builder CTA links to plain `/pedido`, required fields (name/delivery/payment) render before optional dedications, duplicated submit total removed, and mobile submit is a fixed bottom bar. Verified: store E2E 3/3, build 11 routes, typecheck 0/0/14 hints, diff check clean; mobile field order readback f-name -> fulfillment -> payment -> dedications and sticky submit visible in screenshots.
