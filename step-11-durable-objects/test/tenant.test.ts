import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { forTenant } from "../src/database";
import {
  resolveTenantContext,
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../src/tenant";
import { getSignedInUserState } from "../src/user-state";

const ctx: TenantContext = {
  orgId: "org-brightline",
  userId: "user-ana",
  role: "admin",
  tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED",
};

describe("tenant helpers", () => {
  it("creates tenant-scoped keys and Durable Object names", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org-brightline:settings");
    expect(tenantObjectName(ctx, "draft")).toBe("org:org-brightline:user:user-ana:draft");
  });

  it("does not share a signed-in user's Durable Object across companies", () => {
    const brightline = {
      ...ctx,
      orgId: "org-brightline",
      userId: "user-shared",
    };
    const northstar = {
      ...ctx,
      orgId: "org-northstar",
      userId: "user-shared",
    };

    expect(tenantObjectName(brightline)).not.toBe(tenantObjectName(northstar));
    expect(tenantObjectName(brightline)).toBe(
      "org:org-brightline:user:user-shared",
    );
    expect(tenantObjectName(northstar)).toBe(
      "org:org-northstar:user:user-shared",
    );

    const getByName = vi.fn((name: string) => ({ name }));
    const env = {
      USER_STATE: { getByName },
    } as unknown as Env;

    expect(getSignedInUserState(env, brightline)).toEqual({
      name: "org:org-brightline:user:user-shared",
    });
    expect(getSignedInUserState(env, northstar)).toEqual({
      name: "org:org-northstar:user:user-shared",
    });
    expect(getByName).toHaveBeenNthCalledWith(
      1,
      "org:org-brightline:user:user-shared",
    );
    expect(getByName).toHaveBeenNthCalledWith(
      2,
      "org:org-northstar:user:user-shared",
    );
  });

  it("creates a tenant envelope", () => {
    expect(tenantEnvelope(ctx, "req-123")).toEqual({
      orgId: "org-brightline",
      userId: "user-ana",
      requestId: "req-123",
    });
  });

  it("returns no context after membership removal", async () => {
    const db = {
      prepare: () => ({
        bind: () => ({
          first: async () => null,
        }),
      }),
    } as unknown as D1Database;

    await expect(
      resolveTenantContext(db, "user-ana", "org-brightline"),
    ).resolves.toBeNull();
  });

  it("reads the current role and enterprise tier", async () => {
    let query = 0;
    const db = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            query += 1;
            if (query === 1) return { role: "member" };
            return { tier: "enterprise", database_binding_name: "HYPERDRIVE_ENTERPRISE" };
          },
        }),
      }),
    } as unknown as D1Database;

    await expect(
      resolveTenantContext(db, "user-ana", "org-brightline"),
    ).resolves.toEqual({
      orgId: "org-brightline",
      userId: "user-ana",
      role: "member",
      tier: "enterprise",
      databaseBindingName: "HYPERDRIVE_ENTERPRISE",
    });
  });

  it("fails closed in forTenant when orgId is empty or whitespace", async () => {
    const query = vi.fn();
    const client = { query } as unknown as Client;
    await expect(forTenant({ client, orgId: "" }, async () => "ok")).rejects.toThrow(/non-empty/i);
    await expect(forTenant({ client, orgId: "   " }, async () => "ok")).rejects.toThrow(/non-empty/i);
    expect(query).not.toHaveBeenCalled();
  });
});
