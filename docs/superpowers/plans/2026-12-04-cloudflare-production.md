# AmiKit Cloudflare Production Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the browser-local demo with a production AmiKit store on Cloudflare Pages, Pages Functions, D1, and R2 while preserving the current UI and US$0 fixed hosting cost.

**Architecture:** Static Astro/React pages call same-origin Pages Functions. Functions own authentication, authorization, pricing, stock, order transactions, and image access. D1 stores normalized catalog, users, sessions, orders, snapshots, reservations, and audit rows. SQLite triggers apply stock movements and reject invariant violations inside D1 `batch()` transactions. A separate Worker handles 24-hour order expiration because Pages Functions do not provide Cron Triggers.

**Tech Stack:** Astro 7, React 19, TypeScript 6, Vitest 5, Cloudflare Pages Functions, D1, R2, Wrangler, `@cloudflare/vitest-plugin`, Playwright, Web Crypto.

**Spec:** `docs/superpowers/specs/2026-12-03-cloudflare-production-design.md`

## Global Constraints

- Fixed hosting cost must remain US$0. Do not add paid services, paid Workers, paid auth, or paid image processing.
- Workers Free provides 10 ms CPU per HTTP invocation. Password verification uses HMAC-SHA256 with a per-user random salt and a Worker secret pepper, not PBKDF2/Argon2. `password_scheme` must allow a future migration.
- One superadmin and three admin accounts. No public registration. Username login only.
- `admin` can manage catalog, stock, and orders. Only `superadmin` can manage users, reset passwords, and execute the destructive test reset.
- Every privileged operation validates the session and role server-side. The browser never decides prices, permissions, or definitive availability.
- One product has one price. Flavor, color, and scent are variants. Different sizes or presentations are separate products.
- Reserve concrete variants when the order is created. Reservations expire after 24 hours. Delivery decrements physical and reserved stock. Cancellation/expiration releases reserved stock only.
- Prices, names, quantities, kit recipes, customer data, and totals are frozen in the order snapshot.
- Variants with zero available units are hidden publicly. Products and kits are orderable only when a valid allocation exists.
- All stock and order writes that must be atomic use one D1 `batch()` transaction and SQLite triggers. JavaScript read-then-write is never authoritative.
- Products with any order, reservation, stock movement, or kit reference are deactivated, never physically deleted.
- No silent fallback to memory, seeds, demo data, or localStorage. A failed read or write is explicit.
- Public order tracking is out of scope. The confirmation page uses an opaque, one-time confirmation token, not a guessable order code.
- Preserve the existing Spanish customer-facing copy and AmiKit visual language. Code, comments, migrations, and technical docs are English.
- Every task ends with focused tests, `npm test`, `npx astro check`, `npm run build`, and one Conventional Commit work-unit commit.
- About 400 authored changed lines per task is a planning heuristic, not a hard cap. Do not omit tests or docs to satisfy it.

## Review Focus

1. Two customers checkout the last unit concurrently. Expected: exactly one order reserves it; the other receives `insufficient_stock`; no negative stock or reservation.
2. The same checkout idempotency key is retried. Expected: exactly one order and one set of movements; the retry returns the existing confirmation result.
3. Expiration, cancellation, delivery, or reassignment is retried. Expected: deterministic movement IDs prevent duplicate stock changes.
4. A product with order history or an active kit is deleted. Expected: deletion is blocked with a clear error; deactivation succeeds and historical snapshots remain unchanged.
5. An `admin` calls a superadmin endpoint, or login is attempted repeatedly. Expected: `403`, generic login errors, rate limiting, and no account enumeration.

---

## File Structure

### Server and platform

- `wrangler.jsonc` — Pages build output and runtime compatibility for deployment.
- `wrangler.test.jsonc` — isolated local D1/R2 bindings for Worker integration tests.
- `workers/expiration/wrangler.jsonc` — separate Cron Trigger Worker configuration.
- `workers/expiration/src/index.ts` — scheduled expiration entrypoint.
- `migrations/0001_initial.sql` — schema, indexes, and stock/order triggers.
- `functions/_lib/env.ts` — `Env` binding types.
- `functions/_lib/http.ts` — JSON, error, cookie, origin, and method helpers.
- `functions/_lib/auth/password.ts` — HMAC-SHA256 verifier.
- `functions/_lib/auth/session.ts` — session creation, lookup, revocation.
- `functions/_lib/auth/rateLimit.ts` — username/IP throttling.
- `functions/_lib/auth/middleware.ts` — admin and superadmin guards.
- `functions/_lib/db/catalog.ts` — catalog queries and mutations.
- `functions/_lib/db/orders.ts` — order snapshots and transaction statements.
- `functions/_lib/db/stock.ts` — stock adjustment and movement queries.
- `functions/_lib/db/users.ts` — account administration.
- `functions/_lib/db/reset.ts` — destructive reset and R2 reconciliation.
- `functions/api/**` — thin Pages Functions route adapters.
- `scripts/create-superadmin.mjs` — local one-time bootstrap.
- `scripts/reset-r2-cleanup.mjs` — documented cleanup for queued R2 keys.

### Client and domain

- `src/domain/types.ts` — shared production types.
- `src/domain/pricing.ts` — one price per product.
- `src/domain/availability.ts` — variant and kit availability.
- `src/domain/orders.ts` — pure snapshot and transition rules.
- `src/domain/admin.ts` — form validation and assignment validation.
- `src/data/api.ts` — typed fetch wrapper with explicit errors.
- `src/data/apiRepository.ts` — `Repository` implementation over the API.
- `src/data/index.ts` — selects the API repository.
- `src/components/admin/AdminGate.tsx` — real login/session gate.
- `src/components/admin/CatalogForms.tsx` — R2 upload flow and product price.
- `src/components/admin/CatalogPage.tsx` — deactivate/delete/reset controls.
- `src/components/admin/OrdersPage.tsx` and `OrderDetail.tsx` — server-backed orders.
- `src/components/builder/Builder.tsx` — dynamic catalog with explicit failure state.
- `src/components/catalog/PublicKits.tsx` — client-rendered kit catalog and detail data.
- `src/pages/index.astro`, `src/pages/kits/index.astro`, `src/pages/kits/[id].astro`, `src/pages/armar.astro` — remove seed imports and pass client components.

### Verification

- `test/worker/setup.ts` — Worker test schema reset.
- `test/worker/schema.test.ts` — constraints and triggers.
- `test/worker/auth.test.ts` — login, sessions, roles, rate limiting.
- `test/worker/catalog.test.ts` — public catalog and lifecycle rules.
- `test/worker/orders.test.ts` — checkout, idempotency, concurrency, transitions.
- `test/worker/expiration.test.ts` — cron idempotency.
- `test/worker/reset.test.ts` — destructive reset.
- `test/e2e/store.spec.ts` — production smoke path.
- `docs/runbooks/cloudflare-production.md` — deploy, backup, restore, and reset runbook.

---

### Task 1: Cloudflare runtime, test harness, and D1 schema

**Files:**
- Create: `wrangler.jsonc`, `wrangler.test.jsonc`, `migrations/0001_initial.sql`, `vitest.workers.config.ts`, `test/worker/setup.ts`, `test/worker/schema.test.ts`, `functions/_lib/env.ts`, `functions/env.d.ts`
- Modify: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`
- Delete: `wrangler.json` (superseded by `wrangler.jsonc`)
- Test: `test/worker/schema.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `Env` with `DB: D1Database`, `IMAGES: R2Bucket`, `SESSION_PEPPER: string`, `ENVIRONMENT: string`; migration `0001_initial.sql`; `resetDb(): Promise<void>`.

- [ ] **Step 1: Write the failing schema test**

```ts
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb, seedVariant } from './setup';

beforeEach(resetDb);

describe('stock movement invariants', () => {
  it('reserves stock atomically and rejects overselling', async () => {
    await seedVariant({ id: 'v1', stock: 1, reserved: 0 });

    await env.DB.prepare(
      `INSERT INTO stock_movements
       (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
       VALUES ('reserve:o1:v1', 'v1', NULL, 'reserve', 0, 1, '2026-12-04T00:00:00.000Z')`,
    ).run();

    const row = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first<{ stock: number; reserved: number }>();
    expect(row).toEqual({ stock: 1, reserved: 1 });

    await expect(
      env.DB.prepare(
        `INSERT INTO stock_movements
         (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
         VALUES ('reserve:o2:v1', 'v1', NULL, 'reserve', 0, 1, '2026-12-04T00:00:00.000Z')`,
      ).run(),
    ).rejects.toThrow(/stock_invariant/);
  });

  it('ignores duplicate movement ids', async () => {
    await seedVariant({ id: 'v2', stock: 5, reserved: 1 });
    const statement = env.DB.prepare(
      `INSERT OR IGNORE INTO stock_movements
       (id, variant_id, order_id, reason, stock_delta, reserved_delta, created_at)
       VALUES ('release:o1:v2', 'v2', NULL, 'release', 0, -1, '2026-12-04T00:00:00.000Z')`,
    );

    await env.DB.batch([statement, statement]);
    const row = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v2'`).first<{ stock: number; reserved: number }>();
    expect(row).toEqual({ stock: 5, reserved: 0 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/schema.test.ts`
Expected: FAIL because the Worker test config, schema, and helpers do not exist.

- [ ] **Step 3: Add runtime configuration and test harness**

`wrangler.jsonc`:

```jsonc
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "amikit",
  "pages_build_output_dir": "./dist",
  "compatibility_date": "2026-11-30",
  "compatibility_flags": ["nodejs_compat"]
}
```

`wrangler.test.jsonc`:

```jsonc
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "amikit-test",
  "pages_build_output_dir": "./dist",
  "compatibility_date": "2026-11-30",
  "d1_databases": [
    { "binding": "DB", "database_name": "amikit-test", "database_id": "00000000-0000-0000-0000-000000000001" }
  ],
  "r2_buckets": [{ "binding": "IMAGES", "bucket_name": "amikit-test-images" }],
  "vars": {
    "ENVIRONMENT": "test",
    "SESSION_PEPPER": "test-pepper-with-at-least-32-bytes"
  }
}
```

`vitest.workers.config.ts`:

```ts
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.test.jsonc' } })],
  test: {
    include: ['test/worker/**/*.test.ts'],
    setupFiles: ['./test/worker/setup.ts'],
  },
});
```

`test/worker/setup.ts`:

```ts
import { env } from 'cloudflare:test';
import schema from '../../migrations/0001_initial.sql?raw';

const TABLES = [
  'r2_cleanup_queue', 'maintenance_events', 'cron_runs', 'order_events',
  'stock_movements', 'order_item_assignments', 'order_items', 'orders',
  'kit_items', 'kits', 'variants', 'products', 'auth_attempts',
  'admin_sessions', 'admin_users', 'app_state',
];

export async function resetDb(): Promise<void> {
  await env.DB.exec('PRAGMA foreign_keys = OFF;');
  for (const table of TABLES) await env.DB.exec(`DROP TABLE IF EXISTS ${table};`);
  await env.DB.exec(schema);
  await env.DB.exec('PRAGMA foreign_keys = ON;');
}

export async function seedVariant(input: { id: string; stock: number; reserved: number }): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO products (id, name, price, active, created_at, updated_at)
     VALUES ('p1', 'Test product', 1000, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order)
     VALUES (?, 'p1', 'Test variant', ?, ?, 1, 0)`,
  ).bind(input.id, input.stock, input.reserved).run();
}
```

`functions/_lib/env.ts`:

```ts
export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  SESSION_PEPPER: string;
  ENVIRONMENT: 'development' | 'preview' | 'production' | 'test';
}
```

Add to `package.json` dev dependencies: `wrangler`, `@cloudflare/vitest-plugin`, `@cloudflare/workers-types`, `@astrojs/check`, `typescript`, `@playwright/test`. Set `"test": "vitest run --config vitest.config.ts && vitest run --config vitest.workers.config.ts"`, and add scripts `test:unit`, `test:worker`, `test:e2e`, `typecheck`, `db:migrate:local`, `db:migrate:remote`, `preview:cloudflare`, `deploy:preview`, `deploy:production`, `admin:create`. Update `vitest.config.ts` to include only `src/**/*.test.ts` and exclude `test/worker/**`; the Worker config owns the integration suite. Add `functions/**/*` to `tsconfig.json` includes. Create `functions/env.d.ts` with `/// <reference types="@cloudflare/workers-types" />`. Add `.wrangler/`, `test-results/`, `playwright-report/` to `.gitignore`.

- [ ] **Step 4: Write the initial migration**

`migrations/0001_initial.sql` must contain every table from the spec. Use these exact columns and triggers:

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE admin_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_scheme TEXT NOT NULL CHECK (password_scheme IN ('hmac-sha256-v1')),
  password_salt TEXT NOT NULL,
  password_verifier TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('superadmin', 'admin')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
);

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_hash TEXT,
  user_agent TEXT
);

CREATE TABLE auth_attempts (
  scope TEXT NOT NULL CHECK (scope IN ('username', 'ip')),
  identifier TEXT NOT NULL,
  window_start TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  blocked_until TEXT,
  PRIMARY KEY (scope, identifier)
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  image_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE variants (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  label TEXT NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  image_key TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, label)
);

CREATE TABLE kits (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  size TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  season TEXT,
  description TEXT,
  image_key TEXT,
  max_units INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE kit_items (
  kit_id TEXT NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (kit_id, product_id)
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  confirmation_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('Pending', 'Confirmed', 'Assembled', 'Delivered', 'Cancelled', 'Expired')),
  kind TEXT NOT NULL CHECK (kind IN ('kit', 'custom')),
  kit_template_id TEXT,
  kit_name TEXT,
  kit_price INTEGER,
  customer_name TEXT NOT NULL,
  fulfillment TEXT NOT NULL CHECK (fulfillment IN ('pickup', 'delivery')),
  address TEXT,
  dedication TEXT,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('transfer', 'cash')),
  total INTEGER NOT NULL CHECK (total >= 0),
  currency TEXT NOT NULL DEFAULT 'ARS',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  confirmed_at TEXT,
  assembled_at TEXT,
  delivered_at TEXT,
  cancelled_at TEXT,
  expired_at TEXT,
  created_by TEXT REFERENCES admin_users(id),
  updated_by TEXT REFERENCES admin_users(id)
);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  line_total INTEGER NOT NULL CHECK (line_total >= 0),
  sort_order INTEGER NOT NULL,
  UNIQUE (order_id, product_id)
);

CREATE TABLE order_item_assignments (
  id TEXT PRIMARY KEY,
  order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL REFERENCES variants(id),
  variant_label TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  selected_by TEXT NOT NULL CHECK (selected_by IN ('customer', 'system', 'admin')),
  created_at TEXT NOT NULL,
  UNIQUE (order_item_id, variant_id)
);

CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL REFERENCES variants(id),
  order_id TEXT REFERENCES orders(id),
  reason TEXT NOT NULL CHECK (reason IN ('reserve', 'release', 'deliver', 'load', 'adjust')),
  stock_delta INTEGER NOT NULL,
  reserved_delta INTEGER NOT NULL,
  actor_user_id TEXT REFERENCES admin_users(id),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor_user_id TEXT REFERENCES admin_users(id),
  payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE cron_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
  expired_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE TABLE maintenance_events (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE r2_cleanup_queue (
  key TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO app_state (key, value) VALUES ('maintenance_mode', 'off');

CREATE TRIGGER stock_movements_guard
BEFORE INSERT ON stock_movements
WHEN NOT EXISTS (SELECT 1 FROM stock_movements WHERE id = NEW.id)
  AND (
    NOT EXISTS (SELECT 1 FROM variants WHERE id = NEW.variant_id)
    OR (SELECT stock + NEW.stock_delta FROM variants WHERE id = NEW.variant_id) < 0
    OR (SELECT reserved + NEW.reserved_delta FROM variants WHERE id = NEW.variant_id) < 0
    OR (SELECT stock + NEW.stock_delta - (reserved + NEW.reserved_delta) FROM variants WHERE id = NEW.variant_id) < 0
  )
BEGIN
  SELECT RAISE(ABORT, 'stock_invariant');
END;

CREATE TRIGGER stock_movements_apply
AFTER INSERT ON stock_movements
BEGIN
  UPDATE variants
  SET stock = stock + NEW.stock_delta,
      reserved = reserved + NEW.reserved_delta
  WHERE id = NEW.variant_id;
END;

CREATE TRIGGER assignments_guard
BEFORE INSERT ON order_item_assignments
WHEN NEW.quantity + COALESCE((
  SELECT SUM(quantity) FROM order_item_assignments
  WHERE order_item_id = NEW.order_item_id
), 0) > (SELECT quantity FROM order_items WHERE id = NEW.order_item_id)
BEGIN
  SELECT RAISE(ABORT, 'assignment_quantity');
END;

CREATE TRIGGER assignments_update_guard
BEFORE UPDATE OF quantity, order_item_id ON order_item_assignments
WHEN NEW.quantity + COALESCE((
  SELECT SUM(quantity) FROM order_item_assignments
  WHERE order_item_id = NEW.order_item_id AND id != OLD.id
), 0) > (SELECT quantity FROM order_items WHERE id = NEW.order_item_id)
BEGIN
  SELECT RAISE(ABORT, 'assignment_quantity');
END;

CREATE TRIGGER orders_confirmed_assignments
BEFORE UPDATE OF status ON orders
WHEN NEW.status = 'Confirmed'
  AND EXISTS (
    SELECT 1 FROM order_items oi
    WHERE oi.order_id = NEW.id
      AND oi.quantity != COALESCE((SELECT SUM(a.quantity) FROM order_item_assignments a WHERE a.order_item_id = oi.id), 0)
  )
BEGIN
  SELECT RAISE(ABORT, 'assignment_sum');
END;

CREATE INDEX idx_variants_product ON variants(product_id);
CREATE INDEX idx_orders_status_expires ON orders(status, expires_at);
CREATE INDEX idx_orders_code ON orders(code);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_assignments_order_item ON order_item_assignments(order_item_id);
CREATE INDEX idx_movements_variant ON stock_movements(variant_id, created_at);
CREATE INDEX idx_sessions_user ON admin_sessions(user_id, expires_at);
```

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/schema.test.ts`
Expected: PASS, including rollback on the second reservation.

Run: `npm test && npx astro check && npm run build`
Expected: PASS.

```bash
git rm wrangler.json
git add package.json package-lock.json tsconfig.json .gitignore .env.example wrangler.jsonc wrangler.test.jsonc migrations/0001_initial.sql vitest.config.ts vitest.workers.config.ts test/worker/setup.ts test/worker/schema.test.ts functions/_lib/env.ts functions/env.d.ts
git commit -m "feat: add Cloudflare runtime and D1 schema"
```

---

### Task 2: Domain model alignment

**Files:**
- Modify: `src/domain/types.ts`, `src/domain/pricing.ts`, `src/domain/orders.ts`, `src/domain/admin.ts`, `src/domain/availability.ts`, `src/domain/fixtures.ts`, `src/domain/index.ts`
- Test: `src/domain/pricing.test.ts`, `src/domain/orders.test.ts`, `src/domain/admin.test.ts`, `src/domain/availability.test.ts`, `src/components/order/model.test.ts`

**Interfaces:**
- Consumes: existing domain functions.
- Produces: `Product.price: Money`; `Variant` without `price`; `OrderStatus` includes `Expired`; `Order.expiresAt`; `VariantAssignment` includes `variantLabel` and `selectedBy`; `CustomKitLine.variantId?: string`; `productPrice(product): Money`; `allocateVariants(product, quantity, variantId?): VariantAssignment[] | null`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/domain/pricing.test.ts
import { describe, expect, it } from 'vitest';
import { productPrice } from './pricing';
import type { Product } from './types';

const product: Product = {
  id: 'p1', name: 'Crema', price: 2500, active: true,
  variants: [
    { id: 'v1', productId: 'p1', label: 'Coco', stock: 2, reserved: 0 },
    { id: 'v2', productId: 'p1', label: 'Vainilla', stock: 1, reserved: 0 },
  ],
};

describe('productPrice', () => {
  it('returns the single product price', () => {
    expect(productPrice(product)).toBe(2500);
  });
});
```

```ts
// src/domain/orders.test.ts (add)
it('allocates only available variants and reports an incomplete allocation', () => {
  const product: Product = {
    id: 'p1', name: 'Crema', price: 1000, active: true,
    variants: [
      { id: 'v1', productId: 'p1', label: 'Coco', stock: 1, reserved: 1 },
      { id: 'v2', productId: 'p1', label: 'Vainilla', stock: 2, reserved: 0 },
    ],
  };
  expect(allocateVariants(product, 2)).toEqual([{ variantId: 'v2', variantLabel: 'Vainilla', quantity: 2, selectedBy: 'system' }]);
  expect(allocateVariants(product, 3)).toBeNull();
  expect(allocateVariants(product, 1, 'v2')).toEqual([{ variantId: 'v2', variantLabel: 'Vainilla', quantity: 1, selectedBy: 'customer' }]);
  expect(allocateVariants(product, 1, 'v1')).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/domain/pricing.test.ts src/domain/orders.test.ts`
Expected: FAIL because `Product.price` and `allocateVariants` do not exist.

- [ ] **Step 3: Implement the type and pricing changes**

```ts
export interface Variant {
  id: string;
  productId: string;
  label: string;
  photo?: string;
  stock: number;
  reserved: number;
}

export interface Product {
  id: string;
  name: string;
  description?: string;
  category?: string;
  price: Money;
  active: boolean;
  example?: boolean;
  photo?: string;
  variants: Variant[];
}

export type OrderStatus = 'Pending' | 'Confirmed' | 'Assembled' | 'Delivered' | 'Cancelled' | 'Expired';

export interface VariantAssignment {
  variantId: string;
  variantLabel: string;
  quantity: number;
  selectedBy: 'customer' | 'system' | 'admin';
}

export interface CustomKitLine {
  productId: string;
  quantity: number;
  variantId?: string;
}
```

```ts
export function productPrice(product: Product): Money {
  return product.price;
}
```

Update `allocateVariants` in `src/domain/orders.ts`:

```ts
export function allocateVariants(product: Product, quantity: number, variantId?: string): VariantAssignment[] | null {
  if (variantId) {
    const variant = product.variants.find((candidate) => candidate.id === variantId);
    if (!variant || variant.stock - variant.reserved < quantity) return null;
    return [{ variantId: variant.id, variantLabel: variant.label, quantity, selectedBy: 'customer' }];
  }
  const available = product.variants
    .map((variant) => ({ variant, count: Math.max(0, variant.stock - variant.reserved) }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.variant.label.localeCompare(b.variant.label));
  let remaining = quantity;
  const result: VariantAssignment[] = [];
  for (const entry of available) {
    if (remaining === 0) break;
    const take = Math.min(remaining, entry.count);
    result.push({ variantId: entry.variant.id, variantLabel: entry.variant.label, quantity: take, selectedBy: 'system' });
    remaining -= take;
  }
  return remaining === 0 ? result : null;
}
```

Update every fixture and test product to include `price` and remove `Variant.price`. Update `ProductCard`, `BoxPanel`, `CatalogForms`, and order model in later tasks; for this task, fix compile errors with `productPrice` and product-level price only.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test && npx astro check`
Expected: PASS. If `astro check` reports UI files that still read `variant.price`, change them to `product.price` now.

- [ ] **Step 5: Commit**

```bash
git add src/domain src/components/order/model.test.ts
git commit -m "refactor: model one price per product and variant allocation"
```

---

### Task 3: HMAC password verifier, sessions, and rate limiting

**Files:**
- Create: `functions/_lib/auth/password.ts`, `functions/_lib/auth/session.ts`, `functions/_lib/auth/rateLimit.ts`, `functions/_lib/http.ts`
- Test: `test/worker/auth.test.ts`

**Interfaces:**
- Consumes: `Env`, `admin_users`, `admin_sessions`, `auth_attempts`.
- Produces: `createPasswordVerifier(password, pepper): Promise<{ salt: string; verifier: string; scheme: 'hmac-sha256-v1' }>`; `verifyPassword(password, row, pepper): Promise<boolean>`; `createSession(db, userId, request, now): Promise<{ token: string; expiresAt: string }>`; `readSession(db, request, now): Promise<AuthUser | null>`; `consumeLoginAttempt(db, scope, identifier, now): Promise<{ allowed: boolean; retryAfterSeconds: number }>`; `recordLoginFailure(db, scope, identifier, now): Promise<void>`; `clearLoginFailures(db, scope, identifier): Promise<void>`.

- [ ] **Step 1: Write failing tests**

```ts
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPasswordVerifier, verifyPassword } from '../../functions/_lib/auth/password';
import { createSession, readSession, revokeSession } from '../../functions/_lib/auth/session';
import { resetDb } from './setup';

const PEPPER = 'test-pepper-with-at-least-32-bytes';
beforeEach(resetDb);

it('stores no plaintext and verifies the right password only', async () => {
  const verifier = await createPasswordVerifier('correct horse', PEPPER);
  expect(verifier.verifier).not.toContain('correct horse');
  expect(await verifyPassword('correct horse', verifier, PEPPER)).toBe(true);
  expect(await verifyPassword('wrong', verifier, PEPPER)).toBe(false);
  expect(await verifyPassword('correct horse', verifier, 'wrong-pepper')).toBe(false);
});

it('creates, reads, and revokes a session', async () => {
  await env.DB.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES ('u1', 'ana', 'hmac-sha256-v1', 'salt', 'verifier', 'superadmin', 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
  ).run();
  const request = new Request('https://amikit.test/api/auth/login', { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
  const created = await createSession(env.DB, 'u1', request, new Date('2026-12-04T00:00:00.000Z'));
  const authRequest = new Request('https://amikit.test/api/auth/session', {
    headers: { Cookie: `__Host-amikit_session=${created.token}` },
  });
  expect((await readSession(env.DB, authRequest, new Date('2026-12-04T01:00:00.000Z')))?.username).toBe('ana');
  await revokeSession(env.DB, created.token, new Date('2026-12-04T01:00:00.000Z'));
  expect(await readSession(env.DB, authRequest, new Date('2026-12-04T01:00:00.000Z'))).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts`
Expected: FAIL because the auth modules do not exist.

- [ ] **Step 3: Implement the verifier and session helpers**

```ts
// functions/_lib/auth/password.ts
const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function hmac(pepper: string, salt: string, password: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${salt}\0${password}`));
  return toBase64(new Uint8Array(signature));
}

export async function createPasswordVerifier(password: string, pepper: string) {
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, verifier: await hmac(pepper, salt, password), scheme: 'hmac-sha256-v1' as const };
}

export async function verifyPassword(
  password: string,
  row: { password_salt: string; password_verifier: string; password_scheme: string },
  pepper: string,
): Promise<boolean> {
  if (row.password_scheme !== 'hmac-sha256-v1') return false;
  const candidate = fromBase64(await hmac(pepper, row.password_salt, password));
  const expected = fromBase64(row.password_verifier);
  if (candidate.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i++) diff |= candidate[i] ^ expected[i];
  return diff === 0;
}
```

Session helpers use `crypto.randomUUID()` for the raw token and SHA-256 for `token_hash`. Store `ip_hash = SHA-256(CF-Connecting-IP)` and `user_agent`; never store the raw IP. `createSession` expires after 8 hours. `readSession` joins `admin_users`, rejects `active = 0`, `revoked_at IS NOT NULL`, and `expires_at <= now`.

`sessionCookie(token, expiresAt, secure)` uses `__Host-amikit_session` with `Secure; HttpOnly; SameSite=Lax; Path=/` when `secure` is true, and `amikit_session` with `HttpOnly; SameSite=Lax; Path=/` for local `http://` development and E2E. `readSession` accepts both names. `http.ts` exports `assertSameOrigin(request)` that rejects mutations when `Origin` is present and does not match the request URL origin; admin middleware calls it before every mutation.

Rate limit helper uses one row per scope/identifier with a 15-minute window:

```ts
export async function consumeLoginAttempt(db: D1Database, scope: 'username' | 'ip', identifier: string, now: Date) {
  const nowIso = now.toISOString();
  const row = await db.prepare(`SELECT window_start, failures, blocked_until FROM auth_attempts WHERE scope = ? AND identifier = ?`)
    .bind(scope, identifier).first<{ window_start: string; failures: number; blocked_until: string | null }>();
  if (row?.blocked_until && row.blocked_until > nowIso) {
    return { allowed: false, retryAfterSeconds: Math.ceil((Date.parse(row.blocked_until) - now.getTime()) / 1000) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
```

`recordLoginFailure` upserts and increments; five failures for username or twenty for IP set `blocked_until` to now plus 15 minutes. `clearLoginFailures` deletes the username row.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts && npm test && npx astro check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add functions/_lib/auth functions/_lib/http.ts test/worker/auth.test.ts
git commit -m "feat: add keyed password verification and admin sessions"
```

---

### Task 4: Auth routes, admin users, and superadmin bootstrap

**Files:**
- Create: `functions/api/auth/login.ts`, `functions/api/auth/logout.ts`, `functions/api/auth/session.ts`, `functions/api/admin/_middleware.ts`, `functions/api/admin/users/index.ts`, `functions/api/admin/users/[id].ts`, `functions/api/admin/users/[id]/password.ts`, `functions/_lib/db/users.ts`, `scripts/create-superadmin.mjs`
- Test: `test/worker/auth.test.ts` (add route and role cases)

**Interfaces:**
- Consumes: Task 3 helpers.
- Produces: `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session`; `requireAdmin(context): Promise<AuthUser>`; `requireSuperadmin(context): Promise<AuthUser>`; `GET/POST /api/admin/users`; `PATCH /api/admin/users/:id`; `POST /api/admin/users/:id/password`.

- [ ] **Step 1: Write failing route tests**

```ts
it('returns a generic error for unknown users and throttles repeated failures', async () => {
  const login = async (password: string) => {
    const response = await onRequestPost({
      request: new Request('https://amikit.test/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({ username: 'nobody', password }),
      }),
      env,
    } as never);
    return { status: response.status, body: await response.json() };
  };
  for (let i = 0; i < 5; i++) expect((await login('wrong')).status).toBe(401);
  const blocked = await login('wrong');
  expect(blocked.status).toBe(429);
  expect(JSON.stringify(blocked.body)).not.toContain('nobody');
});

it('forbids admin from creating users', async () => {
  const response = await onRequestPost({
    request: new Request('https://amikit.test/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'nuevo', password: 'secret' }),
    }),
    env,
  } as never);
  expect(response.status).toBe(403);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts`
Expected: FAIL because the route modules do not exist.

- [ ] **Step 3: Implement login/logout/session routes**

`functions/api/auth/login.ts`:

```ts
import type { Env } from '../../_lib/env';
import { jsonError, jsonOk, readJson } from '../../_lib/http';
import { verifyPassword } from '../../_lib/auth/password';
import { createSession, sessionCookie } from '../../_lib/auth/session';
import { clearLoginFailures, consumeLoginAttempt, recordLoginFailure } from '../../_lib/auth/rateLimit';

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readJson<{ username?: string; password?: string }>(request);
  const username = body.username?.trim().toLowerCase() ?? '';
  const password = body.password ?? '';
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!username || !password) return jsonError(400, 'invalid_credentials');

  const usernameLimit = await consumeLoginAttempt(env.DB, 'username', username, new Date());
  const ipLimit = await consumeLoginAttempt(env.DB, 'ip', ip, new Date());
  if (!usernameLimit.allowed || !ipLimit.allowed) return jsonError(429, 'too_many_attempts');

  const user = await env.DB.prepare(
    `SELECT id, username, role, active, password_scheme, password_salt, password_verifier
     FROM admin_users WHERE username = ?`,
  ).bind(username).first<{ id: string; username: string; role: string; active: number; password_scheme: string; password_salt: string; password_verifier: string }>();
  if (!user || user.active !== 1 || !(await verifyPassword(password, user, env.SESSION_PEPPER))) {
    await recordLoginFailure(env.DB, 'username', username, new Date());
    await recordLoginFailure(env.DB, 'ip', ip, new Date());
    return jsonError(401, 'invalid_credentials');
  }

  await clearLoginFailures(env.DB, 'username', username);
  const session = await createSession(env.DB, String(user.id), request, new Date());
  return jsonOk(
    { user: { id: user.id, username: user.username, role: user.role } },
    { headers: { 'Set-Cookie': sessionCookie(session.token, session.expiresAt, env.ENVIRONMENT === 'production' || env.ENVIRONMENT === 'preview') } },
  );
};
```

`logout.ts` revokes the current session and clears the cookie with `Max-Age=0`. `session.ts` returns `{ user }` or `401`. `admin/_middleware.ts` calls `requireAdmin` and returns `context.next()`; `requireSuperadmin` returns `403` for role `admin`.

- [ ] **Step 4: Implement user management and bootstrap**

`users/index.ts` and `[id].ts` use `createPasswordVerifier` for new passwords and resets. Only `superadmin` routes may create users, change roles, deactivate users, or reset passwords. Reject deleting or deactivating the last active superadmin.

`scripts/create-superadmin.mjs` prompts for username/password with `node:readline/promises`, derives the verifier with `node:crypto` HMAC using `SESSION_PEPPER`, writes a temporary SQL file with parameter-safe values, runs `npx wrangler d1 execute amikit-db --remote --file <temp>`, and deletes the temporary file in `finally`. It must never print the password or pepper.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/auth.test.ts && npm test && npx astro check`
Expected: PASS.

```bash
git add functions/api/auth functions/api/admin functions/_lib/db/users.ts scripts/create-superadmin.mjs test/worker/auth.test.ts
git commit -m "feat: add username login and superadmin user management"
```

---

### Task 5: Public catalog service and API

**Files:**
- Create: `functions/_lib/db/catalog.ts`, `functions/_lib/db/appState.ts`, `functions/api/catalog.ts`, `functions/api/images/[...key].ts`
- Test: `test/worker/catalog.test.ts`

**Interfaces:**
- Consumes: `Env`, Task 1 schema.
- Produces: `listPublicCatalog(db): Promise<PublicCatalog>`; `getPublicKit(db, id): Promise<PublicKit | null>`; `isMaintenance(db): Promise<boolean>`; `GET /api/catalog`; `GET /api/images/<key>`.

- [ ] **Step 1: Write failing tests**

```ts
it('hides zero-available variants and inactive products', async () => {
  await resetDb();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO products (id, name, price, active, created_at, updated_at) VALUES ('p1', 'Crema', 1000, 1, '2026-12-04T00:00:00Z', '2026-12-04T00:00:00Z')`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v1', 'p1', 'Coco', 1, 1, 1, 0)`),
    env.DB.prepare(`INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES ('v2', 'p1', 'Vainilla', 2, 0, 1, 1)`),
  ]);
  const catalog = await listPublicCatalog(env.DB);
  expect(catalog.products[0].variants.map((v) => v.label)).toEqual(['Vainilla']);
});

it('returns 503 while maintenance mode is on', async () => {
  await resetDb();
  await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
  const response = await onRequestGet({
    request: new Request('https://amikit.test/api/catalog'),
    env,
  } as never);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: 'maintenance' });
});

it('serves an R2 image with immutable cache headers', async () => {
  await env.IMAGES.put('products/test.webp', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/webp' } });
  const response = await onRequestGet({
    request: new Request('https://amikit.test/api/images/products/test.webp'),
    env,
    params: { key: ['products', 'test.webp'] },
  } as never);
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/webp');
  expect(response.headers.get('Cache-Control')).toContain('immutable');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts`
Expected: FAIL because catalog and image routes do not exist.

- [ ] **Step 3: Implement catalog queries**

`listPublicCatalog` reads active products and their active variants, computes `available = stock - reserved`, drops variants with `available <= 0`, and drops products with no visible variants. It reads active kits, their recipe rows, and computes `available` using the same product availability. Return the existing domain shapes so the UI can keep using `availableStock`, `kitAvailability`, and `productPrice`.

```ts
export interface PublicCatalog {
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}
```

Use one `db.batch()` for the three reads. Never return stock for inactive products. `isMaintenance(db)` reads `app_state` and returns true when `maintenance_mode = 'on'`.

- [ ] **Step 4: Implement API adapters**

`functions/api/catalog.ts` returns `503 { error: 'maintenance' }` while maintenance is on; otherwise it returns `jsonOk(await listPublicCatalog(env.DB), { headers: { 'Cache-Control': 'no-store' } })` so stock is never cached stale. `functions/api/images/[...key].ts` validates the key starts with `products/` or `kits/`, rejects `..`, calls `env.IMAGES.get(key)`, writes HTTP metadata, sets `Cache-Control: public, max-age=31536000, immutable`, and returns `404` when the object is missing.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts && npm test && npx astro check`
Expected: PASS.

```bash
git add functions/_lib/db/catalog.ts functions/_lib/db/appState.ts functions/api/catalog.ts functions/api/images test/worker/catalog.test.ts
git commit -m "feat: expose dynamic public catalog and images"
```

---

### Task 6: R2 uploads and admin catalog lifecycle

**Files:**
- Create: `functions/api/admin/uploads.ts`, `functions/api/admin/catalog.ts`, `functions/api/admin/products/index.ts`, `functions/api/admin/products/[id].ts`, `functions/api/admin/kits/index.ts`, `functions/api/admin/kits/[id].ts`, `functions/_lib/db/catalogAdmin.ts`
- Modify: `functions/_lib/db/catalog.ts` if shared mappers are needed, `src/components/admin/CatalogForms.tsx`, `src/components/admin/photo.ts`, `src/components/admin/CatalogPage.tsx`.
- Test: `test/worker/catalog.test.ts` (add upload/lifecycle cases)

**Interfaces:**
- Consumes: Task 4 admin middleware; Task 5 catalog mappers.
- Produces: `POST /api/admin/uploads` returning `{ key, url }`; admin catalog CRUD; `DELETE /api/admin/products/:id` with history guards; deactivation/reactivation.

- [ ] **Step 1: Write failing tests**

```ts
it('rejects a PNG upload even with a valid signature', async () => {
  const form = new FormData();
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  form.set('file', new File([png], 'photo.png', { type: 'image/png' }));
  const response = await onRequestPost({
    request: new Request('https://amikit.test/api/admin/uploads', {
      method: 'POST', headers: { Cookie: superadminCookie }, body: form,
    }),
    env,
  } as never);
  expect(response.status).toBe(415);
});

it('blocks deletion when a product has stock history', async () => {
  await seedVariant({ id: 'v1', stock: 1, reserved: 0 });
  await env.DB.prepare(`INSERT INTO stock_movements (id, variant_id, reason, stock_delta, reserved_delta, created_at) VALUES ('m1', 'v1', 'load', 1, 0, '2026-12-04T00:00:00Z')`).run();
  const response = await onRequestDelete({
    request: new Request('https://amikit.test/api/admin/products/p1', { method: 'DELETE', headers: { Cookie: superadminCookie } }),
    env,
    params: { id: 'p1' },
  } as never);
  expect(response.status).toBe(409);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts`
Expected: FAIL because upload and admin catalog routes do not exist.

- [ ] **Step 3: Implement upload validation and storage**

Accept `multipart/form-data` with one `file` field. Enforce a 1 MiB (1,048,576-byte) limit. Accept only JPEG (`FF D8 FF`) and WebP (`RIFF....WEBP`); reject PNG and every other type with `415` even when the declared content type says image. Oversized files return `413`. Map to `.jpg` or `.webp`. Generate `products/<uuid>.<ext>` or `kits/<uuid>.<ext>` from a required `kind` form field. Store with `env.IMAGES.put(key, bytes, { httpMetadata: { contentType } })`. Return `{ key, url: `/api/images/${key}` }`. The browser client resizes to at most 2000 px on the longest side and re-encodes before upload; the server still enforces the byte and signature limits.

- [ ] **Step 4: Implement lifecycle rules**

Product create/update accepts name, description, price, active, image key, and variants. Variants are upserted by ID; new variants start with stock from the form and a `load` movement. Product price is one value. Kit create/update replaces kit items in the same batch.

Deletion checks, in order:
1. Any `order_items.product_id` or `order_item_assignments` through the product variants -> `409 history_exists`.
2. Any `stock_movements` for its variants -> `409 history_exists`.
3. Any `kit_items.product_id` -> `409 kit_reference`.
4. Otherwise delete variants, product, and enqueue image keys in `r2_cleanup_queue`.

Deactivation checks active kit references and returns `409 kit_reference` if found. Reactivation is always allowed.

`CatalogForms` replaces the data-URL conversion in `photo.ts` with a multipart upload to `/api/admin/uploads`, shows upload progress and explicit errors, and stores the returned `key` in the product or kit payload. Preview images use `/api/images/<key>`. Never write base64 image data to D1 or `localStorage`.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts && npm test && npx astro check`
Expected: PASS.

```bash
git add functions/api/admin functions/_lib/db/catalogAdmin.ts src/components/admin test/worker/catalog.test.ts
git commit -m "feat: add R2 uploads and safe catalog lifecycle"
```

---

### Task 6b: Image policy hardening and optional variant photos

**Files:**
- Modify: `functions/api/admin/uploads.ts`, `functions/_lib/db/catalogAdmin.ts`, `src/components/admin/photo.ts`, `src/components/admin/CatalogForms.tsx`, `src/components/builder/ProductCard.tsx`
- Test: `test/worker/catalog.test.ts`

**Interfaces:**
- Produces: 1 MiB/JPEG-WebP upload enforcement; optional product, kit, and variant images; selected-variant photo with product-photo fallback.

- [ ] **Step 1: Tighten server validation**

Enforce the 1 MiB limit and JPEG/WebP signatures from Task 6. Reject PNG even when the signature is valid. Keep the admin-only check and R2 key generation; accept only `.jpg`, `.jpeg`, and `.webp` in image-key validation.

- [ ] **Step 2: Optimize in the browser**

`photo.ts` decodes the selected image, resizes it to at most 2000 px on the longest side, and re-encodes it as WebP before upload. If the result still exceeds 1 MiB, retry at lower quality and then reject with a clear error. Reject unsupported source types instead of silently uploading them.

- [ ] **Step 3: Add optional entity images**

`CatalogForms` accepts JPEG/WebP for products, kits, and each variant. Every image field is optional. A variant can be saved without a photo; when present, it is stored as the variant image key and previewed through `/api/images/<key>`.

- [ ] **Step 4: Use the selected variant photo**

`ProductCard` renders the selected variant's photo when it exists, falls back to the product photo, and finally to the first available variant photo. Do not assume a `.webp` sibling exists for a `.jpg` key; render the stored URL directly.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/catalog.test.ts && npm test && npx astro check && npm run build`
Expected: PASS.

```bash
git add functions/api/admin/uploads.ts functions/_lib/db/catalogAdmin.ts src/components/admin/photo.ts src/components/admin/CatalogForms.tsx src/components/builder/ProductCard.tsx test/worker/catalog.test.ts
git commit -m "feat: enforce image limits and optional variant photos"
```

---

### Task 7: Browser API repository and dynamic public UI

**Files:**
- Create: `src/data/api.ts`, `src/data/apiRepository.ts`, `src/components/catalog/PublicKits.tsx`, `src/components/catalog/PublicHomeKits.tsx`, `src/components/catalog/PublicKitDetail.tsx`, `public/_redirects`
- Modify: `src/data/index.ts`, `src/components/builder/Builder.tsx`, `src/pages/index.astro`, `src/pages/kits/index.astro`, `src/pages/armar.astro`, `src/components/order/OrderPage.tsx`, `src/components/order/ConfirmationPage.tsx`
- Delete: `src/pages/kits/[id].astro`
- Test: `src/data/apiRepository.test.ts`

**Interfaces:**
- Consumes: `GET /api/catalog`, public API shapes.
- Produces: `createRepository(): Repository` backed by `ApiRepository`; `ApiError` with `status`, `code`, `message`; client components with `loading`, `error`, and `empty` states.

- [ ] **Step 1: Write failing repository tests**

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRepository } from './apiRepository';

afterEach(() => vi.restoreAllMocks());

it('throws an explicit error instead of falling back to seed data', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 })));
  const repo = new ApiRepository('/api');
  await expect(repo.listProducts()).rejects.toMatchObject({ status: 503, code: 'unavailable' });
});

it('maps the public catalog response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
    products: [{ id: 'p1', name: 'Crema', price: 1000, active: true, variants: [] }],
    kits: [], kitItems: [],
  }), { status: 200 })));
  const repo = new ApiRepository('/api');
  await expect(repo.listProducts()).resolves.toHaveLength(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/data/apiRepository.test.ts`
Expected: FAIL because `ApiRepository` does not exist.

- [ ] **Step 3: Implement the API repository**

`src/data/api.ts` exposes:

```ts
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, body?.error ?? 'request_failed', body?.message ?? 'No pudimos completar la operación.');
  return body as T;
}
```

`ApiRepository` implements every `Repository` method against `/api`. `listProducts`, `listKits`, `listKitItems` share one cached catalog request per page load. `saveProduct`, `saveKit`, `saveOrder`, `saveStockMovements` call admin endpoints and throw `ApiError` on failure. `reset` calls `POST /api/admin/reset`. `src/data/index.ts` returns `new ApiRepository('/api')`.

- [ ] **Step 4: Replace seed-backed public pages**

`Builder` removes the `initialProducts` prop and the seed fallback. It calls `repository.listProducts()` and shows a visible `No pudimos cargar el catálogo` panel with a retry button when it fails. `ProductCard` uses `product.price` and no “Desde” or variant-price comparison. Add a variant picker inside `ProductCard`: render one button per available variant, require a selection before adding an individual product, and pass `{ productId, quantity, variantId }` in `CustomKitLine`. For kit recipes, the picker is optional and the line is added without `variantId` so the server allocates. `armar.astro` renders `<Builder client:load />`.

`PublicKits` fetches `/api/catalog` in `useEffect`, renders the existing kit card markup from data, and shows explicit loading/error/empty states. `PublicKitDetail` reads the kit id from `window.location.pathname`, fetches `/api/catalog`, finds the kit, and renders the existing detail layout; unknown or inactive kits show the existing “Ese kit ya no está” state. `kits/index.astro` renders `<PublicKits client:load />`; when the path is `/kits/<id>`, `PublicKits` delegates to `PublicKitDetail`. Add `public/_redirects` with `/kits/* /kits/index.html 200` so Cloudflare Pages serves the client-rendered detail route without Astro SSR. Delete `src/pages/kits/[id].astro` so the build does not require `getStaticPaths` for dynamic products.

`OrderPage` and `ConfirmationPage` use the API repository. `OrderPage` sends a generated idempotency key from `sessionStorage` (or `crypto.randomUUID()` when unavailable) and redirects to `/pedido/confirmado?token=<confirmationToken>`. `ConfirmationPage` reads `token`, calls `GET /api/orders/confirmation?token=...`, and never looks up orders by code.

- [ ] **Step 5: Run tests and commit**

Run: `npm test && npx astro check && npm run build`
Expected: PASS. The build must contain no `seed` import in public pages; verify with `rg "data/seed" src/pages src/components/builder`.

```bash
git add src/data src/components/catalog src/components/builder src/components/order src/pages public/_redirects
git commit -m "feat: load the public store from the production API"
```

---

### Task 8: Checkout transaction and confirmation token

**Files:**
- Create: `functions/_lib/db/orders.ts`, `functions/api/orders/index.ts`, `functions/api/orders/confirmation.ts`
- Modify: `src/domain/orders.ts`, `src/data/orderFlow.ts`, `src/components/order/OrderPage.tsx`
- Test: `test/worker/orders.test.ts`

**Interfaces:**
- Consumes: catalog tables, `stock_movements` triggers, `orders` constraints.
- Produces: `createOrder(db, input): Promise<CreatedOrder | OrderError>`; `POST /api/orders`; `GET /api/orders/confirmation?token=...`; `CreatedOrder` includes `order` and `confirmationToken`.

- [ ] **Step 1: Write failing checkout tests**

```ts
it('creates one order and reserves variants atomically', async () => {
  await seedCatalogForCheckout();
  const input = checkoutInput({ idempotencyKey: 'checkout-1', quantity: 1 });
  const created = await createOrder(env.DB, input);
  expect(created.ok).toBe(true);
  const stock = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first();
  expect(stock).toEqual({ stock: 2, reserved: 1 });
});

it('returns the existing order for a retried idempotency key', async () => {
  await seedCatalogForCheckout();
  const input = checkoutInput({ idempotencyKey: 'checkout-retry', quantity: 1 });
  const first = await createOrder(env.DB, input);
  const second = await createOrder(env.DB, input);
  expect(first.ok && second.ok && first.order.id === second.order.id).toBe(true);
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>();
  expect(count?.n).toBe(1);
});

it('allows only one of two competing checkouts for the last unit', async () => {
  await seedCatalogForCheckout({ stock: 1 });
  const results = await Promise.all([
    createOrder(env.DB, checkoutInput({ idempotencyKey: 'race-a', quantity: 1 })),
    createOrder(env.DB, checkoutInput({ idempotencyKey: 'race-b', quantity: 1 })),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.filter((result) => !result.ok && result.code === 'insufficient_stock')).toHaveLength(1);
});

it('uses a customer-selected variant and requires one for custom lines', async () => {
  await seedCatalogForCheckout();
  const selected = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'selected-1', quantity: 1, variantId: 'v2' }));
  expect(selected.ok).toBe(true);
  const assignment = await env.DB.prepare(`SELECT variant_id FROM order_item_assignments`).first();
  expect(assignment).toEqual({ variant_id: 'v2' });
  const missing = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'selected-2', quantity: 1, variantId: undefined }));
  expect(missing).toEqual({ ok: false, code: 'variant_required' });
});

it('rejects checkout while maintenance mode is on', async () => {
  await seedCatalogForCheckout();
  await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
  const result = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'maintenance-1', quantity: 1 }));
  expect(result).toEqual({ ok: false, code: 'maintenance' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts`
Expected: FAIL because `createOrder` does not exist.

- [ ] **Step 3: Implement the pure snapshot and allocation**

`src/domain/orders.ts` exports `buildOrderDraft(input): OrderDraft`:

```ts
export interface OrderDraft {
  kind: 'kit' | 'custom';
  kitTemplateId?: string;
  kitName?: string;
  kitPrice?: number;
  items: Array<{ productId: string; productName: string; quantity: number; unitPrice: number; lineTotal: number; assignments: VariantAssignment[] }>;
  total: number;
}

export function buildOrderDraft(input: {
  source: { type: 'kit'; kitId: string } | { type: 'custom' };
  lines: CustomKitLine[];
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}): { ok: true; draft: OrderDraft } | { ok: false; code: 'unknown_product' | 'unknown_kit' | 'insufficient_stock' | 'variant_required' } {
  const productsById = new Map(input.products.map((product) => [product.id, product]));
  const kit = input.source.type === 'kit' ? input.kits.find((candidate) => candidate.id === input.source.kitId && candidate.active) : undefined;
  if (input.source.type === 'kit' && !kit) return { ok: false, code: 'unknown_kit' };
  const rawLines = input.source.type === 'kit'
    ? input.kitItems.filter((item) => item.kitId === kit!.id).map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        variantId: input.lines.find((line) => line.productId === item.productId)?.variantId,
      }))
    : input.lines;
  const lines = [...rawLines.reduce((map, line) => {
    const current = map.get(line.productId);
    map.set(line.productId, {
      productId: line.productId,
      quantity: (current?.quantity ?? 0) + line.quantity,
      variantId: line.variantId ?? current?.variantId,
    });
    return map;
  }, new Map<string, CustomKitLine>()).values()];
  const items = [];
  for (const line of lines) {
    const product = productsById.get(line.productId);
    if (!product || !product.active) return { ok: false, code: 'unknown_product' };
    if (input.source.type === 'custom' && !line.variantId) return { ok: false, code: 'variant_required' };
    const assignments = allocateVariants(product, line.quantity, line.variantId);
    if (!assignments) return { ok: false, code: 'insufficient_stock' };
    items.push({
      productId: product.id,
      productName: product.name,
      quantity: line.quantity,
      unitPrice: product.price,
      lineTotal: product.price * line.quantity,
      assignments,
    });
  }
  const total = input.source.type === 'kit' && kit ? kit.price : items.reduce((sum, item) => sum + item.lineTotal, 0);
  return { ok: true, draft: { kind: input.source.type, kitTemplateId: kit?.id, kitName: kit?.name, kitPrice: kit?.price, items, total } };
}
```

- [ ] **Step 4: Implement the D1 transaction**

`createOrder` first checks `isMaintenance(db)` and returns `{ ok: false, code: 'maintenance' }` when the store is closed. It then checks `orders.idempotency_key`; if found, returns the existing order and a new confirmation token hash lookup is not needed because the raw token is not recoverable. Return `{ ok: true, order, confirmationToken: null, replayed: true }` for retries and make the client display the existing order without a new WhatsApp auto-open.

For a new order:
1. Build the draft from current D1 catalog rows.
2. Generate `orderId`, `code` with `generateOrderCode(() => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32)` from `src/domain/orderCode.ts`, `confirmationToken` (`crypto.randomUUID()`), `tokenHash = SHA-256(confirmationToken)`, `now`, `expiresAt = now + 24h`.
3. Build one `env.DB.batch([...])` containing the order insert, every order item insert, every assignment insert, and every reserve movement insert.
4. Use movement IDs `reserve:<orderId>:<variantId>` and `INSERT OR IGNORE` is not used for the first attempt; a duplicate id must fail the transaction.
5. On a constraint error containing `stock_invariant`, return `{ ok: false, code: 'insufficient_stock' }`.
6. On a unique idempotency or code collision error, re-read by key and return the existing order; retry code generation only for a code collision.
7. Return `{ ok: true, order, confirmationToken, replayed: false }`.

The API adapter returns `201` for new orders and `200` for replayed orders. `GET /api/orders/confirmation` hashes the token, joins order items and assignments, and returns the frozen snapshot. It never returns an order for an invalid token.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts && npm test && npx astro check`
Expected: PASS, including the concurrency test.

```bash
git add functions/_lib/db/orders.ts functions/api/orders src/domain/orders.ts src/data/orderFlow.ts src/components/order/OrderPage.tsx test/worker/orders.test.ts
git commit -m "feat: create orders and reserve stock atomically"
```

---

### Task 9: Admin orders, transitions, and reassignment

**Files:**
- Create: `functions/api/admin/orders/index.ts`, `functions/api/admin/orders/[id]/status.ts`, `functions/api/admin/orders/[id]/assignments.ts`
- Modify: `functions/_lib/db/orders.ts`, `src/components/admin/OrdersPage.tsx`, `src/components/admin/OrderDetail.tsx`, `src/components/admin/useAdminData.ts`, `src/data/adminActions.ts`
- Test: `test/worker/orders.test.ts` (add transitions and reassignment cases)

**Interfaces:**
- Consumes: Task 8 order transaction helpers.
- Produces: `GET /api/admin/orders`; `POST /api/admin/orders/:id/status` with `{ status: 'Confirmed' | 'Assembled' | 'Delivered' | 'Cancelled' }`; `POST /api/admin/orders/:id/assignments` with replacement assignments; `transitionOrder(db, id, next, actorId, now)`.

- [ ] **Step 1: Write failing tests**

```ts
it('releases reservations on cancellation and never releases twice', async () => {
  await seedCatalogForCheckout();
  const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'cancel-1', quantity: 1 }));
  if (!created.ok) throw new Error('seed order failed');
  await transitionOrder(env.DB, created.order.id, 'Cancelled', 'u1', new Date('2026-12-04T01:00:00Z'));
  await transitionOrder(env.DB, created.order.id, 'Cancelled', 'u1', new Date('2026-12-04T01:00:01Z'));
  const stock = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first();
  expect(stock).toEqual({ stock: 2, reserved: 0 });
});

it('reassigns a reservation in one transaction', async () => {
  await seedCatalogForCheckout();
  const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'reassign-1', quantity: 1 }));
  if (!created.ok) throw new Error('seed order failed');
  const result = await reassignOrder(env.DB, created.order.id, [{ variantId: 'v2', variantLabel: 'Vainilla', quantity: 1, selectedBy: 'admin' }], 'u1', new Date());
  expect(result.ok).toBe(true);
  const rows = await env.DB.prepare(`SELECT id, stock, reserved FROM variants ORDER BY id`).all();
  expect(rows.results).toEqual([
    { id: 'v1', stock: 2, reserved: 0 },
    { id: 'v2', stock: 2, reserved: 1 },
  ]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts`
Expected: FAIL because transition and reassignment helpers do not exist.

- [ ] **Step 3: Implement transitions with deterministic movements**

`transitionOrder` reads the current status, validates the state graph, and uses one batch with the expected status:

```sql
UPDATE orders
SET status = ?, updated_at = ?, confirmed_at = CASE WHEN ? = 'Confirmed' THEN ? ELSE confirmed_at END,
    assembled_at = CASE WHEN ? = 'Assembled' THEN ? ELSE assembled_at END,
    delivered_at = CASE WHEN ? = 'Delivered' THEN ? ELSE delivered_at END,
    cancelled_at = CASE WHEN ? = 'Cancelled' THEN ? ELSE cancelled_at END,
    expired_at = CASE WHEN ? = 'Expired' THEN ? ELSE expired_at END
WHERE id = ? AND status = ?;
```

If the update changes zero rows, return `{ ok: false, code: 'invalid_transition' }` and do not insert movements. The API maps that code to `409`.

Then insert movements only when the new status is reachable:

```sql
INSERT OR IGNORE INTO stock_movements (id, variant_id, order_id, reason, stock_delta, reserved_delta, actor_user_id, created_at)
SELECT 'release:' || o.id || ':' || a.variant_id, a.variant_id, o.id, 'release', 0, -a.quantity, ?, ?
FROM orders o
JOIN order_items oi ON oi.order_id = o.id
JOIN order_item_assignments a ON a.order_item_id = oi.id
WHERE o.id = ? AND o.status IN ('Cancelled', 'Expired');
```

For `Delivered`, use `stock_delta = -a.quantity`, `reserved_delta = -a.quantity`, reason `deliver`, ID `deliver:<orderId>:<variantId>`. Confirmed requires the assignment-sum trigger to pass. Assembled has no stock movement. Reject transitions that are not `Pending -> Confirmed -> Assembled -> Delivered`, `Pending/Confirmed/Assembled -> Cancelled`, or `Pending -> Expired`.

- [ ] **Step 4: Implement reassignment and admin UI wiring**

`reassignOrder` validates that replacement quantities equal each order item quantity and that every target variant belongs to the item product and has availability. One batch runs in this exact order: insert `release` movements for old assignments (`reassign-release:<uuid>:<variantId>`), delete old assignment rows, insert the new assignment rows, then insert `reserve` movements for new assignments (`reassign-reserve:<uuid>:<variantId>`). Deleting before inserting keeps the assignment-sum trigger valid. The UUID is generated once per request so retries are safe only when the same request is replayed; the API requires a client idempotency key and stores it in `order_events`.

`useAdminData` loads admin orders from `/api/admin/orders` and no longer listens to `localStorage`. `OrdersPage` and `OrderDetail` call the admin APIs, display explicit errors, and refresh after each mutation. `adminActions.ts` becomes a thin client for those endpoints; remove `saveProducts` read-modify-write logic.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts && npm test && npx astro check`
Expected: PASS.

```bash
git add functions/api/admin/orders functions/_lib/db/orders.ts src/components/admin src/data/adminActions.ts test/worker/orders.test.ts
git commit -m "feat: manage order transitions and variant reassignment"
```

---

### Task 10: Admin stock adjustments

**Files:**
- Create: `functions/api/admin/stock.ts`, `functions/_lib/db/stock.ts`
- Modify: `src/components/admin/StockPage.tsx`, `src/data/adminActions.ts`
- Test: `test/worker/orders.test.ts` (add stock cases)

**Interfaces:**
- Consumes: `stock_movements` triggers.
- Produces: `POST /api/admin/stock` with `{ operationId, variantId, mode: 'delta' | 'set', amount, note }`; `adjustStock(db, input): Promise<{ ok: true } | { ok: false; code: 'below_reserved' | 'unknown_variant' }>`.

- [ ] **Step 1: Write failing tests**

```ts
it('rejects a manual adjustment that would leave stock below reserved', async () => {
  await seedVariant({ id: 'v1', stock: 3, reserved: 2 });
  const result = await adjustStock(env.DB, { operationId: 'stock-1', variantId: 'v1', mode: 'set', amount: 1, note: 'Recuento', actorId: 'u1', now: '2026-12-04T00:00:00Z' });
  expect(result).toEqual({ ok: false, code: 'below_reserved' });
});

it('records a valid adjustment as one movement', async () => {
  await seedVariant({ id: 'v1', stock: 3, reserved: 2 });
  const result = await adjustStock(env.DB, { operationId: 'stock-2', variantId: 'v1', mode: 'delta', amount: -1, note: 'Rotura', actorId: 'u1', now: '2026-12-04T00:00:00Z' });
  expect(result.ok).toBe(true);
  const row = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first();
  expect(row).toEqual({ stock: 2, reserved: 2 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts`
Expected: FAIL because `adjustStock` does not exist.

- [ ] **Step 3: Implement the adjustment service**

Read the variant, compute `nextStock = mode === 'delta' ? stock + amount : amount`, reject `nextStock < reserved`, and insert one movement with `stock_delta = nextStock - stock`, `reserved_delta = 0`, reason `load` when amount is positive and note starts with `Ingreso`, otherwise `adjust`. Use the idempotent ID `adjust:<operationId>` and `INSERT OR IGNORE`; a replayed request changes nothing. The movement trigger performs the actual update and enforces the invariant.

- [ ] **Step 4: Wire the stock page**

`StockPage` sends the adjustment to `/api/admin/stock`, displays the returned error for `below_reserved`, and reloads admin data from the API. Remove the client-side `adjustStockAction` mutation and any local product cloning.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/orders.test.ts && npm test && npx astro check`
Expected: PASS.

```bash
git add functions/api/admin/stock.ts functions/_lib/db/stock.ts src/components/admin/StockPage.tsx src/data/adminActions.ts test/worker/orders.test.ts
git commit -m "feat: enforce stock adjustments through D1"
```

---

### Task 11: 24-hour expiration Worker

**Files:**
- Create: `workers/expiration/wrangler.jsonc`, `workers/expiration/src/index.ts`, `functions/api/internal/expire.ts`, `functions/_lib/db/expiration.ts`
- Test: `test/worker/expiration.test.ts`

**Interfaces:**
- Consumes: Task 9 transition statements.
- Produces: `expirePendingOrders(db, now): Promise<{ expired: number }>`; `POST /api/internal/expire` guarded by `CRON_SECRET`; Cron Worker scheduled handler; `cron_runs` evidence.

- [ ] **Step 1: Write failing tests**

```ts
it('expires only pending orders past their deadline and is idempotent', async () => {
  await seedCatalogForCheckout();
  const created = await createOrder(env.DB, checkoutInput({ idempotencyKey: 'expire-1', quantity: 1 }));
  if (!created.ok) throw new Error('seed order failed');
  await env.DB.prepare(`UPDATE orders SET expires_at = '2026-12-03T00:00:00Z' WHERE id = ?`).bind(created.order.id).run();
  expect(await expirePendingOrders(env.DB, new Date('2026-12-04T00:00:00Z'))).toEqual({ expired: 1 });
  expect(await expirePendingOrders(env.DB, new Date('2026-12-04T00:01:00Z'))).toEqual({ expired: 0 });
  const stock = await env.DB.prepare(`SELECT stock, reserved FROM variants WHERE id = 'v1'`).first();
  expect(stock).toEqual({ stock: 2, reserved: 0 });
});

it('rejects the internal expiration endpoint without the cron secret', async () => {
  const response = await onRequestPost({
    request: new Request('https://amikit.test/api/internal/expire', { method: 'POST' }),
    env,
  } as never);
  expect(response.status).toBe(401);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/expiration.test.ts`
Expected: FAIL because the expiration helper does not exist.

- [ ] **Step 3: Implement expiration and cron**

`expirePendingOrders` selects pending orders with `expires_at <= now`, then for each order calls the same transition path with `Expired`. Record a `cron_runs` row with `status = 'running'` before work and `status = 'ok'` with `expired_count` after; on failure record `status = 'failed'` and `error_message` in `finally`. A single failing order must not stop the rest; continue and report the failure count in the run detail.

The Cron Worker does not bind D1. It calls a Pages Function with a shared secret, so the production database binding remains owned by Pages:

`functions/api/internal/expire.ts`:

```ts
import type { Env } from '../../_lib/env';
import { jsonError, jsonOk } from '../../_lib/http';
import { expirePendingOrders } from '../../_lib/db/expiration';

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const authorization = request.headers.get('Authorization') ?? '';
  if (!env.CRON_SECRET || authorization !== `Bearer ${env.CRON_SECRET}`) return jsonError(401, 'unauthorized');
  return jsonOk(await expirePendingOrders(env.DB, new Date()));
};
```

Add `CRON_SECRET: string` to `Env`.

`workers/expiration/wrangler.jsonc`:

```jsonc
{
  "$schema": "../../node_modules/wrangler/config-schema.json",
  "name": "amikit-expiration",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-30",
  "triggers": { "crons": ["*/15 * * * *"] }
}
```

`workers/expiration/src/index.ts` exports:

```ts
interface ExpirationEnv {
  APP_URL: string;
  CRON_SECRET: string;
}

export default {
  async scheduled(_controller: ScheduledController, env: ExpirationEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(fetch(`${env.APP_URL}/api/internal/expire`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    }));
  },
};
```

Set the Worker secret with `npx wrangler secret put CRON_SECRET --config workers/expiration/wrangler.jsonc`, using the same value stored on Pages.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/expiration.test.ts && npm test && npx astro check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add workers/expiration functions/_lib/db/expiration.ts functions/api/internal/expire.ts test/worker/expiration.test.ts
git commit -m "feat: expire pending orders with an idempotent cron worker"
```

---

### Task 12: Superadmin reset and demo removal

**Files:**
- Create: `functions/api/admin/reset.ts`, `functions/api/admin/maintenance.ts`, `functions/_lib/db/reset.ts`, `scripts/reset-r2-cleanup.mjs`
- Modify: `src/components/admin/AdminGate.tsx`, `src/components/admin/CatalogPage.tsx`, `src/config.ts`, `src/data/repository.ts`, `src/data/index.ts`, `.env.example`
- Test: `test/worker/reset.test.ts`

**Interfaces:**
- Consumes: all tables, R2 binding, superadmin session, `app_state`.
- Produces: `POST /api/admin/maintenance` with `{ enabled: boolean }`; `POST /api/admin/reset` with `{ password, confirmation: 'ELIMINAR DATOS' }`; `resetTestData(db, images, actorId, now)`; `AdminGate` real login.

- [ ] **Step 1: Write failing reset tests**

```ts
it('preserves only the current superadmin and maintenance event', async () => {
  await seedTwoAdminsAndBusinessData();
  await env.DB.prepare(`UPDATE app_state SET value = 'on' WHERE key = 'maintenance_mode'`).run();
  const result = await resetTestData(env.DB, env.IMAGES, 'superadmin-1', new Date('2026-12-04T00:00:00Z'));
  expect(result.ok).toBe(true);
  const users = await env.DB.prepare(`SELECT id, role FROM admin_users`).all();
  expect(users.results).toEqual([{ id: 'superadmin-1', role: 'superadmin' }]);
  const sessions = await env.DB.prepare(`SELECT user_id FROM admin_sessions`).all();
  expect(sessions.results).toEqual([{ user_id: 'superadmin-1' }]);
  const events = await env.DB.prepare(`SELECT action FROM maintenance_events`).all();
  expect(events.results).toEqual([{ action: 'test_data_reset' }]);
  const orders = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>();
  expect(orders?.n).toBe(0);
  const state = await env.DB.prepare(`SELECT value FROM app_state WHERE key = 'maintenance_mode'`).first<{ value: string }>();
  expect(state?.value).toBe('on');
});

it('refuses reset when maintenance mode is off', async () => {
  await seedTwoAdminsAndBusinessData();
  await expect(resetTestData(env.DB, env.IMAGES, 'superadmin-1', new Date())).resolves.toEqual({ ok: false, code: 'maintenance_required' });
});

it('forbids an admin from toggling maintenance mode', async () => {
  await seedTwoAdminsAndBusinessData();
  const response = await onRequestPost({
    request: new Request('https://amikit.test/api/admin/maintenance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ enabled: true }),
    }),
    env,
  } as never);
  expect(response.status).toBe(403);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/reset.test.ts`
Expected: FAIL because the reset service does not exist.

- [ ] **Step 3: Implement the reset service**

`POST /api/admin/maintenance` is superadmin-only and writes `app_state.maintenance_mode` to `on` or `off`. While it is `on`, public catalog and checkout return `503 maintenance`, and the storefront shows a closed banner.

`POST /api/admin/reset` first checks the session role, then re-reads the current user and calls `verifyPassword(body.password, user, env.SESSION_PEPPER)`. It returns `400` unless `body.confirmation === 'ELIMINAR DATOS'`, `401` on a bad password, and `409 maintenance_required` unless maintenance mode is on. Only then does it call `resetTestData`.

`resetTestData` verifies the actor is an active superadmin and that `maintenance_mode = 'on'`; otherwise it returns `{ ok: false, code: 'maintenance_required' }` or `{ ok: false, code: 'invalid_credentials' }`. It collects all non-null `products.image_key`, `variants.image_key`, and `kits.image_key` values, then runs one D1 batch deleting in dependency order: `order_item_assignments`, `order_items`, `order_events`, `stock_movements`, `orders`, `kit_items`, `kits`, `variants`, `products`, `auth_attempts`, `admin_sessions`, `admin_users` except the actor, and `cron_runs`. Preserve `maintenance_events`, `r2_cleanup_queue`, and `app_state`; keep `maintenance_mode = 'on'` after reset so the operator must explicitly reopen the store. Insert one `maintenance_events` row `test_data_reset`. After the commit, attempt `env.IMAGES.delete(keys)`; on any failure insert the failed key into `r2_cleanup_queue`. The current superadmin session must remain valid because the route does not delete that token.

- [ ] **Step 4: Replace the demo gate and reset control**

`AdminGate` becomes a login form posting to `/api/auth/login`, calls `/api/auth/session` on mount, renders the username and role, and provides logout. Remove `ADMIN_DEMO_PIN`, `PUBLIC_ADMIN_PIN`, the demo PIN text, `sessionStorage` unlock, and the “restaurar datos de ejemplo” control.

`CatalogPage` replaces the demo reset section with a superadmin-only maintenance toggle and a “Restablecer datos de prueba” dialog. The dialog requires maintenance mode to be on, the current password, and the exact text `ELIMINAR DATOS`. On success it reloads, shows the empty catalog, and leaves maintenance mode on. Non-superadmins do not see either control.

Remove `seed.json` from production runtime imports. Keep `src/data/seed.ts` and its test only if another test fixture uses it; no page, repository, or production API may import it. Remove `PUBLIC_ADMIN_PIN` from `.env.example` and `src/config.ts`.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run --config vitest.workers.config.ts test/worker/reset.test.ts && npm test && npx astro check && npm run build`
Expected: PASS. Verify `rg "PUBLIC_ADMIN_PIN|ADMIN_DEMO_PIN|data/seed" src functions` returns no production references.

```bash
git add functions/api/admin/reset.ts functions/api/admin/maintenance.ts functions/_lib/db/reset.ts scripts/reset-r2-cleanup.mjs src/components/admin src/config.ts src/data .env.example test/worker/reset.test.ts
git commit -m "feat: add superadmin test reset and remove demo auth"
```

---

### Task 13: E2E, deployment, backup, and launch verification

**Files:**
- Create: `playwright.config.ts`, `test/e2e/store.spec.ts`, `test/e2e/seed.sql`, `docs/runbooks/cloudflare-production.md`, `.github/workflows/ci.yml` if the repository uses GitHub Actions
- Modify: `package.json`, `README.md` if deployment instructions belong there
- Test: `test/e2e/store.spec.ts`

**Interfaces:**
- Consumes: all prior tasks.
- Produces: repeatable local E2E, CI, production deployment, backup/restore, and smoke-test procedure.

- [ ] **Step 1: Write the failing E2E test**

```ts
import { expect, test } from '@playwright/test';

test('owner updates catalog and customer completes a pickup order', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Usuario').fill('superadmin');
  await page.getByLabel('Contraseña').fill('test-password');
  await page.getByRole('button', { name: 'Entrar' }).click();

  await page.goto('/admin/catalogo');
  await page.getByRole('button', { name: 'Editar Crema de coco' }).click();
  await page.getByLabel('Precio ($)').fill('2600');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toContainText('guardado');

  await page.goto('/armar');
  await page.getByRole('button', { name: 'Coco' }).click();
  await page.getByRole('button', { name: 'Sumar Crema de coco a mi caja' }).click();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();
  await page.getByLabel('Tu nombre').fill('Cliente E2E');
  await page.getByLabel('Retiro en Posadas').check();
  await page.getByLabel('Transferencia').check();
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page.getByText('¡Pedido registrado!')).toBeVisible();
  await expect(page.getByText(/^[A-Z0-9-]{6,}$/)).toBeVisible();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build && npx playwright test test/e2e/store.spec.ts`
Expected: FAIL because the Playwright config, local server, and seed do not exist.

- [ ] **Step 3: Add Playwright local server and seed**

`playwright.config.ts`:

```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/e2e',
  use: { baseURL: 'http://127.0.0.1:8788', trace: 'retain-on-failure' },
  webServer: {
    command: 'npm run build && npx wrangler d1 migrations apply amikit-test --local --config wrangler.test.jsonc && npx wrangler d1 execute amikit-test --local --config wrangler.test.jsonc --file test/e2e/seed.sql && npx wrangler pages dev dist --config wrangler.test.jsonc --port 8788',
    url: 'http://127.0.0.1:8788',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
```

`test/e2e/seed.sql` inserts the test superadmin with the exact test verifier for `test-password`, one product, two variants, and one kit. It must never contain production credentials.

```sql
INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
VALUES ('e2e-superadmin', 'superadmin', 'hmac-sha256-v1', 'AAAAAAAAAAAAAAAAAAAAAA==', 'b4MP8fT6+/A1fBjg1/DIZrMofdD1h7QFVOSBC0IyU3c=', 'superadmin', 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO products (id, name, description, price, active, created_at, updated_at)
VALUES ('e2e-cream', 'Crema de coco', 'Crema corporal de coco', 2500, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order)
VALUES ('e2e-coco', 'e2e-cream', 'Coco', 10, 0, 1, 0), ('e2e-vainilla', 'e2e-cream', 'Vainilla', 10, 0, 1, 1);

INSERT INTO kits (id, name, size, price, active, created_at, updated_at)
VALUES ('e2e-kit', 'Kit E2E', 'Mini', 5000, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('e2e-kit', 'e2e-cream', 1);
UPDATE app_state SET value = 'off' WHERE key = 'maintenance_mode';
```

- [ ] **Step 4: Add deployment and recovery runbook**

`docs/runbooks/cloudflare-production.md` must contain these exact operational sections:

1. Create production D1 and R2 resources; bind them to Pages as `DB` and `IMAGES`; bind preview resources separately.
2. Set `SESSION_PEPPER` with `openssl rand -base64 48` via `wrangler pages secret put SESSION_PEPPER`. Generate a separate random `CRON_SECRET`, set it on Pages with `wrangler pages secret put CRON_SECRET`, and set the same cron value on the expiration Worker with `npx wrangler secret put CRON_SECRET --config workers/expiration/wrangler.jsonc`.
3. Apply migrations with `npx wrangler d1 migrations apply amikit-db --remote`.
4. Create the initial superadmin with `npm run admin:create`.
5. Deploy with `npm run build && npx wrangler pages deploy dist`.
6. Deploy the expiration Worker with `npx wrangler deploy --config workers/expiration/wrangler.jsonc`; set `APP_URL` to the production Pages URL with `npx wrangler secret put APP_URL --config workers/expiration/wrangler.jsonc`.
7. Export D1 before risky changes with `npx wrangler d1 export amikit-db --remote --output backup-YYYY-MM-DD.sql`.
8. Restore with `npx wrangler d1 execute amikit-db --remote --file backup-YYYY-MM-DD.sql` only after a restore drill on a temporary database.
9. Run the smoke path: login, catalog edit, public catalog refresh, checkout, admin confirmation, delivery, and stock check. Disable maintenance mode before customer traffic.
10. Inspect `cron_runs` for a successful run within the last 30 minutes; if stale, show the operational warning and follow the failure procedure.

Add CI steps for `npm ci`, `npm test`, `npx astro check`, `npm run build`, and the Worker tests. Do not put Cloudflare credentials in CI for pull requests.

- [ ] **Step 5: Run the full verification and commit**

Run: `npm test && npx vitest run --config vitest.workers.config.ts && npx astro check && npm run build && npx playwright test`
Expected: PASS.

```bash
git add playwright.config.ts test/e2e docs/runbooks package.json package-lock.json .github README.md
git commit -m "test: add production E2E and deployment runbook"
```

---

## Self-Review

### Spec coverage

| Spec area | Task |
|---|---|
| Cloudflare Pages, Functions, D1, R2 | 1, 5, 6 |
| Four accounts, username login, roles | 3, 4, 12 |
| Dynamic catalog without redeploy | 5, 6, 7 |
| One price per product and variants | 2, 6, 7 |
| Required custom variant selection and optional kit selection | 2, 7, 8 |
| Maintenance mode and guarded reset | 12 |
| Reserve at order creation, 24-hour expiry | 8, 11 |
| Atomic stock and order transitions | 1, 8, 9, 10 |
| Commercial snapshots and confirmation | 8, 9 |
| Product deactivation/deletion safeguards | 6 |
| Superadmin test reset | 12 |
| Explicit errors, no demo fallback | 7, 12 |
| Security and rate limiting | 3, 4 |
| Backups, deployment, verification | 13 |

### Placeholder scan

No `TBD`, `TODO`, `FIXME`, “implement later”, “similar to Task”, or unowned test instructions remain. Every code step names exact files and shows the function, SQL, or route shape.

### Type consistency

- `Product.price` is defined in Task 2 and used by Tasks 6, 7, and 8.
- `VariantAssignment` gains `variantLabel` and `selectedBy` in Task 2 and is consumed by Tasks 8 and 9.
- `Env` is defined in Task 1 and used by every Functions task.
- `createOrder`, `transitionOrder`, `reassignOrder`, `adjustStock`, and `expirePendingOrders` are defined before their API adapters.
- `confirmationToken` is returned only from `POST /api/orders` and consumed only by `GET /api/orders/confirmation`.

### Review Focus tests

- Concurrent last-unit checkout: Task 8, `allows only one of two competing checkouts for the last unit`.
- Idempotent retry: Task 8, `returns the existing order for a retried idempotency key`.
- Repeated cancel/expire/deliver/reassign: Tasks 9 and 11.
- Protected deletion and active kit reference: Task 6.
- Role escalation, generic login, and rate limit: Tasks 3 and 4.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-04-cloudflare-production.md`. Please review the plan. Which execution approach do you prefer?

- **Subagent-driven** — a fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** — I implement every task myself in this session, the way this harness runs work, then one fresh reviewer checks the whole branch. Cheapest and fastest; no independent review until the end.

For this plan I recommend **Subagent-driven**, because the tasks share critical D1/auth/order interfaces and a shipped mistake would affect stock or access control. Does the plan capture what you want, and which approach should we use?
