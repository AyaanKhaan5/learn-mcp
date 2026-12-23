# Step 08 notes

## Live MCP endpoint

https://learn-mcp-step-08.ayangood49.workers.dev/mcp

The endpoint requires OAuth sign-in; an unauthenticated request is expected to return `401`.

## Overview

- Extends the Step 07 multi-tenant sales server (`learn-mcp-step-08`, MCP server version `0.8.0`) with semantic search powered by **pgvector** (`0.8.7`) in Neon Postgres under the same forced row-level security (`app.tenant_id` set per transaction with `set_config(..., $1, true)` by the non-`BYPASSRLS` `stockroom_connector` role).
- Embeddings use **`@cf/baai/bge-m3`** (1,024 dimensions) through the Worker's `AI` binding (no external API key needed at runtime), with a deterministic hash-based test embedder (`EMBEDDINGS_MODE=test`) for unit tests and CI.
- Migrations `0001`–`0010` are applied to both the shared and dedicated enterprise Neon `step-08` branches, including `policy_documents`, `policy_passages`, `products.description`, `products.description_embedding`, forced RLS policies, and HNSW cosine-distance indexes (`m = 16, ef_construction = 64`).
- `copy_demo_sales` now copies `description` and `description_embedding` alongside the other product columns, so new companies immediately get searchable product descriptions.
- `search_sales_policy` returns up to three cited passages (`document`, `line`, `similarity`) or abstains (`abstained: true`, `passages: []`) below the threshold.
- `find_products` uses hybrid retrieval (cosine vector search + Postgres full-text search merged with reciprocal rank fusion), because exact SKU queries improved from **1/3** (vector only) to **3/3** (hybrid) in `npm run eval:product-codes`.
- `add_policy_document` is admin-only, splits numbered rules into one passage per rule, embeds them through the `AI` binding, rejects documents over 32,000 characters / 100 rules / 2,000 characters per rule, and atomically replaces the company's previous version in one transaction.
- No secrets, tokens, connection strings, or resource IDs are recorded in this file.

## Retrieval evaluation & threshold

Fixed question set: `evals/retrieval.json` (12 questions across 2 companies: 10 answerable, 2 off-topic abstentions).

| Mode | Threshold | Found in top 3 | Correct abstentions | Score range |
| --- | --- | --- | --- | --- |
| Real `@cf/baai/bge-m3` (`workers-ai`) | **`0.62`** | **10/10** | **2/2** | Answerable: `0.732`–`0.894` · Abstain: `0.506`–`0.508` |
| Deterministic CI embedder (`test`) | `0.47` (`testThreshold`) | **10/10** | **2/2** | Answerable: `0.478`–`0.900` · Abstain: `0.000` |

- **Why `0.62`:** With the initial `0.47` threshold (tuned for the hash-based test embedder), real `bge-m3` returned `0/2` abstentions because off-topic policy questions scored `0.506`–`0.508`. Setting the production threshold (`POLICY_SIMILARITY_THRESHOLD`) to `0.62` sits cleanly in the middle of the `0.508`–`0.732` gap (~`0.11` margin on both sides). `evals/retrieval.json` keeps `testThreshold: 0.47` solely for `EMBEDDINGS_MODE=test` in CI (`.github/workflows/step-08-retrieval-eval.yml`).
- **Product-code eval (`npm run eval:product-codes`):** vector only `1/3`, word only `3/3`, hybrid `3/3` — justifying keeping hybrid search in `find_products`.

## Indexes (`EXPLAIN`), HNSW, and cost estimate

- **Before and after `0010_hnsw_vector_indexes.sql` (`npm run db:explain`):**
  - At 11 embedded products / 0–4 passages per tenant, Postgres rightly chooses a sequential scan + top-N heapsort (0.146 ms execution time on `products`) because scanning a single heap page is faster and exact at small scale.
  - HNSW indexes (`policy_passages_embedding_hnsw_idx` and partial `products_description_embedding_hnsw_idx`) are created on both Neon branches so queries stay sub-linear once tables grow into the tens of thousands of passages.
- **Cost estimate per 1,000 passages (1,024-dim `float32` vectors):**
  - Raw vector storage: `1,000 × 1,024 × 4 bytes` ≈ **4.0 MiB** (plus ~150–300 KiB for passage text/keys, and ~1.5–2× overhead for HNSW graph links ≈ **~6–10 MiB** total).
  - Workers AI `@cf/baai/bge-m3` embedding cost: at ~50 tokens per short policy rule, 1,000 passages ≈ 50k tokens (well within Cloudflare Workers AI's daily free Neuron allowance; check the current pricing table linked in the step README for exact Neuron rates).

## Test results (2026-12-23)

- `npm run typecheck` (`wrangler types && tsc`) — **passed** (exit 0)
- `npm test` — **passed** (8 test files, **48/48** tests, including `test/auth.test.ts` demoted-admin `add_policy_document` denial, `test/tenancy/isolation.test.ts` same-DB A/B policy isolation, `test/tenant.test.ts` `forTenant` empty-`orgId` rejection, `test/retrieval.test.ts` CRLF/line-number/zero-norm/`NaN`/threshold boundary tests, and `test/policy-document.test.ts` text citation output + mid-replace rollback tests)
- `npm run eval:retrieval` (`workers-ai`, real `@cf/baai/bge-m3`, threshold `0.62`) — **passed** (`10/10` top-three, `2/2` abstentions)
- `npm run eval:retrieval` (`test` mode, `testThreshold` `0.47`) — **passed** (`10/10` top-three, `2/2` abstentions)
- `npm run eval:product-codes` — **passed** (vector `1/3`, word `3/3`, hybrid `3/3`)
- `npm run db:verify` — **passed** (`{"role":"stockroom_connector","visible_categories":8}`)
- `npm run db:migrate:all` — **passed** (applied `0010_hnsw_vector_indexes.sql` to both shared and enterprise Neon `step-08` branches)
- `npm run embed` — **passed** (embedded 4 sales policy rules for `company-alpha`, 4 for `company-beta`, and all product descriptions across both Neon databases)
- `npm run test:mcp-live` — **passed** (2/2 against the Step 08 shared Neon branch)
- Live 3-issue end-to-end verification against deployed Worker (`6279552b-3848-437f-8051-c618f43fe2fd`, `https://learn-mcp-step-08.ayangood49.workers.dev/mcp`) — **18/18 functional checks passed** (temp records cleaned up, including orphaned temp personal org, and exact before/after counts restored):
  - **Sales Policy citations:** verified in **both** `content[0].text` and `structuredContent` (`Company A1 Sales Policy`, `documentId`, `line 3`, `sim=0.758`), clean abstention on off-topic question, plus read-only checks on stored `company-alpha` (`line 3`, `sim=0.771`, off-topic `0.421`) and `company-beta` (`line 3`, `sim=0.755`, off-topic `0.433`)
  - **Strict Company A/B data isolation:** two temporary companies **sharing `HYPERDRIVE_SHARED`** and one on `HYPERDRIVE_ENTERPRISE` uploaded different policies under the **exact same `documentId`**: zero leakage across all three, replacing A1 left A2 untouched, foreign `org_id` rejected on `search_sales_policy`, `find_products`, and `add_policy_document`; direct Neon RLS as `stockroom_connector` returned `0` rows without `app.tenant_id` or with `''`, blocked cross-tenant `INSERT` (`42501`), returned `0` rows on cross-tenant `SELECT`/`UPDATE`/`DELETE`, and cleared `app.tenant_id` after `ROLLBACK`
  - **Admin-only policy modification:** admin token succeeded, demoting that admin to `member` in D1 caused the **same existing token** to immediately fail `add_policy_document` with `403 Forbidden` (leaving the policy unchanged) while read-only `search_sales_policy` remained allowed, and removing that member caused the same token to immediately receive HTTP `403`
- Existing production data counts preserved exactly: D1 `users: 3, orgs: 4, members: 3, tenants: 3`; Neon shared `docs: 1, passages: 4, products: 66, orders: 438`; Neon enterprise `docs: 1, passages: 4, products: 11, orders: 72`.
- `npm run test:postgres` was not run because PostgreSQL/Docker is not installed locally; database-level RLS was verified directly against both Neon databases instead.

## Fixes made during completion

1. Fixed `.gitignore` so `**/.secrets/*` actually ignores `.secrets/embeddings.env` while still allowing `.secrets/embeddings.env.example` (previously `!**/.secrets/` un-ignored the whole folder).
2. Fixed `vitest.config.ts` to pin `SSO_TRUSTED_IDP_ORIGINS: ""` so `.dev.vars` never leaks into Miniflare and triggers `@better-auth/sso`'s `@xmldom/xmldom` import failure during `test/auth.test.ts`.
3. Fixed `src/sales-seed.ts` so `copy_demo_sales` copies `description` and `description_embedding`, and wrapped its temporary `demo-stockroom` `set_config` switch in `try ... finally` so `app.tenant_id` is always restored to the caller's `orgId`.
4. Tuned `POLICY_SIMILARITY_THRESHOLD` from `0.47` to `0.62` against real `@cf/baai/bge-m3` scores in `evals/retrieval.json` (keeping `testThreshold: 0.47` for CI's deterministic test embedder).
5. Updated `src/retrieval.ts`, `src/server.ts`, and `scripts/embed.mjs`:
   - `search_sales_policy` (and `find_products`) now include exact citations (`document`, `documentId`, `line`, `similarity`, and rule content) in `content[0].text` as well as `structuredContent`.
   - Exported `vectorLiteral()` to reject zero-norm vectors (preventing `NaN` cosine distances in pgvector) and reused it in `add_policy_document`; filtered non-finite distance rows safely in `searchSalesPolicy`.
   - Aligned `splitPassages` in `scripts/embed.mjs` with `splitPolicyDocument` in `src/retrieval.ts` (`1.`/`1)` and leading whitespace).
   - Added `isAdminRole()` helper in `src/server.ts` so `remove_member`'s last-admin guard matches `tenant.ts` (`admin` and `owner`).
   - Added non-empty `orgId` fail-closed guard in `forTenant()` (`src/database.ts`).
6. Updated `scripts/embed.mjs` to embed policy rules for `company-alpha` / `company-beta` independently of whether those orgs already have product rows, and to embed deduplicated product descriptions for `demo-stockroom` and existing orgs.
7. Fixed `test/mcp-live.test.ts` to pass `EMBEDDINGS_MODE: "test"` (so `createServer` does not require a Worker `AI` binding in Node) and updated leftover `step06` / `0.7.0` labels to `step08` / `0.8.0`.
8. Expanded unit tests across `test/retrieval.test.ts`, `test/policy-document.test.ts`, `test/tenant.test.ts`, `test/tenancy/isolation.test.ts`, and `test/auth.test.ts` (48/48 passing).

## Client screenshots & project defence

- `claude.png` — _(add after testing in Claude, showing a cited policy answer and an abstention)_
- `chatgpt.png` — _(add after testing in ChatGPT, showing a cited policy answer and an abstention)_
- Project defence link — _(add after recording your up-to-5-minute defence video; see `SUBMITTING.md` section 10)_

## Prompts to test in Claude and ChatGPT

Connect two users in different companies to `https://learn-mcp-step-08.ayangood49.workers.dev/mcp` (after each admin runs `copy_demo_sales` and `add_policy_document`), then try:

1. **Paraphrased policy question:** "Can I give a 15% discount to a new customer? Cite the exact policy document and line."
2. **Abstention test:** "What warranty period applies to electronics?" (must say the policies do not cover it).
3. **Product search by meaning:** "Do we sell anything for sticking barcode labels on parcels?"
4. **Cross-company difference:** Ask the same discount question as Company A (lower limit) and Company B (higher limit) and confirm each receives only its own rule.

## Reflection

- **What I learned:** _(fill in your own words before tagging `step-08-done`)_
- **What was hard and how I got past it:** _(fill in your own words)_
- **What I will learn next on my own:** _(fill in your own words)_
