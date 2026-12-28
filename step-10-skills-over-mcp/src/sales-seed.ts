import type { Client } from "pg";

const DEMO_ORG_ID = "demo-stockroom";

export type SeedCounts = {
  categories: number;
  customers: number;
  products: number;
  orders: number;
  orderItems: number;
};

export async function copyDemoSalesToCompany(client: Client, orgId: string): Promise<SeedCounts> {
  if (!orgId.trim() || orgId === DEMO_ORG_ID) {
    throw new Error("A real signed-in company is required to copy the demo data.");
  }

  await client.query("SELECT pg_advisory_xact_lock(735104, hashtext($1))", [orgId]);
  const readDemoSnapshot = async () => {
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [DEMO_ORG_ID]);
      const source = await client.query<{ order_count: number }>(
        "SELECT COUNT(*)::int AS order_count FROM orders WHERE org_id = $1",
        [DEMO_ORG_ID],
      );
      if (!source.rows[0]?.order_count) {
        throw new Error("Demo sales data is missing; apply the Step 09 migrations first.");
      }

      const categoriesSource = await client.query<{ category_id: string; name: string }>(
        "SELECT category_id, name FROM categories WHERE org_id = $1",
        [DEMO_ORG_ID],
      );
      const customersSource = await client.query<{
        customer_id: string;
        name: string;
        email: string;
        city: string;
      }>(
        "SELECT customer_id, name, email, city FROM customers WHERE org_id = $1",
        [DEMO_ORG_ID],
      );
      const productsSource = await client.query<{
        product_id: string;
        category_id: string;
        sku: string;
        name: string;
        current_price_cents: number;
        description: string | null;
        description_embedding: string | null;
      }>(
        `SELECT product_id, category_id, sku, name, current_price_cents,
                description, description_embedding::text AS description_embedding
         FROM products WHERE org_id = $1`,
        [DEMO_ORG_ID],
      );
      const ordersSource = await client.query<{
        order_id: string;
        customer_id: string;
        order_date: string;
      }>(
        "SELECT order_id, customer_id, order_date::text AS order_date FROM orders WHERE org_id = $1",
        [DEMO_ORG_ID],
      );
      const orderItemsSource = await client.query<{
        order_id: string;
        order_line_number: number;
        product_id: string;
        quantity: number;
        unit_price_cents: number;
      }>(
        `SELECT order_id, order_line_number, product_id, quantity, unit_price_cents
         FROM order_items WHERE org_id = $1`,
        [DEMO_ORG_ID],
      );
      return {
        categoriesSource,
        customersSource,
        productsSource,
        ordersSource,
        orderItemsSource,
      };
    } finally {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    }
  };
  const {
    categoriesSource,
    customersSource,
    productsSource,
    ordersSource,
    orderItemsSource,
  } = await readDemoSnapshot();

  const categories = await client.query(
    `INSERT INTO categories (org_id, category_id, name)
     SELECT $1, source.category_id, source.name
     FROM unnest($2::uuid[], $3::text[]) AS source(category_id, name)
     ON CONFLICT (org_id, category_id) DO NOTHING`,
    [
      orgId,
      categoriesSource.rows.map((row) => row.category_id),
      categoriesSource.rows.map((row) => row.name),
    ],
  );
  const customers = await client.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city)
     SELECT $1, source.customer_id, source.name, source.email, source.city
     FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[])
       AS source(customer_id, name, email, city)
     ON CONFLICT (org_id, customer_id) DO NOTHING`,
    [
      orgId,
      customersSource.rows.map((row) => row.customer_id),
      customersSource.rows.map((row) => row.name),
      customersSource.rows.map((row) => row.email),
      customersSource.rows.map((row) => row.city),
    ],
  );
  const products = await client.query(
    `INSERT INTO products (
       org_id, product_id, category_id, sku, name, current_price_cents,
       description, description_embedding
     )
     SELECT $1, source.product_id, source.category_id, source.sku, source.name,
            source.current_price_cents, source.description, source.description_embedding::vector
     FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::integer[], $7::text[], $8::text[])
       AS source(product_id, category_id, sku, name, current_price_cents, description, description_embedding)
     ON CONFLICT (org_id, product_id) DO NOTHING`,
    [
      orgId,
      productsSource.rows.map((row) => row.product_id),
      productsSource.rows.map((row) => row.category_id),
      productsSource.rows.map((row) => row.sku),
      productsSource.rows.map((row) => row.name),
      productsSource.rows.map((row) => row.current_price_cents),
      productsSource.rows.map((row) => row.description),
      productsSource.rows.map((row) => row.description_embedding),
    ],
  );
  const orders = await client.query(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date)
     SELECT $1, source.order_id, source.customer_id, source.order_date
     FROM unnest($2::text[], $3::uuid[], $4::date[])
       AS source(order_id, customer_id, order_date)
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    [
      orgId,
      ordersSource.rows.map((row) => row.order_id),
      ordersSource.rows.map((row) => row.customer_id),
      ordersSource.rows.map((row) => row.order_date),
    ],
  );
  const orderItems = await client.query(
    `INSERT INTO order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents)
     SELECT $1, source.order_id, source.order_line_number, source.product_id,
            source.quantity, source.unit_price_cents
     FROM unnest($2::text[], $3::smallint[], $4::uuid[], $5::integer[], $6::integer[])
       AS source(order_id, order_line_number, product_id, quantity, unit_price_cents)
     ON CONFLICT (org_id, order_id, order_line_number) DO NOTHING`,
    [
      orgId,
      orderItemsSource.rows.map((row) => row.order_id),
      orderItemsSource.rows.map((row) => row.order_line_number),
      orderItemsSource.rows.map((row) => row.product_id),
      orderItemsSource.rows.map((row) => row.quantity),
      orderItemsSource.rows.map((row) => row.unit_price_cents),
    ],
  );

  return {
    categories: categories.rowCount ?? 0,
    customers: customers.rowCount ?? 0,
    products: products.rowCount ?? 0,
    orders: orders.rowCount ?? 0,
    orderItems: orderItems.rowCount ?? 0,
  };
}
