import type { Client } from "pg";

async function createPgClient(connectionString: string): Promise<Client> {
  const { Client: PgClient } = await import("pg");
  const client = new PgClient({ connectionString });
  client.on("error", (error: Error) => {
    console.error("PostgreSQL client emitted an error", { message: error.message });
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
      await client.end().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Could not close PostgreSQL client cleanly", { message });
      });
    }
  }
}
