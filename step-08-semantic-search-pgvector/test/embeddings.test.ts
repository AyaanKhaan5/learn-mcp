import { describe, expect, it } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  testEmbed,
  testEmbedder,
} from "../src/embeddings";

describe("embeddings", () => {
  it("creates deterministic test vectors with 1,024 dimensions", async () => {
    const [first] = await testEmbedder(["discount approval"]);
    expect(first).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(testEmbed("discount approval")).toEqual(first);
  });

  it("creates a different vector for different text", () => {
    expect(testEmbed("discount approval")).not.toEqual(testEmbed("cold storage"));
  });
});
