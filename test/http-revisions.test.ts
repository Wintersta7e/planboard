import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { projectIdForPath, registerProject } from "../src/projects.js";
import { formatJson } from "../src/store.js";
import { BOARD_FILE } from "./helpers.js";
import {
  etagOf,
  expectMissingBoard,
  leftoverTemporaryFiles,
  putActiveProject,
  putBoard,
  sampleBoard,
  startServerWithBoard,
} from "./http-harness.js";

const putBoardIfMatch = async (url: string, body: string, etag: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json", "If-Match": etag },
    method: "PUT",
  });

const readEtag = async (url: string): Promise<string> => {
  const response = await fetch(`${url}/api/data`);
  await response.text();
  return response.headers.get("etag") ?? "";
};

const expectStale = async (response: Response): Promise<void> => {
  expect(response.status).toBe(412);
  await expect(response.json()).resolves.toStrictEqual({ error: "board changed elsewhere" });
};

describe("board revisions via ETag and If-Match", () => {
  it("tags a read with the hash of the exact bytes on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    // Not the server's own formatting, so a hash of a re-serialised board would differ.
    await writeFile(filePath, '{"sheets":[] ,"by":"hand"}', "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(etagOf(filePath, await readFile(filePath)));
  });

  it("answers 304 without the board while If-None-Match names the current bytes", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);

    const same = await fetch(`${url}/api/data`, { headers: { "If-None-Match": etag } });

    expect(same.status).toBe(304);
    expect(same.headers.get("etag")).toBe(etag);
    expect(same.headers.get("planboard-project")).toBe(projectIdForPath(filePath));
    await expect(same.text()).resolves.toBe("");
  });

  it("answers the board once If-None-Match names bytes it no longer holds", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const edited = '{"sheets":[],"edited":"by hand"}';
    await writeFile(filePath, edited, "utf8");

    const newer = await fetch(`${url}/api/data`, { headers: { "If-None-Match": etag } });

    expect(newer.status).toBe(200);
    expect(newer.headers.get("etag")).toBe(etagOf(filePath, edited));
    expect(newer.headers.get("planboard-project")).toBe(projectIdForPath(filePath));
    await expect(newer.text()).resolves.toBe(edited);
  });

  it("writes when If-Match names the current bytes, and tags the reply with the new ones", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const next = { ...sampleBoard, project: "Next" };

    const response = await putBoardIfMatch(url, JSON.stringify(next), await readEtag(url));

    expect(response.status).toBe(200);

    const written = await readFile(filePath);

    expect(written.toString("utf8")).toBe(formatJson(next));
    expect(response.headers.get("etag")).toBe(etagOf(filePath, written));
    await expect(readEtag(url)).resolves.toBe(etagOf(filePath, written));
  });

  it("refuses with 412 and writes nothing when the file was edited on disk since the read", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const outside = '{\n  "sheets": [],\n  "edited": "by hand"\n}\n';
    await writeFile(filePath, outside, "utf8");

    const response = await putBoardIfMatch(url, JSON.stringify(sampleBoard), etag);

    await expectStale(response);

    expect(response.headers.get("etag")).toBeNull();
    await expect(readFile(filePath, "utf8")).resolves.toBe(outside);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("refuses a stale tab with 412 once another tab has saved", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const first = { ...sampleBoard, project: "First tab" };

    const firstResponse = await putBoardIfMatch(url, JSON.stringify(first), etag);
    const secondResponse = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "Second tab" }),
      etag,
    );

    expect(firstResponse.status).toBe(200);

    await expectStale(secondResponse);

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(first));
  });

  it("refuses with 412 when the active project changed between the read and the save", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, registryPath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const secondDirectory = path.join(dir, "Second Game");
    const secondPath = path.join(secondDirectory, BOARD_FILE);
    const secondBytes = formatJson({ project: "Second Game", sheets: [{ id: "s1" }], version: 1 });
    await mkdir(secondDirectory);
    await writeFile(secondPath, secondBytes, "utf8");
    const second = await registerProject(secondPath, registryPath);
    await putActiveProject(url, second.id);

    const response = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "meant for the first" }),
      etag,
    );

    await expectStale(response);

    await expect(readFile(secondPath, "utf8")).resolves.toBe(secondBytes);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  // A board copied between folders, or two fresh boards from folders of the same name, have the
  // same bytes; a revision of the bytes alone would let a stale tab's save land in the other one.
  it("refuses with 412 when the project switched to holds the very same bytes", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, registryPath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const copyPath = path.join(dir, "Copy", BOARD_FILE);
    await mkdir(path.dirname(copyPath));
    await writeFile(copyPath, before);
    const copy = await registerProject(copyPath, registryPath);
    await putActiveProject(url, copy.id);

    const response = await putBoardIfMatch(
      url,
      JSON.stringify({ ...sampleBoard, project: "meant for the first" }),
      etag,
    );

    await expectStale(response);

    await expect(readFile(copyPath)).resolves.toStrictEqual(before);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("writes as before when no If-Match is sent, whatever changed on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    await writeFile(filePath, '{"sheets":[],"edited":"by hand"}', "utf8");
    const next = { ...sampleBoard, project: "Script" };

    const response = await putBoard(url, JSON.stringify(next));

    expect(response.status).toBe(200);

    const written = await readFile(filePath);

    expect(written.toString("utf8")).toBe(formatJson(next));
    expect(response.headers.get("etag")).toBe(etagOf(filePath, written));
  });

  it("answers 404 to a save whose board file is gone, and leaves it gone", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    await rm(filePath);

    await expectMissingBoard(await putBoardIfMatch(url, JSON.stringify(sampleBoard), etag));

    await expect(readdir(dir)).resolves.toStrictEqual(["registry"]);
  });

  it("lets only one of two concurrent saves against the same revision land", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServerWithBoard();
    const etag = await readEtag(url);
    const boards = ["Left", "Right"].map((project) => ({ ...sampleBoard, project }));

    const responses = await Promise.all(
      boards.map(async (board) => putBoardIfMatch(url, JSON.stringify(board), etag)),
    );

    expect(
      responses.map((response) => response.status).toSorted((left, right) => left - right),
    ).toStrictEqual([200, 412]);

    const winner = boards[responses.findIndex((response) => response.status === 200)];

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(winner));
  });
});
