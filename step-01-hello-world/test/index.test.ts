import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";
const PROTOCOL_VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES_META_KEY = "io.modelcontextprotocol/clientCapabilities";

interface JsonRpcResult {
  jsonrpc: string;
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

async function parseMcpResponse(response: Response): Promise<JsonRpcResult> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcResult;
  }
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No data line found in SSE response: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResult;
  }
  throw new Error(
    `Unexpected content-type "${contentType}" (status ${response.status}): ${await response.text()}`,
  );
}

async function postMcp(
  method: string,
  params: Record<string, unknown> = {},
  id: number | string = 1,
): Promise<{ status: number; body: JsonRpcResult }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };

  if (method === "tools/call" && typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }

  const request = new Request("https://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });

  const response = await exports.default.fetch(request);
  const body = await parseMcpResponse(response);
  return { status: response.status, body };
}

describe("learn-mcp-step-01 MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const { status, body } = await postMcp("tools/list", {}, 1);
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();

    const tools = (body.result?.tools ?? []) as Array<{ name: string }>;
    const toolNames = tools.map((t) => t.name).sort();
    expect(toolNames).toEqual(["get_time", "greet"]);
  });

  it("handles 20 concurrent greet calls without leaking state between requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Stockroom-User-${i + 1}`);

    const responses = await Promise.all(
      names.map((name, i) =>
        postMcp(
          "tools/call",
          {
            name: "greet",
            arguments: { name },
          },
          i + 100,
        ),
      ),
    );

    responses.forEach(({ status, body }, index) => {
      const expectedName = names[index];
      expect(status).toBe(200);
      expect(body.error).toBeUndefined();
      expect(body.id).toBe(index + 100);

      const content = (body.result?.content ?? []) as Array<{ type: string; text: string }>;
      expect(content[0]?.text).toContain(expectedName);

      const structured = body.result?.structuredContent as { name?: string; greeting?: string } | undefined;
      expect(structured?.name).toBe(expectedName);
      expect(structured?.greeting).toContain(expectedName);
    });
  });

  it("returns current time in UTC by default and supports valid IANA timezones", async () => {
    const defaultRes = await postMcp(
      "tools/call",
      { name: "get_time", arguments: {} },
      2,
    );
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body.error).toBeUndefined();
    expect(defaultRes.body.result?.isError).not.toBe(true);
    const defaultStructured = defaultRes.body.result?.structuredContent as { timezone?: string; isoUtc?: string };
    expect(defaultStructured?.timezone).toBe("UTC");
    expect(defaultStructured?.isoUtc).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const karachiRes = await postMcp(
      "tools/call",
      { name: "get_time", arguments: { timezone: "Asia/Karachi" } },
      3,
    );
    expect(karachiRes.status).toBe(200);
    expect(karachiRes.body.error).toBeUndefined();
    expect(karachiRes.body.result?.isError).not.toBe(true);
    const karachiStructured = karachiRes.body.result?.structuredContent as { timezone?: string };
    expect(karachiStructured?.timezone).toBe("Asia/Karachi");
  });

  it("returns a recoverable tool error for an invalid timezone", async () => {
    const { status, body } = await postMcp(
      "tools/call",
      { name: "get_time", arguments: { timezone: "Invalid/Zone_Name" } },
      4,
    );
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(body.result?.isError).toBe(true);
    const content = (body.result?.content ?? []) as Array<{ type: string; text: string }>;
    expect(content[0]?.text).toContain("Invalid IANA timezone");
  });

  it("rejects empty or whitespace-only names in greet", async () => {
    const { status, body } = await postMcp(
      "tools/call",
      { name: "greet", arguments: { name: "   " } },
      5,
    );
    expect(status).toBe(200);
    expect(body.result?.isError).toBe(true);
  });

  it("returns 404 for non-/mcp routes", async () => {
    const response = await exports.default.fetch(new Request("http://localhost/"));
    expect(response.status).toBe(404);
  });
});
