import { chmod, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { projectIdForPath, registerProject } from "../src/projects.js";
import { formatJson } from "../src/store.js";
import { defaultTemplate } from "../src/template.js";
import type { ProjectEntry, ProjectListResponse } from "../src/types.js";
import {
  BOARD_FILE,
  BYTE_ORDER_MARK,
  captureStderr,
  FORMER_BOARD_FILE,
  isWindows,
} from "./helpers.js";
import {
  deleteProject,
  putActiveProject,
  putBoard,
  sampleBoard,
  secondProject,
  startServer,
  startServerWithPlainFile,
} from "./http-harness.js";
import { fetchJson, fetchProjects, parseJson, readCreated, readProjects } from "./http-replies.js";

const postProject = async (url: string, directory: string): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body: JSON.stringify({ dir: directory }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

/**
Post a body the JSON.stringify-based helpers cannot express: a non-object, or a bad `dir`.
*/
const postRawBody = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/projects`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

const putActiveRawBody = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/projects/active`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

/**
Register a counted, a corrupt and a missing board beside the launch one, then list them all.
*/
const listSeededProjects = async (): Promise<{
  body: ProjectListResponse;
  corrupt: ProjectEntry;
  counted: ProjectEntry;
  filePath: string;
  missing: ProjectEntry;
  response: Response;
}> => {
  const { filePath, registryPath, url } = await startServer();
  await fetch(`${url}/api/data`);
  const countedDirectory = path.join(path.dirname(filePath), "Counted");
  const corruptDirectory = path.join(path.dirname(filePath), "Corrupt");
  await mkdir(countedDirectory);
  await mkdir(corruptDirectory);
  const countedBoardPath = path.join(countedDirectory, BOARD_FILE);
  const corruptBoardPath = path.join(corruptDirectory, BOARD_FILE);
  const missingBoardPath = path.join(path.dirname(filePath), "Missing", BOARD_FILE);
  const countedBoard = {
    project: "Counted",
    sheets: [
      { id: "s1", rows: [{ id: "r1" }, { id: "r2" }] },
      { id: "s2", rows: [{ id: "r3" }] },
      { id: "s3", rows: "not rows" },
    ],
    version: 1,
  };
  await writeFile(countedBoardPath, formatJson(countedBoard), "utf8");
  await writeFile(corruptBoardPath, "{ nope", "utf8");
  const counted = await registerProject(countedBoardPath, registryPath);
  const corrupt = await registerProject(corruptBoardPath, registryPath);
  const missing = await registerProject(missingBoardPath, registryPath);

  const response = await fetch(`${url}/api/projects`);
  const body = await readProjects(response);
  return { body, corrupt, counted, filePath, missing, response };
};

describe("/api/projects via GET", () => {
  it("lists registered projects with their sheet and item counts", async () => {
    expect.hasAssertions();

    const { body, counted, filePath, response } = await listSeededProjects();

    expect(response.status).toBe(200);
    expect(body.activeId).toBe(projectIdForPath(filePath));
    expect(
      body.projects.find((project) => project.id === projectIdForPath(filePath)),
    ).toMatchObject({
      invalid: false,
      items: 0,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 6,
    });
    expect(body.projects.find((project) => project.id === counted.id)).toStrictEqual({
      ...counted,
      invalid: false,
      items: 3,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 3,
    });
  });

  it("marks an entry whose file is gone missing, and one that will not parse invalid", async () => {
    expect.hasAssertions();

    const { body, corrupt, missing } = await listSeededProjects();

    expect(body.projects.find((project) => project.id === corrupt.id)).toStrictEqual({
      ...corrupt,
      invalid: true,
      items: 0,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 0,
    });
    expect(body.projects.find((project) => project.id === missing.id)).toStrictEqual({
      ...missing,
      invalid: false,
      items: 0,
      missing: true,
      needsYou: 0,
      open: 0,
      sheets: 0,
    });
  });

  it("does not throw when the registry itself is corrupt", async () => {
    expect.hasAssertions();

    captureStderr();
    const { registryPath, url } = await startServer();
    await writeFile(registryPath, "{ nope", "utf8");

    const response = await fetch(`${url}/api/projects`);
    const body = await readProjects(response);

    expect(response.status).toBe(200);
    expect(body.projects).toStrictEqual([]);

    const registryDirectory = path.dirname(registryPath);
    const names = await readdir(registryDirectory);
    const kept = names.filter((name) => name.startsWith("projects.json.corrupt-"));
    const keptPath = path.join(registryDirectory, kept.join(""));

    expect(kept).toHaveLength(1);
    await expect(readFile(keptPath, "utf8")).resolves.toBe("{ nope");
  });

  it("counts a board that starts with a byte-order mark", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const bomDirectory = path.join(dir, "Bom");
    const bomBoardPath = path.join(bomDirectory, BOARD_FILE);
    await mkdir(bomDirectory);
    await writeFile(
      bomBoardPath,
      `${BYTE_ORDER_MARK}{"sheets":[{"id":"s1","rows":[{"id":"r1"}]}]}`,
      "utf8",
    );
    const bom = await registerProject(bomBoardPath, registryPath);

    const { projects } = await fetchProjects(url);

    expect(projects.find((project) => project.id === bom.id)).toStrictEqual({
      ...bom,
      invalid: false,
      items: 1,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 1,
    });
  });

  // Well-formed JSON that is not a board: the summary is a read of someone else's file, so it has
  // to survive anything that happens to be sitting at that path.
  it.each([
    ["a top-level array", "[]"],
    ["a top-level scalar", '"not a board"'],
    ["an object with no sheets", '{"project":"x"}'],
    ["an object whose sheets is not an array", '{"sheets":"nope"}'],
  ])("marks %s as invalid instead of throwing", async (_label, contents) => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const oddDirectory = path.join(dir, "Odd");
    const oddBoardPath = path.join(oddDirectory, BOARD_FILE);
    await mkdir(oddDirectory);
    await writeFile(oddBoardPath, contents, "utf8");
    const odd = await registerProject(oddBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = await readProjects(response);

    expect(response.status).toBe(200);
    expect(body.projects.find((project) => project.id === odd.id)).toStrictEqual({
      ...odd,
      invalid: true,
      items: 0,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 0,
    });
  });

  it("marks a board that is not UTF-8 as invalid, as opening it does", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await writeFile(filePath, Buffer.from('{"project":"Café","sheets":[]}', "latin1"));

    const { projects } = await fetchProjects(url);
    const opened = await fetch(`${url}/api/data`);

    expect(projects.map((project) => project.invalid)).toStrictEqual([true]);
    expect(opened.status).toBe(422);
  });

  it("counts only the sheets that actually carry rows", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const raggedDirectory = path.join(dir, "Ragged");
    const raggedBoardPath = path.join(raggedDirectory, BOARD_FILE);
    await mkdir(raggedDirectory);
    await writeFile(
      raggedBoardPath,
      // A sheet that is not an object at all, one with no rows key, and one with real rows.
      '{"sheets":["nope",{"id":"s1"},{"id":"s2","rows":[{"id":"r1"},{"id":"r2"}]}]}',
      "utf8",
    );
    const ragged = await registerProject(raggedBoardPath, registryPath);

    const response = await fetch(`${url}/api/projects`);
    const body = await readProjects(response);

    expect(body.projects.find((project) => project.id === ragged.id)).toStrictEqual({
      ...ragged,
      invalid: false,
      items: 2,
      missing: false,
      needsYou: 0,
      open: 0,
      sheets: 3,
    });
  });
});

describe("/api/projects via POST", () => {
  it("creates planboard.json inside an existing directory and registers it", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "New Game");
    const boardPath = path.join(projectDirectory, BOARD_FILE);
    await mkdir(projectDirectory);

    const response = await postProject(url, projectDirectory);
    const body = await readCreated(response);

    expect(response.status).toBe(200);
    expect(body).toStrictEqual({
      created: true,
      id: projectIdForPath(boardPath),
      name: "New Game",
      path: boardPath,
    });
    expect(parseJson(await readFile(boardPath, "utf8"))).toMatchObject({
      project: "New Game",
      version: 1,
    });

    const { projects } = await fetchProjects(url);

    expect(projects).toContainEqual({
      id: body.id,
      invalid: false,
      items: 0,
      missing: false,
      name: body.name,
      needsYou: 0,
      open: 0,
      path: body.path,
      sheets: 6,
    });
  });

  it("registers an existing planboard.json without overwriting it", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Existing Game");
    const boardPath = path.join(projectDirectory, BOARD_FILE);
    const existingBoard = {
      project: "Hand Made",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDirectory);
    await writeFile(boardPath, formatJson(existingBoard), "utf8");
    const before = await readFile(boardPath);

    const response = await postProject(url, projectDirectory);
    const body = await readCreated(response);

    expect(response.status).toBe(200);
    expect(body).toStrictEqual({
      created: false,
      id: projectIdForPath(boardPath),
      name: "Existing Game",
      path: boardPath,
    });
    await expect(readFile(boardPath)).resolves.toStrictEqual(before);
  });

  it("registers a board of the former name instead of making a second one", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Old Name");
    const boardPath = path.join(projectDirectory, FORMER_BOARD_FILE);
    await mkdir(projectDirectory);
    await writeFile(boardPath, formatJson(defaultTemplate("Old Name")), "utf8");

    const body = await readCreated(await postProject(url, projectDirectory));

    expect(body).toMatchObject({ created: false, path: boardPath });
    await expect(readdir(projectDirectory)).resolves.toStrictEqual([FORMER_BOARD_FILE]);
  });

  // Its board could only ever answer that a directory cannot be read.
  it("refuses a folder whose planboard.json is a folder too, and registers nothing", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "Odd");
    await mkdir(path.join(projectDirectory, BOARD_FILE), { recursive: true });
    const before = await readFile(registryPath, "utf8");

    const response = await postProject(url, projectDirectory);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "planboard.json must be a file",
    });
    await expect(readFile(registryPath, "utf8")).resolves.toBe(before);
  });

  it("rejects a nonexistent directory with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await postProject(url, path.join(dir, "missing"));

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a file path instead of a directory with 400", async () => {
    expect.hasAssertions();

    const { plainFile: filePath, url } = await startServerWithPlainFile();

    const response = await postProject(url, filePath);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects a NUL byte in the directory path with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await postProject(url, `${dir}\0bad`);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it.each([
    ["a body that is not an object", "[]"],
    ["a dir that is not a string", '{"dir":42}'],
    ["an empty dir", '{"dir":""}'],
    ["no dir at all", "{}"],
  ])("rejects %s with 400", async (_label, body) => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await postRawBody(url, body);

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await postRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  // stat() fails with ENOTDIR, not ENOENT: the "does it exist?" probe has to answer the route's
  // own not-found error rather than the system's message.
  it("rejects a directory nested inside a file with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const filePath = path.join(dir, "a-file");
    await writeFile(filePath, "x", "utf8");

    const response = await postRawBody(url, JSON.stringify({ dir: path.join(filePath, "under") }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "dir must be an existing directory",
    });
  });

  // stat() fails with ENAMETOOLONG: no directory can have that name, so it does not exist.
  it("rejects a directory name longer than the file system allows with 400", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    const response = await postProject(url, path.join(dir, "a".repeat(300)));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "dir must be an existing directory",
    });
  });

  it.skipIf(isWindows)("reports a directory below an unreadable one as unreadable", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const locked = path.join(dir, "locked");
    await mkdir(path.join(locked, "inside"), { recursive: true });
    await chmod(locked, 0o000);
    onTestFinished(async () => {
      await chmod(locked, 0o755);
    });

    // stat() of a path *below* an unsearchable directory fails with EACCES, not ENOENT.
    const response = await postProject(url, path.join(locked, "inside"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({ error: "dir is unreadable" });
  });

  // A planted symlink is the one way the exclusive create loses to a file stat() cannot see:
  // stat() follows the dangling link and reports ENOENT, but O_EXCL still refuses it. The board
  // must be registered as-is, and the link's target must never be written through.
  it.skipIf(isWindows)("does not write through a symlink planted at planboard.json", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Symlinked");
    const boardPath = path.join(projectDirectory, BOARD_FILE);
    const target = path.join(dir, "elsewhere.json");
    await mkdir(projectDirectory);
    await symlink(target, boardPath);

    const response = await postProject(url, projectDirectory);
    const body = await readCreated(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ created: false, name: "Symlinked", path: boardPath });
    await expect(readFile(target, "utf8")).rejects.toThrow("ENOENT");
  });

  it.skipIf(isWindows)("rejects a directory it cannot write into with 400", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "ReadOnly");
    await mkdir(projectDirectory, { mode: 0o555 });
    // Restore write access afterwards so the temp-dir cleanup can remove it.
    onTestFinished(async () => {
      await chmod(projectDirectory, 0o755);
    });
    const registryBefore = await readFile(registryPath, "utf8");

    const response = await postProject(url, projectDirectory);

    expect(response.status).toBe(400);
    // A named error, not the system's message with the board's path in it.
    await expect(response.json()).resolves.toStrictEqual({ error: "dir is not writable" });
    await expect(readFile(registryPath, "utf8")).resolves.toBe(registryBefore);
    await expect(readdir(projectDirectory)).resolves.toStrictEqual([]);
  });
});

describe("/api/projects/active via PUT", () => {
  it("switches the active project and /api/data follows it", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const projectDirectory = path.join(dir, "Second Game");
    const boardPath = path.join(projectDirectory, BOARD_FILE);
    const secondBoard = {
      project: "Second Game",
      sheets: [{ id: "s1", rows: [{ id: "r1" }] }],
      version: 1,
    };
    await mkdir(projectDirectory);
    await writeFile(boardPath, formatJson(secondBoard), "utf8");
    const second = await registerProject(boardPath, registryPath);

    const response = await putActiveProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ activeId: second.id });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(secondBoard);
  });

  it("rejects an unknown project id with 404", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putActiveProject(url, "missing");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
  });

  it.each([
    ["a body that is not an object", "[]"],
    ["an id that is not a string", '{"id":42}'],
    ["no id at all", "{}"],
  ])("refuses to switch on %s and keeps the active board", async (_label, body) => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await putActiveRawBody(url, body);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putActiveRawBody(url, "{ nope");

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });
});

describe("/api/projects via DELETE", () => {
  it("forgets the project and hands back the list it is left with", async () => {
    expect.hasAssertions();

    const { dir, filePath, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await deleteProject(url, second.id);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      activeId: projectIdForPath(filePath),
      projects: [
        expect.objectContaining({ id: projectIdForPath(filePath), name: path.basename(dir) }),
      ],
    });
  });

  // The registry is a bookmark list. Nothing in it is allowed to delete somebody's plan.
  it("leaves the board file untouched on disk", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    await deleteProject(url, second.id);

    await expect(readFile(second.path, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  // Clearing out an entry whose board has moved or been deleted is the main reason to remove one.
  it("removes an entry whose board file is gone", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const stale = await registerProject(path.join(dir, "Vanished", BOARD_FILE), registryPath);

    const response = await deleteProject(url, stale.id);

    expect(response.status).toBe(200);

    const body = await readProjects(response);

    expect(body.projects.map((entry) => entry.id)).not.toContain(stale.id);
  });

  // Removing the open board would leave the header naming a project the switcher no longer lists.
  it("refuses to remove the project that is open, and keeps serving it", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await deleteProject(url, projectIdForPath(filePath));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "cannot remove the project that is open",
    });
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it.each([
    ["an unknown id", "nosuchid"],
    ["an id that is not a string", 42],
    ["no id at all", undefined],
  ])("rejects %s with 404", async (_label, id) => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await deleteProject(url, id);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({ error: "unknown project" });
  });

  it("rejects malformed JSON with 400", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/projects`, {
      body: "{ nope",
      headers: { "Content-Type": "application/json" },
      method: "DELETE",
    });

    expect(response.status).toBe(400);
    expect(parseJson(await response.text())).toHaveProperty("error");
  });

  it("refuses a body that is not application/json", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ id: second.id }),
      headers: { "Content-Type": "text/plain" },
      method: "DELETE",
    });

    expect(response.status).toBe(415);

    // The entry survives: the guard runs before anything is written.
    const listed = await fetchProjects(url);

    expect(listed.projects.map((entry) => entry.id)).toContain(second.id);
  });
});
