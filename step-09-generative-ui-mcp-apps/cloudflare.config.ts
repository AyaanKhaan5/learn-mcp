import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const sharedHyperdriveId = process.env.HYPERDRIVE_SHARED_PRODUCTION_ID;
  const enterpriseHyperdriveId = process.env.HYPERDRIVE_ENTERPRISE_PRODUCTION_ID;
  const sharedLocalConnectionString =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED;
  const enterpriseLocalConnectionString =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE;

  if (mode === "production" && !sharedHyperdriveId) {
    throw new Error("Set HYPERDRIVE_SHARED_PRODUCTION_ID before deploying.");
  }
  if (mode === "development" && !sharedLocalConnectionString) {
    throw new Error("Set CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED for local shared-database development.");
  }

  return {
    worker: {
      name: "learn-mcp-step-09",
      entrypoint,
      compatibilityDate: "2026-12-22",
      compatibilityFlags: ["global_fetch_strictly_public"],
      env: {
        DB: bindings.d1({
          id: "d7341610-6530-4900-8c07-31aded59cfd1",
          name: "learn-mcp-step-09-auth",
        }),
        TENANT_SETTINGS: bindings.kv({
          id: "4ca3784a83454f3daed1306e3ac4dfb6",
        }),
        AI: bindings.ai({ dev: { remote: true } }),
        BETTER_AUTH_SECRET: bindings.secret(),
        BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.ayangood49.workers.dev"),
        SSO_TRUSTED_IDP_ORIGINS: bindings.text(process.env.SSO_TRUSTED_IDP_ORIGINS ?? ""),
        HYPERDRIVE_SHARED: bindings.hyperdrive({
          id: sharedHyperdriveId ?? "00000000-0000-0000-0000-000000000000",
          ...(sharedLocalConnectionString ? { dev: { connectionString: sharedLocalConnectionString } } : {}),
        }),
        ...(enterpriseHyperdriveId || enterpriseLocalConnectionString
          ? {
              HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
                id: enterpriseHyperdriveId ?? "00000000-0000-0000-0000-000000000000",
                ...(enterpriseLocalConnectionString
                  ? { dev: { connectionString: enterpriseLocalConnectionString } }
                  : {}),
              }),
            }
          : {}),
      },
    },
  };
});
