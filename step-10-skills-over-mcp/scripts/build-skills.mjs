import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const skillFile = join(scriptDir, "..", "skills", "monthly-sales-review", "SKILL.md");
const generatedFile = join(scriptDir, "..", "src", "generated", "skills.ts");
const skill = await readFile(skillFile, "utf8");

await mkdir(dirname(generatedFile), { recursive: true });
await writeFile(
  generatedFile,
  `export const monthlySalesReviewSkill = ${JSON.stringify(skill)};\n`,
);
console.log("Built the versioned monthly-sales-review skill resource.");
