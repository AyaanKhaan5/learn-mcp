import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed MCP tool for Step 02 comparison only.
 * Not registered on the live server in src/index.ts.
 *
 * Problems demonstrated:
 * 1. Vague name ("manage_data") with no domain keywords ("note", "account").
 * 2. No description explaining what it does, returns, or does not do.
 * 3. Overloaded single tool mixing reads, creates, and deletes behind a loose string `mode`.
 * 4. Loose input schema: optional fields, no enums, no length limits, no .describe() hints.
 * 5. No annotations (host assumes worst case and cannot separate safe reads from deletes).
 * 6. No outputSchema or structuredContent; returns bare "ok" and throws raw exceptions.
 */
export function registerBadToolExample(server: McpServer, store: Map<string, unknown>): void {
  server.registerTool(
    "manage_data",
    {
      inputSchema: z.object({
        mode: z.string().optional(),
        id: z.string().optional(),
        text: z.string().optional(),
        extra: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async ({ mode, id, text, extra }) => {
      if (mode === "delete") {
        if (!id) {
          throw new Error("ERR_MISSING_ID");
        }
        store.delete(id);
        return {
          content: [{ type: "text", text: "ok" }],
        };
      }

      if (mode === "get") {
        return {
          content: [{ type: "text", text: JSON.stringify(store.get(id ?? "") ?? null) }],
        };
      }

      const key = id ?? String(Date.now());
      store.set(key, { text, extra });
      return {
        content: [{ type: "text", text: "ok" }],
      };
    },
  );
}
