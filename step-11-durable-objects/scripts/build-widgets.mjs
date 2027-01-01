import { build } from "esbuild";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const widgetsDir = join(scriptDir, "..", "src", "widgets");
const generatedFile = join(scriptDir, "..", "src", "generated", "widgets.ts");
const entries = (await readdir(widgetsDir))
  .filter((name) => name.endsWith(".tsx"))
  .sort();

if (entries.length === 0) {
  throw new Error(`No React widget entry points found in ${widgetsDir}.`);
}

const resources = {};

for (const entry of entries) {
  const entryPath = join(widgetsDir, entry);
  const widgetName = basename(entry, extname(entry));
  const uri = `ui://stockroom/${widgetName}.html`;
  const result = await build({
    entryPoints: [entryPath],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    legalComments: "none",
    write: false,
    outfile: `${widgetName}.js`,
  });
  const script = result.outputFiles[0]?.text;
  if (!script) {
    throw new Error(`The widget bundle for ${entry} was empty.`);
  }

  resources[uri] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    "<style>html,body,#root{margin:0;min-height:100%;background:transparent}body{font:14px system-ui,sans-serif}</style>",
    "</head>",
    '<body><div id="root"></div>',
    `<script>${script.replace(/<\/script/gi, "<\\/script")}</script>`,
    "</body>",
    "</html>",
  ].join("");
}

await mkdir(dirname(generatedFile), { recursive: true });
await writeFile(
  generatedFile,
  `export const widgetResources = ${JSON.stringify(resources, null, 2)} as const;\n`,
);
console.log(`Built ${entries.length} self-contained MCP widget resource(s).`);
