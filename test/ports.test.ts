import { createServer } from "node:http";
import type { Server } from "node:http";

import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { MockInstance } from "vitest";

import { listenWithFallback, PortUnavailableError } from "../src/ports.js";
import { busyPort } from "./helpers.js";

const trackedServer = (): Server => {
  const created = createServer();
  onTestFinished(() => {
    created.close();
  });
  return created;
};

const isCallback = (value: unknown): value is () => void => typeof value === "function";

// A server whose listen() calls play out `outcomes` in turn, the last one repeating: an errno
// code fails that call, "bound" succeeds without touching the network. EACCES and a run of taken
// ports cannot be arranged on demand, and real ports would race other processes for them.
const scriptedServer = (
  ...outcomes: readonly string[]
): { listen: MockInstance; server: Server } => {
  const server = trackedServer();
  let call = 0;
  const listen = vi
    .spyOn(server, "listen")
    .mockImplementation((...listenArguments: readonly unknown[]) => {
      const outcome = outcomes[Math.min(call, outcomes.length - 1)] ?? "bound";
      call += 1;
      queueMicrotask(() => {
        if (outcome === "bound") {
          const onListening = listenArguments.at(-1);
          if (!isCallback(onListening)) throw new TypeError("listen() was given no callback");
          onListening();
        } else {
          server.emit("error", Object.assign(new Error(`listen ${outcome}`), { code: outcome }));
        }
      });
      return server;
    });
  return { listen, server };
};

const refusingServer = (code: string): { listen: MockInstance; server: Server } =>
  scriptedServer(code);

describe(listenWithFallback, () => {
  // The default port being taken -- a second board, a stale process -- must not stop the tool
  // from opening. This is the whole reason a double-clicked .exe used to die in silence.
  // Scripted, not real: a real taken port's neighbour can be held by any other socket on the
  // machine, which made this walk land one port further on and the test fail now and then.
  it("steps past a busy default port", async () => {
    expect.hasAssertions();

    const { listen, server } = scriptedServer("EADDRINUSE", "bound");

    await expect(listenWithFallback(server, 7777, { isExplicit: false })).resolves.toBe(7778);
    expect(listen).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenNthCalledWith(1, 7777, "127.0.0.1", expect.any(Function));
    expect(listen).toHaveBeenNthCalledWith(2, 7778, "127.0.0.1", expect.any(Function));
  });

  // Scripted for the same reason: a port found free and released can be taken by any other
  // socket before the walk binds it, and the walk then rightly lands one port on.
  it("takes the port it was given when that one is free", async () => {
    expect.hasAssertions();

    const { listen, server } = scriptedServer("bound");

    await expect(listenWithFallback(server, 7777, { isExplicit: false })).resolves.toBe(7777);
    expect(listen).toHaveBeenCalledExactlyOnceWith(7777, "127.0.0.1", expect.any(Function));
  });

  // Asking for a port and being quietly served on a different one would be worse than a refusal.
  it("refuses to move off a port that was asked for", async () => {
    expect.hasAssertions();

    const taken = await busyPort();

    await expect(listenWithFallback(trackedServer(), taken, { isExplicit: true })).rejects.toThrow(
      new PortUnavailableError(`port ${String(taken)} is already in use`),
    );
  });

  // 65535 is the last port there is. Without the clamp the walk would step to 65536, which is
  // not a port at all, and the EADDRINUSE would surface as a bogus range error instead.
  it("stops at the last port rather than stepping past it", async () => {
    expect.hasAssertions();

    const top = trackedServer();
    await new Promise<void>((resolve, reject) => {
      top.once("error", reject);
      top.listen(65_535, "127.0.0.1", () => {
        resolve();
      });
    });

    await expect(
      listenWithFallback(trackedServer(), 65_535, { isExplicit: false }),
    ).rejects.toThrow(new PortUnavailableError("port 65535 is already in use"));
  });

  it("names the whole range when every port it tried was taken", async () => {
    expect.hasAssertions();

    const { listen, server } = refusingServer("EADDRINUSE");

    await expect(listenWithFallback(server, 7777, { isExplicit: false })).rejects.toThrow(
      new PortUnavailableError("ports 7777-7797 are all in use"),
    );
    expect(listen).toHaveBeenCalledTimes(21);
  });

  it("names a port that was asked for and may not be bound, and stops there", async () => {
    expect.hasAssertions();

    const { listen, server } = refusingServer("EACCES");

    await expect(listenWithFallback(server, 80, { isExplicit: true })).rejects.toThrow(
      new PortUnavailableError("port 80 is not permitted"),
    );
    expect(listen).toHaveBeenCalledTimes(1);
  });

  // Windows sets blocks of ports aside for virtual machines and refuses them with EACCES.
  it("steps past a default port it may not bind", async () => {
    expect.hasAssertions();

    const { server } = scriptedServer("EACCES", "EADDRINUSE", "bound");

    await expect(listenWithFallback(server, 7777, { isExplicit: false })).resolves.toBe(7779);
  });

  it("names the whole range when none of it may be bound", async () => {
    expect.hasAssertions();

    const { listen, server } = refusingServer("EACCES");

    await expect(listenWithFallback(server, 7777, { isExplicit: false })).rejects.toThrow(
      new PortUnavailableError("ports 7777-7797 are all in use or not permitted"),
    );
    expect(listen).toHaveBeenCalledTimes(21);
  });

  it("passes any other listen failure through", async () => {
    expect.hasAssertions();

    await expect(
      listenWithFallback(refusingServer("EADDRNOTAVAIL").server, 7777, { isExplicit: false }),
    ).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });
  });
});
