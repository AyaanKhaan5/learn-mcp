import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const hyperdriveId = process.env.HYPERDRIVE_PRODUCTION_ID;
  const localConnectionString =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

  if (mode === "production" && !hyperdriveId) {
    throw new Error("Set HYPERDRIVE_PRODUCTION_ID to the production Hyperdrive config ID before deploying.");
  }
  if (mode === "development" && !localConnectionString) {
    throw new Error("Set CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to the dev-branch connection string.");
  }

  return {
    worker: {
      name: "learn-mcp-step-06",
      entrypoint,
      compatibilityDate: "2026-12-19",
      compatibilityFlags: ["global_fetch_strictly_public"],
      env: {
        DB: bindings.d1({
          id: "c778ea06-1cc9-4962-82a1-2b3fe277b5bb",
          name: "learn-mcp-step-06-auth",
        }),
        BETTER_AUTH_SECRET: bindings.secret(),
        BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-06.ayangood49.workers.dev"),
        HYPERDRIVE: bindings.hyperdrive({
          id: hyperdriveId ?? "00000000-0000-0000-0000-000000000000",
          ...(localConnectionString ? { dev: { connectionString: localConnectionString } } : {}),
        }),
      },
    },
  };
});
