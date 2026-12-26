import path from "node:path";

import { describe, expect, it } from "vitest";

import { findRunning } from "../src/running.js";
import { startServer } from "./http-harness.js";

describe(findRunning, () => {
  // The first port of the range was taken by another program when that planboard started.
  it("finds a planboard further on in the range", async () => {
    expect.hasAssertions();

    const { port, registryPath } = await startServer();

    await expect(findRunning({ first: port - 2, last: port }, registryPath)).resolves.toBe(port);
    await expect(
      findRunning({ first: port - 2, last: port - 1 }, registryPath),
    ).resolves.toBeUndefined();
  });

  it("passes over a planboard with another project list", async () => {
    expect.hasAssertions();

    const { dir, port } = await startServer();
    const other = path.join(dir, "other", "projects.json");

    await expect(findRunning({ first: port, last: port }, other)).resolves.toBeUndefined();
  });
});
