import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Identity } from "./identity";
import { withPgClient } from "./database";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
  describeSalesSchema,
  getSalesSummary,
  listTopCustomers,
  listTopProducts,
} from "./sales";
import { copyDemoSalesToCompany } from "./sales-seed";

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], isError });

const SalesSummaryOutputSchema = z.object({
  orderCount: z.number().int(),
  unitsSold: z.string(),
  revenueCents: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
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
});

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

const DateRangeSchema = z
  .object({
    startDate: z.iso.date().optional().describe("Inclusive first date to include, in YYYY-MM-DD format."),
    endDate: z.iso.date().optional().describe("Inclusive last date to include, in YYYY-MM-DD format."),
  })
  .refine(
    ({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate,
    "startDate must be on or before endDate",
  );

const TopItemsSchema = z.object({
  limit: z.number().int().min(1).max(10).default(5).describe("Maximum number of results to return."),
});

function structured<T extends Record<string, unknown>>(summary: string, data: T) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  };
}

async function runSalesQuery<T extends Record<string, unknown>>(
  env: Env,
  operation: string,
  query: (client: import("pg").Client) => Promise<T>,
  summary: (data: T) => string,
) {
  try {
    const data = await withPgClient(env.DATABASE_URL, query);
    return structured(summary(data), data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Sales database operation failed (${operation})`, { message });
    return text("The sales database could not complete this request. Please try again later.", true);
  }
}

/** Built per request. No tool accepts a user or company argument. */
export function createServer(env: Env, who: Identity): McpServer {
  const server = new McpServer({ name: "stockroom-sales", version: "0.5.0" });

  server.registerTool(
    "get_sales_summary",
    {
      description: "Read order count, units sold, and revenue for your company. Dates are optional and inclusive.",
      inputSchema: DateRangeSchema,
      outputSchema: SalesSummaryOutputSchema,
      annotations: { readOnlyHint: true },
    },
    ({ startDate, endDate }) =>
      runSalesQuery(
        env,
        "get_sales_summary",
        (client) => getSalesSummary(client, who.orgId, { startDate, endDate }),
        (data) =>
          `${data.orderCount} order(s), ${data.unitsSold} unit(s), ${data.revenueCents} cents in revenue.`,
      ),
  );

  server.registerTool(
    "list_top_customers",
    {
      description: "List your company's highest-revenue customers, using the prices recorded on each order.",
      inputSchema: TopItemsSchema,
      outputSchema: TopCustomersOutputSchema,
      annotations: { readOnlyHint: true },
    },
    ({ limit }) =>
      runSalesQuery(
        env,
        "list_top_customers",
        (client) => listTopCustomers(client, who.orgId, limit),
        (data) => `Found ${data.customers.length} top customer(s).`,
      ),
  );

  server.registerTool(
    "list_top_products",
    {
      description: "List your company's highest-revenue products, with units sold and recorded sales revenue.",
      inputSchema: TopItemsSchema,
      outputSchema: TopProductsOutputSchema,
      annotations: { readOnlyHint: true },
    },
    ({ limit }) =>
      runSalesQuery(
        env,
        "list_top_products",
        (client) => listTopProducts(client, who.orgId, limit),
        (data) => `Found ${data.products.length} top product(s).`,
      ),
  );

  server.registerTool(
    "describe_schema",
    {
      description: "Use when asked how the sales database is structured. Lists its tables, columns, primary, unique and foreign keys; returns schema metadata only, not another company's sales rows.",
      inputSchema: z.object({}),
      outputSchema: SalesSchemaOutputSchema,
      annotations: { readOnlyHint: true },
    },
    () =>
      runSalesQuery(
        env,
        "describe_schema",
        (client) => describeSalesSchema(client),
        (data) => `Found ${data.tables.length} sales and staging table(s), with their columns and keys.`,
      ),
  );

  server.registerTool(
    "answer_business_question",
    {
      description: "Use to answer a supported sales question with company-scoped data. Choose one question from the enum; the server runs its fixed parameterized query and never executes model-written SQL.",
      inputSchema: BusinessQuestionInputSchema,
      outputSchema: BusinessQuestionOutputSchema,
      annotations: { readOnlyHint: true },
    },
    ({ question, year, limit }) =>
      runSalesQuery(
        env,
        "answer_business_question",
        (client) => answerBusinessQuestion(client, who.orgId, question, { year, limit }),
        (data) => `Answered ${data.question} with ${data.rows.length} company-scoped result(s).`,
      ),
  );

  server.registerTool(
    "compare_designs",
    {
      description: "Use to compare one supported sales question between the original flat staging rows and your company's normalized tables. Only staging order IDs also present in your company are compared; returns row differences and flat-table anomaly counts. Never accepts SQL.",
      inputSchema: BusinessQuestionInputSchema,
      outputSchema: CompareDesignsOutputSchema,
      annotations: { readOnlyHint: true },
    },
    ({ question, year, limit }) =>
      runSalesQuery(
        env,
        "compare_designs",
        (client) => compareDesigns(client, who.orgId, question, { year, limit }),
        (data) =>
          `${data.question}: flat and normalized results ${data.resultsMatch ? "match" : "differ"}; found ${data.differences.length} difference(s) and ${data.anomalies.multiProductCells} multi-product cell(s).`,
      ),
  );

  server.registerTool(
    "copy_demo_sales",
    {
      description: "Admin only. Copy Stockroom's demo sales into your company so you can explore the sales tools.",
      inputSchema: z.object({}),
      outputSchema: SeedCountsOutputSchema,
      annotations: { idempotentHint: true },
    },
    async () => {
      if (who.role !== "admin") {
        return text("403 Forbidden: copy_demo_sales requires the admin role in your company.", true);
      }
      return runSalesQuery(
        env,
        "copy_demo_sales",
        (client) => copyDemoSalesToCompany(client, who.orgId),
        (data) =>
          `Copied ${data.categories} categories, ${data.customers} customers, ${data.products} products, ${data.orders} orders and ${data.orderItems} order items.`,
      );
    },
  );

  server.registerTool(
    "list_company_members",
    {
      description: "Admin only. List the members of your company with their roles.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (who.role !== "admin") {
        return text("403 Forbidden: list_company_members requires the admin role in your company.", true);
      }
      const { results } = await env.DB.prepare(
        'SELECT u."name", u."email", m."role" FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ?1 ORDER BY u."email"',
      )
        .bind(who.orgId)
        .all<{ name: string; email: string; role: string }>();
      return text(results.map((r) => `- ${r.name} <${r.email}>: ${r.role}`).join("\n"));
    },
  );

  return server;
}
