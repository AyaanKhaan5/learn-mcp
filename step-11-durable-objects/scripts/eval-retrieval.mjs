import { readFile } from "node:fs/promises";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1_024;
const mode = process.env.EMBEDDINGS_MODE ?? "workers-ai";
const evaluationUrl = new URL("../evals/retrieval.json", import.meta.url);
const evaluation = JSON.parse(await readFile(evaluationUrl, "utf8"));
const stopwords = new Set([
  "a", "an", "and", "are", "as", "at", "be", "before", "by", "can", "does", "do", "for",
  "from", "has", "how", "in", "is", "it", "may", "of", "on", "or", "our", "the", "to",
  "we", "what", "when", "which", "who", "with",
]);

if (!["test", "workers-ai"].includes(mode)) {
  throw new Error("EMBEDDINGS_MODE must be test or workers-ai.");
}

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
    .filter((token) => !stopwords.has(token));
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
    throw new Error(`Embedding service returned ${vectors.length} vectors for ${count} texts.`);
  }
  for (const [index, vector] of vectors.entries()) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS
      || vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`Embedding ${index + 1} must contain exactly ${EMBEDDING_DIMENSIONS} finite numbers.`);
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
  if (!response.ok) throw new Error(`Workers AI embedding failed with HTTP ${response.status}.`);
  const payload = await response.json();
  if (!payload || payload.success !== true || !Array.isArray(payload.result?.data)) {
    throw new Error("Workers AI bge-m3 returned no embedding data.");
  }
  return assertVectors(payload.result.data, texts.length);
}

function splitPolicy(markdown) {
  return markdown
    .split(/\r?\n/)
    .map((line, index) => {
      const match = /^\s*(\d+)\.\s+(.+?)\s*$/.exec(line);
      return match ? { line: index + 1, content: match[2] } : null;
    })
    .filter((rule) => rule !== null);
}

function cosine(left, right) {
  let dot = 0;
  let leftLength = 0;
  let rightLength = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftLength += left[index] * left[index];
    rightLength += right[index] * right[index];
  }
  const denominator = Math.sqrt(leftLength * rightLength);
  return denominator === 0 ? 0 : dot / denominator;
}

const corpus = [];
const questions = [];
for (const company of evaluation.companies) {
  const policyUrl = new URL(company.policyFile, evaluationUrl);
  const markdown = await readFile(policyUrl, "utf8");
  const passages = splitPolicy(markdown).map((passage) => ({
    ...passage,
    documentId: company.documentId,
    orgId: company.orgId,
  }));
  corpus.push(...passages.map((passage) => ({ ...passage, text: passage.content })));
  questions.push(...company.questions.map((question) => ({
    ...question,
    orgId: company.orgId,
  })));
}

const allTexts = [...corpus.map(({ text }) => text), ...questions.map(({ question }) => question)];
const vectors = await embed(allTexts);
const passageVectors = vectors.slice(0, corpus.length);
const questionVectors = vectors.slice(corpus.length);

let answerableCount = 0;
let foundInTopThree = 0;
let abstentionCount = 0;
let correctAbstentions = 0;

const activeThreshold = mode === "test" && typeof evaluation.testThreshold === "number"
  ? evaluation.testThreshold
  : evaluation.threshold;

for (const [index, question] of questions.entries()) {
  const ranked = corpus
    .map((passage, passageIndex) => ({
      ...passage,
      similarity: cosine(questionVectors[index], passageVectors[passageIndex]),
    }))
    .filter((passage) => passage.orgId === question.orgId)
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, evaluation.topK);
  const abstained = !ranked[0] || ranked[0].similarity < activeThreshold;

  if (question.expected === "abstain") {
    abstentionCount += 1;
    if (abstained) correctAbstentions += 1;
    console.log(
      `${abstained ? "PASS" : "FAIL"} ${question.id}: expected abstain; top similarity ${ranked[0]?.similarity.toFixed(3) ?? "none"}`,
    );
    continue;
  }

  answerableCount += 1;
  const found = ranked.some((passage) =>
    passage.documentId === question.expected.documentId
    && passage.line === question.expected.line
    && passage.similarity >= activeThreshold,
  );
  if (found) foundInTopThree += 1;
  console.log(
    `${found ? "PASS" : "FAIL"} ${question.id}: expected ${question.expected.documentId}:${question.expected.line}; top ${ranked
      .map((passage) => `${passage.documentId}:${passage.line}=${passage.similarity.toFixed(3)}`)
      .join(", ")}`,
  );
}

console.log(`Mode: ${mode}; cosine similarity threshold: ${activeThreshold}`);
console.log(`Found in top three: ${foundInTopThree}/${answerableCount}`);
console.log(`Correct abstentions: ${correctAbstentions}/${abstentionCount}`);

if (
  foundInTopThree < evaluation.minimumFoundInTopThree
  || correctAbstentions < evaluation.minimumCorrectAbstentions
) {
  process.exitCode = 1;
}
