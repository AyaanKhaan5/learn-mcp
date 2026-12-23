import { describe, expect, it, vi } from "vitest";
import type { OrganizationAdapter } from "../src/auth";
import { createCompanyToolHandlers } from "../src/server";
import type { TenantContext } from "../src/tenant";

const admin: TenantContext = {
  orgId: "org-one",
  userId: "user-admin",
  role: "admin",
  tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED",
};

function fixture(ctx = admin) {
  const cache = new Map<string, string>();
  const kv = {
    get: vi.fn(async (key: string) => cache.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => { cache.set(key, value); }),
    delete: vi.fn(async (key: string) => { cache.delete(key); }),
  };
  const adapter = {
    findMany: vi.fn(async () => []),
    findOne: vi.fn(async () => null),
    create: vi.fn(async () => ({})),
    update: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
    count: vi.fn(async () => 0),
  } as unknown as OrganizationAdapter;
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith("SELECT")) {
      return {
        rows: [{
          currency: "CAD",
          fiscal_year_start_month: 4,
          sales_threshold: "12500.50",
          updated_at: "2026-01-02T03:04:05.000Z",
        }],
      };
    }
    return {
      rows: [{
        currency: "EUR",
        fiscal_year_start_month: 7,
        sales_threshold: "4000.00",
        updated_at: "2026-02-03T04:05:06.000Z",
      }],
    };
  });
  let runCount = 0;
  const runInTenant = async <T>(
    _tenant: TenantContext,
    operation: (client: import("pg").Client) => Promise<T>,
  ): Promise<T> => {
    runCount += 1;
    return operation({ query } as unknown as import("pg").Client);
  };
  const handlers = createCompanyToolHandlers(
    {
      TENANT_SETTINGS: kv as unknown as KVNamespace,
      BETTER_AUTH_URL: "https://learn-mcp-step-09.ayangood49.workers.dev",
    },
    ctx,
    adapter,
    runInTenant,
  );
  return { handlers, cache, kv, query, getRunCount: () => runCount, adapter };
}

describe("company settings and administration", () => {
  it("caches settings under the current company's key and clears it after an update", async () => {
    const { handlers, kv, query, getRunCount } = fixture();

    const first = await handlers.getCompanySettings();
    expect("structuredContent" in first).toBe(true);
    if (!("structuredContent" in first)) throw new Error("Expected settings output.");
    expect(first.structuredContent).toMatchObject({
      currency: "CAD",
      fiscalYearStartMonth: 4,
      salesThreshold: 12500.5,
    });
    expect(kv.put).toHaveBeenCalledWith(
      "org:org-one:settings",
      expect.any(String),
      { expirationTtl: 60 },
    );
    expect(getRunCount()).toBe(1);

    await handlers.getCompanySettings();
    expect(getRunCount()).toBe(1);

    const updated = await handlers.updateCompanySettings({
      currency: "EUR",
      fiscalYearStartMonth: 7,
      salesThreshold: 4000,
    });
    expect("structuredContent" in updated).toBe(true);
    if (!("structuredContent" in updated)) throw new Error("Expected updated settings output.");
    expect(updated.structuredContent).toMatchObject({ currency: "EUR", fiscalYearStartMonth: 7 });
    expect(kv.delete).toHaveBeenCalledWith("org:org-one:settings");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("returns a 403 for a member before touching the database or cache", async () => {
    const { handlers, kv, getRunCount } = fixture({ ...admin, role: "member" });
    const result = await handlers.updateCompanySettings({
      currency: "USD",
      fiscalYearStartMonth: 1,
      salesThreshold: 10_000,
    });

    expect("isError" in result && result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("403 Forbidden");
    expect(getRunCount()).toBe(0);
    expect(kv.delete).not.toHaveBeenCalled();
  });
});
