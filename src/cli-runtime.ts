import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import * as process from "node:process";

import { createGameplanServer } from "./http.js";
import { ensureBoardFile, resolveBoardPath } from "./store.js";

export interface ParsedArgs {
  fileName: string;
  help: boolean;
  noOpen: boolean;
  port: number;
}

export interface RunGameplanCliOptions {
  appHtml: string;
  argv: readonly string[];
  cwd: string;
  stderr?: NodeJS.WritableStream;
  stdout?: NodeJS.WritableStream;
}

interface BrowserOpener {
  args: string[];
  command: string;
}

const DEFAULT_PORT = 7777;

const usage = `gameplan -- a local planning board for game projects.

Zero dependencies. Serves a table app and reads/writes ONE file: ./gameplan.json
in whatever directory you launch it from. That file is the whole database --
commit it with the project, diff it, edit it by hand if you like.

  gameplan              serve ./gameplan.json  (creates it from a template)
  gameplan --port 8080
  gameplan --file plan/story.json
  gameplan --no-open
`;

const argValue = (argv: readonly string[], flag: string, defaultValue: string): string => {
  const index = argv.indexOf(flag);
  if (index < 0) {
    return defaultValue;
  }

  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    return defaultValue;
  }

  return value;
};

const parsePort = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`invalid --port value: ${value}`);
  }

  return parsed;
};

export const parseArgs = (argv: readonly string[]): ParsedArgs => ({
  fileName: argValue(argv, "--file", "gameplan.json"),
  help: argv.includes("--help") || argv.includes("-h"),
  noOpen: argv.includes("--no-open"),
  port: parsePort(argValue(argv, "--port", String(DEFAULT_PORT))),
});

const detectBrowserOpener = (url: string): BrowserOpener => {
  if (process.platform === "win32") {
    return { args: ["/c", "start", "", url], command: "cmd.exe" };
  }

  if (process.platform === "darwin") {
    return { args: [url], command: "open" };
  }

  // WSL opens the Windows browser; everything else uses the platform default.
  if (
    existsSync("/proc/version") &&
    readFileSync("/proc/version", "utf8").toLowerCase().includes("microsoft")
  ) {
    return { args: [url], command: "wslview" };
  }

  return { args: [url], command: "xdg-open" };
};

const openBrowser = (url: string): void => {
  const opener = detectBrowserOpener(url);
  execFile(opener.command, opener.args, () => undefined); // best effort; the URL is printed regardless
};

export const runGameplanCli = async (options: RunGameplanCliOptions): Promise<void> => {
  const stdout = options.stdout ?? process.stdout;
  const parsed = parseArgs(options.argv);

  if (parsed.help) {
    stdout.write(usage);
    return;
  }

  const filePath = resolveBoardPath(options.cwd, parsed.fileName);
  const projectName = path.basename(options.cwd);
  const server = createGameplanServer({
    appHtml: options.appHtml,
    filePath,
    onCreated: (createdPath) => {
      stdout.write(`created ${createdPath}\n`);
    },
    projectName,
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };

    server.once("error", onError);
    server.listen(parsed.port, "127.0.0.1", () => {
      server.off("error", onError);
      void (async () => {
        const created = await ensureBoardFile({ filePath, projectName });
        if (created) {
          stdout.write(`created ${filePath}\n`);
        }

        const url = `http://127.0.0.1:${String(parsed.port)}`;
        stdout.write(`gameplan  ${url}\n`);
        stdout.write(`  file    ${filePath}\n`);
        stdout.write("  stop    Ctrl-C\n");

        if (!parsed.noOpen) {
          openBrowser(url);
        }

        resolve();
      })().catch((error: unknown) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  });
};
