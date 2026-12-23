export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1_024;

export type Embedder = (texts: string[]) => Promise<number[][]>;

function assertEmbeddings(textCount: number, vectors: number[][]): number[][] {
  if (vectors.length !== textCount) {
    throw new Error(`Embedding model returned ${vectors.length} vectors for ${textCount} texts.`);
  }

  for (const [index, vector] of vectors.entries()) {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding ${index + 1} has ${vector.length} numbers; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
  }

  return vectors;
}

export async function embedWithWorkersAI(ai: Ai, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const result = await ai.run(EMBEDDING_MODEL, { text: texts });
  if (!("data" in result) || !Array.isArray(result.data)) {
    throw new Error("Workers AI bge-m3 returned no embedding data.");
  }

  return assertEmbeddings(texts.length, result.data);
}

function hashText(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const TEST_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "before", "by", "can", "does", "do", "for",
  "from", "has", "how", "in", "is", "it", "may", "of", "on", "or", "our", "the", "to",
  "we", "what", "when", "which", "who", "with",
]);

function testTokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])
    .map((token) => {
      if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
      if (token.length > 5 && token.endsWith("ed")) {
        return token.slice(0, -2).replace(/e$/, "");
      }
      if (token.length > 5 && token.endsWith("ing")) {
        return token.slice(0, -3).replace(/e$/, "");
      }
      if (token.length > 4 && token.endsWith("s") && !token.endsWith("-s")) {
        return token.slice(0, -1);
      }
      return token;
    })
    .filter((token) => !TEST_STOPWORDS.has(token));
}

export function testEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const token of testTokens(text)) {
    const hash = hashText(token);
    const index = hash % EMBEDDING_DIMENSIONS;
    vector[index] += (hash & 0x80000000) === 0 ? 1 : -1;
  }

  let length = 0;
  for (const value of vector) length += value * value;
  length = Math.sqrt(length);
  if (length > 0) {
    for (let index = 0; index < vector.length; index += 1) vector[index] /= length;
  }
  return vector;
}

export const testEmbedder: Embedder = async (texts) =>
  assertEmbeddings(texts.length, texts.map(testEmbed));

export function createEmbedder(mode: "test" | "workers-ai", ai?: Ai): Embedder {
  if (mode === "test") return testEmbedder;
  if (!ai) throw new Error("The Workers AI binding is required for real embeddings.");
  return (texts) => embedWithWorkersAI(ai, texts);
}
