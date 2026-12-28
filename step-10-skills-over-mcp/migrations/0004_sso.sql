CREATE TABLE "ssoProvider" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "issuer" TEXT NOT NULL,
  "oidcConfig" TEXT,
  "samlConfig" TEXT,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "providerId" TEXT NOT NULL UNIQUE,
  "organizationId" TEXT,
  "domain" TEXT NOT NULL,
  "domainVerified" INTEGER
);
