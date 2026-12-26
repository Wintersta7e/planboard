import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import type { Server } from "node:http";
// The default export is the live process object; a namespace import's properties are read-only,
// and the entry sets process.exitCode.
import process from "node:process";

import { BOARD_COMMANDS, CommandError, runBoardCommand } from "./board-commands.js";
import { createGameplanServer } from "./http.js";
import { projectNameForDirectory, registerProject } from "./projects.js";
import { ensureBoardFile, isErrorCode, resolveBoardPath } from "./store.js";
import { isReleased, readWindowsPorts } from "./windows-ports.js";
import type { WindowsPortsReader } from "./windows-ports.js";

interface ParsedArguments {
  fileName: string;
  help: boolean;
  noOpen: boolean;
  port: number;
  /**
  True when --port named it. A port you asked for is honoured exactly; a default one gives way.
  */
  portExplicit: boolean;
}

interface RunGameplanCliOptions {
  readonly appHtml: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly openBrowser?: (url: string) => void;
  readonly registryPath?: string;
  readonly stderr?: NodeJS.WritableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly windowsPorts?: WindowsPortsReader;
}

interface GameplanCliResult {
  /**
  0 when the server started or --help was printed, 1 when the command line was rejected or the
  port could not be had.
  */
  exitCode: number;
  /**
  The listening server, or undefined when nothing was started (--help, bad arguments, no port).
  */
  server: Server | undefined;
}

interface BrowserOpener {
  args: string[];
  command: string;
}

interface BrowserPlatform {
  readonly isWsl: boolean;
  readonly platform: NodeJS.Platform;
}

type LaunchCommand = (
  command: string,
  commandArguments: readonly string[],
  onError: (error: NodeJS.ErrnoException) => void,
) => void;

/**
A rejected command line. Reported on stderr with an exit code, never as a stack trace.
*/
class UsageError extends Error {
  public override name = "UsageError";
}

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

Read and change the board without the page. An open page shows the change.

  gameplan list                              the sheets
  gameplan list Tasks State=doing Type!=bug  a sheet's columns and rows
  gameplan add Tasks "Task=Draw the map" State=backlog --under <row>
  gameplan set Tasks <row> State=done "Note=waits for the art"

A <row> is its id, or its name while no other row has it. "Column=" empties the
cell. --under nests the new row and can be left out. --file works here too.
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
  const parsed = /^\d+$/v.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PORT) {
    throw new UsageError(`invalid --port value: ${value}`);
  }

  return parsed;
};

interface FlagRead {
  readonly changes: Partial<ParsedArguments>;
  // How many entries of the command line it took: the flag and any value.
  readonly used: number;
}

// What the flag at argv[index] sets.
const readFlag = (argv: readonly string[], index: number): FlagRead => {
  const flag = argv[index] ?? "";
  switch (flag) {
    case "--file": {
      return { changes: { fileName: valueFor(argv, index, flag) }, used: 2 };
    }
    case "--no-open": {
      return { changes: { noOpen: true }, used: 1 };
    }
    case "--port": {
      const port = parsePort(valueFor(argv, index, flag));
      return { changes: { port, portExplicit: true }, used: 2 };
    }
    default: {
      throw new UsageError(`unknown option: ${flag}`);
    }
  }
};

const parseArguments = (argv: readonly string[]): ParsedArguments => {
  let parsed: ParsedArguments = {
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
    const { changes, used } = readFlag(argv, index);
    parsed = { ...parsed, ...changes };
    index += used;
  }

  return parsed;
};

const detectBrowserOpener = (url: string, target: BrowserPlatform): BrowserOpener => {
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

const isWslProcVersion = (procVersion: string): boolean =>
  procVersion.toLowerCase().includes("microsoft");

const currentBrowserPlatform = (): BrowserPlatform => ({
  isWsl: existsSync("/proc/version") && isWslProcVersion(readFileSync("/proc/version", "utf8")),
  platform: process.platform,
});

/**
Starts the command without waiting on it; a failure to start goes to `onError`, never a throw.
On some Linux desktops the opener stays on as the browser itself, so it must outlive this process
and write as much as it likes: it gets its own process group and no pipe to this one.
*/
const spawnDetached = (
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
  // Best effort; the URL is printed regardless
};

const openBrowser = (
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
  const last = isExplicit ? first : Math.min(first + PORT_SCAN, MAX_PORT);
  return listenFrom(server, first, { first, last, windows: { held: await read(), read } });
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

interface BoardLine {
  readonly fileName: string;
  readonly under: string | undefined;
  readonly words: readonly string[];
}

const BOARD_FLAGS: ReadonlySet<string | undefined> = new Set(["--file", "--under"]);

const flagValue = (argv: readonly string[], flag: string): string | undefined => {
  const index = argv.lastIndexOf(flag);
  return index === -1 ? undefined : valueFor(argv, index, flag);
};

// `add Tasks "Task=..." --file plan.json`: the flags may stand anywhere among the words.
const readBoardLine = (argv: readonly string[]): BoardLine => {
  const fileName = flagValue(argv, "--file") ?? DEFAULT_FILE;
  const under = flagValue(argv, "--under");
  const words = argv.filter(
    (word, index) => !BOARD_FLAGS.has(word) && !BOARD_FLAGS.has(argv[index - 1]),
  );
  const unknown = words.find((word) => word.startsWith("--"));
  if (unknown !== undefined) {
    throw new UsageError(`unknown option: ${unknown}`);
  }

  return { fileName, under, words };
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
  const { appHtml, registryPath } = options;
  const server = createGameplanServer({ appHtml, filePath, registryPath });

  const askWindows = currentBrowserPlatform().isWsl ? readWindowsPorts : noWindowsPorts;
  const windowsPorts = options.windowsPorts ?? askWindows;
  const port = await listenWithFallback(server, parsed.port, {
    isExplicit: parsed.portExplicit,
    windowsPorts,
  });

  await new Promise<void>((resolve, reject) => {
    void (async () => {
      const state = await ensureBoardFile({ filePath, projectName });
      if (state === "created") {
        stdout.write(`created ${filePath}\n`);
      }

      // The list only bookmarks the board, which can be served without it.
      try {
        await registerProject(filePath, registryPath);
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

// What a board command prints, or undefined when the words are no board command.
const runOnBoard = async ({ argv, cwd }: RunGameplanCliOptions): Promise<string | undefined> => {
  const [name, ...rest] = argv;
  if (name === undefined || !BOARD_COMMANDS.has(name)) return undefined;
  if (rest.includes("--help") || rest.includes("-h")) return usage;
  const { fileName, under, words } = readBoardLine(rest);
  return runBoardCommand(resolveBoardPath(cwd, fileName), { name, under, words });
};

const runGameplanCli = async (options: RunGameplanCliOptions): Promise<GameplanCliResult> => {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  try {
    const report = await runOnBoard(options);
    if (report !== undefined) {
      stdout.write(report);
      return { exitCode: 0, server: undefined };
    }

    return await startGameplan(options, stdout, stderr);
  } catch (error) {
    if (error instanceof StartupError || error instanceof CommandError) {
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
const runGameplanEntry = async (options: RunGameplanCliOptions): Promise<void> => {
  try {
    const result = await runGameplanCli(options);
    process.exitCode = result.exitCode;
  } catch (error) {
    (options.stderr ?? process.stderr).write(`gameplan: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
};

export { runGameplanEntry };
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export {
  currentBrowserPlatform,
  detectBrowserOpener,
  isWslProcVersion,
  listenWithFallback,
  openBrowser,
  parseArguments,
  PortUnavailableError,
  runGameplanCli,
  spawnDetached,
  UsageError,
};
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export type { BrowserPlatform, GameplanCliResult, LaunchCommand, ParsedArguments };
