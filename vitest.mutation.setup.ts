import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { configureGlobal } from "fast-check";

// Runs before each test file of the mutation run only.
configureGlobal({ seed: 1 });

// A mutant can lose the list a test names and take the user's own instead: that one once filled up
// with boards of long gone test folders. Both places it can be in point elsewhere here.
const nowhere = path.join(tmpdir(), "planboard-mutation-lists");
process.env["XDG_CONFIG_HOME"] = nowhere;
process.env["APPDATA"] = nowhere;
