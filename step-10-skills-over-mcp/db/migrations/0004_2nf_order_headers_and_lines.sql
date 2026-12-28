CREATE TABLE staging.sales_2nf_orders (
  order_id TEXT PRIMARY KEY,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL
);

CREATE TABLE staging.sales_2nf_order_items (
  order_id TEXT NOT NULL,
  order_line_number SMALLINT NOT NULL CHECK (order_line_number > 0),
  product_name TEXT NOT NULL,
  product_category TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, order_line_number),
  FOREIGN KEY (order_id)
    REFERENCES staging.sales_2nf_orders (order_id)
);

INSERT INTO staging.sales_2nf_orders (
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city
FROM staging.flat_sales_1nf;

INSERT INTO staging.sales_2nf_order_items (
  order_id,
  order_line_number,
  product_name,
  product_category,
  unit_price,
  quantity
)
SELECT
  order_id,
  order_line_number,
  product_name,
  product_category,
  unit_price,
  quantity
FROM staging.flat_sales_1nf;
