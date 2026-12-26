import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { mergeScriptCovs } from "@bcoe/v8-coverage";
import { parse } from "acorn";
import { convert } from "ast-v8-to-istanbul";
import libCoverage from "istanbul-lib-coverage";
import libReport from "istanbul-lib-report";
import reports from "istanbul-reports";

// Adds up what the browser tests ran of the page's code (each tab's counts, left behind by
// e2e/page-counts.ts) and fails below these. A ratchet like the one in vitest.config.ts: they sit
// just under what the suite reaches, so raise them, never lower them.
const THRESHOLDS = { branches: 86, functions: 95, lines: 95, statements: 94 };

const root = path.resolve(import.meta.dirname, "..");
const reportDirectory = path.join(root, "reports", "page-coverage");
const rawDirectory = path.join(reportDirectory, "raw");
const pageDirectory = path.join(root, "src", "app", "page") + path.sep;
const startFile = path.join(root, "src", "app", "main.ts");

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

const names = await readdir(rawDirectory);
const tabs = await Promise.all(names.map((name) => readJson(path.join(rawDirectory, name))));
// Only the page's own script: a test may run a line of its own in the browser.
const scripts = tabs.flat().filter(({ source }) => source?.includes("src/app/main.ts"));
const [code, ...others] = new Set(scripts.map(({ source }) => source));
if (code === undefined) throw new Error("the browser tests left no counts of the page's script");
if (others.length > 0) throw new Error("the browser tests ran different builds of the page");

const map = await readJson(path.join(root, "dist", "app.js.map"));
const url = `file://${path.join(root, "dist", "app.js")}`;
const data = await convert({
  ast: parse(code, { ecmaVersion: "latest", locations: true, sourceType: "script" }),
  code,
  coverage: mergeScriptCovs(scripts.map(({ functions }) => ({ functions, scriptId: "0", url }))),
  // In the page the script starts one line below its tag; the map was made without that line.
  sourceMap: { ...map, mappings: `;${map.mappings}` },
  wrapperLength: 0,
});

// The modules the server shares are measured by the unit tests.
const isPageCode = (file) => file === startFile || file.startsWith(pageDirectory);
const coverageMap = libCoverage.createCoverageMap(
  Object.fromEntries(Object.entries(data).filter(([file]) => isPageCode(file))),
);
const context = libReport.createContext({ coverageMap, dir: reportDirectory });
reports.create("text").execute(context);
reports.create("html").execute(context);

const summary = coverageMap.getCoverageSummary();
const dropped = Object.entries(THRESHOLDS)
  .filter(([measure, least]) => summary[measure].pct < least)
  .map(([measure, least]) => `${measure} ${summary[measure].pct} %, at least ${least} %`);
if (dropped.length > 0) throw new Error(`page coverage dropped: ${dropped.join("; ")}`);
