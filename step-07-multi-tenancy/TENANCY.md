# Step 07 tenancy decision

## Sources reviewed

- [Neon multitenancy guide](https://neon.com/docs/guides/multitenancy)
- [PostgreSQL row security policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [PostgreSQL schemas](https://www.postgresql.org/docs/current/ddl-schemas.html)
- [18.9 What is a tenant?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/)
- [18.10 Which company is this request for?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/)
- [18.12 What else carries the company?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/)
- [18.14 A company's life](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/)
- [18.13 and F9: prove and review sign-in isolation](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/proving-the-sign-in-keeps-companies-apart/)
- [19.7 Shared tables, schemas or databases](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/)
- [19.9 One company per transaction](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/)
- [19.11 Per-company rules and data life](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/)
- [19.12 Prove data isolation](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/)
- [F7: multi-tenant data checklist](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f7-the-multi-tenant-data-checklist)

## Comparison

| Dimension | Shared schema + row-level security (RLS) | Schema per tenant | Database per tenant |
| --- | --- | --- | --- |
| Isolation | Strong when every business table is forced RLS and the app role cannot bypass it. A forgotten filter still sees only the transaction's tenant; application bugs can still return misleading or missing data. | Isolation follows the connection's current schema. A wrong connection setting reads or writes the wrong tenant's catalog. Thousands of schemas also enlarge the database catalog. | The connection must open the correct tenant database. It gives the thickest practical data and operational wall and prevents cross-database queries without routing. |
| Cost | Lowest per additional tenant: one table set, one Neon database, one pool and one migration. | Usually not cheaper than dedicated databases: it still needs many table sets and complex search-path or schema routing. | Highest and has the most resources to manage. Neon scale-to-zero and independent compute help, but each tenant still has a database, migration history and backup/restore state. |
| Migrations | One migration plan runs against one database; every tenant moves together. | One migration plan must run once per schema, and version drift is easy to introduce. | A migration runner must discover every tenant database and apply the same numbered migrations everywhere; version tracking must be cataloged. |
| Noisy neighbours | One tenant can consume shared compute or make large shared tables slower. Enforce per-company and per-user limits and add indexes and operational monitoring. | Neighbours share the database and compute, so one tenant can still cause wider impact; many schemas add catalog and backup overhead. | Compute and capacity are independent, so a tenant's heavy workload is less likely to affect another tenant. Dedicated databases are easier to resize or suspend independently. |
| Backups | One shared backup/PITR window must be combined with tenant-scoped export and restoration procedures. Restoring one tenant can require replay or selective extraction. | Backup granularity is usually at database level rather than schema level; extracting or restoring one tenant is more complex. | Independent PITR and backups can be configured per tenant; restoration does not disturb the rest of the fleet. |
| Compliance | Suitable for most contracts, but the operator must prove RLS, role separation, transaction scoping and tenant-level exports/deletion. Regional placement applies to the whole shared database. | Stronger logical separation than shared tables but weaker operational separation than a database. It does not provide independent regional placement or per-tenant PITR in the same way. | Best fit for explicit regional, contractual, audit, independent-restore or customer-controlled-backup requirements. It supports distinct placements and settings when the Neon and application resources are provisioned accordingly. |

## Decision

Use **shared schema with forced row-level security for most companies**:

- Every business row carries `org_id`.
- Every connector database role is a non-`BYPASSRLS` role.
- Every business table has `USING` and `WITH CHECK` policies tied to `app.tenant_id`.
- Every read or write uses `BEGIN`, `set_config('app.tenant_id', $1, true)`, and `COMMIT` or `ROLLBACK`.
- Tenant IDs and every required tenant key are parameters, never concatenated SQL.
- Hyperdrive query caching is disabled for tenant data.
- Migrations, tests and operational scripts run one shared database plan.

Use a **dedicated Neon database for the enterprise tier**:

- An enterprise tenant's business data is not in the shared tenant tables.
- The tenant router chooses the dedicated database from a verified tenant context; MCP tools do not know or test the tier.
- The enterprise database uses the same schema and migrations as the shared database, but a dedicated non-`BYPASSRLS` connector role and isolated Hyperdrive configuration.
- Provisioning, migration state, backup/PITR, regional placement and connection limits are recorded in a tenant catalog.
- A separate Neon project or isolated database is justified only by the contract or compliance reason, because it has higher provisioning and migration cost.

The schema-per-tenant option is not the default. It adds routing, catalog and migration complexity without independent Neon compute or the independent restore/compliance boundary of a dedicated database.

## Tenant context

Resolve one context at the start of every MCP or browser-backed request:

```text
{
  orgId,
  userId,
  role,
  tier
}
```

- `orgId` comes only from the verified OAuth token's `org_id` claim, not a header, tool input or model text.
- `userId` comes from the verified token's `sub` claim.
- `role` is re-read from the membership table on every request.
- `tier` is read from a tenant catalog and determines routing only, never tool behavior.
- If the user is not a current member, return 403.
- If the role is insufficient for an action, return 403.
- Refreshed or replayed requests must use the same org/person context and must not switch companies.

No tool, resource or prompt input may accept `orgId`, `org_id` or `userId`.

## Current company-data inventory

### OAuth and tenant resolution

- `src/index.ts`
  - Validates MCP Origin, verifies the Better Auth access token and reads `claims.sub` and `claims[ORG_CLAIM]`.
  - Calls `resolveTenantContext(...)` before creating the MCP server. The request context includes `{ orgId, userId, role, tier, databaseBindingName }`; membership and the current role are re-read for every request.
  - The browser invitation-acceptance route requires a same-origin signed-in session and a verified email that matches the pending invitation before delegating acceptance to Better Auth's organization plugin.
- `src/auth.ts`
  - Better Auth creates and resolves organization memberships and places `org_id` in MCP access-token claims.
  - Browser sign-in chooses a company and stores the selected organization as the grant reference.

### MCP tools

All current tools are registered in `src/server.ts` and receive the resolved tenant context. The database runner routes to a shared or dedicated Hyperdrive binding without exposing the tier to tool logic.

| Surface | Current company access | Required tenant context |
| --- | --- | --- |
| `get_sales_summary` | Neon sales totals in `ctx.orgId` transaction | Context org/user/role/tier; route through shared or dedicated database |
| `list_orders` | Neon order list in `ctx.orgId` transaction | Context org/user/role/tier; tenant parameters and RLS |
| `list_top_customers` | Neon customer aggregates in `ctx.orgId` transaction | Context org/user/role/tier |
| `list_top_products` | Neon product aggregates in `ctx.orgId` transaction | Context org/user/role/tier |
| `describe_schema` | Database metadata; must never expose tenant rows | Org context for audit; no company data should be returned |
| `answer_business_question` | Fixed, parameterized, company-scoped Neon queries | Context org/user/role/tier |
| `compare_designs` | Flat and normalized company-scoped sales data | Context org/user/role/tier |
| `create_order` | Transactional write for customers/products in `ctx.orgId` | Admin/member authorization rule; context org/user/tier |
| `copy_demo_sales` | Admin-only seed write in `ctx.orgId` | Uses current D1 role from the request context |
| `list_company_members` | D1 member and user rows for `ctx.orgId` | Admin-only; SQL binds the organization ID |
| `list_my_companies` | Better Auth membership and organization records for `ctx.userId` | No company selector input; it instructs the user to reconnect to switch |
| `get_company_settings` | Neon settings under the transaction's RLS context, optionally cached in KV | Uses `tenantKey(ctx, "settings")`; membership is checked before cache access |
| `update_company_settings` | Tenant-scoped Neon upsert followed by deletion of that tenant's KV entry | Admin-only; cache-clear failures are surfaced because the database update may already have committed |
| `invite_member` | Better Auth organization invitation row, created through its D1 adapter | Admin-only; creates a seven-day member invitation and returns an acceptance URL; sends no email |
| `remove_member` | Better Auth membership row, deleted through its D1 adapter | Admin-only; filters by the current `ctx.orgId` and target email's user ID; denies removing the last admin |

No tool accepts `org_id` or `user_id`. Membership determines which company the call may touch; the current role determines what the caller may do.

### Neon business data

- `src/database.ts`
  - Opens the Hyperdrive client named by the validated tenant context and wraps operations in a transaction with `set_config(..., true)`.
  - Tools are tier-agnostic; the router is the only layer that resolves the shared or dedicated binding.
- `src/sales.ts`
  - Runs sales queries and writes. It must keep `org_id` in every query parameter and key, and must not accept a company ID from a tool input.
- `scripts/migrate.mjs`
  - Applies migrations to one database URL.
  - Must discover shared and dedicated tenant databases and apply the same numbered migrations to each, with schema-version and failure tracking.
- `scripts/test-postgres.mjs`, `test/postgres.integration.test.ts`
  - Create and test tenant fixtures.
  - Extend to both shared and dedicated databases and verify identical migration state and isolation.

### D1 sign-in and organization data

- Better Auth tables in D1 hold users, sessions, organizations and memberships.
- `src/server.ts`'s `list_company_members` reads D1 organization members.
- Browser-only organization operations in `src/pages.ts` use Better Auth organization APIs. MCP membership tools use the Better Auth adapter because organization endpoints require a signed-in browser session.
- Membership and role are authoritative for authorization on every request. Removing or demoting a member must take effect on the next MCP call.
- The server sends no invitation email. An admin must share the generated seven-day invitation link. Acceptance requires a browser session and a verified sign-in email equal to the invitation email.

### Company OIDC SSO

- `@better-auth/sso` loads when `SSO_TRUSTED_IDP_ORIGINS` contains at least one approved origin; an empty allowlist leaves SSO unavailable. Organization provisioning assigns `member`, and DNS domain verification is enabled. An OIDC sign-in through a provider linked to an organization creates that user's membership there; it does not grant admin based on an IdP claim.
- `/company-sso` lets a signed-in organization admin register an OIDC provider. The Worker derives the organization from the browser session's active organization, rechecks its current role in D1, and passes that organization ID to Better Auth. A submitted `organizationId` is rejected; the browser cannot choose another tenant through the registration body.
- `SSO_TRUSTED_IDP_ORIGINS` is an operator-maintained HTTPS origin allowlist for the issuer and any separate discovery, token or JWKS origins. Provider registration fails if the issuer is not approved or discovery returns an unapproved endpoint. The administrator must register Better Auth's callback URI at the IdP, publish the displayed DNS TXT proof, and verify the domain before staff can sign in.
- The login page starts OIDC sign-in by company email domain and returns to the MCP OAuth flow. SSO proves the person's identity; the existing MCP OAuth flow still issues this server's access token with one `org_id`.
- Step 04 builds the MCP OAuth authorization server, users, organizations and roles, and its README presents SSO as an optional extension; its current auth code does not enable `@better-auth/sso`. Step 07 adds the actual OIDC plugin configuration, organization-linked provider registration, verified-domain gate and automatic member provisioning.
- If an SSO user belongs to multiple companies, Better Auth adds them to the linked organization as a member, then the existing post-login flow asks them to choose which company the MCP connection represents. The token stays bound to that one company; changing companies requires reconnecting and choosing again.

### MCP resources

No MCP resources or prompts are currently registered in `src/server.ts`, and no `ui://` or `resource://` handler is present in the current code.

Before adding one, its handler must receive the same tenant context as tools and seal any page or resource handle with `orgId`, `userId` and a version. A guessed resource URI for another company must return not found or 403 without confirming the other tenant's existence.

### MCP prompts

No MCP prompts are currently registered.

Before adding one, prompt handlers must receive the same tenant context and must not accept company or user IDs. Prompt output must be tenant-specific and must not reuse a shared cache entry unless its cache key includes the company and caller.

### Workers KV

- `get_company_settings` caches the validated settings object for up to 60 seconds under `tenantKey(ctx, "settings")`.
- `update_company_settings` writes through the tenant-scoped Neon transaction and deletes that exact KV key. The KV binding is `TENANT_SETTINGS`, backed by Cloudflare KV namespace `learn-mcp-step-07` (`cf9036d09e2c46fbb89b463606e3a0dd`).

KV values are never an authorization decision and never replace membership/role checks. A failed cache delete is reported even though the settings write may already have committed; check the current settings before retrying.

Suggested future keys:

```text
org:<orgId>:settings
org:<orgId>:limits
```

Do not use unscoped keys such as `settings` or `limits`.

### Logs

- `src/server.ts` currently writes only an error log for a sales database operation.
- `src/database.ts` currently writes connection and rollback errors.
- There are no structured tenant fields yet.

Every later tool call, including 403 refusals, must emit a log line containing `orgId`, `userId`, app name, tool or operation, outcome and duration. It must omit tokens, inputs and returned business results. Calls refused before identity resolution have no trusted tenant or user context and should not invent one.

Database, cache, queue, Workflow, task and event identifiers must also carry the tenant envelope and never expose a tenant's data in shared operational fields.

## Tenant routing plan

The D1 `tenants` registry has an entry for each company:

```text
org_id
tier = shared | enterprise
database_binding_name
schema_version
region or compliance metadata
```

For each request:

1. Verify the token and read `orgId` and `userId`.
2. Re-read current membership and role from D1.
3. Resolve `tier` and routing metadata from the catalog.
4. For a shared tier, use the shared Hyperdrive binding and begin a tenant-scoped transaction.
5. For an enterprise tier, use that tenant's dedicated Hyperdrive binding and begin the same tenant-scoped transaction.
6. Pass the context to tools, resources and prompts.
7. Apply the action with no tenant or user ID taken from the input.

Tools must remain database-tier agnostic. Routing is a data-layer responsibility.

## Life-cycle plan

### Onboarding

- Create the company and first owner through controlled Better Auth organization operations.
- Set `tier`, routing metadata and initial per-company settings.
- Load one tenant's data in one transaction with its tenant set.
- Apply migrations and run the cross-tenant suite before first production use.

### Changes

- Company admins invite or remove members and change roles through Better Auth.
- D1 membership and role changes take effect on the next MCP request.
- Existing access tokens may remain valid briefly; the server rechecks membership immediately and therefore closes the gap between a stored role and a live request.
- Enterprise database settings and migrations change through the tenant catalog and migration runner.

### Export

- Export every table for one tenant with the tenant set and with the reader role.
- Verify that the export contains no other tenant's IDs or rows.

### Offboarding

- Stop new tokens for the company.
- Delete refresh tokens and consent records.
- Wait for access tokens to expire.
- Remove or archive tenant-scoped data according to its contract.
- Export as required, delete every row in the appropriate shared or dedicated database, and prove the tenant has zero rows.

## Cross-tenant test plan

Keep the suite under `test/tenancy/` and make it fail on a planted bug. It must test at least:

- Guessed order IDs from a second company.
- Guessed resource URIs and replayed page handles.
- Prompt output or prompt parameters that attempt another company.
- KV keys that are scoped and unscoped.
- A SQL query with its tenant `WHERE` clause removed.
- Tenant settings and organization members from another company.
- A tool input that tries to name another `orgId`.
- Switching a member to a company they do not belong to.
- Removed and demoted users' live tokens.
- Shared and enterprise databases with the same suite.
- Parallel requests from two companies across the shared pool.
- RLS enforcement with no tenant setting.
- Dedicated routing that sends the wrong company to the wrong database.

A test that passes only the happy path is not proof. Plant temporary bugs on throwaway branches or in test-only branches and confirm that the suite detects them.

## Isolation test results

- On 2026-12-22, `npm run typecheck`, `npm run db:verify`, `npm run test:mcp-live` (2/2), and `npm test` (5 test files, 30/30 tests) all passed, including the `test/tenancy/` cross-tenant matrix for shared-tier company Alpha and dedicated-tier company Beta.
- Both Neon databases were migrated through `0008_company_settings.sql` using `scripts/migrate-all.mjs`:
  - Shared (`neondb` on branch `step-07-multi-tenancy`): `stockroom_connector` (`rolbypassrls: false`, `rolsuper: false`, not a member of `neon_superuser`), forced RLS on all 6 business tables (`categories`, `company_settings`, `customers`, `order_items`, `orders`, `products`).
  - Enterprise (`stockroom_step07` on project `learn-mcp-step-07-enterprise`): identical `stockroom_connector` privileges and forced RLS on all 6 business tables.
- Both Cloudflare Hyperdrive configs use direct (non-pooler) Neon hosts, `stockroom_connector`, and `caching: { disabled: true }`:
  - `HYPERDRIVE_SHARED` (`618c3f86deed4c1587d826e56a6bb5c5`) → `neondb`
  - `HYPERDRIVE_ENTERPRISE` (`1ff4cb0adbff483090b284806212ccc5`) → `stockroom_step07`
- On 2026-12-22, a 38-check live end-to-end suite against `https://learn-mcp-step-07.ayangood49.workers.dev` passed **38/38** (then cleaned up all smoke-test data from D1, Neon, and KV):
  - Discovery (`/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server/api/auth`), unauthenticated `401`, foreign `Origin` `403`, `/api/auth/token` `404`, and `X-Frame-Options: DENY` on all browser pages.
  - `inspect_tenant_database` proved live routing: shared tenant → `neondb` / `HYPERDRIVE_SHARED` / `tier: "shared"`, enterprise tenant → `stockroom_step07` / `HYPERDRIVE_ENTERPRISE` / `tier: "enterprise"`, both as `stockroom_connector` with matching transaction `tenantId`.
  - All sales read/write tools (`copy_demo_sales`, `get_sales_summary`, `list_orders`, `list_top_customers`, `list_top_products`, `describe_schema`, `answer_business_question`, `compare_designs`, `create_order`) succeeded against both databases.
  - Cross-tenant attempts (`org_id` argument, foreign cursor, foreign customer/product in `create_order`) were denied.
  - Company settings cached under `org:<orgId>:settings` (miss → Neon, hit → KV cache), cleared on admin update, and isolated between companies (`alpha=EUR`, `beta=USD`).
  - `invite_member`, unverified email rejection (`403`), verified email acceptance (`200`), deployed `/select-company` picker, `list_my_companies` (2 companies), member `403 Forbidden` on admin tools, and immediate `403` on the next call after `remove_member` all passed.
  - Unfiltered `SELECT` (no `WHERE` clause) directly against both Neon databases as `stockroom_connector` returned `0` rows without `app.tenant_id` and only the active tenant's rows inside `BEGIN` / `set_config('app.tenant_id', $1, true)` / `COMMIT`.
- Local PostgreSQL (`npm run test:postgres`) was not run because PostgreSQL/Docker is not installed in this environment; real Neon RLS checks above exercised both databases directly.

## Explicit limits

- Invitation acceptance is deliberately limited to a signed-in browser user whose verified email matches the invitation. Because this server sends no email, the inviter must deliver the link through their own trusted channel.
- Optional per-company OIDC SSO (`@better-auth/sso`) is wired in code and disabled by default while `SSO_TRUSTED_IDP_ORIGINS` is empty; set approved HTTPS origins to enable it.
- The Neon guide recommends project-per-user in Neon for strongest isolation. This bootcamp uses shared RLS for normal tenants and a dedicated Neon database for enterprise tenants, with each enterprise choice documented rather than provisioning a database for every small customer.
- Local PostgreSQL integration suite (`npm run test:postgres`) requires a local Postgres instance; verification here ran against the live Step 07 Neon databases instead.
