import { describe, expect, it } from "vitest";

import { boardProblem, repairRowIds } from "../src/app/intake.js";
import type { GameplanFile, Row } from "../src/types.js";

const column = { id: "a", name: "A", type: "text" };

describe(boardProblem, () => {
  it.each([
    [[], "it has no list of sheets"],
    [{ sheets: {} }, "it has no list of sheets"],
    [{ sheets: ["x"] }, "it has no list of sheets"],
    [{ sheets: [] }, "it has no sheets"],
    [{ sheets: [{ columns: [], rows: [] }] }, "sheet 1 has no id"],
    [{ sheets: [{ id: "s", name: "S", rows: [] }] }, "sheet “S” has no list of columns"],
    [{ sheets: [{ columns: [{}], id: "s", rows: [] }] }, "sheet 1 has a column without an id"],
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

    const rows = JSON.parse(
      '[{"id":"a"},{"id":"a","parentId":"a"},{"n":1},{"id":""},{"id":null},{"id":7}]',
    ) as Row[];
    const board: GameplanFile = {
      project: "p",
      sheets: [
        { columns: [], id: "one", name: "One", rows },
        { columns: [], id: "two", name: "Two", rows: [{ id: "a" }] },
      ],
      version: 1,
    };
    repairRowIds(board);

    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect([rows[0]?.id, rows[1]?.parentId, rows[5]?.id]).toStrictEqual(["a", "a", 7]);
    expect(rows[2]?.id).toMatch(/^[\da-z]{7}$/);
    expect(board.sheets[1]?.rows).toStrictEqual([{ id: "a" }]);
  });
});
