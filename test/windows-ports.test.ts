import { createServer } from "node:http";
import type { Server } from "node:http";

import { describe, expect, it, vi } from "vitest";

import { listenWithFallback, PortUnavailableError } from "../src/cli-runtime.js";
import { listeningPorts, readWindowsPorts } from "../src/windows-ports.js";

describe(listeningPorts, () => {
  it.each([
    { established: "ESTABLISHED", language: "English", listening: "LISTENING" },
    { established: "HERGESTELLT", language: "German", listening: "ABHÖREN" },
  ])("finds the listeners in $language output", ({ established, listening }) => {
    expect.hasAssertions();

    const netstat = [
      "",
      "  Proto  Local Address          Foreign Address        State",
      `  TCP    0.0.0.0:445            0.0.0.0:0              ${listening}`,
      `  TCP    127.0.0.1:7777         0.0.0.0:0              ${listening}`,
      `  TCP    127.0.0.1:7778         127.0.0.1:50000        ${established}`,
      `  TCP    192.168.0.5:7779       0.0.0.0:0              ${listening}`,
      "",
    ].join("\r\n");

    expect(listeningPorts(netstat)).toStrictEqual(new Set([445, 7777]));
  });
});

const isCallback = (value: unknown): value is () => void => typeof value === "function";

// A server that every port lets in, without touching the network.
const welcomeServer = (): Server => {
  const server = createServer();
  vi.spyOn(server, "listen").mockImplementation((...listenArguments: readonly unknown[]) => {
    const onListening = listenArguments.at(-1);
    if (isCallback(onListening)) queueMicrotask(onListening);
    return server;
  });
  return server;
};

const holding = (): ReadonlySet<number> => new Set([7777]);

// From WSL a port that a Windows program has can be bound all the same, and the browser, which runs
// on Windows, then opens that program's board instead of this one.
describe(listenWithFallback, () => {
  it("steps past a port that a Windows program listens on", async () => {
    expect.hasAssertions();

    const server = welcomeServer();
    const close = vi.spyOn(server, "close");
    const port = listenWithFallback(server, 7777, { isExplicit: false, windowsPorts: holding });

    await expect(port).resolves.toBe(7778);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("refuses such a port when it was asked for", async () => {
    expect.hasAssertions();

    const choice = { isExplicit: true, windowsPorts: holding };

    await expect(listenWithFallback(welcomeServer(), 7777, choice)).rejects.toThrow(
      new PortUnavailableError("port 7777 is already in use"),
    );
  });

  // Windows keeps passing on a port for a moment after a server in WSL has stopped.
  it("keeps a port that Windows lets go of shortly after", async () => {
    expect.hasAssertions();

    const windowsPorts = vi
      .fn<() => Promise<ReadonlySet<number>>>()
      .mockResolvedValueOnce(new Set([7777]))
      .mockResolvedValueOnce(new Set([7777]))
      .mockResolvedValue(new Set());
    const port = listenWithFallback(welcomeServer(), 7777, { isExplicit: false, windowsPorts });

    await expect(port).resolves.toBe(7777);
    expect(windowsPorts).toHaveBeenCalledTimes(3);
  });
});

describe(readWindowsPorts, () => {
  it("counts no answer as no ports", async () => {
    expect.hasAssertions();
    await expect(readWindowsPorts("no-such-program.exe")).resolves.toStrictEqual(new Set());
  });
});
