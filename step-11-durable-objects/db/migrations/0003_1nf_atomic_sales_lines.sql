CREATE TABLE staging.flat_sales_1nf (
  order_id TEXT NOT NULL,
  order_line_number SMALLINT NOT NULL CHECK (order_line_number > 0),
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  product_category TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, order_line_number)
);

WITH split_lines AS (
  SELECT
    f.order_id,
    f.order_line_number AS source_line_number,
    f.order_date,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    parts.product_name,
    parts.product_category,
    parts.unit_price,
    f.quantity,
    parts.part_number
  FROM staging.flat_sales f
  CROSS JOIN LATERAL (
    VALUES
      ('Thermal label roll; shipping tape', 'Thermal label roll', 'Shipping supplies', 8.50::NUMERIC, 1),
      ('Thermal label roll; shipping tape', 'Shipping tape', 'Shipping supplies', 4.75::NUMERIC, 2),
      ('Storage bin; shelf label holder', 'Storage bin', 'Storage', 18.00::NUMERIC, 1),
      ('Storage bin; shelf label holder', 'Shelf label holder', 'Retail fixtures', 7.00::NUMERIC, 2),
      ('Kraft mailer pack; bubble wrap', 'Kraft mailer pack', 'Packaging', 12.00::NUMERIC, 1),
      ('Kraft mailer pack; bubble wrap', 'Packing bubble wrap', 'Packaging', 14.75::NUMERIC, 2)
  ) AS parts(bundle_name, product_name, product_category, unit_price, part_number)
  WHERE f.product_name = parts.bundle_name

  UNION ALL

  SELECT
    f.order_id,
    f.order_line_number,
    f.order_date,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    f.product_name,
    f.product_category,
    f.unit_price,
    f.quantity,
    1
  FROM staging.flat_sales f
  WHERE f.product_name NOT IN (
    'Thermal label roll; shipping tape',
    'Storage bin; shelf label holder',
    'Kraft mailer pack; bubble wrap'
  )
),
numbered_lines AS (
  SELECT
    order_id,
    row_number() OVER (
      PARTITION BY order_id
      ORDER BY source_line_number, part_number
    )::SMALLINT AS order_line_number,
    order_date,
    customer_name,
    customer_email,
    customer_city,
    product_name,
    product_category,
    unit_price,
    quantity
  FROM split_lines
)
INSERT INTO staging.flat_sales_1nf (
  order_id,
  order_line_number,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  product_category,
  unit_price,
  quantity
)
SELECT
  order_id,
  order_line_number,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  product_category,
  unit_price,
  quantity
FROM numbered_lines;
