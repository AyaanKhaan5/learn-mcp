CREATE TABLE sales_customers (
  org_id TEXT NOT NULL,
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, email)
);

CREATE TABLE sales_products (
  org_id TEXT NOT NULL,
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  current_price_cents INTEGER NOT NULL CHECK (current_price_cents >= 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku)
);

CREATE TABLE sales_orders (
  org_id TEXT NOT NULL,
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL,
  ordered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES sales_customers (org_id, id)
);

CREATE TABLE sales_order_items (
  org_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES sales_orders (org_id, id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES sales_products (org_id, id)
);

CREATE INDEX sales_orders_org_ordered_at_idx
  ON sales_orders (org_id, ordered_at);

CREATE INDEX sales_order_items_org_product_idx
  ON sales_order_items (org_id, product_id);
