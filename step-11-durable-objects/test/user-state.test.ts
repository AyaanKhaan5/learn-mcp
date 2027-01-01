import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName, type TenantContext } from "../src/tenant";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("UserState draft expiry", () => {
  it("persists draft state while idle and deletes it when its alarm runs", async () => {
    const tenant: TenantContext = {
      orgId: "org-user-state-expiry-test",
      userId: `user-${crypto.randomUUID()}`,
      role: "member",
      tier: "shared",
      databaseBindingName: "HYPERDRIVE_SHARED",
    };
    const stub = env.USER_STATE.getByName(tenantObjectName(tenant));
    const customerId = "00000000-0000-4000-8000-000000000011";
    const productId = "00000000-0000-4000-8000-000000000012";

    const draft = await stub.addDraftItems(customerId, [{ productId, quantity: 1 }]);
    expect(draft.expiresAt - draft.updatedAt).toBe(DAY_MS);
    await expect(
      runInDurableObject(stub, (_instance, state) => state.storage.getAlarm()),
    ).resolves.toBe(draft.expiresAt);

    await evictDurableObject(stub);
    await expect(stub.getDraftOrder()).resolves.toMatchObject({ customerId });

    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE draft_order SET expires_at = ?1 WHERE id = 1",
        Date.now() - 1,
      );
      await state.storage.setAlarm(Date.now() - 1);
    });
    await expect(runDurableObjectAlarm(stub)).resolves.toBe(true);
    await expect(stub.getDraftOrder()).resolves.toBeNull();
    await expect(
      runInDurableObject(stub, (_instance, state) => state.storage.getAlarm()),
    ).resolves.toBeNull();
  });
});

describe("UserState concurrent rate limits", () => {
  it("admits exactly 20 of 32 truly simultaneous write checks", async () => {
    const tenant: TenantContext = {
      orgId: "org-user-state-rate-test",
      userId: `user-${crypto.randomUUID()}`,
      role: "member",
      tier: "shared",
      databaseBindingName: "HYPERDRIVE_SHARED",
    };
    const stub = env.USER_STATE.getByName(tenantObjectName(tenant));

    const results = await Promise.all(
      Array.from({ length: 32 }, () => stub.consumeRateLimit(20, 60_000)),
    );

    expect(results.filter(({ allowed }) => allowed)).toHaveLength(20);
    expect(results.filter(({ allowed }) => !allowed)).toHaveLength(12);
    expect(results.map(({ count }) => count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 32 }, (_, index) => index + 1),
    );
    expect(new Set(results.map(({ resetAt }) => resetAt)).size).toBe(1);
  });
});
