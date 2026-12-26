import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, freePort, startPlanboard, stop, test } from "./fixtures.js";

const holdAnyPort = async (): Promise<{ port: number; server: Server }> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ port: typeof address === "object" && address !== null ? address.port : 0, server });
    });
  });

// A port is free when the fixture picks it and bound by the server a moment later; another
// process can take it in between. Holding the picked port reproduces that window every time.
test("a port taken between its pick and the server's bind does not fail the start", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "planboard-e2e-"));
  const held = await holdAnyPort();
  const heldPorts = [held.port].values();
  try {
    const started = await startPlanboard(
      directory,
      path.join(directory, "planboard.json"),
      async () => heldPorts.next().value ?? freePort(),
    );
    try {
      expect(started.url).not.toBe(`http://127.0.0.1:${String(held.port)}`);
      const response = await fetch(`${started.url}/api/data`);
      expect(response.status).toBe(200);
    } finally {
      await stop(started.child);
    }
  } finally {
    held.server.close();
    await rm(directory, { force: true, recursive: true });
  }
});
