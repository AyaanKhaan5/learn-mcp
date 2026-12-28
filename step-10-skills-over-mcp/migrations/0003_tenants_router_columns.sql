ALTER TABLE "tenant" RENAME TO "tenants";
ALTER TABLE "tenants" RENAME COLUMN "orgId" TO "org_id";
ALTER TABLE "tenants" RENAME COLUMN "databaseBindingName" TO "database_binding_name";
ALTER TABLE "tenants" RENAME COLUMN "createdAt" TO "created_at";
ALTER TABLE "tenants" RENAME COLUMN "updatedAt" TO "updated_at";
