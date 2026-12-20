import type { Client } from "pg";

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
