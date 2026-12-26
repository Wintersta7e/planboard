import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { Server } from "node:http";
import path from "node:path";
import process from "node:process";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  parseArguments,
  runPlanboardCli,
  runPlanboardEntry,
  UsageError,
} from "../src/cli-runtime.js";
import {
  APP_HTML,
  collector,
  noPorts,
  onFreePort,
  runCli,
  runCliOnFreePort,
} from "./cli-harness.js";
import type { CliRun } from "./cli-harness.js";
import { BOARD_FILE, busyPort, freePort, temporaryDirectory } from "./helpers.js";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const startInFreshDirectory = async (): Promise<{
  cwd: string;
  filePath: string;
  port: number;
  run: CliRun;
}> => {
  const cwd = await temporaryDirectory();
  const { port, ...run } = await runCliOnFreePort(cwd, "--no-open");
  const filePath = path.join(cwd, "planboard.json");
  return { cwd, filePath, port, run };
};

describe(parseArguments, () => {
  it("defaults to the board of the folder on port 7777 with the browser opened", () => {
    expect.hasAssertions();
    expect(parseArguments([])).toStrictEqual({
      fileName: undefined,
      help: false,
      noOpen: false,
      port: 7777,
      portExplicit: false,
      projects: false,
    });
  });

  it("reads --port, --file and --no-open in any order", () => {
    expect.hasAssertions();
    expect(
      parseArguments(["--no-open", "--port", "8080", "--file", "plan/story.json"]),
    ).toStrictEqual({
      fileName: "plan/story.json",
      help: false,
      noOpen: true,
      port: 8080,
      portExplicit: true,
      projects: false,
    });
  });

  it("accepts the lowest and highest valid ports", () => {
    expect.hasAssertions();
    expect(parseArguments(["--port", "1"]).port).toBe(1);
    expect(parseArguments(["--port", "65535"]).port).toBe(65_535);
  });

  it.each(["--help", "-h"])("treats %s as help", (flag) => {
    expect.hasAssertions();
    expect(parseArguments([flag]).help).toBe(true);
  });

  it("prints help rather than failing when help is mixed with junk", () => {
    expect.hasAssertions();
    expect(parseArguments(["--help", "--port", "abc"]).help).toBe(true);
  });

  it.each(["abc", "", "0", "-1", "99999", "65536", "1e3", "0x10", "8080.5", " 8080 "])(
    "rejects --port '%s' instead of falling back to the default",
    (value) => {
      expect.hasAssertions();
      expect(() => parseArguments(["--port", value])).toThrow(UsageError);
      expect(() => parseArguments(["--port", value])).toThrow(`invalid --port value: ${value}`);
    },
  );

  it.each<[string[], string]>([
    [["--port"], "--port"],
    [["--file"], "--file"],
    [["--port", "--no-open"], "--port"],
    [["--file", "--port", "8080"], "--file"],
  ])("rejects %s: a flag with no value is not a default", (argv, flag) => {
    expect.hasAssertions();
    expect(() => parseArguments(argv)).toThrow(UsageError);
    expect(() => parseArguments(argv)).toThrow(`missing value after ${flag}`);
  });

  it.each(["--port=8080", "--prot", "-x", "board.json"])(
    "rejects the unknown option %s",
    (argument) => {
      expect.hasAssertions();
      expect(() => parseArguments([argument])).toThrow(UsageError);
      expect(() => parseArguments([argument])).toThrow(`unknown option: ${argument}`);
    },
  );
});

describe(runPlanboardCli, () => {
  it("prints usage for --help and starts nothing", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCli(["--help"], cwd);

    expect(run.result).toStrictEqual({ exitCode: 0, server: undefined });
    expect(run.stdout()).toContain("planboard -- a local planning board for your projects.");
    expect(run.stderr()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });

  it("reports a bad command line on stderr, exits 1, and writes no board", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCli(["--port", "abc"], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe("planboard: invalid --port value: abc\ntry: planboard --help\n");
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });

  it.each<[string[], string]>([
    [["--port"], "planboard: missing value after --port\n"],
    [["--file"], "planboard: missing value after --file\n"],
    [["--port=8080"], "planboard: unknown option: --port=8080\n"],
  ])("exits 1 on %s", async (argv, message) => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCli(argv, cwd);

    expect(run.result.exitCode).toBe(1);
    expect(run.stderr()).toContain(message);
  });

  it("announces the board it creates in the working directory", async () => {
    expect.hasAssertions();

    const { filePath, port, run } = await startInFreshDirectory();

    expect(run.result.exitCode).toBe(0);
    expect(run.result.server).toBeDefined();
    expect(run.stdout()).toBe(
      [
        `created ${filePath}`,
        `planboard  http://127.0.0.1:${String(port)}`,
        `  file    ${filePath}`,
        "  stop    Ctrl-C",
        "",
      ].join("\n"),
    );
    expect(run.opened).toStrictEqual([]);
  });

  it("serves the board it creates in the working directory", async () => {
    expect.hasAssertions();

    const { cwd, filePath, port } = await startInFreshDirectory();

    const response = await fetch(`http://127.0.0.1:${String(port)}/api/data`);

    expect(response.status).toBe(200);
    expect(parseJson(await response.text())).toMatchObject({ project: path.basename(cwd) });
    await expect(readFile(filePath, "utf8")).resolves.toContain('"project"');
  });

  it("resolves --file against the working directory and creates its directory", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCliOnFreePort(cwd, "--no-open", "--file", "sub/dir/board.json");

    expect(run.result.exitCode).toBe(0);

    const filePath = path.join(cwd, "sub", "dir", "board.json");

    expect(run.stdout()).toContain(`  file    ${filePath}`);
    expect(parseJson(await readFile(filePath, "utf8"))).toMatchObject({
      project: path.basename(cwd),
      version: 1,
    });
  });

  it("opens the browser at the served url unless --no-open is given", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCliOnFreePort(cwd);

    expect(run.opened).toStrictEqual([`http://127.0.0.1:${String(run.port)}`]);
  });

  it("only announces 'created' the first time", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const first = await runCliOnFreePort(cwd, "--no-open");

    expect(first.stdout()).toContain("created ");

    const second = await runCliOnFreePort(cwd, "--no-open");

    expect(second.stdout()).not.toContain("created ");
  });

  it("serves a board of the former name instead of making a second one", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await writeSmallBoard(cwd, "gameplan.json");
    const run = await runCliOnFreePort(cwd, "--no-open");

    expect(run.stdout()).toContain(path.join(cwd, "gameplan.json"));
    await expect(readdir(cwd)).resolves.not.toContain("planboard.json");
  });

  it("leaves a board deleted while the server runs deleted", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const filePath = path.join(cwd, "planboard.json");
    const run = await runCliOnFreePort(cwd, "--no-open");
    await rm(filePath);

    const response = await fetch(`http://127.0.0.1:${String(run.port)}/api/data`);

    expect(response.status).toBe(404);
    await expect(readdir(cwd)).resolves.not.toContain("planboard.json");
    expect(run.stdout().split(`created ${filePath}`)).toHaveLength(2);
  });

  // One line a person can act on, not a Node stack trace, and nothing written for a start that
  // never happened.
  it("names a taken port in one line, exits 1, and writes no board", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const port = await busyPort();
    const run = await runCli(["--no-open", "--port", String(port)], cwd);

    expect(run.result.exitCode).toBe(1);
    expect(run.stderr()).toBe(`planboard: port ${String(port)} is already in use\n`);
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.not.toContain("planboard.json");
  });

  // A folder cannot be read as a board: serving it would answer every load with a raw EISDIR
  // and list the folder as a project.
  it("refuses a --file that names a folder, before serving or registering it", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await mkdir(path.join(cwd, "boards"));
    const argv = ["--no-open", "--port", String(await freePort()), "--file", "boards"];
    const run = await runCli(argv, cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe("planboard: --file must name a file, not a folder\n");
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual(["boards"]);
  });

  // The plan is on a drive that is not there right now. Replacing the link with a new board would
  // leave the plan behind once the drive is back.
  it("refuses a board that is a link to nothing, and keeps the link", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const filePath = path.join(cwd, "planboard.json");
    const target = path.join(cwd, "unplugged", "planboard.json");
    await symlink(target, filePath);

    const run = await runCli(["--no-open", "--port", String(await freePort())], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe(`planboard: ${filePath} is a link to a file that cannot be found\n`);
    expect(run.stdout()).toBe("");
    await expect(readlink(filePath)).resolves.toBe(target);
    await expect(readdir(cwd)).resolves.toStrictEqual(["planboard.json"]);
  });

  it("serves the board with a warning when the project list cannot be written", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    // A plain file where the list's folder has to go.
    await writeFile(path.join(cwd, ".planboard-test-registry"), "not a folder", "utf8");

    const run = await runCliOnFreePort(cwd, "--no-open");
    const response = await fetch(`http://127.0.0.1:${String(run.port)}/api/data`);

    expect(run.result.exitCode).toBe(0);
    expect(run.stderr()).toMatch(/^planboard: could not update the project list: [^\n]+\n$/v);
    expect(response.status).toBe(200);
  });

  it("names the project after the drive when it starts at the root of one", async () => {
    expect.hasAssertions();

    const { root } = path.parse(process.cwd());
    const filePath = path.join(await temporaryDirectory(), "planboard.json");
    const registryPath = path.join(path.dirname(filePath), "registry", "projects.json");
    await onFreePort(
      async (port) =>
        runCli(["--no-open", "--port", String(port), "--file", filePath], root, registryPath),
      (run) => run.stderr(),
    );

    expect(parseJson(await readFile(filePath, "utf8"))).toMatchObject({ project: root });
  });

  it("fails loudly, and gives the port back, when the board cannot be created", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    // A plain file where the board's directory has to go: nothing can be written under it.
    await writeFile(path.join(cwd, "plan"), "not a directory", "utf8");
    const listen = vi.spyOn(Server.prototype, "listen");
    onTestFinished(() => {
      listen.mockRestore();
    });

    await expect(runCliOnFreePort(cwd, "--no-open", "--file", "plan/story.json")).rejects.toThrow(
      "EEXIST",
    );

    // The failed start-up must not leave a listening socket behind. Asked of the server that bound
    // the port, not by binding it again: any other socket may take a released port in between.
    expect(listen.mock.contexts.at(-1)).toHaveProperty("listening", false);
  });
});

// What bin/planboard.js and both single-file executables run: the exit code the command line
// earned, and one line instead of a stack trace for anything else that stops the start.
const runEntry = async (
  argv: readonly string[],
  cwd: string,
): Promise<{ exitCode: typeof process.exitCode; stderr: string }> => {
  const error = collector();
  const before = process.exitCode;
  try {
    const surroundings = {
      appHtml: APP_HTML,
      registryPath: path.join(cwd, ".planboard-test-registry", "projects.json"),
      stderr: error.stream,
      stdout: collector().stream,
      windowsPorts: noPorts,
    };
    await runPlanboardEntry({ ...surroundings, argv, cwd });
    return { exitCode: process.exitCode, stderr: error.text() };
  } finally {
    process.exitCode = before;
  }
};

const writeSmallBoard = async (cwd: string, fileName: string): Promise<void> => {
  const columns = [{ id: "task", name: "Task", type: "text" }];
  const rows = [{ id: "t1", task: "First" }];
  const board = { sheets: [{ columns, id: "tasks", name: "Tasks", rows }] };
  await writeFile(path.join(cwd, fileName), JSON.stringify(board));
};

describe("board commands", () => {
  it("changes the named board and starts no server", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await writeSmallBoard(cwd, "plan.json");
    const added = await runCli(
      ["add", "Tasks", "--file", "plan.json", "Task=New", "--under", "t1"],
      cwd,
    );
    const saved = await readFile(path.join(cwd, "plan.json"), "utf8");

    expect(added.result).toStrictEqual({ exitCode: 0, server: undefined });
    expect(added.opened).toStrictEqual([]);
    expect(added.stdout()).toMatch(/^\S+ {2}New\n$/v);
    expect(saved).toContain('"parentId": "t1"');
  });

  it.each([
    [["list", "Nope"], 'planboard: no sheet "Nope"; the sheets are: Tasks\n'],
    [["list", "--port", "1"], "planboard: unknown option: --port\ntry: planboard --help\n"],
    [["list", "--file"], "planboard: missing value after --file\ntry: planboard --help\n"],
  ])("%j fails with the reason", async (argv, message) => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await writeSmallBoard(cwd, BOARD_FILE);
    const run = await runCli(argv, cwd);

    expect(run.result.exitCode).toBe(1);
    expect(run.stderr()).toBe(message);
    expect(run.stdout()).toBe("");
  });

  it("creates no board where there is none, and explains itself with --help", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const list = await runCli(["list"], cwd);
    const help = await runCli(["add", "-h"], cwd);

    expect(list.stderr()).toContain("planboard: no board at ");
    expect(existsSync(path.join(cwd, BOARD_FILE))).toBe(false);
    expect(help.stdout()).toContain("planboard add Tasks");
  });
});

describe(runPlanboardEntry, () => {
  it("exits 1 on a bad command line", async () => {
    expect.hasAssertions();

    const run = await runEntry(["--port", "abc"], await temporaryDirectory());

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("planboard: invalid --port value: abc\n");
  });

  it("exits 0 for --help", async () => {
    expect.hasAssertions();

    const run = await runEntry(["--help"], await temporaryDirectory());

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
  });

  it("reports any other failure to start in one line and exits 1", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, "plan"), "not a directory", "utf8");
    const { outcome: run } = await onFreePort(
      async (port) => runEntry(["--no-open", "--port", String(port), "--file", "plan/x.json"], cwd),
      (entry) => entry.stderr,
    );

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toMatch(/^planboard: EEXIST: [^\n]*\n$/v);
  });
});
