import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, Server } from "node:http";
import path from "node:path";
import process from "node:process";
import { Writable } from "node:stream";

import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { MockInstance } from "vitest";

import {
  currentBrowserPlatform,
  detectBrowserOpener,
  isWslProcVersion,
  listenWithFallback,
  openBrowser,
  parseArguments,
  PortUnavailableError,
  runGameplanCli,
  runGameplanEntry,
  spawnDetached,
  UsageError,
} from "../src/cli-runtime.js";
import type { BrowserPlatform, GameplanCliResult, LaunchCommand } from "../src/cli-runtime.js";
import { BOARD_FILE, busyPort, closeHttpServer, freePort, temporaryDirectory } from "./helpers.js";

const APP_HTML = "<!doctype html><title>gameplan</title>";
const SERVED_URL = "http://127.0.0.1:7777";

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

interface Collector {
  stream: Writable;
  text: () => string;
}

const collector = (): Collector => {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });

  return { stream, text: () => chunks.join("") };
};

// What the Windows of this computer listens on must not decide a test.
const noPorts = (): ReadonlySet<number> => new Set();

interface CliRun {
  opened: string[];
  result: GameplanCliResult;
  /**
  Live, so output written after start-up is visible too.
  */
  stderr: () => string;
  stdout: () => string;
}

const runCli = async (
  argv: readonly string[],
  cwd: string,
  registryPath = path.join(cwd, ".gameplan-test-registry", "projects.json"),
): Promise<CliRun> => {
  const out = collector();
  const error = collector();
  const opened: string[] = [];

  const recorded = {
    openBrowser: (url: string): void => {
      opened.push(url);
    },
    stderr: error.stream,
    stdout: out.stream,
    windowsPorts: noPorts,
  };
  const appHtml = APP_HTML;
  const result = await runGameplanCli({ ...recorded, appHtml, argv, cwd, registryPath });

  const { server } = result;
  if (server !== undefined) {
    onTestFinished(async () => {
      await closeHttpServer(server);
    });
  }

  return { opened, result, stderr: error.text, stdout: out.text };
};

// How many starts may lose their port to another process before the failure is reported.
const MAX_START_ATTEMPTS = 5;

// Start on a port found free. That port is released before the start binds it, so any other
// socket may take it in between, and the start then rightly refuses it with its one-line report.
// Only that refusal is retried, on a fresh port; every other outcome reaches the test as it was.
const onFreePort = async <T>(
  start: (port: number) => Promise<T>,
  stderrOf: (outcome: T) => string,
  attemptsLeft = MAX_START_ATTEMPTS,
): Promise<{ outcome: T; port: number }> => {
  const port = await freePort();
  const outcome = await start(port);
  const hasLostThePort = stderrOf(outcome) === `gameplan: port ${String(port)} is already in use\n`;
  return hasLostThePort && attemptsLeft > 1
    ? onFreePort(start, stderrOf, attemptsLeft - 1)
    : { outcome, port };
};

const runCliOnFreePort = async (
  cwd: string,
  ...flags: readonly string[]
): Promise<CliRun & { port: number }> => {
  const { outcome, port } = await onFreePort(
    async (candidate) => runCli([...flags, "--port", String(candidate)], cwd),
    (run) => run.stderr(),
  );
  return { ...outcome, port };
};

const startInFreshDirectory = async (): Promise<{
  cwd: string;
  filePath: string;
  port: number;
  run: CliRun;
}> => {
  const cwd = await temporaryDirectory();
  const { port, ...run } = await runCliOnFreePort(cwd, "--no-open");
  const filePath = path.join(cwd, "gameplan.json");
  return { cwd, filePath, port, run };
};

const trackedServer = (): Server => {
  const created = createServer();
  onTestFinished(() => {
    created.close();
  });
  return created;
};

interface FailingLauncher {
  launch: LaunchCommand;
  tried: string[][];
}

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

describe(parseArguments, () => {
  it("defaults to gameplan.json on port 7777 with the browser opened", () => {
    expect.hasAssertions();
    expect(parseArguments([])).toStrictEqual({
      fileName: "gameplan.json",
      help: false,
      noOpen: false,
      port: 7777,
      portExplicit: false,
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

describe("browser opener", () => {
  it("starts the Windows shell on win32", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "win32" })).toStrictEqual({
      args: ["/c", "start", "", SERVED_URL],
      command: "cmd.exe",
    });
  });

  it("uses open on darwin", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "darwin" })).toStrictEqual({
      args: [SERVED_URL],
      command: "open",
    });
  });

  it("uses wslview under WSL", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "linux" })).toStrictEqual({
      args: [SERVED_URL],
      command: "wslview",
    });
  });

  it("uses xdg-open on plain linux", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "linux" })).toStrictEqual({
      args: [SERVED_URL],
      command: "xdg-open",
    });
  });

  it("uses xdg-open on other unixes", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "freebsd" })).toStrictEqual({
      args: [SERVED_URL],
      command: "xdg-open",
    });
  });

  it("checks the platform before the WSL hint", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "win32" }).command).toBe(
      "cmd.exe",
    );
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "darwin" }).command).toBe(
      "open",
    );
  });

  it.each<[string, boolean]>([
    ["Linux version 5.15.167.4-microsoft-standard-WSL2 (root@build)", true],
    ["Linux version 6.8.0-45-generic (buildd@lcy02-amd64-098)", false],
    ["MICROSOFT", true],
    ["", false],
  ])("reads WSL out of /proc/version: %s", (procVersion, expected) => {
    expect.hasAssertions();
    expect(isWslProcVersion(procVersion)).toBe(expected);
  });

  it("describes the running platform without launching anything", () => {
    expect.hasAssertions();

    const platform = currentBrowserPlatform();

    expect(platform.platform).toBe(process.platform);
    expect(platform.isWsl).toBeTypeOf("boolean");
  });

  it("hands the platform's command to the launcher instead of spawning it", () => {
    expect.hasAssertions();

    const launched: { args: readonly string[]; command: string }[] = [];

    openBrowser(SERVED_URL, (command, commandArguments) => {
      launched.push({ args: commandArguments, command });
    });

    expect(launched).toStrictEqual([detectBrowserOpener(SERVED_URL, currentBrowserPlatform())]);
  });

  // Each launch fails with the code queued for it; the list records what was tried.
  const failingLauncher = (codes: readonly (string | undefined)[]): FailingLauncher => {
    const tried: string[][] = [];
    const queued = codes.values();
    const launch: LaunchCommand = (command, commandArguments, onError) => {
      tried.push([command, ...commandArguments]);
      const code = queued.next().value;
      if (code !== undefined) onError(Object.assign(new Error(code), { code }));
    };
    return { launch, tried };
  };

  // Ubuntu on WSL ships without wslview; the Windows shell is always reachable through interop.
  it("falls back to the Windows shell when WSL has no wslview", () => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher(["ENOENT"]);
    openBrowser(SERVED_URL, launch, { isWsl: true, platform: "linux" });

    expect(tried).toStrictEqual([
      ["wslview", SERVED_URL],
      ["cmd.exe", "/c", "start", "", SERVED_URL],
    ]);
  });

  it("stops quietly when the Windows shell is missing too", () => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher(["ENOENT", "ENOENT"]);

    expect(() => {
      openBrowser(SERVED_URL, launch, { isWsl: true, platform: "linux" });
    }).not.toThrow();
    expect(tried).toHaveLength(2);
  });

  it.each<[string, BrowserPlatform, string | undefined]>([
    ["wslview ran and failed", { isWsl: true, platform: "linux" }, "1"],
    ["wslview opened the page", { isWsl: true, platform: "linux" }, undefined],
    ["xdg-open is missing outside WSL", { isWsl: false, platform: "linux" }, "ENOENT"],
  ])("tries nothing else when %s", (_case, target, code) => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher([code]);
    openBrowser(SERVED_URL, launch, target);

    expect(tried).toHaveLength(1);
  });

  it("reports a command that cannot start instead of throwing", async () => {
    expect.hasAssertions();

    const code = await new Promise<unknown>((resolve) => {
      spawnDetached("gameplan-no-such-opener", [SERVED_URL], (error) => {
        resolve(error.code);
      });
    });

    expect(code).toBe("ENOENT");
  });

  it("reports nothing when the command succeeds", async () => {
    expect.hasAssertions();

    const errors: unknown[] = [];
    const child = spawnDetached(process.execPath, ["-e", ""], (error) => {
      errors.push(error);
    });
    await once(child, "close");

    expect(errors).toStrictEqual([]);
  });

  // On some desktops xdg-open stays on as the browser, which writes to its output for hours.
  it("lets the command write as much as it likes", async () => {
    expect.hasAssertions();

    const marker = path.join(await temporaryDirectory(), "still-running");
    const script = `
      process.stdout.write("x".repeat(3 * 1024 * 1024));
      setTimeout(() => require("node:fs").writeFileSync(process.argv[1], ""), 300);`;
    const errors: unknown[] = [];
    const child = spawnDetached(process.execPath, ["-e", script, marker], (error) => {
      errors.push(error);
    });
    await once(child, "close");

    expect(errors).toStrictEqual([]);
    expect(existsSync(marker)).toBe(true);
  });

  // Ctrl-C in the terminal goes to a whole process group, and must stop the server alone.
  it.skipIf(process.platform === "win32")(
    "starts the command in its own process group",
    async () => {
      expect.hasAssertions();

      const child = spawnDetached(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"], () => {
        // Nothing to report: the command is there.
      });
      const closed = once(child, "close");

      try {
        // A negative id names a group; it throws when there is none.
        expect(process.kill(-(child.pid ?? NaN), "SIGTERM")).toBe(true);
      } finally {
        child.kill();
        await closed;
      }
    },
  );
});

describe(runGameplanCli, () => {
  it("prints usage for --help and starts nothing", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCli(["--help"], cwd);

    expect(run.result).toStrictEqual({ exitCode: 0, server: undefined });
    expect(run.stdout()).toContain("gameplan -- a local planning board for game projects.");
    expect(run.stderr()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });

  it("reports a bad command line on stderr, exits 1, and writes no board", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();

    const run = await runCli(["--port", "abc"], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe("gameplan: invalid --port value: abc\ntry: gameplan --help\n");
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });

  it.each<[string[], string]>([
    [["--port"], "gameplan: missing value after --port\n"],
    [["--file"], "gameplan: missing value after --file\n"],
    [["--port=8080"], "gameplan: unknown option: --port=8080\n"],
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
        `gameplan  http://127.0.0.1:${String(port)}`,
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

  it("leaves a board deleted while the server runs deleted", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const filePath = path.join(cwd, "gameplan.json");
    const run = await runCliOnFreePort(cwd, "--no-open");
    await rm(filePath);

    const response = await fetch(`http://127.0.0.1:${String(run.port)}/api/data`);

    expect(response.status).toBe(404);
    await expect(readdir(cwd)).resolves.not.toContain("gameplan.json");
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
    expect(run.stderr()).toBe(`gameplan: port ${String(port)} is already in use\n`);
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.not.toContain("gameplan.json");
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
    expect(run.stderr()).toBe("gameplan: --file must name a file, not a folder\n");
    expect(run.stdout()).toBe("");
    await expect(readdir(cwd)).resolves.toStrictEqual(["boards"]);
  });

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

      await expect(
        listenWithFallback(trackedServer(), taken, { isExplicit: true }),
      ).rejects.toThrow(new PortUnavailableError(`port ${String(taken)} is already in use`));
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

  // The plan is on a drive that is not there right now. Replacing the link with a new board would
  // leave the plan behind once the drive is back.
  it("refuses a board that is a link to nothing, and keeps the link", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const filePath = path.join(cwd, "gameplan.json");
    const target = path.join(cwd, "unplugged", "gameplan.json");
    await symlink(target, filePath);

    const run = await runCli(["--no-open", "--port", String(await freePort())], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe(`gameplan: ${filePath} is a link to a file that cannot be found\n`);
    expect(run.stdout()).toBe("");
    await expect(readlink(filePath)).resolves.toBe(target);
    await expect(readdir(cwd)).resolves.toStrictEqual(["gameplan.json"]);
  });

  it("serves the board with a warning when the project list cannot be written", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    // A plain file where the list's folder has to go.
    await writeFile(path.join(cwd, ".gameplan-test-registry"), "not a folder", "utf8");

    const run = await runCliOnFreePort(cwd, "--no-open");
    const response = await fetch(`http://127.0.0.1:${String(run.port)}/api/data`);

    expect(run.result.exitCode).toBe(0);
    expect(run.stderr()).toMatch(/^gameplan: could not update the project list: [^\n]+\n$/v);
    expect(response.status).toBe(200);
  });

  it("names the project after the drive when it starts at the root of one", async () => {
    expect.hasAssertions();

    const { root } = path.parse(process.cwd());
    const filePath = path.join(await temporaryDirectory(), "gameplan.json");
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

// What bin/gameplan.js and both single-file executables run: the exit code the command line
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
      registryPath: path.join(cwd, ".gameplan-test-registry", "projects.json"),
      stderr: error.stream,
      stdout: collector().stream,
      windowsPorts: noPorts,
    };
    await runGameplanEntry({ ...surroundings, argv, cwd });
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
    [["list", "Nope"], 'gameplan: no sheet "Nope"; the sheets are: Tasks\n'],
    [["list", "--port", "1"], "gameplan: unknown option: --port\ntry: gameplan --help\n"],
    [["list", "--file"], "gameplan: missing value after --file\ntry: gameplan --help\n"],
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

    expect(list.stderr()).toContain("gameplan: no board at ");
    expect(existsSync(path.join(cwd, BOARD_FILE))).toBe(false);
    expect(help.stdout()).toContain("gameplan add Tasks");
  });
});

describe(runGameplanEntry, () => {
  it("exits 1 on a bad command line", async () => {
    expect.hasAssertions();

    const run = await runEntry(["--port", "abc"], await temporaryDirectory());

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("gameplan: invalid --port value: abc\n");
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
    expect(run.stderr).toMatch(/^gameplan: EEXIST: [^\n]*\n$/v);
  });
});
