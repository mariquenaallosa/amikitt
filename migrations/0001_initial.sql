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
