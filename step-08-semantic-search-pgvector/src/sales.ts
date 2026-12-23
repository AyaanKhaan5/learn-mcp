import type { Client } from "pg";

export interface SalesDateRange {
  startDate?: string;
  endDate?: string;
}

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "orders_by_month",
  "average_order_value_by_month",
  "units_sold_by_month",
  "top_cities",
  "repeat_customers",
  "top_orders",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export interface BusinessQuestionOptions {
  year?: number;
  limit: number;
  startDate?: string;
  endDate?: string;
}

export type SalesSummaryGroup = "month" | "product" | "customer";

export interface ListOrdersOptions extends SalesDateRange {
  customerId?: string;
  productId?: string;
  limit: number;
  cursor?: string;
}

export interface CreateOrderInput {
  orderId: string;
  customerId: string;
  orderDate: string;
  items: Array<{ productId: string; quantity: number }>;
}

export class OrderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderValidationError";
  }
}

interface OrderCursor {
  orgId: string;
  orderDate: string;
  orderId: string;
}

export interface BusinessQuestionRow {
  label: string;
  revenueCents: string | null;
  unitsSold: string | null;
  orderCount: number | null;
  averageOrderValueCents: string | null;
}

interface DatabaseQuestionRow {
  label: string;
  revenue_cents: string | null;
  units_sold: string | null;
  order_count: number | null;
  average_order_value_cents: string | null;
}

interface QuestionSql {
  normalized: string;
  flat: string;
}

const questionSql: Record<BusinessQuestion, string> = {
  monthly_revenue: `
    SELECT to_char(order_date, 'YYYY-MM') AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           NULL::text AS units_sold, NULL::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY label ORDER BY label DESC LIMIT $3`,
  top_products: `
    SELECT product_name AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY product_name
    ORDER BY SUM(quantity * unit_price_cents) DESC, product_name
    LIMIT $3`,
  top_customers: `
    SELECT customer_name AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY customer_name
    ORDER BY SUM(quantity * unit_price_cents) DESC, customer_name
    LIMIT $3`,
  revenue_by_category: `
    SELECT product_category AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY product_category
    ORDER BY SUM(quantity * unit_price_cents) DESC, product_category
    LIMIT $3`,
  orders_by_month: `
    SELECT to_char(order_date, 'YYYY-MM') AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY label ORDER BY label DESC LIMIT $3`,
  average_order_value_by_month: `
    SELECT month AS label,
           SUM(order_revenue)::text AS revenue_cents,
           NULL::text AS units_sold,
           COUNT(*)::int AS order_count,
           AVG(order_revenue)::numeric(20, 2)::text AS average_order_value_cents
    FROM (
      SELECT to_char(order_date, 'YYYY-MM') AS month,
             order_id, SUM(quantity * unit_price_cents) AS order_revenue
      FROM source
      GROUP BY month, order_id
    ) order_totals
    GROUP BY month ORDER BY month DESC LIMIT $3`,
  units_sold_by_month: `
    SELECT to_char(order_date, 'YYYY-MM') AS label,
           NULL::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY label ORDER BY label DESC LIMIT $3`,
  top_cities: `
    SELECT customer_city AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           NULL::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY customer_city
    ORDER BY SUM(quantity * unit_price_cents) DESC, customer_city
    LIMIT $3`,
  repeat_customers: `
    SELECT customer_name AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           COUNT(DISTINCT order_id)::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY customer_name
    HAVING COUNT(DISTINCT order_id) > 1
    ORDER BY COUNT(DISTINCT order_id) DESC, customer_name
    LIMIT $3`,
  top_orders: `
    SELECT order_id AS label,
           SUM(quantity * unit_price_cents)::text AS revenue_cents,
           SUM(quantity)::text AS units_sold,
           1::int AS order_count,
           NULL::text AS average_order_value_cents
    FROM source
    GROUP BY order_id
    ORDER BY SUM(quantity * unit_price_cents) DESC, order_id
    LIMIT $3`,
};

const normalizedSource = `
  WITH source AS (
    SELECT o.order_id, o.order_date, c.name AS customer_name, c.city AS customer_city,
           p.name AS product_name, cat.name AS product_category,
           i.quantity, i.unit_price_cents
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
    JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
    WHERE o.org_id = $1
      AND ($2::int IS NULL OR EXTRACT(YEAR FROM o.order_date)::int = $2::int)
      AND ($4::date IS NULL OR o.order_date >= $4::date)
      AND ($5::date IS NULL OR o.order_date <= $5::date)
  )`;

const flatSource = `
  WITH source AS (
    SELECT f.order_id, f.order_date, f.customer_name, f.customer_city,
           f.product_name, f.product_category,
           f.quantity, round(f.unit_price * 100)::bigint AS unit_price_cents
    FROM staging.flat_sales_1nf f
    WHERE EXISTS (
      SELECT 1 FROM orders o
      WHERE o.org_id = $1 AND o.order_id = f.order_id
    )
      AND ($2::int IS NULL OR EXTRACT(YEAR FROM f.order_date)::int = $2::int)
      AND ($4::date IS NULL OR f.order_date >= $4::date)
      AND ($5::date IS NULL OR f.order_date <= $5::date)
  )`;

async function queryBusinessRows(
  client: Client,
  orgId: string,
  question: BusinessQuestion,
  options: BusinessQuestionOptions,
  source: "normalized" | "flat",
): Promise<BusinessQuestionRow[]> {
  const cte = source === "normalized" ? normalizedSource : flatSource;
  const result = await client.query<DatabaseQuestionRow>(
    `${cte}${questionSql[question]}`,
    [
      orgId,
      options.year ?? null,
      options.limit,
      options.startDate ?? null,
      options.endDate ?? null,
    ],
  );
  return result.rows.map((row) => ({
    label: row.label,
    revenueCents: row.revenue_cents,
    unitsSold: row.units_sold,
    orderCount: row.order_count,
    averageOrderValueCents: row.average_order_value_cents,
  }));
}

export async function answerBusinessQuestion(
  client: Client,
  orgId: string,
  question: BusinessQuestion,
  options: BusinessQuestionOptions,
) {
  return {
    question,
    year: options.year ?? null,
    rows: await queryBusinessRows(client, orgId, question, options, "normalized"),
  };
}

export async function compareDesigns(
  client: Client,
  orgId: string,
  question: BusinessQuestion,
  options: BusinessQuestionOptions,
) {
  const flatRows = await queryBusinessRows(client, orgId, question, options, "flat");
  const normalizedRows = await queryBusinessRows(client, orgId, question, options, "normalized");
  const anomalyResult = await client.query<{
    multi_product_cells: number;
    repeated_customer_groups: number;
    inconsistent_customer_groups: number;
    single_occurrence_products: number;
  }>(
    `WITH company_flat AS (
         SELECT f.*
         FROM staging.flat_sales f
         WHERE EXISTS (
           SELECT 1 FROM orders o
           WHERE o.org_id = $1 AND o.order_id = f.order_id
         )
           AND ($2::int IS NULL OR EXTRACT(YEAR FROM f.order_date)::int = $2::int)
       )
       SELECT
         COUNT(*) FILTER (WHERE product_name LIKE '%;%')::int AS multi_product_cells,
         (SELECT COUNT(*)::int FROM (
            SELECT customer_name FROM company_flat
            GROUP BY customer_name HAVING COUNT(*) > 1
          ) repeated) AS repeated_customer_groups,
         (SELECT COUNT(*)::int FROM (
            SELECT customer_name FROM company_flat
            GROUP BY customer_name
            HAVING COUNT(DISTINCT customer_email) > 1 OR COUNT(DISTINCT customer_city) > 1
          ) inconsistent) AS inconsistent_customer_groups,
         (SELECT COUNT(*)::int FROM (
            SELECT product_name FROM company_flat
            GROUP BY product_name HAVING COUNT(*) = 1
          ) single_products) AS single_occurrence_products
       FROM company_flat`,
    [orgId, options.year ?? null],
  );
  const flatByLabel = new Map(flatRows.map((row) => [row.label, row]));
  const normalizedByLabel = new Map(normalizedRows.map((row) => [row.label, row]));
  const labels = new Set([...flatByLabel.keys(), ...normalizedByLabel.keys()]);
  const differences = [...labels]
    .map((label) => ({
      label,
      flat: flatByLabel.get(label) ?? null,
      normalized: normalizedByLabel.get(label) ?? null,
    }))
    .filter((row) => JSON.stringify(row.flat) !== JSON.stringify(row.normalized));
  const anomalyRow = anomalyResult.rows[0];
  if (!anomalyRow) throw new Error("Flat-table anomaly query returned no row");

  return {
    question,
    year: options.year ?? null,
    resultsMatch: differences.length === 0,
    flatRows,
    normalizedRows,
    differences,
    anomalies: {
      multiProductCells: anomalyRow.multi_product_cells,
      repeatedCustomerGroups: anomalyRow.repeated_customer_groups,
      inconsistentCustomerGroups: anomalyRow.inconsistent_customer_groups,
      singleOccurrenceProducts: anomalyRow.single_occurrence_products,
      customerOnlyInsertUnsupported: true,
    },
  };
}

export async function getSalesSummary(
  client: Client,
  orgId: string,
  range: SalesDateRange,
  options: { groupBy?: SalesSummaryGroup; limit?: number } = {},
) {
  const result = await client.query<{
    order_count: number;
    units_sold: string;
    revenue_cents: string;
  }>(
    `SELECT
       COUNT(DISTINCT o.order_id)::int AS order_count,
       COALESCE(SUM(i.quantity), 0)::text AS units_sold,
       COALESCE(SUM(i.quantity * i.unit_price_cents), 0)::text AS revenue_cents
     FROM orders o
     LEFT JOIN order_items i
       ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date < $3::date + INTERVAL '1 day')`,
    [orgId, range.startDate ?? null, range.endDate ?? null],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Sales summary query returned no row");
  const limit = options.limit ?? 10;
  const questionByGroup: Record<SalesSummaryGroup, BusinessQuestion> = {
    month: "orders_by_month",
    product: "top_products",
    customer: "top_customers",
  };
  const groupedRows = options.groupBy
    ? await queryBusinessRows(
        client,
        orgId,
        questionByGroup[options.groupBy],
        { limit: limit + 1, startDate: range.startDate, endDate: range.endDate },
        "normalized",
      )
    : [];
  const hasMoreBreakdown = groupedRows.length > limit;
  const breakdown = groupedRows.slice(0, limit).map((group) => {
    if (group.revenueCents === null || group.unitsSold === null || group.orderCount === null) {
      throw new Error(`Sales summary query returned incomplete ${options.groupBy} totals`);
    }
    return {
      label: group.label,
      orderCount: group.orderCount,
      unitsSold: group.unitsSold,
      revenueCents: group.revenueCents,
    };
  });
  return {
    orderCount: row.order_count,
    unitsSold: row.units_sold,
    revenueCents: row.revenue_cents,
    startDate: range.startDate ?? null,
    endDate: range.endDate ?? null,
    groupBy: options.groupBy ?? null,
    breakdown,
    hasMoreBreakdown,
  };
}

function encodeOrderCursor(cursor: OrderCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeOrderCursor(value: string, orgId: string): OrderCursor | null {
  if (!value || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.orderDate !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(record.orderDate)
      || typeof record.orderId !== "string"
      || record.orderId.length === 0
      || record.orgId !== orgId
    ) return null;
    const date = new Date(`${record.orderDate}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== record.orderDate) {
      return null;
    }
    return { orgId, orderDate: record.orderDate, orderId: record.orderId };
  } catch {
    return null;
  }
}

export async function createOrder(client: Client, orgId: string, input: CreateOrderInput) {
  const customer = await client.query(
    "SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2",
    [orgId, input.customerId],
  );
  if (customer.rowCount !== 1) {
    throw new OrderValidationError(
      "That customer is not available in your company. Check the customer ID and try again.",
    );
  }

  const productIds = input.items.map((item) => item.productId);
  const products = await client.query<{ product_id: string; current_price_cents: number }>(
    `SELECT product_id, current_price_cents
     FROM products
     WHERE org_id = $1 AND product_id = ANY($2::uuid[])
     ORDER BY product_id
     FOR SHARE`,
    [orgId, productIds],
  );
  const prices = new Map(products.rows.map((product) => [product.product_id, product.current_price_cents]));
  const unavailableProducts = productIds.filter((productId) => !prices.has(productId));
  if (unavailableProducts.length > 0) {
    throw new OrderValidationError(
      "One or more products are not available in your company. Check the product IDs and try again.",
    );
  }

  let revenueCents = 0n;
  let unitsSold = 0;
  const values: Array<string | number> = [orgId, input.orderId];
  const itemPlaceholders = input.items.map((item, index) => {
    const unitPriceCents = prices.get(item.productId);
    if (unitPriceCents === undefined) {
      throw new Error("A validated product price was not returned by the database");
    }
    if (unitPriceCents > Math.floor(2_147_483_647 / item.quantity)) {
      throw new OrderValidationError(
        `The quantity for product ${item.productId} is too large for its current price. Reduce the quantity and try again.`,
      );
    }
    const lineNumber = index + 1;
    const parameter = 3 + index * 4;
    values.push(lineNumber, item.productId, item.quantity, unitPriceCents);
    revenueCents += BigInt(item.quantity) * BigInt(unitPriceCents);
    unitsSold += item.quantity;
    return `($1, $2, $${parameter}, $${parameter + 1}, $${parameter + 2}, $${parameter + 3})`;
  });

  try {
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date)
       VALUES ($1, $2, $3, $4)`,
      [orgId, input.orderId, input.customerId, input.orderDate],
    );
  } catch (error) {
    if (
      typeof error === "object"
      && error !== null
      && "code" in error
      && error.code === "23505"
    ) {
      throw new OrderValidationError(
        `Order ID "${input.orderId}" already exists in your company. Choose a different ID and try again.`,
      );
    }
    throw error;
  }

  await client.query(
    `INSERT INTO order_items (
       org_id, order_id, order_line_number, product_id, quantity, unit_price_cents
     )
     VALUES ${itemPlaceholders.join(", ")}`,
    values,
  );

  return {
    orderId: input.orderId,
    orderDate: input.orderDate,
    customerId: input.customerId,
    lineCount: input.items.length,
    unitsSold,
    revenueCents: revenueCents.toString(),
  };
}

export async function listOrders(client: Client, orgId: string, options: ListOrdersOptions) {
  const cursor = options.cursor ? decodeOrderCursor(options.cursor, orgId) : null;
  if (options.cursor && !cursor) {
    throw new OrderValidationError("This page cursor is invalid or belongs to another company. Start a new order list.");
  }

  const result = await client.query<{
    order_id: string;
    order_date: string;
    customer_id: string;
    customer_name: string;
    line_count: number;
    units_sold: string;
    revenue_cents: string;
  }>(
    `SELECT o.order_id, o.order_date::text AS order_date,
            c.customer_id, c.name AS customer_name,
            COUNT(i.order_line_number)::int AS line_count,
            COALESCE(SUM(i.quantity), 0)::text AS units_sold,
            COALESCE(SUM(i.quantity * i.unit_price_cents), 0)::text AS revenue_cents
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::uuid IS NULL OR o.customer_id = $4::uuid)
       AND ($5::uuid IS NULL OR EXISTS (
         SELECT 1 FROM order_items matching_item
         WHERE matching_item.org_id = o.org_id
           AND matching_item.order_id = o.order_id
           AND matching_item.product_id = $5::uuid
       ))
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
     GROUP BY o.order_id, o.order_date, c.customer_id, c.name
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8`,
    [
      orgId,
      options.startDate ?? null,
      options.endDate ?? null,
      options.customerId ?? null,
      options.productId ?? null,
      cursor?.orderDate ?? null,
      cursor?.orderId ?? null,
      options.limit + 1,
    ],
  );
  const hasMore = result.rows.length > options.limit;
  const rows = result.rows.slice(0, options.limit);
  const lastOrder = rows.at(-1);
  return {
    orders: rows.map((order) => ({
      orderId: order.order_id,
      orderDate: order.order_date,
      customerId: order.customer_id,
      customerName: order.customer_name,
      lineCount: order.line_count,
      unitsSold: order.units_sold,
      revenueCents: order.revenue_cents,
    })),
    nextCursor: hasMore && lastOrder
      ? encodeOrderCursor({ orgId, orderDate: lastOrder.order_date, orderId: lastOrder.order_id })
      : null,
    hasMore,
  };
}

export async function listTopCustomers(client: Client, orgId: string, limit: number) {
  const result = await client.query<{
    customer_id: string;
    customer_name: string;
    order_count: number;
    revenue_cents: string;
  }>(
    `SELECT
       c.customer_id,
       c.name AS customer_name,
       COUNT(DISTINCT o.order_id)::int AS order_count,
       SUM(i.quantity * i.unit_price_cents)::text AS revenue_cents
     FROM customers c
     JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE c.org_id = $1
     GROUP BY c.customer_id, c.name
     ORDER BY SUM(i.quantity * i.unit_price_cents) DESC, c.name
     LIMIT $2`,
    [orgId, limit],
  );
  return {
    customers: result.rows.map((row) => ({
      customerId: row.customer_id,
      name: row.customer_name,
      orderCount: row.order_count,
      revenueCents: row.revenue_cents,
    })),
  };
}

export async function listTopProducts(client: Client, orgId: string, limit: number) {
  const result = await client.query<{
    product_id: string;
    sku: string;
    product_name: string;
    category_name: string;
    units_sold: string;
    revenue_cents: string;
  }>(
    `SELECT
       p.product_id,
       p.sku,
       p.name AS product_name,
       c.name AS category_name,
       SUM(i.quantity)::text AS units_sold,
       SUM(i.quantity * i.unit_price_cents)::text AS revenue_cents
     FROM products p
     JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
     WHERE p.org_id = $1
     GROUP BY p.product_id, p.sku, p.name, c.name
     ORDER BY SUM(i.quantity * i.unit_price_cents) DESC, p.name
     LIMIT $2`,
    [orgId, limit],
  );
  return {
    products: result.rows.map((row) => ({
      productId: row.product_id,
      sku: row.sku,
      name: row.product_name,
      category: row.category_name,
      unitsSold: row.units_sold,
      revenueCents: row.revenue_cents,
    })),
  };
}

export async function describeSalesSchema(client: Client) {
  const tableResult = await client.query<{
    table_schema: string;
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable
     FROM information_schema.columns c
     WHERE (c.table_schema = 'public'
            AND c.table_name IN ('categories', 'customers', 'products', 'orders', 'order_items'))
        OR (c.table_schema = 'staging'
            AND c.table_name IN ('flat_sales', 'flat_sales_1nf', 'sales_2nf_orders', 'sales_2nf_order_items'))
     ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
  );
  const keyResult = await client.query<{
    table_schema: string;
    table_name: string;
    name: string;
    type: "PRIMARY KEY" | "UNIQUE" | "FOREIGN KEY";
    columns: string[] | string | null;
    referenced_schema: string | null;
    referenced_table: string | null;
    referenced_columns: string[] | string | null;
  }>(
    `SELECT ns.nspname AS table_schema, tbl.relname AS table_name,
            con.conname AS name,
            CASE con.contype WHEN 'p' THEN 'PRIMARY KEY'
                             WHEN 'u' THEN 'UNIQUE'
                             WHEN 'f' THEN 'FOREIGN KEY' END AS type,
            ARRAY(
              SELECT att.attname
              FROM unnest(con.conkey) WITH ORDINALITY AS key_column(attnum, position)
              JOIN pg_attribute att
                ON att.attrelid = con.conrelid AND att.attnum = key_column.attnum
              ORDER BY key_column.position
            ) AS columns,
            refns.nspname AS referenced_schema,
            ref.relname AS referenced_table,
            CASE WHEN con.contype = 'f' THEN ARRAY(
              SELECT att.attname
              FROM unnest(con.confkey) WITH ORDINALITY AS ref_column(attnum, position)
              JOIN pg_attribute att
                ON att.attrelid = con.confrelid AND att.attnum = ref_column.attnum
              ORDER BY ref_column.position
            ) ELSE NULL END AS referenced_columns
     FROM pg_constraint con
     JOIN pg_class tbl ON tbl.oid = con.conrelid
     JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
     LEFT JOIN pg_class ref ON ref.oid = con.confrelid
     LEFT JOIN pg_namespace refns ON refns.oid = ref.relnamespace
     WHERE con.contype IN ('p', 'u', 'f')
       AND ((ns.nspname = 'public'
             AND tbl.relname IN ('categories', 'customers', 'products', 'orders', 'order_items'))
         OR (ns.nspname = 'staging'
             AND tbl.relname IN ('flat_sales', 'flat_sales_1nf', 'sales_2nf_orders', 'sales_2nf_order_items')))
     ORDER BY ns.nspname, tbl.relname, type, con.conname`,
  );

  const tables = new Map<string, {
    schema: string;
    name: string;
    columns: Array<{ name: string; dataType: string; nullable: boolean }>;
    keys: Array<{
      name: string;
      type: "PRIMARY KEY" | "UNIQUE" | "FOREIGN KEY";
      columns: string[];
      references: { schema: string; table: string; columns: string[] } | null;
    }>;
  }>();
  for (const column of tableResult.rows) {
    const key = `${column.table_schema}.${column.table_name}`;
    let table = tables.get(key);
    if (!table) {
      table = { schema: column.table_schema, name: column.table_name, columns: [], keys: [] };
      tables.set(key, table);
    }
    table.columns.push({
      name: column.column_name,
      dataType: column.data_type,
      nullable: column.is_nullable === "YES",
    });
  }
  for (const row of keyResult.rows) {
    const table = tables.get(`${row.table_schema}.${row.table_name}`);
    if (!table) continue;
    const columns = Array.isArray(row.columns)
      ? row.columns
      : typeof row.columns === "string"
        ? row.columns.replace(/[{}]/g, "").split(",").filter(Boolean)
        : [];
    const referencedColumns = Array.isArray(row.referenced_columns)
      ? row.referenced_columns
      : typeof row.referenced_columns === "string"
        ? row.referenced_columns.replace(/[{}]/g, "").split(",").filter(Boolean)
        : [];
    table.keys.push({
      name: row.name,
      type: row.type,
      columns,
      references: row.referenced_schema && row.referenced_table && referencedColumns.length > 0
        ? {
            schema: row.referenced_schema,
            table: row.referenced_table,
            columns: referencedColumns,
          }
        : null,
    });
  }
  return { tables: [...tables.values()] };
}
