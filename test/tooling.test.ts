import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const readRepositoryFile = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const isPatched = (version: string): boolean => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return major > 11 || (major === 11 && (minor > 0 || patch >= 1));
};

describe("tooling configuration", () => {
  it("pins every installed package to an exact version", () => {
    expect.hasAssertions();
    expect(readRepositoryFile(".npmrc").split(/\r?\n/)).toContain("save-exact=true");
  });

  // minimatch below 11.0.1 carries a moderate advisory, and the linters still cap it at 10.
  it("forces every installed minimatch past its advisory", () => {
    expect.hasAssertions();

    const manifest = JSON.parse(readRepositoryFile("package.json")) as {
      overrides?: Record<string, string>;
    };

    expect(manifest.overrides?.["minimatch"]).toMatch(/^\d+\.\d+\.\d+$/);

    const lock = JSON.parse(readRepositoryFile("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    const versions = Object.entries(lock.packages)
      .filter(
        ([key]) => key === "node_modules/minimatch" || key.endsWith("/node_modules/minimatch"),
      )
      .map(([key, entry]) => `${key}@${entry.version ?? "?"}`);
    console.info(`minimatch lock entries: ${String(versions.length)}`);

    expect(versions.length).toBeGreaterThan(0);

    expect(versions.filter((entry) => !isPatched(entry.split("@").at(-1) ?? ""))).toStrictEqual([]);
  });

  it("turns on the stricter compiler flags for every project", () => {
    expect.hasAssertions();

    const base = JSON.parse(readRepositoryFile("tsconfig.base.json")) as {
      compilerOptions: Record<string, unknown>;
    };

    expect(base.compilerOptions).toMatchObject({
      allowUnreachableCode: false,
      allowUnusedLabels: false,
      erasableSyntaxOnly: true,
      noUncheckedSideEffectImports: true,
    });
  });

  // Node code must not see DOM types; only the browser-driven e2e code may.
  it("keeps DOM types out of the root project and gives them to e2e", () => {
    expect.hasAssertions();

    interface Project {
      compilerOptions: { lib?: string[] };
      include: string[];
    }
    const root = JSON.parse(readRepositoryFile("tsconfig.json")) as Project;

    expect(root.compilerOptions.lib).toStrictEqual(["ES2024"]);
    expect(
      root.include.filter((entry) => entry.includes("e2e") || entry.includes("playwright")),
    ).toStrictEqual([]);

    const e2e = JSON.parse(readRepositoryFile("e2e/tsconfig.json")) as Project;

    expect(e2e.compilerOptions.lib).toStrictEqual(["ES2024", "DOM", "DOM.Iterable"]);

    const manifest = JSON.parse(readRepositoryFile("package.json")) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts["typecheck"]).toContain("-p e2e/tsconfig.json");
    expect(manifest.scripts["e2e"]).toContain("-c e2e/playwright.config.ts");
  });

  // The browser app has its own DOM-only project; the root program must not type it without DOM.
  it("type-checks the browser app as its own project", () => {
    expect.hasAssertions();

    const root = JSON.parse(readRepositoryFile("tsconfig.json")) as { exclude?: string[] };

    expect(root.exclude).toStrictEqual(["src/app/**"]);

    // esbuild bundles the browser app; tsc emitting it as well left dead modules in dist/app/.
    const build = JSON.parse(readRepositoryFile("tsconfig.build.json")) as { exclude?: string[] };

    expect(build.exclude).toContain("src/app/**");

    const manifest = JSON.parse(readRepositoryFile("package.json")) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts["typecheck"]).toContain("-p src/app/tsconfig.json");
  });

  // A suppression comment that no longer suppresses anything must fail the lint, not linger.
  it("reports unused suppression comments as errors", async () => {
    expect.hasAssertions();

    const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });
    const config = (await eslint.calculateConfigForFile("src/cli.ts")) as {
      linterOptions?: Record<string, unknown>;
    };

    expect(config.linterOptions).toMatchObject({
      reportUnusedDisableDirectives: 2,
      reportUnusedInlineConfigs: 2,
    });
  });

  // Findings are fixed in code. The one exception: JSON has no undefined, so the browse reply keeps
  // "parent": null at a root, and only that line in src/http.ts may silence unicorn/no-null.
  // The scan covers every file the linter reads, found the way the linter finds them.
  it("has no lint suppression comment in any linted file but the ruled one", async () => {
    expect.hasAssertions();

    const root = fileURLToPath(new URL("..", import.meta.url));
    const eslint = new ESLint({ cwd: root });
    const candidates = globSync("**/*.{js,mjs,ts}", {
      cwd: root,
      exclude: (name) =>
        name === ".git" || name === "node_modules" || name.endsWith("/node_modules"),
    });
    const checked = await Promise.all(
      candidates.map(async (file) => ({ file, ignored: await eslint.isPathIgnored(file) })),
    );
    const files = checked.filter((entry) => !entry.ignored).map((entry) => entry.file);
    const directive = ["eslint", "disable"].join("-");
    const hits = files.flatMap((file) =>
      readRepositoryFile(file)
        .split("\n")
        .filter((line) => line.includes(directive))
        .map((line) => `${file}: ${line.trim()}`),
    );
    const ruled = `src/http.ts: // ${directive}-next-line unicorn/no-null -- JSON wire value:`;

    expect(files.length, `${String(files.length)} files scanned`).toBeGreaterThan(0);
    expect(hits.map((hit) => hit.startsWith(ruled))).toStrictEqual([true]);
  });
});
