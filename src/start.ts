import type { Server } from "node:http";
import process from "node:process";

import { currentBrowserPlatform, openBrowser } from "./browser.js";
import { createPlanboardServer } from "./http.js";
import { launchBoard } from "./launch-board.js";
import { listenWithFallback, noWindowsPorts, portRange } from "./ports.js";
import {
  openedPathTag,
  projectNameForDirectory,
  registerProject,
  resolveProjectRegistryPath,
} from "./projects.js";
import { findRunning } from "./running.js";
import { ensureBoardFile } from "./store.js";
import { readWindowsPorts } from "./windows-ports.js";
import type { WindowsPortsReader } from "./windows-ports.js";

interface ParsedArguments {
  // Undefined for the board of the folder it starts in
  fileName: string | undefined;
  help: boolean;
  noOpen: boolean;
  port: number;
  /**
  True when --port named it. A port you asked for is honoured exactly; a default one gives way.
  */
  portExplicit: boolean;
  /**
  True for a start on the list of projects instead of on the board of a folder.
  */
  projects: boolean;
}

interface RunPlanboardCliOptions {
  readonly appHtml: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly openBrowser?: (url: string) => void;
  readonly registryPath?: string;
  readonly stderr?: NodeJS.WritableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly windowsPorts?: WindowsPortsReader;
}

interface PlanboardCliResult {
  /**
  0 when the server started, a running one took over or --help was printed, 1 when the command
  line was rejected or the port could not be had.
  */
  exitCode: number;
  /**
  The listening server, or undefined when nothing was started (--help, bad arguments, no port, one
  that already runs).
  */
  server: Server | undefined;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Start {
  readonly filePath: string;
  readonly options: RunPlanboardCliOptions;
  readonly parsed: Readonly<ParsedArguments>;
  readonly registryPath: string;
  readonly stderr: NodeJS.WritableStream;
  readonly stdout: NodeJS.WritableStream;
}

const createBoard = async ({ filePath, options, stdout }: Start): Promise<void> => {
  const projectName = projectNameForDirectory(options.cwd);
  const state = await ensureBoardFile({ filePath, projectName });
  if (state === "created") {
    stdout.write(`created ${filePath}\n`);
  }
};

const open = ({ options, parsed }: Start, url: string): void => {
  if (!parsed.noOpen) (options.openBrowser ?? openBrowser)(url);
};

const OVERVIEW = "/?projects";

// Hands the board to the server that runs already. It finds the board on the list it shares with
// this start, so here a list that cannot be written is a failure.
const joinRunning = async (start: Start, port: number): Promise<PlanboardCliResult> => {
  const { filePath, parsed, registryPath, stdout } = start;
  await createBoard(start);
  const project = await registerProject(filePath, registryPath);
  const page = parsed.projects ? OVERVIEW : `/?project=${openedPathTag(project.path)}`;
  const url = `http://127.0.0.1:${String(port)}${page}`;
  stdout.write(`planboard  ${url}\n`);
  stdout.write(`  file    ${filePath}\n`);
  stdout.write("  runs already; this opens another tab of it\n");
  open(start, url);
  return { exitCode: 0, server: undefined };
};

const serve = async (start: Start): Promise<PlanboardCliResult> => {
  const { filePath, options, parsed, registryPath, stderr, stdout } = start;
  const server = createPlanboardServer({ appHtml: options.appHtml, filePath, registryPath });
  const askWindows = currentBrowserPlatform().isWsl ? readWindowsPorts : noWindowsPorts;
  const port = await listenWithFallback(server, parsed.port, {
    isExplicit: parsed.portExplicit,
    windowsPorts: options.windowsPorts ?? askWindows,
  });

  try {
    await createBoard(start);
  } catch (error) {
    // Started but unusable: give the port back instead of serving a board we cannot write.
    server.close();
    throw error;
  }

  // The list only bookmarks the board, which can be served without it.
  try {
    await registerProject(filePath, registryPath);
  } catch (error) {
    stderr.write(`planboard: could not update the project list: ${errorMessage(error)}\n`);
  }

  const url = `http://127.0.0.1:${String(port)}`;
  stdout.write(`planboard  ${url}\n`);
  stdout.write(`  file    ${filePath}\n`);
  stdout.write("  stop    Ctrl-C\n");
  open(start, parsed.projects ? `${url}${OVERVIEW}` : url);
  return { exitCode: 0, server };
};

/**
Opens the board: in a tab of the planboard that already runs, or else on a new server.
*/
const startPlanboard = async (
  options: RunPlanboardCliOptions,
  parsed: Readonly<ParsedArguments>,
): Promise<PlanboardCliResult> => {
  const { cwd, stderr = process.stderr, stdout = process.stdout } = options;
  const registryPath = options.registryPath ?? resolveProjectRegistryPath();
  const { fileName, projects } = parsed;
  const filePath = await launchBoard({ cwd, fileName, projects, registryPath });
  const start = { filePath, options, parsed, registryPath, stderr, stdout };
  const running = await findRunning(portRange(parsed.port, parsed.portExplicit), registryPath);
  return running === undefined ? serve(start) : joinRunning(start, running);
};

export { errorMessage, startPlanboard };
export type { PlanboardCliResult, ParsedArguments, RunPlanboardCliOptions };
