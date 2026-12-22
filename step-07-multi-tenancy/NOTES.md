# Step 07 notes

## Live MCP endpoint

https://learn-mcp-step-07.ayangood49.workers.dev/mcp

The endpoint requires OAuth sign-in; an unauthenticated request is expected to return `401`.

## Overview

- Deployed as a Cloudflare Worker (`learn-mcp-step-07`) with separate auth storage (D1), per-company settings cache (Workers KV), and two Hyperdrive bindings (shared and enterprise) with query caching disabled.
- Both the shared and dedicated enterprise Neon databases run the same numbered migrations (`0001`–`0008`), use a non-`BYPASSRLS` connector role, and enforce row-level security on every business table.
- One tenant context (`{ orgId, userId, role, tier }`) is resolved from the verified OAuth token on every request, and membership/role are re-checked against D1 on each call so removals and demotions take effect immediately.
- No secrets, tokens, connection strings, or resource IDs are recorded in this file.

## Test results (2026-12-22)

- `npm run typecheck` — passed
- `npm run db:verify` — passed (non-`BYPASSRLS` connector role verified)
- `npm run test:mcp-live` — passed (2/2)
- `npm test` — passed (5 test files, 30/30 tests, including `test/tenancy/isolation.test.ts`)
- Live end-to-end verification against the deployed `/mcp` endpoint — **38/38 passed** (temporary smoke-test records cleaned up afterward):
  - OAuth discovery metadata, unauthenticated `401`, foreign `Origin` `403`, disabled `/api/auth/token` `404`, and `X-Frame-Options: DENY` on all browser pages
  - `inspect_tenant_database` confirmed shared tenants route to the shared database/binding (`tier: "shared"`) and enterprise tenants route to the dedicated database/binding (`tier: "enterprise"`)
  - Sales read/write tools (`copy_demo_sales`, `get_sales_summary`, `list_orders`, `list_top_customers`, `list_top_products`, `describe_schema`, `answer_business_question`, `compare_designs`, `create_order`) passed on both tiers
  - Cross-tenant attempts (foreign `org_id` argument, foreign cursor, foreign customer/product in `create_order`) were denied
  - Company settings cached under `org:<orgId>:settings`, cleared on admin update, and isolated between companies
  - Invitation flow (unverified email `403`, verified email accepted `200`), deployed `/select-company` picker, `list_my_companies`, member `403 Forbidden` on admin tools, and immediate `403` on the next request after `remove_member`
  - Unfiltered `SELECT` (no `WHERE` clause) directly on both Neon databases returned `0` rows without `app.tenant_id` and only the active tenant's rows inside a tenant-scoped transaction
- `npm run test:postgres` was not run because PostgreSQL/Docker is not installed locally; database-level RLS was verified directly against both Neon databases instead.

## Client screenshots

- `claude.png` — _(add after testing in Claude)_
- `chatgpt.png` — _(add after testing in ChatGPT)_

## Prompts to test in Claude and ChatGPT

Connect two users in different companies (and optionally one user who belongs to two companies) to `https://learn-mcp-step-07.ayangood49.workers.dev/mcp`, then try:

1. Call `inspect_tenant_database` as each company's admin and compare `databaseName`, `databaseUser`, `tenantId`, `databaseBindingName`, and `tier`.
2. Call `copy_demo_sales` (admin) and `list_orders` in each company.
3. Call `update_company_settings` as a member (refused with `403 Forbidden`) and as an admin (succeeds and clears the KV cache).
4. Reconnect with a user who belongs to two companies and choose the other company on `/select-company`; confirm `list_my_companies` shows the new `current` company.
5. Ask for the other company's order or customer ID (refused without revealing it).

## Reflection

- **What I learned:** _(fill in your own words before tagging `step-07-done`)_
- **What was hard and how I got past it:** _(fill in your own words)_
- **What I will learn next on my own:** _(fill in your own words)_
