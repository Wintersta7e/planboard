import { once } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { describe, expect, it } from "vitest";

import {
  currentBrowserPlatform,
  detectBrowserOpener,
  isWslProcVersion,
  openBrowser,
  spawnDetached,
} from "../src/browser.js";
import type { BrowserPlatform, LaunchCommand } from "../src/browser.js";
import { temporaryDirectory } from "./helpers.js";

const SERVED_URL = "http://127.0.0.1:7777";

interface FailingLauncher {
  launch: LaunchCommand;
  tried: string[][];
}

describe("browser opener", () => {
  it("starts the Windows shell on win32", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "win32" })).toStrictEqual({
      args: ["/c", "start", "", SERVED_URL],
      command: "cmd.exe",
    });
  });

  it("uses open on darwin", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "darwin" })).toStrictEqual({
      args: [SERVED_URL],
      command: "open",
    });
  });

  it("uses wslview under WSL", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "linux" })).toStrictEqual({
      args: [SERVED_URL],
      command: "wslview",
    });
  });

  it("uses xdg-open on plain linux", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "linux" })).toStrictEqual({
      args: [SERVED_URL],
      command: "xdg-open",
    });
  });

  it("uses xdg-open on other unixes", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: false, platform: "freebsd" })).toStrictEqual({
      args: [SERVED_URL],
      command: "xdg-open",
    });
  });

  it("checks the platform before the WSL hint", () => {
    expect.hasAssertions();
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "win32" }).command).toBe(
      "cmd.exe",
    );
    expect(detectBrowserOpener(SERVED_URL, { isWsl: true, platform: "darwin" }).command).toBe(
      "open",
    );
  });

  it.each<[string, boolean]>([
    ["Linux version 5.15.167.4-microsoft-standard-WSL2 (root@build)", true],
    ["Linux version 6.8.0-45-generic (buildd@lcy02-amd64-098)", false],
    ["MICROSOFT", true],
    ["", false],
  ])("reads WSL out of /proc/version: %s", (procVersion, expected) => {
    expect.hasAssertions();
    expect(isWslProcVersion(procVersion)).toBe(expected);
  });

  it("describes the running platform without launching anything", () => {
    expect.hasAssertions();

    const platform = currentBrowserPlatform();

    expect(platform.platform).toBe(process.platform);
    expect(platform.isWsl).toBeTypeOf("boolean");
  });

  it("hands the platform's command to the launcher instead of spawning it", () => {
    expect.hasAssertions();

    const launched: { args: readonly string[]; command: string }[] = [];

    openBrowser(SERVED_URL, {
      launch: (command, commandArguments) => {
        launched.push({ args: commandArguments, command });
      },
    });

    expect(launched).toStrictEqual([detectBrowserOpener(SERVED_URL, currentBrowserPlatform())]);
  });

  // Each launch fails with the code queued for it; the list records what was tried.
  const failingLauncher = (codes: readonly (string | undefined)[]): FailingLauncher => {
    const tried: string[][] = [];
    const queued = codes.values();
    const launch: LaunchCommand = (command, commandArguments, onError) => {
      tried.push([command, ...commandArguments]);
      const code = queued.next().value;
      if (code !== undefined) onError(Object.assign(new Error(code), { code }));
    };
    return { launch, tried };
  };

  // Ubuntu on WSL ships without wslview; the Windows shell is always reachable through interop.
  it("falls back to the Windows shell when WSL has no wslview", () => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher(["ENOENT"]);
    openBrowser(SERVED_URL, { launch, target: { isWsl: true, platform: "linux" } });

    expect(tried).toStrictEqual([
      ["wslview", SERVED_URL],
      ["cmd.exe", "/c", "start", "", SERVED_URL],
    ]);
  });

  it("stops quietly when the Windows shell is missing too", () => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher(["ENOENT", "ENOENT"]);

    expect(() => {
      openBrowser(SERVED_URL, { launch, target: { isWsl: true, platform: "linux" } });
    }).not.toThrow();
    expect(tried).toHaveLength(2);
  });

  it.each<[string, BrowserPlatform, string | undefined]>([
    ["wslview ran and failed", { isWsl: true, platform: "linux" }, "1"],
    ["wslview opened the page", { isWsl: true, platform: "linux" }, undefined],
    ["xdg-open is missing outside WSL", { isWsl: false, platform: "linux" }, "ENOENT"],
  ])("tries nothing else when %s", (_case, target, code) => {
    expect.hasAssertions();

    const { launch, tried } = failingLauncher([code]);
    openBrowser(SERVED_URL, { launch, target });

    expect(tried).toHaveLength(1);
  });

  it("reports a command that cannot start instead of throwing", async () => {
    expect.hasAssertions();

    const code = await new Promise<unknown>((resolve) => {
      spawnDetached("planboard-no-such-opener", [SERVED_URL], (error) => {
        resolve(error.code);
      });
    });

    expect(code).toBe("ENOENT");
  });

  it("reports nothing when the command succeeds", async () => {
    expect.hasAssertions();

    const errors: unknown[] = [];
    const child = spawnDetached(process.execPath, ["-e", ""], (error) => {
      errors.push(error);
    });
    await once(child, "close");

    expect(errors).toStrictEqual([]);
  });

  // On some desktops xdg-open stays on as the browser, which writes to its output for hours.
  it("lets the command write as much as it likes", async () => {
    expect.hasAssertions();

    const marker = path.join(await temporaryDirectory(), "still-running");
    const script = `
      process.stdout.write("x".repeat(3 * 1024 * 1024));
      setTimeout(() => require("node:fs").writeFileSync(process.argv[1], ""), 300);`;
    const errors: unknown[] = [];
    const child = spawnDetached(process.execPath, ["-e", script, marker], (error) => {
      errors.push(error);
    });
    await once(child, "close");

    expect(errors).toStrictEqual([]);
    expect(existsSync(marker)).toBe(true);
  });

  // Ctrl-C in the terminal goes to a whole process group, and must stop the server alone.
  it.skipIf(process.platform === "win32")(
    "starts the command in its own process group",
    async () => {
      expect.hasAssertions();

      const child = spawnDetached(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"], () => {
        // Nothing to report: the command is there.
      });
      const closed = once(child, "close");

      try {
        // A negative id names a group; it throws when there is none.
        expect(process.kill(-(child.pid ?? NaN), "SIGTERM")).toBe(true);
      } finally {
        child.kill();
        await closed;
      }
    },
  );
});
