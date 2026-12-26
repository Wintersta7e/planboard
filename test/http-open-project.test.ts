import { mkdir, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createPlanboardServer } from "../src/http.js";
import { projectIdForPath, registerProject } from "../src/projects.js";
import { ensureBoardFile, formatJson } from "../src/store.js";
import type { ProjectEntry } from "../src/types.js";
import { BOARD_FILE, listenOnEphemeralPort, temporaryDirectory } from "./helpers.js";
import {
  APP_HTML,
  deleteProject,
  putActiveProject,
  sampleBoard,
  secondProject,
  startServer,
} from "./http-harness.js";
import { fetchProjects } from "./http-replies.js";

// An entry registered before ids came from the normalized path keeps its stored id; launching
// the tool on another spelling of that board must still treat that entry as the open one.
const startOnLinkedEntry = async (): Promise<{ stored: ProjectEntry; url: string }> => {
  const directory = await temporaryDirectory();
  const registryPath = path.join(directory, "registry", "projects.json");
  await mkdir(path.join(directory, "Game"));
  await symlink(path.join(directory, "Game"), path.join(directory, "GameLink"));
  const filePath = path.join(directory, "Game", BOARD_FILE);
  const stored = {
    id: "0123456789abcdef",
    name: "GameLink",
    path: path.join(directory, "GameLink", BOARD_FILE),
  };
  await mkdir(path.dirname(registryPath));
  await writeFile(registryPath, JSON.stringify({ projects: [stored], version: 1 }), "utf8");
  await ensureBoardFile({ filePath, projectName: "Game" });
  await registerProject(filePath, registryPath);
  const server = createPlanboardServer({ appHtml: APP_HTML, filePath, registryPath });
  const { url } = await listenOnEphemeralPort(server);
  return { stored, url };
};

describe("the open board under an entry stored with an older id", () => {
  it("lists that entry once, as the open one", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const body = await fetchProjects(url);

    expect(body.activeId).toBe(stored.id);
    expect(body.projects.map((project) => project.id)).toStrictEqual([stored.id]);
  });

  it("refuses to remove it", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const response = await deleteProject(url, stored.id);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "cannot remove the project that is open",
    });
  });
});

const projectHeader = async (url: string): Promise<ReturnType<Headers["get"]>> => {
  const response = await fetch(`${url}/api/data`);
  await response.text();
  return response.headers.get("planboard-project");
};

// A page follows changes to its own project only, and knows that project by this header.
describe("the project a board is served as", () => {
  it("stays the same when an editor replaces a symlinked board with a plain file", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const filePath = path.join(directory, BOARD_FILE);
    const target = path.join(directory, "elsewhere.json");
    await writeFile(target, formatJson(sampleBoard), "utf8");
    await symlink(target, filePath);
    const server = createPlanboardServer({ appHtml: APP_HTML, filePath });
    const { url } = await listenOnEphemeralPort(server);
    const before = await projectHeader(url);
    const saved = path.join(directory, "saved.tmp");
    await writeFile(saved, formatJson(sampleBoard), "utf8");
    await rename(saved, filePath);

    await expect(projectHeader(url)).resolves.toBe(before);
    expect(before).toMatch(/^[\da-f]{16}$/v);
  });

  it("stays the same when the open board is picked under its listed spelling", async () => {
    expect.hasAssertions();

    const { stored, url } = await startOnLinkedEntry();
    const before = await projectHeader(url);
    await putActiveProject(url, stored.id);

    await expect(projectHeader(url)).resolves.toBe(before);
    expect(before).not.toBeNull();
  });

  it("changes when another project is opened", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const second = await secondProject(dir, registryPath);
    const before = await projectHeader(url);
    await putActiveProject(url, second.id);

    await expect(projectHeader(url)).resolves.not.toBe(before);
  });
});

describe("the open board beside an entry that holds its id", () => {
  it("is listed as open, and the other entry is not", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const registryPath = path.join(directory, "registry", "projects.json");
    const filePath = path.join(directory, "Beta", BOARD_FILE);
    await ensureBoardFile({ filePath, projectName: "Beta" });
    const alphaPath = path.join(directory, "Alpha", BOARD_FILE);
    await ensureBoardFile({ filePath: alphaPath, projectName: "Alpha" });
    const alpha = { id: projectIdForPath(filePath), name: "Alpha", path: alphaPath };
    await mkdir(path.dirname(registryPath));
    await writeFile(registryPath, JSON.stringify({ projects: [alpha], version: 1 }), "utf8");
    const beta = await registerProject(filePath, registryPath);
    const server = createPlanboardServer({ appHtml: APP_HTML, filePath, registryPath });
    const { url } = await listenOnEphemeralPort(server);

    const { activeId } = await fetchProjects(url);

    expect(activeId).toBe(beta.id);
    expect(activeId).not.toBe(alpha.id);
  });
});
