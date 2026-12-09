# Step 03: Resources and Prompts — Notes

**Live `/mcp` URL:** https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp

**Done when:** `learn-mcp-step-03` is deployed to Cloudflare Workers with its own `NOTES` KV namespace, exposes saved notes via `resources/list`, `resources/templates/list` (`note://{id}`), and `resources/read`, emits `notifications/resources/list_changed` via `mcpHandler.notify.resourcesChanged()` on `create_note` and `delete_note`, offers the `summarize_notes` prompt with an optional `tag` argument, passes all Workers runtime tests, and is verified in Claude, ChatGPT, and the MCP Inspector.

---

## Overview

- **Worker name:** `learn-mcp-step-03` (`wrangler.jsonc`, `compatibility_date: "2026-12-09"`)
- **Live Worker:** `https://learn-mcp-step-03.ayanahmed-self.workers.dev` (Version ID: `7795426b-892f-4240-baf3-ed4843c5286d`)
- **MCP Endpoint:** `https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp`
- **KV Namespace (`NOTES` binding):** `learn-mcp-step-03-notes` (ID: `8ec79da8fd4048d4b9e33984919d40f3`)
- **Handler:** `createMcpHandler(createServer)` from `agents/mcp/server` (exported as `mcpHandler` at module level) with `@modelcontextprotocol/server` `2.4.0` and Zod 4 schemas.
- **Primitives exposed (`src/index.ts`):**
  - **Tools (4):** `list_notes`, `get_note`, `create_note`, `delete_note` (same notes contract as Step 02, with `create_note` and `delete_note` calling `mcpHandler.notify.resourcesChanged()` after KV writes/deletes).
  - **Resource & Template (`note`):** `new ResourceTemplate("note://{id}", { list })` exposes each note at `note://<uuid>` (`text/plain`), lists summaries from KV metadata without N+1 body reads, and reads full note text via `formatNoteText` (with the untrusted-data boundary).
  - **Prompt (`summarize_notes`):** Accepts an optional `tag` string (`SummarizeNotesArgsSchema`) and returns a `user` message guiding the model to inspect attached `note://` resources and call `list_notes` and `get_note`.

---

## Why MCP Prompts Are Rarely Used Today vs. Skills Over MCP (Step 10)

MCP `prompts` remain part of the `2026-07-28` specification, so servers can still expose them, but in practice few production servers rely on them for reusable workflows. Instead, modern servers ship **Skills over MCP** (built on `skill://` resources in Step 10). The key differences are:

1. **Who picks it:**
   - **MCP Prompts are user-controlled:** A person has to discover the prompt, pick it manually (typically from a slash menu), and type any arguments themselves. If the user asks in plain language ("summarize my pricing notes from this week") without picking the slash command, the prompt never runs.
   - **Skills over MCP are model-picked:** Skills are advertised to the model as lightweight descriptions (`skill://` URIs), so the model decides on its own when a user's intent matches a procedure and fetches it without the user needing to remember a command name.

2. **When it loads:**
   - **MCP Prompts load up front at turn start** only when explicitly invoked via `prompts/get`, injecting a fixed message template into the chat before the model begins reasoning.
   - **Skills over MCP load on demand at runtime** (`resources/read` on `skill://...`) when the model reaches a step that needs that domain guidance. This keeps the initial context window small (progressive disclosure) and lets the model combine multiple skills mid-task as needed.

3. **Why Skills work better across clients:**
   - Host support for MCP prompts is inconsistent: some clients surface them in a slash menu, others bury or omit prompt arguments, and some custom connector setups don't surface prompts in the UI at all.
   - Skills over MCP rely on standard resource discovery/reading (`resources/list` and `resources/read`) plus normal model reasoning, so the same workflow instructions work reliably across Claude, ChatGPT, and agentic coding clients regardless of host-specific slash-menu UX.

---

## Server Review: Tool, Resource, or Prompt?

Below is a review of every feature currently registered in [`src/index.ts`](./src/index.ts), which MCP primitive it uses, why it fits (or does not fit), and what should move or change next.

| Feature | Current primitive | Why it is this primitive | Recommendation / what should move |
| --- | --- | --- | --- |
| `list_notes` | **Tool** | Model-controlled discovery with runtime parameters (`category`, `customer`, `sort`, `limit`, `cursor`). Resources cannot express arbitrary search/filter/sort queries cleanly. | **Keep as a tool.** Consider adding an optional `tag` filter so `summarize_notes` (and users asking about a tag) can filter server-side instead of scanning all summaries. |
| `get_note` | **Tool** | Lets the model fetch a full note by UUID mid-reasoning and returns typed `structuredContent` plus recoverable `isError` hints. | **Keep as a tool alongside `note://{id}`.** Even though `note://{id}` serves the same note text, hosts differ on resource support, so keeping `get_note` ensures every client can still read notes. |
| `create_note` | **Tool** | Writes to Workers KV and triggers `mcpHandler.notify.resourcesChanged()`. Side effects must always be tools (`readOnlyHint: false`). | **Keep as a tool.** |
| `delete_note` | **Tool** | Permanently deletes a note from Workers KV and triggers `mcpHandler.notify.resourcesChanged()`. Destructive mutations must be tools (`destructiveHint: true`). | **Keep as a tool.** (Later, in Step 16, add confirmation/elicitation before deleting.) |
| `note` (`note://{id}`) | **Resource & Resource Template** | Read-only account data at a stable URI (`note://<uuid>`) that the rep or host app attaches deliberately via `resources/list` and `resources/read`, with no side effects. | **Keep as a resource.** Add cursor pagination to `resources/list` as note counts grow, and enforce user/company ownership on both `list` and `read` once auth is added in Step 4+. |
| `summarize_notes` | **Prompt** | A repeatable, user-triggered workflow template (`prompts/list`, `prompts/get`) with an optional `tag` string argument and zero side effects. | **Move to a Skill over MCP (`skill://`) in Step 10** (keep the prompt only for Step 3). Moving this procedure to a `skill://` resource lets the model load it automatically from natural-language requests across all clients instead of relying on a host slash menu. |

### Summary of suggested changes
1. **Migrate `summarize_notes` to a Skill (`skill://`) in Step 10** so the model—not just a slash-menu click—can pick and load the summarization workflow on demand.
2. **Keep `get_note` even though `note://{id}` exists:** tools are model-controlled and universally supported across Claude and ChatGPT, whereas resources are host/user-controlled and surfaced differently by each client.
3. **Add a `tag` filter to `list_notes` (optional follow-up):** right now `summarize_notes` asks the model to focus on a `tag`, while `list_notes` only filters by `category` and `customer`.

---

## How to Run, Test, and Deploy

Run all commands from inside `step-03-resources-and-prompts/`:

```powershell
npm install          # Install dependencies
npm run typecheck    # Generate worker-configuration.d.ts (wrangler types) and run TypeScript 7 (tsc --noEmit)
npm test             # Run Vitest suite in the Cloudflare Workers runtime
npm run dev          # Start local Worker at http://127.0.0.1:8787/mcp
npm run deploy       # Deploy Worker to Cloudflare Workers
```

---

## Verification Results

### Local Checks & Notifications
- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors, TypeScript `7.0.2`).
- `npm test` (`vitest run` with `@cloudflare/vitest-plugin`): **Passed (7/7 tests)** in [`test/index.test.ts`](./test/index.test.ts):
  1. Lists the four notes tools with appropriate annotations
  2. Creates, lists, filters, fetches, and deletes notes in Workers KV
  3. Returns recoverable tool errors for missing notes and invalid inputs
  4. Returns `404` for non-`/mcp` routes
  5. Exposes notes via `resources/templates/list`, `resources/list`, and `resources/read` (and rejects missing/invalid `note://` URIs)
  6. Advertises `resources.listChanged: true`, acknowledges `subscriptions/listen`, and calls `mcpHandler.notify.resourcesChanged()` on `create_note` and `delete_note`
  7. Lists and instantiates `summarize_notes` via `prompts/list` and `prompts/get` (with and without `tag`, rejecting empty whitespace `tag`)
- **Local `npm run dev` stream check:** Tested `subscriptions/listen` (`resourcesListChanged: true`) and `create_note` concurrently via `curl.exe`; verified `notifications/subscriptions/acknowledged` followed immediately by `notifications/resources/list_changed`.

### Live Deployment & Client Testing
- **Cloudflare Workers deploy (`npm run deploy`):** Deployed to `https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp` (Version ID: `7795426b-892f-4240-baf3-ed4843c5286d`); live `prompts/list` and `resources/templates/list` verified over HTTPS.
- **Claude (`step_3_Claude_Mcp-Server.PNG`, `Claude_Chat-Step-3.png`, `Claude-Chat-step3.png`):**
  - Connected custom connector at `https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp` (read-only: `get_note`, `list_notes`; write/delete: `create_note`, `delete_note`).
  - Verified `create_note`, `list_notes`, and `get_note` in chat (created `Q4 Price List Follow-up` and `Cold Storage Delivery Slot`, listed all saved notes, and drafted a Lahore Mart follow-up email). When testing a resource-attachment prompt without an active attachment in the composer, Claude did not see an attachment and offered `get_note` as a fallback.
- **ChatGPT (`step_3_ChatGpt_Mcp-Server.PNG`, `Chatgpt_Chat-Images/`):**
  - Connected custom MCP server `AyaanKhaan-Step3-MCP` at `https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp` (no auth).
  - Verified `list_notes` and `get_note` (`ChatGpt-Chat-step3..png`), tag-based search & summary (`Chatgpt-Chat-step-3..png`), and `create_note` + `delete_note` (`Chatgpt-Chat-step-3-.png`).
  - **How ChatGPT shows resources and prompts today:** ChatGPT surfaces the four MCP **tools** cleanly in chat, while MCP **resources** (`note://{id}`) and **prompts** (`summarize_notes`) are not surfaced in the custom-connector chat UI.
- **MCP Inspector (`learn-mcp-server-03.PNG`, `learn-mcp-tools-Output.PNG`, `learn-mcp-Resource.PNG`, `learn-mcp-Prompts.PNG`):**
  - Connected over Streamable HTTP to `https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp`.
  - Verified all 4 tools (`create_note` structured output in `learn-mcp-tools-Output.PNG`), `resources/list` + `resources/templates/list` (`note://{id}`) + `resources/read` (`note://a33e1021-2fd4-4bc5-a281-a67b96778213` returning `text/plain` in `learn-mcp-Resource.PNG`), and `prompts/list` + `prompts/get` (`summarize_notes` with `tag: "customer-feedback"` returning the `user` message in `learn-mcp-Prompts.PNG`).

---

## Before Tagging & Submitting

1. Ensure primary screenshots in `step-03-resources-and-prompts/` match the checklist filenames (`claude.png` and `chatgpt.png`, plus any extra screenshots you want to keep), and **remove or crop `Terminal__modelcontextprotocol__inspector.PNG`** before committing so the local Inspector auth token (`MCP_INSPECTOR_API_TOKEN`) is not pushed to GitHub.
2. Fill in the **Reflection** below in your own words (and optionally add your ungraded Practice questions line, e.g. `Practice: 1 D, 2 A, ...`).
3. In **GitHub Desktop**, review **Changes** (verify no secrets or `.dev.vars`, and `README.md` is unchanged), commit to `main`, create tag `step-03-done` from **History**, and click **Push origin**.
4. Update the [submission form](https://forms.gle/u1m8F7UjDJxk3J9M6) with last step completed (`3`) and live `/mcp` URL (`https://learn-mcp-step-03.ayanahmed-self.workers.dev/mcp`).

---

## Reflection

*(Add three lines in your own words before committing: what you learned, what was hard and how you got past it, and what you will learn next on your own.)*
