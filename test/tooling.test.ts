import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import { temporaryDirectory } from "./helpers.js";
import {
  checked,
  hasScripts,
  isNumber,
  isRecord,
  isString,
  listOf,
  optional,
  parseChecked,
  recordOf,
  shapeOf,
} from "./shapes.js";

const readRepositoryFile = (file: string): string =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const readScripts = (): Record<string, string> =>
  parseChecked(readRepositoryFile("package.json"), hasScripts, "a package with scripts").scripts;

interface Project {
  compilerOptions?: Record<string, unknown> | undefined;
  exclude?: string[] | undefined;
  include?: string[] | undefined;
}

const isProject = shapeOf<Project>({
  compilerOptions: optional(isRecord),
  exclude: optional(listOf(isString)),
  include: optional(listOf(isString)),
});

const readProject = (file: string): Project =>
  parseChecked(readRepositoryFile(file), isProject, "a compiler project");

interface LockEntry {
  version?: string | undefined;
}

const isLockEntry = shapeOf<LockEntry>({ version: optional(isString) });
const isLock = shapeOf<{ packages: Record<string, LockEntry> }>({
  packages: recordOf(isLockEntry),
});

const isPatched = (version: string): boolean => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return major > 11 || (major === 11 && (minor > 0 || patch >= 1));
};

// The first ESLint instance in a run imports every plugin the config names; on a Windows-mounted
// checkout that alone took about 40 s. Shuffling decides which ESLint test pays it, so all get this.
const ESLINT_TIMEOUT_MS = 120_000;

describe("tooling configuration", () => {
  it("pins every installed package to an exact version", () => {
    expect.hasAssertions();
    expect(readRepositoryFile(".npmrc").split(/\r?\n/v)).toContain("save-exact=true");
  });

  // Minimatch below 11.0.1 carries a moderate advisory, and the linters still cap it at 10.
  it("forces every installed minimatch past its advisory", () => {
    expect.hasAssertions();

    const manifest = parseChecked(readRepositoryFile("package.json"), isRecord, "a package");
    const overrides = checked(manifest["overrides"], isRecord, "overrides");

    expect(overrides["minimatch"]).toMatch(/^\d+\.\d+\.\d+$/v);

    const lock = parseChecked(readRepositoryFile("package-lock.json"), isLock, "a lock file");
    const versions = Object.entries(lock.packages)
      .filter(
        ([key]) => key === "node_modules/minimatch" || key.endsWith("/node_modules/minimatch"),
      )
      .map(([key, entry]) => `${key}@${entry.version ?? "?"}`);
    process.stdout.write(`minimatch lock entries: ${String(versions.length)}\n`);

    expect(versions.length).toBeGreaterThan(0);

    expect(versions.filter((entry) => !isPatched(entry.split("@").at(-1) ?? ""))).toStrictEqual([]);
  });

  it("turns on the stricter compiler flags for every project", () => {
    expect.hasAssertions();

    const base = readProject("tsconfig.base.json");

    expect(base.compilerOptions).toMatchObject({
      allowUnreachableCode: false,
      allowUnusedLabels: false,
      erasableSyntaxOnly: true,
      noUncheckedSideEffectImports: true,
    });
  });

  // A silenced deprecation hides the moment the option stops working; take the default instead.
  it.each([
    "tsconfig.base.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "e2e/tsconfig.json",
    "src/app/tsconfig.json",
  ])("silences no compiler deprecation in %s", (file) => {
    expect.hasAssertions();

    const project = readProject(file);
    const options = project.compilerOptions ?? {};

    expect(options).not.toHaveProperty("ignoreDeprecations");
    expect(options["allowSyntheticDefaultImports"]).not.toBe(false);
    expect(options["esModuleInterop"]).not.toBe(false);
  });

  // Node code must not see DOM types; only the browser-driven e2e code may.
  it("keeps DOM types out of the root project and gives them to e2e", () => {
    expect.hasAssertions();

    const root = readProject("tsconfig.json");

    expect(root.compilerOptions?.["lib"]).toStrictEqual(["ES2024"]);
    expect(
      root.include?.filter((entry) => entry.includes("e2e") || entry.includes("playwright")),
    ).toStrictEqual([]);

    const e2e = readProject("e2e/tsconfig.json");

    expect(e2e.compilerOptions?.["lib"]).toStrictEqual(["ES2024", "DOM", "DOM.Iterable"]);

    const scripts = readScripts();

    expect(scripts["typecheck"]).toContain("-p e2e/tsconfig.json");
    expect(scripts["e2e"]).toContain("-c e2e/playwright.config.ts");
  });

  // The browser app has its own DOM-only project; the root program must not type it without DOM.
  it("type-checks the browser app as its own project", () => {
    expect.hasAssertions();

    const root = readProject("tsconfig.json");

    expect(root.exclude).toStrictEqual(["src/app/**"]);

    // Esbuild bundles the browser app; tsc emitting it as well left dead modules in dist/app/.
    const build = readProject("tsconfig.build.json");

    expect(build.exclude).toContain("src/app/**");

    const scripts = readScripts();

    expect(scripts["typecheck"]).toContain("-p src/app/tsconfig.json");
  });

  // A suppression comment that no longer suppresses anything must fail the lint, not linger.
  it(
    "reports unused suppression comments as errors",
    async () => {
      expect.hasAssertions();

      const eslint = new ESLint({ cwd: path.resolve(import.meta.dirname, "..") });
      const found: unknown = await eslint.calculateConfigForFile("src/cli.ts");
      const config = checked(found, isRecord, "a lint configuration");

      expect(config["linterOptions"]).toMatchObject({
        reportUnusedDisableDirectives: 2,
        reportUnusedInlineConfigs: 2,
      });
    },
    ESLINT_TIMEOUT_MS,
  );

  // Findings are fixed in code. The one exception: JSON has no undefined, so the browse reply keeps
  // "parent": null at a root, and only that line in src/browse.ts may silence unicorn/no-null.
  // The scan covers every file the linter reads, found the way the linter finds them.
  it(
    "has no lint suppression comment in any linted file but the ruled one",
    async () => {
      expect.hasAssertions();

      const root = path.resolve(import.meta.dirname, "..");
      const eslint = new ESLint({ cwd: root });
      const candidates = globSync("**/*.{js,mjs,ts}", {
        cwd: root,
        exclude: (name) =>
          name === ".git" || name === "node_modules" || name.endsWith("/node_modules"),
      });
      const scanned = await Promise.all(
        candidates.map(async (file) => ({ file, ignored: await eslint.isPathIgnored(file) })),
      );
      const files = scanned.filter((entry) => !entry.ignored).map((entry) => entry.file);
      const directive = ["eslint", "disable"].join("-");
      const hits = files.flatMap((file) =>
        readRepositoryFile(file)
          .split("\n")
          .filter((line) => line.includes(directive))
          .map((line) => `${file}: ${line.trim()}`),
      );
      const ruled = `src/browse.ts: // ${directive}-next-line unicorn/no-null -- JSON wire value:`;

      expect(files.length, `${String(files.length)} files scanned`).toBeGreaterThan(0);
      expect(hits.map((hit) => hit.startsWith(ruled))).toStrictEqual([true]);
    },
    ESLINT_TIMEOUT_MS,
  );

  // What the linter still lets through: the page asks with the browser's own dialogs. ESLint fails once an entry is no longer needed; this fails once one is added.
  it("keeps every known finding at or below where the list started", () => {
    expect.hasAssertions();

    const hasCount = shapeOf<{ count: number }>({ count: isNumber });
    const known = parseChecked(
      readRepositoryFile("eslint-suppressions.json"),
      recordOf(recordOf(hasCount)),
      "a list of known findings",
    );
    const started = new Map([
      ["src/app/page/columns.ts no-alert", 1],
      ["src/app/page/projects.ts no-alert", 3],
      ["src/app/page/rows.ts no-alert", 1],
      ["src/app/page/sheets.ts no-alert", 2],
    ]);
    const grown = Object.entries(known).flatMap(([file, rules]) =>
      Object.entries(rules)
        .filter(([rule, { count }]) => count > (started.get(`${file} ${rule}`) ?? 0))
        .map(([rule]) => `${file} ${rule}`),
    );

    expect(grown).toStrictEqual([]);
  });
});

const ROOT = path.resolve(import.meta.dirname, "..");

// Runs one of the repo's own tools the way its npm script does, from `cwd`.
const runTool = (
  script: string,
  toolArguments: readonly string[],
  cwd = ROOT,
): { output: string; status: number | null; stdout: string } => {
  const result = spawnSync(process.execPath, [path.join(ROOT, script), ...toolArguments], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    output: `${result.stdout}${result.stderr}`,
    status: result.status,
    stdout: result.stdout,
  };
};

const KNIP = "node_modules/knip/bin/knip.js";
const DEPCRUISE = "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs";
const JSCPD = "node_modules/jscpd/run-jscpd.js";
const CRUISED = ["src", "e2e", "test", "scripts", "bin"];
const STYLELINT = "node_modules/stylelint/bin/stylelint.mjs";

// JSON holds no undefined, so any entry of a parsed list passes.
const isPresent = (value: unknown): value is unknown => value !== undefined;

const hasEntries = shapeOf<{ entry: string[] }>({ entry: listOf(isString) });
const hasIssues = shapeOf<{ issues: unknown[] }>({ issues: listOf(isPresent) });

interface Violation {
  from: string;
  rule: { name: string };
  to: string;
}

interface CruiseSummary {
  error: number;
  totalCruised: number;
  violations: Violation[];
}

const isViolation = shapeOf<Violation>({
  from: isString,
  rule: shapeOf<{ name: string }>({ name: isString }),
  to: isString,
});

const isCruise = shapeOf<{ summary: CruiseSummary }>({
  summary: shapeOf<CruiseSummary>({
    error: isNumber,
    totalCruised: isNumber,
    violations: listOf(isViolation),
  }),
});

interface CopyTotal {
  percentage: number;
  sources: number;
}

const hasCopyTotal = shapeOf<{ total: CopyTotal }>({
  total: shapeOf<CopyTotal>({ percentage: isNumber, sources: isNumber }),
});
const isCopyReport = shapeOf<{ statistics: { total: CopyTotal } }>({ statistics: hasCopyTotal });
const isCopyLimit = shapeOf<{ threshold: number }>({ threshold: isNumber });

const areStyleResults = listOf(
  shapeOf<{ source: string; warnings: unknown[] }>({
    source: isString,
    warnings: listOf(isPresent),
  }),
);

describe("hygiene gates", () => {
  // Both passes: the whole repo, where tests are entries, then only what ships.
  it.each([[[]], [["--strict"]]])(
    "finds no dead file, export or dependency (knip %j)",
    (mode: readonly string[]) => {
      expect.hasAssertions();

      const config = parseChecked(
        readRepositoryFile("knip.json"),
        hasEntries,
        "a knip configuration",
      );
      const { output, status, stdout } = runTool(KNIP, [...mode, "--reporter", "json"]);
      const report = parseChecked(stdout, hasIssues, "a knip report");

      expect(config.entry.length).toBeGreaterThan(0);
      expect({ issues: report.issues, output, status }).toMatchObject({ issues: [], status: 0 });
    },
    120_000,
  );

  it("cruises every module without a forbidden dependency", () => {
    expect.hasAssertions();

    const { output, status, stdout } = runTool(DEPCRUISE, [...CRUISED, "--output-type", "json"]);
    const { summary } = parseChecked(stdout, isCruise, "a dependency report");

    expect(summary.totalCruised).toBeGreaterThan(0);
    expect({ errors: summary.error, output, status }).toMatchObject({ errors: 0, status: 0 });
  }, 120_000);

  // The rule sees paths relative to where it runs, so the fixture tree is built outside the repo.
  it("refuses a Node import from the browser app", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    await mkdir(path.join(directory, "src", "app"), { recursive: true });
    await writeFile(
      path.join(directory, "src", "app", "leak.ts"),
      'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
    );
    await writeFile(path.join(directory, "tsconfig.json"), "{}\n");

    const cruise = ["--config", path.join(ROOT, ".dependency-cruiser.mjs"), "src"];
    const { stdout } = runTool(DEPCRUISE, [...cruise, "--output-type", "json"], directory);
    const { summary } = parseChecked(stdout, isCruise, "a dependency report");

    expect(
      summary.violations.map((violation) => [violation.rule.name, violation.from, violation.to]),
    ).toContainEqual(["app-stays-in-the-browser", "src/app/leak.ts", "fs"]);

    // The JSON reporter always exits 0; the gate's own reporter is what fails the build.
    const gate = runTool(DEPCRUISE, cruise, directory);

    expect(gate.status).not.toBe(0);
    expect(gate.output).toContain("app-stays-in-the-browser");
  }, 120_000);

  it("keeps duplicated code under the threshold", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const { output, status } = runTool(JSCPD, ["--reporters", "json", "--output", directory]);
    const reportText = await readFile(path.join(directory, "jscpd-report.json"), "utf8");
    const { statistics } = parseChecked(reportText, isCopyReport, "a report of copied code");
    const config = parseChecked(readRepositoryFile(".jscpd.json"), isCopyLimit, "a copy limit");

    expect(config).toMatchObject({ minTokens: 50, threshold: 1 });
    expect(statistics.total.sources).toBeGreaterThan(0);
    expect(statistics.total.percentage).toBeLessThanOrEqual(config.threshold);
    expect({ output, status }).toMatchObject({ status: 0 });
  }, 120_000);

  // The generated font file is not linted; the hand-written stylesheet is, with every
  // suppression comment held to account.
  it("lints the stylesheet with no finding", async () => {
    expect.hasAssertions();

    const loaded: unknown = await import(path.join(ROOT, "stylelint.config.mjs"));

    expect(checked(loaded, isRecord, "a module")["default"]).toMatchObject({
      extends: ["stylelint-config-standard"],
      reportDescriptionlessDisables: true,
      reportInvalidScopeDisables: true,
      reportNeedlessDisables: true,
    });

    // With a finding, stylelint prints its report to stderr; the file holds it either way.
    const report = path.join(await temporaryDirectory(), "stylelint.json");
    const { output, status } = runTool(STYLELINT, [
      "--formatter",
      "json",
      "--output-file",
      report,
      "src/app.css",
    ]);
    const results = parseChecked(await readFile(report, "utf8"), areStyleResults, "lint results");

    expect(results.map((result) => path.relative(ROOT, result.source))).toStrictEqual([
      path.join("src", "app.css"),
    ]);
    expect({
      output,
      status,
      warnings: results.flatMap((result) => result.warnings),
    }).toMatchObject({ status: 0, warnings: [] });
  }, 120_000);
});

// The order matters: cheap static gates first, the build before the browser suite that serves it.
const CHECK_STEPS = [
  "format:check",
  "lint",
  "lint:css",
  "typecheck",
  "knip",
  "depcruise",
  "jscpd",
  "test",
  "build",
  "e2e",
];

// Runs the real check script with a stand-in npm that records each step and fails the named one.
const runCheck = async (failing: string): Promise<{ ran: string[]; status: number | null }> => {
  const scripts = readScripts();
  const directory = await temporaryDirectory();
  const log = path.join(directory, "steps.log");
  await writeFile(
    path.join(directory, "npm"),
    '#!/bin/sh\necho "$2" >> "$STEPS_LOG"\n[ "$2" != "$FAILING_STEP" ]\n',
    { mode: 0o755 },
  );
  await writeFile(log, "");
  // The shell npm itself runs scripts with; the stand-in is found through PATH, as npm would be.
  const { status } = spawnSync("/bin/sh", ["-c", scripts["check"] ?? "exit 9"], {
    env: {
      ...process.env,
      FAILING_STEP: failing,
      PATH: `${directory}${path.delimiter}${process.env["PATH"] ?? ""}`,
      STEPS_LOG: log,
    },
  });
  const steps = await readFile(log, "utf8");
  return { ran: steps.split("\n").filter(Boolean), status };
};

describe("the one check command", () => {
  it("chains every gate in order", () => {
    expect.hasAssertions();

    const scripts = readScripts();

    expect(scripts["check"]).toBe(CHECK_STEPS.map((step) => `npm run ${step}`).join(" && "));
  });

  it.each(CHECK_STEPS)("stops with a non-zero exit at a failing %s", async (failing) => {
    expect.hasAssertions();

    const { ran, status } = await runCheck(failing);

    expect({ ran, status }).toStrictEqual({
      ran: CHECK_STEPS.slice(0, CHECK_STEPS.indexOf(failing) + 1),
      status: 1,
    });
  });

  it("runs every gate and exits 0 when all of them pass", async () => {
    expect.hasAssertions();
    await expect(runCheck("")).resolves.toStrictEqual({ ran: CHECK_STEPS, status: 0 });
  });

  // Order-dependent tests show up as failures in some runs instead of hiding behind a fixed order.
  it("runs the unit tests in a shuffled order", async () => {
    expect.hasAssertions();

    const { default: config } = await import("../vitest.config.js");

    expect(config.test?.sequence?.shuffle).toBe(true);
  });

  // The coverage thresholds are a ratchet: these are the values it started from, and none may
  // ever drop below them. The tree helpers are shared with the browser app and pinned on their own.
  it("keeps every coverage threshold at or above where the ratchet started", async () => {
    expect.hasAssertions();

    const { default: config } = await import("../vitest.config.js");
    const thresholds = checked(config.test?.coverage?.thresholds, isRecord, "thresholds");
    const floorsOf = (value: unknown): CoverageFloors =>
      checked(value, isCoverageFloors, "coverage floors");
    const everywhere = floorsOf(thresholds);

    for (const metric of COVERAGE_METRICS) {
      expect(everywhere[metric]).toBeGreaterThanOrEqual(COVERAGE_FLOORS_AT_START.global[metric]);

      for (const file of ["src/http.ts", "src/store.ts"] as const) {
        expect(floorsOf(thresholds[file])[metric]).toBeGreaterThanOrEqual(
          COVERAGE_FLOORS_AT_START[file][metric],
        );
      }
    }

    const treeFloors = floorsOf(thresholds["src/app/tree.ts"]);

    expect(treeFloors.branches).toBeGreaterThanOrEqual(everywhere.branches);
  });
});

const COVERAGE_METRICS = ["branches", "functions", "lines", "statements"] as const;

type CoverageFloors = Record<(typeof COVERAGE_METRICS)[number], number>;

const isCoverageFloors = shapeOf<CoverageFloors>({
  branches: isNumber,
  functions: isNumber,
  lines: isNumber,
  statements: isNumber,
});

const COVERAGE_FLOORS_AT_START = {
  global: { branches: 94, functions: 94, lines: 98, statements: 98 },
  "src/http.ts": { branches: 90, functions: 100, lines: 97, statements: 97 },
  "src/store.ts": { branches: 100, functions: 100, lines: 100, statements: 100 },
} satisfies Record<string, CoverageFloors>;

// The suites that only drive the tools themselves: they exercise nothing in src, so a mutant can
// never change their result and running them per mutant is wasted time.
const ignoredBy = (file: string): string[] => readRepositoryFile(file).split("\n");

const TOOLING_SUITES = ["test/boundaries.test.ts", "test/build.test.ts", "test/tooling.test.ts"];

interface MutationConfig {
  incrementalFile: string;
  thresholds: Record<string, unknown>;
}

// The other settings are compared as they are.
const hasMutationConfig = shapeOf<{ default: MutationConfig }>({
  default: shapeOf<MutationConfig>({ incrementalFile: isString, thresholds: isRecord }),
});

describe("mutation testing", () => {
  it("runs Stryker from the mutation script", () => {
    expect.hasAssertions();

    const scripts = readScripts();

    expect(scripts["mutation"]).toBe("node node_modules/@stryker-mutator/core/bin/stryker.js run");
  });

  it("mutates every unit-tested source under a score floor", async () => {
    expect.hasAssertions();

    const loaded: unknown = await import(path.join(ROOT, "stryker.config.mjs"));
    const { default: config } = checked(loaded, hasMutationConfig, "a mutation configuration");

    expect(config).toMatchObject({
      checkers: ["typescript"],
      incremental: true,
      mutate: ["src/**/*.ts", "!src/app/main.ts", "!src/app/page/**"],
      testRunner: "vitest",
      vitest: { configFile: "vitest.mutation.config.ts" },
    });
    expect(config.incrementalFile.startsWith("reports/")).toBe(true);
    expect(config.thresholds["break"]).toBeTypeOf("number");
    expect(config.thresholds["break"]).toBeGreaterThanOrEqual(1);
  });

  it("leaves the tooling suites out of the mutation run only", async () => {
    expect.hasAssertions();

    const { default: base } = await import("../vitest.config.js");
    const { default: mutation } = await import("../vitest.mutation.config.js");

    expect(mutation.test?.include).toStrictEqual(base.test?.include);
    expect(mutation.test?.exclude).toStrictEqual(expect.arrayContaining(TOOLING_SUITES));
    expect(base.test?.exclude ?? []).not.toStrictEqual(expect.arrayContaining(TOOLING_SUITES));
  });

  it(
    "keeps Stryker's reports and sandbox out of git, the formatter and the linter",
    async () => {
      expect.hasAssertions();

      const eslint = new ESLint({ cwd: ROOT });

      await expect(eslint.isPathIgnored("reports/mutation/mutation.js")).resolves.toBe(true);
      await expect(eslint.isPathIgnored(".stryker-tmp/sandbox/src/http.ts")).resolves.toBe(true);

      expect(ignoredBy(".gitignore")).toStrictEqual(
        expect.arrayContaining(["reports/", ".stryker-tmp/"]),
      );
      expect(ignoredBy(".prettierignore")).toStrictEqual(
        expect.arrayContaining(["reports/", ".stryker-tmp/"]),
      );
    },
    ESLINT_TIMEOUT_MS,
  );
});

const CI_WORKFLOW = ".github/workflows/ci.yml";

const CI_JOBS = ["verify", "mutation", "security", "workflows", "ci-ok"] as const;

// One job's lines, from its key under `jobs:` up to the next job or top-level key.
const jobBlock = (workflow: string, job: string): string => {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/v.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join("\n");
};

// The pieces a pattern cuts the text into, less one: how many times it occurs.
const countOf = (text: string, pattern: Readonly<RegExp>): number => text.split(pattern).length - 1;

describe("the CI workflow", () => {
  // A tag can be moved to other code after review; a commit SHA cannot.
  it("pins every action to a full commit SHA with its version beside it", () => {
    expect.hasAssertions();

    const workflows = globSync(".github/workflows/*.yml", { cwd: ROOT });
    const uses = workflows.flatMap((file) =>
      readRepositoryFile(file)
        .split("\n")
        .filter((line) => /^\s*(?:- )?uses:/v.test(line)),
    );

    expect(workflows).toContain(CI_WORKFLOW);
    expect(uses.length).toBeGreaterThan(0);

    for (const line of uses) {
      expect(line).toMatch(/uses: [\w\-.\/]+@[\da-f]{40} # v\d+\.\d+\.\d+$/v);
    }
  });

  it("grants nothing by default, cancels superseded runs and installs from the lockfile", () => {
    expect.hasAssertions();

    const workflow = readRepositoryFile(CI_WORKFLOW);

    expect(workflow).toMatch(/^permissions: \{\}$/mv);
    expect(workflow).toMatch(/^concurrency:\n(?: {2}.*\n)*? {2}cancel-in-progress: true$/mv);
    expect(workflow).toContain("npm ci");
    expect(workflow).not.toContain("npm install");
  });

  it("bounds every job, scopes its permissions and drops the checkout token", () => {
    expect.hasAssertions();

    const workflow = readRepositoryFile(CI_WORKFLOW);

    for (const job of CI_JOBS) {
      const block = jobBlock(workflow, job);

      // A failure prints the block, whose first line names the job.
      expect(block).toMatch(/^ {4}timeout-minutes: \d+$/mv);
      expect(block).toMatch(/^ {4}permissions:/mv);
    }

    expect(countOf(workflow, /uses: actions\/checkout@/gv)).toBeGreaterThan(0);
    expect(countOf(workflow, /persist-credentials: false/gv)).toBe(
      countOf(workflow, /uses: actions\/checkout@/gv),
    );
  });

  it("runs every gate in its own job", () => {
    expect.hasAssertions();

    const workflow = readRepositoryFile(CI_WORKFLOW);
    const verify = jobBlock(workflow, "verify");
    const security = jobBlock(workflow, "security");

    expect(verify).toMatch(/npx playwright install --with-deps chromium\n[\s\S]*npm run check/v);
    expect(jobBlock(workflow, "mutation")).toContain("npm run mutation");
    expect(security).toContain("npm run audit");
    expect(security).toMatch(/osv-scanner scan/v);
    expect(security).toMatch(/gitleaks (?:detect|git)/v);
  });

  // The aggregate is the one required check: it must run even when a job it needs failed, and it
  // must then fail itself, or a red job would leave the branch mergeable.
  it("fails the aggregate job unless every other job succeeded", () => {
    expect.hasAssertions();

    const block = jobBlock(readRepositoryFile(CI_WORKFLOW), "ci-ok");
    const needs = /^ {4}needs: \[(?<jobs>[^\]]*)\]$/mv.exec(block)?.groups?.["jobs"] ?? "";

    expect(needs.split(",").map((job) => job.trim())).toStrictEqual(
      CI_JOBS.filter((job) => job !== "ci-ok"),
    );
    expect(block).toMatch(/^ {4}if: always\(\)$/mv);
    expect(block).toContain("needs.*.result");
    expect(block).toMatch(/"success"/v);
    expect(block).toMatch(/exit 1/v);
  });

  it("lints the workflows with actionlint and zizmor at exact, verified versions", () => {
    expect.hasAssertions();

    const block = jobBlock(readRepositoryFile(CI_WORKFLOW), "workflows");

    expect(block).toMatch(/ACTIONLINT_VERSION: \d+\.\d+\.\d+$/mv);
    expect(block).toMatch(/ZIZMOR_VERSION: \d+\.\d+\.\d+$/mv);
    expect(countOf(block, /sha256sum --check --strict/gv)).toBe(2);
    expect(block).toMatch(/^ {8}run: actionlint$/mv);
    expect(block).toMatch(/^ {8}run: zizmor \.github\/$/mv);
  });

  it("has Dependabot update npm and the actions, grouped and after a cooldown", () => {
    expect.hasAssertions();

    const config = readRepositoryFile(".github/dependabot.yml");

    expect(config).toMatch(/package-ecosystem: npm$/mv);
    expect(config).toMatch(/package-ecosystem: github-actions$/mv);
    expect(countOf(config, /^ {4}groups:$/gmv)).toBe(2);
    expect(countOf(config, /^ {4}cooldown:\n {6}default-days: 7$/gmv)).toBe(2);
  });
});
