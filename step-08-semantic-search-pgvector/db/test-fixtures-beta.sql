INSERT INTO categories (org_id, category_id, name) VALUES
  ($1, '00000000-0000-4000-8000-000000000032', 'Widgets');

INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ($1, '00000000-0000-4000-8000-000000000002', 'Other Company', 'buyer@other.test', 'Portland');

INSERT INTO products (org_id, product_id, category_id, sku, name, current_price_cents) VALUES
  ($1, '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000032', 'SKU-BETA', 'Widget B', 4000);

INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES
  ($1, 'TEST-ORDER-BETA', '00000000-0000-4000-8000-000000000002', '2026-11-02');

INSERT INTO order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents) VALUES
  ($1, 'TEST-ORDER-BETA', 1, '00000000-0000-4000-8000-000000000012', 1, 4000);
