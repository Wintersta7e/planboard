import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

const RAW_COUNTS = path.join(import.meta.dirname, "..", "reports", "page-coverage", "raw");

/**
Counts which of the page's code runs in this tab. The function it returns leaves the counts for
scripts/page-coverage.mjs, which adds all tests up. A tab the test has closed by then takes its
counts along.
*/
const countPageRuns = (page: Page): (() => Promise<void>) => {
  const started = page.coverage.startJSCoverage({ resetOnNavigation: false });
  return async () => {
    if (page.isClosed()) return;
    await started;
    const counts = await page.coverage.stopJSCoverage();
    await mkdir(RAW_COUNTS, { recursive: true });
    await writeFile(path.join(RAW_COUNTS, `${randomUUID()}.json`), JSON.stringify(counts));
  };
};

export { countPageRuns };
