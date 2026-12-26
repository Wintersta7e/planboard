import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { readBrowseTarget, readProjectDirectory } from "../src/browse.js";
import { createPlanboardServer } from "../src/http.js";
import { registerProject } from "../src/projects.js";
import { listenOnEphemeralPort, temporaryDirectory } from "./helpers.js";

// EPERM cannot be provoked from an unprivileged test, so stat() is made to fail with it. Every
// export stays a spy on the real function until a test says otherwise.
vi.mock(import("node:fs/promises"), { spy: true });

const failWith = (code: string): void => {
  const error = Object.assign(new Error(`${code}: system message, stat '/somewhere'`), { code });
  vi.mocked(stat).mockRejectedValueOnce(error);
};

const active = { filePath: "/board/planboard.json", id: "p" };

describe("a stat() refused with EPERM", () => {
  it("answers the project route's unreadable error, not the system's message", async () => {
    expect.hasAssertions();

    failWith("EPERM");

    await expect(readProjectDirectory({ dir: "/somewhere" })).rejects.toThrow(
      new Error("dir is unreadable"),
    );
  });

  it("answers the browse route's unreadable error, not the system's message", async () => {
    expect.hasAssertions();

    failWith("EPERM");

    await expect(readBrowseTarget("/api/browse?dir=%2Fsomewhere", active)).rejects.toThrow(
      new Error("dir is unreadable"),
    );
  });

  // Codes this guard does not know keep their own message, as before.
  it("passes any other errno through unchanged", async () => {
    expect.hasAssertions();

    failWith("EIO");

    await expect(readProjectDirectory({ dir: "/somewhere" })).rejects.toThrow(
      "EIO: system message",
    );
  });
});

interface RefusedCreate {
  body: unknown;
  projectDirectory: string;
  registryAfter: string;
  registryBefore: string;
  status: number;
}

// The next writeFile() a project create makes is the new board's; ENOSPC and EPERM cannot be
// provoked on demand, so that one call fails with the code instead.
const postProjectWhenCreateFails = async (code: string): Promise<RefusedCreate> => {
  const directory = await temporaryDirectory();
  const registryPath = path.join(directory, "registry", "projects.json");
  const filePath = path.join(directory, "planboard.json");
  await registerProject(filePath, registryPath);
  const server = createPlanboardServer({
    appHtml: "<!doctype html><title>planboard</title>",
    filePath,
    registryPath,
  });
  const { url } = await listenOnEphemeralPort(server);
  const projectDirectory = path.join(directory, "Refused");
  await mkdir(projectDirectory);
  const registryBefore = await readFile(registryPath, "utf8");
  const error = Object.assign(
    new Error(`${code}: system message, open '${projectDirectory}/planboard.json'`),
    { code },
  );
  vi.mocked(writeFile).mockRejectedValueOnce(error);

  const response = await fetch(`${url}/api/projects`, {
    body: JSON.stringify({ dir: projectDirectory }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

  const body: unknown = await response.json();
  const registryAfter = await readFile(registryPath, "utf8");
  const { status } = response;
  return { body, projectDirectory, registryAfter, registryBefore, status };
};

describe("a board create refused by the filesystem", () => {
  it("answers EPERM with the not-writable error and registers nothing", async () => {
    expect.hasAssertions();

    const result = await postProjectWhenCreateFails("EPERM");

    expect(result.status).toBe(400);
    expect(result.body).toStrictEqual({ error: "dir is not writable" });
    expect(result.registryAfter).toBe(result.registryBefore);
    await expect(readdir(result.projectDirectory)).resolves.toStrictEqual([]);
  });

  it("answers any other errno with a named error, never the system's message", async () => {
    expect.hasAssertions();

    const result = await postProjectWhenCreateFails("ENOSPC");

    expect(result.status).toBe(400);
    expect(result.body).toStrictEqual({ error: "could not create planboard.json" });
    expect(result.registryAfter).toBe(result.registryBefore);
    await expect(readdir(result.projectDirectory)).resolves.toStrictEqual([]);
  });
});

// A rename Windows keeps refusing (the board held open elsewhere) cannot be provoked here either.
describe("a board save the filesystem keeps refusing", () => {
  it("answers a named 500, keeps the board and leaves no temp file", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "planboard.json");
    const original = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, original, "utf8");
    const appHtml = "<!doctype html><title>planboard</title>";
    const registryPath = path.join(await temporaryDirectory(), "projects.json");
    const server = createPlanboardServer({ appHtml, filePath, registryPath });
    const { url } = await listenOnEphemeralPort(server);
    const error = Object.assign(new Error(`EPERM: system message, rename '${filePath}'`), {
      code: "EPERM",
    });
    vi.mocked(rename).mockRejectedValue(error);

    let response: Response;
    try {
      response = await fetch(`${url}/api/data`, {
        body: '{"sheets":[],"project":"Edited"}',
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
    } finally {
      vi.mocked(rename).mockReset();
    }

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({ error: "could not save the board" });
    await expect(readFile(filePath, "utf8")).resolves.toBe(original);
    await expect(readdir(directory)).resolves.toStrictEqual(["planboard.json"]);
  });
});

describe("the folder picker when even the open board's drive is gone", () => {
  it("starts at home", async () => {
    expect.hasAssertions();

    onTestFinished(() => {
      vi.mocked(stat).mockReset();
    });
    // The board's folder, then the root above it.
    failWith("ENOENT");
    failWith("ENOENT");

    await expect(readBrowseTarget("/api/browse", active)).resolves.toBe(homedir());
  });
});

const startAndRefuseReads = async (): Promise<{ directory: string; url: string }> => {
  const directory = await temporaryDirectory();
  const filePath = path.join(directory, "planboard.json");
  const registryPath = path.join(directory, "registry", "projects.json");
  await writeFile(filePath, '{"sheets":[]}', "utf8");
  await registerProject(filePath, registryPath);
  const server = createPlanboardServer({ appHtml: "<!doctype html>", filePath, registryPath });
  const { url } = await listenOnEphemeralPort(server);
  const error = Object.assign(new Error(`EBUSY: system message, open '${filePath}'`), {
    code: "EBUSY",
  });
  vi.mocked(readFile).mockRejectedValue(error);
  return { directory, url };
};

// Files another program holds open for longer than the server waits.
describe("reads the filesystem keeps refusing", () => {
  afterEach(() => {
    vi.mocked(readFile).mockReset();
  });

  it("answers a named 500 for the board", async () => {
    expect.hasAssertions();

    const { url } = await startAndRefuseReads();
    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({ error: "could not read the board" });
  });

  it("answers a named 500 for the project list, not an empty list", async () => {
    expect.hasAssertions();

    const { url } = await startAndRefuseReads();
    const response = await fetch(`${url}/api/projects`);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({
      error: "could not read the project list",
    });
  });

  it("refuses to add a project, and leaves no new board behind", async () => {
    expect.hasAssertions();

    const { directory, url } = await startAndRefuseReads();
    const projectDirectory = path.join(directory, "New");
    await mkdir(projectDirectory);
    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDirectory }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "could not read the project list",
    });
    await expect(readdir(projectDirectory)).resolves.toStrictEqual([]);
  });
});

// A list that can be read but not replaced: its folder is read-only, say.
describe("a project list the filesystem refuses to replace", () => {
  afterEach(() => {
    vi.mocked(rename).mockReset();
  });

  it("answers a named error for a project added or removed, and changes nothing listed", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "planboard.json");
    const registryPath = path.join(directory, "registry", "projects.json");
    await writeFile(filePath, '{"sheets":[]}', "utf8");
    await registerProject(filePath, registryPath);
    const other = await registerProject(path.join(directory, "Other", "g.json"), registryPath);
    const before = await readFile(registryPath, "utf8");
    const projectDirectory = path.join(directory, "New");
    await mkdir(projectDirectory);
    const server = createPlanboardServer({ appHtml: "<!doctype html>", filePath, registryPath });
    const { url } = await listenOnEphemeralPort(server);
    const refused = Object.assign(new Error(`EROFS: system message, rename '${registryPath}'`), {
      code: "EROFS",
    });
    vi.mocked(rename).mockRejectedValue(refused);
    const send = async (method: string, body: unknown): Promise<unknown[]> => {
      const response = await fetch(`${url}/api/projects`, {
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
        method,
      });
      return [response.status, await response.json()];
    };
    const error = "could not update the project list";

    await expect(send("POST", { dir: projectDirectory })).resolves.toStrictEqual([400, { error }]);
    await expect(send("DELETE", { id: other.id })).resolves.toStrictEqual([500, { error }]);
    await expect(readFile(registryPath, "utf8")).resolves.toBe(before);
  });
});
