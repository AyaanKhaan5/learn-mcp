import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const GreetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be at most 100 characters.")
    .describe("Name of the person to greet."),
});

const GreetOutputSchema = z.object({
  greeting: z.string(),
  name: z.string(),
});

const GetTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(100, "Timezone must be at most 100 characters.")
    .optional()
    .describe(
      "Optional IANA timezone name (for example 'UTC', 'Asia/Karachi', or 'America/New_York'). Defaults to 'UTC'.",
    ),
});

const GetTimeOutputSchema = z.object({
  timezone: z.string(),
  isoUtc: z.string(),
  formatted: z.string(),
});

/**
 * Format a Date in the requested IANA timezone, returning null if the timezone is invalid.
 */
function formatTimeInZone(date: Date, timezone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "long",
    }).format(date);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
}

/**
 * Build a fresh, stateless McpServer instance per request so no request state
 * is ever shared in module scope.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly Stockroom greeting for a person's name. Use this when asked to greet or welcome someone.",
      inputSchema: GreetInputSchema,
      outputSchema: GreetOutputSchema,
      annotations: {
        title: "Greet User",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const output = {
        greeting: `Hello, ${name}! Welcome to Stockroom MCP.`,
        name,
      };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally formatted for an IANA timezone such as 'UTC', 'Asia/Karachi', or 'America/New_York'.",
      inputSchema: GetTimeInputSchema,
      outputSchema: GetTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const targetTimezone = timezone ?? "UTC";
      const now = new Date();
      const formatted = formatTimeInZone(now, targetTimezone);

      if (formatted === null) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${targetTimezone}". Try a valid IANA identifier such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }

      const output = {
        timezone: targetTimezone,
        isoUtc: now.toISOString(),
        formatted,
      };

      return {
        content: [
          {
            type: "text",
            text: `Current time in ${targetTimezone}: ${formatted} (${output.isoUtc})`,
          },
        ],
        structuredContent: output,
      };
    },
  );

  return server;
}

// Create the stateless handler once at module level; each request gets a fresh McpServer from createServer.
const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
