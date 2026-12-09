# checkout-rate-limit

## Objective

Rate-limit the public checkout (`POST /api/orders`) per client IP so a bot cannot flood the shop with fake orders (and, indirectly, harvest the WhatsApp number by creating orders).

## Problem and rationale

- `POST /api/orders` is public and has no limit, captcha, or honeypot. Only the login is rate limited.
- The existing limiter (`functions/_lib/auth/rateLimit.ts`) counts login failures and cannot be reused: `auth_attempts.scope` is constrained to `('username','ip')` and the semantics (failures, block) differ. A new table and a production D1 migration are required.

## Authorized scope

- New migration `migrations/0002_checkout_attempts.sql` and a db module for checkout attempts.
- Wire into `functions/api/orders/index.ts` (public checkout only).
- Tests (worker), runbook note on migration order, front-end handling of the 429 message in the order flow.
- Out of scope: Turnstile/captcha, honeypot, moving the WhatsApp number out of the bundle, any deploy or remote migration (the user runs those).

## Constraints and decisions

- Limit (user decision, 2026-12-09): 5 orders per IP per hour.
- IP is stored only as a SHA-256 hash (like `admin_sessions.ip_hash`); never the raw IP. Hash uses the same helper/approach as sessions; consider salting with `SESSION_PEPPER`.
- Over the limit: HTTP 429, `Retry-After` header, error code `too_many_orders`, Spanish user-facing message in the UI (es-AR voseo).
- An idempotent replay of an already created order (same idempotency key) must NOT count and must still return the existing order even when the IP is at the limit.
- Counting must be atomic (single upsert / D1 batch) so concurrent requests cannot exceed the limit.
- Deploy order: migration `0002` must be applied to production (and preview) D1 BEFORE the code is deployed, otherwise checkout fails. Document this in the runbook.
- Artifacts in English; UI copy Spanish.

## TDD and verification

- TDD: enabled (orchestrator configuration, Strict TDD Mode). Runners: `npm run test:unit`, `npm run test:worker`, `npm run test:e2e`. Full: `npm test`. Also `npm run typecheck`, `npm run build`.
- No jsdom: UI decision logic goes in pure modules in `src/` with unit tests.

## Task checklist

- [x] **T1** Migration `0002_checkout_attempts.sql` + db module (atomic consume with window and limit, hashed IP, replay-exempt design) + worker tests incl. concurrency and window expiry. Route: delegated writer. Done 2026-12-09; RED: missing module; GREEN: worker 147/147, unit 261/261, typecheck 0 errors, build ok (parent re-ran worker, unit, typecheck). Commit `0dbd919`. Semantics: fixed window from first attempt, refused attempts do not move the window, count capped at limit+1, release clamps to limit; IP hash is plain SHA-256 (no pepper), missing header uses the `unknown` bucket.
- [x] **T2** Wire into `POST /api/orders` (429 + `Retry-After` + `too_many_orders`, replays exempt), front-end message for `too_many_orders`, worker tests for the endpoint, runbook note (migration before deploy, how to inspect/reset a blocked IP). Route: delegated writer. Done 2026-12-09; RED: 8 of 11 new worker tests + 2 unit tests; GREEN: unit 263/263, worker 158/158, e2e 7/7 (writer), typecheck 0 errors, build ok (parent re-ran unit, worker, typecheck and read the handler). Commit `2a2ef33`. Replay design: look up the idempotency key first (skips the limiter), consume only for new orders, release on failure or replay race.

## Acceptance criteria

- The 6th new order from the same IP within one hour gets 429 `too_many_orders` with `Retry-After`; the first 5 succeed.
- A replay of an existing order from a blocked IP still returns that order (200, `replayed: true`).
- A different IP is not affected; after the window the IP can order again.
- No raw IP is stored. `npm test`, `npm run typecheck`, `npm run build` pass.

## Progress and evidence

- 2026-12-09: explored `rateLimit.ts`, `auth_attempts` schema, and the orders endpoint. Branch `feat/checkout-rate-limit` created from `origin/main`.

## Next step

All tasks done. Next: native review of the whole range (high risk), push, PR, then the user applies migration 0002 to prod and preview D1 and deploys once.

## Review outcome (2026-12-09)

- Assessment `high` (hot path: auth, because `sha256` is now exported from `session.ts`), 13 files, 509 lines. The user granted consent; native 4-lens review approved with no blocking findings; acknowledged, authority burned.
- Non-blocking follow-ups (separate later work):
  - Resilience WARNING: the limiter fails closed. If the limiter lookup/upsert throws (for example the `checkout_attempts` table is missing before the migration is applied, or a D1 error), every new checkout returns 500. Failing open (log and allow) would keep orders flowing at the cost of a short unprotected window. Decision pending with the user.
  - Risk WARNING: the IP hash is plain SHA-256 (same as `admin_sessions.ip_hash`); a pepper would make it harder to reverse. Low impact.
  - Readability suggestions: hoist `apiError` instead of the `(error as ApiError)` cast; extract a small wrapper for the consume/release bookkeeping in the handler.
  - Reliability suggestion: `releaseQuietly` failure path is untested.
  - Two formatting slips were fixed directly after the review (whitespace only).

## Fail-open decision (2026-12-09)

- User decision: the limiter fails open. If the limiter lookup or upsert throws (missing table before the migration, D1 error) the order is still created and `checkout_limiter_failed` is logged. Commit `cd0f5a6`.
- TDD: RED (500 instead of 201 with the table dropped), GREEN: worker 159/159, unit 263/263, e2e 7/7, typecheck 0 errors, build ok.
- Resolves the resilience WARNING from the native review.
