import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");

// Type-checks one fixture under a throwaway project that extends `base`. The project sits
// inside node_modules so that the inherited `types` still resolve from the repo's own packages.
const typecheckFixture = (
  base: string,
  source: string,
): { status: SpawnSyncReturns<string>["status"]; output: string } => {
  const directory = mkdtempSync(path.join(ROOT, "node_modules", ".boundary-"));
  try {
    writeFileSync(path.join(directory, "fixture.ts"), source);
    writeFileSync(
      path.join(directory, "tsconfig.json"),
      JSON.stringify({ extends: path.join(ROOT, base), include: ["fixture.ts"] }),
    );
    const result = spawnSync(
      process.execPath,
      [TSC, "-p", path.join(directory, "tsconfig.json"), "--noEmit"],
      {
        encoding: "utf8",
      },
    );
    return { output: `${result.stdout}${result.stderr}`, status: result.status };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

describe("type boundaries", () => {
  it("rejects DOM globals in code the root project checks", () => {
    expect.hasAssertions();

    const { output, status } = typecheckFixture(
      "tsconfig.json",
      "export const title = (): string => document.title;\n",
    );

    expect(output).not.toContain("TS2688");
    expect(output).toMatch(/fixture\.ts.*TS(?:2304|2584).*document/v);
    expect(status).not.toBe(0);
  }, 60_000);

  it("rejects Node modules in the browser app", () => {
    expect.hasAssertions();

    const { output, status } = typecheckFixture(
      "src/app/tsconfig.json",
      'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
    );

    expect(output).not.toContain("TS5083");
    expect(output).toMatch(/fixture\.ts.*TS(?:2307|2591).*node:fs/v);
    expect(status).not.toBe(0);
  }, 60_000);
});
