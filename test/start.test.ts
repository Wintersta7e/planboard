import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { openedPathTag, readProjectRegistry, registerProject } from "../src/projects.js";
import { runCli, runCliOnFreePort } from "./cli-harness.js";
import type { CliRun } from "./cli-harness.js";
import { BOARD_FILE, temporaryDirectory } from "./helpers.js";

const BOARD = JSON.stringify({
  project: "Mine",
  sheets: [{ columns: [], id: "s", name: "Tasks", rows: [] }],
  version: 1,
});

interface Joined {
  directory: string;
  port: string;
  registryPath: string;
  start: (...argv: readonly string[]) => Promise<CliRun>;
}

// A planboard that runs, and a folder beside it to start another one from.
const besideRunning = async (): Promise<Joined> => {
  const first = await temporaryDirectory();
  const { port } = await runCliOnFreePort(first, "--no-open");
  const directory = path.join(first, "second");
  await mkdir(directory);
  const registryPath = path.join(first, ".planboard-test-registry", "projects.json");
  const start = async (...argv: readonly string[]): Promise<CliRun> =>
    runCli(["--port", String(port), ...argv], directory, registryPath);
  return { directory, port: String(port), registryPath, start };
};

describe("a start while a planboard runs", () => {
  it("opens the board in a tab of the one that runs", async () => {
    expect.hasAssertions();

    const { directory, port, start } = await besideRunning();
    const run = await start();
    const filePath = path.join(directory, BOARD_FILE);
    const url = `http://127.0.0.1:${port}/?project=${openedPathTag(filePath)}`;

    expect(run.result).toStrictEqual({ exitCode: 0, server: undefined });
    expect(run.opened).toStrictEqual([url]);
    expect(run.stderr()).toBe("");
    expect(run.stdout()).toBe(
      [
        `created ${filePath}`,
        `planboard  ${url}`,
        `  file    ${filePath}`,
        "  runs already; this opens another tab of it",
        "",
      ].join("\n"),
    );
  });

  it("finds the board there under the name in the address", async () => {
    expect.hasAssertions();

    const { directory, port, start } = await besideRunning();
    const run = await start("--no-open");
    const tag = openedPathTag(path.join(directory, BOARD_FILE));
    const response = await fetch(`http://127.0.0.1:${port}/api/data`, {
      headers: { "Planboard-Project": tag },
    });

    expect(run.opened).toStrictEqual([]);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ project: "second" });
  });

  it("opens the overview there for --projects, and creates nothing", async () => {
    expect.hasAssertions();

    const { directory, port, start } = await besideRunning();
    const run = await start("--projects");

    expect(run.opened).toStrictEqual([`http://127.0.0.1:${port}/?projects`]);
    await expect(readdir(directory)).resolves.toStrictEqual([]);
  });

  // Another list means another user or a test: that server could not find this board.
  it("leaves a planboard with another project list alone", async () => {
    expect.hasAssertions();

    const { directory, port } = await besideRunning();
    const run = await runCli(["--port", port], directory);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe(`planboard: port ${port} is already in use\n`);
    expect(run.opened).toStrictEqual([]);
  });

  it("fails when the board cannot be put on the list the two share", async () => {
    expect.hasAssertions();

    const { registryPath, start } = await besideRunning();
    await rm(registryPath);
    await mkdir(registryPath);

    await expect(start()).rejects.toThrow("EISDIR");
  });

  it("does not wait for long on a program that never answers", async () => {
    expect.hasAssertions();

    const silent = createServer();
    await new Promise<void>((resolve) => {
      silent.listen(0, "127.0.0.1", resolve);
    });
    const sockets = new Set<{ destroy: () => unknown }>();
    silent.on("connection", (socket) => {
      sockets.add(socket);
    });
    onTestFinished(() => {
      for (const socket of sockets) socket.destroy();
      silent.close();
    });
    const address = silent.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const run = await runCli(["--port", String(port)], await temporaryDirectory());

    expect(run.stderr()).toBe(`planboard: port ${String(port)} is already in use\n`);
  });
});

describe("a start with --projects", () => {
  it("serves the first listed board that can be read, and opens the overview", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const registryPath = path.join(cwd, ".planboard-test-registry", "projects.json");
    await registerProject(path.join(cwd, "gone.json"), registryPath);
    await writeFile(path.join(cwd, "broken.json"), "{");
    await registerProject(path.join(cwd, "broken.json"), registryPath);
    await writeFile(path.join(cwd, "whole.json"), BOARD);
    await registerProject(path.join(cwd, "whole.json"), registryPath);
    const run = await runCliOnFreePort(cwd, "--projects");

    expect(run.opened).toStrictEqual([`http://127.0.0.1:${String(run.port)}/?projects`]);
    expect(run.stdout()).toContain(`  file    ${path.join(cwd, "whole.json")}\n`);
    expect(run.stdout()).not.toContain("created");
  });

  it("says so when no project is on the list, and creates no board", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const run = await runCliOnFreePort(cwd, "--projects");

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toBe(
      "planboard: no projects on the list yet; start planboard in a project's folder\n",
    );
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });
});

describe("planboard track", () => {
  it("puts the board on the list once and starts nothing", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const filePath = path.join(cwd, "plan.json");
    await writeFile(filePath, BOARD);
    await runCli(["track", "--file", "plan.json"], cwd);
    const run = await runCli(["track", "--file", "plan.json"], cwd);
    const registryPath = path.join(cwd, ".planboard-test-registry", "projects.json");
    const { projects } = await readProjectRegistry(registryPath);

    expect(run.result).toStrictEqual({ exitCode: 0, server: undefined });
    expect(run.stdout()).toBe(`on the list: ${path.basename(cwd)}  ${filePath}\n`);
    expect(run.opened).toStrictEqual([]);
    expect(projects.map((project) => project.path)).toStrictEqual([filePath]);
  });

  it("refuses a folder without a board and creates none", async () => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    const run = await runCli(["track"], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toContain(`no board at ${path.join(cwd, BOARD_FILE)}`);
    await expect(readdir(cwd)).resolves.toStrictEqual([]);
  });

  it.each([
    ["a board without sheets", ["--file", "bare.json"], "it has no sheets"],
    ["a word too many", ["Tasks"], "track takes only --file"],
    ["--under", ["--under", "x"], "track takes only --file"],
  ])("refuses %s and lists nothing", async (_label, argv, reason) => {
    expect.hasAssertions();

    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, BOARD_FILE), BOARD);
    await writeFile(path.join(cwd, "bare.json"), '{"sheets":[]}');
    const run = await runCli(["track", ...argv], cwd);

    expect(run.result).toStrictEqual({ exitCode: 1, server: undefined });
    expect(run.stderr()).toContain(reason);
    await expect(readdir(cwd)).resolves.toStrictEqual(["bare.json", BOARD_FILE]);
  });
});
