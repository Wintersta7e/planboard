import { describe, expect, it } from "vitest";

import { defaultTemplate } from "../src/template.js";

describe("default template", () => {
  it("keeps the prototype's game-planning sheets and typed columns", () => {
    const board = defaultTemplate("Rpg Project");

    expect(board.version).toBe(1);
    expect(board.project).toBe("Rpg Project");
    expect(board.sheets.map((sheet) => sheet.id)).toEqual([
      "features",
      "characters",
      "interactions",
      "guards",
      "schedules",
      "bugs",
    ]);

    const sheetIds = new Set(board.sheets.map((sheet) => sheet.id));
    for (const sheet of board.sheets) {
      expect(sheet.rows).toEqual([]);
      expect(sheet.columns.length).toBeGreaterThan(0);
      for (const column of sheet.columns) {
        expect(column.id).toBeTruthy();
        expect(column.name).toBeTruthy();
        expect(["check", "number", "ref", "select", "text"]).toContain(column.type);
        if (column.type === "select") {
          expect(column.options).toBeDefined();
          expect(column.options?.length).toBeGreaterThan(0);
        }
        if (column.type === "ref") {
          expect(column.ref).toBeDefined();
          expect(sheetIds.has(column.ref ?? "")).toBe(true);
        }
      }
    }
  });
});
