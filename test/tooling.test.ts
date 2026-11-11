import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const readRepoFile = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("tooling configuration", () => {
  it("pins every installed package to an exact version", () => {
    expect(readRepoFile(".npmrc").split(/\r?\n/)).toContain("save-exact=true");
  });

  // minimatch below 11.0.1 carries a moderate advisory, and the linters still cap it at 10.
  it("forces every installed minimatch past its advisory", () => {
    const manifest = JSON.parse(readRepoFile("package.json")) as {
      overrides?: Record<string, string>;
    };
    expect(manifest.overrides?.["minimatch"]).toMatch(/^\d+\.\d+\.\d+$/);

    const lock = JSON.parse(readRepoFile("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    const versions = Object.entries(lock.packages)
      .filter(
        ([key]) => key === "node_modules/minimatch" || key.endsWith("/node_modules/minimatch"),
      )
      .map(([key, entry]) => `${key}@${entry.version ?? "?"}`);
    console.info(`minimatch lock entries: ${String(versions.length)}`);
    expect(versions.length).toBeGreaterThan(0);
    const patched = (version: string): boolean => {
      const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
      return major > 11 || (major === 11 && (minor > 0 || patch >= 1));
    };
    expect(versions.filter((entry) => !patched(entry.split("@").at(-1) ?? ""))).toEqual([]);
  });

  it("turns on the stricter compiler flags for every project", () => {
    const base = JSON.parse(readRepoFile("tsconfig.base.json")) as {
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
    interface Project {
      compilerOptions: { lib?: string[] };
      include: string[];
    }
    const root = JSON.parse(readRepoFile("tsconfig.json")) as Project;
    expect(root.compilerOptions.lib).toEqual(["ES2024"]);
    expect(
      root.include.filter((entry) => entry.includes("e2e") || entry.includes("playwright")),
    ).toEqual([]);

    const e2e = JSON.parse(readRepoFile("e2e/tsconfig.json")) as Project;
    expect(e2e.compilerOptions.lib).toEqual(["ES2024", "DOM", "DOM.Iterable"]);

    const manifest = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["typecheck"]).toContain("-p e2e/tsconfig.json");
    expect(manifest.scripts["e2e"]).toContain("-c e2e/playwright.config.ts");
  });

  // The browser app has its own DOM-only project; the root program must not type it without DOM.
  it("type-checks the browser app as its own project", () => {
    const root = JSON.parse(readRepoFile("tsconfig.json")) as { exclude?: string[] };
    expect(root.exclude).toEqual(["src/app/**"]);
    // esbuild bundles the browser app; tsc emitting it as well left dead modules in dist/app/.
    const build = JSON.parse(readRepoFile("tsconfig.build.json")) as { exclude?: string[] };
    expect(build.exclude).toContain("src/app/**");

    const manifest = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["typecheck"]).toContain("-p src/app/tsconfig.json");
  });

  // A suppression comment that no longer suppresses anything must fail the lint, not linger.
  it("reports unused suppression comments as errors", async () => {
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
  it("has no lint suppression comment in any source file but the ruled one", () => {
    const files = execFileSync("git", ["ls-files", "*.ts", "*.js", "*.mjs"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    const directive = ["eslint", "disable"].join("-");
    const hits = files.flatMap((file) =>
      readRepoFile(file)
        .split("\n")
        .filter((line) => line.includes(directive))
        .map((line) => `${file}: ${line.trim()}`),
    );
    const ruled = `src/http.ts: // ${directive}-next-line unicorn/no-null -- JSON wire value:`;
    expect(files.length, `${String(files.length)} files scanned`).toBeGreaterThan(0);
    expect(hits.map((hit) => hit.startsWith(ruled))).toEqual([true]);
  });
});
