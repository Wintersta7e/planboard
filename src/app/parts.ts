import type { CellType, Column, Sheet } from "../types.js";
import { uid } from "./ids.js";

// The sheets and columns a user adds. Their keys go into the board file in the order they are
// written here, which is the order a person reading that file wants: what it is, then the rest.

interface ColumnParts {
  readonly name: string;
  readonly type: CellType;
  readonly options: Column["options"];
  readonly ref: string | undefined;
}

const makeColumn = ({ name, options, ref, type }: ColumnParts): Column => ({
  id: uid(),
  name,
  type,
  options,
  ref,
  w: 150,
});

const makeSheet = (name: string, columns: readonly Column[]): Sheet => ({
  id: uid(),
  name,
  columns: [...columns],
  rows: [],
});

// What a sheet starts with when it copies no other.
const starterColumns = (): Column[] => [
  { id: uid(), name: "Item", type: "text", w: 240 },
  { id: uid(), name: "State", type: "select", w: 120, options: ["todo", "doing", "done"] },
];

export { makeColumn, makeSheet, starterColumns };
