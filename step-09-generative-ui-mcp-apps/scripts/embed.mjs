import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;
const TEST_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "before", "by", "can", "does", "do", "for",
  "from", "has", "how", "in", "is", "it", "may", "of", "on", "or", "our", "the", "to",
  "we", "what", "when", "which", "who", "with",
]);

const mode = process.env.EMBEDDINGS_MODE ?? "workers-ai";
if (!["test", "workers-ai"].includes(mode)) {
  throw new Error("EMBEDDINGS_MODE must be test or workers-ai.");
}

const policies = [
  {
    orgId: "company-alpha",
    documentId: "company-alpha-sales-policy",
    title: "Company Alpha Sales Policy",
    file: "company-alpha.md",
    databaseUrl: process.env.MIGRATION_SHARED_DATABASE_URL,
  },
  {
    orgId: "company-beta",
    documentId: "company-beta-sales-policy",
    title: "Company Beta Sales Policy",
    file: "company-beta.md",
    databaseUrl: process.env.MIGRATION_ENTERPRISE_DATABASE_URL,
  },
];

function hashText(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function testEmbed(text) {
  const tokens = (text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])
    .map((token) => {
      if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
      if (token.length > 5 && token.endsWith("ed")) return token.slice(0, -2).replace(/e$/, "");
      if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3).replace(/e$/, "");
      if (token.length > 4 && token.endsWith("s") && !token.endsWith("-s")) return token.slice(0, -1);
      return token;
    })
    .filter((token) => !TEST_STOPWORDS.has(token));
  const vector = new Array(EMBEDDING_DIMENSIONS).fill(0);
  for (const token of tokens) {
    const hash = hashText(token);
    vector[hash % EMBEDDING_DIMENSIONS] += (hash & 0x80000000) === 0 ? 1 : -1;
  }
  let length = 0;
  for (const value of vector) length += value * value;
  length = Math.sqrt(length);
  return length > 0 ? vector.map((value) => value / length) : vector;
}

function assertVectors(vectors, count) {
  if (vectors.length !== count) {
    throw new Error(`Embedding service returned ${vectors.length} vectors for ${count} passages.`);
  }
  for (const [index, vector] of vectors.entries()) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding ${index + 1} has ${Array.isArray(vector) ? vector.length : 0} numbers; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
  }
  return vectors;
}

async function embed(texts) {
  if (mode === "test") return assertVectors(texts.map(testEmbed), texts.length);

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!accountId?.trim()) throw new Error("Set CLOUDFLARE_ACCOUNT_ID in .secrets/embeddings.env.");
  if (!token?.trim()) throw new Error("Set WORKERS_AI_API_TOKEN in .secrets/embeddings.env.");

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${EMBEDDING_MODEL}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!response.ok) {
    throw new Error(`Workers AI embedding failed with HTTP ${response.status}.`);
  }

  const payload = await response.json();
  if (!payload || payload.success !== true || !payload.result || !Array.isArray(payload.result.data)) {
    throw new Error("Workers AI bge-m3 returned no embedding data.");
  }
  return assertVectors(payload.result.data, texts.length);
}

function splitPassages(markdown) {
  return markdown
    .split(/\r?\n/)
    .map((line, index) => {
      const match = /^\s*\d+[.)]\s+(.+?)\s*$/.exec(line);
      return match ? { line: index + 1, content: match[1] } : null;
    })
    .filter((passage) => passage !== null);
}

for (const policy of policies) {
  if (!policy.databaseUrl?.trim()) {
    throw new Error(`Set MIGRATION_${policy.orgId === "company-alpha" ? "SHARED" : "ENTERPRISE"}_DATABASE_URL.`);
  }

  const policyUrl = new URL(`../policies/${policy.file}`, import.meta.url);
  const markdown = await readFile(policyUrl, "utf8");
  const passages = splitPassages(markdown);
  if (passages.length === 0) throw new Error(`No numbered rules found in ${policy.file}.`);

  const embeddings = await embed(passages.map((passage) => passage.content));
  const client = new Client({ connectionString: policy.databaseUrl });

  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [policy.orgId]);
    await client.query(
      "DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2",
      [policy.orgId, policy.documentId],
    );
    await client.query(
      "INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)",
      [policy.orgId, policy.documentId, policy.title],
    );

    for (let index = 0; index < passages.length; index += 1) {
      const passage = passages[index];
      const vector = `[${embeddings[index].join(",")}]`;
      await client.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [policy.orgId, policy.documentId, passage.line, passage.content, vector],
      );
    }
    await client.query("COMMIT");

    // Embed product descriptions for demo-stockroom (the copy_demo_sales template)
    // and any org that already has products in this database, deduplicating identical text.
    const productResult = await client.query(
      `SELECT org_id, product_id, description
         FROM products
        WHERE description IS NOT NULL
        ORDER BY org_id, product_id`,
    );
    if (productResult.rows.length > 0) {
      const uniqueDescriptions = [...new Set(productResult.rows.map((row) => row.description))];
      const uniqueVectors = await embed(uniqueDescriptions);
      const vectorByDescription = new Map(
        uniqueDescriptions.map((description, index) => [
          description,
          `[${uniqueVectors[index].join(",")}]`,
        ]),
      );

      const byOrg = new Map();
      for (const row of productResult.rows) {
        if (!byOrg.has(row.org_id)) byOrg.set(row.org_id, []);
        byOrg.get(row.org_id).push(row);
      }

      for (const [orgId, rows] of byOrg.entries()) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        for (const product of rows) {
          await client.query(
            `UPDATE products
                SET description_embedding = $3::vector
              WHERE org_id = $1
                AND product_id = $2`,
            [orgId, product.product_id, vectorByDescription.get(product.description)],
          );
        }
        await client.query("COMMIT");
      }
      console.log(
        `Embedded ${passages.length} sales policy rules for ${policy.orgId} and ${productResult.rows.length} product description row(s) (${uniqueDescriptions.length} unique) across ${byOrg.size} org(s).`,
      );
    } else {
      console.log(`Embedded ${passages.length} sales policy rules for ${policy.orgId} (no products found).`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
