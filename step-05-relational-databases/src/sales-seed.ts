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

  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(735104, hashtext($1))", [orgId]);
    const source = await client.query<{ order_count: number }>(
      "SELECT COUNT(*)::int AS order_count FROM orders WHERE org_id = $1",
      [DEMO_ORG_ID],
    );
    if (!source.rows[0]?.order_count) {
      throw new Error("Demo sales data is missing; apply the Step 05 migrations first.");
    }

    const categories = await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM categories WHERE org_id = $2
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );
    const customers = await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = $2
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );
    const products = await client.query(
      `INSERT INTO products (org_id, product_id, category_id, sku, name, current_price_cents)
       SELECT $1, product_id, category_id, sku, name, current_price_cents
       FROM products WHERE org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );
    const orders = await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date)
       SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );
    const orderItems = await client.query(
      `INSERT INTO order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents)
       SELECT $1, order_id, order_line_number, product_id, quantity, unit_price_cents
       FROM order_items WHERE org_id = $2
       ON CONFLICT (org_id, order_id, order_line_number) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    await client.query("COMMIT");
    return {
      categories: categories.rowCount ?? 0,
      customers: customers.rowCount ?? 0,
      products: products.rowCount ?? 0,
      orders: orders.rowCount ?? 0,
      orderItems: orderItems.rowCount ?? 0,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
