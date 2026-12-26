import type { IncomingMessage, ServerResponse } from "node:http";

import type { ErrorResponse } from "./types.js";

/**
Every status the server answers with.
*/
const HTTP_STATUS = {
  badRequest: 400,
  contentTooLarge: 413,
  forbidden: 403,
  notFound: 404,
  notModified: 304,
  ok: 200,
  preconditionFailed: 412,
  serverError: 500,
  unprocessable: 422,
  unsupportedMediaType: 415,
} as const;

const JSON_TYPE = "application/json";

interface Reply {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status: number;
  readonly type: string;
}

const send = (response: ServerResponse, { body, headers, status, type }: Reply): void => {
  response.writeHead(status, { ...headers, "Cache-Control": "no-store", "Content-Type": type });
  response.end(body);
};

const sendText = (response: ServerResponse, status: number, body: string): void => {
  send(response, { body, status, type: "text/plain" });
};

const sendJson = (response: ServerResponse, status: number, data: unknown): void => {
  const body = JSON.stringify(data);
  send(response, { body, status, type: JSON_TYPE });
};

const sendJsonError = (response: ServerResponse, status: number, message: string): void => {
  sendJson(response, status, { error: message } satisfies ErrorResponse);
};

/**
The most a request body may hold, 64 MiB. Far above any real board, and far below the string length
at which collecting it would crash the process.
*/
const MAX_BODY_BYTES = 67_108_864;

class BodyTooLargeError extends Error {
  public override name = "BodyTooLargeError";

  public constructor() {
    super("request body too large");
  }
}

/**
Refuses a declared length over the cap before reading a byte, and an undeclared one (chunked) as
soon as the count passes it; what was collected is dropped either way.
*/
const readRequestBody = async (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) {
      reject(new BodyTooLargeError());
      return;
    }

    let chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.off("data", onData);
        chunks = [];
        reject(new BodyTooLargeError());
        return;
      }

      chunks.push(chunk);
    };
    request.on("data", onData);
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", (error: Error) => {
      reject(error);
    });
  });

export {
  BodyTooLargeError,
  HTTP_STATUS,
  JSON_TYPE,
  readRequestBody,
  send,
  sendJson,
  sendJsonError,
  sendText,
};
