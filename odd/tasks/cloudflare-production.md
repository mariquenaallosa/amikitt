# cloudflare-production

## Objective

Move AmiKit from browser-local demo persistence to a production Cloudflare system while preserving the existing Astro/React UI, domain behavior, and responsive administration experience.

## Problem and rationale

Shared inventory, private administration, atomic reservations, and operational recovery cannot be provided by `LocalStorageRepository`, static seed rendering, or a client-visible demo PIN. The approved design uses Cloudflare Pages Functions for server authority, D1 for shared transactional state, R2 for validated image objects, username sessions for four individual accounts, and cron expiration for abandoned reservations.

**Specification:** `docs/superpowers/specs/2026-12-03-cloudflare-production-design.md`  
**Implementation plan:** `docs/superpowers/plans/2026-12-04-cloudflare-production.md`  
**Branch:** `feat/cloudflare-production`  
**Feature identity:** `cloudflare-production`

## Authorized scope

- Local implementation across `src/`, `functions/`, `workers/`, `migrations/`, `tests/`, `e2e/`, `scripts/`, configuration, and operational documentation.
- Dynamic public catalog, R2 uploads, one superadmin plus three admin accounts, product/kit lifecycle, selected and optional variant allocation, atomic order snapshots/reservations/idempotency, admin transitions/reassignment, 24-hour expiration, maintenance mode, and superadmin-only reset.
- Removal of demo fallbacks and client secrets, verification, backup/restore guidance, deployment guidance, and a clean production catalog.
- No localStorage demo catalog/order migration and no public order tracking.
- No production deployment or remote Cloudflare mutation without a separate explicit authorization.

## Constraints and decisions

- Cloudflare Pages + Pages Functions + D1 + R2; fixed target of US$0/month at expected low volume.
- Server decides prices, permissions, availability, stock, and order state. The browser is never authoritative.
- Stock and order writes use D1 `batch()` and SQLite triggers; no JavaScript read-modify-write for stock.
- Passwords use HMAC-SHA256 with a per-user random salt and a Worker secret pepper. `password_scheme` is versioned for a future Argon2id/PBKDF2 migration.
- Existing `Variant` price is removed. One product has one price; flavor/color/scent variants share it. Different sizes/presentations are separate products.
- Custom product lines require a customer-selected variant. Kit lines may omit a variant and the server allocates among available variants.
- Orders reserve stock at creation and expire after 24 hours. Cancel/expire releases reservations; deliver decrements physical and reserved stock.
- Products with order, reservation, movement, or active-kit history are deactivated, not deleted. Physical deletion is allowed only when no history exists.
- Reset requires maintenance mode, superadmin reauthentication, and the exact phrase `ELIMINAR DATOS`. It preserves the current superadmin, current session, `maintenance_events`, `r2_cleanup_queue`, and `app_state`; maintenance remains on after reset.
- Public catalog and checkout return explicit errors while maintenance is on. No silent fallback to seeds or memory.
- Dynamic kit detail uses a client-rendered `/kits/<id>` route plus `public/_redirects`; no Astro SSR adapter is required.
- Cron expiration runs in a separate Worker that calls `POST /api/internal/expire` with a shared `CRON_SECRET`; D1 remains bound only to Pages.
- No custom domain will be used. The site stays on `amikit.pages.dev`; public images stay on the existing `/api/images/<key>` Pages Function with the R2 bucket private. Do not add an R2 custom domain or Cloudflare Images URL transformations, which require a zone. Each image request consumes the shared Workers free quota, so keep `Cache-Control: public, max-age=31536000, immutable`, use immutable keys, and optimize images in the admin browser before upload instead of adding a runtime image-optimization Function.
- Image upload policy: maximum 1 MiB, JPEG and WebP only; PNG is rejected. Variant images are optional: when a variant has a photo, the selected variant shows it; otherwise the product photo is the fallback. The browser resizes to at most 2000 px on the longest side before upload; the server enforces the 1 MiB cap and real magic bytes. One image per product/variant/kit is supported. A per-admin upload rate limit remains pending hardening.

## TDD and verification

- **TDD mode:** on for this feature, as specified by the approved implementation plan.
- **Unit runner:** `npm test` (`vitest run --config vitest.config.ts`).
- **Worker integration runner:** `npx vitest run --config vitest.workers.config.ts`.
- **Type/build checks:** `npx astro check`, `npm run build`.
- **E2E:** `npx playwright test`.
- Each task starts with a failing test, then implements the smallest passing change, then refactors with tests green.
- Each work-unit commit must run the checks named in its task. A failed, unavailable, or skipped check is recorded honestly.

## Review and delivery policy

- Receipt-driven development is on by configuration. The native review candidate is a work-unit commit or PR slice, never a TODO checkbox or the accumulated feature branch.
- After each work-unit commit, run `gentle-ai review assess --cwd <repo> --agent opencode --base-ref <last reviewed boundary> --committed-only --json` and follow the returned transition when review is due.
- T1 review is deferred: the 15-file candidate exceeded the native lens context budget and no review authority was created.
- T2 review found a transitional legacy-`localStorage` blocker. The blocker is accepted as expected demo state because the approved spec forbids migrating demo data; the `LocalStorageRepository` is replaced in T7.
- T3 review is approved and acknowledged under lineage `review-09ec7b955d11eb9c`; authority is burned. One non-blocking reliability warning remains: assert the just-before-expiry lockout outcome in `test/worker/auth.test.ts`.
- T4 review is approved and acknowledged under lineage `review-4c2d764b71ed45d3`; authority is burned. Eight blockers were resolved in the bounded correction; six non-blocking warnings remain for later hardening.
- T5 assessment is `medium` risk and `review_due: false` (`under_budget`, 251 changed lines); no review was started.
- T6 assessment is `medium` risk and `review_due: false` (`under_budget`, 737 changed lines); no review was started. The change exceeds the 400-line delivery budget and contains noted deviations, so the PR strategy must be decided before the first PR.
- T7 assessment is `medium` risk and `review_due: false` (`under_budget`, 3,117 changed lines, base `eabe3da`); no review was started. The single-PR `size:exception` covers the delivery budget.
- T6b assessment is `medium` risk and `review_due: false` (`under_budget`, 323 changed lines, base `388d608`); no review was started.
- T8 assessment is `medium` risk and `review_due: false` (`under_budget`, 940 changed lines, base `18024b4`); no review was started. The assessment was run before the trailing-blank-line amend; code content is otherwise identical.
- T9 assessment is `medium` risk and `review_due: false` (`under_budget`, 963 changed lines, base `521a290`); no review was started.
- T10 assessment is `medium` risk and `review_due: false` (`under_budget`, 438 changed lines, base `f02988d`); no review was started.
- T11 assessment is `medium` risk and `review_due: false` (`under_budget`, 272 changed lines, base `16cd336`); no review was started.
- T12 initial assessment was `high` risk due to auth and irreversible reset operations (`--escalate-item 1`). Native review found session/cleanup defects, corrected in `74fb559`; the original lineage then omitted a correction continuation and was declined after recovery. The correction candidate was reviewed, approved, and acknowledged under lineage `review-4a1cf6ee330149c1`; authority is burned. Three non-blocking warnings remain around image-key reuse and asserting the R2 delete call.
- **Delivery strategy:** `single-pr` with maintainer-approved `size:exception` (2026-12-06).
- **Forecast authored changed lines:** approximately 3,950 additions plus deletions, excluding generated files. This is a planning estimate, not a hard gate.
- **400-line budget risk:** high. The maintainer explicitly accepted one large PR despite the budget.
- **Decision needed before apply:** resolved. One PR is accepted with `size:exception`; review depth is expected to be lower than a chained delivery.
- **Chain strategy:** not applicable.
- Slice boundaries below are provisional and must be re-estimated from work-unit commits. Split a slice further rather than exceeding the review budget.

## Task checklist

| ID | Task | Route | Trigger evidence |
|---|---|---|---|
| T1 | Cloudflare runtime, test harness, and D1 schema | Delegated writer | 2+ non-trivial files; 4+ files of configuration and schema context |
| T2 | Domain model alignment | Delegated writer | Multiple non-trivial domain files; cross-cutting type changes |
| T3 | HMAC password verifier, sessions, and rate limiting | Delegated writer | Multiple security-sensitive files and tests |
| T4 | Auth routes, admin users, and superadmin bootstrap | Delegated writer | Multiple routes, middleware, and script |
| T5 | Public catalog service and API | Delegated writer | Multiple DB/API files and tests |
| T6 | R2 uploads and admin catalog lifecycle | Delegated writer | Multiple routes, DB helpers, and admin UI files |
| T7 | Browser API repository and dynamic public UI | Delegated writer | Multiple data/UI/page files; broad integration |
| T8 | Checkout transaction and confirmation token | Delegated writer | Multiple order/domain/API files; critical transaction logic |
| T9 | Admin orders, transitions, and reassignment | Delegated writer | Multiple route, DB, and admin UI files |
| T10 | Admin stock adjustments | Delegated writer | API, DB helper, and stock UI |
| T11 | 24-hour expiration Worker | Delegated writer | Worker, Function, DB helper, and tests |
| T12 | Superadmin reset and demo removal | Delegated writer | Multiple privileged routes, UI, and cleanup logic |
| T13 | E2E, deployment, and recovery | Delegated writer | Multiple test, CI, and documentation files |

**Execution note:** implementation is running through a Codex worker managed by Orca on `feat/cloudflare-production`. The OpenCode subagent route remains blocked by its weekly usage limit; do not fake delegated execution.

- [x] **T1** Add `wrangler.jsonc`, `wrangler.test.jsonc`, Worker Vitest config, D1 migration, triggers, test setup, and runtime scripts. Remove `wrangler.json`. Commit `673bced`.
- [ ] **T2** Align domain types, pricing, variant allocation, and order status with the production model. Commit `dbcf97f`; partial because the native review found a transitional legacy-`localStorage` blocker; no migration or fallback was added per spec.
- [x] **T3** Implement password verifier, secure sessions, cookie handling, origin checks, and login rate limiting. Commits `7b0da1b` and `a1d43f1`; native review approved and acknowledged.
- [x] **T4** Implement login/logout/session, admin middleware, user management, and superadmin bootstrap. Commits `725aab3` and `c0d4766`; native review approved and acknowledged.
- [x] **T5** Implement public catalog reads, image serving, no-store catalog responses, and maintenance checks. Commit `79f5b36`; assessment `medium`/`under_budget`, no review due.
- [x] **T6** Implement R2 uploads, admin catalog CRUD, history guards, and admin image upload UI. Commit `2283c99`; assessment `medium`/`under_budget`, no review due; over the 400-line PR budget.
- [x] **T6b** Tighten uploads to 1 MiB and JPEG/WebP only, and add optional variant-image upload with selected-variant photo fallback. Commit `5a5cf0d`; assessment `medium`/`under_budget`, no review due.
- [x] **T7** Replace seed/localStorage reads with `ApiRepository` and dynamic public components. Commit `b712eae`; assessment `medium`/`under_budget`, no review due.
- [x] **T8** Implement atomic checkout, idempotency, confirmation tokens, and snapshots. Commit `199a763`; assessment `medium`/`under_budget`, no review due.
- [x] **T9** Implement admin order transitions, reservation release/delivery, and variant reassignment. Commit `415f200`; assessment `medium`/`under_budget`, no review due.
- [x] **T10** Implement idempotent stock adjustments through D1 movements. Commit `5cbd43a`; assessment `medium`/`under_budget`, no review due.
- [x] **T11** Implement order expiration and the cron Worker with shared-secret invocation. Commit `d026280`; assessment `medium`/`under_budget`, no review due.
- [x] **T12** Implement maintenance mode, guarded reset, R2 cleanup, and remove the demo PIN. Commits `2d0fc17`, `74fb559`; correction review approved and acknowledged.
- [x] **T13** Add Playwright E2E, CI checks, deployment runbook, backup/restore, and smoke procedure. Done 2026-12-06; verifier correction (runbook `error_message` column) applied.

## Provisional PR slices

| Slice | Tasks | Approx. lines | Notes |
|---|---|---|---|
| PR 1 | T1–T13 | ~4,000 | Single PR; maintainer-approved `size:exception`, review depth is reduced |

## Acceptance criteria

- Public catalog, prices, variants, and availability load from the server without a redeploy.
- Four username accounts exist with correct roles; no client PIN and no email recovery.
- Admin CRUD and stock changes are server-authorized and audited through movements/events.
- Checkout is atomic and idempotent; overselling is prevented under concurrency.
- Cancel, expire, deliver, and reassign produce exactly one correct stock effect.
- Orders retain commercial snapshots and use opaque confirmation tokens.
- Maintenance mode blocks public catalog and checkout; reset preserves only the current superadmin and required operational records.
- R2 images are validated and cleaned through the documented queue.
- Unit, Worker integration, type/build, and E2E checks pass or report honest limitations.
- Deployment, backup, restore, and cron-health procedures are documented.

## Progress and evidence

- Specification approved at `8335c7a`; HMAC+pepper amendment committed at `8032f5c`.
- Implementation plan and aligned tracker committed at `8032f5c`.
- T1 committed at `673bced feat: add Cloudflare runtime and D1 schema`. Verified: `npm test` (213 unit + 2 Worker tests), `npx astro check` (0 errors), `npm run build` passed. T1 native review was not created because the 15-file candidate exceeded the lens context budget.
- T2 committed at `dbcf97f feat: align domain model with production pricing and variants` (18 files, 442 changed lines). Verified: `npm test` (213 unit + 2 Worker tests), `npx astro check` (0 errors, 14 hints), `npm run build` passed; `git status` clean.
- T2 review finding: legacy `localStorage` records with `Variant.price` but no `Product.price` can produce `undefined`/`NaN` in admin forms. Accepted as transitional demo state; no migration or fallback was added because the approved spec forbids demo-data migration and T7 replaces `LocalStorageRepository` with `ApiRepository`.
- T3 committed at `7b0da1b feat: add keyed password verification and admin sessions` plus `a1d43f1 fix: make login rate limit window millisecond-accurate`. Verified: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts` (9 tests), `npm test` (213 unit + 11 Worker tests), `npx astro check` (0 errors, 14 hints), `npm run build` passed; `git status` clean.
- T3 native review approved and acknowledged under lineage `review-09ec7b955d11eb9c`; authority burned. Non-blocking warning: add a just-before-expiry lockout assertion to `test/worker/auth.test.ts`.
- T4 committed at `725aab3 feat: add username login and superadmin user management` plus `c0d4766 fix: harden admin user updates and bootstrap prompt`. Verified: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts` (17 tests), `npm test` (213 unit + 17 Worker tests), `npm run typecheck` (0 errors), and `git status` clean.
- T4 native review approved and acknowledged under lineage `review-4c2d764b71ed45d3`; authority burned. Eight blockers were resolved by the bounded 74-line correction. Six non-blocking warnings remain for later hardening: `[id].ts` role/deactivation edge cases, `http.ts` JSON helper behavior, login input handling, and the bootstrap prompt path.
- T5 committed at `79f5b36 feat: expose dynamic public catalog and images` (5 files, 251 changed lines). Verified: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts` (9 tests), `npm test` (213 unit + 26 Worker tests), `npx astro check` (0 errors, 14 hints), `npm run build` passed; `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T5 deviation: the catalog read uses one `db.batch()` of four statements (products, variants, kits, kit_items) instead of three because recipe rows are a separate read; `getPublicKit` returns `{ kit, items, availability }`.
- T6 committed at `2283c99 feat: add R2 uploads and safe catalog lifecycle` (11 files, 737 changed lines). Verified: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts` (24 tests), `npm test` (213 unit + 41 Worker tests), `npx astro check` (0 errors, 14 hints), `npm run build` passed; `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T6 deviations: `CatalogPage.tsx` was not modified because it still drives the legacy repository until T7; product forms keep `/api/images/<key>` and `imageKeyFromUrl()` is exported for T7; kit forms have no photo field; new variants insert stock 0 plus a `load` movement; PATCH/DELETE for kits and image cleanup on update were added beyond the plan. Residual risk: product deactivation and variant upsert are separate D1 batches, so a variant UNIQUE conflict can leave the product deactivated.
- T7 committed at `b712eae feat: load the public store from the production API` (21 files, 3,117 changed lines). Verified by the worker: `src/data/apiRepository.test.ts` (8 tests), `npm test` (222 unit + 41 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` passed; `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T7 deviations: added shared `catalog.css` and `parts.tsx`; used `client:only="react"` for kit routes to avoid redirect hydration mismatch; invented later client endpoint shapes for orders, stock movements, and reset. The sold-out kit-recipe concern is handled: `recipeView` hides unknown lines and renders a "producto sin stock" summary, while `kitAvailability` counts missing products as zero available. No T8 blocker.
- T6b committed at `5a5cf0d feat: enforce image limits and optional variant photos` (7 files, 323 changed lines). Verified: `test/worker/catalog.test.ts` (28 tests), `npm test` (222 unit + 45 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` (9 pages); `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T6b deviations: added optional `KitFormValues.photo` and kit image validation/mapping in `src/domain/admin.ts` so kits can carry a photo; replaced the product form's free-text photo URL with the upload control. Residual risk: the browser optimizer has no automated test because the unit environment lacks canvas; Safari versions without canvas WebP encoding fail explicitly instead of uploading.
- T8 committed at `199a763 feat: create orders and reserve stock atomically` (9 files, 940 changed lines after the trailing blank-line amend). Verified: `test/worker/orders.test.ts` (16 tests), `npm test` (219 unit + 61 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` (9 pages); `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T8 deviations: added `unknown_variant` to the draft error union; removed the old local `placeOrder`/`findOrderByCode` path; fixed a T7 `aggregateLines` bug that dropped `variantId`, which would have made every custom checkout fail `variant_required`; the confirmation page needed no change because T7 already handles loading, invalid-token, and network states. Residual risks: no order/confirmation rate limit; the idempotency-race and code-collision retry branches are implemented but not directly tested; replaying a key with a different payload returns the original order unchecked; a lost response leaves the customer without the raw token (they get the order code and a manual WhatsApp link).
- T9 committed at `415f200 feat: manage order transitions and variant reassignment` (15 files, 963 changed lines). Verified: `test/worker/orders.test.ts` (30 tests), `npm test` (218 unit + 75 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` (9 pages); `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T9 behavior: `transitionOrder` uses a status-guarded update, appends an `order_events` row, releases reservations on cancel/expire with deterministic `release:` movements, and deducts stock/reservation on delivery with deterministic `deliver:` movements. `reassignOrder` validates coverage, variant ownership, and availability while counting the order's own reservation, then releases, replaces, and reserves in one batch; replaying the same idempotency key returns the current order. Admin APIs are `GET /api/admin/orders`, `POST /api/admin/orders/:id/status`, and `POST /api/admin/orders/:id/assignments`, all `requireAdmin` and same-origin for writes.
- T9 deviations: added an admin repository mode that reads `/api/admin/catalog` (inactive products and sold-out stock) and invalidates the cached catalog after writes; `ApiRepository.getOrder` now reads the admin list because no per-order route exists; `ApiRepository.saveOrder` throws `not_supported`; `useAdminData` loads catalog, orders, and movements independently so a missing stock-movements endpoint does not blank the catalog; order actions in `adminActions` are thin API clients while catalog save actions remain on the repository; `ReservedTag` now marks Pending orders as reserved, matching checkout-time reservations. Remaining stock validation in `adminActions.adjustStockAction` stays legacy until T10. Residual risks: a reassignment key replayed with a different payload returns the current order without comparing payloads; `listAdminOrders` caps the list at 500 and loads assignments globally; `/api/admin/stock-movements`, stock adjustment wiring, and reset remain pending T10/T12; T9's 963-line work unit is covered only by the single-PR exception.
- T10 committed at `5cbd43a feat: enforce stock adjustments through D1` (9 files, 438 changed lines). Verified: `test/worker/orders.test.ts` (39 tests), `npm test` (219 unit + 84 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` (9 pages); `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T10 behavior: `adjustStock` records one `adjust:<operationId>` movement with `INSERT OR IGNORE`; set mode computes its delta at insert time so concurrent sets do not drift; the stock trigger owns the physical update and rejects stock below reserved. `GET /api/admin/stock-movements` bounds the history to 500 rows. `StockPage` no longer reads or clones products; quick adjustments and the form call `POST /api/admin/stock` and reload. `saveProductAction` no longer posts the duplicate initial `load` movement because the product API already records it.
- T10 deviations: added `invalid_amount` to the adjustment result codes; zero-delta adjustments are accepted and recorded; the old pure `adjustStock` domain function and its tests remain but are unused by the UI. Residual risks: a replayed `operationId` with a different payload returns ok without applying the new payload; the `load` vs `adjust` label is chosen from the pre-insert stock read, so a concurrent set can mislabel only the reason; screens other than Stock and Orders still lack per-area load banners; no UI test covers `StockPage`.
- T11 committed at `d026280 feat: expire pending orders with an idempotent cron worker` (7 files, 272 changed lines). Verified: `test/worker/expiration.test.ts` (10 tests), `npm test` (219 unit + 94 Worker tests), `npx astro check` (0 errors, 13 hints), `npm run build` (9 pages); `git status` clean. Assessment: `medium` risk, `review_due: false` (`under_budget`), so no review was started.
- T11 behavior: `expirePendingOrders` records a `cron_runs` run, expires up to 500 overdue Pending orders through `transitionOrder`, treats concurrent losers as zero, continues after per-order failures, and closes the run as `ok` or `failed` with a bounded error message. `POST /api/internal/expire` uses a constant-time bearer comparison against `CRON_SECRET`. The separate Worker posts to `https://amikit.pages.dev/api/internal/expire` on a 15-minute cron and fails visibly on non-2xx.
- T11 deviations: no `.env.example` change because the optional edit was denied; the Cron Worker lives outside the root tsconfig/Vitest and is hand-reviewed rather than type-checked or unit-tested. Residual risks: the real cron deployment and both `wrangler secret put CRON_SECRET` steps remain manual; Pages and Worker secrets must match; only 500 orders per run are processed (the next cron continues); preview deployments need their own `APP_URL` and secret.
- T12 committed at `2d0fc17 feat: add superadmin test reset and remove demo auth` and `74fb559 fix: preserve reset session and cleanup queue`. Verified: `test/worker/reset.test.ts` (8 tests), `npm test` (219 unit + 102 Worker tests), `npx astro check` (0 errors, 11 hints), `npm run build` (9 pages), `node --check scripts/reset-r2-cleanup.mjs`, and no production references to `PUBLIC_ADMIN_PIN`, `ADMIN_DEMO_PIN`, or `data/seed`. Reset requires a live superadmin session, same origin, password reauthentication, exact `ELIMINAR DATOS`, and maintenance mode. It preserves only the authorizing session, queues image cleanup keys before deleting catalog rows, preserves maintenance records/state, and cleanup retries use `scripts/reset-r2-cleanup.mjs`. The correction candidate was approved and acknowledged under `review-4a1cf6ee330149c1`. Advisories: a catalog image reassociated concurrently between the pre-batch key snapshot and reset may not enter the cleanup queue; reused keys can retain a completed cleanup row; successful cleanup test coverage does not assert the R2 mock call.
- Delivery decision: the maintainer chose one PR and explicitly approved `size:exception` on 2026-12-06. `single-pr` is now the recorded strategy; the ~4,000-line combined diff will be reviewed as one PR.
- Remaining risk: T1 and T2 native review authority is not cleared. Resolve the review boundary before treating either commit as review-approved.

## Next step

1. Start T12 (maintenance mode, guarded reset with superadmin preservation, R2 cleanup, and removal of the demo PIN/local demo state) as the next work-unit commit.
2. Keep the T2 transitional legacy-`localStorage` risk visible until the remaining browser repository paths are removed.
3. Address the T4/T6/T6b/T7/T8/T9/T10/T11 non-blocking warnings and residual risks during later hardening or when touching the affected files.
4. Prepare the single PR after T13, with the approved `size:exception` recorded.
