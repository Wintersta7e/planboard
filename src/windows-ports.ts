import { execFile } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";

/**
Reads the ports that programs on Windows listen on, as seen from WSL.
*/
type WindowsPortsReader = () => Promise<ReadonlySet<number>> | ReadonlySet<number>;

// The full path: not every WSL has the folders of Windows on its PATH.
const NETSTAT = "/mnt/c/Windows/System32/netstat.exe";
const TIMEOUT_MS = 2000;

// The state behind the two addresses is in the language of Windows; the foreign address of a
// listener is the same everywhere.
const LISTENER = /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0):(?<port>\d+)\s+0\.0\.0\.0:0\s/v;

const listeningPorts = (netstat: string): Set<number> =>
  new Set(
    netstat
      .split("\n")
      .map((line) => LISTENER.exec(line)?.groups?.["port"])
      .filter((port) => port !== undefined)
      .map(Number),
  );

/**
Asks Windows itself: a port that is taken there can still be bound in WSL, without any error. No
answer, such as from a WSL that may not run Windows programs, counts as no ports.
*/
const readWindowsPorts = async (command = NETSTAT): Promise<ReadonlySet<number>> =>
  new Promise((resolve) => {
    execFile(command, ["-an", "-p", "TCP"], { timeout: TIMEOUT_MS }, (_error, stdout) => {
      resolve(listeningPorts(stdout));
    });
  });

const RELEASE_TRIES = 4;
const RELEASE_PAUSE_MS = 500;

/**
Whether Windows lets go of the port soon. It passes on the ports of WSL and keeps one for about a
second after the server behind it stopped, which must not look like a program of its own.
*/
const isReleased = async (
  port: number,
  readPorts: WindowsPortsReader,
  triesLeft = RELEASE_TRIES,
): Promise<boolean> => {
  await pause(RELEASE_PAUSE_MS);
  const held = await readPorts();
  return !held.has(port) || (triesLeft > 1 && isReleased(port, readPorts, triesLeft - 1));
};

export { isReleased, readWindowsPorts };
export type { WindowsPortsReader };
/**
@internal Exported for the unit tests; the program reaches it through readWindowsPorts.
*/
export { listeningPorts };
