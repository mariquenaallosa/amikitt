INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
VALUES ('e2e-superadmin', 'superadmin', 'hmac-sha256-v1', 'AAAAAAAAAAAAAAAAAAAAAA==', 'b4MP8fT6+/A1fBjg1/DIZrMofdD1h7QFVOSBC0IyU3c=', 'superadmin', 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO products (id, name, description, price, active, created_at, updated_at)
VALUES ('e2e-cream', 'Crema de coco', 'Crema corporal de coco', 2500, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO variants (id, product_id, label, stock, reserved, active, sort_order)
VALUES ('e2e-coco', 'e2e-cream', 'Coco', 10, 0, 1, 0), ('e2e-vainilla', 'e2e-cream', 'Vainilla', 10, 0, 1, 1);

INSERT INTO kits (id, name, size, price, active, created_at, updated_at)
VALUES ('e2e-kit', 'Kit E2E', 'Mini', 5000, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'),
       ('e2e-kit-2', 'Kit Medio E2E', 'Medio', 7000, 1, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');

INSERT INTO kit_items (kit_id, product_id, quantity) VALUES ('e2e-kit', 'e2e-cream', 1), ('e2e-kit-2', 'e2e-cream', 1);
UPDATE app_state SET value = 'off' WHERE key = 'maintenance_mode';
