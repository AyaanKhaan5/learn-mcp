create table "tenant" (
  "orgId" text not null primary key,
  "tier" text not null check ("tier" in ('shared', 'enterprise')),
  "databaseBindingName" text,
  "createdAt" date not null,
  "updatedAt" date not null
);
