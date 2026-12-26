// The default export is the live process object; a namespace import's properties are read-only,
// and the entry sets process.exitCode.
import process from "node:process";

import { BOARD_COMMANDS, CommandError, runBoardCommand } from "./board-commands.js";
import { DEFAULT_PORT, MAX_PORT, StartupError } from "./ports.js";
import { registerProject } from "./projects.js";
import { errorMessage, startGameplan } from "./start.js";
import type { GameplanCliResult, ParsedArguments, RunGameplanCliOptions } from "./start.js";
import { resolveBoardPath } from "./store.js";

/**
A rejected command line. Reported on stderr with an exit code, never as a stack trace.
*/
class UsageError extends Error {
  public override name = "UsageError";
}

const DEFAULT_FILE = "gameplan.json";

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
  gameplan --projects   open the overview of all your projects, from anywhere

One server is enough for all of them: while one runs, starting gameplan again
opens another tab of it. Each tab has its own project.

Read and change the board without the page. An open page shows the change.

  gameplan list                              the sheets
  gameplan list Tasks State=doing Type!=bug  a sheet's columns and rows
  gameplan add Tasks "Task=Draw the map" State=backlog --under <row>
  gameplan set Tasks <row> State=done "Note=waits for the art"

A <row> is its id, or its name while no other row has it. "Column=" empties the
cell. --under nests the new row and can be left out. --file works here too.

  gameplan track        put this folder's board on the list of projects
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
    case "--projects": {
      return { changes: { projects: true }, used: 1 };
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
    projects: false,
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

const TRACK = "track";
const COMMANDS: ReadonlySet<string> = new Set([TRACK, ...BOARD_COMMANDS]);

// Puts a board on the list without starting anything. The list command reads it first, so what
// is no board is refused with the reason.
const track = async (filePath: string, registryPath: string | undefined): Promise<string> => {
  await runBoardCommand(filePath, { name: "list", under: undefined, words: [] });
  const { name, path } = await registerProject(filePath, registryPath);
  return `on the list: ${name}  ${path}\n`;
};

// What a board command prints, or undefined when the words are no board command.
const runOnBoard = async (options: RunGameplanCliOptions): Promise<string | undefined> => {
  const { argv, cwd, registryPath } = options;
  const [name, ...rest] = argv;
  if (name === undefined || !COMMANDS.has(name)) return undefined;
  if (rest.includes("--help") || rest.includes("-h")) return usage;
  const { fileName, under, words } = readBoardLine(rest);
  const filePath = resolveBoardPath(cwd, fileName);
  if (name !== TRACK) return runBoardCommand(filePath, { name, under, words });
  if (under !== undefined || words.length > 0) throw new UsageError("track takes only --file");
  return track(filePath, registryPath);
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

    const parsed = parseArguments(options.argv);
    if (parsed.help) {
      stdout.write(usage);
      return { exitCode: 0, server: undefined };
    }

    return await startGameplan(options, parsed);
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
export { parseArguments, runGameplanCli, UsageError };
