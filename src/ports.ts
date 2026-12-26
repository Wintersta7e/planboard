import type { Server } from "node:http";

import { isErrorCode } from "./store.js";
import { isReleased } from "./windows-ports.js";
import type { WindowsPortsReader } from "./windows-ports.js";

// A start that cannot happen for a reason the user can fix. The message is the whole report.
class StartupError extends Error {
  public override name = "StartupError";
}

/**
No port to serve on: taken, or not one this user may bind. The message is the whole report.
*/
class PortUnavailableError extends StartupError {
  public override name = "PortUnavailableError";
}

const DEFAULT_PORT = 7777;
const MAX_PORT = 65_535;
/**
How far past the default port to look for a free one before giving up.
*/
const PORT_SCAN = 20;

/**
The ports a start may end on: the one that was asked for, or the default one and those after it.
*/
const portRange = (first: number, isExplicit: boolean): PortRange => ({
  first,
  last: isExplicit ? first : Math.min(first + PORT_SCAN, MAX_PORT),
});

const listenOnce = async (server: Server, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };

    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });

interface PortChoice {
  /**
  Whether the user asked for this very port, which then gets no replacement.
  */
  readonly isExplicit: boolean;
  readonly windowsPorts?: WindowsPortsReader;
}

interface PortRange {
  readonly first: number;
  readonly last: number;
}

// What Windows listened on before this start, and how to ask it again.
interface WindowsPorts {
  readonly held: ReadonlySet<number>;
  readonly read: WindowsPortsReader;
}

const NOT_PERMITTED = "not permitted";
const TAKEN = "taken";

type Refusal = typeof NOT_PERMITTED | typeof TAKEN;

// Binds the port, or says why it cannot be had.
const refusalOf = async (
  server: Server,
  port: number,
  windows: WindowsPorts,
): Promise<Refusal | undefined> => {
  try {
    await listenOnce(server, port);
  } catch (error) {
    if (isErrorCode(error, "EACCES")) return NOT_PERMITTED;
    if (isErrorCode(error, "EADDRINUSE")) return TAKEN;
    throw error;
  }

  if (!windows.held.has(port)) return undefined;
  // Bound here, but the browser runs on Windows and would reach the program that has it there.
  await new Promise((resolve) => {
    server.close(resolve);
  });
  return (await isReleased(port, windows.read))
    ? refusalOf(server, port, { ...windows, held: new Set() })
    : TAKEN;
};

// The report once no port of the range could be had. `isRefused` tells how the last one failed.
const noPortLeft = ({ first, last }: PortRange, isRefused: boolean): PortUnavailableError => {
  if (last === first) {
    const reason = isRefused ? NOT_PERMITTED : "already in use";
    return new PortUnavailableError(`port ${String(last)} is ${reason}`);
  }

  const reason = isRefused ? "in use or not permitted" : "in use";
  return new PortUnavailableError(`ports ${String(first)}-${String(last)} are all ${reason}`);
};

// Takes `port`, or the first one after it in the range that is neither taken nor refused.
const listenFrom = async (
  server: Server,
  port: number,
  range: PortRange & { readonly windows: WindowsPorts },
): Promise<number> => {
  const refusal = await refusalOf(server, port, range.windows);
  if (refusal === undefined) return port;
  if (port >= range.last) throw noPortLeft(range, refusal === NOT_PERMITTED);
  return listenFrom(server, port + 1, range);
};

// Everywhere but in WSL a port that is taken refuses to be bound, so nobody has to be asked.
const noWindowsPorts: WindowsPortsReader = () => new Set();

/**
Bind a port, walking forward when the default one is taken or refused. Windows refuses whole blocks
of ports it has set aside for virtual machines, and 7777 can fall in one.

A second board -- or anything else already sitting on 7777 -- should not stop the tool from
opening, and least of all for the double-clicked executable, where the console window carrying
the error closes before anyone can read it.

An explicit --port is never second-guessed. If you named a port you want that port, and being
quietly served somewhere else would be worse than being told no.

A port that is taken, or that this user may not bind, ends in a PortUnavailableError naming it.
*/
const listenWithFallback = async (
  server: Server,
  first: number,
  { isExplicit, windowsPorts: read = noWindowsPorts }: PortChoice,
): Promise<number> => {
  const windows = { held: await read(), read };
  return listenFrom(server, first, { ...portRange(first, isExplicit), windows });
};

export { DEFAULT_PORT, listenWithFallback, MAX_PORT, noWindowsPorts, portRange, StartupError };
/**
@internal Exported for the unit tests; the start reports it through StartupError.
*/
export { PortUnavailableError };
export type { PortRange };
