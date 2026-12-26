import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { listTag, openedPathTag, projectIdForPath } from "../src/projects.js";
import type { ProjectEntry } from "../src/types.js";
import {
  deleteProject,
  putActiveProject,
  sampleBoard,
  secondProject,
  startServerWithBoard,
} from "./http-harness.js";
import type { Harness } from "./http-harness.js";
import { fetchProjects, readFolder, readProjects } from "./http-replies.js";

const HEADER = "Planboard-Project";
const NOT_LISTED = { error: "this project is no longer on the list; pick one in the overview" };

const naming = (tag: string): Record<string, string> => ({ [HEADER]: tag });

const rename = async (url: string, tag: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body: JSON.stringify({ ...sampleBoard, project: "Renamed" }),
    headers: { "Content-Type": "application/json", ...naming(tag) },
    method: "PUT",
  });

// A server with two boards on its list. It was started on the first one.
const startWithTwo = async (): Promise<
  Harness & { firstTag: string; second: ProjectEntry; secondTag: string }
> => {
  const harness = await startServerWithBoard();
  const second = await secondProject(harness.dir, harness.registryPath);
  await writeFile(second.path, JSON.stringify({ ...sampleBoard, project: "Second" }));
  return {
    ...harness,
    firstTag: openedPathTag(harness.filePath),
    second,
    secondTag: openedPathTag(second.path),
  };
};

describe("a request that names its project", () => {
  it("reads that project's board, whichever one was opened last", async () => {
    expect.hasAssertions();

    const { firstTag, second, secondTag, url } = await startWithTwo();
    const own = await fetch(`${url}/api/data`, { headers: naming(secondTag) });
    await putActiveProject(url, second.id);
    const other = await fetch(`${url}/api/data`, { headers: naming(firstTag) });

    expect(own.headers.get(HEADER)).toBe(secondTag);
    await expect(own.json()).resolves.toMatchObject({ project: "Second" });
    expect(other.headers.get(HEADER)).toBe(firstTag);
    await expect(other.json()).resolves.toMatchObject({ project: "DemoGame" });
  });

  it("saves into that project's board and leaves the one opened last alone", async () => {
    expect.hasAssertions();

    const { filePath, firstTag, second, url } = await startWithTwo();
    await putActiveProject(url, second.id);
    const before = await readFile(second.path, "utf8");

    const response = await rename(url, firstTag);

    expect(response.status).toBe(200);
    await expect(readFile(filePath, "utf8")).resolves.toContain('"project": "Renamed"');
    await expect(readFile(second.path, "utf8")).resolves.toBe(before);
  });

  it("is refused when the project is not on the list, and nothing is written", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, url } = await startServerWithBoard();
    const unlisted = path.join(dir, "unlisted.json");
    await writeFile(unlisted, JSON.stringify(sampleBoard));
    const tag = openedPathTag(unlisted);
    const read = await fetch(`${url}/api/data`, { headers: naming(tag) });
    const written = await rename(url, tag);

    expect([read.status, written.status]).toStrictEqual([404, 404]);
    await expect(read.json()).resolves.toStrictEqual(NOT_LISTED);
    await expect(written.json()).resolves.toStrictEqual(NOT_LISTED);
    await expect(readFile(unlisted, "utf8")).resolves.toBe(JSON.stringify(sampleBoard));
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  // A tab with unsaved work must not lose its board because another tab tidied the list.
  it("keeps a project that was opened and then taken off the list", async () => {
    expect.hasAssertions();

    const { firstTag, second, secondTag, url } = await startWithTwo();
    await putActiveProject(url, second.id);
    const removed = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ id: second.id }),
      headers: { "Content-Type": "application/json", ...naming(firstTag) },
      method: "DELETE",
    });

    expect(removed.status).toBe(200);

    const response = await rename(url, secondTag);

    expect(response.status).toBe(200);
    await expect(readFile(second.path, "utf8")).resolves.toContain('"project": "Renamed"');
  });

  it("is told that its own project is the open one", async () => {
    expect.hasAssertions();

    const { filePath, firstTag, second, url } = await startWithTwo();
    await putActiveProject(url, second.id);
    const activeFor = async (tag: string): Promise<string> => {
      const list = await readProjects(await fetch(`${url}/api/projects`, { headers: naming(tag) }));
      return list.activeId;
    };

    await expect(activeFor(firstTag)).resolves.toBe(projectIdForPath(filePath));
    await expect(activeFor("unknown")).resolves.toBe("");
    await expect(fetchProjects(url)).resolves.toMatchObject({ activeId: second.id });
  });

  it("may not take its own project off the list", async () => {
    expect.hasAssertions();

    const { second, secondTag, url } = await startWithTwo();
    const refused = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ id: second.id }),
      headers: { "Content-Type": "application/json", ...naming(secondTag) },
      method: "DELETE",
    });

    expect(refused.status).toBe(400);

    const allowed = await deleteProject(url, second.id);

    expect(allowed.status).toBe(200);
  });

  it("starts the folder picker at its own project", async () => {
    expect.hasAssertions();

    const { dir, second, secondTag, url } = await startWithTwo();
    const own = await fetch(`${url}/api/browse`, { headers: naming(secondTag) });
    const unknown = await fetch(`${url}/api/browse`, { headers: naming("unknown") });

    await expect(readFolder(own)).resolves.toMatchObject({ path: path.dirname(second.path) });
    await expect(readFolder(unknown)).resolves.toMatchObject({ path: dir });
  });

  // The page goes on asking for the project it was opened on, also while its file is broken.
  it("learns the project's name from a failure and from a switch, too", async () => {
    expect.hasAssertions();

    const { filePath, firstTag, second, secondTag, url } = await startWithTwo();
    await rm(filePath);
    const missing = await fetch(`${url}/api/data`);
    const switched = await putActiveProject(url, second.id);

    expect(missing.status).toBe(404);
    expect(missing.headers.get(HEADER)).toBe(firstTag);
    expect(switched.headers.get(HEADER)).toBe(secondTag);
  });
});

describe("the counts of a board written by hand", () => {
  // One odd file must not take the whole list down, as the other projects are reached through it.
  it.each([
    ["options that are no list", { options: "done" }, "doing"],
    ["a cell that holds an object", { options: ["done"] }, { toString: 1 }],
  ])("stay at nothing for %s, and the list still answers", async (_label, options, state) => {
    expect.hasAssertions();

    const { second, url } = await startWithTwo();
    const column = { id: "state", name: "State", type: "select", ...options };
    const sheet = { columns: [column], id: "s", name: "Tasks", rows: [{ id: "r", state }] };
    await writeFile(second.path, JSON.stringify({ project: "Odd", sheets: [sheet], version: 1 }));

    const { projects } = await fetchProjects(url);

    expect(projects).toHaveLength(2);
    expect(projects.find((project) => project.id === second.id)).toMatchObject({ needsYou: 0 });
  });
});

describe("/api/server", () => {
  it("names the project list without telling where it is", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServerWithBoard();
    const response = await fetch(`${url}/api/server`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toStrictEqual({ list: listTag(registryPath) });
    expect(text).not.toContain(path.basename(dir));
  });
});
