import type { Column, Row, Sheet } from "../types.js";

type Cell = Row[string];

const DONE = new Set(["done", "live", "fixed", "playable", "wired"]);
const NEEDS_USER = "needs you";

// A file written by hand can hold an object in a cell, and not every object can be made a text.
const wordOf = (value: Cell): string =>
  value === undefined || typeof value === "object" ? "" : String(value).toLowerCase();

const isDone = (value: Cell): boolean => DONE.has(wordOf(value));

/**
Whether a sheet with this state column has rows that can be done at all.
*/
const canBeDone = (sc: Column | undefined): boolean =>
  (sc?.options ?? []).some((option) => isDone(option));

/**
The column that holds the state of a sheet's rows.
*/
const stateCol = (sheet: Sheet): Column | undefined => {
  const selects = sheet.columns.filter((column) => column.type === "select");
  return (
    selects.find((column) => /state/iv.test(column.name)) ??
    selects.find((column) => /status/iv.test(column.name)) ??
    selects.find((column) => /art|day|severity/iv.test(column.name)) ??
    selects[0]
  );
};

/**
What is left to do on a board: the rows that can be done and are not, and those among all rows
that wait for the user.
*/
const openWork = (sheets: readonly Sheet[]): { needsYou: number; open: number } => {
  let needsYou = 0;
  let open = 0;
  for (const sheet of sheets) {
    const sc = stateCol(sheet);
    if (!sc) continue;
    const states = sheet.rows.map((row) => row[sc.id]);
    needsYou += states.filter((state) => wordOf(state) === NEEDS_USER).length;
    if (canBeDone(sc)) open += states.filter((state) => !isDone(state)).length;
  }
  return { needsYou, open };
};

export { canBeDone, isDone, NEEDS_USER, openWork, stateCol };
