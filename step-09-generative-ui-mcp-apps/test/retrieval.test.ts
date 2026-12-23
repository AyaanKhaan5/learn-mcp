import type { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  embedSearchQuestion,
  findProducts,
  POLICY_SIMILARITY_THRESHOLD,
  searchSalesPolicy,
  splitPolicyDocument,
  vectorLiteral,
} from "../src/retrieval";

describe("sales policy retrieval", () => {
  it("abstains without exposing below-threshold passages", async () => {
    const query = vi.fn(async () => ({
      rows: [{
        document_id: "policy-a",
        title: "Sales Policy",
        line: 4,
        content: "A weakly related rule.",
        distance: 0.45,
      }],
    }));
    const client = { query } as unknown as Client;

    const result = await searchSalesPolicy(
      client,
      "company-alpha",
      new Array<number>(1_024).fill(0.25),
    );

    expect(result).toEqual({
      passages: [],
      abstained: true,
      message: expect.stringContaining("policies do not cover"),
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE p.org_id = $1"),
      ["company-alpha", expect.stringContaining("[")],
    );
  });

  it("uses word matches alongside meaning matches for product-code searches", async () => {
    const vectorRows = [
      {
        product_id: "00000000-0000-4000-8000-000000000001",
        sku: "UNRELATED-1",
        name: "Unrelated one",
        description: "An unrelated first product.",
        distance: 0.1,
      },
      {
        product_id: "00000000-0000-4000-8000-000000000002",
        sku: "UNRELATED-2",
        name: "Unrelated two",
        description: "An unrelated second product.",
        distance: 0.2,
      },
      {
        product_id: "00000000-0000-4000-8000-000000000003",
        sku: "UNRELATED-3",
        name: "Unrelated three",
        description: "An unrelated third product.",
        distance: 0.3,
      },
    ];
    const codeRow = {
      product_id: "00000000-0000-4000-8000-000000000004",
      sku: "SHIPPING-TAPE",
      name: "Shipping tape",
      description: "Clear adhesive tape for sealing cartons and parcels during dispatch.",
      distance: 0.8,
    };
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes("@@ to_tsquery") ? [codeRow] : vectorRows,
    }));
    const client = { query } as unknown as Client;

    const result = await findProducts(
      client,
      "company-alpha",
      "Which product has SKU SHIPPING-TAPE?",
      new Array<number>(1_024).fill(0.25),
    );

    expect(result.products.some((product) => product.sku === "SHIPPING-TAPE")).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain("ORDER BY description_embedding <=>");
    expect(query.mock.calls[1]?.[0]).toContain("to_tsquery('simple', $3)");
  });

  it("returns cited passages when similarity meets the threshold", async () => {
    const query = vi.fn(async () => ({
      rows: [{
        document_id: "policy-a",
        title: "Company Alpha Sales Policy",
        line: 3,
        content: "Discounts above 10 percent require an account manager's approval.",
        distance: 0.2,
      }],
    }));
    const client = { query } as unknown as Client;

    const result = await searchSalesPolicy(
      client,
      "company-alpha",
      new Array<number>(1_024).fill(0.25),
    );

    expect(result.abstained).toBe(false);
    expect(result.message).toBeNull();
    expect(result.passages).toHaveLength(1);
    expect(result.passages[0]).toMatchObject({
      documentId: "policy-a",
      document: "Company Alpha Sales Policy",
      line: 3,
    });
    expect(result.passages[0]?.similarity).toBeCloseTo(0.8, 5);
  });

  it("returns semantic product matches when there are no lexical search terms", async () => {
    const query = vi.fn(async () => ({
      rows: [{
        product_id: "00000000-0000-4000-8000-000000000004",
        sku: "STORAGE-BIN",
        name: "Storage bin",
        description: "Stackable plastic containers for organizing stock in shelves and storerooms.",
        distance: 0.25,
      }],
    }));
    const client = { query } as unknown as Client;

    const result = await findProducts(
      client,
      "company-alpha",
      "what do we for",
      new Array<number>(1_024).fill(0.25),
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(result.products).toHaveLength(1);
    expect(result.products[0]).toMatchObject({
      sku: "STORAGE-BIN",
      name: "Storage bin",
    });
  });

  it("preserves 1-indexed line numbers across CRLF, preamble lines, and dot/paren numbering", () => {
    const rules = splitPolicyDocument("# Policy\r\n\r\n1. Discounts over 10% need approval.\r\n  2) Returns take 7 days.\r\n");
    expect(rules).toEqual([
      { line: 3, content: "Discounts over 10% need approval." },
      { line: 4, content: "Returns take 7 days." },
    ]);
  });

  it("rejects zero-norm vectors and abstains cleanly if Postgres returns NaN distance", async () => {
    const zeroVector = new Array<number>(1_024).fill(0);
    expect(() => vectorLiteral(zeroVector)).toThrow(/zero vector/i);
    await expect(embedSearchQuestion("discount", async () => [zeroVector])).rejects.toThrow(/zero vector/i);

    const query = vi.fn(async () => ({
      rows: [{
        document_id: "policy-a",
        title: "Sales Policy",
        line: 3,
        content: "Rule text.",
        distance: Number.NaN,
      }],
    }));
    const client = { query } as unknown as Client;
    const result = await searchSalesPolicy(client, "company-alpha", new Array<number>(1_024).fill(0.25));
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
  });

  it("enforces the exact similarity threshold boundary", async () => {
    const atThreshold = {
      document_id: "policy-a",
      title: "Sales Policy",
      line: 3,
      content: "Exact boundary rule.",
      distance: 1 - POLICY_SIMILARITY_THRESHOLD,
    };
    const belowThreshold = {
      document_id: "policy-a",
      title: "Sales Policy",
      line: 4,
      content: "Slightly below boundary rule.",
      distance: 1 - (POLICY_SIMILARITY_THRESHOLD - 0.01),
    };
    const query = vi.fn(async () => ({ rows: [atThreshold, belowThreshold] }));
    const client = { query } as unknown as Client;

    const result = await searchSalesPolicy(client, "company-alpha", new Array<number>(1_024).fill(0.25));
    expect(result.abstained).toBe(false);
    expect(result.passages.map((passage) => passage.line)).toEqual([3]);
  });
});
