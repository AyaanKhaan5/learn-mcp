INSERT INTO categories (org_id, category_id, name) VALUES
  ($1, '00000000-0000-4000-8000-000000000031', 'Widgets');

INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ($1, '00000000-0000-4000-8000-000000000001', 'Northwind Retail', 'buyer@northwind.test', 'Seattle');

INSERT INTO products (org_id, product_id, category_id, sku, name, current_price_cents) VALUES
  ($1, '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000031', 'SKU-ALPHA', 'Widget A', 2500);

INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES
  ($1, 'TEST-ORDER-ALPHA', '00000000-0000-4000-8000-000000000001', '2026-11-02');

INSERT INTO order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents) VALUES
  ($1, 'TEST-ORDER-ALPHA', 1, '00000000-0000-4000-8000-000000000011', 2, 2300);
