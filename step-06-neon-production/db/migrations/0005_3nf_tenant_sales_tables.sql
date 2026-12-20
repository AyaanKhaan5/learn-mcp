CREATE TABLE categories (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  category_id UUID NOT NULL DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE customers (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  customer_id UUID NOT NULL DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  email TEXT NOT NULL CHECK (length(btrim(email)) > 0),
  city TEXT NOT NULL CHECK (length(btrim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE products (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  product_id UUID NOT NULL DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL,
  sku TEXT NOT NULL CHECK (length(btrim(sku)) > 0),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  current_price_cents INTEGER NOT NULL CHECK (current_price_cents >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  order_id TEXT NOT NULL CHECK (length(btrim(order_id)) > 0),
  customer_id UUID NOT NULL,
  order_date DATE NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  order_id TEXT NOT NULL,
  order_line_number SMALLINT NOT NULL CHECK (order_line_number > 0),
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, order_line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES products (org_id, product_id)
);

CREATE INDEX orders_org_date_idx ON orders (org_id, order_date);
CREATE INDEX order_items_org_product_idx ON order_items (org_id, product_id);

INSERT INTO categories (org_id, name)
SELECT 'demo-stockroom', product_category
FROM staging.sales_2nf_order_items
GROUP BY product_category;

INSERT INTO customers (org_id, name, email, city)
SELECT 'demo-stockroom', customer_name, customer_email, customer_city
FROM staging.sales_2nf_orders
GROUP BY customer_name, customer_email, customer_city;

INSERT INTO products (org_id, category_id, sku, name, current_price_cents)
SELECT
  'demo-stockroom',
  c.category_id,
  upper(regexp_replace(i.product_name, '[^A-Za-z0-9]+', '-', 'g')),
  i.product_name,
  round(max(i.unit_price) * 100)::INTEGER
FROM staging.sales_2nf_order_items i
JOIN categories c
  ON c.org_id = 'demo-stockroom'
 AND c.name = i.product_category
GROUP BY c.category_id, i.product_name;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT
  'demo-stockroom',
  o.order_id,
  c.customer_id,
  o.order_date
FROM staging.sales_2nf_orders o
JOIN customers c
  ON c.org_id = 'demo-stockroom'
 AND c.name = o.customer_name
 AND c.email = o.customer_email
 AND c.city = o.customer_city;

INSERT INTO order_items (
  org_id,
  order_id,
  order_line_number,
  product_id,
  quantity,
  unit_price_cents
)
SELECT
  'demo-stockroom',
  i.order_id,
  i.order_line_number,
  p.product_id,
  i.quantity,
  round(i.unit_price * 100)::INTEGER
FROM staging.sales_2nf_order_items i
JOIN products p
  ON p.org_id = 'demo-stockroom'
 AND p.name = i.product_name
JOIN categories c
  ON c.org_id = p.org_id
 AND c.category_id = p.category_id
 AND c.name = i.product_category;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales_customers)
    OR EXISTS (SELECT 1 FROM sales_products)
    OR EXISTS (SELECT 1 FROM sales_orders)
    OR EXISTS (SELECT 1 FROM sales_order_items)
  THEN
    RAISE EXCEPTION 'Legacy sales_* tables contain rows; migrate them before removing the old schema';
  END IF;

  DROP TABLE sales_order_items;
  DROP TABLE sales_orders;
  DROP TABLE sales_products;
  DROP TABLE sales_customers;
END;
$$;
