import { describe, expect, it } from "vitest";

import { defaultTemplate } from "../src/template.js";

const CELL_TYPES = new Set(["check", "number", "ref", "select", "text"]);

describe(defaultTemplate, () => {
  const board = defaultTemplate("Rpg Project");
  const columns = board.sheets.flatMap((sheet) => sheet.columns);

  it("keeps the prototype's game-planning sheets in order", () => {
    expect.hasAssertions();

    expect(board.version).toBe(1);
    expect(board.project).toBe("Rpg Project");
    expect(board.sheets.map((sheet) => sheet.id)).toStrictEqual([
      "features",
      "characters",
      "interactions",
      "guards",
      "schedules",
      "bugs",
    ]);
  });

  it("starts every sheet without rows but with columns", () => {
    expect.hasAssertions();

    expect(board.sheets.filter((sheet) => sheet.rows.length > 0)).toStrictEqual([]);
    expect(board.sheets.filter((sheet) => sheet.columns.length === 0)).toStrictEqual([]);
  });

  it("names and types every column", () => {
    expect.hasAssertions();

    expect(columns.filter((column) => column.id === "" || column.name === "")).toStrictEqual([]);
    expect(columns.filter((column) => !CELL_TYPES.has(column.type))).toStrictEqual([]);
  });

  it("gives every select column its options", () => {
    expect.hasAssertions();

    const selects = columns.filter((column) => column.type === "select");

    expect(selects.length).toBeGreaterThan(0);
    expect(selects.filter((column) => (column.options?.length ?? 0) === 0)).toStrictEqual([]);
  });

  it("points every ref column at a sheet of the same board", () => {
    expect.hasAssertions();

    const sheetIds = new Set(board.sheets.map((sheet) => sheet.id));
    const references = columns.filter((column) => column.type === "ref");

    expect(references.length).toBeGreaterThan(0);
    expect(references.filter((column) => !sheetIds.has(column.ref ?? ""))).toStrictEqual([]);
  });
});
