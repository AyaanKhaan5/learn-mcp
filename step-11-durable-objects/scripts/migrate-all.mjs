import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const migrationDirectory = fileURLToPath(new URL("../db/migrations/", import.meta.url));
const databases = [
  ["shared", process.env.MIGRATION_SHARED_DATABASE_URL],
  ["enterprise", process.env.MIGRATION_ENTERPRISE_DATABASE_URL],
].filter(([, url]) => Boolean(url));

if (databases.length === 0) {
  throw new Error("Set MIGRATION_SHARED_DATABASE_URL and optionally MIGRATION_ENTERPRISE_DATABASE_URL.");
}

const migrationTenantId = process.env.MIGRATION_TENANT_ID;
if (!migrationTenantId?.trim()) {
  throw new Error("MIGRATION_TENANT_ID is required to scope migration data access.");
}

const migrationFiles = (await readdir(migrationDirectory))
  .filter((name) => name.endsWith(".sql"))
  .sort((left, right) => left.localeCompare(right, "en"));

for (const name of migrationFiles) {
  if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name)) {
    throw new Error(`Invalid migration filename: ${name}`);
  }
}

let failed = false;

for (const [label, databaseUrl] of databases) {
  const client = new Client({ connectionString: databaseUrl });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query("SELECT pg_advisory_lock(735104, 5)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS learn_mcp_schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const appliedResult = await client.query("SELECT name FROM learn_mcp_schema_migrations");
    const applied = new Set(appliedResult.rows.map((row) => row.name));

    for (const name of migrationFiles) {
      if (applied.has(name)) {
        console.log(`${label}: already applied ${name}`);
        continue;
      }
      const sql = await readFile(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [migrationTenantId]);
        await client.query(sql);
        await client.query(
          "INSERT INTO learn_mcp_schema_migrations (name) VALUES ($1)",
          [name],
        );
        await client.query("COMMIT");
        console.log(`${label}: applied ${name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    await client.query("SELECT pg_advisory_unlock(735104, 5)");
  } catch (error) {
    failed = true;
    const code = typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
    console.error(`${label}: migration failed${code ? ` (database code ${String(code)})` : ""}.`);
  } finally {
    if (connected) {
      await client.end().catch(() => {
        failed = true;
        console.error(`${label}: could not close PostgreSQL client.`);
      });
    }
  }
}

if (failed) process.exitCode = 1;
