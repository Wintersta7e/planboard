import * as http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { readBoardText, writeBoardTextAtomic } from "./store.js";

export interface GameplanServerOptions {
  appHtml: string;
  filePath: string;
  onCreated?: (filePath: string) => void;
  projectName: string;
}

const errorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};

const send = (response: ServerResponse, code: number, type: string, body: string): void => {
  response.writeHead(code, { "Cache-Control": "no-store", "Content-Type": type });
  response.end(body);
};

const readRequestBody = async (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      resolve(body);
    });
    request.on("error", (error: Error) => {
      reject(error);
    });
  });

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

// The server listens on 127.0.0.1, but a page served from any other name whose DNS is rebound to
// 127.0.0.1 counts as same-origin to the browser, and could then read and overwrite the board.
// The Host header is the one thing that still names the origin, so require a loopback one.
const isLoopbackHost = (host: string | undefined): boolean =>
  host !== undefined && LOOPBACK_HOST.test(host);

const handleRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: GameplanServerOptions,
): Promise<void> => {
  const requestUrl = request.url ?? "/";

  try {
    if (!isLoopbackHost(request.headers.host)) {
      send(response, 403, "text/plain", "forbidden");
      return;
    }

    if (requestUrl === "/" || requestUrl.startsWith("/?")) {
      send(response, 200, "text/html; charset=utf-8", options.appHtml);
      return;
    }

    if (requestUrl === "/api/data" && request.method === "GET") {
      const board = await readBoardText({
        filePath: options.filePath,
        projectName: options.projectName,
      });
      if (board.created) {
        options.onCreated?.(options.filePath);
      }
      send(response, 200, "application/json", board.text);
      return;
    }

    if (requestUrl === "/api/data" && request.method === "PUT") {
      const body = await readRequestBody(request);
      try {
        await writeBoardTextAtomic(options.filePath, body);
        send(response, 200, "application/json", '{"ok":true}');
      } catch (error) {
        send(response, 400, "application/json", JSON.stringify({ error: errorMessage(error) }));
      }
      return;
    }

    send(response, 404, "text/plain", "not found");
  } catch (error) {
    send(response, 500, "text/plain", errorMessage(error));
  }
};

export const createGameplanServer = (options: GameplanServerOptions): http.Server =>
  http.createServer((request, response) => {
    void handleRequest(request, response, options);
  });
