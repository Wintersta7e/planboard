import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { collectRowFamilyIds, flattenTreeRows } from "../src/app/tree.js";
import type { TreeRow } from "../src/app/tree.js";
import { readBrowseTarget, readProjectDirectory } from "../src/browse.js";
import { parseArguments, UsageError } from "../src/cli-runtime.js";
import { isBoardShaped, readBoardText, writeBoardTextAtomic } from "../src/store.js";
import { temporaryDirectory } from "./helpers.js";

const byText = (left: string, right: string): number => left.localeCompare(right);

const sortedIds = (items: Iterable<string>): string[] => [...items].toSorted(byText);

// What a call threw, or undefined when it returned.
const failureOf = async (action: () => Promise<unknown>): Promise<unknown> => {
  try {
    await action();
  } catch (error) {
    return error;
  }

  return undefined;
};

// What parsing the command line threw, or undefined when it parsed.
const parseFailure = (argv: readonly string[]): unknown => {
  try {
    parseArguments(argv);
  } catch (error) {
    return error;
  }

  return undefined;
};

const isUsageFailure = (failure: unknown): boolean =>
  failure === undefined || failure instanceof UsageError;

describe(parseArguments, () => {
  // Help switches are rare on purpose: either one short-circuits the whole parse.
  const flag = fc.oneof(
    { arbitrary: fc.constantFrom("--file", "--port", "--no-open", "--", "-p"), weight: 5 },
    { arbitrary: fc.constantFrom("--help", "-h"), weight: 1 },
  );
  const value = fc.oneof(
    fc.string(),
    fc.integer({ max: 70_000, min: -5 }).map(String),
    fc.constantFrom("0x1f", "1e3", " 80 ", ""),
  );
  const argvText = fc
    .array(
      fc.oneof(
        { arbitrary: fc.tuple(flag, value), weight: 3 },
        { arbitrary: fc.tuple(flag), weight: 1 },
        { arbitrary: fc.tuple(value), weight: 1 },
      ),
      { maxLength: 5 },
    )
    .map((parts) => parts.flat());

  it("rejects a command line only with a usage error", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(argvText, (argv) => {
        expect(isUsageFailure(parseFailure(argv))).toBe(true);
      }),
    );
  });

  // A value the parser must take as a value: not a flag, and not a help switch it scans for first.
  const fileName = fc.string().filter((name) => !name.startsWith("--") && name !== "-h");
  const option = fc.oneof(
    fileName.map((name) => ({ argv: ["--file", name] as const, fileName: name })),
    fc
      .integer({ max: 65_535, min: 1 })
      .map((port) => ({ argv: ["--port", String(port)] as const, port })),
    fc.constant({ argv: ["--no-open"] as const, noOpen: true }),
  );
  type Option = typeof option extends fc.Arbitrary<infer T> ? T : never;

  // The parse the options describe, restated: defaults, then the last of each flag wins.
  type Parsed = ReturnType<typeof parseArguments>;
  const expectedParse = (options: readonly Readonly<Option>[]): Parsed => {
    const parsed: Parsed = {
      fileName: "planboard.json",
      help: false,
      noOpen: false,
      port: 7777,
      portExplicit: false,
      projects: false,
    };
    for (const entry of options) {
      if ("fileName" in entry) parsed.fileName = entry.fileName;
      if ("noOpen" in entry) parsed.noOpen = true;
      if ("port" in entry) Object.assign(parsed, { port: entry.port, portExplicit: true });
    }

    return parsed;
  };

  it("reads back every valid flag it is given, the last one winning", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(fc.array(option, { maxLength: 6 }), (options) => {
        expect(parseArguments(options.flatMap((entry) => entry.argv))).toStrictEqual(
          expectedParse(options),
        );
      }),
    );
  });
});

const isJsonObject = (data: unknown): data is object =>
  typeof data === "object" && data !== null && !Array.isArray(data);

// The guard's contract, restated: a JSON object whose "sheets" is an array.
const isBoardLike = (data: unknown): boolean =>
  isJsonObject(data) && "sheets" in data && Array.isArray(data.sheets);

// A client may send the board compact or indented; the file is always written the same way.
const textOf = (data: unknown, isCompact: boolean): string =>
  isCompact ? JSON.stringify(data) : JSON.stringify(data, undefined, 4);

describe(writeBoardTextAtomic, () => {
  const board = fc.record(
    { name: fc.string(), sheets: fc.array(fc.jsonValue(), { maxLength: 4 }) },
    { requiredKeys: ["sheets"] },
  );
  // Close to a board but not one: the guard must tell these apart.
  const nearBoard = fc.record({ sheets: fc.jsonValue() });
  const anyValue = fc.oneof(board, nearBoard, fc.jsonValue());

  it("tells a board from anything else", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(anyValue, (data) => {
        expect(isBoardShaped(data)).toBe(isBoardLike(data));
      }),
    );
  });

  it("stores a board byte-identically, and saving what it read changes nothing", async () => {
    expect.hasAssertions();

    const filePath = path.join(await temporaryDirectory(), "planboard.json");

    await fc.assert(
      fc.asyncProperty(board, fc.boolean(), async (data, isCompact) => {
        const written = await writeBoardTextAtomic(filePath, textOf(data, isCompact));
        const read = await readBoardText(filePath);

        expect(read).toStrictEqual({
          etag: written,
          text: `${JSON.stringify(data, undefined, 2)}\n`,
        });

        // Saving what was read, against the revision read, lands and keeps that revision.
        await expect(writeBoardTextAtomic(filePath, read.text, read.etag)).resolves.toBe(read.etag);
        await expect(readFile(filePath, "utf8")).resolves.toBe(read.text);
      }),
    );
  });

  it("refuses anything that is not a board and keeps the file as it was", async () => {
    expect.hasAssertions();

    const filePath = path.join(await temporaryDirectory(), "planboard.json");
    const kept = '{\n  "sheets": []\n}\n';
    await writeFile(filePath, kept);
    const notBoard = anyValue.filter((data) => !isBoardLike(data));

    await fc.assert(
      fc.asyncProperty(notBoard, fc.boolean(), async (data, isCompact) => {
        await expect(writeBoardTextAtomic(filePath, textOf(data, isCompact))).rejects.toThrow(
          'board must be a JSON object with a "sheets" array',
        );
        await expect(readFile(filePath, "utf8")).resolves.toBe(kept);
      }),
    );
  });
});

const ids = ["a", "b", "c", "d", "e", "f", "constructor", "__proto__"];

const rowOf = ({ collapsed, id, parentId }: Readonly<TreeRow>): TreeRow => ({
  id,
  ...(collapsed === true && { collapsed }),
  ...(parentId !== undefined && { parentId }),
});

// Unique ids; a parent may be another row, the row itself, a missing row, or none. Cycles occur.
const treeRows = fc
  .uniqueArray(
    fc.record(
      {
        collapsed: fc.boolean(),
        id: fc.constantFrom(...ids),
        parentId: fc.constantFrom(...ids, "missing"),
      },
      { requiredKeys: ["id"] },
    ),
    { maxLength: ids.length, selector: (row) => row.id },
  )
  .map((rows) => rows.map((row) => rowOf(row)));

const unfolded = (rows: readonly Readonly<TreeRow>[]): TreeRow[] =>
  rows.map(({ id, parentId }) => rowOf({ id, ...(parentId !== undefined && { parentId }) }));

interface Ancestry {
  ids: string[];
  isCyclic: boolean;
}

// The rows above `row`, nearest first, walked one parent at a time; a repeat marks a cycle.
const ancestry = (row: Readonly<TreeRow>, rows: readonly Readonly<TreeRow>[]): Ancestry => {
  const byId = new Map(rows.map((item) => [item.id, item]));
  const above = (item: Readonly<TreeRow>): Readonly<TreeRow> | undefined =>
    item.parentId === undefined || item.parentId === item.id ? undefined : byId.get(item.parentId);
  const seen = new Set([row.id]);
  const result: string[] = [];
  for (let parent = above(row); parent !== undefined; parent = above(parent)) {
    if (seen.has(parent.id)) return { ids: result, isCyclic: true };
    seen.add(parent.id);
    result.push(parent.id);
  }

  return { ids: result, isCyclic: false };
};

interface PlacedRow {
  depth: number;
  id: string;
  isFolded: boolean;
}

// For each row outside a cycle: its depth, and whether a folded row sits above it.
const acyclicRows = (rows: readonly Readonly<TreeRow>[]): PlacedRow[] => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return rows
    .map((row) => ({ id: row.id, ...ancestry(row, rows) }))
    .filter(({ isCyclic }) => !isCyclic)
    .map(({ id, ids: above }) => {
      const depth = above.length;
      const isFolded = above.some((aboveId) => byId.get(aboveId)?.collapsed === true);
      return { depth, id, isFolded };
    });
};

const sortRows = (rows: readonly Readonly<TreeRow>[]): TreeRow[] =>
  rows.toSorted((left, right) => byText(left.id, right.id));

type Visible = ReturnType<typeof flattenTreeRows<TreeRow>>;

// Unfiltered, the app passes every row as a match.
const showAll = (rows: readonly Readonly<TreeRow>[]): Visible => {
  const matches = rows;
  return flattenTreeRows<TreeRow>({ filtering: false, matches, rows, sortRows });
};

describe(flattenTreeRows, () => {
  it("shows every row exactly once, at its depth, when nothing is filtered or folded", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(treeRows.map(unfolded), (rows) => {
        const visible = showAll(rows);
        const depthOf = new Map(visible.map((entry) => [entry.row.id, entry.depth]));
        const outsideCycles = acyclicRows(rows);

        expect(sortedIds(visible.map((entry) => entry.row.id))).toStrictEqual(
          sortedIds(rows.map((row) => row.id)),
        );
        expect(outsideCycles.map(({ id }) => [id, depthOf.get(id)])).toStrictEqual(
          outsideCycles.map(({ depth, id }) => [id, depth]),
        );
      }),
    );
  });

  it("hides exactly the rows under a folded ancestor", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(treeRows, (rows) => {
        const shown = showAll(rows).map((entry) => entry.row.id);
        const distinct = new Set(shown);
        const outsideCycles = acyclicRows(rows);

        expect(distinct.size).toBe(shown.length);
        expect(outsideCycles.map(({ id }) => [id, shown.includes(id)])).toStrictEqual(
          outsideCycles.map(({ id, isFolded }) => [id, !isFolded]),
        );
      }),
    );
  });

  it("filters to the matches and their ancestors, each once", () => {
    expect.hasAssertions();

    const rowsAndMatches = treeRows.chain((rows) => fc.tuple(fc.constant(rows), fc.subarray(rows)));
    fc.assert(
      fc.property(rowsAndMatches, ([rows, matches]) => {
        const visible = flattenTreeRows({ filtering: true, matches, rows, sortRows });
        const expected = matches.flatMap((match) => [match.id, ...ancestry(match, rows).ids]);
        const matchedIds = new Set(matches.map((match) => match.id));

        expect(sortedIds(visible.map((entry) => entry.row.id))).toStrictEqual(
          sortedIds(new Set(expected)),
        );
        expect(visible.map((entry) => [entry.row.id, entry.matched])).toStrictEqual(
          visible.map((entry) => [entry.row.id, matchedIds.has(entry.row.id)]),
        );
      }),
    );
  });
});

describe(collectRowFamilyIds, () => {
  const rootIds = fc.uniqueArray(fc.constantFrom(...ids, "missing"), { maxLength: 3 });

  it("holds the roots and every row whose ancestry reaches one, nothing else", () => {
    expect.hasAssertions();

    fc.assert(
      fc.property(treeRows, rootIds, (rows, roots) => {
        const descendants = rows
          .filter((row) => ancestry(row, rows).ids.some((id) => roots.includes(id)))
          .map((row) => row.id);

        expect(sortedIds(collectRowFamilyIds(rows, roots))).toStrictEqual(
          sortedIds(new Set([...roots, ...descendants])),
        );
      }),
    );
  });
});

// Path pieces a hostile or careless client might send: traversal, both separators, NUL, Unicode,
// an existing file, a directory nobody may enter, and the fixture directory itself.
const pathText = (fixture: string): fc.Arbitrary<string> => {
  const piece = fc.oneof(
    { arbitrary: fc.constantFrom("..", ".", "/", "\\", "\0", "~", "sub", "unicodé ✓"), weight: 4 },
    { arbitrary: fc.constantFrom("file.txt", "locked", "planboard.json"), weight: 2 },
    { arbitrary: fc.constant(fixture), weight: 3 },
    { arbitrary: fc.string({ maxLength: 4, unit: "grapheme" }), weight: 2 },
  );
  const pieces = fc.array(piece, { maxLength: 6 });
  const entry = fc.constantFrom(
    ["file.txt"],
    ["file.txt", "inside"],
    ["locked"],
    ["locked", "inside"],
    ["sub", "unicodé ✓"],
    ["missing"],
  );
  return fc.oneof(
    entry.map((names) => [fixture, ...names].join(path.sep)),
    pieces.map((parts) => parts.join("")),
    pieces.map((parts) => parts.join(path.sep)),
    pieces.map((parts) => [fixture, ...parts].join(path.sep)),
  );
};

describe(readBrowseTarget, () => {
  const active = { filePath: path.join(tmpdir(), "planboard.json"), id: "p" };
  const named = new Set([
    "dir must be a non-empty string",
    "dir must not contain NUL bytes",
    "dir must be an existing directory",
    "dir is unreadable",
  ]);
  // Undefined when the guard answered an absolute, existing directory; else what went wrong.
  const browseFailure = async (directory: string): Promise<unknown> =>
    failureOf(async () => {
      const target = await readBrowseTarget(
        `/api/browse?dir=${encodeURIComponent(directory)}`,
        active,
      );
      const info = await stat(target);
      const isDirectory = path.isAbsolute(target) && info.isDirectory();
      if (!isDirectory) throw new Error(`not an absolute directory: ${target}`);
    });
  const isNamedFailure = (failure: unknown): boolean =>
    failure === undefined || (failure instanceof Error && named.has(failure.message));

  it("answers an existing absolute directory or one of its named errors", async () => {
    expect.hasAssertions();

    const fixture = await temporaryDirectory();
    await mkdir(path.join(fixture, "sub", "unicodé ✓"), { recursive: true });
    await writeFile(path.join(fixture, "file.txt"), "not a directory\n");
    // A directory nobody may enter: anything below it fails with EACCES.
    const locked = path.join(fixture, "locked");
    await mkdir(locked, { mode: 0o000 });

    try {
      await fc.assert(
        fc.asyncProperty(pathText(fixture), async (directory) => {
          expect(isNamedFailure(await browseFailure(directory))).toBe(true);
        }),
      );
    } finally {
      // Let the temp dir's removal enter it again.
      await chmod(locked, 0o700);
    }
  });
});

// What the project guard answered: "ok" for an absolute, existing directory, else the error text.
const projectOutcome = async (body: unknown): Promise<string> => {
  const failure = await failureOf(async () => {
    const target = await readProjectDirectory(body);
    const info = await stat(target);
    const isDirectory = path.isAbsolute(target) && info.isDirectory();
    if (!isDirectory) throw new Error(`not an absolute directory: ${target}`);
  });
  if (failure === undefined) return "ok";
  return failure instanceof Error ? failure.message : "something other than an Error was thrown";
};

describe(readProjectDirectory, () => {
  const allowed = [
    "ok",
    "dir must be a non-empty string",
    "dir must not contain NUL bytes",
    "dir must be an existing directory",
    "dir is unreadable",
  ];

  it("answers an existing absolute directory or one of its named errors", async () => {
    expect.hasAssertions();

    const fixture = await temporaryDirectory();
    await mkdir(path.join(fixture, "sub", "unicodé ✓"), { recursive: true });
    await writeFile(path.join(fixture, "file.txt"), "not a directory\n");
    // A directory nobody may enter: anything below it fails with EACCES.
    const locked = path.join(fixture, "locked");
    await mkdir(locked, { mode: 0o000 });
    const body = fc.oneof(
      pathText(fixture).map((directory) => ({ dir: directory })),
      fc.jsonValue(),
    );

    try {
      await fc.assert(
        fc.asyncProperty(body, async (value) => {
          expect(allowed).toContain(await projectOutcome(value));
        }),
      );
    } finally {
      // Let the temp dir's removal enter it again.
      await chmod(locked, 0o700);
    }
  });
});
