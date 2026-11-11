import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { runGameplanCli } from "./cli-runtime.js";

const buildDirectory = path.dirname(fileURLToPath(import.meta.url));
const appHtml = await readFile(path.join(buildDirectory, "app.html"), "utf8");

const result = await runGameplanCli({
  appHtml,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
});

process.exitCode = result.exitCode;
