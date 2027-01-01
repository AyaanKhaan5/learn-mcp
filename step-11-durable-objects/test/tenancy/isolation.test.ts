import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Client as PgClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { OrganizationAdapter } from "../../src/auth";
import { createServer } from "../../src/server";
import { forTenant, tenantConnectionString } from "../../src/database";
import { resolveTenantContext, type TenantContext } from "../../src/tenant";
import type { Embedder } from "../../src/embeddings";
import * as z from "zod";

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
const productA = "00000000-0000-4000-8000-000000000011";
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

interface FixturePolicyPassage {
  org_id: string;
  document_id: string;
  title: string;
  line: number;
  content: string;
  distance: number;
}

interface FixtureProduct {
  org_id: string;
  product_id: string;
  sku: string;
  name: string;
  description: string;
  distance: number;
}

interface FixturePlaybook {
  org_id: string;
  sales_target: string;
  product_terms: string;
  sign_off_steps: string;
  updated_at: string;
}

class RlsFixtureDatabase {
  private transactionOrg: string | null = null;
  readonly statements: string[] = [];

  constructor(
    readonly databaseName: string,
    private readonly orders: FixtureOrder[],
    private readonly policyPassages: FixturePolicyPassage[] = [],
    private readonly products: FixtureProduct[] = [],
    private readonly playbooks: FixturePlaybook[] = [],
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
    if (normalized.startsWith("select p.document_id")) {
      const requestedOrg = String(values[0]);
      const rows = this.policyPassages
        .filter((passage) => passage.org_id === this.transactionOrg && passage.org_id === requestedOrg)
        .sort((left, right) => left.distance - right.distance)
        .slice(0, 3)
        .map(({ org_id: _orgId, ...passage }) => passage);
      return this.result<Row>(rows);
    }
    if (normalized.startsWith("select product_id::text as product_id")) {
      const requestedOrg = String(values[0]);
      const rows = this.products
        .filter((product) => product.org_id === this.transactionOrg && product.org_id === requestedOrg)
        .sort((left, right) => left.distance - right.distance)
        .slice(0, 3)
        .map(({ org_id: _orgId, ...product }) => product);
      return this.result<Row>(rows);
    }
    if (normalized.startsWith("select sales_target, product_terms, sign_off_steps, updated_at")) {
      const requestedOrg = String(values[0]);
      const row = this.playbooks.find((playbook) =>
        playbook.org_id === this.transactionOrg
        && playbook.org_id === requestedOrg,
      );
      return this.result<Row>(row ? [row] : []);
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
    if (normalized.startsWith("select product_id, current_price_cents from products")) {
      const requestedOrg = String(values[0]);
      const requestedProductIds = values[1] as string[];
      const productId = requestedOrg === companyA.orgId
        ? "00000000-0000-4000-8000-000000000011"
        : "00000000-0000-4000-8000-000000000012";
      return this.result<Row>(
        this.transactionOrg === requestedOrg && requestedProductIds.includes(productId)
          ? [{ product_id: productId, current_price_cents: 2100 }]
          : [],
      );
    }
    if (normalized.startsWith("insert into orders (org_id, order_id, customer_id, order_date)")) {
      const [orgId, orderId, customerId, orderDate] = values.map(String);
      this.orders.push({
        orgId,
        order_id: orderId,
        order_date: orderDate,
        customer_id: customerId,
        customer_name: orgId === companyA.orgId ? "Alpha Supply" : "Beta Confidential",
        line_count: 1,
        units_sold: "1",
        revenue_cents: "2100",
      });
      return this.result<Row>([]);
    }
    if (normalized.startsWith("insert into order_items")) {
      return this.result<Row>([]);
    }

    throw new Error(`The tenant isolation fixture does not support SQL: ${statement}`);
  }

  removeDraftOrders(): void {
    for (let index = this.orders.length - 1; index >= 0; index -= 1) {
      if (this.orders[index]?.order_id.startsWith("DRAFT-")) {
        this.orders.splice(index, 1);
      }
    }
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
], [
  {
    org_id: companyA.orgId,
    document_id: "alpha-policy",
    title: "Alpha Sales Policy",
    line: 1,
    content: "Discounts above 10 percent need account manager approval.",
    distance: 0.1,
  },
  {
    org_id: companyB.orgId,
    document_id: "beta-policy",
    title: "Beta Sales Policy",
    line: 1,
    content: "Discounts above 15 percent need a regional director.",
    distance: 0.05,
  },
], [
  {
    org_id: companyA.orgId,
    product_id: "00000000-0000-4000-8000-000000000011",
    sku: "SKU-ALPHA",
    name: "Widget A",
    description: "A lightweight widget for retail counters.",
    distance: 0.1,
  },
  {
    org_id: companyB.orgId,
    product_id: "00000000-0000-4000-8000-000000000012",
    sku: "SKU-BETA",
    name: "Widget B",
    description: "A premium widget for private clinics.",
    distance: 0.05,
  },
], [
  {
    org_id: companyA.orgId,
    sales_target: "500",
    product_terms: "Net 30 for approved Alpha accounts.",
    sign_off_steps: "Alpha sales director approves.",
    updated_at: "2026-03-01T00:00:00.000Z",
  },
  {
    org_id: companyB.orgId,
    sales_target: "999999",
    product_terms: "Beta confidential terms.",
    sign_off_steps: "Beta regional director approves.",
    updated_at: "2026-03-01T00:00:00.000Z",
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
], [
  {
    org_id: companyB.orgId,
    document_id: "beta-policy",
    title: "Beta Sales Policy",
    line: 1,
    content: "Discounts above 15 percent need a regional director.",
    distance: 0.05,
  },
], [
  {
    org_id: companyB.orgId,
    product_id: "00000000-0000-4000-8000-000000000012",
    sku: "SKU-BETA",
    name: "Widget B",
    description: "A premium widget for private clinics.",
    distance: 0.05,
  },
], [
  {
    org_id: companyB.orgId,
    sales_target: "999999",
    product_terms: "Beta confidential terms.",
    sign_off_steps: "Beta regional director approves.",
    updated_at: "2026-03-01T00:00:00.000Z",
  },
]);

const bindings = {
  HYPERDRIVE_SHARED: { connectionString: "fixture://shared" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "fixture://company-beta" },
  USER_STATE: {
    getByName: (name: string) => {
      let draft = draftByName.get(name) ?? null;
      const saveDraft = (value: {
        customerId: string;
        items: Array<{ productId: string; quantity: number }>;
        updatedAt: number;
        expiresAt: number;
      }) => {
        draft = value;
        draftByName.set(name, value);
      };
      return {
        addDraftItems: async (
          customerId: string,
          items: Array<{ productId: string; quantity: number }>,
        ) => {
          if (draft && draft.customerId !== customerId) {
            throw new Error("Clear the current draft before changing its customer.");
          }
          const combined = new Map(
            (draft?.items ?? []).map((item) => [item.productId, item.quantity]),
          );
          for (const item of items) {
            combined.set(item.productId, (combined.get(item.productId) ?? 0) + item.quantity);
          }
          const updatedDraft = {
            customerId,
            items: [...combined].map(([productId, quantity]) => ({ productId, quantity })),
            updatedAt: Date.now(),
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          };
          saveDraft(updatedDraft);
          return updatedDraft;
        },
        getDraftOrder: async () => draftByName.get(name) ?? null,
        clearDraftOrder: async () => {
          draftByName.delete(name);
          draft = null;
        },
        consumeRateLimit: async (limit: number, windowMs: number) => {
          const now = Date.now();
          let current = writeCountsByName.get(name);
          if (!current || current.resetAt <= now) {
            current = { count: 0, resetAt: now + windowMs };
          }
          current.count += 1;
          writeCountsByName.set(name, current);
          return {
            allowed: current.count <= limit,
            count: current.count,
            resetAt: current.resetAt,
            limit,
          };
        },
      };
    },
  },
};
const draftByName = new Map<string, {
  customerId: string;
  items: Array<{ productId: string; quantity: number }>;
  updatedAt: number;
  expiresAt: number;
}>();
const writeCountsByName = new Map<string, { count: number; resetAt: number }>();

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
  BETTER_AUTH_URL: "https://learn-mcp-step-11.ayangood49.workers.dev",
  DB: {
    prepare: () => ({ bind: d1Bind }),
  },
} as unknown as Env;

const fixtureEmbedder: Embedder = async (texts) =>
  texts.map(() => [1, ...new Array<number>(1_023).fill(0)]);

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
  const server = await createServer(env, tenant, adapter, runInTenant, fixtureEmbedder);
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
  it("searches only the signed-in company's policy passages and products", async () => {
    selectedBindings.length = 0;
    const alpha = await connectMcp(companyA);
    try {
      const policy = await alpha.client.callTool({
        name: "search_sales_policy",
        arguments: { question: "What discount needs approval?" },
      });
      expect(policy.structuredContent).toMatchObject({
        abstained: false,
        passages: [{ document: "Alpha Sales Policy", line: 1 }],
      });
      expect(JSON.stringify(policy)).not.toContain("Beta Sales Policy");
      expect(JSON.stringify(policy)).not.toContain(companyB.orgId);

      const products = await alpha.client.callTool({
        name: "find_products",
        arguments: { question: "What widget works at a retail counter?" },
      });
      expect(JSON.stringify(products)).toContain("Widget A");
      expect(JSON.stringify(products)).not.toContain("Widget B");
    } finally {
      await alpha.client.close();
    }

    const beta = await connectMcp(companyB);
    try {
      const policy = await beta.client.callTool({
        name: "search_sales_policy",
        arguments: { question: "What discount needs approval?" },
      });
      expect(policy.structuredContent).toMatchObject({
        abstained: false,
        passages: [{ document: "Beta Sales Policy", line: 1 }],
      });
      expect(JSON.stringify(policy)).not.toContain("Alpha Sales Policy");
      expect(selectedBindings).toContain("HYPERDRIVE_ENTERPRISE");
    } finally {
      await beta.client.close();
    }
  });

  it("rejects foreign tenant inputs across every tool and filters guessed order IDs", async () => {
    selectedBindings.length = 0;
    const { client } = await connectMcp(companyA);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.find(({ name }) => name === "add_policy_document")?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      });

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

  it("keeps draft tools private by user and company and clears only after a saved order", async () => {
    const sharedUserId = "user-shared-draft";
    const alpha = await connectMcp({ ...companyA, userId: sharedUserId });
    const beta = await connectMcp({ ...companyB, userId: sharedUserId });

    try {
      const { tools } = await alpha.client.listTools();
      const toolByName = new Map(tools.map((tool) => [tool.name, tool]));
      expect(tools
        .filter((tool) => tool.annotations?.readOnlyHint === false)
        .map((tool) => tool.name)
        .sort()).toEqual([
        "add_policy_document",
        "add_to_draft",
        "clear_draft",
        "copy_demo_sales",
        "create_order",
        "invite_member",
        "remove_member",
        "submit_draft",
        "update_company_playbook",
        "update_company_settings",
      ]);
      expect(toolByName.get("add_to_draft")?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      });
      expect(toolByName.get("view_draft")?.annotations).toMatchObject({
        readOnlyHint: true,
      });
      expect(toolByName.get("clear_draft")?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      });
      expect(toolByName.get("submit_draft")?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      });

      const add = await alpha.client.callTool({
        name: "add_to_draft",
        arguments: { customerId: customerA, items: [{ productId: productA, quantity: 2 }] },
      });
      expect(add.structuredContent).toMatchObject({
        customerId: customerA,
        items: [{ productId: productA, quantity: 2 }],
      });
      expect((add.content[0] as { text?: string })?.text).toContain(productA);

      const hiddenFromOtherCompany = await beta.client.callTool({
        name: "view_draft",
        arguments: {},
      });
      expect(hiddenFromOtherCompany.structuredContent).toEqual({ draft: null });

      await alpha.client.callTool({
        name: "add_to_draft",
        arguments: { customerId: customerA, items: [{ productId: productB, quantity: 1 }] },
      });
      const rejectedSubmission = await alpha.client.callTool({
        name: "submit_draft",
        arguments: {},
      });
      expect(rejectedSubmission.isError).toBe(true);
      expect((await alpha.client.callTool({
        name: "view_draft",
        arguments: {},
      })).structuredContent).toMatchObject({
        draft: { items: expect.arrayContaining([
          { productId: productA, quantity: 2 },
          { productId: productB, quantity: 1 },
        ]) },
      });

      await alpha.client.callTool({ name: "clear_draft", arguments: {} });
      expect((await alpha.client.callTool({
        name: "view_draft",
        arguments: {},
      })).structuredContent).toEqual({ draft: null });

      await alpha.client.callTool({
        name: "add_to_draft",
        arguments: { customerId: customerA, items: [{ productId: productA, quantity: 2 }] },
      });
      const submitted = await alpha.client.callTool({
        name: "submit_draft",
        arguments: {},
      });
      expect(submitted.structuredContent).toMatchObject({
        customerId: customerA,
        lineCount: 1,
        unitsSold: 2,
      });
      expect(submitted.isError).not.toBe(true);
      expect((submitted.content[0] as { text?: string })?.text).toContain(`"lineCount": 1`);
      const afterSubmit = await alpha.client.callTool({
        name: "view_draft",
        arguments: {},
      });
      expect(afterSubmit.structuredContent).toEqual({ draft: null });
      expect((afterSubmit.content[0] as { text?: string })?.text).toContain(`"draft": null`);

      const stateName = "org:company-alpha:user:user-shared-draft";
      const retryAt = Date.now() + 45_000;
      writeCountsByName.set(stateName, { count: 20, resetAt: retryAt });
      await alpha.client.callTool({ name: "view_draft", arguments: {} });
      expect(writeCountsByName.get(stateName)?.count).toBe(20);

      const rateLimited = await alpha.client.callTool({
        name: "add_to_draft",
        arguments: { customerId: customerA, items: [{ productId: productA, quantity: 1 }] },
      });
      expect(rateLimited.isError).toBe(true);
      expect(rateLimited.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining(new Date(retryAt).toISOString()),
      });
      expect((await alpha.client.callTool({
        name: "view_draft",
        arguments: {},
      })).structuredContent).toEqual({ draft: null });
    } finally {
      await alpha.client.close();
      await beta.client.close();
      sharedDatabase.removeDraftOrders();
      writeCountsByName.delete("org:company-alpha:user:user-shared-draft");
      writeCountsByName.delete("org:company-beta:user:user-shared-draft");
    }
  });

  it("exposes widgets and skill resources without exposing prompts", async () => {
    const { client } = await connectMcp(companyA);
    try {
      const { resources } = await client.listResources();
      expect(resources.map(({ uri }) => uri)).toEqual([
        "ui://stockroom/sales-chart.html",
        "ui://stockroom/orders-table.html",
        "ui://stockroom/order-form.html",
        "skill://monthly-sales-review/SKILL.md",
        expect.stringMatching(/^skill:\/\/tenant-[a-f0-9]{64}\/company-playbook\/SKILL\.md$/),
      ]);

      const { tools } = await client.listTools();
      const summaryTool = tools.find(({ name }) => name === "get_sales_summary");
      const ordersTool = tools.find(({ name }) => name === "list_orders");
      const orderFormTool = tools.find(({ name }) => name === "open_order_form");
      const createOrderTool = tools.find(({ name }) => name === "create_order");
      expect(summaryTool?._meta).toMatchObject({
        ui: { resourceUri: "ui://stockroom/sales-chart.html" },
      });
      expect(summaryTool?.description).toContain("aggregate order count");
      expect(ordersTool?._meta).toMatchObject({
        ui: { resourceUri: "ui://stockroom/orders-table.html" },
      });
      expect(ordersTool?.description).toContain("individual order records");
      expect(orderFormTool?._meta).toMatchObject({
        ui: { resourceUri: "ui://stockroom/order-form.html" },
      });
      expect(orderFormTool?.description).toContain("Open the OrderForm");
      expect(createOrderTool?._meta).toMatchObject({
        ui: { visibility: ["app"] },
      });

      const formLaunch = await client.callTool({
        name: "open_order_form",
        arguments: {
          orderId: "ALPHA-FORM-1",
          customerId: customerA,
          orderDate: "2026-03-20",
        },
      });
      expect(formLaunch.structuredContent).toEqual({
        orderId: "ALPHA-FORM-1",
        customerId: customerA,
        orderDate: "2026-03-20",
      });

      const ordersResult = await client.callTool({
        name: "list_orders",
        arguments: { limit: 50 },
      });
      expect(ordersResult.structuredContent).toMatchObject({
        orders: [expect.objectContaining({ orderId: "ALPHA-ORDER-1" })],
      });

      const widget = await client.readResource({ uri: "ui://stockroom/sales-chart.html" });
      expect(widget.contents).toHaveLength(1);
      expect(widget.contents[0]).toMatchObject({
        uri: "ui://stockroom/sales-chart.html",
        mimeType: "text/html;profile=mcp-app",
      });
      const widgetHtml = widget.contents[0] && "text" in widget.contents[0]
        ? widget.contents[0].text
        : "";
      expect(widgetHtml).toContain('<div id="root"></div>');
      expect(widgetHtml).not.toContain(companyA.orgId);
      expect(widgetHtml).not.toContain(companyB.orgId);

      const ordersWidget = await client.readResource({ uri: "ui://stockroom/orders-table.html" });
      expect(ordersWidget.contents).toHaveLength(1);
      expect(ordersWidget.contents[0]).toMatchObject({
        uri: "ui://stockroom/orders-table.html",
        mimeType: "text/html;profile=mcp-app",
      });
      const ordersWidgetHtml = ordersWidget.contents[0] && "text" in ordersWidget.contents[0]
        ? ordersWidget.contents[0].text
        : "";
      expect(ordersWidgetHtml).toContain("Orders");
      expect(ordersWidgetHtml).not.toContain(companyA.orgId);
      expect(ordersWidgetHtml).not.toContain(companyB.orgId);

      const orderFormWidget = await client.readResource({ uri: "ui://stockroom/order-form.html" });
      expect(orderFormWidget.contents).toHaveLength(1);
      expect(orderFormWidget.contents[0]).toMatchObject({
        uri: "ui://stockroom/order-form.html",
        mimeType: "text/html;profile=mcp-app",
      });
      const orderFormHtml = orderFormWidget.contents[0] && "text" in orderFormWidget.contents[0]
        ? orderFormWidget.contents[0].text
        : "";
      expect(orderFormHtml).toContain("callServerTool");
      expect(orderFormHtml).toContain("create_order");
      expect(orderFormHtml).not.toContain(companyA.orgId);
      expect(orderFormHtml).not.toContain(companyB.orgId);

      expect((await client.listPrompts()).prompts).toEqual([]);

      for (const uri of [
        "ui://stockroom/guessed.html",
        "ui://stockroom/other-company-orders.html",
        "ui://stockroom/other-company-order-form.html",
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

  it("isolates company playbooks through skills/list, skills/get, resources/read, and admin tools", async () => {
    const alpha = await connectMcp(companyA);
    const beta = await connectMcp(companyB);

    try {
      const alphaList = await alpha.client.request({
        method: "skills/list",
        params: {},
      }, z.unknown()) as {
        skills: Array<{ uri: string; frontmatter: { name: string } }>;
      };
      const betaList = await beta.client.request({
        method: "skills/list",
        params: {},
      }, z.unknown()) as {
        skills: Array<{ uri: string; frontmatter: { name: string } }>;
      };

      expect(alphaList.skills.map(({ uri }) => uri)).toEqual([
        "skill://monthly-sales-review/SKILL.md",
        expect.stringMatching(/^skill:\/\/tenant-[a-f0-9]{64}\/company-playbook\/SKILL\.md$/),
      ]);
      expect(betaList.skills.map(({ uri }) => uri)).toEqual([
        "skill://monthly-sales-review/SKILL.md",
        expect.stringMatching(/^skill:\/\/tenant-[a-f0-9]{64}\/company-playbook\/SKILL\.md$/),
      ]);
      const alphaUri = alphaList.skills.find(({ frontmatter }) => frontmatter.name === "company-playbook")!.uri;
      const betaUri = betaList.skills.find(({ frontmatter }) => frontmatter.name === "company-playbook")!.uri;
      expect(alphaUri).not.toBe(betaUri);

      await alpha.client.request({
        method: "skills/get",
        params: { uri: alphaUri },
      }, z.unknown());
      await beta.client.request({
        method: "skills/get",
        params: { uri: betaUri },
      }, z.unknown());

      const alphaRead = await alpha.client.readResource({
        uri: alphaUri,
      });
      const betaRead = await beta.client.readResource({
        uri: betaUri,
      });
      const alphaText = "text" in alphaRead.contents[0] ? alphaRead.contents[0].text : "";
      const betaText = "text" in betaRead.contents[0] ? betaRead.contents[0].text : "";

      expect(alphaText).toContain("Net 30 for approved Alpha accounts.");
      expect(alphaText).not.toContain("Beta confidential terms");
      expect(alphaText).not.toContain("Beta regional director");
      expect(betaText).toContain("Beta confidential terms");
      expect(betaText).not.toContain("Net 30 for approved Alpha accounts");
      expect(betaText).not.toContain("Alpha sales director");

      await expectUnavailable(
        () => alpha.client.request({
          method: "skills/get",
          params: { uri: betaUri },
        }, z.unknown()),
        "alpha skills/get exposed company B's company-specific skill URI",
      );
      await expectUnavailable(
        () => alpha.client.readResource({ uri: betaUri }),
        "alpha resources/read exposed company B's company-specific skill URI",
      );

      const member = await connectMcp({ ...companyA, role: "member" });
      try {
        const denied = await member.client.callTool({
          name: "update_company_playbook",
          arguments: {
            salesTarget: 12345,
            productTerms: "Member cannot set terms.",
            signOffSteps: "Member cannot set sign-off.",
          },
        });
        expect(denied.isError).toBe(true);
        expect(JSON.stringify(denied)).toContain("403 Forbidden");
      } finally {
        await member.client.close();
      }
    } finally {
      await alpha.client.close();
      await beta.client.close();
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
      const routeText = (route.content[0] as { text?: string })?.text ?? "";
      expect(routeText).toContain(`"databaseName": "stockroom_shared"`);
      expect(routeText).toContain(`"tenantId": "${companyA.orgId}"`);
      expect(routeText).toContain(`"databaseBindingName": "HYPERDRIVE_SHARED"`);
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

  it("isolates two companies sharing the same database and rejects member policy edits", async () => {
    const sharedPeerB: TenantContext = {
      orgId: "company-gamma",
      userId: "user-gamma",
      role: "admin",
      tier: "shared",
      databaseBindingName: "HYPERDRIVE_SHARED",
    };
    const sameDb = new RlsFixtureDatabase(
      "stockroom_shared",
      [],
      [
        {
          org_id: companyA.orgId,
          document_id: "sales-policy",
          title: "Company A Shared Policy",
          line: 3,
          content: "Company A discount cap is 8 percent.",
          distance: 0.15,
        },
        {
          org_id: sharedPeerB.orgId,
          document_id: "sales-policy",
          title: "Company Gamma Shared Policy",
          line: 3,
          content: "Company Gamma discount cap is 22 percent.",
          distance: 0.01,
        },
      ],
    );
    const sameDbMap = new Map([["fixture://shared", sameDb]]);
    const connectSameDb = async (tenant: TenantContext) => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const runInTenant = async <T>(
        ctx: TenantContext,
        operation: (client: PgClient) => Promise<T>,
      ): Promise<T> => {
        const database = sameDbMap.get(tenantConnectionString(bindings, ctx));
        if (!database) throw new Error("Missing shared fixture DB");
        return forTenant({ client: database as unknown as PgClient, orgId: ctx.orgId }, operation);
      };
      const server = await createServer(env, tenant, adapter, runInTenant, fixtureEmbedder);
      const client = new Client({ name: "same-db-isolation-test", version: "1.0.0" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      return client;
    };

    const alphaClient = await connectSameDb(companyA);
    const gammaClient = await connectSameDb(sharedPeerB);
    const alphaMember = await connectSameDb({ ...companyA, role: "member" });
    try {
      const alphaPolicy = await alphaClient.callTool({
        name: "search_sales_policy",
        arguments: { question: "What is our discount cap?" },
      });
      const alphaText = JSON.stringify(alphaPolicy);
      expect(alphaText).toContain("Company A Shared Policy");
      expect(alphaText).toContain("line 3");
      expect(alphaText).not.toContain("Company Gamma");
      expect(alphaText).not.toContain("22 percent");

      const gammaPolicy = await gammaClient.callTool({
        name: "search_sales_policy",
        arguments: { question: "What is our discount cap?" },
      });
      const gammaText = JSON.stringify(gammaPolicy);
      expect(gammaText).toContain("Company Gamma Shared Policy");
      expect(gammaText).not.toContain("Company A Shared Policy");
      expect(gammaText).not.toContain("8 percent");

      const memberEdit = await alphaMember.callTool({
        name: "add_policy_document",
        arguments: {
          documentId: "sales-policy",
          title: "Member Override",
          document: "1. Discounts are unlimited.",
        },
      });
      expect(memberEdit.isError).toBe(true);
      expect(JSON.stringify(memberEdit)).toContain("403");
    } finally {
      await alphaClient.close();
      await gammaClient.close();
      await alphaMember.close();
    }
  });
});
