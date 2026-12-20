import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  answerBusinessQuestion,
  compareDesigns,
  describeSalesSchema,
  getSalesSummary,
  listTopCustomers,
  listTopProducts,
} from "../src/sales";
import { copyDemoSalesToCompany } from "../src/sales-seed";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("TEST_DATABASE_URL is set by npm run test:postgres.");
}

const client = new Client({ connectionString: databaseUrl });
client.on("error", (error) => {
  console.error("PostgreSQL integration test client emitted an error", { message: error.message });
});

beforeAll(async () => {
  await client.connect();
});

afterAll(async () => {
  await client.end();
});

describe("sales queries against the test-owned PostgreSQL database", () => {
  it("returns sales totals only for the authenticated company's organization ID", async () => {
    await expect(getSalesSummary(client, "test-org-alpha", {})).resolves.toMatchObject({
      orderCount: 1,
      unitsSold: "2",
      revenueCents: "4600",
    });
    await expect(getSalesSummary(client, "test-org-beta", {})).resolves.toMatchObject({
      orderCount: 1,
      unitsSold: "1",
      revenueCents: "4000",
    });
    await expect(getSalesSummary(client, "unknown-org", {})).resolves.toMatchObject({
      orderCount: 0,
      unitsSold: "0",
      revenueCents: "0",
    });
  });

  it("ranks customers and products using stored order-item prices", async () => {
    await expect(listTopCustomers(client, "test-org-alpha", 5)).resolves.toEqual({
      customers: [
        {
          customerId: "00000000-0000-4000-8000-000000000001",
          name: "Northwind Retail",
          orderCount: 1,
          revenueCents: "4600",
        },
      ],
    });
    await expect(listTopProducts(client, "test-org-alpha", 5)).resolves.toEqual({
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
      client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date)
         VALUES ('test-org-alpha', 'CROSS-TENANT-ORDER', '00000000-0000-4000-8000-000000000002', '2026-11-02')`,
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("answers only named questions with results scoped to the requested company", async () => {
    await expect(
      answerBusinessQuestion(client, "test-org-alpha", "monthly_revenue", { year: 2026, limit: 10 }),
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
      answerBusinessQuestion(client, "unknown-org", "monthly_revenue", { year: 2026, limit: 10 }),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("compares the flat baseline only with this company's copied order IDs and reports anomalies", async () => {
    await copyDemoSalesToCompany(client, "test-org-compare");
    const result = await compareDesigns(
      client,
      "test-org-compare",
      "top_products",
      { year: 2025, limit: 25 },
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
      client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date)
         VALUES ('test-org-alpha', 'CROSS-TENANT-ORDER', '00000000-0000-4000-8000-000000000002', '2026-11-02')`,
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("copies demo rows into one company idempotently", async () => {
    const first = await copyDemoSalesToCompany(client, "test-org-seed");
    expect(first).toMatchObject({
      categories: expect.any(Number),
      customers: expect.any(Number),
      products: expect.any(Number),
      orders: expect.any(Number),
      orderItems: expect.any(Number),
    });
    expect(first.orders).toBeGreaterThan(0);
    expect(first.orderItems).toBeGreaterThan(0);

    const second = await copyDemoSalesToCompany(client, "test-org-seed");
    expect(second).toEqual({
      categories: 0,
      customers: 0,
      products: 0,
      orders: 0,
      orderItems: 0,
    });
    await expect(getSalesSummary(client, "test-org-seed", {})).resolves.toMatchObject({
      orderCount: first.orders,
    });
  });

  it("does not allow copying demo rows into the demo company itself", async () => {
    await expect(copyDemoSalesToCompany(client, "demo-stockroom")).rejects.toThrow(
      "A real signed-in company is required",
    );
  });
});
