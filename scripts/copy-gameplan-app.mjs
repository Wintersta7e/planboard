import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

// Markup, styles and behavior stay separate in source, but the server still hands over ONE file.
// Bundle the browser modules, then inline them and the generated fonts so an archived project has
// no asset paths, CDN calls or other dependencies that can rot.
const INLINE_INDENT = " ".repeat(6);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDirectory = path.join(root, "src");
const destinationDirectory = path.join(root, "dist");

const replaceOnce = (source, marker, replacement, owner) => {
  const first = source.indexOf(marker);
  if (first === -1) throw new Error(`${owner} is missing the ${marker.trim()} marker`);
  if (source.includes(marker, first + marker.length)) {
    throw new Error(`${owner} contains the ${marker.trim()} marker more than once`);
  }
  return `${source.slice(0, first)}${replacement}${source.slice(first + marker.length)}`;
};

const indent = (source) =>
  source
    .trimEnd()
    .split("\n")
    .map((line) => `${INLINE_INDENT}${line}`)
    .join("\n");

const [appHtml, appCss, fontCss] = await Promise.all([
  readFile(path.join(sourceDirectory, "app.html"), "utf8"),
  readFile(path.join(sourceDirectory, "app.css"), "utf8"),
  readFile(path.join(sourceDirectory, "fonts.css"), "utf8"),
]);
const bundled = await build({
  bundle: true,
  entryPoints: [path.join(sourceDirectory, "app", "main.ts")],
  format: "iife",
  legalComments: "none",
  logLevel: "silent",
  platform: "browser",
  target: ["es2022"],
  write: false,
});
const appJs = bundled.outputFiles[0]?.text;
if (appJs === undefined) throw new Error("browser bundle produced no JavaScript output");

const STYLE_MARKER = "/* @inline app.css */";
const SCRIPT_MARKER = "/* @inline app.js */";
const FONT_MARKER = "/* @inline fonts.css */";

const styled = replaceOnce(appCss, FONT_MARKER, fontCss.trimEnd(), "src/app.css").replaceAll(
  "</style",
  String.raw`<\/style`,
);
let builtHtml = replaceOnce(
  appHtml,
  `${INLINE_INDENT}${STYLE_MARKER}`,
  indent(styled),
  "src/app.html",
);
// The script goes in unindented: esbuild writes a \n inside a template literal as a real line
// break, so an indent would land inside text the user reads.
builtHtml = replaceOnce(
  builtHtml,
  `${INLINE_INDENT}${SCRIPT_MARKER}`,
  appJs.trimEnd().replaceAll("</script", String.raw`<\/script`),
  "src/app.html",
);

await mkdir(destinationDirectory, { recursive: true });
await writeFile(path.join(destinationDirectory, "app.html"), builtHtml, "utf8");
