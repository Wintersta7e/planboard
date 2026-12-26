import { readFile } from "node:fs/promises";
import path from "node:path";

import { runGameplanEntry } from "./cli-runtime.js";

const buildDirectory = import.meta.dirname;
const appHtml = await readFile(path.join(buildDirectory, "app.html"), "utf8");

await runGameplanEntry({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
});
