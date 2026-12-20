import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const migrationDirectory = fileURLToPath(new URL("../db/migrations/", import.meta.url));
const databaseUrl = process.env.MIGRATION_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("MIGRATION_DATABASE_URL is required. Set it in .dev.vars before running migrations.");
}

const parsedUrl = new URL(databaseUrl);
if (!["postgres:", "postgresql:"].includes(parsedUrl.protocol)) {
  throw new Error("MIGRATION_DATABASE_URL must use the postgres or postgresql protocol.");
}

const client = new Client({ connectionString: databaseUrl });
client.on("error", (error) => {
  console.error("PostgreSQL migration client emitted an error", { message: error.message });
});

let connected = false;
let lockAcquired = false;

try {
  await client.connect();
  connected = true;
  await client.query("SELECT pg_advisory_lock(735104, 5)");
  lockAcquired = true;
  await client.query(`
    CREATE TABLE IF NOT EXISTS learn_mcp_schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationDirectory))
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right, "en"));
  for (const name of files) {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name)) {
      throw new Error(`Invalid migration filename: ${name}`);
    }
  }

  const appliedResult = await client.query("SELECT name FROM learn_mcp_schema_migrations");
  const applied = new Set(appliedResult.rows.map((row) => row.name));

  for (const name of files) {
    if (applied.has(name)) {
      console.log(`Already applied: ${name}`);
      continue;
    }

    const sql = await readFile(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO learn_mcp_schema_migrations (name) VALUES ($1)",
        [name],
      );
      await client.query("COMMIT");
      console.log(`Applied: ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`PostgreSQL migration failed: ${message}`);
  process.exitCode = 1;
} finally {
  if (lockAcquired) {
    await client.query("SELECT pg_advisory_unlock(735104, 5)").catch((error) => {
      console.error("Could not release PostgreSQL migration lock", { message: error.message });
    });
  }
  if (connected) {
    await client.end().catch((error) => {
      console.error("Could not close PostgreSQL migration client", { message: error.message });
      process.exitCode = 1;
    });
  }
}
