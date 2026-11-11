import { readFileSync } from "node:fs";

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
});
