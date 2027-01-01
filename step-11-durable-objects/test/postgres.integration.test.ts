import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withPgClient } from "../src/database";
import { createSalesToolHandlers } from "../src/server";
import type { TenantContext } from "../src/tenant";
import {
  answerBusinessQuestion,
  compareDesigns,
  createOrder,
  describeSalesSchema,
  getSalesSummary,
  listOrders,
  listTopCustomers,
  listTopProducts,
  OrderValidationError,
} from "../src/sales";
import { copyDemoSalesToCompany } from "../src/sales-seed";
import { testEmbedder } from "../src/embeddings";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("TEST_DATABASE_URL is set by npm run test:postgres.");
}
const connectorDatabaseUrl = process.env.TEST_CONNECTOR_DATABASE_URL;
if (!connectorDatabaseUrl) {
  throw new Error("TEST_CONNECTOR_DATABASE_URL is set by npm run test:postgres.");
}

const client = new Client({ connectionString: databaseUrl });
client.on("error", () => {
  console.error("PostgreSQL integration test client emitted an error");
});

function createTestTenantRunner(connectionString: string) {
  return <T>(tenant: TenantContext, operation: (client: Client) => Promise<T>) =>
    withPgClient(connectionString, (connection) =>
      forTenant({ client: connection, orgId: tenant.orgId }, operation),
    );
}

beforeAll(async () => {
  await client.connect();
  await client.query("SET SESSION AUTHORIZATION stockroom_connector");
});

afterAll(async () => {
  await client.query("RESET SESSION AUTHORIZATION");
  await client.end();
});

describe("sales queries against the test-owned PostgreSQL database", () => {
  const businessTables = ["categories", "customers", "products", "orders", "order_items"] as const;

  it("creates a connector role that cannot bypass row-level security or change the schema", async () => {
    const result = await client.query<{
      rolbypassrls: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      is_neon_superuser: boolean;
    }>(
      `SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole,
              COALESCE((
                SELECT pg_has_role(connector.oid, elevated.oid, 'MEMBER')
                FROM pg_roles elevated WHERE elevated.rolname = 'neon_superuser'
              ), false) AS is_neon_superuser
       FROM pg_roles connector WHERE rolname = 'stockroom_connector'`,
    );
    expect(result.rows).toEqual([{
      rolbypassrls: false,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      is_neon_superuser: false,
    }]);

    const privileges = await client.query<{ can_create: boolean; can_connect: boolean }>(
      `SELECT has_schema_privilege('stockroom_connector', 'public', 'CREATE') AS can_create,
              has_database_privilege('stockroom_connector', current_database(), 'CONNECT') AS can_connect`,
    );
    expect(privileges.rows[0]?.can_create).toBe(false);
    expect(privileges.rows[0]?.can_connect).toBe(true);

    const tableSecurity = await client.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      can_truncate: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
              has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_truncate
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [businessTables],
    );
    expect(tableSecurity.rows).toHaveLength(businessTables.length);
    expect(tableSecurity.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    expect(tableSecurity.rows.every((row) => !row.can_truncate)).toBe(true);
  });

  it("does not grant connector access to unsafe functions or views", async () => {
    const functions = await client.query<{ function_name: string }>(
      `SELECT p.oid::regprocedure::text AS function_name
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'staging')
         AND p.prosecdef
         AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')`,
    );
    expect(functions.rows).toEqual([]);

    const relations = await client.query<{ relation_name: string; kind: string }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS relation_name,
              c.relkind AS kind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'staging')
         AND c.relkind IN ('v', 'm')
         AND has_table_privilege('stockroom_connector', c.oid, 'SELECT')`,
    );
    expect(relations.rows).toEqual([]);
  });

  it("forces tenant policies on the table owner and blocks owner TRUNCATE", async () => {
    await client.query("RESET SESSION AUTHORIZATION");
    await client.query("SET SESSION AUTHORIZATION learn_mcp_test_owner");
    try {
      const unscoped = await client.query<{ org_id: string }>(
        "SELECT org_id FROM public.orders",
      );
      expect(unscoped.rows).toEqual([]);

      const scoped = await forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        tx.query<{ order_id: string }>("SELECT order_id FROM public.orders"),
      );
      expect(scoped.rows).toEqual([{ order_id: "TEST-ORDER-ALPHA" }]);

      await forTenant({ client, orgId: "test-org-alpha" }, async (tx) => {
        for (const table of businessTables) {
          await tx.query("SAVEPOINT before_truncate_attempt");
          await expect(tx.query(`TRUNCATE TABLE public.${table} CASCADE`))
            .rejects.toMatchObject({ code: "42501" });
          await tx.query("ROLLBACK TO SAVEPOINT before_truncate_attempt");
        }
      });
    } finally {
      await client.query("RESET SESSION AUTHORIZATION");
      await client.query("SET SESSION AUTHORIZATION stockroom_connector");
    }
  });

  it("fails closed without tenant context and filters rows to the transaction tenant", async () => {
    for (const table of businessTables) {
      const unscoped = await client.query<{ org_id: string }>(
        `SELECT org_id FROM public.${table}`,
      );
      expect(unscoped.rows).toEqual([]);
    }

    await forTenant({ client, orgId: "test-org-alpha" }, async (transaction) => {
      const visible = await transaction.query<{ order_id: string }>(
        "SELECT order_id FROM orders WHERE org_id <> 'demo-stockroom' ORDER BY order_id",
      );
      expect(visible.rows).toEqual([{ order_id: "TEST-ORDER-ALPHA" }]);
    });
  });

  it("returns sales totals only for the authenticated company's organization ID", async () => {
    await expect(forTenant({ client, orgId: "test-org-alpha" }, (tx) => getSalesSummary(tx, "test-org-alpha", {}))).resolves.toMatchObject({
      orderCount: 1,
      unitsSold: "2",
      revenueCents: "4600",
    });
    await expect(forTenant({ client, orgId: "test-org-beta" }, (tx) => getSalesSummary(tx, "test-org-beta", {}))).resolves.toMatchObject({
      orderCount: 1,
      unitsSold: "1",
      revenueCents: "4000",
    });
    await expect(forTenant({ client, orgId: "unknown-org" }, (tx) => getSalesSummary(tx, "unknown-org", {}))).resolves.toMatchObject({
      orderCount: 0,
      unitsSold: "0",
      revenueCents: "0",
    });

    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        getSalesSummary(tx, "test-org-alpha", {}, { groupBy: "month" }),
      ),
    ).resolves.toMatchObject({
      groupBy: "month",
      breakdown: [{
        label: "2026-11",
        orderCount: 1,
        unitsSold: "2",
        revenueCents: "4600",
      }],
      hasMoreBreakdown: false,
    });
    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        getSalesSummary(tx, "test-org-alpha", {}, { groupBy: "product" }),
      ),
    ).resolves.toMatchObject({
      groupBy: "product",
      breakdown: [{ label: "Widget A", unitsSold: "2", revenueCents: "4600" }],
    });
    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        getSalesSummary(tx, "test-org-alpha", {}, { groupBy: "customer" }),
      ),
    ).resolves.toMatchObject({
      groupBy: "customer",
      breakdown: [{ label: "Northwind Retail", unitsSold: "2", revenueCents: "4600" }],
    });
  });

  it("ranks customers and products using stored order-item prices", async () => {
    await expect(forTenant({ client, orgId: "test-org-alpha" }, (tx) => listTopCustomers(tx, "test-org-alpha", 5))).resolves.toEqual({
      customers: [
        {
          customerId: "00000000-0000-4000-8000-000000000001",
          name: "Northwind Retail",
          orderCount: 1,
          revenueCents: "4600",
        },
      ],
    });
    await expect(forTenant({ client, orgId: "test-org-alpha" }, (tx) => listTopProducts(tx, "test-org-alpha", 5))).resolves.toEqual({
      products: [
        {
          productId: "00000000-0000-4000-8000-000000000011",
          sku: "SKU-ALPHA",
          name: "Widget A",
          category: "Widgets",
          unitsSold: "2",
          revenueCents: "4600",
        },
      ],
    });
  });

  it("reports the actual sales table columns and key constraints", async () => {
    const { tables } = await describeSalesSchema(client);
    const orders = tables.find((table) => table.schema === "public" && table.name === "orders");
    const orderItems = tables.find((table) => table.schema === "public" && table.name === "order_items");
    expect(orders?.keys).toContainEqual(expect.objectContaining({
      type: "PRIMARY KEY",
      columns: ["org_id", "order_id"],
    }));
    expect(orders?.keys).toContainEqual(expect.objectContaining({
      type: "FOREIGN KEY",
      columns: ["org_id", "customer_id"],
      references: expect.objectContaining({
        table: "customers",
        columns: ["org_id", "customer_id"],
      }),
    }));
    expect(orderItems?.keys).toContainEqual(expect.objectContaining({
      type: "FOREIGN KEY",
      columns: ["org_id", "product_id"],
      references: expect.objectContaining({
        table: "products",
        columns: ["org_id", "product_id"],
      }),
    }));
  });

  it("verifies 1NF, 2NF, 3NF, foreign keys and org_id isolation", async () => {
    const firstNormalForm = await client.query<{ multi_product_count: number; line_count: number }>(`
      SELECT
        COUNT(*) FILTER (WHERE product_name LIKE '%;%')::int AS multi_product_count,
        COUNT(*)::int AS line_count
      FROM staging.flat_sales_1nf
    `);
    expect(firstNormalForm.rows[0]).toEqual({
      multi_product_count: 0,
      line_count: 147,
    });

    const secondNormalForm = await client.query<{ order_count: number; item_count: number }>(`
      SELECT
        (SELECT COUNT(*)::int FROM staging.sales_2nf_orders) AS order_count,
        (SELECT COUNT(*)::int FROM staging.sales_2nf_order_items) AS item_count
    `);
    expect(secondNormalForm.rows[0]).toEqual({
      order_count: 72,
      item_count: 147,
    });

    const thirdNormalForm = await client.query<{ table_name: string; org_count: number }>(`
      SELECT table_name,
             COUNT(*) FILTER (WHERE column_name = 'org_id')::int AS org_count
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('categories', 'customers', 'products', 'orders', 'order_items')
      GROUP BY table_name
    `);
    expect(thirdNormalForm.rows).toHaveLength(5);
    for (const table of thirdNormalForm.rows) {
      expect(table.org_count).toBe(1);
    }

    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        tx.query(
          `INSERT INTO orders (org_id, order_id, customer_id, order_date)
           VALUES ('test-org-beta', 'CROSS-TENANT-ORDER', '00000000-0000-4000-8000-000000000002', '2026-11-02')`,
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("answers only named questions with results scoped to the requested company", async () => {
    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        answerBusinessQuestion(tx, "test-org-alpha", "monthly_revenue", { year: 2026, limit: 10 }),
      ),
    ).resolves.toEqual({
      question: "monthly_revenue",
      year: 2026,
      rows: [{
        label: "2026-11",
        revenueCents: "4600",
        unitsSold: null,
        orderCount: null,
        averageOrderValueCents: null,
      }],
    });
    await expect(
      forTenant({ client, orgId: "unknown-org" }, (tx) =>
        answerBusinessQuestion(tx, "unknown-org", "monthly_revenue", { year: 2026, limit: 10 }),
      ),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("compares the flat baseline only with this company's copied order IDs and reports anomalies", async () => {
    await forTenant({ client, orgId: "test-org-compare" }, (tx) =>
      copyDemoSalesToCompany(tx, "test-org-compare"),
    );
    const result = await forTenant({ client, orgId: "test-org-compare" }, (tx) =>
      compareDesigns(tx, "test-org-compare", "top_products", { year: 2025, limit: 25 }),
    );
    expect(result.resultsMatch).toBe(true);
    expect(result.differences).toEqual([]);
    expect(result.anomalies).toMatchObject({
      multiProductCells: 3,
      repeatedCustomerGroups: 12,
      customerOnlyInsertUnsupported: true,
    });
  });

  it("rejects a sales row that refers to another company's customer", async () => {
    await expect(
      forTenant({ client, orgId: "test-org-alpha" }, (tx) =>
        tx.query(
          `INSERT INTO orders (org_id, order_id, customer_id, order_date)
           VALUES ('test-org-beta', 'CROSS-TENANT-ORDER', '00000000-0000-4000-8000-000000000002', '2026-11-02')`,
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("copies demo rows into one company idempotently", async () => {
    const first = await forTenant({ client, orgId: "test-org-seed" }, (tx) =>
      copyDemoSalesToCompany(tx, "test-org-seed"),
    );
    expect(first).toMatchObject({
      categories: expect.any(Number),
      customers: expect.any(Number),
      products: expect.any(Number),
      orders: expect.any(Number),
      orderItems: expect.any(Number),
    });
    expect(first.orders).toBeGreaterThan(0);
    expect(first.orderItems).toBeGreaterThan(0);

    const second = await forTenant({ client, orgId: "test-org-seed" }, (tx) =>
      copyDemoSalesToCompany(tx, "test-org-seed"),
    );
    expect(second).toEqual({
      categories: 0,
      customers: 0,
      products: 0,
      orders: 0,
      orderItems: 0,
    });
    await expect(forTenant({ client, orgId: "test-org-seed" }, (tx) => getSalesSummary(tx, "test-org-seed", {}))).resolves.toMatchObject({
      orderCount: first.orders,
    });
  });

  it("does not allow copying demo rows into the demo company itself", async () => {
    await expect(copyDemoSalesToCompany(client, "demo-stockroom")).rejects.toThrow(
      "A real signed-in company is required",
    );
  });

  it("filters and cursor-paginates compact order summaries within one company", async () => {
    const orgId = "test-org-orders";
    await forTenant({ client, orgId }, (tx) => copyDemoSalesToCompany(tx, orgId));

    const firstPage = await forTenant({ client, orgId }, (tx) =>
      listOrders(tx, orgId, { limit: 1 }),
    );
    expect(firstPage.orders).toHaveLength(1);
    expect(firstPage.hasMore).toBe(true);
    if (!firstPage.nextCursor) throw new Error("Expected another order page");

    const secondPage = await forTenant({ client, orgId }, (tx) =>
      listOrders(tx, orgId, { limit: 1, cursor: firstPage.nextCursor ?? undefined }),
    );
    expect(secondPage.orders).toHaveLength(1);
    expect(secondPage.orders[0]?.orderId).not.toBe(firstPage.orders[0]?.orderId);

    const filterValues = await forTenant({ client, orgId }, async (tx) => {
      const result = await tx.query<{ customer_id: string; product_id: string; order_date: string }>(
        `SELECT o.customer_id, i.product_id, o.order_date::text AS order_date
         FROM orders o
         JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
         WHERE o.org_id = $1
         ORDER BY o.order_date DESC, o.order_id DESC
         LIMIT 1`,
        [orgId],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Expected copied demo order fixture");
      return row;
    });
    const filtered = await forTenant({ client, orgId }, (tx) =>
      listOrders(tx, orgId, {
        startDate: filterValues.order_date,
        endDate: filterValues.order_date,
        customerId: filterValues.customer_id,
        productId: filterValues.product_id,
        limit: 10,
      }),
    );
    expect(filtered.orders.length).toBeGreaterThan(0);
    expect(filtered.orders.every((order) => order.customerId === filterValues.customer_id)).toBe(true);
    expect(filtered.orders.every((order) => order.orderDate === filterValues.order_date)).toBe(true);
    expect(filtered.orders.some((order) => order.orderId === firstPage.orders[0]?.orderId)).toBe(true);
  });

  it("creates orders atomically and snapshots current product prices", async () => {
    const orgId = "test-org-create-order";
    await forTenant({ client, orgId }, (tx) => copyDemoSalesToCompany(tx, orgId));

    const catalogueItem = await forTenant({ client, orgId }, async (tx) => {
      const result = await tx.query<{
        customer_id: string;
        product_id: string;
        current_price_cents: number;
      }>(
        `SELECT c.customer_id, p.product_id, p.current_price_cents
         FROM customers c
         CROSS JOIN products p
         WHERE c.org_id = $1 AND p.org_id = $1
         ORDER BY c.customer_id, p.product_id
         LIMIT 1`,
        [orgId],
      );
      const item = result.rows[0];
      if (!item) throw new Error("Expected copied demo customer and product");
      return item;
    });

    const order = await forTenant({ client, orgId }, (tx) =>
      createOrder(tx, orgId, {
        orderId: "NEW-ORDER-001",
        customerId: catalogueItem.customer_id,
        orderDate: "2026-12-20",
        items: [{ productId: catalogueItem.product_id, quantity: 2 }],
      }),
    );
    expect(order).toMatchObject({
      orderId: "NEW-ORDER-001",
      lineCount: 1,
      unitsSold: 2,
      revenueCents: String(catalogueItem.current_price_cents * 2),
    });

    const savedLine = await forTenant({ client, orgId }, async (tx) => {
      const result = await tx.query<{
        unit_price_cents: number;
        current_price_cents: number;
        quantity: number;
      }>(
        `SELECT i.unit_price_cents, p.current_price_cents, i.quantity
         FROM order_items i
         JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
         WHERE i.org_id = $1 AND i.order_id = $2`,
        [orgId, order.orderId],
      );
      return result.rows[0];
    });
    expect(savedLine).toEqual({
      unit_price_cents: catalogueItem.current_price_cents,
      current_price_cents: catalogueItem.current_price_cents,
      quantity: 2,
    });

    await expect(
      forTenant({ client, orgId }, (tx) =>
        createOrder(tx, orgId, {
          orderId: "NEW-ORDER-001",
          customerId: catalogueItem.customer_id,
          orderDate: "2026-12-20",
          items: [{ productId: catalogueItem.product_id, quantity: 1 }],
        }),
      ),
    ).rejects.toBeInstanceOf(OrderValidationError);

    await expect(
      forTenant({ client, orgId }, (tx) =>
        createOrder(tx, orgId, {
          orderId: "ROLLBACK-ORDER",
          customerId: catalogueItem.customer_id,
          orderDate: "2026-12-20",
          items: [{ productId: catalogueItem.product_id, quantity: 0 }],
        }),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    const rollbackCheck = await forTenant({ client, orgId }, (tx) =>
      tx.query("SELECT 1 FROM orders WHERE org_id = $1 AND order_id = $2", [orgId, "ROLLBACK-ORDER"]),
    );
    expect(rollbackCheck.rows).toEqual([]);
  });

  it("runs the company data matrix through every database-backed tool and table", async () => {
    const orgId = "test-org-matrix";
    const tools = createSalesToolHandlers(createTestTenantRunner(connectorDatabaseUrl), {
      userId: "matrix-admin",
      orgId,
      role: "admin",
      tier: "shared",
      databaseBindingName: "HYPERDRIVE_SHARED",
    }, testEmbedder);

    const seed = await tools.copyDemoSales();
    expect("structuredContent" in seed).toBe(true);
    if (!("structuredContent" in seed)) throw new Error("Expected demo-seed tool result");
    expect(seed.structuredContent.orders).toBeGreaterThan(0);

    const tableTenants = await forTenant({ client, orgId }, async (tx) => {
      const tenants: Record<string, string[]> = {};
      for (const table of businessTables) {
        const result = await tx.query<{ org_id: string }>(`SELECT org_id FROM public.${table}`);
        tenants[table] = result.rows.map((row) => row.org_id);
      }
      return tenants;
    });
    for (const table of businessTables) {
      expect(tableTenants[table].length).toBeGreaterThan(0);
      expect(tableTenants[table].every((tenant) => tenant === orgId)).toBe(true);
    }

    const summary = await tools.getSalesSummary({ groupBy: "month", limit: 5 });
    expect("structuredContent" in summary).toBe(true);
    if (!("structuredContent" in summary)) throw new Error("Expected sales-summary tool result");
    expect(summary.structuredContent.orderCount).toBeGreaterThan(0);

    const orders = await tools.listOrders({ limit: 5 });
    expect("structuredContent" in orders).toBe(true);
    if (!("structuredContent" in orders)) throw new Error("Expected list-orders tool result");
    expect(orders.structuredContent.orders.length).toBeGreaterThan(0);

    const customers = await tools.listTopCustomers({ limit: 5 });
    expect("structuredContent" in customers).toBe(true);
    if (!("structuredContent" in customers)) throw new Error("Expected top-customers tool result");
    expect(customers.structuredContent.customers.length).toBeGreaterThan(0);
    const products = await tools.listTopProducts({ limit: 5 });
    expect("structuredContent" in products).toBe(true);
    if (!("structuredContent" in products)) throw new Error("Expected top-products tool result");
    expect(products.structuredContent.products.length).toBeGreaterThan(0);
    const answer = await tools.answerBusinessQuestion({ question: "top_customers", limit: 5 });
    expect("structuredContent" in answer).toBe(true);
    if (!("structuredContent" in answer)) throw new Error("Expected business-question tool result");
    expect(answer.structuredContent.rows.length).toBeGreaterThan(0);
    const comparison = await tools.compareDesigns({
      question: "top_products",
      year: 2025,
      limit: 5,
    });
    expect("structuredContent" in comparison).toBe(true);
    if (!("structuredContent" in comparison)) throw new Error("Expected design-comparison tool result");
    expect(comparison.structuredContent.normalizedRows.length).toBeGreaterThan(0);
    const schema = await tools.describeSchema();
    expect("structuredContent" in schema).toBe(true);
    if (!("structuredContent" in schema)) throw new Error("Expected schema-description tool result");
    expect(schema.structuredContent.tables.length).toBeGreaterThan(0);

    const orderReferences = await forTenant({ client, orgId }, async (tx) => {
      const result = await tx.query<{ customer_id: string; product_id: string }>(
        `SELECT c.customer_id, p.product_id
         FROM customers c CROSS JOIN products p
         WHERE c.org_id = $1 AND p.org_id = $1
         ORDER BY c.customer_id, p.product_id
         LIMIT 1`,
        [orgId],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Expected company-scoped customer and product");
      return row;
    });
    const created = await tools.createOrder({
      orderId: "MATRIX-ORDER-001",
      customerId: orderReferences.customer_id,
      orderDate: "2026-12-20",
      items: [{ productId: orderReferences.product_id, quantity: 1 }],
    });
    expect("structuredContent" in created).toBe(true);
  });

  it("rejects cross-company writes to every RLS-protected business table", async () => {
    const crossCompanyRows: Array<{ sql: string; values: Array<string | number> }> = [
      {
        sql: "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, $2, $3)",
        values: ["test-org-beta", "00000000-0000-4000-8000-000000000033", "Matrix Cross Category"],
      },
      {
        sql: "INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)",
        values: ["test-org-beta", "00000000-0000-4000-8000-000000000003", "Matrix Cross Customer", "matrix-cross@other.test", "Portland"],
      },
      {
        sql: "INSERT INTO public.products (org_id, product_id, category_id, sku, name, current_price_cents) VALUES ($1, $2, $3, $4, $5, $6)",
        values: ["test-org-beta", "00000000-0000-4000-8000-000000000013", "00000000-0000-4000-8000-000000000032", "MATRIX-CROSS-SKU", "Matrix Cross Product", 100],
      },
      {
        sql: "INSERT INTO public.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)",
        values: ["test-org-beta", "MATRIX-CROSS-ORDER", "00000000-0000-4000-8000-000000000002", "2026-12-20"],
      },
      {
        sql: "INSERT INTO public.order_items (org_id, order_id, order_line_number, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5, $6)",
        values: ["test-org-beta", "TEST-ORDER-BETA", 99, "00000000-0000-4000-8000-000000000012", 1, 4000],
      },
    ];

    for (const row of crossCompanyRows) {
      await expect(
        forTenant({ client, orgId: "test-org-alpha" }, (tx) => tx.query(row.sql, row.values)),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("checks business queries with RLS bypassed so missing org filters are visible", async () => {
    const orgId = "test-org-alpha";
    const tools = createSalesToolHandlers(createTestTenantRunner(databaseUrl), {
      userId: "query-audit-admin",
      orgId,
      role: "admin",
      tier: "shared",
      databaseBindingName: "HYPERDRIVE_SHARED",
    }, testEmbedder);

    const summary = await tools.getSalesSummary({ groupBy: "month", limit: 10 });
    expect("structuredContent" in summary).toBe(true);
    if (!("structuredContent" in summary)) throw new Error("Expected sales-summary tool result");
    expect(summary.structuredContent.orderCount).toBe(1);
    expect(summary.structuredContent.revenueCents).toBe("4600");

    const orders = await tools.listOrders({ limit: 10 });
    expect("structuredContent" in orders).toBe(true);
    if (!("structuredContent" in orders)) throw new Error("Expected list-orders tool result");
    expect(orders.structuredContent.orders.map((order) => order.orderId)).toEqual([
      "TEST-ORDER-ALPHA",
    ]);

    const customers = await tools.listTopCustomers({ limit: 10 });
    expect("structuredContent" in customers).toBe(true);
    if (!("structuredContent" in customers)) throw new Error("Expected top-customers tool result");
    expect(customers.structuredContent.customers.map((customer) => customer.name)).toEqual([
      "Northwind Retail",
    ]);

    const products = await tools.listTopProducts({ limit: 10 });
    expect("structuredContent" in products).toBe(true);
    if (!("structuredContent" in products)) throw new Error("Expected top-products tool result");
    expect(products.structuredContent.products.map((product) => product.name)).toEqual([
      "Widget A",
    ]);

    const answer = await tools.answerBusinessQuestion({ question: "top_customers", limit: 10 });
    expect("structuredContent" in answer).toBe(true);
    if (!("structuredContent" in answer)) throw new Error("Expected business-question tool result");
    expect(answer.structuredContent.rows.map((row) => row.label)).toEqual(["Northwind Retail"]);

    const comparison = await tools.compareDesigns({
      question: "top_products",
      year: 2026,
      limit: 10,
    });
    expect("structuredContent" in comparison).toBe(true);
    if (!("structuredContent" in comparison)) throw new Error("Expected design-comparison tool result");
    expect(comparison.structuredContent.normalizedRows.map((row) => row.label)).toEqual([
      "Widget A",
    ]);
    expect(comparison.structuredContent.flatRows).toEqual([]);

    const schema = await tools.describeSchema();
    expect("structuredContent" in schema).toBe(true);
    if (!("structuredContent" in schema)) throw new Error("Expected schema-description tool result");
    expect(schema.structuredContent.tables.length).toBeGreaterThan(0);

    const unavailableProduct = await tools.createOrder({
      orderId: "QUERY-AUDIT-FOREIGN-PRODUCT",
      customerId: "00000000-0000-4000-8000-000000000001",
      orderDate: "2026-12-20",
      items: [{ productId: "00000000-0000-4000-8000-000000000012", quantity: 1 }],
    });
    const missingProduct = await tools.createOrder({
      orderId: "QUERY-AUDIT-MISSING-PRODUCT",
      customerId: "00000000-0000-4000-8000-000000000001",
      orderDate: "2026-12-20",
      items: [{ productId: "00000000-0000-4000-8000-000000000099", quantity: 1 }],
    });
    expect("isError" in unavailableProduct && unavailableProduct.isError).toBe(true);
    expect("isError" in missingProduct && missingProduct.isError).toBe(true);
    expect(unavailableProduct.content[0]?.text).toBe(missingProduct.content[0]?.text);

    const unavailableCustomer = await tools.createOrder({
      orderId: "QUERY-AUDIT-FOREIGN-CUSTOMER",
      customerId: "00000000-0000-4000-8000-000000000002",
      orderDate: "2026-12-20",
      items: [{ productId: "00000000-0000-4000-8000-000000000011", quantity: 1 }],
    });
    const missingCustomer = await tools.createOrder({
      orderId: "QUERY-AUDIT-MISSING-CUSTOMER",
      customerId: "00000000-0000-4000-8000-000000000099",
      orderDate: "2026-12-20",
      items: [{ productId: "00000000-0000-4000-8000-000000000011", quantity: 1 }],
    });
    expect("isError" in unavailableCustomer && unavailableCustomer.isError).toBe(true);
    expect("isError" in missingCustomer && missingCustomer.isError).toBe(true);
    expect(unavailableCustomer.content[0]?.text).toBe(missingCustomer.content[0]?.text);

    const copyOrgId = "test-org-query-audit-copy";
    const auditDatabase = new Client({ connectionString: databaseUrl });
    await auditDatabase.connect();
    try {
      const expected = await auditDatabase.query<{
        categories: number;
        customers: number;
        products: number;
        orders: number;
        order_items: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.categories WHERE org_id = 'demo-stockroom') AS categories,
           (SELECT COUNT(*)::int FROM public.customers WHERE org_id = 'demo-stockroom') AS customers,
           (SELECT COUNT(*)::int FROM public.products WHERE org_id = 'demo-stockroom') AS products,
           (SELECT COUNT(*)::int FROM public.orders WHERE org_id = 'demo-stockroom') AS orders,
           (SELECT COUNT(*)::int FROM public.order_items WHERE org_id = 'demo-stockroom') AS order_items`,
      );
      const copyTools = createSalesToolHandlers(createTestTenantRunner(databaseUrl), {
        userId: "query-audit-copy-admin",
        orgId: copyOrgId,
        role: "admin",
        tier: "shared",
        databaseBindingName: "HYPERDRIVE_SHARED",
      }, testEmbedder);
      const copied = await copyTools.copyDemoSales();
      expect("structuredContent" in copied).toBe(true);
      if (!("structuredContent" in copied)) throw new Error("Expected demo-seed tool result");
      expect(copied.structuredContent).toEqual({
        categories: expected.rows[0]?.categories,
        customers: expected.rows[0]?.customers,
        products: expected.rows[0]?.products,
        orders: expected.rows[0]?.orders,
        orderItems: expected.rows[0]?.order_items,
      });
    } finally {
      await auditDatabase.end();
    }
  });
});
