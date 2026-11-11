import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const readRepoFile = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("tooling configuration", () => {
  it("pins every installed package to an exact version", () => {
    expect(readRepoFile(".npmrc").split(/\r?\n/)).toContain("save-exact=true");
  });
});
