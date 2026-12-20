INSERT INTO categories (org_id, category_id, name) VALUES
  ('test-org-alpha', '00000000-0000-4000-8000-000000000031', 'Widgets'),
  ('test-org-beta', '00000000-0000-4000-8000-000000000032', 'Widgets');

INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ('test-org-alpha', '00000000-0000-4000-8000-000000000001', 'Northwind Retail', 'buyer@northwind.test', 'Seattle'),
  ('test-org-beta', '00000000-0000-4000-8000-000000000002', 'Other Company', 'buyer@other.test', 'Portland');

INSERT INTO products (org_id, product_id, category_id, sku, name, current_price_cents) VALUES
  ('test-org-alpha', '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000031', 'SKU-ALPHA', 'Widget A', 2500),
  ('test-org-beta', '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000032', 'SKU-BETA', 'Widget B', 4000);

INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES
  ('test-org-alpha', 'TEST-ORDER-ALPHA', '00000000-0000-4000-8000-000000000001', '2026-11-02'),
  ('test-org-beta', 'TEST-ORDER-BETA', '00000000-0000-4000-8000-000000000002', '2026-11-02');

INSERT INTO order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents) VALUES
  ('test-org-alpha', 'TEST-ORDER-ALPHA', 1, '00000000-0000-4000-8000-000000000011', 2, 2300),
  ('test-org-beta', 'TEST-ORDER-BETA', 1, '00000000-0000-4000-8000-000000000012', 1, 4000);
