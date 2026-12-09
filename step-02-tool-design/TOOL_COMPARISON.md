# Bad vs. Good MCP Tool Design

This comparison contrasts the deliberately flawed [`manage_data`](./src/bad-tool-example.ts) tool with the Stockroom notes toolset in [`src/index.ts`](./src/index.ts) (`list_notes`, `get_note`, `create_note`, `delete_note`).

## Side-by-side comparison

| Dimension | Bad: `manage_data` ([`bad-tool-example.ts`](./src/bad-tool-example.ts)) | Good: `create_note` / `list_notes` / `get_note` / `delete_note` ([`index.ts`](./src/index.ts)) |
| --- | --- | --- |
| **Tool name** | `manage_data` — generic verb and noun; fails keyword discovery when hosts load tools on demand. | `create_note`, `list_notes`, `get_note`, `delete_note` — matches the exact words users say ("note", "list", "create", "delete"). |
| **Description** | Omitted — the model has to guess what `manage_data` stores, expects, and returns. | Explains purpose, return shape, and boundaries (e.g., `list_notes` returns summaries without full bodies; `get_note` fetches one note by UUID). |
| **Granularity** | Combines reads (`get`), writes (`create`), and destructive deletes (`delete`) behind one `mode` string. | One tool per action, keeping read and write operations strictly separate. |
| **Input schema** | Every parameter is optional (`mode`, `id`, `text`, `extra`), untrimmed, unbounded, and has zero `.describe()` hints. | Tight Zod 4 schemas: required fields (`title`, `body`, `id`), `NoteCategorySchema` enum, UUID checks, length bounds, and `.describe()` on every field. |
| **Annotations** | None — hosts assume worst-case side effects and cannot auto-approve safe reads or warn specifically on deletes. | Explicit `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` (`readOnlyHint: true` on reads; `destructiveHint: true` on `delete_note`). |
| **Outputs & errors** | Returns bare `"ok"` with no ID or `structuredContent`, and throws raw `Error("ERR_MISSING_ID")` on bad input. | Returns `structuredContent` matching `outputSchema` plus a readable summary with IDs; returns recoverable `isError: true` hints pointing to `list_notes`. |
| **Statefulness** | Uses an in-memory `Map`, which loses notes across Worker isolates and deploys. | Persists all notes in Cloudflare Workers KV (`NOTES`), shared across every Worker copy. |

## Why the good version gets called correctly more often

1. **Discovery and selection happen before any code runs.** Models (and hosts that search tools on demand) only see the tool's name, description, and input schema. `manage_data` gives no signal for a prompt like *"save a note that Ali at Karachi Foods wants a price list"*, whereas `create_note` matches both by name and description.
2. **Enums and required fields prevent guessing.** With `mode: z.string().optional()`, the model has to guess `"get"` vs `"read"` vs `"fetch"`, or `"delete"` vs `"remove"`. Splitting tools and using `z.enum(["sales_call", "follow_up", "pricing", "support", "general"])` removes guesswork at schema-validation time.
3. **Structured responses and recoverable errors keep multi-step flows working.** Returning `"ok"` after creating a note leaves the model with no `id` for follow-up `get_note` or `delete_note` calls. Returning the created `note` (including its UUID) and actionable `isError: true` hints lets the model self-correct instead of giving up or hallucinating IDs.
4. **Separate read/write tools unlock host safety UX.** When `get`, `create`, and `delete` share one tool, Claude and ChatGPT cannot treat a harmless lookup differently from a permanent deletion. Splitting them lets `list_notes` and `get_note` run with `readOnlyHint: true` while `delete_note` carries `destructiveHint: true`.
