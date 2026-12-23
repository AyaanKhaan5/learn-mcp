import { Client } from "pg";

const migrationTenantId = process.env.MIGRATION_TENANT_ID;
const databases = [
  ["shared", process.env.MIGRATION_SHARED_DATABASE_URL],
  ["enterprise", process.env.MIGRATION_ENTERPRISE_DATABASE_URL],
].filter(([, url]) => Boolean(url));

if (databases.length === 0) {
  throw new Error("Set MIGRATION_SHARED_DATABASE_URL and optionally MIGRATION_ENTERPRISE_DATABASE_URL.");
}
if (!migrationTenantId?.trim()) {
  throw new Error("MIGRATION_TENANT_ID is required to apply the tenant row-level policy.");
}

const queryVector = `[${new Array(1_024).fill(1 / 32).join(",")}]`;

for (const [label, connectionString] of databases) {
  const client = new Client({ connectionString });
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [migrationTenantId]);

    const counts = await client.query(
      `SELECT (SELECT count(*)::int FROM public.policy_passages WHERE org_id = $1) AS policy_passages,
              (SELECT count(*)::int FROM public.products
                WHERE org_id = $1 AND description_embedding IS NOT NULL) AS embedded_products`,
      [migrationTenantId],
    );
    console.log(`${label}: tenant row counts`, counts.rows[0]);

    for (const [table, sql] of [
      ["policy_passages", `EXPLAIN (ANALYZE, BUFFERS)
        SELECT p.document_id, p.line
        FROM public.policy_passages p
        WHERE p.org_id = $1
        ORDER BY p.embedding <=> $2::vector
        LIMIT 3`],
      ["products", `EXPLAIN (ANALYZE, BUFFERS)
        SELECT p.product_id, p.sku
        FROM public.products p
        WHERE p.org_id = $1
          AND p.description_embedding IS NOT NULL
        ORDER BY p.description_embedding <=> $2::vector
        LIMIT 3`],
    ]) {
      const result = await client.query(sql, [migrationTenantId, queryVector]);
      console.log(`${label}: ${table} nearest-neighbor plan`);
      for (const row of result.rows) console.log(row["QUERY PLAN"]);
    }

    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
}
