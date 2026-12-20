CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  order_id TEXT NOT NULL,
  order_line_number SMALLINT NOT NULL,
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

WITH customer_data AS (
  SELECT
    ARRAY[
      'Northstar Grocers', 'Harbor Pharmacy', 'Crescent Office Supply',
      'Pioneer Hardware', 'Meadow Market', 'Summit Stationers',
      'Riverbend Wholesale', 'Beacon Home Goods', 'Greenfield Traders',
      'Metro Corner Shop', 'Coastal Foods', 'Horizon Retail'
    ]::TEXT[] AS names,
    ARRAY[
      'purchasing@northstar.test', 'orders@harborpharmacy.test',
      'buying@crescentoffice.test', 'accounts@pioneerhardware.test',
      'orders@meadowmarket.test', 'procurement@summitstationers.test',
      'sales@riverbendwholesale.test', 'buying@beaconhome.test',
      'orders@greenfieldtraders.test', 'accounts@metrocorner.test',
      'purchasing@coastalfoods.test', 'orders@horizonretail.test'
    ]::TEXT[] AS emails,
    ARRAY[
      'Karachi', 'Lahore', 'Islamabad', 'Faisalabad', 'Multan', 'Peshawar',
      'Rawalpindi', 'Sialkot', 'Hyderabad', 'Quetta', 'Gujranwala', 'Abbottabad'
    ]::TEXT[] AS cities
),
product_data AS (
  SELECT
    ARRAY[
      'Thermal label roll', 'Shipping tape', 'Kraft mailer pack',
      'A4 copy paper', 'Permanent marker set', 'Storage bin',
      'LED desk lamp', 'Receipt paper roll', 'Packing bubble wrap',
      'Shelf label holder'
    ]::TEXT[] AS names,
    ARRAY[
      'Shipping supplies', 'Shipping supplies', 'Packaging',
      'Office supplies', 'Office supplies', 'Storage',
      'Lighting', 'Point of sale', 'Packaging', 'Retail fixtures'
    ]::TEXT[] AS categories,
    ARRAY[
      8.50, 4.75, 12.00, 6.25, 5.50, 18.00, 24.50, 3.25, 14.75, 7.00
    ]::NUMERIC[] AS prices
),
line_numbers AS (
  SELECT
    line_no,
    ((line_no - 1) / 2 + 1) AS order_no,
    ((line_no - 1) % 2 + 1)::SMALLINT AS line_number,
    (((line_no - 1) / 2) * 364 / 71)::INTEGER AS day_offset,
    (((line_no * 3 + ((line_no - 1) / 2 + 1)) % 10) + 1) AS product_index
  FROM generate_series(1, 144) AS line_no
)
INSERT INTO staging.flat_sales (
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
  'SO-2025-' || lpad(l.order_no::TEXT, 4, '0'),
  l.line_number,
  DATE '2025-01-01' + l.day_offset,
  c.names[((l.order_no - 1) % array_length(c.names, 1)) + 1],
  c.emails[((l.order_no - 1) % array_length(c.emails, 1)) + 1],
  c.cities[((l.order_no - 1) % array_length(c.cities, 1)) + 1],
  CASE l.line_no
    WHEN 17 THEN 'Thermal label roll; shipping tape'
    WHEN 58 THEN 'Storage bin; shelf label holder'
    WHEN 101 THEN 'Kraft mailer pack; bubble wrap'
    WHEN 144 THEN 'Seasonal counter display'
    ELSE p.names[l.product_index]
  END,
  CASE l.line_no
    WHEN 17 THEN 'Shipping supplies; shipping supplies'
    WHEN 58 THEN 'Storage; retail fixtures'
    WHEN 101 THEN 'Packaging; packaging'
    WHEN 144 THEN 'Merchandising'
    ELSE p.categories[l.product_index]
  END,
  CASE l.line_no
    WHEN 17 THEN 13.25
    WHEN 58 THEN 25.00
    WHEN 101 THEN 26.75
    WHEN 144 THEN 129.95
    ELSE p.prices[l.product_index]
  END,
  CASE WHEN l.line_no = 144 THEN 1 ELSE 1 + (l.line_no * 3 % 8) END
FROM line_numbers l
CROSS JOIN customer_data c
CROSS JOIN product_data p;
