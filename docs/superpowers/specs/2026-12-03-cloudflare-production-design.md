# AmiKit Cloudflare Production Design

**Status:** Approved written specification
**Date:** 2026-12-03
**Approved:** 2026-12-04
**Audience:** Product owners and implementation reviewers

AmiKit will move from browser-local demo data to a production system hosted entirely on Cloudflare. The design preserves the current AmiKit UI and domain behavior while adding shared data, real administration, atomic inventory, image storage, and operational safeguards. The target is US$0 fixed cost at the current low sales volume, without presenting free-tier usage as unlimited or guaranteed.

## Quick path

1. Replace `LocalStorageRepository` for shared production data with Cloudflare Pages Functions and D1.
2. Add four individual admin accounts, server-side authorization, R2 images, and dynamic public catalog reads.
3. Create orders and reserve their variants atomically; expire unconfirmed reservations after 24 hours.
4. Verify concurrency, security, failure handling, backups, and deployment before loading a clean production catalog.

## 1. Decisions and scope

| Area | Decision |
|---|---|
| Hosting | Cloudflare Pages for the existing Astro/React application. |
| Backend | Cloudflare Pages Functions; all privileged and business-critical operations execute server-side. |
| Database | Cloudflare D1 with SQLite semantics. |
| Images | Cloudflare R2; D1 stores object keys or URLs, never image binaries or base64. |
| Public data | Catalog, prices, variants, and availability are read dynamically and do not require a redeploy. |
| Administrators | Four accounts: one `superadmin` and three `admin` accounts. |
| Login | Unique username and password; no public registration and no email-based recovery. Password verifiers use HMAC-SHA256 with a per-user salt and a Worker secret pepper. |
| Product pricing | One price per product. Flavor, color, and scent are variants of that product. |
| Presentations | Different sizes or presentations are separate products with their own prices. |
| Variant selection | Required for individual products and optional for items in preassembled kits. |
| Reservations | Reserve concrete variants when the order is created. |
| Expiration | Pending orders expire after 24 hours and release stock idempotently. |
| Order history | Every order stores a complete commercial snapshot, not only its price. |
| Initial data | Start with a clean production catalog; do not migrate localStorage demo data. |
| Test reset | A superadmin-only reset empties all business data and other accounts while preserving only the current superadmin account and session. |
| Public tracking | Deferred as a future enhancement. Communication remains through WhatsApp and the admin panel. |

## 2. Architecture and data flow

### Public store

1. Cloudflare Pages serves the AmiKit UI and static assets.
2. Public Pages Functions return active products, kits, variants, current prices, and availability from D1.
3. Static seed files are not a runtime fallback. A failed catalog read produces an explicit unavailable state.
4. Variants with zero available units are hidden. Products and kits are orderable only when a valid allocation can satisfy them.

### Administration

1. An administrator authenticates with username and password.
2. The server creates an opaque session and sends it in a `Secure`, `HttpOnly`, `SameSite` cookie.
3. Every privileged Function validates the session and required role before reading or mutating data.
4. Catalog and image changes become visible to new public reads without rebuilding Pages.
5. Every administrative stock or order change records the acting account.

### Order placement

1. The client submits its cart, variant choices, customer details, and an idempotency key.
2. The Function validates input, active catalog records, current prices, and available inventory.
3. For an unselected kit item, the server allocates available variants automatically. An administrator may reassign them later through an atomic operation.
4. D1 creates the order, its commercial snapshot, reservations, and stock movements in one transaction.
5. Only after the transaction commits does the UI generate the WhatsApp handoff.
6. If the customer never sends the WhatsApp message, the pending order still expires after 24 hours.

### Scheduled expiration

A Cloudflare Worker Cron Trigger expires eligible pending orders. Each order expiration updates its state, releases reservations, and appends movements atomically. Repeating the job must not release the same reservation twice. Successful runs are recorded so the panel can surface a stale or failing scheduler.

## 3. Catalog and order rules

### Catalog

- A product has one current price shared by all its variants.
- A variant has a label, physical stock, reserved stock, and optional image.
- Product, kit, and variant images are optional. An uploaded image is at most 1 MiB and must be JPEG or WebP; PNG is rejected. The selected variant photo is shown when it exists, otherwise the product photo is the fallback.
- Different presentations are independent products.
- Products and variants referenced by orders are deactivated rather than physically deleted.
- Both `admin` and `superadmin` can deactivate a product. Deactivation hides it from the store, preserves history, and allows reactivation.
- A product used by an active kit must be removed from that kit or have the kit deactivated before the product can be deactivated.
- Physical deletion is allowed only for products with no orders, reservations, stock movements, or kit references. Otherwise, the system blocks deletion and offers deactivation.
- Deleting a clean product also deletes its variants and any unshared R2 images.
- Catalog edits affect new purchases only; existing order snapshots do not change.

### Availability

```text
available = physical stock - reserved stock
```

- Availability cannot become negative.
- Manual adjustments cannot reduce physical stock below active reservations.
- Confirmed and assembled orders remain reserved until delivery or cancellation.
- Delivery decreases both physical and reserved stock.
- Cancellation or expiration releases reserved stock without changing physical stock.
- Variant reassignment releases one reservation and acquires another in the same transaction.

### Order states

```text
Pending -> Confirmed -> Assembled -> Delivered
Pending -> Cancelled
Pending -> Expired
Confirmed/Assembled -> Cancelled
```

Only `Pending` orders expire automatically. State transitions not shown here are rejected.

### Commercial snapshots

At purchase time, an order preserves the following commercial values:

- Product and variant IDs and labels.
- Kit ID, name, and recipe represented by its order items.
- Quantity, unit price, line total, currency, and order total.
- Customer name, fulfillment method, address when applicable, dedication, and payment method.

The order also records its creation time and appends confirmation, assembly, delivery, cancellation, or expiration timestamps as those transitions occur. Later catalog edits do not rewrite its commercial snapshot. Administrative order corrections append audit events. An order does not depend on catalog images for its historical integrity.

## 4. Data model

The implementation may add indexes and supporting metadata, but must preserve these boundaries:

| Table or record | Responsibility |
|---|---|
| `admin_users` | Username, password scheme, per-user salt, keyed verifier, role, active state, timestamps. |
| `admin_sessions` | Hashed opaque session token, user, expiry, revocation metadata. |
| `auth_attempts` | Login throttling by normalized username and IP; never passwords. |
| `products` | Shared product data, one current price, active state, R2 object key. |
| `variants` | Product relationship, label, physical stock, reserved stock, optional R2 key. |
| `kits`, `kit_items` | Kit definition and required product quantities. |
| `orders` | Customer and fulfillment snapshot, status, totals, creation and expiry data, unique idempotency key. |
| `order_items` | Product/kit snapshot, quantities, frozen prices and totals. |
| `order_item_assignments` | Concrete variant allocations, labels, quantities, and selection source. |
| `stock_movements` | Append-only physical/reserved deltas, order reference, actor, reason, note, timestamp. |
| `order_events` | Administrative corrections and transition audit history. |
| `cron_runs` | Scheduled expiration execution and failure/staleness evidence. |
| `maintenance_events` | Preserved audit records for destructive maintenance, including actor and timestamp. |

D1 constraints enforce nonnegative stock and reservation invariants. Uniqueness protects usernames, order codes, idempotency keys, and idempotent stock events.

## 5. Transactions and concurrency

- UI calculations are advisory; the backend recalculates prices and availability.
- A JavaScript read followed by independent writes is not an authoritative inventory transaction.
- Statements for each order transition are prepared from validated input and executed as one D1 `batch` transaction.
- Conditional updates, constraints, or SQLite triggers must make insufficient stock fail the transaction so the entire batch rolls back.
- Automatic kit allocation may be retried when a concurrent transaction consumes the proposed variants.
- Exactly one checkout for the same idempotency key can create an order.
- A stock conflict returns an explicit insufficient-stock result and refreshes public availability.
- D1 Sessions are used where read-after-write consistency is required; public stock decisions never trust an arbitrarily stale replica.
- Domain and application services remain separated from D1 access so a future PostgreSQL migration does not rewrite the UI or business rules.

## 6. Security requirements

### Authentication and authorization

- Passwords are verified with HMAC-SHA256 over a per-user random salt and a Worker secret pepper; plaintext passwords are never stored or logged.
- The pepper is a deployment secret and is not stored in D1. The user row stores only the scheme, salt, and verifier.
- This is a deliberate free-tier security tradeoff: Workers Free provides 10 ms of CPU per invocation, while adaptive hashing at a safe work factor measured 28-124 ms. Rate limiting, four accounts, and no public signup bound the exposure.
- `password_scheme` preserves a future migration to Argon2id or PBKDF2 if the project moves to Workers Paid or external authentication.
- Session tokens are opaque, stored as hashes, expire, and can be revoked.
- `admin` can manage catalog, stock, and orders.
- `superadmin` has all `admin` capabilities plus user creation, password resets, and account deactivation.
- Only the superadmin can perform account administration and destructive test resets. There is no public signup.
- Authorization is checked in every Function even if the UI hides the action.

### Login rate limiting

- Maximum five failed attempts per normalized username in 15 minutes.
- Maximum 20 failed attempts per source IP in 15 minutes.
- Repeated failures produce temporary, progressive blocking rather than permanent account lockout.
- Responses are generic and do not reveal whether a username exists.
- A successful login resets the username failure counter.
- Cloudflare's source IP is read server-side; client-supplied identity headers are not trusted.

### Data and uploads

- Orders, addresses, dedications, and administrative records require an authenticated authorized session.
- R2 uploads require server-side allowed-format, byte-size, and content validation.
- Object keys are generated by the server; user filenames are not trusted.
- Demo PINs, demo reset controls, public service secrets, and `PUBLIC_ADMIN_PIN` are removed from production paths.
- Environment secrets are never exposed through `PUBLIC_*` variables or client bundles.

### Superadmin test-data reset

The single-environment reset is a protected maintenance operation, not a demo control:

1. Enable maintenance mode to block new orders.
2. Require the current superadmin password and the typed confirmation `ELIMINAR DATOS`.
3. Recommend an export before continuing.
4. Delete orders, reservations, stock movements, kits, products, variants, associated R2 images, the three other admin accounts, and every other session.
5. Preserve only the current superadmin account and session, plus the maintenance audit event.
6. Leave an empty catalog with no demo seeds so the superadmin can recreate the three admin accounts and load new test data.

D1 deletion runs as one transaction after collecting managed R2 keys. R2 cleanup is reconciled after the database commit; any undeleted object is recorded as pending cleanup rather than hidden as a false success. The maintenance event survives the reset.

## 7. Failure handling and operations

| Failure | Required behavior |
|---|---|
| Public catalog read fails | Show an explicit unavailable state; never substitute demo data. |
| D1/R2 write fails | Return an error and do not display success. |
| Network result is uncertain after checkout | Retry with the same idempotency key. |
| Stock changes concurrently | One transaction wins; the other receives insufficient stock. |
| Expiration job repeats | No duplicate release or duplicate movement. |
| Expiration job fails | Record the failure and show stale-scheduler evidence in the panel. |
| Product is replaced or deactivated | Existing order snapshots remain unchanged. |

D1 Time Travel provides seven days of point-in-time recovery on the free plan. The launch procedure includes periodic exports, a documented restore process, and one verified restore drill. R2 usage is monitored because its free tier is not a hard spending cap.

## 8. Verification strategy

### Unit tests

- Product/variant pricing and separate presentation products.
- Availability, kit allocation, order snapshots, and state transitions.
- Cancellation, expiration, delivery, reassignment, and manual stock limits.

### D1 integration tests

- Migrations and constraints.
- Atomic rollback when any order statement fails.
- Two checkouts competing for the last unit.
- Duplicate idempotency keys and repeated expiration.
- Session consistency for required read-after-write flows.

### Security tests

- Valid, expired, and revoked sessions.
- `admin` cannot perform superadmin operations.
- Username/IP rate limits and generic login responses.
- Private order records cannot be read publicly.
- Invalid image types and oversized uploads are rejected; PNG is rejected even with a valid signature, and the 1 MiB limit is enforced.
- An `admin` cannot reset data; reset preserves only the superadmin and its current session.

### End-to-end checks

1. Sign in and edit a product; observe the change in the store without redeploying.
2. Purchase selected and automatically allocated variants.
3. Confirm, reassign, cancel, expire, and deliver orders.
4. Verify WhatsApp handoff only after order persistence.
5. Verify a clean production catalog with no demo records or controls.
6. Reset test data and verify that only the superadmin, its session, and the maintenance event remain.

Required checks for each implementation unit include its focused tests, the full unit suite, type checking, and the production build. Browser E2E and D1 integration evidence are required before launch.

## 9. Deployment and launch

1. Keep local, preview, and production D1/R2 resources separate.
2. Version D1 migrations in the repository and apply them through a repeatable deployment procedure.
3. Configure Pages Functions, R2 bindings, session secrets, and the expiration Worker per environment.
4. Provision the initial superadmin through a one-time administrative procedure; never through public registration.
5. Load the definitive catalog, variants, opening stock, and optimized images into the clean production database.
6. Run all verification, the backup/restore drill, and a production smoke test before announcing the store.

## 10. Free-tier boundaries

| Service | Relevant free boundary |
|---|---|
| Pages static assets | Unlimited static requests. |
| Pages Functions | 100,000 requests/day shared with Workers Free. |
| D1 | 500 MB per database, 5 GB total, 5 million rows read/day, 100,000 rows written/day. |
| R2 | 10 GB-month/month, 1 million Class A and 10 million Class B operations/month; Internet egress is free. |

The current audience and sales volume fit these boundaries. D1 is not suitable for this design if requirements grow into high sustained concurrent writes, heavy reporting, PostgreSQL-specific features, or storage beyond the free limits. R2 overage can incur charges, and free-tier terms can change. Domain purchase or renewal is outside the US$0 hosting assumption.

## 11. Intentionally out of scope

- Public order tracking or IPS-style private links.
- Supabase, Neon, Vercel, Netlify, and PostgreSQL-specific RLS/RPC implementation.
- Customer accounts and email-based password recovery.
- Multiple permission roles beyond `superadmin` and `admin`.
- Multiple warehouses, payment-gateway integration, and advanced analytics.
- Migration of localStorage demo orders or catalog records.

## Review checklist

- [ ] The Cloudflare-only stack and free-tier boundaries are accepted.
- [ ] Four accounts, username login, and the superadmin recovery flow are correct.
- [ ] Variant selection and automatic kit allocation match the sales process.
- [ ] Reservation, expiration, and stock transition rules match business behavior.
- [ ] Commercial snapshots preserve everything the owners need in historical orders.
- [ ] Clean initial catalog and deferred public tracking are correct.
- [ ] Product deletion safeguards and the superadmin-only reset behavior are correct.

## Next step

After this written specification is approved, create the implementation plan. No product implementation is authorized by this document alone beyond the already requested production work; the plan defines the execution sequence and verification evidence.
