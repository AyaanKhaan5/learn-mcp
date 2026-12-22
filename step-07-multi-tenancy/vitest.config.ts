import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "test/auth.test.ts",
      "test/cimd-fetch.test.ts",
      "test/company.test.ts",
      "test/tenant.test.ts",
      "test/tenancy/**/*.test.ts",
    ],
    testTimeout: 30_000,
  },
  plugins: [
    cloudflareTest(async () => ({
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdefghij",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
});
