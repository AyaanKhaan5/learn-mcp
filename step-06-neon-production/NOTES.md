# Step 06 notes

## Live MCP endpoint

https://learn-mcp-step-06.ayangood49.workers.dev/mcp

The endpoint requires OAuth sign-in; an unauthenticated request is expected to return `401`.

## Client screenshots

- [Claude MCP test](claude.png): connection and tool check; the connected company had no sales data, so order creation was not attempted there.
- [ChatGPT MCP test report](chatgpt.png): successful MCP tests, including customer summary and order creation.
- [Claude MCP setup](step_06_Claude_MCP_Setup.PNG)
- [ChatGPT MCP setup](step_06_Chatgpt_MCP_Setup.PNG)
- [Additional ChatGPT test conversation](Chatgpt_Chat.PNG)

## Tenant isolation checks

`forTenant` starts a transaction, sets `app.tenant_id` from the verified company context with a parameterized `set_config`, runs the operation, and commits or rolls it back. The migration forces row-level security on all five business tables and gives every role the same `USING` and `WITH CHECK` policy. With no tenant setting, the comparison is not true, so reads return no rows and writes are rejected.

The PostgreSQL integration suite uses a disposable database, a non-superuser migration role, a separate non-BYPASSRLS table owner, and a connector-role URL for tool tests:

- The cross-company write test tries an insert into every business table while acting as Alpha. Temporarily changing a policy to `WITH CHECK (true)` would let a Beta row through; that makes the write test fail instead of receiving the expected `42501`.
- The company data matrix runs every Neon-backed tool as the connector role and checks for Alpha's data. Temporarily running a tool query outside `forTenant` leaves its transaction without a tenant setting, so forced RLS hides the rows and the matrix's non-empty result assertions fail.
- The matrix alone cannot prove that each SQL statement includes an explicit `org_id` predicate. If a query omits that predicate, RLS still hides Beta's rows from the connector, so the matrix can continue to pass.
- The RLS-bypass query audit runs those same handlers with a local test-database admin URL. It compares exact Alpha-only results and checks the demo-copy counts. With RLS bypassed, a missing `org_id` predicate can expose Beta's rows and fail those assertions. This admin URL is used only by the disposable integration test, never by the Worker.
- `list_company_members` reads the auth database, not Neon business tables, so it is outside the Neon RLS matrix.

PostgreSQL grants do not let an ordinary connector role truncate tables, and the migration adds a `BEFORE TRUNCATE` guard for the table owner. PostgreSQL gives an owner inherent DDL powers, so the owner could remove that trigger; use the owner only for migrations and keep the Worker on `stockroom_connector`.

## Hyperdrive, pooling, and tenant context

Hyperdrive pools Worker-side database connections to reduce connection setup overhead and the number of direct connections Neon must serve. With transaction pooling, a backend connection is not reserved for a Worker request between transactions. Do not rely on session variables: `forTenant` sets the company with transaction-local `set_config` after `BEGIN`, and every business query stays inside that transaction.

Production traffic uses the production branch through Hyperdrive; local development and migrations use the separate development branch and the owner connection. Query caching is disabled because a cache that does not vary by the transaction's company setting could return one company's result to another company.

The migration creates `stockroom_connector` without embedding a password in SQL. Before creating Hyperdrive, set its password on the production branch while connected as the owner (for example, with `\password stockroom_connector` in `psql`). The Cloudflare `cf hyperdrive create` command accepts the origin details and password separately; after it returns an ID, disable caching with `cf hyperdrive edit <ID> --caching-disabled true`. The local `docs/cloudflare-cli-with-your-agent.md` reference mentioned in the setup instructions is not present in this checkout, so check the current `cf` CLI documentation before running account-changing commands.
