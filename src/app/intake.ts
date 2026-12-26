import type { PlanboardFile } from "../types.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRecordList = (value: unknown): value is Record<string, unknown>[] =>
  Array.isArray(value) && value.every((item) => isRecord(item));

const sheetProblem = (
  sheet: Readonly<Record<string, unknown>>,
  index: number,
): string | undefined => {
  const name =
    typeof sheet["name"] === "string" ? `sheet “${sheet["name"]}”` : `sheet ${String(index + 1)}`;
  if (typeof sheet["id"] !== "string") return `${name} has no id`;
  if (!isRecordList(sheet["columns"])) return `${name} has no list of columns`;
  if (sheet["columns"].some((column) => typeof column["id"] !== "string")) {
    return `${name} has a column without an id`;
  }
  if (sheet["columns"].some((column) => !Array.isArray(column["options"] ?? []))) {
    return `${name} has a column whose options are not a list`;
  }

  return isRecordList(sheet["rows"]) ? undefined : `${name} has no list of rows`;
};

/**
Why this parsed file cannot be shown, or undefined when it can. The file is also written by hand
and by scripts, and the server checks only that it holds sheets. A board drawn halfway leaves the
page tied to the one before it, so it is judged before it is taken in.
*/
const boardProblem = (data: unknown): string | undefined => {
  const sheets = isRecord(data) ? data["sheets"] : undefined;
  if (!isRecordList(sheets)) return "it has no list of sheets";
  if (sheets.length === 0) return "it has no sheets";
  return sheets
    .map((sheet, index) => sheetProblem(sheet, index))
    .find((problem) => problem !== undefined);
};

// The id for a row by its place in the sheet, or the next one free.
const freeId = (taken: ReadonlySet<unknown>, first: number): string => {
  let place = first;
  while (taken.has(`row-${String(place)}`)) place += 1;
  return `row-${String(place)}`;
};

/**
Gives every row whose id is missing, or already used in its sheet, one of its own. Rows are found,
drawn and deleted by id, so two sharing one would show as one and be deleted together. The first
holder keeps the id: its sub-rows name it. The new id goes by the row's place, not by chance, so a
page that reads the file again finds the row it had.
*/
const repairRowIds = (board: PlanboardFile): void => {
  for (const { rows } of board.sheets) {
    const taken = new Set<unknown>(rows.map((row) => row.id));
    const used = new Set<unknown>();
    for (const [index, row] of rows.entries()) {
      const id: unknown = row.id;
      if ((id ?? "") === "" || used.has(id)) {
        row.id = freeId(taken, index + 1);
        taken.add(row.id);
      }
      used.add(row.id);
    }
  }
};

export { boardProblem, repairRowIds };
