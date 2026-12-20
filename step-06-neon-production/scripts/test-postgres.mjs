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
admin.on("error", () => {
  console.error("PostgreSQL test admin client emitted an error");
});

let created = false;
let connectorRoleCreated = false;
let matrixOwnerRoleCreated = false;
let migrationRoleCreated = false;
let testConnectorPassword = "";
let exitCode = 1;

function runNode(args, env) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  await admin.connect();
  const existingConnector = await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector'",
  );
  if (existingConnector.rowCount > 0) {
    throw new Error(
      "stockroom_connector already exists in the local PostgreSQL cluster; remove it only if it belongs to a previous test run.",
    );
  }
  const existingMatrixOwner = await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'learn_mcp_test_owner'",
  );
  if (existingMatrixOwner.rowCount > 0) {
    throw new Error(
      "learn_mcp_test_owner already exists in the local PostgreSQL cluster; remove it only if it belongs to a previous test run.",
    );
  }
  const existingMigrationRole = await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'learn_mcp_test_migrator'",
  );
  if (existingMigrationRole.rowCount > 0) {
    throw new Error(
      "learn_mcp_test_migrator already exists in the local PostgreSQL cluster; remove it only if it belongs to a previous test run.",
    );
  }
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;

  const migrationPassword = randomBytes(32).toString("base64url");
  const createMigrationRole = await admin.query(
    "SELECT format('CREATE ROLE learn_mcp_test_migrator LOGIN CREATEROLE NOBYPASSRLS PASSWORD %L', $1::text) AS sql",
    [migrationPassword],
  );
  await admin.query(createMigrationRole.rows[0].sql);
  migrationRoleCreated = true;
  await admin.query(`ALTER DATABASE "${databaseName}" OWNER TO learn_mcp_test_migrator`);

  const migrationUrl = new URL(databaseUrl.toString());
  migrationUrl.username = "learn_mcp_test_migrator";
  migrationUrl.password = migrationPassword;
  const testEnv = {
    ...process.env,
    MIGRATION_DATABASE_URL: migrationUrl.toString(),
    MIGRATION_TENANT_ID: "demo-stockroom",
    TEST_DATABASE_URL: databaseUrl.toString(),
  };

  if (runNode(["scripts/migrate.mjs"], testEnv) !== 0) {
    throw new Error("Could not migrate the test-owned database.");
  }
  testConnectorPassword = randomBytes(32).toString("base64url");
  const setConnectorPassword = await admin.query(
    "SELECT format('ALTER ROLE stockroom_connector PASSWORD %L', $1::text) AS sql",
    [testConnectorPassword],
  );
  await admin.query(setConnectorPassword.rows[0].sql);
  const connectorUrl = new URL(databaseUrl.toString());
  connectorUrl.username = "stockroom_connector";
  connectorUrl.password = testConnectorPassword;
  testEnv.TEST_CONNECTOR_DATABASE_URL = connectorUrl.toString();

  const connectorRole = await admin.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector'",
  );
  connectorRoleCreated = connectorRole.rowCount > 0;
  await admin.query("CREATE ROLE learn_mcp_test_owner NOLOGIN NOBYPASSRLS");
  matrixOwnerRoleCreated = true;
  const ownerSetupClient = new Client({ connectionString: databaseUrl.toString() });
  ownerSetupClient.on("error", () => {
    console.error("PostgreSQL test owner setup client emitted an error");
  });
  await ownerSetupClient.connect();
  try {
    await ownerSetupClient.query("GRANT USAGE, CREATE ON SCHEMA public TO learn_mcp_test_owner");
    await ownerSetupClient.query("GRANT USAGE ON SCHEMA staging TO learn_mcp_test_owner");
    await ownerSetupClient.query(
      `ALTER TABLE public.categories OWNER TO learn_mcp_test_owner;
       ALTER TABLE public.customers OWNER TO learn_mcp_test_owner;
       ALTER TABLE public.products OWNER TO learn_mcp_test_owner;
       ALTER TABLE public.orders OWNER TO learn_mcp_test_owner;
       ALTER TABLE public.order_items OWNER TO learn_mcp_test_owner`,
    );
  } finally {
    await ownerSetupClient.end();
  }

  const fixtureClient = new Client({ connectionString: databaseUrl.toString() });
  fixtureClient.on("error", () => {
    console.error("PostgreSQL test fixture client emitted an error");
  });
  await fixtureClient.connect();
  try {
    await fixtureClient.query("SET SESSION AUTHORIZATION learn_mcp_test_owner");
    for (const fixture of [
      { orgId: "test-org-alpha", file: "db/test-fixtures-alpha.sql" },
      { orgId: "test-org-beta", file: "db/test-fixtures-beta.sql" },
    ]) {
      await fixtureClient.query("BEGIN");
      try {
        await fixtureClient.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [fixture.orgId],
        );
        const sql = await readFile(fixture.file, "utf8");
        for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean)) {
          await fixtureClient.query(statement, [fixture.orgId]);
        }
        await fixtureClient.query("COMMIT");
      } catch (error) {
        await fixtureClient.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await fixtureClient.query("RESET SESSION AUTHORIZATION").catch(() => {
      console.error("Could not reset PostgreSQL fixture session authorization");
    });
    await fixtureClient.end();
  }

  exitCode = runNode(
    ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.postgres.config.ts"],
    testEnv,
  );
} catch (error) {
  const code = typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
  const message = error instanceof Error ? `: ${error.message}` : "";
  console.error(
    `PostgreSQL integration test setup failed${code ? ` (database code ${String(code)})` : ""}${message}.`,
  );
} finally {
  if (created) {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [databaseName],
    ).catch(() => {
      console.error("Could not terminate test database connections");
      exitCode = 1;
    });
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`).catch(() => {
      console.error("Could not drop test-owned database");
      exitCode = 1;
    });
  }
  if (connectorRoleCreated) {
    await admin.query("DROP ROLE stockroom_connector").catch(() => {
      console.error("Could not drop temporary test connector role");
      exitCode = 1;
    });
  }
  if (matrixOwnerRoleCreated) {
    await admin.query("DROP ROLE learn_mcp_test_owner").catch(() => {
      console.error("Could not remove the temporary PostgreSQL owner test role");
      exitCode = 1;
    });
  }
  if (migrationRoleCreated) {
    await admin.query("DROP ROLE learn_mcp_test_migrator").catch(() => {
      console.error("Could not remove the temporary PostgreSQL migration test role");
      exitCode = 1;
    });
  }
  await admin.end().catch(() => {
    console.error("Could not close PostgreSQL test admin client");
    exitCode = 1;
  });
}

process.exitCode = exitCode;
