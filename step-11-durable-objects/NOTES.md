https://learn-mcp-step-11.ayangood49.workers.dev/mcp

# Step 11: Durable Objects — Notes

## Deployment & Resources
- **Worker:** `learn-mcp-step-11` (version `ca9a4750-c876-483a-b8c7-defdd2970001`)
- **MCP Endpoint:** `https://learn-mcp-step-11.ayangood49.workers.dev/mcp` (returns `401 Unauthorized` without an OAuth Bearer token)
- **D1 Auth DB:** `learn-mcp-step-11-auth` (migrations up to date)
- **Target Organization:** `ZBBjPp8lUOX6meHgtPr1eUOxDZ1j5EIh` (`Personal company`, role `admin`, tier `shared`, binding `HYPERDRIVE_SHARED`)
- **Neon Branch:** `step-11` (`br-hidden-rice-bnoe8nsx`, database `neondb`, role `stockroom_connector` via Hyperdrive `d097e3872501466ea2008f2f8d7d48e3`)
- **Durable Object:** `UserState` (binding `USER_STATE`, SQLite-backed, migration tag `v1`), named strictly from verified token claims as `org:<orgId>:user:<userId>`
- **Secrets:** Stored via Wrangler secrets / local `.dev.vars` (never committed or recorded here)

## Diagnosis & Resolution
- **Issue:** `list_top_customers` and `list_top_products` returned empty results.
- **Confirmed Cause:** No code, migration, RLS, or Hyperdrive bug. All 11 Neon migrations (`0001`–`0011`), `stockroom_connector` permissions (`rolbypassrls: false`), and forced RLS policies were healthy. Because Step 11 uses a fresh D1 auth database, the new org `ZBBjPp8lUOX6meHgtPr1eUOxDZ1j5EIh` had `0` rows across all Neon business tables.
- **Fix:** Updated local `.dev.vars` with real `step-11` branch credentials (removing placeholders) and ran `copy_demo_sales` exclusively into `ZBBjPp8lUOX6meHgtPr1eUOxDZ1j5EIh`. `demo-stockroom` was left untouched. No source code changes or redeployment were required.

## Verification Results

### Local (Real `createServer` + `InMemoryTransport` + Miniflare SQLite DO + Live Neon `stockroom_connector`)
- **Neon RLS fail-closed check:** PASS (`app.tenant_id = ''` returned `0` orders)
- **`copy_demo_sales` into `ZBBjPp8lUOX6meHgtPr1eUOxDZ1j5EIh`:** PASS (`8` categories, `12` customers, `11` products, `72` orders, `147` order items)
- **`demo-stockroom` unchanged:** PASS (before and after: `8` categories, `12` customers, `11` products, `72` orders, `147` order items)
- **`list_top_customers` (limit 5):** PASS (5 valid UUIDs; top: `Crescent Office Supply`, `5c14a8a4-73d1-48a5-b3d5-a743c2da21e0`)
- **`list_top_products` (limit 5):** PASS (5 valid UUIDs; top: `LED desk lamp`, `71ebdb52-a9f9-4875-8889-3ec1de910767`; #2: `Storage bin`, `ca8bd936-be03-4b7c-a8ea-83b8d0d1fd66`)
- **`add_to_draft` (qty 2, then qty 1) & `view_draft`:** PASS (both items and exact quantities stored in `UserState` DO)
- **`submit_draft`:** PASS (created order `DRAFT-c4063220-11ad-4240-915b-777a47944f5d`, `2026-12-28`, `lineCount: 2`, `unitsSold: 3`, `revenueCents: "6700"`)
- **`view_draft` after submit:** PASS (`draft: null`)
- **Wait 65s + sequential `clear_draft` rate-limit test:** PASS (waited `65.004s`; calls `1–20` succeeded; stopped at call `21` with `Write limit reached: at most 20 write-tool calls per user per minute. Try again after 2026-12-28T21:24:18.497Z UTC.`)
- **Target tenant final Neon counts:** `8` categories, `12` customers, `11` products, `73` orders, `149` order items (test order retained)
- **Focused Vitest suite:** PASS — 4/4 files, 21/21 tests (`tenant.test.ts`: 6, `company.test.ts`: 4, `tenancy/isolation.test.ts`: 9, `user-state.test.ts`: 2)

### Production
- **Unauthenticated `POST /mcp`:** PASS (`401 Unauthorized` — OAuth active)
- **Authenticated Claude / ChatGPT tests & screenshots (`claude.png`, `chatgpt.png`):** Pending manual client run and screenshot capture

## Known Notes
- Running `pg` directly inside `@cloudflare/vitest-plugin` fails locally due to CommonJS bundling (`Failed to require .../pg/lib/client`); Wrangler bundles it properly for production. Local E2E testing used a localhost-only `pg` transaction bridge solely for the test run.

## Reflection
- **What I learned:** Durable Objects (`UserState`) give strongly consistent per-user SQLite state for drafts and write rate limits (20 calls/60s), while Neon keeps business records isolated under forced RLS, and each step's fresh D1 org must be seeded explicitly via `copy_demo_sales`.
- **What was hard and how I got past it:** Empty listings looked like a server bug at first, and local `.dev.vars` had placeholder URLs while `@cloudflare/vitest-plugin` could not load `pg` directly; I inspected D1, Hyperdrive, and Neon branch `step-11` read-only to confirm the target org simply had zero rows, then verified the full draft and rate-limit lifecycle end to end with a local `pg` bridge and real Miniflare DOs.
- **What I will learn next on my own:** How to offload long-running bulk imports to Cloudflare Queues in Step 12 and how to make `submit_draft` idempotent against retries if the draft clear fails after the Neon order commits.
