import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("browser build", () => {
  let result: SpawnSyncReturns<string>;

  beforeAll(() => {
    result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "copy-gameplan-app.mjs")], {
      cwd: ROOT,
      encoding: "utf8",
    });
  }, 60_000);

  it("runs silently and succeeds", () => {
    expect.hasAssertions();
    expect(`${result.stdout}${result.stderr}`).toBe("");
    expect(result.status).toBe(0);
  });

  // The server hands over one file, so an archived project keeps working with no asset to rot.
  it("inlines the script, styles and fonts into one html file", () => {
    expect.hasAssertions();

    const html = readFileSync(path.join(ROOT, "dist", "app.html"), "utf8");

    expect(html).toContain("<script>");
    expect(html).not.toContain("<script src=");
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html).not.toContain("@inline");
  });

  it("leaves no separate browser script in the sources", () => {
    expect.hasAssertions();
    expect(existsSync(path.join(ROOT, "src", "app.js"))).toBe(false);
  });
});
