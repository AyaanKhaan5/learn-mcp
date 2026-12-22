import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { baseUrl, type OrganizationAdapter } from "./auth";
import type { TenantContext } from "./tenant";
import { tenantKey } from "./tenant";
import { withTenantPgClient } from "./database";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
  createOrder,
  describeSalesSchema,
  getSalesSummary,
  listOrders,
  listTopCustomers,
  listTopProducts,
  OrderValidationError,
} from "./sales";
import { copyDemoSalesToCompany } from "./sales-seed";

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], isError });

const SalesSummaryOutputSchema = z.object({
  orderCount: z.number().int(),
  unitsSold: z.string(),
  revenueCents: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  groupBy: z.enum(["month", "product", "customer"]).nullable(),
  breakdown: z.array(z.object({
    label: z.string(),
    orderCount: z.number().int(),
    unitsSold: z.string(),
    revenueCents: z.string(),
  })),
  hasMoreBreakdown: z.boolean(),
});

const OrdersOutputSchema = z.object({
  orders: z.array(z.object({
    orderId: z.string(),
    orderDate: z.string(),
    customerId: z.uuid(),
    customerName: z.string(),
    lineCount: z.number().int().nonnegative(),
    unitsSold: z.string(),
    revenueCents: z.string(),
  })),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

const CreateOrderOutputSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customerId: z.uuid(),
  lineCount: z.number().int().positive(),
  unitsSold: z.number().int().positive(),
  revenueCents: z.string(),
});

const TopCustomersOutputSchema = z.object({
  customers: z.array(z.object({
    customerId: z.uuid(),
    name: z.string(),
    orderCount: z.number().int(),
    revenueCents: z.string(),
  })),
});

const TopProductsOutputSchema = z.object({
  products: z.array(z.object({
    productId: z.uuid(),
    sku: z.string(),
    name: z.string(),
    category: z.string(),
    unitsSold: z.string(),
    revenueCents: z.string(),
  })),
});

const SeedCountsOutputSchema = z.object({
  categories: z.number().int().nonnegative(),
  customers: z.number().int().nonnegative(),
  products: z.number().int().nonnegative(),
  orders: z.number().int().nonnegative(),
  orderItems: z.number().int().nonnegative(),
});

const SalesSchemaOutputSchema = z.object({
  tables: z.array(z.object({
    schema: z.string(),
    name: z.string(),
    columns: z.array(z.object({
      name: z.string(),
      dataType: z.string(),
      nullable: z.boolean(),
    })),
    keys: z.array(z.object({
      name: z.string(),
      type: z.enum(["PRIMARY KEY", "UNIQUE", "FOREIGN KEY"]),
      columns: z.array(z.string()),
      references: z.object({
        schema: z.string(),
        table: z.string(),
        columns: z.array(z.string()),
      }).nullable(),
    })),
  })),
});

const BusinessQuestionSchema = z.enum(BUSINESS_QUESTIONS);
const BusinessQuestionInputSchema = z.object({
  question: BusinessQuestionSchema.describe("Choose one named sales question; arbitrary SQL is not accepted."),
  year: z.number().int().min(2000).max(2100).optional()
    .describe("Optional calendar year to filter to."),
  limit: z.number().int().min(1).max(25).default(10)
    .describe("Maximum number of grouped results to return."),
}).strict();

const BusinessQuestionRowSchema = z.object({
  label: z.string(),
  revenueCents: z.string().nullable(),
  unitsSold: z.string().nullable(),
  orderCount: z.number().int().nullable(),
  averageOrderValueCents: z.string().nullable(),
});

const BusinessQuestionOutputSchema = z.object({
  question: BusinessQuestionSchema,
  year: z.number().int().nullable(),
  rows: z.array(BusinessQuestionRowSchema),
});

const CompareDesignsOutputSchema = z.object({
  question: BusinessQuestionSchema,
  year: z.number().int().nullable(),
  resultsMatch: z.boolean(),
  flatRows: z.array(BusinessQuestionRowSchema),
  normalizedRows: z.array(BusinessQuestionRowSchema),
  differences: z.array(z.object({
    label: z.string(),
    flat: BusinessQuestionRowSchema.nullable(),
    normalized: BusinessQuestionRowSchema.nullable(),
  })),
  anomalies: z.object({
    multiProductCells: z.number().int(),
    repeatedCustomerGroups: z.number().int(),
    inconsistentCustomerGroups: z.number().int(),
    singleOccurrenceProducts: z.number().int(),
    customerOnlyInsertUnsupported: z.boolean(),
  }),
});

const DateRangeFields = {
  startDate: z.iso.date().optional().describe("Inclusive first date to include, in YYYY-MM-DD format."),
  endDate: z.iso.date().optional().describe("Inclusive last date to include, in YYYY-MM-DD format."),
};

const validDateRange = (range: { startDate?: string; endDate?: string }) =>
  !range.startDate || !range.endDate || range.startDate <= range.endDate;

const SalesSummaryInputSchema = z.object({
  ...DateRangeFields,
  groupBy: z.enum(["month", "product", "customer"]).optional()
    .describe("Optionally group totals by calendar month, product, or customer."),
  limit: z.number().int().min(1).max(25).default(10)
    .describe("Maximum number of grouped totals to return."),
}).strict().refine(validDateRange, "startDate must be on or before endDate");

const ListOrdersInputSchema = z.object({
  ...DateRangeFields,
  customerId: z.uuid().optional().describe("Only orders for this customer."),
  productId: z.uuid().optional().describe("Only orders containing this product; totals still cover the whole order."),
  limit: z.number().int().min(1).max(50).default(20)
    .describe("Maximum number of compact order summaries to return."),
  cursor: z.string().max(2048).optional()
    .describe("Opaque next-page cursor returned by list_orders for this company."),
}).strict().refine(validDateRange, "startDate must be on or before endDate");

const CreateOrderInputSchema = z.object({
  orderId: z.string().trim().min(1).max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use letters, numbers, dots, underscores or hyphens; begin with a letter or number.")
    .describe("Unique order ID within your company."),
  customerId: z.uuid().describe("ID of a customer in your company."),
  orderDate: z.iso.date().describe("Order date in YYYY-MM-DD format."),
  items: z.array(z.object({
    productId: z.uuid().describe("ID of a product in your company."),
    quantity: z.number().int().min(1).max(10_000)
      .describe("Positive whole-number quantity, up to 10,000."),
  }).strict()).min(1).max(50)
    .describe("One to 50 distinct products. Prices are copied from the current product catalogue."),
}).strict().superRefine(({ items }, context) => {
  const seenProducts = new Set<string>();
  items.forEach((item, index) => {
    if (seenProducts.has(item.productId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "productId"],
        message: "Each product may appear once; combine its quantity on one line.",
      });
    }
    seenProducts.add(item.productId);
  });
});

const TopItemsSchema = z.object({
  limit: z.number().int().min(1).max(10).default(5).describe("Maximum number of results to return."),
}).strict();

function structured<T extends Record<string, unknown>>(summary: string, data: T) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  };
}

async function runSalesQuery<T extends Record<string, unknown>>(
  runInTenant: TenantDatabaseRunner,
  tenant: TenantContext,
  operation: string,
  query: (client: import("pg").Client) => Promise<T>,
  summary: (data: T) => string,
) {
  try {
    const data = await runInTenant(tenant, query);
    return structured(summary(data), data);
  } catch (error) {
    if (error instanceof OrderValidationError) {
      return text(error.message, true);
    }
    const code = typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
    console.error(`Sales database operation failed (${operation})`, code ? { code } : {});
    return text("The sales database could not complete this request. Please try again later.", true);
  }
}

type TenantDatabaseRunner = <T>(
  tenant: TenantContext,
  operation: (client: import("pg").Client) => Promise<T>,
) => Promise<T>;

const CompanySettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0).max(999_999_999.99),
});

const UpdateCompanySettingsInputSchema = CompanySettingsSchema.strict();
const CompanySettingsOutputSchema = CompanySettingsSchema.extend({
  updatedAt: z.string().nullable(),
});
const CompanyListOutputSchema = z.object({
  companies: z.array(z.object({
    name: z.string(),
    slug: z.string(),
    current: z.boolean(),
  })),
});
const TenantDatabaseOutputSchema = z.object({
  databaseName: z.string(),
  databaseUser: z.string(),
  tenantId: z.string().nullable(),
  databaseBindingName: z.string(),
  tier: z.enum(["shared", "enterprise"]),
});
const InviteMemberInputSchema = z.object({
  email: z.email().max(254).transform((email) => email.trim().toLowerCase()),
}).strict();
const RemoveMemberInputSchema = z.object({
  email: z.email().max(254).transform((email) => email.trim().toLowerCase()),
}).strict();
const InviteMemberOutputSchema = z.object({
  invitationUrl: z.url(),
  expiresAt: z.string(),
});

const DEFAULT_COMPANY_SETTINGS = {
  currency: "USD",
  fiscalYearStartMonth: 1,
  salesThreshold: 10_000,
};

function isAdmin(ctx: TenantContext): boolean {
  return ctx.role === "admin";
}

function settingsFromRow(row: {
  currency: string;
  fiscal_year_start_month: number;
  sales_threshold: string | number;
  updated_at: Date | string | null;
}) {
  return CompanySettingsOutputSchema.parse({
    currency: row.currency,
    fiscalYearStartMonth: row.fiscal_year_start_month,
    salesThreshold: Number(row.sales_threshold),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  });
}

export function createCompanyToolHandlers(
  env: Pick<Env, "TENANT_SETTINGS" | "BETTER_AUTH_URL">,
  ctx: TenantContext,
  adapter: OrganizationAdapter,
  runInTenant: TenantDatabaseRunner,
) {
  return {
    listMyCompanies: async () => {
      try {
        const memberships = await adapter.findMany<{ organizationId: string }>({
          model: "member",
          where: [{ field: "userId", value: ctx.userId }],
        });
        const companies = await Promise.all(memberships.map(async ({ organizationId }) => {
          const organization = await adapter.findOne<{ name: string; slug: string }>({
            model: "organization",
            where: [{ field: "id", value: organizationId }],
          });
          return organization
            ? { name: organization.name, slug: organization.slug, current: organizationId === ctx.orgId }
            : null;
        }));
        const visibleCompanies = companies.filter((company) => company !== null);
        return {
          content: [{
            type: "text" as const,
            text: `You belong to ${visibleCompanies.length} compan(ies). Reconnect and choose another company to switch.`,
          }],
          structuredContent: { companies: visibleCompanies },
        };
      } catch (error) {
        console.error("Company list lookup failed", { userId: ctx.userId });
        return text("Could not read the companies linked to your signed-in account.", true);
      }
    },

    getCompanySettings: async () => {
      const key = tenantKey(ctx, "settings");
      try {
        const cached = await env.TENANT_SETTINGS.get(key);
        if (cached !== null) {
          const parsed = CompanySettingsOutputSchema.safeParse(JSON.parse(cached));
          if (!parsed.success) {
            console.error("Company settings cache entry is invalid", { orgId: ctx.orgId });
            return text("Company settings could not be read because the cached value is invalid.", true);
          }
          return {
            content: [{ type: "text" as const, text: "Read this company's settings from its private cache." }],
            structuredContent: parsed.data,
          };
        }

        const settings = await runInTenant(ctx, async (client) => {
          const result = await client.query<{
            currency: string;
            fiscal_year_start_month: number;
            sales_threshold: string;
            updated_at: Date | string;
          }>(
            `SELECT currency, fiscal_year_start_month, sales_threshold, updated_at
             FROM company_settings WHERE org_id = $1`,
            [ctx.orgId],
          );
          return result.rows[0]
            ? settingsFromRow(result.rows[0])
            : CompanySettingsOutputSchema.parse({ ...DEFAULT_COMPANY_SETTINGS, updatedAt: null });
        });
        await env.TENANT_SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: 60 });
        return {
          content: [{ type: "text" as const, text: "Read this company's settings from Neon." }],
          structuredContent: settings,
        };
      } catch (error) {
        console.error("Company settings lookup failed", { orgId: ctx.orgId });
        return text("Could not read this company's settings. Please try again later.", true);
      }
    },

    updateCompanySettings: async (input: z.infer<typeof UpdateCompanySettingsInputSchema>) => {
      if (!isAdmin(ctx)) {
        return text("403 Forbidden: update_company_settings requires the admin role in your company.", true);
      }
      const settings = UpdateCompanySettingsInputSchema.parse(input);
      const key = tenantKey(ctx, "settings");
      try {
        const updated = await runInTenant(ctx, async (client) => {
          const result = await client.query<{
            currency: string;
            fiscal_year_start_month: number;
            sales_threshold: string;
            updated_at: Date | string;
          }>(
            `INSERT INTO company_settings
               (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
             VALUES ($1, $2, $3, $4, now())
             ON CONFLICT (org_id) DO UPDATE SET
               currency = EXCLUDED.currency,
               fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
               sales_threshold = EXCLUDED.sales_threshold,
               updated_at = now()
             RETURNING currency, fiscal_year_start_month, sales_threshold, updated_at`,
            [ctx.orgId, settings.currency, settings.fiscalYearStartMonth, settings.salesThreshold],
          );
          const row = result.rows[0];
          if (!row) throw new Error("Company settings update returned no row.");
          return settingsFromRow(row);
        });
        await env.TENANT_SETTINGS.delete(key);
        return {
          content: [{ type: "text" as const, text: "Updated this company's settings and cleared its settings cache." }],
          structuredContent: updated,
        };
      } catch (error) {
        console.error("Company settings update failed", { orgId: ctx.orgId });
        return text("Could not update this company's settings or clear its cache. Please check the current value before retrying.", true);
      }
    },

    inviteMember: async (input: z.infer<typeof InviteMemberInputSchema>) => {
      if (!isAdmin(ctx)) {
        return text("403 Forbidden: invite_member requires the admin role in your company.", true);
      }
      const { email } = InviteMemberInputSchema.parse(input);
      try {
        const existingUser = await adapter.findOne<{ id: string }>({
          model: "user",
          where: [{ field: "email", value: email }],
        });
        if (existingUser) {
          const membership = await adapter.findOne<{ id: string }>({
            model: "member",
            where: [
              { field: "organizationId", value: ctx.orgId },
              { field: "userId", value: existingUser.id },
            ],
          });
          if (membership) return text("409 Conflict: this person is already a member of your company.", true);
        }
        const pending = await adapter.findOne<{ id: string }>({
          model: "invitation",
          where: [
            { field: "organizationId", value: ctx.orgId },
            { field: "email", value: email },
            { field: "status", value: "pending" },
          ],
        });
        if (pending) return text("409 Conflict: an invitation for this email is already pending.", true);

        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        const invitation = await adapter.create<{
          id: string;
          organizationId: string;
          email: string;
          role: string;
          status: string;
          inviterId: string;
          expiresAt: Date;
          createdAt: Date;
        }>({
          model: "invitation",
          data: {
            organizationId: ctx.orgId,
            email,
            role: "member",
            status: "pending",
            inviterId: ctx.userId,
            expiresAt,
            createdAt: new Date(),
          },
        });
        const invitationUrl = `${baseUrl(env)}/accept-invitation?invitationId=${encodeURIComponent(invitation.id)}`;
        return {
          content: [{ type: "text" as const, text: "Created a member invitation. Share this link with the invitee; the server does not send email." }],
          structuredContent: { invitationUrl, expiresAt: expiresAt.toISOString() },
        };
      } catch (error) {
        console.error("Company invitation creation failed", { orgId: ctx.orgId });
        return text("Could not create an invitation for this company.", true);
      }
    },

    removeMember: async (input: z.infer<typeof RemoveMemberInputSchema>) => {
      if (!isAdmin(ctx)) {
        return text("403 Forbidden: remove_member requires the admin role in your company.", true);
      }
      const { email } = RemoveMemberInputSchema.parse(input);
      try {
        const user = await adapter.findOne<{ id: string }>({
          model: "user",
          where: [{ field: "email", value: email }],
        });
        if (!user) return text("404 Not Found: no matching company member was found.", true);
        const member = await adapter.findOne<{ id: string; role: string }>({
          model: "member",
          where: [
            { field: "organizationId", value: ctx.orgId },
            { field: "userId", value: user.id },
          ],
        });
        if (!member) return text("404 Not Found: no matching company member was found.", true);
        if (member.role.split(",").map((role) => role.trim()).includes("admin")) {
          const members = await adapter.findMany<{ role: string }>({
            model: "member",
            where: [{ field: "organizationId", value: ctx.orgId }],
          });
          const admins = members.filter((candidate) =>
            candidate.role.split(",").map((role) => role.trim()).includes("admin"),
          );
          if (admins.length <= 1) {
            return text("409 Conflict: you cannot remove the company's last admin.", true);
          }
        }
        await adapter.delete({
          model: "member",
          where: [
            { field: "organizationId", value: ctx.orgId },
            { field: "userId", value: user.id },
          ],
        });
        return text(`Removed ${email} from this company. Their next MCP request will be denied.`);
      } catch (error) {
        console.error("Company member removal failed", { orgId: ctx.orgId });
        return text("Could not remove this company member.", true);
      }
    },
  };
}

export function createSalesToolHandlers(
  runInTenant: TenantDatabaseRunner,
  ctx: TenantContext,
) {
  return {
    getSalesSummary: ({ startDate, endDate, groupBy, limit }: z.infer<typeof SalesSummaryInputSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "get_sales_summary",
        (client) => getSalesSummary(client, ctx.orgId, { startDate, endDate }, { groupBy, limit }),
        (data) => {
          const grouping = data.groupBy ? `; ${data.breakdown.length} ${data.groupBy} total(s)` : "";
          const remaining = data.hasMoreBreakdown ? " (more available)" : "";
          return `${data.orderCount} order(s), ${data.unitsSold} unit(s), ${data.revenueCents} cents in revenue${grouping}${remaining}.`;
        },
      ),
    listOrders: ({ startDate, endDate, customerId, productId, limit, cursor }: z.infer<typeof ListOrdersInputSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "list_orders",
        (client) =>
          listOrders(client, ctx.orgId, {
            startDate,
            endDate,
            customerId,
            productId,
            limit,
            cursor,
          }),
        (data) =>
          `Found ${data.orders.length} order(s)${data.hasMore ? "; another page is available" : ""}.`,
      ),
    listTopCustomers: ({ limit }: z.infer<typeof TopItemsSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "list_top_customers",
        (client) => listTopCustomers(client, ctx.orgId, limit),
        (data) => `Found ${data.customers.length} top customer(s).`,
      ),
    listTopProducts: ({ limit }: z.infer<typeof TopItemsSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "list_top_products",
        (client) => listTopProducts(client, ctx.orgId, limit),
        (data) => `Found ${data.products.length} top product(s).`,
      ),
    describeSchema: () =>
      runSalesQuery(
        runInTenant,
        ctx,
        "describe_schema",
        (client) => describeSalesSchema(client),
        (data) => `Found ${data.tables.length} sales and staging table(s), with their columns and keys.`,
      ),
    answerBusinessQuestion: ({ question, year, limit }: z.infer<typeof BusinessQuestionInputSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "answer_business_question",
        (client) => answerBusinessQuestion(client, ctx.orgId, question, { year, limit }),
        (data) => `Answered ${data.question} with ${data.rows.length} company-scoped result(s).`,
      ),
    compareDesigns: ({ question, year, limit }: z.infer<typeof BusinessQuestionInputSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "compare_designs",
        (client) => compareDesigns(client, ctx.orgId, question, { year, limit }),
        (data) =>
          `${data.question}: flat and normalized results ${data.resultsMatch ? "match" : "differ"}; found ${data.differences.length} difference(s) and ${data.anomalies.multiProductCells} multi-product cell(s).`,
      ),
    createOrder: ({ orderId, customerId, orderDate, items }: z.infer<typeof CreateOrderInputSchema>) =>
      runSalesQuery(
        runInTenant,
        ctx,
        "create_order",
        (client) => createOrder(client, ctx.orgId, { orderId, customerId, orderDate, items }),
        (data) =>
          `Created order ${data.orderId} for ${data.unitsSold} unit(s), totaling ${data.revenueCents} cents.`,
      ),
    copyDemoSales: () => {
      if (ctx.role !== "admin") {
        return Promise.resolve(
          text("403 Forbidden: copy_demo_sales requires the admin role in your company.", true),
        );
      }
      return runSalesQuery(
        runInTenant,
        ctx,
        "copy_demo_sales",
        (client) => copyDemoSalesToCompany(client, ctx.orgId),
        (data) =>
          `Copied ${data.categories} categories, ${data.customers} customers, ${data.products} products, ${data.orders} orders and ${data.orderItems} order items.`,
      );
    },
  };
}

/** Built per request. No tool accepts a user or company argument. */
export function createServer(
  env: Env,
  ctx: TenantContext,
  adapter: OrganizationAdapter,
  runInTenant: TenantDatabaseRunner = (tenant, operation) => withTenantPgClient(env, tenant, operation),
): McpServer {
  const server = new McpServer({ name: "stockroom-sales", version: "0.7.0" });
  const salesTools = createSalesToolHandlers(runInTenant, ctx);
  const companyTools = createCompanyToolHandlers(env, ctx, adapter, runInTenant);

  server.registerTool(
    "get_sales_summary",
    {
      description: "Read company-scoped order, unit, and revenue totals. Dates are optional and inclusive; optionally group a bounded breakdown by month, product, or customer.",
      inputSchema: SalesSummaryInputSchema,
      outputSchema: SalesSummaryOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.getSalesSummary(input),
  );

  server.registerTool(
    "list_orders",
    {
      description: "List your company's orders with optional inclusive date, customer, and product filters. Returns compact totals for each whole order and a cursor for the next page.",
      inputSchema: ListOrdersInputSchema,
      outputSchema: OrdersOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.listOrders(input),
  );

  server.registerTool(
    "inspect_tenant_database",
    {
      description: "Admin only. Verify which database this company's request reaches. Returns the database name, connector role, transaction tenant ID, Hyperdrive binding name, and isolation tier; never returns business rows.",
      inputSchema: z.object({}).strict(),
      outputSchema: TenantDatabaseOutputSchema,
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!isAdmin(ctx)) {
        return text("403 Forbidden: inspect_tenant_database requires the admin role in your company.", true);
      }
      try {
        const identity = await runInTenant(ctx, async (client) => {
          const result = await client.query<{
            database_name: string;
            database_user: string;
            tenant_id: string | null;
          }>(
            `SELECT current_database() AS database_name,
                    current_user AS database_user,
                    current_setting('app.tenant_id', true) AS tenant_id`,
          );
          const row = result.rows[0];
          if (!row) throw new Error("The database identity query returned no row.");
          return TenantDatabaseOutputSchema.parse({
            databaseName: row.database_name,
            databaseUser: row.database_user,
            tenantId: row.tenant_id,
            databaseBindingName: ctx.databaseBindingName,
            tier: ctx.tier,
          });
        });
        return structured("Verified the database route for your current company.", identity);
      } catch (error) {
        console.error("Tenant database identity check failed", { orgId: ctx.orgId });
        return text("Could not verify the current company's database route. Please try again later.", true);
      }
    },
  );

  server.registerTool(
    "list_top_customers",
    {
      description: "List your company's highest-revenue customers, using the prices recorded on each order.",
      inputSchema: TopItemsSchema,
      outputSchema: TopCustomersOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.listTopCustomers(input),
  );

  server.registerTool(
    "list_top_products",
    {
      description: "List your company's highest-revenue products, with units sold and recorded sales revenue.",
      inputSchema: TopItemsSchema,
      outputSchema: TopProductsOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.listTopProducts(input),
  );

  server.registerTool(
    "describe_schema",
    {
      description: "Use when asked how the sales database is structured. Lists its tables, columns, primary, unique and foreign keys; returns schema metadata only, not another company's sales rows.",
      inputSchema: z.object({}).strict(),
      outputSchema: SalesSchemaOutputSchema,
      annotations: { readOnlyHint: true },
    },
    () => salesTools.describeSchema(),
  );

  server.registerTool(
    "answer_business_question",
    {
      description: "Use to answer a supported sales question with company-scoped data. Choose one question from the enum; the server runs its fixed parameterized query and never executes model-written SQL.",
      inputSchema: BusinessQuestionInputSchema,
      outputSchema: BusinessQuestionOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.answerBusinessQuestion(input),
  );

  server.registerTool(
    "compare_designs",
    {
      description: "Use to compare one supported sales question between the original flat staging rows and your company's normalized tables. Only staging order IDs also present in your company are compared; returns row differences and flat-table anomaly counts. Never accepts SQL.",
      inputSchema: BusinessQuestionInputSchema,
      outputSchema: CompareDesignsOutputSchema,
      annotations: { readOnlyHint: true },
    },
    (input) => salesTools.compareDesigns(input),
  );

  server.registerTool(
    "create_order",
    {
      description: "Create an order for a customer in your company. Provide a unique order ID, date, and one to 50 distinct products with positive quantities; the server snapshots each product's current catalogue price. The order and all lines commit together or not at all.",
      inputSchema: CreateOrderInputSchema,
      outputSchema: CreateOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => salesTools.createOrder(input),
  );

  server.registerTool(
    "copy_demo_sales",
    {
      description: "Admin only. Copy Stockroom's demo sales into your company so you can explore the sales tools.",
      inputSchema: z.object({}).strict(),
      outputSchema: SeedCountsOutputSchema,
      annotations: { idempotentHint: true },
    },
    () => salesTools.copyDemoSales(),
  );

  server.registerTool(
    "list_company_members",
    {
      description: "Admin only. List the members of your company with their roles.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (ctx.role !== "admin") {
        return text("403 Forbidden: list_company_members requires the admin role in your company.", true);
      }
      try {
        const { results } = await env.DB.prepare(
          'SELECT u."name", u."email", m."role" FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ?1 ORDER BY u."email"',
        )
          .bind(ctx.orgId)
          .all<{ name: string; email: string; role: string }>();
        return text(results.map((r) => `- ${r.name} <${r.email}>: ${r.role}`).join("\n"));
      } catch (error) {
        console.error("Company member lookup failed", error);
        return text("Could not read the current company's member list.", true);
      }
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      description: "List the companies linked to your signed-in account. To work in another company, reconnect and choose it; this tool cannot switch the company represented by your token.",
      inputSchema: z.object({}).strict(),
      outputSchema: CompanyListOutputSchema,
      annotations: { readOnlyHint: true },
    },
    () => companyTools.listMyCompanies(),
  );

  server.registerTool(
    "get_company_settings",
    {
      description: "Read your current company's currency, fiscal-year start month, and sales threshold. Settings are private to this company.",
      inputSchema: z.object({}).strict(),
      outputSchema: CompanySettingsOutputSchema,
      annotations: { readOnlyHint: true },
    },
    () => companyTools.getCompanySettings(),
  );

  server.registerTool(
    "update_company_settings",
    {
      description: "Admin only. Set the current company's ISO currency code, fiscal-year start month (1–12), and sales threshold. The update clears this company's settings cache.",
      inputSchema: UpdateCompanySettingsInputSchema,
      outputSchema: CompanySettingsOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input) => companyTools.updateCompanySettings(input),
  );

  server.registerTool(
    "invite_member",
    {
      description: "Admin only. Create a seven-day invitation for a new company member. No email is sent; share the returned acceptance link. The invitee must sign in with a verified email matching the invitation.",
      inputSchema: InviteMemberInputSchema,
      outputSchema: InviteMemberOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input) => companyTools.inviteMember(input),
  );

  server.registerTool(
    "remove_member",
    {
      description: "Admin only. Remove a member from the current company by email. Their next MCP request is denied; the last company admin cannot be removed.",
      inputSchema: RemoveMemberInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input) => companyTools.removeMember(input),
  );

  return server;
}
