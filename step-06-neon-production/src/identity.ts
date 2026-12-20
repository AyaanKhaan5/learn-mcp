export type Role = "admin" | "member";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
}

/** Reads the CURRENT role from D1, so removals and demotions apply on the next call. */
export async function resolveIdentity(db: D1Database, userId: string, orgId: string): Promise<Identity | null> {
  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  const roles = row.role.split(",");
  return { userId, orgId, role: roles.includes("admin") || roles.includes("owner") ? "admin" : "member" };
}
