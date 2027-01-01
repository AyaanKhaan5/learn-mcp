import { randomUUID } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { OrganizationAdapter } from "../src/auth";
import { createServer } from "../src/server";
import { forTenant, withPgClient } from "../src/database";
import type { TenantContext } from "../src/tenant";

const connectionString =
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED
  ?? process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

if (!connectionString) {
  throw new Error(
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED is required.",
  );
}

const identity: TenantContext = {
  userId: "step08-live-mcp-test",
  orgId: "demo-stockroom",
  role: "admin",
  tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED",
};
const unusedOrganizationAdapter = {
  findMany: async () => [],
  findOne: async () => null,
  create: async () => ({}),
  update: async () => null,
  delete: async () => undefined,
  count: async () => 0,
} as unknown as OrganizationAdapter;

async function callMcpTool(name: string, arguments_: Record<string, unknown>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = await createServer(
    { HYPERDRIVE_SHARED: { connectionString }, EMBEDDINGS_MODE: "test" } as Env,
    identity,
    unusedOrganizationAdapter,
  );
  const client = new Client({ name: "step08-live-mcp-test", version: "1.0.0" });

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await client.callTool({ name, arguments: arguments_ });
  } finally {
    await client.close().catch(() => undefined);
  }
}

describe("live MCP calls against the Step 09 Neon branch", () => {
  it("returns customer-grouped sales summary through tools/call", async () => {
    const result = await callMcpTool("get_sales_summary", {
      groupBy: "customer",
      limit: 5,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      groupBy: "customer",
      breakdown: expect.arrayContaining([
        expect.objectContaining({
          label: expect.any(String),
          orderCount: expect.any(Number),
          unitsSold: expect.any(String),
          revenueCents: expect.any(String),
        }),
      ]),
    });
  });

  it("creates an order through tools/call and removes the test order", async () => {
    const catalogueItem = await withPgClient(connectionString, (client) =>
      forTenant({ client, orgId: identity.orgId }, async (transaction) => {
        const result = await transaction.query<{
          customer_id: string;
          product_id: string;
        }>(
          `SELECT c.customer_id, p.product_id
           FROM customers c
           CROSS JOIN products p
           WHERE c.org_id = $1 AND p.org_id = $1
           ORDER BY c.customer_id, p.product_id
           LIMIT 1`,
          [identity.orgId],
        );
        const row = result.rows[0];
        if (!row) throw new Error("No customer/product pair is available for the MCP order test.");
        return row;
      }),
    );
    const orderId = `MCP-TEST-${randomUUID()}`;

    try {
      const result = await callMcpTool("create_order", {
        orderId,
        customerId: catalogueItem.customer_id,
        orderDate: new Date().toISOString().slice(0, 10),
        items: [{ productId: catalogueItem.product_id, quantity: 1 }],
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        orderId,
        customerId: catalogueItem.customer_id,
        lineCount: 1,
        unitsSold: 1,
      });
    } finally {
      await withPgClient(connectionString, (client) =>
        forTenant({ client, orgId: identity.orgId }, async (transaction) => {
          await transaction.query(
            "DELETE FROM order_items WHERE org_id = $1 AND order_id = $2",
            [identity.orgId, orderId],
          );
          await transaction.query(
            "DELETE FROM orders WHERE org_id = $1 AND order_id = $2",
            [identity.orgId, orderId],
          );
        }),
      );
    }
  });
});
