import { readFile } from "node:fs/promises";
import path from "node:path";

import { runPlanboardEntry } from "./cli-runtime.js";

const buildDirectory = import.meta.dirname;
const appHtml = await readFile(path.join(buildDirectory, "app.html"), "utf8");

await runPlanboardEntry({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
});
