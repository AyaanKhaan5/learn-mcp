# Step 02: Designing Good Tools — Notes

**Live `/mcp` URL:** https://learn-mcp-step-02.ayanahmed-self.workers.dev/mcp

**Done when:** `learn-mcp-step-02` is deployed to Cloudflare Workers with its own `NOTES` Workers KV namespace, exposes the four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) with tight Zod 4 schemas, structured outputs, annotations, and recoverable errors, passes all Workers runtime tests, and works in Claude and ChatGPT with screenshots committed.

---

## Overview

`step-02-tool-design/` builds Stockroom's account notes MCP server on Cloudflare Workers using Streamable HTTP at `/mcp` and persistent storage in Workers KV:

- **Worker name:** `learn-mcp-step-02` (`wrangler.jsonc`, `compatibility_date: "2026-12-09"`)
- **Live Worker:** `https://learn-mcp-step-02.ayanahmed-self.workers.dev` (Version ID: `9a9b766a-332a-467a-aa23-07484da96c51`)
- **MCP Endpoint:** `https://learn-mcp-step-02.ayanahmed-self.workers.dev/mcp`
- **KV Namespace (`NOTES` binding):** `learn-mcp-step-02-notes` (ID: `c09946ec4b544ccd9f7daf2c12a47922`)
- **Handler:** `createMcpHandler(createServer)` from `agents/mcp/server` (created once at module level) with MCP SDK v2 (`@modelcontextprotocol/server` `2.4.0`), accessing `env.NOTES` via `cloudflare:workers`.
- **Tools (`src/index.ts`):**
  - `list_notes` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`): lists note summaries from KV metadata (omitting full `body`) with optional `category` enum, `customer` filter, `sort` (`newest` / `oldest`), `limit` (1–50), and `cursor` pagination.
  - `get_note` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`): fetches one full note by UUID, marking note content as user data.
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`): validates `title`, `body`, optional `customer`, `category` enum (`sales_call`, `follow_up`, `pricing`, `support`, `general`), and up to 5 `tags`, then stores the note in KV under `note:<uuid>` with summary metadata.
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: false`): checks the note exists by UUID and deletes it from KV.
- **Bad vs. Good Comparison:**
  - `src/bad-tool-example.ts` contains a deliberately flawed `manage_data` tool (not registered on the live server) for comparison.
  - `TOOL_COMPARISON.md` explains why separate, well-named, tightly typed tools with annotations and structured outputs get called accurately more often.

---

## Why Workers KV Instead of Worker Memory

Cloudflare Workers runs multiple isolated copies (isolates) of the server across edge locations and recycles them on deploys, idle timeouts, or traffic spikes. Any notes stored in a module-level `Map` or array belong only to a single isolate and disappear or diverge when another request hits a different Worker copy. Persisting notes in Workers KV (`env.NOTES`) shares state across every Worker copy (with eventual consistency across regions, which suits account notes).

---

## How to Run, Inspect, Test, and Deploy

Run all commands from inside `step-02-tool-design/`:

```powershell
npm install          # Install dependencies
npm run typecheck    # Generate worker-configuration.d.ts (wrangler types) and run TypeScript 7 (tsc --noEmit)
npm test             # Run Vitest suite in the Cloudflare Workers runtime
npm run dev          # Start local Worker at http://127.0.0.1:8787/mcp
npm run deploy       # Deploy Worker to Cloudflare Workers
```

---

## Verification Results

### Local Checks
- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors, TypeScript `7.0.2`, `NOTES: KVNamespace` generated in `worker-configuration.d.ts`).
- `npm test` (`vitest run` with `@cloudflare/vitest-plugin`): **Passed (4/4 tests)**:
  1. `lists the four notes tools with appropriate annotations`
  2. `creates, lists, filters, fetches, and deletes notes in Workers KV` (verifies KV persistence, filtering, pagination, retrieval, and deletion)
  3. `returns recoverable tool errors for missing notes and invalid inputs` (missing UUID, invalid UUID, empty title, invalid enum, out-of-range cursor, and corrupted KV JSON)
  4. `returns 404 for non-/mcp routes`

### Live Deployment & Client Testing
- `npm run deploy` (`wrangler deploy`): **Passed** — deployed to `https://learn-mcp-step-02.ayanahmed-self.workers.dev` (Version ID: `9a9b766a-332a-467a-aa23-07484da96c51`).
- **Claude & ChatGPT screenshots saved in `step-02-tool-design/`:**
  - `Claude_Step-2MCP-Server.png.png`
  - `Claude-Chat-Step-2-.png.png`
  - `Chatgpt_Step-2-Mcp-Server.PNG`
  - `ChatGpt_Chat-Step2.png.png`

---

## Before Tagging & Submitting

1. Ensure primary screenshots match the submission checklist filenames (`claude.png` and `chatgpt.png`, plus any extras such as `claude-2.png` / `chatgpt-2.png`) and crop out any private details.
2. Replace or customize the **Reflection** below in your own words.
3. In **GitHub Desktop**, review the **Changes** tab (verify no secrets or `.dev.vars`, and `README.md` is unchanged), commit to `main`, create tag `step-02-done` from **History**, and click **Push origin**.
4. Update the [submission form](https://forms.gle/u1m8F7UjDJxk3J9M6) with last step completed (`2`) and live `/mcp` URL (`https://learn-mcp-step-02.ayanahmed-self.workers.dev/mcp`).

---

## Reflection

*(Update these three lines in your own words before committing.)*
- **What I learned:** How tool names, opening description words, Zod 4 input/output schemas, structured outputs, recoverable `isError` responses, and annotations (`readOnlyHint`, `destructiveHint`) shape tool selection and safety across Claude and ChatGPT, alongside persisting state in Workers KV instead of Worker memory.
- **What was hard and how I got past it:** Keeping the stateless `createMcpHandler` at module level while accessing the `NOTES` KV binding (solved using `env` from `cloudflare:workers`) and separating corrupted/missing KV data and pagination edge cases into clear recoverable errors.
- **What I will learn next on my own:** How MCP Resources and Prompts work alongside tools in Step 03.
