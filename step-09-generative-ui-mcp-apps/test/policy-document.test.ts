import type { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { TenantContext } from "../src/tenant";
import type { Embedder } from "../src/embeddings";
import { createSalesToolHandlers } from "../src/server";

const admin: TenantContext = {
  orgId: "company-alpha",
  userId: "admin-alpha",
  role: "admin",
  tier: "shared",
  databaseBindingName: "HYPERDRIVE_SHARED",
};

function makeHandler(ctx: TenantContext, existingDocument = true) {
  const query = vi.fn(async (sql: string, _values: unknown[] = []) => ({
    rows: sql.startsWith("DELETE") && existingDocument ? [{ document_id: "discounts" }] : [],
    rowCount: sql.startsWith("DELETE") && existingDocument ? 1 : 1,
  }));
  const client = { query } as unknown as Client;
  const transactionStatements: string[] = [];
  const runInTenant = async <T>(
    tenant: TenantContext,
    operation: (client: Client) => Promise<T>,
  ) => {
    transactionStatements.push(`BEGIN:${tenant.orgId}`);
    try {
      const result = await operation(client);
      transactionStatements.push("COMMIT");
      return result;
    } catch (error) {
      transactionStatements.push("ROLLBACK");
      throw error;
    }
  };
  const embedder: Embedder = vi.fn(async (texts) =>
    texts.map(() => new Array<number>(1_024).fill(0.25)),
  );
  return {
    tools: createSalesToolHandlers(runInTenant, ctx, embedder),
    query,
    embedder,
    transactionStatements,
  };
}

describe("add_policy_document", () => {
  it("embeds numbered rules and replaces the company document in one tenant transaction", async () => {
    const { tools, query, embedder, transactionStatements } = makeHandler(admin);

    const result = await tools.addPolicyDocument({
      documentId: "discounts",
      title: "Discount Policy",
      document: "# Discounts\n\n1. Maximum discount is 10 percent.\n\n2. Managers approve exceptions.",
    });

    expect(result).toMatchObject({
      structuredContent: {
        documentId: "discounts",
        title: "Discount Policy",
        replaced: true,
        passageCount: 2,
      },
    });
    expect(embedder).toHaveBeenCalledWith([
      "Maximum discount is 10 percent.",
      "Managers approve exceptions.",
    ]);
    expect(transactionStatements).toEqual(["BEGIN:company-alpha", "COMMIT"]);
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain("DELETE FROM public.policy_documents");
    expect(query.mock.calls[1]?.[1]).toEqual(["company-alpha", "discounts", "Discount Policy"]);
    expect(query.mock.calls[2]?.[1]).toEqual([
      "company-alpha",
      "discounts",
      3,
      "Maximum discount is 10 percent.",
      expect.stringContaining("["),
    ]);
    expect(query.mock.calls[3]?.[1]).toEqual([
      "company-alpha",
      "discounts",
      5,
      "Managers approve exceptions.",
      expect.stringContaining("["),
    ]);
  });

  it("returns an admin-only error without embedding or opening a transaction", async () => {
    const member: TenantContext = { ...admin, role: "member" };
    const { tools, embedder, transactionStatements } = makeHandler(member);

    const result = await tools.addPolicyDocument({
      documentId: "discounts",
      title: "Discount Policy",
      document: "1. Maximum discount is 10 percent.",
    });

    expect("isError" in result && result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("requires the admin role");
    expect(embedder).not.toHaveBeenCalled();
    expect(transactionStatements).toEqual([]);
  });

  it("returns a clear size error before embedding or writing", async () => {
    const { tools, embedder, transactionStatements } = makeHandler(admin, false);

    const result = await tools.addPolicyDocument({
      documentId: "large",
      title: "Large Policy",
      document: `1. ${"x".repeat(32_000)}`,
    });

    expect("isError" in result && result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("32,000 characters");
    expect(embedder).not.toHaveBeenCalled();
    expect(transactionStatements).toEqual([]);
  });

  it("includes exact document title, ID, line, similarity, and content in search_sales_policy text output", async () => {
    const query = vi.fn(async () => ({
      rows: [{
        document_id: "company-alpha-sales-policy",
        title: "Company Alpha Sales Policy",
        line: 3,
        content: "Discounts above 10 percent require an account manager's approval.",
        distance: 0.14,
      }],
    }));
    const client = { query } as unknown as Client;
    const runInTenant = async <T>(
      _tenant: TenantContext,
      operation: (client: Client) => Promise<T>,
    ) => operation(client);
    const embedder: Embedder = vi.fn(async (texts) =>
      texts.map(() => new Array<number>(1_024).fill(0.25)),
    );
    const tools = createSalesToolHandlers(runInTenant, admin, embedder);

    const result = await tools.searchSalesPolicy({ question: "What discount needs manager approval?" });
    expect(result.content[0]?.text).toContain("Company Alpha Sales Policy");
    expect(result.content[0]?.text).toContain("company-alpha-sales-policy");
    expect(result.content[0]?.text).toContain("line 3");
    expect(result.content[0]?.text).toContain("0.860");
    expect(result.content[0]?.text).toContain("Discounts above 10 percent require an account manager's approval.");
  });

  it("rolls back the transaction if inserting a policy passage fails mid-replace", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("INSERT INTO public.policy_passages")) {
        throw new Error("simulated insert failure");
      }
      return { rows: [{ document_id: "discounts" }], rowCount: 1 };
    });
    const client = { query } as unknown as Client;
    const transactionStatements: string[] = [];
    const runInTenant = async <T>(
      tenant: TenantContext,
      operation: (client: Client) => Promise<T>,
    ) => {
      transactionStatements.push(`BEGIN:${tenant.orgId}`);
      try {
        const result = await operation(client);
        transactionStatements.push("COMMIT");
        return result;
      } catch (error) {
        transactionStatements.push("ROLLBACK");
        throw error;
      }
    };
    const embedder: Embedder = vi.fn(async (texts) =>
      texts.map(() => new Array<number>(1_024).fill(0.25)),
    );
    const tools = createSalesToolHandlers(runInTenant, admin, embedder);

    const result = await tools.addPolicyDocument({
      documentId: "discounts",
      title: "Discount Policy",
      document: "1. Maximum discount is 10 percent.",
    });
    expect("isError" in result && result.isError).toBe(true);
    expect(transactionStatements).toEqual(["BEGIN:company-alpha", "ROLLBACK"]);
  });

  it("rejects a zero-norm embedding before opening a database transaction", async () => {
    const { tools, transactionStatements } = makeHandler(admin, false);
    const zeroEmbedder: Embedder = vi.fn(async (texts) =>
      texts.map(() => new Array<number>(1_024).fill(0)),
    );
    const zeroTools = createSalesToolHandlers(
      async (tenant, op) => {
        transactionStatements.push(`BEGIN:${tenant.orgId}`);
        return op({ query: vi.fn() } as unknown as Client);
      },
      admin,
      zeroEmbedder,
    );

    const result = await zeroTools.addPolicyDocument({
      documentId: "zero",
      title: "Zero Vector Policy",
      document: "1. Rule text.",
    });
    expect("isError" in result && result.isError).toBe(true);
    expect(transactionStatements).toEqual([]);
    expect(tools).toBeDefined();
  });
});
