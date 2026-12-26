import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { runBoardCommand } from "../src/board-commands.js";
import type { PlanboardFile, Row } from "../src/types.js";
import { BOARD_FILE, isWindows, temporaryDirectory } from "./helpers.js";
import { isRecord, isString, listOf, optional, parseChecked, shapeOf } from "./shapes.js";

const NAME = "Draw the map";

const hasRowFields = shapeOf<Pick<Row, "id" | "parentId">>({
  id: isString,
  parentId: optional(isString),
});

const isRow = (value: unknown): value is Row => isRecord(value) && hasRowFields(value);

const isSheet = shapeOf<{ rows: Row[] }>({ rows: listOf(isRow) });

const hasSheets = shapeOf<{ sheets: { rows: Row[] }[] }>({ sheets: listOf(isSheet) });

const makeBoard = (parent: Partial<Row> = {}): PlanboardFile => ({
  project: "demo",
  sheets: [
    {
      columns: [
        { id: "task", name: "Task", type: "text" },
        { id: "state", name: "State", options: ["backlog", "needs you", "done"], type: "select" },
        { id: "blocked", name: "Blocked by", ref: "tasks", type: "ref" },
        { id: "size", name: "Size", type: "number" },
        { id: "seen", name: "Seen", type: "check" },
        { id: "note", name: "Note", type: "text" },
      ],
      id: "tasks",
      name: "Tasks",
      rows: [
        { id: "t1", state: "done", task: NAME },
        { blocked: NAME, id: "t2", state: "backlog", task: "Place the towns", ...parent },
        { id: "t3", parentId: "t2", state: "backlog", task: "Name the towns" },
        { id: "t4", state: "backlog", task: "Test it" },
      ],
    },
    {
      columns: [
        { id: "about", name: "About", ref: "tasks", type: "ref" },
        { id: "gone", name: "Gone", ref: "nowhere", type: "ref" },
      ],
      id: "log",
      name: "Log",
      rows: [{ about: NAME, id: "l1" }],
    },
  ],
  version: 1,
});

interface OpenBoard {
  readonly filePath: string;
  readonly read: () => Promise<string>;
  readonly rows: () => Promise<Row[]>;
  readonly run: (name: string, ...words: readonly string[]) => Promise<string>;
  readonly runUnder: (under: string, name: string, ...words: readonly string[]) => Promise<string>;
}

const openBoard = async (board: unknown = makeBoard()): Promise<OpenBoard> => {
  const filePath = path.join(await temporaryDirectory(), BOARD_FILE);
  const registryPath = path.join(await temporaryDirectory(), "projects.json");
  const target = { filePath, registryPath };
  await writeFile(filePath, JSON.stringify(board));
  const read = async (): Promise<string> => readFile(filePath, "utf8");
  return {
    filePath,
    read,
    rows: async () => {
      const saved = parseChecked(await read(), hasSheets, "a board with sheets");
      return saved.sheets[0]?.rows ?? [];
    },
    run: async (name, ...words) => runBoardCommand(target, { name, words }),
    runUnder: async (under, name, ...words) => runBoardCommand(target, { name, under, words }),
  };
};

describe("list", () => {
  it("names the sheets", async () => {
    expect.hasAssertions();

    const { run } = await openBoard();

    await expect(run("list")).resolves.toBe("tasks  Tasks  rows: 4\nlog  Log  rows: 1\n");
  });

  it("says what each column takes and nests the rows", async () => {
    expect.hasAssertions();

    const { run } = await openBoard();

    await expect(run("list", "tasks")).resolves.toBe(
      [
        "columns: Task (text), State (backlog | needs you | done), Blocked by (a row of Tasks), Size (number), Seen (check), Note (text)",
        "t1  Draw the map",
        "    State=done",
        "t2  Place the towns",
        "    State=backlog  Blocked by=Draw the map",
        "  t3  Name the towns",
        "      State=backlog",
        "t4  Test it",
        "    State=backlog",
        "",
      ].join("\n"),
    );
    await expect(run("list", "LOG")).resolves.toBe(
      "columns: About (a row of Tasks), Gone (a row of a sheet that is gone)\nl1  Draw the map\n",
    );
  });

  it("keeps the rows every filter agrees on and marks what they are nested under", async () => {
    expect.hasAssertions();

    const { run } = await openBoard();
    const rowsOf = async (...filters: readonly string[]): Promise<string[]> => {
      const text = await run("list", "Tasks", ...filters);
      return text.split("\n").slice(1, -1);
    };

    await expect(rowsOf("state=DONE")).resolves.toStrictEqual([
      "t1  Draw the map",
      "    State=done",
    ]);
    await expect(rowsOf("Task=name the towns", "State!=done")).resolves.toStrictEqual([
      "(under t2  Place the towns)",
      "  t3  Name the towns",
      "      State=backlog",
    ]);
  });

  it.each([
    ["Blocked by=t1", "t2  Place the towns"],
    ["Blocked by=", "t1  Draw the map"],
    ["Seen=no", "t1  Draw the map"],
    ["Seen=yes", "no rows"],
  ])("reads the filter %s as the cell would hold it", async (filter, first) => {
    expect.hasAssertions();

    const { run } = await openBoard();
    const text = await run("list", "Tasks", filter);

    expect(text.split("\n", 2)[1]).toBe(first);
  });

  it("shows rows inside a collapsed branch and leaves the file alone", async () => {
    expect.hasAssertions();

    const { read, run } = await openBoard(makeBoard({ collapsed: true }));
    const before = await read();

    await expect(run("list", "tasks")).resolves.toContain("t3  Name the towns");
    await expect(read()).resolves.toBe(before);
  });
});

describe("add", () => {
  it("stores each kind of cell as the page would, and prints the new row", async () => {
    expect.hasAssertions();

    const { rows, run } = await openBoard();
    const report = await run(
      "add",
      "Tasks",
      "Task=Sell=buy",
      "State=Needs You",
      "blocked by=t1",
      "Size=-2.5",
      "Seen=yes",
      "Note=one\ntwo",
    );
    const saved = await rows();
    const made = saved.at(-1);

    expect(saved).toHaveLength(5);
    expect(made).toStrictEqual({
      blocked: NAME,
      id: made?.id,
      note: "one\ntwo",
      seen: true,
      size: -2.5,
      state: "needs you",
      task: "Sell=buy",
    });
    expect(report).toBe(
      `${String(made?.id)}  Sell=buy\n    State=needs you  Blocked by=Draw the map  Size=-2.5  Seen=true  Note="one\\ntwo"\n`,
    );
  });

  it.each([
    ["Size=12", "size", 12],
    ["Size= -0.25 ", "size", -0.25],
    ["Seen=TRUE", "seen", true],
    ["Seen=false", "seen", false],
    ["Seen= no ", "seen", false],
    ["note =  as typed ", "note", "  as typed "],
    ["blocked= place the TOWNS ", "blocked", "Place the towns"],
  ])("reads %j as the value it means", async (word, id, value) => {
    expect.hasAssertions();

    const { rows, run } = await openBoard();
    await run("add", "Tasks", "Task=New", word);
    const saved = await rows();

    expect(saved.at(-1)?.[id]).toBe(value);
  });

  it("nests a row after all that is under its parent already", async () => {
    expect.hasAssertions();

    const { rows, runUnder } = await openBoard();
    await runUnder("place the towns", "add", "Tasks", "Task=Paint the towns");
    const saved = await rows();

    expect(saved.map((row) => row["task"])).toStrictEqual([
      NAME,
      "Place the towns",
      "Name the towns",
      "Paint the towns",
      "Test it",
    ]);
    expect(saved[3]?.parentId).toBe("t2");
  });

  it("loses no row when many are added at once", async () => {
    expect.hasAssertions();

    const { rows, run } = await openBoard();
    const names = Array.from({ length: 8 }, (_, index) => `Task ${String(index)}`);
    await Promise.all(names.map(async (name) => run("add", "Tasks", `Task=${name}`)));
    const saved = await rows();

    expect(saved.slice(4).map((row) => row["task"])).toStrictEqual(
      expect.arrayContaining(names) as unknown,
    );
    expect(saved).toHaveLength(12);
  });
});

describe("set", () => {
  it("changes the cells named, empties one, and keeps the rest", async () => {
    expect.hasAssertions();

    const { rows, run } = await openBoard();

    await expect(run("set", "Tasks", "t2", "State=done", "Blocked by=")).resolves.toBe(
      "t2  Place the towns\n    State=done\n",
    );
    await expect(rows()).resolves.toContainEqual({
      id: "t2",
      state: "done",
      task: "Place the towns",
    });
  });

  it("takes the links along with a new name, in every sheet", async () => {
    expect.hasAssertions();

    const { read, run } = await openBoard();
    await run("set", "Tasks", NAME, "Task=Ink the map");
    const text = await read();

    expect(text).not.toContain(NAME);
    expect(text.split("Ink the map")).toHaveLength(4);
  });

  it("leaves the links another row of the old name may own, and says so", async () => {
    expect.hasAssertions();

    const { rows, run } = await openBoard();
    await run("add", "Tasks", "Task=Draw the map");

    await expect(run("set", "Tasks", "t1", "Task=Ink the map")).resolves.toBe(
      `t1  Ink the map\n    State=done\nlinks left at "${NAME}", as another row has that name: 2\n`,
    );

    const saved = await rows();

    expect(saved[1]?.["blocked"]).toBe(NAME);
  });
});

describe("a command that cannot be carried out", () => {
  it.each([
    [["list", "nope"], 'no sheet "nope"; the sheets are: Tasks, Log'],
    [["list", "Tasks", "State"], '"State" is not Column=value'],
    [["list", "Tasks", "=done"], '"=done" is not Column=value'],
    [
      ["list", "Tasks", "Mood=good"],
      'no column "Mood" in Tasks; the columns are: Task, State, Blocked by, Size, Seen, Note',
    ],
    [["add"], 'no sheet ""; the sheets are: Tasks, Log'],
    [["add", "Tasks", "State=done"], 'a new row needs a name: "Task=..."'],
    [["add", "Tasks", "Task= "], "Task names the row and cannot be empty"],
    [["set", "Tasks", "t1"], "nothing to set; give at least one Column=value"],
    [["set", "Tasks", "t1", "Task="], "Task names the row and cannot be empty"],
    [["set", "Tasks", "t1", "State!=done"], "!= only filters a list"],
    [
      ["set", "Tasks", "t1", "State=finished"],
      'State cannot be "finished"; it takes one of: backlog, needs you, done',
    ],
    [["set", "Tasks", "t1", "Size=0x1f"], 'Size cannot be "0x1f"; it takes a number'],
    [["set", "Tasks", "t1", "Size=a12"], 'Size cannot be "a12"; it takes a number'],
    [["set", "Tasks", "t1", "Size=12px"], 'Size cannot be "12px"; it takes a number'],
    [["set", "Tasks", "t1", "Seen=maybe"], 'Seen cannot be "maybe"; it takes true or false'],
    [
      ["set", "Tasks", "t1", "Blocked by=t9"],
      'no row "t9" in Tasks; name it by its id or its full name',
    ],
    [["set", "Log", "l1", "Gone=x"], "Gone has no sheet to link to"],
    [["set", "Tasks", "map", "State=done"], 'no row "map" in Tasks; name it by its id or its full'],
  ])("%j says why and writes nothing", async ([name = "", ...words], message) => {
    expect.hasAssertions();

    const { read, run } = await openBoard();
    const before = await read();

    await expect(run(name, ...words)).rejects.toThrow(message);
    await expect(read()).resolves.toBe(before);
  });

  it("asks for an id when two rows share the name", async () => {
    expect.hasAssertions();

    const board = makeBoard();
    board.sheets[0]?.rows.push({ id: "t5", task: "test IT" });
    const { run } = await openBoard(board);

    await expect(run("set", "Tasks", "Test it", "State=done")).rejects.toThrow(
      'more than one row in Tasks is called "Test it"; use an id: t4, t5',
    );
    await expect(run("set", "Tasks", "t5", "State=done")).resolves.toContain("State=done");
  });

  it("takes --under only for a new row", async () => {
    expect.hasAssertions();

    const { runUnder } = await openBoard();

    await expect(runUnder("t2", "set", "Tasks", "t1", "State=done")).rejects.toThrow(
      "--under goes with add",
    );
  });

  it("does not create a board, and reports one it cannot read", async () => {
    expect.hasAssertions();

    const missing = path.join(await temporaryDirectory(), BOARD_FILE);
    const broken = await openBoard({ sheets: [] });
    const bare = await openBoard({ sheets: [{ columns: [], id: "x", name: "Bare", rows: [] }] });
    const list = { name: "list", words: [] };

    const nowhere = { filePath: missing, registryPath: `${missing}.lists` };

    await expect(runBoardCommand(nowhere, list)).rejects.toThrow(`no board at ${missing}; name`);
    await expect(readFile(missing)).rejects.toThrow("ENOENT");
    await expect(broken.run("list")).rejects.toThrow("board file is not valid: it has no sheets");
    await expect(bare.run("add", "Bare")).rejects.toThrow("Bare has no columns");
  });

  it("copes with columns a hand-written board left unfinished", async () => {
    expect.hasAssertions();

    const columns = [
      { id: "size", name: "Size", type: "number" },
      { id: "mood", name: "Mood", type: "select" },
      { id: "link", name: "Link", type: "ref" },
    ];
    const rows = [{ id: "a" }, { id: "b", size: 7 }];
    const { run } = await openBoard({ sheets: [{ columns, id: "x", name: "X", rows }] });

    await expect(run("list", "x")).resolves.toBe(
      "columns: Size (number), Mood (), Link (a row of a sheet that is gone)\na  \nb  \n    Size=7\n",
    );
    await expect(run("set", "x", "a", "Mood=good")).rejects.toThrow('Mood cannot be "good"');
    await expect(run("set", "x", "a", "Link=b")).rejects.toThrow("Link has no sheet to link to");
  });

  it("lists a column whose choices are null", async () => {
    expect.hasAssertions();

    const column = '{"id":"s","name":"Mood","type":"select","options":null}';
    const { run } = await openBoard(
      JSON.parse(`{"sheets":[{"id":"x","name":"X","columns":[${column}],"rows":[]}]}`),
    );

    await expect(run("list", "x")).resolves.toContain("columns: Mood ()");
  });

  it.runIf(!isWindows)("reports a save the folder refuses, once", async () => {
    expect.hasAssertions();

    const { filePath, read, run } = await openBoard();
    const before = await read();
    await chmod(path.dirname(filePath), 0o555);
    onTestFinished(async () => {
      await chmod(path.dirname(filePath), 0o755);
    });

    await expect(run("set", "Tasks", "t1", "Note=x")).rejects.toThrow("could not save the board");
    await expect(read()).resolves.toBe(before);
  });

  it("prints no control character a board brings along", async () => {
    expect.hasAssertions();

    const escapeKey = "\u{1B}";
    const sequence = "\u{9B}";
    const erase = "\u{7F}";
    const bad = `${escapeKey}[2J${sequence}1m${erase}\nx`;
    const columns = [
      { id: "a", name: `A${bad}`, type: "text" },
      { id: "b", name: "B", options: [bad], type: "select" },
    ];
    const rows = [{ a: bad, b: bad, id: `r${bad}` }];
    const { run } = await openBoard({ sheets: [{ columns, id: `s${bad}`, name: "S", rows }] });
    const broken = await openBoard({ sheets: [{ id: "x", name: bad }] });
    const attempts = await Promise.allSettled([
      run("list"),
      run("list", "S"),
      run("list", "nope"),
      run("list", "S", "nope=1"),
      run("set", "S", `r${bad}`, "B=nope"),
      broken.run("list"),
    ]);
    const printed = attempts.map((attempt) =>
      attempt.status === "fulfilled" ? attempt.value : String(attempt.reason),
    );

    expect(printed.map((text) => text.replaceAll("\n", ""))).not.toContainEqual(
      expect.stringMatching(/\p{Cc}/v),
    );
    expect(printed.map((text) => text.trimEnd().split("\n").length)).toStrictEqual([
      1, 3, 1, 1, 1, 1,
    ]);
  });

  it("passes on a file that is no board at all", async () => {
    expect.hasAssertions();

    const { run } = await openBoard("text");

    await expect(run("list")).rejects.toThrow("board file is not valid");
  });
});
