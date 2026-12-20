import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Client } from "pg";

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
if (!adminUrl) {
  throw new Error("TEST_DATABASE_ADMIN_URL must point to a local PostgreSQL admin database.");
}

const parsedAdminUrl = new URL(adminUrl);
if (!["localhost", "127.0.0.1", "::1"].includes(parsedAdminUrl.hostname)) {
  throw new Error("PostgreSQL integration tests only accept a local database host.");
}

const databaseName = `learn_mcp_test_${process.pid}_${randomBytes(4).toString("hex")}`;
const databaseUrl = new URL(adminUrl);
databaseUrl.pathname = `/${databaseName}`;
const admin = new Client({ connectionString: adminUrl });
admin.on("error", (error) => {
  console.error("PostgreSQL test admin client emitted an error", { message: error.message });
});

let created = false;
let exitCode = 1;

function runNode(args, env) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;

  const testEnv = {
    ...process.env,
    MIGRATION_DATABASE_URL: databaseUrl.toString(),
    TEST_DATABASE_URL: databaseUrl.toString(),
  };

  if (runNode(["scripts/migrate.mjs"], testEnv) !== 0) {
    throw new Error("Could not migrate the test-owned database.");
  }

  const fixtureClient = new Client({ connectionString: databaseUrl.toString() });
  fixtureClient.on("error", (error) => {
    console.error("PostgreSQL test fixture client emitted an error", { message: error.message });
  });
  await fixtureClient.connect();
  try {
    await fixtureClient.query(await readFile("db/test-fixtures.sql", "utf8"));
  } finally {
    await fixtureClient.end();
  }

  exitCode = runNode(
    ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.postgres.config.ts"],
    testEnv,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`PostgreSQL integration test setup failed: ${message}`);
} finally {
  if (created) {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [databaseName],
    ).catch((error) => {
      console.error("Could not terminate test database connections", { message: error.message });
      exitCode = 1;
    });
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`).catch((error) => {
      console.error("Could not drop test-owned database", { message: error.message });
      exitCode = 1;
    });
  }
  await admin.end().catch((error) => {
    console.error("Could not close PostgreSQL test admin client", { message: error.message });
    exitCode = 1;
  });
}

process.exitCode = exitCode;
