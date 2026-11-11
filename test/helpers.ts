import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import { onTestFinished, vi } from "vitest";

export interface RunningServer {
  port: number;
  url: string;
}

/**
A raw HTTP response, parsed without a client library that would normalise the request.
*/
export interface RawResponse {
  body: string;
  head: string;
  status: number;
}

/**
What the current test writes to stderr, captured instead of printed; restored when it finishes.
*/
export const captureStderr = (): string[] => {
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return lines;
};

/**
A temp dir, removed when the current test finishes. Tests never write into the repo.
*/
export const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gameplan-test-"));
  onTestFinished(async () => {
    await rm(directory, { force: true, recursive: true });
  });
  return directory;
};

const addressOf = (server: net.Server): net.AddressInfo => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("server is not listening on a TCP port");
  }

  return address;
};

const listen = async (server: net.Server): Promise<number> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  return addressOf(server).port;
};

const closeNetServer = async (server: net.Server): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    });
  });

export const closeHttpServer = async (server: Server): Promise<void> => {
  const closed = closeNetServer(server);
  // fetch() holds connections open; without this, close() would never settle.
  server.closeAllConnections();
  await closed;
};

/**
Listen on an OS-assigned port; the server is closed when the current test finishes.
*/
export const listenOnEphemeralPort = async (server: Server): Promise<RunningServer> => {
  const port = await listen(server);
  onTestFinished(async () => {
    await closeHttpServer(server);
  });

  return { port, url: `http://127.0.0.1:${String(port)}` };
};

/**
A port nothing is listening on, for the code paths that take a port instead of a server.
*/
export const freePort = async (): Promise<number> => {
  const probe = net.createServer();
  const port = await listen(probe);
  await closeNetServer(probe);
  return port;
};

/**
A port that is already taken; released when the current test finishes.
*/
export const busyPort = async (): Promise<number> => {
  const blocker = net.createServer();
  const port = await listen(blocker);
  onTestFinished(async () => {
    await closeNetServer(blocker);
  });

  return port;
};

/**
Send bytes verbatim over a socket. fetch() and URL both collapse "/../" before it reaches the
wire, so a real traversal attempt can only be made at this level.
*/
export const rawRequest = async (port: number, raw: Uint8Array | string): Promise<RawResponse> =>
  new Promise<RawResponse>((resolve, reject) => {
    let text = "";
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.write(raw);
    });

    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const separator = text.indexOf("\r\n\r\n");
      const head = separator === -1 ? text : text.slice(0, separator);
      const body = separator === -1 ? "" : text.slice(separator + 4);
      const statusLine = head.split("\r\n", 1)[0] ?? "";
      resolve({ body, head, status: Number(statusLine.split(" ", 2)[1] ?? "0") });
    });
  });

/**
Send a partial request and then hang up: an interrupted client. It half-closes rather than
resetting, so TCP ordering guarantees the server reads the headers, starts on the body, and
only then hits EOF. A reset could discard the buffered bytes and make the test a coin toss.
*/
export const abortMidRequest = async (port: number, raw: string): Promise<void> =>
  new Promise<void>((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.end(raw);
    });

    socket.resume(); // drain the answer; an unread socket never reaches 'close'
    // Either way the exchange is over: the server answered, or it hung up on us.
    socket.on("error", () => {
      resolve();
    });
    socket.on("close", () => {
      resolve();
    });
  });
