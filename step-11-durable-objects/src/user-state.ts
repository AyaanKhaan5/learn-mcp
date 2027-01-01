import { DurableObject } from "cloudflare:workers";
import * as z from "zod";
import { tenantObjectName, type TenantContext } from "./tenant";

const DraftOrderLineSchema = z.object({
  productId: z.uuid(),
  quantity: z.number().int().min(1).max(10_000),
}).strict();

export const DraftOrderSchema = z.object({
  customerId: z.uuid(),
  items: z.array(DraftOrderLineSchema).min(1).max(50),
  updatedAt: z.number().finite().nonnegative(),
  expiresAt: z.number().finite().nonnegative(),
}).strict();

export type DraftOrder = z.infer<typeof DraftOrderSchema>;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  resetAt: number;
  limit: number;
}

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_order (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          customer_id TEXT NOT NULL,
          items_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS rate_limit (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          count INTEGER NOT NULL,
          window_started_at INTEGER NOT NULL,
          reset_at INTEGER NOT NULL
        );
      `);
      const draftColumns = ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(draft_order)")
        .toArray();
      if (!draftColumns.some((column) => column.name === "expires_at")) {
        ctx.storage.sql.exec(
          "ALTER TABLE draft_order ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0",
        );
      }
      ctx.storage.sql.exec(
        "UPDATE draft_order SET expires_at = updated_at + ?1 WHERE expires_at = 0",
        DRAFT_TTL_MS,
      );
    });
  }

  async getDraftOrder(): Promise<DraftOrder | null> {
    const row = this.ctx.storage.sql
      .exec<{ customer_id: string; items_json: string; updated_at: number; expires_at: number }>(
        "SELECT customer_id, items_json, updated_at, expires_at FROM draft_order WHERE id = 1",
      )
      .toArray()[0];

    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      this.ctx.storage.sql.exec("DELETE FROM draft_order WHERE id = 1");
      await this.scheduleNextAlarm();
      return null;
    }

    return DraftOrderSchema.parse({
      customerId: row.customer_id,
      items: JSON.parse(row.items_json),
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    });
  }

  async addDraftItems(
    customerId: string,
    items: Array<{ productId: string; quantity: number }>,
  ): Promise<DraftOrder> {
    const parsedCustomerId = z.uuid().safeParse(customerId);
    if (!parsedCustomerId.success) {
      throw new Error("The draft customer ID must be a UUID.");
    }

    const parsedItems = z.array(DraftOrderLineSchema).min(1).max(50).safeParse(items);
    if (!parsedItems.success) {
      throw new Error("Draft items must contain 1 to 50 valid product lines.");
    }

    const current = await this.getDraftOrder();
    if (current && current.customerId !== parsedCustomerId.data) {
      throw new Error("Clear the current draft before changing its customer.");
    }

    const combined = new Map(
      (current?.items ?? []).map((item) => [item.productId, item.quantity]),
    );
    for (const item of parsedItems.data) {
      const quantity = (combined.get(item.productId) ?? 0) + item.quantity;
      if (quantity > 10_000) {
        throw new Error(`The combined quantity for product ${item.productId} exceeds 10,000.`);
      }
      combined.set(item.productId, quantity);
    }
    if (combined.size > 50) {
      throw new Error("A draft order cannot contain more than 50 distinct products.");
    }

    const now = Date.now();
    const draft = DraftOrderSchema.parse({
      customerId: parsedCustomerId.data,
      items: [...combined].map(([productId, quantity]) => ({ productId, quantity })),
      updatedAt: now,
      expiresAt: now + DRAFT_TTL_MS,
    });
    this.storeDraftOrder(draft);
    await this.scheduleNextAlarm();
    return draft;
  }

  private storeDraftOrder(draft: DraftOrder): void {
    const parsed = DraftOrderSchema.parse(draft);

    this.ctx.storage.sql.exec(
      `INSERT INTO draft_order (id, customer_id, items_json, updated_at, expires_at)
       VALUES (1, ?1, ?2, ?3, ?4)
       ON CONFLICT(id) DO UPDATE SET
         customer_id = excluded.customer_id,
         items_json = excluded.items_json,
         updated_at = excluded.updated_at,
         expires_at = excluded.expires_at`,
      parsed.customerId,
      JSON.stringify(parsed.items),
      parsed.updatedAt,
      parsed.expiresAt,
    );
  }

  async clearDraftOrder(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM draft_order WHERE id = 1");
    await this.scheduleNextAlarm();
  }

  private async scheduleNextAlarm(): Promise<void> {
    const draftExpiry = this.ctx.storage.sql
      .exec<{ expires_at: number }>("SELECT expires_at FROM draft_order WHERE id = 1")
      .toArray()[0]?.expires_at;
    const rateLimitReset = this.ctx.storage.sql
      .exec<{ reset_at: number }>("SELECT reset_at FROM rate_limit WHERE id = 1")
      .toArray()[0]?.reset_at;
    const deadlines = [draftExpiry, rateLimitReset].filter(
      (deadline): deadline is number => deadline !== undefined,
    );

    if (deadlines.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  async consumeRateLimit(limit: number, windowMs: number): Promise<RateLimitResult> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000) {
      throw new Error("Rate limit must be an integer from 1 to 100000.");
    }
    if (!Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 86400000) {
      throw new Error("Rate-limit window must be between 1 second and 24 hours.");
    }

    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<{ count: number; window_started_at: number; reset_at: number }>(
        "SELECT count, window_started_at, reset_at FROM rate_limit WHERE id = 1",
      )
      .toArray()[0];

    let count: number;
    let resetAt: number;
    if (!row || row.reset_at <= now) {
      count = 1;
      resetAt = now + windowMs;
      this.ctx.storage.sql.exec(
        `INSERT INTO rate_limit (id, count, window_started_at, reset_at)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET
           count = excluded.count,
           window_started_at = excluded.window_started_at,
           reset_at = excluded.reset_at`,
        count,
        now,
        resetAt,
      );
    } else {
      count = row.count + 1;
      resetAt = row.reset_at;
      this.ctx.storage.sql.exec(
        "UPDATE rate_limit SET count = ?1 WHERE id = 1",
        count,
      );
    }

    await this.scheduleNextAlarm();
    return {
      allowed: count <= limit,
      count,
      resetAt,
      limit,
    };
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM draft_order WHERE expires_at <= ?1", now);
    this.ctx.storage.sql.exec("DELETE FROM rate_limit WHERE reset_at <= ?1", now);
    await this.scheduleNextAlarm();
  }
}

export function getSignedInUserState(
  env: Env,
  tenant: TenantContext,
): DurableObjectStub<UserState> {
  return env.USER_STATE.getByName(tenantObjectName(tenant));
}
