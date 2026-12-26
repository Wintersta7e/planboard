import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

// Markup, styles and behavior stay separate in source, but the server still hands over ONE file.
// Bundle the browser modules, then inline them and the generated fonts so an archived project has
// no asset paths, CDN calls or other dependencies that can rot.
const INDENT_WIDTH = 6;
const INLINE_INDENT = " ".repeat(INDENT_WIDTH);

const root = path.resolve(import.meta.dirname, "..");
const sourceDirectory = path.join(root, "src");
const destinationDirectory = path.join(root, "dist");

const replaceOnce = (source, { marker, owner, replacement }) => {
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
  outfile: path.join(destinationDirectory, "app.js"),
  platform: "browser",
  // Written beside the page, not into it: the coverage report reads it, a user never does.
  sourcemap: "external",
  target: ["es2022"],
  write: false,
});
const appJs = bundled.outputFiles.find((file) => file.path.endsWith(".js"))?.text;
const sourceMap = bundled.outputFiles.find((file) => file.path.endsWith(".map"))?.text;
if (appJs === undefined || sourceMap === undefined)
  throw new Error("browser bundle produced no JavaScript output");

const STYLE_MARKER = "/* @inline app.css */";
const SCRIPT_MARKER = "/* @inline app.js */";
const FONT_MARKER = "/* @inline fonts.css */";

const styled = replaceOnce(appCss, {
  marker: FONT_MARKER,
  owner: "src/app.css",
  replacement: fontCss.trimEnd(),
}).replaceAll("</style", String.raw`<\/style`);
let builtHtml = replaceOnce(appHtml, {
  marker: `${INLINE_INDENT}${STYLE_MARKER}`,
  owner: "src/app.html",
  replacement: indent(styled),
});
// The script goes in unindented: esbuild writes a \n inside a template literal as a real line
// break, so an indent would land inside text the user reads.
builtHtml = replaceOnce(builtHtml, {
  marker: `${INLINE_INDENT}${SCRIPT_MARKER}`,
  owner: "src/app.html",
  replacement: appJs.trimEnd().replaceAll("</script", String.raw`<\/script`),
});

await mkdir(destinationDirectory, { recursive: true });
await writeFile(path.join(destinationDirectory, "app.html"), builtHtml, "utf8");
await writeFile(path.join(destinationDirectory, "app.js.map"), sourceMap, "utf8");
