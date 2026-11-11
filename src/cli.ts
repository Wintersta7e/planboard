import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runGameplanEntry } from "./cli-runtime.js";

const buildDirectory = path.dirname(fileURLToPath(import.meta.url));
const appHtml = await readFile(path.join(buildDirectory, "app.html"), "utf8");

await runGameplanEntry({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
});
