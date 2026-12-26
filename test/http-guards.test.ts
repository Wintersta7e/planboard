import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { BOARD_FILE, rawRequest } from "./helpers.js";
import type { RawResponse } from "./helpers.js";
import { putBoard, sampleBoard, startServer, startServerWithBoard } from "./http-harness.js";
import { fetchJson, parseJson } from "./http-replies.js";

/**
HTTP/1.0 keeps the response unchunked, so the raw body is the body.
*/
const rawGet = (target: string, host = "127.0.0.1"): string =>
  `GET ${target} HTTP/1.0\r\nHost: ${host}\r\n\r\n`;
const rawGetWithoutHost = (target: string): string => `GET ${target} HTTP/1.0\r\n\r\n`;

const BODY_LIMIT = 64 * 1024 * 1024;

const jsonWriteHead = (target: string, method: string, framing: string): string =>
  `${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n${framing}\r\n\r\n`;

// An HTTP/1.1 reply with no length is chunked: one chunk, then the zero-length terminator.
const unchunk = (body: string): string =>
  /^[\da-f]+\r\n(?<data>.*)\r\n0\r\n\r\n$/sv.exec(body)?.groups?.["data"] ?? body;

const expectTooLarge = (response: RawResponse): void => {
  expect(response.status).toBe(413);
  expect(response.head).toMatch(/^connection: close$/imv);
  expect(parseJson(unchunk(response.body))).toStrictEqual({ error: "request body too large" });
};

describe("request body size", () => {
  it("answers 413 to a declared length over 64 MiB without reading the body", async () => {
    expect.hasAssertions();

    const { before, filePath, port, url } = await startServerWithBoard();
    const head = jsonWriteHead("/api/data", "PUT", `Content-Length: ${String(BODY_LIMIT + 1)}`);

    const response = await rawRequest(port, `${head}{"sheets":[`);

    expectTooLarge(response);

    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  // No length is declared, so the count has to be kept while reading. The body is sent one byte
  // past the limit and then left open: a server that kept reading would never answer.
  it("stops reading a chunked body at 64 MiB and answers 413, and keeps serving", async () => {
    expect.hasAssertions();

    const { before, filePath, port, url } = await startServerWithBoard();
    const head = jsonWriteHead("/api/data", "PUT", "Transfer-Encoding: chunked");
    const size = BODY_LIMIT + 1;
    const request = Buffer.concat([
      Buffer.from(`${head}${size.toString(16)}\r\n`),
      Buffer.alloc(size, 0x20),
    ]);

    const response = await rawRequest(port, request);

    expectTooLarge(response);

    await expect(readFile(filePath)).resolves.toStrictEqual(before);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  it("caps the project routes' bodies the same way", async () => {
    expect.hasAssertions();

    const { port, registryPath } = await startServerWithBoard();
    const registryBefore = await readFile(registryPath, "utf8");
    const head = jsonWriteHead(
      "/api/projects",
      "POST",
      `Content-Length: ${String(BODY_LIMIT + 1)}`,
    );

    const response = await rawRequest(port, `${head}{"dir":`);

    expectTooLarge(response);

    await expect(readFile(registryPath, "utf8")).resolves.toBe(registryBefore);
  });
});

describe("mutating request guards", () => {
  it("rejects text/plain on PUT /api/data with 415", async () => {
    expect.hasAssertions();

    const { before, filePath, url } = await startServerWithBoard();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify({ project: "Pwned", sheets: [], version: 1 }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("rejects text/plain on POST /api/projects with 415", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Blocked");
    await mkdir(projectDirectory);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDirectory }),
      headers: { "Content-Type": "text/plain" },
      method: "POST",
    });

    expect(response.status).toBe(415);
    await expect(readFile(path.join(projectDirectory, BOARD_FILE), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("rejects text/plain on PUT /api/projects/active with 415", async () => {
    expect.hasAssertions();

    const { url } = await startServer();
    await putBoard(url, JSON.stringify(sampleBoard));

    const response = await fetch(`${url}/api/projects/active`, {
      body: JSON.stringify({ id: "anything" }),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    });

    expect(response.status).toBe(415);
    await expect(fetchJson(`${url}/api/data`)).resolves.toStrictEqual(sampleBoard);
  });

  // fetch() always attaches a Content-Type to a body, so the header can only go missing at this
  // level. A mutating request that names no type at all must be refused just like a wrong one.
  it("rejects a write that carries no Content-Type at all with 415", async () => {
    expect.hasAssertions();

    const { before, filePath, port } = await startServerWithBoard();
    const body = '{"project":"pwned","sheets":[],"version":1}';

    const response = await rawRequest(
      port,
      [
        "PUT /api/data HTTP/1.0",
        "Host: 127.0.0.1",
        `Content-Length: ${String(body.length)}`,
        "",
        body,
      ].join("\r\n"),
    );

    expect(response.status).toBe(415);
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });

  it("accepts application/json with a charset suffix", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify(sampleBoard),
      headers: { "Content-Type": "application/json; charset=utf-8" },
      method: "PUT",
    });

    expect(response.status).toBe(200);
  });

  it("rejects a non-loopback Origin before project creation side effects", async () => {
    expect.hasAssertions();

    const { dir, url } = await startServer();
    const projectDirectory = path.join(dir, "Origin Blocked");
    await mkdir(projectDirectory);

    const response = await fetch(`${url}/api/projects`, {
      body: JSON.stringify({ dir: projectDirectory }),
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      method: "POST",
    });

    expect(response.status).toBe(403);
    await expect(readFile(path.join(projectDirectory, BOARD_FILE), "utf8")).rejects.toThrow(
      "ENOENT",
    );
  });

  it("allows a loopback Origin", async () => {
    expect.hasAssertions();

    const { port, url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      body: JSON.stringify(sampleBoard),
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${String(port)}`,
      },
      method: "PUT",
    });

    expect(response.status).toBe(200);
  });

  it("refuses an Origin that is not a URL at all", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/api/data`, {
      headers: { Origin: "not a url" },
    });

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.toBe("forbidden");
  });

  // Node folds repeated Origin headers into one comma-joined value. That is not a parseable URL,
  // so a caller cannot smuggle a loopback origin past the guard by sending a second one.
  it("refuses a forged pair of Origin headers", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(
      port,
      [
        "GET /api/data HTTP/1.0",
        "Host: 127.0.0.1",
        "Origin: http://evil.example",
        `Origin: http://127.0.0.1:${String(port)}`,
        "",
        "",
      ].join("\r\n"),
    );

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });
});

describe("routing", () => {
  it("answers 404 for an unknown route", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(`${url}/nope`);

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("not found");
  });

  it.each(["POST", "DELETE", "PATCH"])(
    "answers 404, not 500, for %s on /api/data",
    async (method) => {
      expect.hasAssertions();

      const { before, filePath, url } = await startServerWithBoard();

      const response = await fetch(`${url}/api/data`, { body: "[]", method });

      expect(response.status).toBe(404);
      await expect(readFile(filePath)).resolves.toStrictEqual(before);
    },
  );

  // Characterisation: "/" ignores the method, so POST / serves the app instead of 405.
  it("serves the app for POST /", async () => {
    expect.hasAssertions();

    const { url } = await startServer();

    const response = await fetch(url, { body: "x", method: "POST" });

    expect(response.status).toBe(200);
  });
});

describe("host allowlist", () => {
  it.each(["127.0.0.1", "127.0.0.1:7777", "localhost", "localhost:8080", "[::1]", "[::1]:7777"])(
    "serves a request whose Host is %s",
    async (host) => {
      expect.hasAssertions();

      const { port } = await startServer();

      const response = await rawRequest(port, rawGet("/api/data", host));

      expect(response.status).toBe(200);
      expect(parseJson(response.body)).toMatchObject({ project: "DemoGame" });
    },
  );

  it("matches the loopback names case-insensitively", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/api/data", host));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses a request with no Host header at all", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGetWithoutHost("/api/data"));

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
  });

  it("refuses the app html to a forged host", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/", "evil.com"));

    expect(response.status).toBe(403);
    expect(response.body).not.toContain("<main>board</main>");
  });

  it("refuses a write from a forged host and leaves the board untouched", async () => {
    expect.hasAssertions();

    const { before, filePath, port } = await startServerWithBoard();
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
    await expect(readFile(filePath)).resolves.toStrictEqual(before);
  });
});

describe("path traversal", () => {
  it("reaches the handler over a raw socket (control for the traversal cases)", async () => {
    expect.hasAssertions();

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
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet(target));

    expect(response.status).toBe(404);
    expect(response.body).toBe("not found");
    expect(response.body).not.toContain("root:");
  });

  it("cannot escape with backslashes", async () => {
    expect.hasAssertions();

    const { port } = await startServer();

    const response = await rawRequest(port, rawGet("/..\\..\\..\\etc\\passwd"));

    // Node's parser may reject the target outright; either way nothing is read from disk.
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toContain("root:");
  });
});
