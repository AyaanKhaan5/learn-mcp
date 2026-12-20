import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Identity } from "./identity";
import { forTenant, withPgClient } from "./database";
import {
  BUSINESS_QUESTIONS,
  answerBusinessQuestion,
  compareDesigns,
  createOrder,
  describeSalesSchema,
  getSalesSummary,
  isValidOrderCursor,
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
}).refine(validDateRange, "startDate must be on or before endDate");

const ListOrdersInputSchema = z.object({
  ...DateRangeFields,
  customerId: z.uuid().optional().describe("Only orders for this customer."),
  productId: z.uuid().optional().describe("Only orders containing this product; totals still cover the whole order."),
  limit: z.number().int().min(1).max(50).default(20)
    .describe("Maximum number of compact order summaries to return."),
  cursor: z.string().max(2048).optional().refine(
    (cursor) => cursor === undefined || isValidOrderCursor(cursor),
    "cursor must be a valid cursor returned by list_orders",
  ),
}).refine(validDateRange, "startDate must be on or before endDate");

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
});

function structured<T extends Record<string, unknown>>(summary: string, data: T) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  };
}

async function runSalesQuery<T extends Record<string, unknown>>(
  connectionString: string,
  orgId: string,
  operation: string,
  query: (client: import("pg").Client) => Promise<T>,
  summary: (data: T) => string,
) {
  try {
    const data = await withPgClient(
      connectionString,
      (client) => forTenant({ client, orgId }, query),
    );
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

export function createSalesToolHandlers(connectionString: string, who: Identity) {
  return {
    getSalesSummary: ({ startDate, endDate, groupBy, limit }: z.infer<typeof SalesSummaryInputSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "get_sales_summary",
        (client) => getSalesSummary(client, who.orgId, { startDate, endDate }, { groupBy, limit }),
        (data) => {
          const grouping = data.groupBy ? `; ${data.breakdown.length} ${data.groupBy} total(s)` : "";
          const remaining = data.hasMoreBreakdown ? " (more available)" : "";
          return `${data.orderCount} order(s), ${data.unitsSold} unit(s), ${data.revenueCents} cents in revenue${grouping}${remaining}.`;
        },
      ),
    listOrders: ({ startDate, endDate, customerId, productId, limit, cursor }: z.infer<typeof ListOrdersInputSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "list_orders",
        (client) =>
          listOrders(client, who.orgId, {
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
        connectionString,
        who.orgId,
        "list_top_customers",
        (client) => listTopCustomers(client, who.orgId, limit),
        (data) => `Found ${data.customers.length} top customer(s).`,
      ),
    listTopProducts: ({ limit }: z.infer<typeof TopItemsSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "list_top_products",
        (client) => listTopProducts(client, who.orgId, limit),
        (data) => `Found ${data.products.length} top product(s).`,
      ),
    describeSchema: () =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "describe_schema",
        (client) => describeSalesSchema(client),
        (data) => `Found ${data.tables.length} sales and staging table(s), with their columns and keys.`,
      ),
    answerBusinessQuestion: ({ question, year, limit }: z.infer<typeof BusinessQuestionInputSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "answer_business_question",
        (client) => answerBusinessQuestion(client, who.orgId, question, { year, limit }),
        (data) => `Answered ${data.question} with ${data.rows.length} company-scoped result(s).`,
      ),
    compareDesigns: ({ question, year, limit }: z.infer<typeof BusinessQuestionInputSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "compare_designs",
        (client) => compareDesigns(client, who.orgId, question, { year, limit }),
        (data) =>
          `${data.question}: flat and normalized results ${data.resultsMatch ? "match" : "differ"}; found ${data.differences.length} difference(s) and ${data.anomalies.multiProductCells} multi-product cell(s).`,
      ),
    createOrder: ({ orderId, customerId, orderDate, items }: z.infer<typeof CreateOrderInputSchema>) =>
      runSalesQuery(
        connectionString,
        who.orgId,
        "create_order",
        (client) => createOrder(client, who.orgId, { orderId, customerId, orderDate, items }),
        (data) =>
          `Created order ${data.orderId} for ${data.unitsSold} unit(s), totaling ${data.revenueCents} cents.`,
      ),
    copyDemoSales: () => {
      if (who.role !== "admin") {
        return Promise.resolve(
          text("403 Forbidden: copy_demo_sales requires the admin role in your company.", true),
        );
      }
      return runSalesQuery(
        connectionString,
        who.orgId,
        "copy_demo_sales",
        (client) => copyDemoSalesToCompany(client, who.orgId),
        (data) =>
          `Copied ${data.categories} categories, ${data.customers} customers, ${data.products} products, ${data.orders} orders and ${data.orderItems} order items.`,
      );
    },
  };
}

/** Built per request. No tool accepts a user or company argument. */
export function createServer(env: Env, who: Identity): McpServer {
  const server = new McpServer({ name: "stockroom-sales", version: "0.6.0" });
  const salesTools = createSalesToolHandlers(env.HYPERDRIVE.connectionString, who);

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
      inputSchema: z.object({}),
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
      inputSchema: z.object({}),
      outputSchema: SeedCountsOutputSchema,
      annotations: { idempotentHint: true },
    },
    () => salesTools.copyDemoSales(),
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
