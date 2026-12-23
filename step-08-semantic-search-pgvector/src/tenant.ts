export type TenantTier = "shared" | "enterprise";
export type Role = "admin" | "member";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: Role;
  tier: TenantTier;
  databaseBindingName: string;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export async function resolveTenantContext(
  db: D1Database,
  userId: string,
  orgId: string,
): Promise<TenantContext | null> {
  const member = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) return null;

  let tenant = await db
    .prepare('SELECT "tier", "database_binding_name" FROM "tenants" WHERE "org_id" = ?1')
    .bind(orgId)
    .first<{ tier: string; database_binding_name: string }>();
  if (!tenant) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO "tenants" ("org_id", "tier", "database_binding_name", "created_at", "updated_at")
         VALUES (?1, 'shared', 'HYPERDRIVE_SHARED', datetime('now'), datetime('now'))`,
      )
      .bind(orgId)
      .run();
    tenant = await db
      .prepare('SELECT "tier", "database_binding_name" FROM "tenants" WHERE "org_id" = ?1')
      .bind(orgId)
      .first<{ tier: string; database_binding_name: string }>();
  }
  if (!tenant) throw new Error(`Tenant registry entry is missing for ${orgId}`);
  if (tenant.tier !== "shared" && tenant.tier !== "enterprise") {
    throw new Error(`Tenant registry has an unsupported tier for ${orgId}`);
  }
  if (!tenant.database_binding_name.trim()) {
    throw new Error(`Tenant registry has no database binding for ${orgId}`);
  }

  const roles = member.role.split(",").map((role) => role.trim());
  return {
    orgId,
    userId,
    role: roles.includes("admin") || roles.includes("owner") ? "admin" : "member",
    tier: tenant.tier,
    databaseBindingName: tenant.database_binding_name,
  };
}

export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return ["org", ctx.orgId, ...parts].join(":");
}

export function tenantObjectName(ctx: TenantContext, ...parts: string[]): string {
  return ["org", ctx.orgId, "user", ctx.userId, ...parts].join(":");
}

export function tenantEnvelope(ctx: TenantContext, requestId: string): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}
