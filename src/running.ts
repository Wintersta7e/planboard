import { connect } from "node:net";

import type { PortRange } from "./ports.js";
import { listTag } from "./projects.js";
import { isRecord } from "./store.js";

const CONNECT_MS = 300;
const ANSWER_MS = 2000;

// Asked first, because Windows takes seconds to refuse a connection to a port nobody listens on.
const isListening = async (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: CONNECT_MS });
    const settle = (isOpen: boolean): void => {
      socket.destroy();
      resolve(isOpen);
    };
    socket.once("connect", () => {
      settle(true);
    });
    socket.once("timeout", () => {
      settle(false);
    });
    socket.once("error", () => {
      settle(false);
    });
  });

// Whatever else listens there may answer with anything, or never.
const isPlanboard = async (port: number, tag: string): Promise<boolean> => {
  if (!(await isListening(port))) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/api/server`, {
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    const answer: unknown = await response.json();
    return isRecord(answer) && answer["list"] === tag;
  } catch {
    return false;
  }
};

/**
The first of these ports on which a planboard with this project list runs.
*/
const findRunning = async (
  { first, last }: PortRange,
  registryPath: string,
): Promise<number | undefined> => {
  const tag = listTag(registryPath);
  const ports = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const answers = await Promise.all(ports.map(async (port) => isPlanboard(port, tag)));
  return ports.find((_, index) => answers[index] === true);
};

export { findRunning };
