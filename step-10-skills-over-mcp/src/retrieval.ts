import type { Client } from "pg";
import * as z from "zod";
import type { Embedder } from "./embeddings";

// Tuned against real @cf/baai/bge-m3 scores in evals/retrieval.json (off-topic <= 0.508, answerable >= 0.732).
export const POLICY_SIMILARITY_THRESHOLD = 0.62;
export const MAX_POLICY_DOCUMENT_CHARACTERS = 32_000;
export const MAX_POLICY_DOCUMENT_RULES = 100;

export interface PolicyRule {
  line: number;
  content: string;
}

export class PolicyDocumentError extends Error {}

export const AddPolicyDocumentOutputSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  replaced: z.boolean(),
  passageCount: z.number().int().positive(),
});

export function splitPolicyDocument(document: string): PolicyRule[] {
  if (document.length > MAX_POLICY_DOCUMENT_CHARACTERS) {
    throw new PolicyDocumentError(`Document is too large. Keep it to ${MAX_POLICY_DOCUMENT_CHARACTERS.toLocaleString()} characters or fewer.`);
  }

  const rules = document
    .split(/\r?\n/)
    .map((line, index) => {
      const match = /^\s*\d+[.)]\s+(.+?)\s*$/.exec(line);
      return match ? { line: index + 1, content: match[1] } : null;
    })
    .filter((rule): rule is PolicyRule => rule !== null);

  if (rules.length === 0) {
    throw new PolicyDocumentError("Document must contain numbered rules, one rule per line (for example, '1. Discount limits').");
  }
  if (rules.length > MAX_POLICY_DOCUMENT_RULES) {
    throw new PolicyDocumentError(`Document has too many rules. Include no more than ${MAX_POLICY_DOCUMENT_RULES}.`);
  }
  if (rules.some((rule) => rule.content.length > 2_000)) {
    throw new PolicyDocumentError("A policy rule is too long. Keep each numbered rule to 2,000 characters or fewer.");
  }

  return rules;
}

export function vectorLiteral(vector: number[]): string {
  if (vector.length !== 1_024 || vector.some((value) => !Number.isFinite(value))) {
    throw new Error("Search embedding must contain exactly 1,024 finite numbers.");
  }
  let normSq = 0;
  for (const value of vector) normSq += value * value;
  if (normSq === 0) {
    throw new Error("Search embedding must not be a zero vector.");
  }
  return `[${vector.join(",")}]`;
}

export async function embedSearchQuestion(question: string, embed: Embedder): Promise<number[]> {
  const [queryEmbedding] = await embed([question]);
  if (!queryEmbedding) {
    throw new Error("The embedding model must return one query vector with exactly 1,024 finite numbers.");
  }
  vectorLiteral(queryEmbedding);
  return queryEmbedding;
}

export async function embedPolicyRules(rules: PolicyRule[], embed: Embedder): Promise<number[][]> {
  const vectors = await embed(rules.map((rule) => rule.content));
  if (vectors.length !== rules.length) {
    throw new Error(`Embedding model returned ${vectors.length} vectors for ${rules.length} policy rules.`);
  }
  for (const vector of vectors) {
    vectorLiteral(vector);
  }
  return vectors;
}

const PolicyPassageRowSchema = z.object({
  document_id: z.string(),
  title: z.string(),
  line: z.number().int().positive(),
  content: z.string(),
  distance: z.number(),
});

const ProductDescriptionRowSchema = z.object({
  product_id: z.string(),
  sku: z.string(),
  name: z.string(),
  description: z.string(),
  distance: z.number(),
});

const PRODUCT_SEARCH_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "does", "do", "find", "for",
  "from", "has", "how", "in", "is", "it", "item", "may", "of", "on", "or", "our",
  "product", "show", "sku", "the", "to", "we", "what", "when", "which", "who", "with",
]);

export const PolicySearchOutputSchema = z.object({
  passages: z.array(z.object({
    documentId: z.string(),
    document: z.string(),
    line: z.number().int().positive(),
    content: z.string(),
    similarity: z.number().min(-1).max(1),
  })),
  abstained: z.boolean(),
  message: z.string().nullable(),
});

export const ProductSearchOutputSchema = z.object({
  products: z.array(z.object({
    productId: z.uuid(),
    sku: z.string(),
    name: z.string(),
    description: z.string(),
    similarity: z.number().min(-1).max(1),
  })),
});

export async function searchSalesPolicy(
  client: Client,
  orgId: string,
  queryEmbedding: number[],
) {
  const result = await client.query(
    `SELECT p.document_id, d.title, p.line, p.content,
            (p.embedding <=> $2::vector)::float8 AS distance
       FROM public.policy_passages p
       JOIN public.policy_documents d
         ON d.org_id = p.org_id
        AND d.document_id = p.document_id
      WHERE p.org_id = $1
      ORDER BY p.embedding <=> $2::vector
      LIMIT 3`,
    [orgId, vectorLiteral(queryEmbedding)],
  );
  const rows = z.array(PolicyPassageRowSchema).parse(
    result.rows.filter((row: unknown) =>
      typeof row === "object"
      && row !== null
      && "distance" in row
      && typeof row.distance === "number"
      && Number.isFinite(row.distance),
    ),
  );
  const passages = rows
    .map((row) => ({
      documentId: row.document_id,
      document: row.title,
      line: row.line,
      content: row.content,
      similarity: Math.max(-1, Math.min(1, 1 - row.distance)),
    }))
    .filter((passage) => passage.similarity >= POLICY_SIMILARITY_THRESHOLD);
  const abstained = passages.length === 0;

  return PolicySearchOutputSchema.parse({
    passages,
    abstained,
    message: abstained
      ? "The policies do not cover this question. Say that plainly and do not answer from general knowledge."
      : null,
  });
}

export async function findProducts(
  client: Client,
  orgId: string,
  question: string,
  queryEmbedding: number[],
) {
  const vectorResult = await client.query(
    `SELECT product_id::text AS product_id, sku, name, description,
            (description_embedding <=> $2::vector)::float8 AS distance
       FROM public.products
      WHERE org_id = $1
        AND description_embedding IS NOT NULL
      ORDER BY description_embedding <=> $2::vector
      LIMIT 3`,
    [orgId, vectorLiteral(queryEmbedding)],
  );
  const vectorRows = z.array(ProductDescriptionRowSchema).parse(vectorResult.rows);
  const terms = (question.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((term) => !PRODUCT_SEARCH_STOPWORDS.has(term));

  const lexicalRows = terms.length === 0
    ? []
    : z.array(ProductDescriptionRowSchema).parse((await client.query(
      `SELECT product_id::text AS product_id, sku, name, description,
              (description_embedding <=> $2::vector)::float8 AS distance
         FROM public.products
        WHERE org_id = $1
          AND description_embedding IS NOT NULL
          AND to_tsvector('simple', concat_ws(' ', sku, name, description))
              @@ to_tsquery('simple', $3)
        ORDER BY ts_rank_cd(
          to_tsvector('simple', concat_ws(' ', sku, name, description)),
          to_tsquery('simple', $3)
        ) DESC, description_embedding <=> $2::vector
        LIMIT 3`,
      [
        orgId,
        vectorLiteral(queryEmbedding),
        terms.join(" | "),
      ],
    )).rows);

  const candidates = new Map<string, {
    row: z.infer<typeof ProductDescriptionRowSchema>;
    vectorRank: number | null;
    lexicalRank: number | null;
  }>();
  vectorRows.forEach((row, index) => {
    candidates.set(row.product_id, { row, vectorRank: index + 1, lexicalRank: null });
  });
  lexicalRows.forEach((row, index) => {
    const candidate = candidates.get(row.product_id);
    if (candidate) candidate.lexicalRank = index + 1;
    else candidates.set(row.product_id, { row, vectorRank: null, lexicalRank: index + 1 });
  });

  return ProductSearchOutputSchema.parse({
    products: [...candidates.values()]
      .sort((left, right) => {
        const leftRank = (left.vectorRank ? 1 / (60 + left.vectorRank) : 0)
          + (left.lexicalRank ? 1 / (60 + left.lexicalRank) : 0);
        const rightRank = (right.vectorRank ? 1 / (60 + right.vectorRank) : 0)
          + (right.lexicalRank ? 1 / (60 + right.lexicalRank) : 0);
        return rightRank - leftRank
          || left.row.distance - right.row.distance
          || left.row.sku.localeCompare(right.row.sku);
      })
      .slice(0, 3)
      .map(({ row }) => ({
        productId: row.product_id,
        sku: row.sku,
        name: row.name,
        description: row.description,
        similarity: Math.max(-1, Math.min(1, 1 - row.distance)),
      })),
  });
}
