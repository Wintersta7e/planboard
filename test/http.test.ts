import { readdir, readFile, rm } from "node:fs/promises";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { createGameplanServer } from "../src/http.js";
import { formatJson } from "../src/store.js";
import { abortMidRequest, listenOnEphemeralPort, rawRequest, tempDir } from "./helpers.js";

const APP_HTML = "<!doctype html><title>gameplan</title><main>board</main>";

interface Harness {
  /** Every path handed to onCreated, in order. */
  created: string[];
  dir: string;
  filePath: string;
  port: number;
  url: string;
}

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const startServer = async (): Promise<Harness> => {
  const dir = await tempDir();
  const filePath = path.join(dir, "gameplan.json");
  const created: string[] = [];
  const server = createGameplanServer({
    appHtml: APP_HTML,
    filePath,
    onCreated: (createdPath) => {
      created.push(createdPath);
    },
    projectName: "DemoGame",
  });

  const running = await listenOnEphemeralPort(server);
  return { created, dir, filePath, ...running };
};

const leftoverTmpFiles = async (dir: string): Promise<string[]> =>
  (await readdir(dir)).filter((name) => name.includes(".tmp"));

const putBoard = async (url: string, body: string): Promise<Response> =>
  fetch(`${url}/api/data`, {
    body,
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });

const sampleBoard = { project: "DemoGame", sheets: [], version: 1 };

describe("GET /", () => {
  it("serves the app html", async () => {
    const { url } = await startServer();

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("serves the app html for a query string", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/?sheet=bugs`);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(APP_HTML);
  });

  it("answers HEAD with headers and no body", async () => {
    const { url } = await startServer();

    const response = await fetch(url, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    await expect(response.text()).resolves.toBe("");
  });
});

describe("GET /api/data", () => {
  it("creates the board from the template when the file does not exist", async () => {
    const { created, filePath, url } = await startServer();

    const response = await fetch(`${url}/api/data`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(text)).toMatchObject({ project: "DemoGame", version: 1 });
    expect(created).toEqual([filePath]);
    await expect(readFile(filePath, "utf8")).resolves.toBe(text);
  });

  it("does not re-create the board on later reads", async () => {
    const { created, url } = await startServer();

    const first = await (await fetch(`${url}/api/data`)).text();
    const second = await (await fetch(`${url}/api/data`)).text();

    expect(second).toBe(first);
    expect(created).toHaveLength(1);
  });

  it("re-creates the board if the file disappears while the server runs", async () => {
    const { created, filePath, url } = await startServer();
    await fetch(`${url}/api/data`);
    await rm(filePath);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(created).toEqual([filePath, filePath]);
  });

  it("serves the board when no onCreated hook is supplied", async () => {
    const dir = await tempDir();
    const filePath = path.join(dir, "gameplan.json");
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath,
      projectName: "NoHook",
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(200);
    expect(parseJson(await response.text())).toMatchObject({ project: "NoHook" });
  });

  it("routes on the exact path: /api/data?x=1 is not the api", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/api/data?x=1`);

    expect(response.status).toBe(404);
  });

  it("answers 500, not a crash, when the board cannot be read", async () => {
    const dir = await tempDir();
    const server = createGameplanServer({
      appHtml: APP_HTML,
      filePath: dir, // a directory: readFile fails with EISDIR
      projectName: "Broken",
    });
    const { url } = await listenOnEphemeralPort(server);

    const response = await fetch(`${url}/api/data`);

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toContain("EISDIR");
  });
});

describe("PUT /api/data", () => {
  it("persists the board and serves it back", async () => {
    const { url } = await startServer();

    const response = await putBoard(url, JSON.stringify(sampleBoard));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.text()).resolves.toBe('{"ok":true}');
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(sampleBoard);
  });

  it("writes a pretty-printed file so the board stays diffable", async () => {
    const { filePath, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(readFile(filePath, "utf8")).resolves.toBe(formatJson(sampleBoard));
  });

  it("leaves no temp file behind on the success path", async () => {
    const { dir, url } = await startServer();

    await putBoard(url, JSON.stringify(sampleBoard));

    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("rejects malformed JSON with 400 and leaves the file byte-for-byte intact", async () => {
    const { dir, filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    const response = await putBoard(url, '{"sheets": [ nope');

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(parseJson(await response.text())).toHaveProperty("error");
    expect((await readFile(filePath)).equals(before)).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("rejects an empty body with 400", async () => {
    const { filePath, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    const response = await putBoard(url, "");

    expect(response.status).toBe(400);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });

  // Characterisation, not an endorsement: the seam has no schema guard, so a buggy client can
  // overwrite the board with any valid JSON. See the report.
  it("currently accepts any valid JSON, including a bare null", async () => {
    const { filePath, url } = await startServer();

    const response = await putBoard(url, "null");

    expect(response.status).toBe(200);
    await expect(readFile(filePath, "utf8")).resolves.toBe("null\n");
  });

  it("round-trips a multi-megabyte board", async () => {
    const { url } = await startServer();
    const board = {
      project: "Big",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 30000 }, (_, index) => ({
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
    expect(parseJson(await (await fetch(`${url}/api/data`)).text())).toEqual(board);
  });

  it("keeps the file whole under concurrent writes: last write wins, never interleaved", async () => {
    const { dir, filePath, url } = await startServer();
    const payloads = Array.from({ length: 20 }, (_, writer) => ({
      project: "Race",
      sheets: [
        {
          columns: [{ id: "c1", name: "Note", type: "text" }],
          id: "s1",
          name: "Sheet",
          rows: Array.from({ length: 400 }, (_, index) => ({
            c1: "y".repeat(200),
            id: `r${String(index)}`,
          })),
        },
      ],
      version: 1,
      writer,
    }));

    const responses = await Promise.all(
      payloads.map((payload) => putBoard(url, JSON.stringify(payload))),
    );

    expect(responses.map((response) => response.status)).toEqual(payloads.map(() => 200));
    const written = await readFile(filePath, "utf8");
    const whole = payloads.map((payload) => formatJson(payload));
    expect(
      whole.includes(written),
      "the board on disk is not one complete payload: writes interleaved or truncated",
    ).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });

  it("survives a client that dies mid-PUT", async () => {
    const { dir, filePath, port, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);

    await abortMidRequest(
      port,
      [
        "PUT /api/data HTTP/1.1",
        "Host: 127.0.0.1",
        "Content-Length: 4096",
        "Connection: close",
        "",
        '{"version":1,"project":"truncated"',
      ].join("\r\n"),
    );

    const response = await fetch(`${url}/api/data`);
    expect(response.status).toBe(200);
    expect((await readFile(filePath)).equals(before)).toBe(true);
    await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
  });
});

describe("routing", () => {
  it("answers 404 for an unknown route", async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/nope`);

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("not found");
  });

  it.each(["POST", "DELETE", "PATCH"])(
    "answers 404, not 500, for %s on /api/data",
    async (method) => {
      const { filePath, url } = await startServer();
      await putBoard(url, JSON.stringify(sampleBoard));
      const before = await readFile(filePath);

      const response = await fetch(`${url}/api/data`, { body: "[]", method });

      expect(response.status).toBe(404);
      expect((await readFile(filePath)).equals(before)).toBe(true);
    },
  );

  // Characterisation: "/" ignores the method, so POST / serves the app instead of 405.
  it("serves the app for POST /", async () => {
    const { url } = await startServer();

    const response = await fetch(url, { body: "x", method: "POST" });

    expect(response.status).toBe(200);
  });
});

describe("path traversal", () => {
  const routed = "GET /nope HTTP/1.0\r\n\r\n";

  it("reaches the handler over a raw socket (control for the traversal cases)", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, routed);

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
  });

  it.each([
    "/../../../../etc/passwd",
    "/./../../../../etc/passwd",
    "/..%2f..%2f..%2f..%2fetc/passwd",
    "/%2e%2e/%2e%2e/%2e%2e/etc/passwd",
    "/....//....//etc/passwd",
    "//etc/passwd",
    "/api/data/../../../../etc/passwd",
  ])("cannot escape the router with %s", async (target) => {
    const { port } = await startServer();

    const response = await rawRequest(port, `GET ${target} HTTP/1.0\r\n\r\n`);

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
    expect(response.body).not.toContain("root:");
  });

  it("cannot escape with backslashes", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, "GET /..\\..\\..\\etc\\passwd HTTP/1.0\r\n\r\n");

    // Node's parser may reject the target outright; either way nothing is read from disk.
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toContain("root:");
  });
});
