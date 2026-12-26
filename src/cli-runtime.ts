import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import type * as http from "node:http";
// The default export is the live process object; a namespace import's properties are read-only,
// and the entry sets process.exitCode.
import process from "node:process";

import { createGameplanServer } from "./http.js";
import { projectNameForDirectory, registerProject } from "./projects.js";
import { ensureBoardFile, resolveBoardPath } from "./store.js";

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export interface ParsedArguments {
  fileName: string;
  help: boolean;
  noOpen: boolean;
  port: number;
  /**
  True when --port named it. A port you asked for is honoured exactly; a default one gives way.
  */
  portExplicit: boolean;
}

export interface RunGameplanCliOptions {
  appHtml: string;
  argv: readonly string[];
  cwd: string;
  openBrowser?: (url: string) => void;
  registryPath?: string;
  stderr?: NodeJS.WritableStream;
  stdout?: NodeJS.WritableStream;
}

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export interface GameplanCliResult {
  /**
  0 when the server started or --help was printed, 1 when the command line was rejected or the
  port could not be had.
  */
  exitCode: number;
  /**
  The listening server, or undefined when nothing was started (--help, bad arguments, no port).
  */
  server: http.Server | undefined;
}

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export interface BrowserOpener {
  args: string[];
  command: string;
}

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export interface BrowserPlatform {
  isWsl: boolean;
  platform: NodeJS.Platform;
}

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export type LaunchCommand = (
  command: string,
  commandArguments: readonly string[],
  onError: (error: NodeJS.ErrnoException) => void,
) => void;

/**
A rejected command line. Reported on stderr with an exit code, never as a stack trace.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export class UsageError extends Error {}

// A start that cannot happen for a reason the user can fix. The message is the whole report.
class StartupError extends Error {}

/**
No port to serve on: taken, or not one this user may bind. The message is the whole report.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export class PortUnavailableError extends StartupError {}

const DEFAULT_FILE = "gameplan.json";
const DEFAULT_PORT = 7777;
const MAX_PORT = 65_535;
/**
How far past the default port to look for a free one before giving up.
*/
const PORT_SCAN = 20;

const usage = `gameplan -- a local planning board for game projects.

Zero dependencies. Reads and writes ONE file: ./gameplan.json in whatever
directory you launch it from. That file is the whole database -- commit it with
the project, diff it, edit it by hand if you like.

Table, board, day, relations and graph are all views over the same sheets. Each
one appears when a sheet's shape can support it.

  gameplan              serve ./gameplan.json  (creates it from a template)
  gameplan --port 8080
  gameplan --file plan/story.json
  gameplan --no-open
`;

const valueFor = (argv: readonly string[], index: number, flag: string): string => {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new UsageError(`missing value after ${flag}`);
  }

  return value;
};

const parsePort = (value: string): number => {
  // Number() alone would quietly accept "0x1f", "1e3" and " 80 ".
  const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PORT) {
    throw new UsageError(`invalid --port value: ${value}`);
  }

  return parsed;
};

// Applies the flag at argv[index] and returns how many entries it used: the flag and any value.
const applyFlag = (parsed: ParsedArguments, argv: readonly string[], index: number): number => {
  const flag = argv[index] ?? "";
  switch (flag) {
    case "--file": {
      parsed.fileName = valueFor(argv, index, flag);
      return 2;
    }
    case "--no-open": {
      parsed.noOpen = true;
      return 1;
    }
    case "--port": {
      parsed.port = parsePort(valueFor(argv, index, flag));
      parsed.portExplicit = true;
      return 2;
    }
    default: {
      throw new UsageError(`unknown option: ${flag}`);
    }
  }
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const parseArguments = (argv: readonly string[]): ParsedArguments => {
  const parsed: ParsedArguments = {
    fileName: DEFAULT_FILE,
    help: false,
    noOpen: false,
    port: DEFAULT_PORT,
    portExplicit: false,
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    return { ...parsed, help: true };
  }

  let index = 0;
  while (index < argv.length) {
    index += applyFlag(parsed, argv, index);
  }

  return parsed;
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const detectBrowserOpener = (url: string, target: BrowserPlatform): BrowserOpener => {
  if (target.platform === "win32") {
    return { args: ["/c", "start", "", url], command: "cmd.exe" };
  }

  if (target.platform === "darwin") {
    return { args: [url], command: "open" };
  }

  // WSL opens the Windows browser; everything else uses the platform default.
  if (target.isWsl) {
    return { args: [url], command: "wslview" };
  }

  return { args: [url], command: "xdg-open" };
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const isWslProcVersion = (procVersion: string): boolean =>
  procVersion.toLowerCase().includes("microsoft");

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const currentBrowserPlatform = (): BrowserPlatform => ({
  isWsl: existsSync("/proc/version") && isWslProcVersion(readFileSync("/proc/version", "utf8")),
  platform: process.platform,
});

/**
Starts the command without waiting on it; a failure to start goes to `onError`, never a throw.
On some Linux desktops the opener stays on as the browser itself, so it must outlive this process
and write as much as it likes: it gets its own process group and no pipe to this one.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const spawnDetached = (
  command: string,
  commandArguments: readonly string[],
  onError: (error: NodeJS.ErrnoException) => void,
): ChildProcess => {
  const child = spawn(command, commandArguments, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", onError);
  child.unref();
  return child;
};

const ignoreLaunchError = (): void => {
  // best effort; the URL is printed regardless
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const openBrowser = (
  url: string,
  launch: LaunchCommand = spawnDetached,
  target: BrowserPlatform = currentBrowserPlatform(),
): void => {
  const opener = detectBrowserOpener(url, target);
  launch(opener.command, opener.args, (error) => {
    // wslview is an optional package under WSL; the Windows shell is always reachable.
    if (opener.command !== "wslview" || error.code !== "ENOENT") return;
    const windows = detectBrowserOpener(url, { isWsl: false, platform: "win32" });
    launch(windows.command, windows.args, ignoreLaunchError);
  });
};

const listenOnce = async (server: http.Server, port: number): Promise<void> =>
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

// What a failed listen on `port` means for the walk from `first` to `last`: undefined to try the
// next port, or the error to stop on.
const errorToStopOn = (
  error: NodeJS.ErrnoException,
  first: number,
  port: number,
  last: number,
): Error | undefined => {
  const isRefused = error.code === "EACCES";
  if (!isRefused && error.code !== "EADDRINUSE") {
    return error;
  }

  if (port < last) {
    return;
  }

  if (port === first) {
    const reason = isRefused ? "not permitted" : "already in use";
    return new PortUnavailableError(`port ${String(port)} is ${reason}`);
  }

  const reason = isRefused ? "in use or not permitted" : "in use";
  return new PortUnavailableError(`ports ${String(first)}-${String(port)} are all ${reason}`);
};

/**
Bind a port, walking forward when the default one is taken or refused. Windows refuses whole blocks
of ports it has set aside for virtual machines, and 7777 can fall in one.

A second board -- or anything else already sitting on 7777 -- should not stop the tool from
opening, and least of all for the double-clicked executable, where the console window carrying
the error closes before anyone can read it.

An explicit --port is never second-guessed. If you named a port you want that port, and being
quietly served somewhere else would be worse than being told no.

A port that is taken, or that this user may not bind, ends in a PortUnavailableError naming it.
@internal Exported for the unit tests; the shipped entry reaches it through this module.
*/
export const listenWithFallback = async (
  server: http.Server,
  first: number,
  isExplicit: boolean,
): Promise<number> => {
  const last = isExplicit ? first : Math.min(first + PORT_SCAN, MAX_PORT);

  for (let port = first; ; port += 1) {
    try {
      await listenOnce(server, port);
      return port;
    } catch (error) {
      const stop = errorToStopOn(error as NodeJS.ErrnoException, first, port, last);
      if (stop !== undefined) {
        throw stop;
      }
    }
  }
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// A path that is missing or cannot be looked at is left to the board code, as before.
const isFolder = async (target: string): Promise<boolean> => {
  try {
    const found = await stat(target);
    return found.isDirectory();
  } catch {
    return false;
  }
};

const isLink = async (target: string): Promise<boolean> => {
  try {
    const found = await lstat(target);
    return found.isSymbolicLink();
  } catch {
    return false;
  }
};

const startGameplan = async (
  options: RunGameplanCliOptions,
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream,
): Promise<GameplanCliResult> => {
  const parsed = parseArguments(options.argv);

  if (parsed.help) {
    stdout.write(usage);
    return { exitCode: 0, server: undefined };
  }

  const filePath = resolveBoardPath(options.cwd, parsed.fileName);
  // A folder would be served as a board that answers every read with EISDIR.
  if (await isFolder(filePath)) {
    throw new StartupError("--file must name a file, not a folder");
  }

  // The plan is on a drive or share that is not there right now. A new board would replace the
  // link, and the plan would be left behind once the drive is back.
  if (!existsSync(filePath) && (await isLink(filePath))) {
    throw new StartupError(`${filePath} is a link to a file that cannot be found`);
  }

  const projectName = projectNameForDirectory(options.cwd);
  const server = createGameplanServer({
    appHtml: options.appHtml,
    filePath,
    registryPath: options.registryPath,
  });

  const port = await listenWithFallback(server, parsed.port, parsed.portExplicit);

  await new Promise<void>((resolve, reject) => {
    void (async () => {
      const state = await ensureBoardFile({ filePath, projectName });
      if (state === "created") {
        stdout.write(`created ${filePath}\n`);
      }

      // The list only bookmarks the board, which can be served without it.
      try {
        await registerProject(filePath, options.registryPath);
      } catch (error) {
        stderr.write(`gameplan: could not update the project list: ${errorMessage(error)}\n`);
      }

      const url = `http://127.0.0.1:${String(port)}`;
      stdout.write(`gameplan  ${url}\n`);
      stdout.write(`  file    ${filePath}\n`);
      stdout.write("  stop    Ctrl-C\n");

      if (!parsed.noOpen) {
        (options.openBrowser ?? openBrowser)(url);
      }

      resolve();
    })().catch((error: unknown) => {
      // Started but unusable: give the port back instead of serving a board we cannot write.
      server.close();
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });

  return { exitCode: 0, server };
};

/**
@internal Exported for the unit tests; the shipped entry reaches it through runGameplanEntry.
*/
export const runGameplanCli = async (
  options: RunGameplanCliOptions,
): Promise<GameplanCliResult> => {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  try {
    return await startGameplan(options, stdout, stderr);
  } catch (error) {
    if (error instanceof StartupError) {
      stderr.write(`gameplan: ${error.message}\n`);
      return { exitCode: 1, server: undefined };
    }

    if (!(error instanceof UsageError)) {
      throw error;
    }

    stderr.write(`gameplan: ${error.message}\n`);
    stderr.write("try: gameplan --help\n");
    return { exitCode: 1, server: undefined };
  }
};

/**
What `bin/gameplan.js` and both single-file executables run: the command's exit code becomes the
process's, and a failure to start is one line on stderr with exit 1 instead of a stack trace.
*/
export const runGameplanEntry = async (options: RunGameplanCliOptions): Promise<void> => {
  try {
    const result = await runGameplanCli(options);
    process.exitCode = result.exitCode;
  } catch (error) {
    (options.stderr ?? process.stderr).write(`gameplan: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
};
