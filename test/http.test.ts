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

/** HTTP/1.0 keeps the response unchunked, so the raw body is the body. Pass null to omit Host. */
const rawGet = (target: string, host: string | null = "127.0.0.1"): string =>
  host === null
    ? `GET ${target} HTTP/1.0\r\n\r\n`
    : `GET ${target} HTTP/1.0\r\nHost: ${host}\r\n\r\n`;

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

  // Valid JSON that is not a board would destroy the plan. The file is its only copy.
  it.each(["null", "[]", '"a board"', "42", "true", "{}", '{"sheets":"nope"}', '{"sheets":null}'])(
    "rejects %s with 400: it is JSON, but it is not a board",
    async (body) => {
      const { dir, filePath, url } = await startServer();
      await putBoard(url, JSON.stringify(sampleBoard));
      const before = await readFile(filePath);

      const response = await putBoard(url, body);

      expect(response.status).toBe(400);
      expect(parseJson(await response.text())).toHaveProperty("error");
      expect((await readFile(filePath)).equals(before)).toBe(true);
      await expect(leftoverTmpFiles(dir)).resolves.toEqual([]);
    },
  );

  // The guard is structural, not a schema: version, project, columns and rows stay the board's
  // business, so the redesign can change them without touching the server.
  it("accepts any object with a sheets array", async () => {
    const { filePath, url } = await startServer();

    const response = await putBoard(url, '{"sheets":[],"anything":"else"}');

    expect(response.status).toBe(200);
    expect(parseJson(await readFile(filePath, "utf8"))).toEqual({ anything: "else", sheets: [] });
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

describe("host allowlist", () => {
  it.each(["127.0.0.1", "127.0.0.1:7777", "localhost", "localhost:8080", "[::1]", "[::1]:7777"])(
    "serves a request whose Host is %s",
    async (host) => {
      const { port } = await startServer();

      const response = await rawRequest(port, rawGet("/api/data", host));

      expect(response.status).toBe(200);
      expect(parseJson(response.body)).toMatchObject({ project: "DemoGame" });
    },
  );

  it("matches the loopback names case-insensitively", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "LocalHost:7777"));

    expect(response.status).toBe(200);
  });

  it.each([
    "evil.com",
    "evil.com:7777",
    "127.0.0.1.evil.com",
    "localhost.evil.com",
    "notlocalhost",
    "0.0.0.0",
    "[::1",
    "127.0.0.2",
  ])("refuses a request whose Host is %s", async (host) => {
    const { created, port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", host));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
    // A refused request must not even create the board, let alone hand it over.
    expect(created).toEqual([]);
  });

  it("refuses a request with no Host header at all", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", null));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses the app html to a forged host", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "evil.com"));

    expect(response.status).toBe(403);
    expect(response.body).not.toContain("<main>board</main>");
  });

  it("refuses a write from a forged host and leaves the board untouched", async () => {
    const { filePath, port, url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));
    const before = await readFile(filePath);
    const body = '{"project":"pwned","sheets":[],"version":1}';

    const response = await rawRequest(
      port,
      [
        "PUT /api/data HTTP/1.0",
        "Host: evil.com",
        "Content-Type: application/json",
        `Content-Length: ${String(body.length)}`,
        "",
        body,
      ].join("\r\n"),
    );

    expect(response.status).toBe(403);
    expect((await readFile(filePath)).equals(before)).toBe(true);
  });
});

describe("path traversal", () => {
  it("reaches the handler over a raw socket (control for the traversal cases)", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/nope"));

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

    const response = await rawRequest(port, rawGet(target));

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
    expect(response.body).not.toContain("root:");
  });

  it("cannot escape with backslashes", async () => {
    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/..\\..\\..\\etc\\passwd"));

    // Node's parser may reject the target outright; either way nothing is read from disk.
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toContain("root:");
  });
});
