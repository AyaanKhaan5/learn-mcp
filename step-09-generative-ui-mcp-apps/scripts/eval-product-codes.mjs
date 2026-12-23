import { readFile } from "node:fs/promises";

const EMBEDDING_DIMENSIONS = 1_024;
const data = JSON.parse(await readFile(new URL("../evals/product-codes.json", import.meta.url), "utf8"));
const stopwords = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "does", "do", "for", "from",
  "has", "how", "in", "is", "it", "may", "of", "on", "or", "our", "the", "to", "we",
  "what", "when", "which", "who", "with",
]);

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

const productVectors = data.products.map((product) => testEmbed(product.description));
const results = data.questions.map((question) => {
  const query = testEmbed(question.question);
  const meaning = data.products
    .map((product, index) => ({ sku: product.sku, similarity: cosine(query, productVectors[index]) }))
    .sort((left, right) => right.similarity - left.similarity || left.sku.localeCompare(right.sku))
    .slice(0, 3);
  const code = question.question.match(/\b[A-Z0-9]+(?:-[A-Z0-9]+)+\b/i)?.[0]?.toUpperCase();
  const words = data.products
    .filter((product) => code !== undefined && product.sku.toUpperCase() === code)
    .map((product) => product.sku);
  const candidates = new Map();
  meaning.forEach((product, index) => {
    candidates.set(product.sku, { ...product, vectorRank: index + 1, wordRank: null });
  });
  words.forEach((sku, index) => {
    const candidate = candidates.get(sku);
    if (candidate) candidate.wordRank = index + 1;
    else candidates.set(sku, {
      sku,
      similarity: 0,
      vectorRank: null,
      wordRank: index + 1,
    });
  });
  const hybrid = [...candidates.values()]
    .sort((left, right) => {
      const leftRank = (left.vectorRank ? 1 / (60 + left.vectorRank) : 0)
        + (left.wordRank ? 1 / (60 + left.wordRank) : 0);
      const rightRank = (right.vectorRank ? 1 / (60 + right.vectorRank) : 0)
        + (right.wordRank ? 1 / (60 + right.wordRank) : 0);
      return rightRank - leftRank || right.similarity - left.similarity || left.sku.localeCompare(right.sku);
    })
    .slice(0, 3)
    .map(({ sku }) => sku);

  return {
    question,
    meaningFound: meaning.some(({ sku }) => sku === question.expectedSku),
    wordFound: words.includes(question.expectedSku),
    hybridFound: hybrid.includes(question.expectedSku),
    meaningTop: meaning.map(({ sku }) => sku).join(", "),
    wordTop: words.join(", ") || "(none)",
  };
});

console.log("Product-code retrieval: deterministic test embedder, code lookup beside vector meaning search");
for (const result of results) {
  console.log(
    `${result.meaningFound ? "PASS" : "MISS"} vector; ${result.wordFound ? "PASS" : "MISS"} word; `
    + `${result.hybridFound ? "PASS" : "MISS"} hybrid â€” ${result.question.question}`
    + ` | vector top three: ${result.meaningTop} | code match: ${result.wordTop}`,
  );
}
console.log(
  `Found in top three: vector ${results.filter((result) => result.meaningFound).length}/${results.length}; `
  + `word ${results.filter((result) => result.wordFound).length}/${results.length}; `
  + `hybrid ${results.filter((result) => result.hybridFound).length}/${results.length}`,
);
