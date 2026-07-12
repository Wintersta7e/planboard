import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The server hands over ONE file, so the fonts have to travel inside it. They live in their own
// source file (a 100KB base64 blob would drown app.html) and are inlined here, which keeps the
// built page self-contained: no CDN, no network call, nothing to rot when a project is archived.
const FONT_MARKER = "/* @inline fonts.css */";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "src");
const destinationDir = path.join(root, "dist");

const appHtml = await readFile(path.join(sourceDir, "app.html"), "utf8");
const fontCss = await readFile(path.join(sourceDir, "fonts.css"), "utf8");

if (!appHtml.includes(FONT_MARKER)) {
  throw new Error(`src/app.html is missing the ${FONT_MARKER} marker`);
}

await mkdir(destinationDir, { recursive: true });
await writeFile(
  path.join(destinationDir, "app.html"),
  appHtml.replace(FONT_MARKER, fontCss),
  "utf8",
);
