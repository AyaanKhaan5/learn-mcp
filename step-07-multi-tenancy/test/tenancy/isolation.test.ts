import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Client as PgClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { OrganizationAdapter } from "../../src/auth";
import { createServer } from "../../src/server";
import { forTenant, tenantConnectionString } from "../../src/database";
import { resolveTenantContext, type TenantContext } from "../../src/tenant";

const companyA: TenantContext = {
  orgId: "company-alpha",
  userId: "user-alpha",
  role: "admin",
  tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED",
};

const companyB: TenantContext = {
  orgId: "company-beta",
  userId: "user-beta",
  role: "admin",
  tier: "enterprise",
  databaseBindingName: "HYPERDRIVE_ENTERPRISE",
};

const customerA = "00000000-0000-4000-8000-000000000011";
const customerB = "00000000-0000-4000-8000-000000000012";
const productB = "00000000-0000-4000-8000-000000000022";

interface FixtureOrder {
  orgId: string;
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  line_count: number;
  units_sold: string;
  revenue_cents: string;
}

class RlsFixtureDatabase {
  private transactionOrg: string | null = null;
  readonly statements: string[] = [];

  constructor(
    readonly databaseName: string,
    private readonly orders: FixtureOrder[],
  ) {}

  // Models forced RLS: table reads are filtered by the tenant set in this transaction.
  async query<Row = unknown>(sql: string, values: unknown[] = []) {
    const statement = sql.trim().replace(/\s+/g, " ");
    const normalized = statement.toLowerCase();
    this.statements.push(statement);

    if (normalized === "begin") return this.result<Row>([]);
    if (normalized === "commit" || normalized === "rollback") {
      this.transactionOrg = null;
      return this.result<Row>([]);
    }
    if (normalized.startsWith("select set_config('app.tenant_id'")) {
      this.transactionOrg = String(values[0]);
      return this.result<Row>([{ set_config: this.transactionOrg }]);
    }
    if (normalized.startsWith("select current_database() as database_name")) {
      return this.result<Row>([{
        database_name: this.databaseName,
        database_user: "stockroom_connector",
        tenant_id: this.transactionOrg,
      }]);
    }
    if (normalized.startsWith("select order_id, org_id from orders")) {
      return this.result<Row>(
        this.orders
          .filter((order) => order.orgId === this.transactionOrg)
          .map(({ order_id, orgId }) => ({ order_id, org_id: orgId })),
      );
    }
    if (normalized.startsWith("select o.order_id")) {
      const requestedOrg = String(values[0]);
      const cursorDate = values[5] === null ? null : String(values[5]);
      const cursorId = values[6] === null ? null : String(values[6]);
      const rows = this.orders
        .filter((order) =>
          order.orgId === this.transactionOrg
          && order.orgId === requestedOrg
          && (
            cursorDate === null
            || order.order_date < cursorDate
            || (order.order_date === cursorDate && order.order_id < cursorId!)
          ),
        )
        .sort((left, right) =>
          right.order_date.localeCompare(left.order_date)
          || right.order_id.localeCompare(left.order_id),
        )
        .map(({ orgId: _orgId, ...order }) => order);
      return this.result<Row>(rows);
    }
    if (normalized.startsWith("select 1 from customers")) {
      const requestedOrg = String(values[0]);
      const requestedCustomer = String(values[1]);
      const available =
        this.transactionOrg === requestedOrg
        && ((requestedOrg === companyA.orgId && requestedCustomer === customerA)
          || (requestedOrg === companyB.orgId && requestedCustomer === customerB));
      return this.result<Row>(available ? [{ "?column?": 1 }] : []);
    }

    throw new Error(`The tenant isolation fixture does not support SQL: ${statement}`);
  }

  private result<Row>(rows: unknown[]) {
    return { rows: rows as Row[], rowCount: rows.length };
  }
}

const sharedDatabase = new RlsFixtureDatabase("stockroom_shared", [
  {
    orgId: companyA.orgId,
    order_id: "ALPHA-ORDER-1",
    order_date: "2026-03-10",
    customer_id: customerA,
    customer_name: "Alpha Supply",
    line_count: 1,
    units_sold: "2",
    revenue_cents: "4200",
  },
  {
    orgId: companyB.orgId,
    order_id: "BETA-SECRET-ORDER",
    order_date: "2026-03-09",
    customer_id: customerB,
    customer_name: "Beta Confidential",
    line_count: 1,
    units_sold: "99",
    revenue_cents: "999999",
  },
]);

const enterpriseDatabase = new RlsFixtureDatabase("stockroom_enterprise", [
  {
    orgId: companyB.orgId,
    order_id: "BETA-SECRET-ORDER",
    order_date: "2026-03-09",
    customer_id: customerB,
    customer_name: "Beta Confidential",
    line_count: 1,
    units_sold: "99",
    revenue_cents: "999999",
  },
]);

const bindings = {
  HYPERDRIVE_SHARED: { connectionString: "fixture://shared" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "fixture://company-beta" },
};

const databases = new Map([
  ["fixture://shared", sharedDatabase],
  ["fixture://company-beta", enterpriseDatabase],
]);
const selectedBindings: string[] = [];

const kvValues = new Map<string, string>([
  ["org:company-alpha:settings", JSON.stringify({
    currency: "USD",
    fiscalYearStartMonth: 1,
    salesThreshold: 500,
    updatedAt: null,
  })],
  ["org:company-beta:settings", JSON.stringify({
    currency: "SECRET",
    fiscalYearStartMonth: 12,
    salesThreshold: 999999,
    updatedAt: null,
  })],
]);

const kv = {
  get: vi.fn(async (key: string) => kvValues.get(key) ?? null),
  put: vi.fn(async (key: string, value: string) => { kvValues.set(key, value); }),
  delete: vi.fn(async (key: string) => { kvValues.delete(key); }),
};

const memberRowsByCompany = new Map([
  [companyA.orgId, [{ name: "Alpha Admin", email: "alpha@example.com", role: "admin" }]],
  [companyB.orgId, [{ name: "Beta Admin", email: "beta@example.com", role: "admin" }]],
]);
const d1Bind = vi.fn((orgId: string) => ({
  all: async () => ({ results: memberRowsByCompany.get(orgId) ?? [] }),
}));

const adapter = {
  findMany: vi.fn(async ({ model, where }: { model: string; where?: { field: string; value: string }[] }) =>
    model === "member" && where?.some(({ field, value }) => field === "userId" && value === companyA.userId)
      ? [{ organizationId: companyA.orgId }]
      : []),
  findOne: vi.fn(async ({ model, where }: { model: string; where?: { field: string; value: string }[] }) => {
    const id = where?.find(({ field }) => field === "id")?.value;
    return model === "organization" && id === companyA.orgId
      ? { name: "Alpha Supply", slug: "alpha-supply" }
      : null;
  }),
  create: vi.fn(async () => ({})),
  update: vi.fn(async () => null),
  delete: vi.fn(async () => undefined),
  count: vi.fn(async () => 0),
} as unknown as OrganizationAdapter;

const env = {
  ...bindings,
  TENANT_SETTINGS: kv as unknown as KVNamespace,
  BETTER_AUTH_URL: "https://stockroom.example",
  DB: {
    prepare: () => ({ bind: d1Bind }),
  },
} as unknown as Env;

async function connectMcp(tenant: TenantContext) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const runInTenant = async <T>(
    ctx: TenantContext,
    operation: (client: PgClient) => Promise<T>,
  ): Promise<T> => {
    const binding = ctx.databaseBindingName;
    const connectionString = tenantConnectionString(bindings, ctx);
    const database = databases.get(connectionString);
    if (!database) throw new Error(`No fixture database is registered for ${binding}`);
    selectedBindings.push(binding);
    return forTenant(
      { client: database as unknown as PgClient, orgId: ctx.orgId },
      operation,
    );
  };
  const server = createServer(env, tenant, adapter, runInTenant);
  const client = new Client({ name: "tenant-isolation-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

async function expectToolDenied(action: () => Promise<{ isError?: boolean }>, message: string) {
  const result = await action();
  expect(result.isError, message).toBe(true);
}

async function expectUnavailable(action: () => Promise<unknown>, message: string) {
  let denied = false;
  try {
    const result = await action();
    denied = typeof result === "object" && result !== null && "isError" in result
      ? result.isError === true
      : false;
  } catch {
    denied = true;
  }
  expect(denied, message).toBe(true);
}

function directoryDb(members: Array<{ userId: string; orgId: string; role: string }>) {
  const tenants = new Map([
    [companyA.orgId, { tier: "shared", database_binding_name: "HYPERDRIVE_SHARED" }],
    [companyB.orgId, { tier: "enterprise", database_binding_name: "HYPERDRIVE_ENTERPRISE" }],
  ]);
  return {
    prepare: (sql: string) => ({
      bind: (...values: string[]) => ({
        first: async () => {
          if (sql.includes('FROM "member"')) {
            const member = members.find(
              ({ userId, orgId }) => userId === values[0] && orgId === values[1],
            );
            return member ? { role: member.role } : null;
          }
          if (sql.includes('FROM "tenants"')) return tenants.get(values[0]);
          return null;
        },
        run: async () => ({ success: true }),
      }),
    }),
  } as unknown as D1Database;
}

describe("cross-company access controls", () => {
  it("rejects foreign tenant inputs across every tool and filters guessed order IDs", async () => {
    const { client } = await connectMcp(companyA);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);

      for (const tool of tools) {
        await expectToolDenied(
          () => client.callTool({ name: tool.name, arguments: { org_id: companyB.orgId } }),
          `${tool.name} accepted a company B identifier`,
        );
      }

      await expectToolDenied(
        () => client.callTool({
          name: "list_orders",
          arguments: { orderId: "BETA-SECRET-ORDER" },
        }),
        "list_orders accepted a guessed company B order ID",
      );

      const foreignCursor = btoa(JSON.stringify({
        orgId: companyB.orgId,
        orderDate: "2026-03-15",
        orderId: "BETA-SECRET-ORDER",
      })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      await expectToolDenied(
        () => client.callTool({
          name: "list_orders",
          arguments: { cursor: foreignCursor, limit: 10 },
        }),
        "list_orders accepted a company B page cursor",
      );

      const guessedForeignCustomer = await client.callTool({
        name: "create_order",
        arguments: {
          orderId: "GUESSED-BETA-ORDER",
          customerId: customerB,
          orderDate: "2026-03-20",
          items: [{ productId: productB, quantity: 1 }],
        },
      });
      expect(guessedForeignCustomer.isError).toBe(true);
      expect(JSON.stringify(guessedForeignCustomer)).not.toContain("Beta Confidential");

      const settings = await client.callTool({ name: "get_company_settings", arguments: {} });
      expect(settings.structuredContent).toMatchObject({ currency: "USD", salesThreshold: 500 });
      expect(kv.get).toHaveBeenCalledWith("org:company-alpha:settings");
      expect(kv.get).not.toHaveBeenCalledWith("org:company-beta:settings");
      await expectToolDenied(
        () => client.callTool({
          name: "get_company_settings",
          arguments: { key: "org:company-beta:settings" },
        }),
        "get_company_settings accepted a guessed company B KV key",
      );

      const companies = await client.callTool({ name: "list_my_companies", arguments: {} });
      expect(JSON.stringify(companies)).not.toContain(companyB.orgId);
      const members = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(JSON.stringify(members)).toContain("Alpha Admin");
      expect(JSON.stringify(members)).not.toContain("Beta Admin");
      expect(d1Bind).toHaveBeenLastCalledWith(companyA.orgId);
      expect(selectedBindings).toContain("HYPERDRIVE_SHARED");
      expect(selectedBindings).not.toContain("HYPERDRIVE_ENTERPRISE");
    } finally {
      await client.close();
    }
  });

  it("rejects guessed note/resource URIs and prompts because none are exposed", async () => {
    const { client } = await connectMcp(companyA);
    try {
      expect((await client.listResources()).resources).toEqual([]);
      expect((await client.listPrompts()).prompts).toEqual([]);

      for (const uri of [
        "notes://company-beta/private/quarterly-plan",
        "resource://company-beta/orders/BETA-SECRET-ORDER",
      ]) {
        await expectUnavailable(
          () => client.readResource({ uri }),
          `readResource exposed ${uri}`,
        );
      }
      await expectUnavailable(
        () => client.getPrompt({ name: "company-beta-private-report" }),
        "getPrompt exposed a company B prompt",
      );
    } finally {
      await client.close();
    }
  });

  it("routes the dedicated company separately and RLS filters an unscoped query", async () => {
    const directory = directoryDb([
      { userId: companyA.userId, orgId: companyA.orgId, role: "admin" },
      { userId: companyB.userId, orgId: companyB.orgId, role: "admin" },
    ]);

    await expect(resolveTenantContext(directory, companyA.userId, companyA.orgId))
      .resolves.toMatchObject({ tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" });
    await expect(resolveTenantContext(directory, companyB.userId, companyB.orgId))
      .resolves.toMatchObject({ tier: "enterprise", databaseBindingName: "HYPERDRIVE_ENTERPRISE" });

    expect(tenantConnectionString(bindings, companyA)).toBe("fixture://shared");
    expect(tenantConnectionString(bindings, companyB)).toBe("fixture://company-beta");

    const result = await forTenant(
      { client: sharedDatabase as unknown as PgClient, orgId: companyA.orgId },
      (transaction) =>
        transaction.query<{ order_id: string; org_id: string }>(
          "SELECT order_id, org_id FROM orders",
        ),
    );
    expect(result.rows).toEqual([{ order_id: "ALPHA-ORDER-1", org_id: companyA.orgId }]);
    expect(sharedDatabase.statements.at(-2)).toBe("SELECT order_id, org_id FROM orders");
    expect(result.rows.some((row) => row.org_id === companyB.orgId)).toBe(false);

    const { client: betaClient } = await connectMcp(companyB);
    try {
      const betaOrders = await betaClient.callTool({ name: "list_orders", arguments: {} });
      expect(betaOrders.structuredContent).toMatchObject({
        orders: [expect.objectContaining({ orderId: "BETA-SECRET-ORDER" })],
      });
      expect(selectedBindings).toContain("HYPERDRIVE_ENTERPRISE");
    } finally {
      await betaClient.close();
    }
  });

  it("reports the routed database and transaction tenant only to company admins", async () => {
    const shared = await connectMcp(companyA);
    try {
      const route = await shared.client.callTool({
        name: "inspect_tenant_database",
        arguments: {},
      });
      expect(route.structuredContent).toEqual({
        databaseName: "stockroom_shared",
        databaseUser: "stockroom_connector",
        tenantId: companyA.orgId,
        databaseBindingName: "HYPERDRIVE_SHARED",
        tier: "shared",
      });
    } finally {
      await shared.client.close();
    }

    const enterprise = await connectMcp(companyB);
    try {
      const route = await enterprise.client.callTool({
        name: "inspect_tenant_database",
        arguments: {},
      });
      expect(route.structuredContent).toEqual({
        databaseName: "stockroom_enterprise",
        databaseUser: "stockroom_connector",
        tenantId: companyB.orgId,
        databaseBindingName: "HYPERDRIVE_ENTERPRISE",
        tier: "enterprise",
      });
    } finally {
      await enterprise.client.close();
    }

    const member = await connectMcp({ ...companyA, role: "member" });
    try {
      const denied = await member.client.callTool({
        name: "inspect_tenant_database",
        arguments: {},
      });
      expect(denied.isError).toBe(true);
      expect(denied.content).toContainEqual(
        expect.objectContaining({ text: expect.stringContaining("403 Forbidden") }),
      );
    } finally {
      await member.client.close();
    }
  });

  it("refuses switching to a non-member company and denies the next lookup after removal", async () => {
    const members = [
      { userId: companyA.userId, orgId: companyA.orgId, role: "admin" },
      { userId: companyB.userId, orgId: companyB.orgId, role: "admin" },
    ];
    const directory = directoryDb(members);

    await expect(resolveTenantContext(directory, companyA.userId, companyA.orgId))
      .resolves.toMatchObject({ orgId: companyA.orgId });
    await expect(resolveTenantContext(directory, companyA.userId, companyB.orgId))
      .resolves.toBeNull();

    members.splice(0, 1);
    await expect(resolveTenantContext(directory, companyA.userId, companyA.orgId))
      .resolves.toBeNull();
  });
});
