import path from "node:path";
import { Writable } from "node:stream";

import { onTestFinished } from "vitest";

import { runPlanboardCli } from "../src/cli-runtime.js";
import type { PlanboardCliResult } from "../src/start.js";
import { closeHttpServer, freePort } from "./helpers.js";

const APP_HTML = "<!doctype html><title>planboard</title>";

interface Collector {
  stream: Writable;
  text: () => string;
}

const collector = (): Collector => {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });

  return { stream, text: () => chunks.join("") };
};

// What the Windows of this computer listens on must not decide a test.
const noPorts = (): ReadonlySet<number> => new Set();

interface CliRun {
  opened: string[];
  result: PlanboardCliResult;
  /**
  Live, so output written after start-up is visible too.
  */
  stderr: () => string;
  stdout: () => string;
}

const runCli = async (
  argv: readonly string[],
  cwd: string,
  registryPath = path.join(cwd, ".planboard-test-registry", "projects.json"),
): Promise<CliRun> => {
  const out = collector();
  const error = collector();
  const opened: string[] = [];

  const recorded = {
    openBrowser: (url: string): void => {
      opened.push(url);
    },
    stderr: error.stream,
    stdout: out.stream,
    windowsPorts: noPorts,
  };
  const appHtml = APP_HTML;
  const result = await runPlanboardCli({ ...recorded, appHtml, argv, cwd, registryPath });

  const { server } = result;
  if (server !== undefined) {
    onTestFinished(async () => {
      await closeHttpServer(server);
    });
  }

  return { opened, result, stderr: error.text, stdout: out.text };
};

// How many starts may lose their port to another process before the failure is reported.
const MAX_START_ATTEMPTS = 5;

// Start on a port found free. That port is released before the start binds it, so any other
// socket may take it in between, and the start then rightly refuses it with its one-line report.
// Only that refusal is retried, on a fresh port; every other outcome reaches the test as it was.
const onFreePort = async <T>(
  start: (port: number) => Promise<T>,
  stderrOf: (outcome: T) => string,
  attemptsLeft = MAX_START_ATTEMPTS,
): Promise<{ outcome: T; port: number }> => {
  const port = await freePort();
  const outcome = await start(port);
  const hasLostThePort =
    stderrOf(outcome) === `planboard: port ${String(port)} is already in use\n`;
  return hasLostThePort && attemptsLeft > 1
    ? onFreePort(start, stderrOf, attemptsLeft - 1)
    : { outcome, port };
};

const runCliOnFreePort = async (
  cwd: string,
  ...flags: readonly string[]
): Promise<CliRun & { port: number }> => {
  const { outcome, port } = await onFreePort(
    async (candidate) => runCli([...flags, "--port", String(candidate)], cwd),
    (run) => run.stderr(),
  );
  return { ...outcome, port };
};

export { APP_HTML, collector, noPorts, onFreePort, runCli, runCliOnFreePort };
export type { CliRun };
