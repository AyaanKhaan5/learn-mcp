# Step 01: Hello World — Notes

**Live `/mcp` URL:** https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp

**Done when:** `learn-mcp-step-01` is deployed to Cloudflare Workers, responds to MCP `tools/list` and `tools/call` (`greet` and `get_time`) at `/mcp`, passes all Workers runtime tests, and works in Claude and ChatGPT with screenshots committed.

---

## Overview

`step-01-hello-world/` implements a minimal, stateless remote MCP server on Cloudflare Workers using Streamable HTTP at `/mcp`.

- **Worker name:** `learn-mcp-step-01` (`wrangler.jsonc`, `compatibility_date: "2026-12-09"`)
- **Live Worker:** `https://learn-mcp-step-01.ayanahmed-self.workers.dev` (Version ID: `481daba7-6aa2-4750-ac5b-c7daaad3ed9f`)
- **MCP Endpoint:** `https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp`
- **Handler:** `createMcpHandler` from `agents/mcp/server` (created once at module level) with MCP SDK v2 (`@modelcontextprotocol/server` `2.4.0`)
- **Tools:**
  - `greet` (`name` required, trimmed 1–100 chars): returns a friendly Stockroom greeting (`content` text + `structuredContent`).
  - `get_time` (`timezone` optional IANA timezone, defaults to `UTC`): formats the current date/time with `Intl.DateTimeFormat`, returning a recoverable `isError: true` MCP error if an invalid timezone is passed.

---

## Why `McpServer` Is Created Inside a Factory (Not at Module Scope)

In `src/index.ts`, `createMcpHandler(createServer)` is created once at module level, while `createServer()` builds a fresh `McpServer` instance for each incoming request:

- If a single `McpServer` were created once at module scope and shared across requests, concurrent requests on the same Worker isolate would collide on a single connected `Transport` (the SDK rejects/clobbers an already-serving server instance with *"The factory returned an instance that is still serving another request"*).
- Even without transport collisions, per-request state or caller context stored on a shared `McpServer` instance could leak across users/requests or fail across isolates under MCP's stateless 2026-07-28 HTTP model.

---

## How to Run, Inspect, Test, and Deploy

Run all commands from inside `step-01-hello-world/`:

```powershell
npm install          # Install dependencies
npm run typecheck    # Generate worker-configuration.d.ts (wrangler types) and run TypeScript 7 (tsc --noEmit)
npm test             # Run Vitest suite in the Cloudflare Workers runtime
npm run dev          # Start local Worker at http://127.0.0.1:8787/mcp
npm run deploy       # Deploy Worker to Cloudflare Workers
```

### Local Inspection with MCP Inspector

1. Start the local server: `npm run dev`
2. In another terminal, launch MCP Inspector:
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
3. Select **Streamable HTTP**, enter `http://127.0.0.1:8787/mcp`, connect, list tools, and call `greet` and `get_time`.

---

## Verification Results

### Local Checks
- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors, TypeScript `7.0.2`).
- `npm test` (`vitest run` with `@cloudflare/vitest-plugin`): **Passed (6/6 tests)**:
  1. `lists greet and get_time tools`
  2. `handles 20 concurrent greet calls without leaking state between requests` (20 parallel `tools/call` requests to `greet` with distinct names)
  3. `returns current time in UTC by default and supports valid IANA timezones` (`UTC` and `Asia/Karachi`)
  4. `returns a recoverable tool error for an invalid timezone`
  5. `rejects empty or whitespace-only names in greet`
  6. `returns 404 for non-/mcp routes`
- `wrangler dev` HTTP smoke test (`http://127.0.0.1:8787/mcp`): **Passed** (`tools/list`, `greet`, and `get_time` all returned HTTP `200`).

### Live Deployment Checks
- `npm run deploy` (`wrangler deploy`): **Passed** — deployed to `https://learn-mcp-step-01.ayanahmed-self.workers.dev` (Version ID: `481daba7-6aa2-4750-ac5b-c7daaad3ed9f`).
- Live endpoint verification (`https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp`): **Passed**:
  - `tools/list`: HTTP `200`, lists `greet` and `get_time`
  - `tools/call` (`greet`, `{ "name": "Stockroom" }`): HTTP `200`, returned `"Hello, Stockroom! Welcome to Stockroom MCP."`
  - `tools/call` (`get_time`, `{ "timezone": "Asia/Karachi" }`): HTTP `200`, returned formatted Asia/Karachi timestamp + ISO UTC string

---

## Manual Steps Remaining

1. **Connect in Claude (`claude.ai` / Claude Desktop):**
   - Go to **Settings → Connectors → Add custom connector** (with URL `https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp`, no auth).
   - Test calling `greet` (and `get_time`), and save a screenshot as `step-01-hello-world/claude.png`.
2. **Connect in ChatGPT (ChatGPT Plugins / custom MCP server):**
   - Add `https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp` as a custom MCP server, invoke it in chat so it calls `greet`, and save a screenshot as `step-01-hello-world/chatgpt.png`.
3. **Review, Commit, Tag, and Push in GitHub Desktop:**
   - Open the **Changes** tab in GitHub Desktop and review all changed/new files (confirm no secrets or `.dev.vars` are present, and `README.md` is unchanged).
   - Commit to `main` (e.g., `step-01: add hello world remote MCP server`).
   - In the **History** tab, right-click that commit, choose **Create Tag…**, and name it `step-01-done`.
   - Click **Push origin** to send the commit and tag to your fork.
4. **Submit:**
   - Fill in or update your entry on the [submission form](https://forms.gle/u1m8F7UjDJxk3J9M6) with your fork URL, last step completed (`1`), and live MCP URL (`https://learn-mcp-step-01.ayanahmed-self.workers.dev/mcp`).
