import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

interface BrowserOpener {
  args: string[];
  command: string;
}

interface BrowserPlatform {
  readonly isWsl: boolean;
  readonly platform: NodeJS.Platform;
}

type LaunchCommand = (
  command: string,
  commandArguments: readonly string[],
  onError: (error: NodeJS.ErrnoException) => void,
) => void;

const detectBrowserOpener = (url: string, target: BrowserPlatform): BrowserOpener => {
  if (target.platform === "win32") {
    return { args: ["/c", "start", "", url], command: "cmd.exe" };
  }

  if (target.platform === "darwin") {
    return { args: [url], command: "open" };
  }

  // WSL opens the Windows browser; everything else uses the platform default.
  if (target.isWsl) {
    return { args: [url], command: "wslview" };
  }

  return { args: [url], command: "xdg-open" };
};

const isWslProcVersion = (procVersion: string): boolean =>
  procVersion.toLowerCase().includes("microsoft");

const currentBrowserPlatform = (): BrowserPlatform => ({
  isWsl: existsSync("/proc/version") && isWslProcVersion(readFileSync("/proc/version", "utf8")),
  platform: process.platform,
});

/**
Starts the command without waiting on it; a failure to start goes to `onError`, never a throw.
On some Linux desktops the opener stays on as the browser itself, so it must outlive this process
and write as much as it likes: it gets its own process group and no pipe to this one.
*/
const spawnDetached = (
  command: string,
  commandArguments: readonly string[],
  onError: (error: NodeJS.ErrnoException) => void,
): ChildProcess => {
  const child = spawn(command, commandArguments, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", onError);
  child.unref();
  return child;
};

const ignoreLaunchError = (): void => {
  // Best effort; the URL is printed regardless
};

interface OpenOptions {
  readonly launch?: LaunchCommand;
  readonly target?: BrowserPlatform;
}

const openBrowser = (
  url: string,
  { launch = spawnDetached, target = currentBrowserPlatform() }: OpenOptions = {},
): void => {
  const opener = detectBrowserOpener(url, target);
  launch(opener.command, opener.args, (error) => {
    // wslview is an optional package under WSL; the Windows shell is always reachable.
    if (opener.command !== "wslview" || error.code !== "ENOENT") return;
    const windows = detectBrowserOpener(url, { isWsl: false, platform: "win32" });
    launch(windows.command, windows.args, ignoreLaunchError);
  });
};

export { currentBrowserPlatform, openBrowser };
/**
@internal Exported for the unit tests; the shipped entry reaches them through openBrowser.
*/
export { detectBrowserOpener, isWslProcVersion, spawnDetached };
/**
@internal Exported for the unit tests; the shipped entry reaches them through openBrowser.
*/
export type { BrowserPlatform, LaunchCommand };
