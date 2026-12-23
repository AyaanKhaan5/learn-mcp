import type { Client } from "pg";
import type { TenantContext as RequestTenantContext } from "./tenant";

export type TenantDatabaseBindings = object;
export type TenantDatabaseOperation<T> = (client: Client) => Promise<T>;

export function tenantConnectionString(
  env: TenantDatabaseBindings,
  tenant: RequestTenantContext,
): string {
  if (!/^HYPERDRIVE_[A-Z0-9_]+$/.test(tenant.databaseBindingName)) {
    throw new Error("Tenant registry contains an invalid Hyperdrive binding name.");
  }
  const bindings = env as Record<string, unknown>;
  const binding = bindings[tenant.databaseBindingName];
  if (
    typeof binding !== "object" ||
    binding === null ||
    !("connectionString" in binding) ||
    typeof binding.connectionString !== "string" ||
    binding.connectionString.length === 0
  ) {
    throw new Error(`Hyperdrive binding ${tenant.databaseBindingName} is not configured.`);
  }
  return binding.connectionString;
}

async function createPgClient(connectionString: string): Promise<Client> {
  const { Client: PgClient } = await import("pg");
  const client = new PgClient({ connectionString });
  client.on("error", () => {
    console.error("PostgreSQL client emitted an error");
  });
  return client;
}

export async function withPgClient<T>(
  connectionString: string,
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await createPgClient(connectionString);
  let connected = false;

  try {
    await client.connect();
    connected = true;
    return await operation(client);
  } finally {
    if (connected) {
      await client.end().catch(() => {
        console.error("Could not close PostgreSQL client cleanly");
      });
    }
  }
}

export interface TenantContext {
  client: Client;
  orgId: string;
}

export async function forTenant<T>(
  ctx: TenantContext,
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const { client, orgId } = ctx;
  if (!orgId || !orgId.trim()) {
    throw new Error("Tenant ID must be a non-empty string.");
  }
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      console.error("Could not roll back tenant transaction");
    });
    throw error;
  }
}

export async function withTenantPgClient<T>(
  env: TenantDatabaseBindings,
  tenant: RequestTenantContext,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  return withPgClient(tenantConnectionString(env, tenant), (client) =>
    forTenant({ client, orgId: tenant.orgId }, operation),
  );
}
