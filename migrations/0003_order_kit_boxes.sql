CREATE TABLE order_kit_boxes (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kit_template_id TEXT NOT NULL,
  kit_name TEXT NOT NULL,
  kit_price INTEGER NOT NULL CHECK (kit_price >= 0),
  dedication TEXT,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  UNIQUE (order_id, sort_order)
);

CREATE INDEX idx_order_kit_boxes_order ON order_kit_boxes(order_id, sort_order);
