import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createPlanboardServer } from "../src/http.js";
import { registerProject } from "../src/projects.js";
import { ensureBoardFile, formatJson } from "../src/store.js";
import {
  abortMidRequest,
  BOARD_FILE,
  BYTE_ORDER_MARK,
  listenOnEphemeralPort,
  temporaryDirectory,
} from "./helpers.js";
import {
  APP_HTML,
  etagOf,
  expectMissingBoard,
  leftoverTemporaryFiles,
  putActiveProject,
  putBoard,
  sampleBoard,
  startServer,
  startServerWithBoard,
} from "./http-harness.js";
import { fetchJson, parseJson } from "./http-replies.js";

describe("/ via GET", () => {
  it("serves the app html", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("serves the app html for a query string", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/?sheet=bugs`);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("answers HEAD with headers and no body", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    await expect(response.text()).resolves.toBe("");
  });
});

describe("/api/data via GET", () => {
  it("serves the board on disk, as it is on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    const response = await fetch(`${url}/api/data`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(text)).toMatchObject({ project: "DemoGame", version: 1 });
    await expect(readFile(filePath, "utf8")).resolves.toBe(text);
  });

  it("answers 404 for a board file that is missing, and creates nothing", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const server = createPlanboardServer({
      appHtml: APP_HTML,
      filePath: path.join(directory, "gone", "sub", BOARD_FILE),
      registryPath: path.join(directory, "projects.json"),
    });
    const { url } = await listenOnEphemeralPort(server);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(directory)).resolves.toStrictEqual([]);
  });

  it("answers 404 once the board file is deleted while the server runs, and leaves it deleted", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServer();
    await rm(filePath);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(dir)).resolves.toStrictEqual(["registry"]);
  });

  it("does not recreate the folder of a project switched to after it was deleted", async () => {
    expect.hasAssertions();

    const { dir, registryPath, url } = await startServer();
    const goneDirectory = path.join(dir, "gone");
    const goneBoardPath = path.join(goneDirectory, "sub", BOARD_FILE);
    await ensureBoardFile({ filePath: goneBoardPath, projectName: "Gone" });
    const gone = await registerProject(goneBoardPath, registryPath);
    await rm(goneDirectory, { recursive: true });
    await putActiveProject(url, gone.id);

    await expectMissingBoard(await fetch(`${url}/api/data`));

    await expect(readdir(dir)).resolves.not.toContain("gone");
  });

  it("serves a board that starts with a byte-order mark, tagged with the bytes on disk", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    const bytes = `${BYTE_ORDER_MARK}${formatJson(sampleBoard)}`;
    await writeFile(filePath, bytes, "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(etagOf(filePath, await readFile(filePath)));
    await expect(response.json()).resolves.toStrictEqual(sampleBoard);
  });

  it.each([
    ["merge-conflict markers", '<<<<<<< HEAD\n{"sheets":[]}\n=======\n{"sheets":[]}\n>>>>>>> b\n'],
    ["JSON that is not a board", '{"project":"x"}'],
    ["an empty file", ""],
  ])("answers 422 with a named error for a board file holding %s", async (_label, contents) => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();
    await fetch(`${url}/api/data`);
    await writeFile(filePath, contents, "utf8");

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toStrictEqual({ error: "board file is not valid" });
    await expect(readFile(filePath, "utf8")).resolves.toBe(contents);
  });

  it("routes on the exact path: /api/data?x=1 is not the api", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/data?x=1`);

    expect(response.status).toBe(404);
  });

  it("answers 500, not a crash, when the board cannot be read", async () => {
    expect.hasAssertions();

    const directory = await temporaryDirectory();
    const server = createPlanboardServer({
      appHtml: APP_HTML,
      // A directory: readFile fails with EISDIR.
      filePath: directory,
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({ error: "could not read the board" });
  });
});

describe("/api/data via PUT", () => {
  it("persists the board and serves it back", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await putBoard(url, JSON.stringify(sampleBoard));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.text()).resolves.toBe('{"ok":true}');
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it("writes a pretty-printed file so the board stays diffable", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("leaves no temp file behind on the success path", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("rejects malformed JSON with 400 and leaves the file byte-for-byte intact", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, url } = await startServerWithBoard();

    const response = await putBoard(url, '{"sheets": [ nope');

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(await response.text())).toHaveProperty("error");
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("rejects an empty body with 400", async () => {
    expect.hasAssertions();

    const { before, filePath, url } = await startServerWithBoard();

    const response = await putBoard(url, "");

    expect(response.status).toBe(400);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  // Valid JSON that is not a board would destroy the plan. The file is its only copy.
  it.each(["null", "[]", '"a board"', "42", "true", "{}", '{"sheets":"nope"}', '{"sheets":null}'])(
    "rejects %s with 400: it is JSON, but it is not a board",
    async (body) => {
      expect.hasAssertions();

      const { before, dir, filePath, url } = await startServerWithBoard();

      const response = await putBoard(url, body);

      expect(response.status).toBe(400);
      expect(parseJson(await response.text())).toHaveProperty("error");
      await expect(readFile(filePath)).resolves.toStrictEqual(before);
      await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
    },
  );

  // The guard is structural, not a schema: version, project, columns and rows stay the board's
  // business, so the redesign can change them without touching the server.
  it("accepts any object with a sheets array", async () => {
    expect.hasAssertions();

    const { filePath, url } = await startServer();

    const response = await putBoard(url, '{"sheets":[],"anything":"else"}');

    expect(response.status).toBe(200);
    expect(parseJson(await readFile(filePath, "utf8"))).toStrictEqual({
      anything: "else",
      sheets: [],
    });
  });

  it("round-trips a multi-megabyte board", async () => {
    expect.hasAssertions();

    const { url } = await startServer();
    const board = {
      project: "Big",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 30_000 }, (_, index) => ({
            c1: "x".repeat(120),
            id: `r${String(index)}`,
          })),
        },
      ],
      version: 1,
    };
    const body = JSON.stringify(board);

    expect(body.length).toBeGreaterThan(4_000_000);

    const response = await putBoard(url, body);

    expect(response.status).toBe(200);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(board);
  });

  it("keeps the file whole under concurrent writes: last write wins, never interleaved", async () => {
    expect.hasAssertions();

    const { dir, filePath, url } = await startServer();
    const sheet = {
      columns: [{ id: "c1", name: "Note", type: "text" }],
      id: "s1",
      name: "Sheet",
      rows: Array.from({ length: 400 }, (_, index) => ({
        c1: "y".repeat(200),
        id: `r${String(index)}`,
      })),
    };
    const payloads = Array.from({ length: 20 }, (_, writer) => ({
      project: "Race",
      sheets: [sheet],
      version: 1,
      writer,
    }));

    const responses = await Promise.all(
      payloads.map(async (payload) => putBoard(url, JSON.stringify(payload))),
    );

    expect(responses.map((response) => response.status)).toStrictEqual(payloads.map(() => 200));

    const written = await readFile(filePath, "utf8");
    const whole = payloads.map((payload) => formatJson(payload));

    expect(
      whole,
      "the board on disk is not one complete payload: writes interleaved or truncated",
    ).toContain(written);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });

  it("survives a client that dies mid-PUT", async () => {
    expect.hasAssertions();

    const { before, dir, filePath, port, url } = await startServerWithBoard();

    await abortMidRequest(
      port,
      [
        "PUT /api/data HTTP/1.1",
        "Host: 127.0.0.1",
        // Without this the content-type guard answers 415 before the body is ever read, and this
        // test would silently stop exercising the interrupted-write path it exists to cover.
        "Content-Type: application/json",
        "Content-Length: 4096",
        "Connection: close",
        "",
        '{"version":1,"project":"truncated"',
      ].join("\r\n"),
    );

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(leftoverTemporaryFiles(dir)).resolves.toStrictEqual([]);
  });
});
