import { describe, expect, it } from "vitest";

import { boardProblem, repairRowIds } from "../src/app/intake.js";
import type { PlanboardFile, Row } from "../src/types.js";
import { isRecord, listOf, parseChecked } from "./shapes.js";

const column = { id: "a", name: "A", type: "text" };

// What the repair is given: the type promises each row an id, and a file may still lack it.
const isRowList = listOf((value): value is Row => isRecord(value));

const isUnrepairedBoard = (value: unknown): value is PlanboardFile =>
  isRecord(value) &&
  Array.isArray(value["sheets"]) &&
  value["sheets"].every((sheet) => isRecord(sheet) && isRowList(sheet["rows"]));

const repairedIds = (): string[] => {
  const text = '{"sheets":[{"rows":[{},{"id":"row-1"},{"id":"row-2"},{}]}]}';
  const board = parseChecked(text, isUnrepairedBoard, "a board");
  repairRowIds(board);
  return board.sheets[0]?.rows.map((row) => row.id) ?? [];
};

describe(boardProblem, () => {
  it.each([
    [[], "it has no list of sheets"],
    [{ sheets: {} }, "it has no list of sheets"],
    [{ sheets: ["x"] }, "it has no list of sheets"],
    [{ sheets: [] }, "it has no sheets"],
    [{ sheets: [{ columns: [], rows: [] }] }, "sheet 1 has no id"],
    [{ sheets: [{ id: "s", name: "S", rows: [] }] }, "sheet “S” has no list of columns"],
    [{ sheets: [{ columns: [{}], id: "s", rows: [] }] }, "sheet 1 has a column without an id"],
    [
      { sheets: [{ columns: [{ ...column, options: "done" }], id: "s", rows: [] }] },
      "sheet 1 has a column whose options are not a list",
    ],
    [{ sheets: [{ columns: [column], id: "s" }] }, "sheet 1 has no list of rows"],
    [{ sheets: [{ columns: [], id: "s", rows: [undefined] }] }, "sheet 1 has no list of rows"],
  ])("names what %j lacks", (data, problem) => {
    expect.hasAssertions();
    expect(boardProblem(data)).toBe(problem);
  });

  it("finds the problem of a later sheet", () => {
    expect.hasAssertions();

    const sound = { columns: [column], id: "s", rows: [{ id: "r" }] };

    expect(boardProblem({ sheets: [sound] })).toBeUndefined();
    expect(boardProblem({ sheets: [sound, { ...sound, name: "Two", rows: 3 }] })).toBe(
      "sheet “Two” has no list of rows",
    );
  });
});

describe(repairRowIds, () => {
  it("gives each row without an id of its own one, and leaves the others alone", () => {
    expect.hasAssertions();

    const text = '[{"id":"a"},{"id":"a","parentId":"a"},{"n":1},{"id":""},{"id":null},{"id":7}]';
    const rows = parseChecked(text, isRowList, "a list of rows");
    const board: PlanboardFile = {
      project: "p",
      sheets: [
        { columns: [], id: "one", name: "One", rows },
        { columns: [], id: "two", name: "Two", rows: [{ id: "a" }] },
      ],
      version: 1,
    };
    repairRowIds(board);

    const distinct = new Set(rows.map((row) => row.id));

    expect(distinct.size).toBe(rows.length);
    expect([rows[0]?.id, rows[1]?.parentId, rows[5]?.id]).toStrictEqual(["a", "a", 7]);
    expect([rows[2]?.id, rows[4]?.id]).toStrictEqual(["row-3", "row-5"]);
    expect(board.sheets[1]?.rows).toStrictEqual([{ id: "a" }]);
  });

  it("gives a row the same id each time, and never one that a later row has", () => {
    expect.hasAssertions();

    expect(repairedIds()).toStrictEqual(["row-3", "row-1", "row-2", "row-4"]);
    expect(repairedIds()).toStrictEqual(repairedIds());
  });
});
