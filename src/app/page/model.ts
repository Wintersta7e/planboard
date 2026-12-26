import type { Cell } from "../links.js";
import { linksTo, linkText, primaryText } from "../links.js";
import { canBeDone, isDone, stateCol } from "../states.js";
import type { VisibleTreeRow } from "../tree.js";
import { collectRowFamilyIds } from "../tree.js";
import type { Column, Row, Sheet } from "../../types.js";
import { currentSheet, loadedBoard, present, state } from "./state.js";
import type { ViewId } from "./state.js";

type CapKey = "day" | "relations" | "graph";
type TreeRow = Readonly<VisibleTreeRow<Row>>;

interface Caps {
  readonly sheet: Sheet;
  readonly pt: Column | undefined;
  readonly sc: Column | undefined;
  readonly selCols: readonly Column[];
  readonly dayCol: Column | undefined;
  readonly slotCols: readonly Column[];
  readonly selfRef: Column | undefined;
  readonly day: boolean;
  readonly relations: boolean;
  readonly graph: boolean;
}

interface Backlinks {
  readonly count: number;
  readonly sheetId: string | undefined;
  readonly title: string;
}
// `||` on purpose: an unset cell, "", 0 and false all take the fallback, where `??` would let ""
// and 0 through.
const or = <T extends Cell, F extends Cell>(value: T, fallback: F): NonNullable<T> | F =>
  isSet(value) ? (value ?? fallback) : fallback;
// Whether a cell holds anything: the same unset, "", 0 and false count as nothing.
const isSet: (value: Cell) => boolean = Boolean;
const textOr = (value: Cell, fallback: string): string => String(or(value, fallback));
const referenceValues = (targetId: string | undefined): string[] => {
  const sheet = loadedBoard().sheets.find((source) => source.id === targetId);
  if (!sheet) return [];
  const primary = primaryText(sheet);
  // A sheet whose every column was deleted leaves nothing to link to.
  const names = primary ? sheet.rows.map((row) => linkText(row[primary.id])) : [];
  return [...new Set(names.filter((name) => name !== ""))];
};
// A select's options are text, but its cells can hold numbers: from a script, or from before the
// column became a select.
const isValue = (value: Cell, option: string): boolean => linkText(value) === option;
// Q holds what the user typed, case and all -- it is shown back in the filter box, and
// jumping through a link seeds it with the target's real name. Matching lowercases here.
const needle = (): string => state.query.trim().toLowerCase();
const visible = (sheet: Sheet): Row[] => {
  const wanted = needle();
  return wanted
    ? sheet.rows.filter((row) =>
        // A check cell shows a box, not the word true or false it holds.
        sheet.columns.some(
          (column) =>
            column.type !== "check" &&
            String(row[column.id] ?? "")
              .toLowerCase()
              .includes(wanted),
        ),
      )
    : sheet.rows;
};

// Every row, in any sheet, whose ref column points at this value in this sheet.
const backlinksFor = (sheet: Sheet, value: Cell): Backlinks => {
  const linking = linksTo(loadedBoard().sheets, sheet, value);
  const names = linking.map(({ count, other }) => `${other.name} (${String(count)})`);
  return {
    count: linking.reduce((total, { count }) => total + count, 0),
    sheetId: linking.at(0)?.other.id,
    title: `referenced by · ${names.join(", ")}`,
  };
};

// Which views this sheet's shape can support.
const MIN_SLOTS = 3;
const MIN_SELECTS = 3;
const caps = (): Caps => {
  const sheet = currentSheet();
  const pt = primaryText(sheet);
  const selCols = sheet.columns.filter((column) => column.type === "select");
  const dayCol = sheet.columns.find(
    (column) =>
      column.type === "select" &&
      (/(?:^|\s)day(?:$|\s)/iv.test(column.name) ||
        (column.options ?? []).some((option) => /week(?:day|end)/iv.test(option))),
  );
  const slotCols = sheet.columns.filter((column) => column.type === "text" && column !== pt);
  return {
    day: Boolean(dayCol) && slotCols.length >= MIN_SLOTS,
    dayCol,
    graph: sheet.columns.some((column) => column.type === "ref" && column.ref === sheet.id),
    pt,
    relations: selCols.length >= MIN_SELECTS,
    sc: stateCol(sheet),
    selCols,
    selfRef: sheet.columns.find((column) => column.type === "ref" && column.ref === sheet.id),
    sheet,
    slotCols,
  };
};

type View =
  | { readonly id: ViewId; readonly label: string; readonly always: true }
  | { readonly id: ViewId; readonly label: string; readonly always?: never; readonly cap: CapKey };
const VIEWS: readonly View[] = [
  { always: true, id: "table", label: "☰ table" },
  { always: true, id: "board", label: "▦ board" },
  { cap: "day", id: "day", label: "◷ day" },
  { cap: "relations", id: "cast", label: "⬡ relations" },
  { cap: "graph", id: "graph", label: "⋔ graph" },
];
const isOffered = (view: View, shape: Caps): boolean => view.always === true || shape[view.cap];

const PERCENT = 100;
// Rounded, but never up to 100 while something is missing.
const percentOf = (part: number, whole: number): number =>
  Math.min(Math.round((part / whole) * PERCENT), part < whole ? PERCENT - 1 : PERCENT);

const rowFamilyIds = (sheet: Sheet, rootIds: Iterable<string>): Set<string> =>
  collectRowFamilyIds(sheet.rows, rootIds);

const isCollapsed = (row: Row): boolean => Boolean(row.collapsed);

// The state of the row that holds this one up through a link, "?" when it has none; undefined when
// nothing does. A done row waits for nothing, nor does a link to a sheet whose rows are never done.
// The one rule behind the health dot and the overview's "blocked" list.
function blockerState(sheet: Sheet, row: Row, column: Column): Cell {
  const target = loadedBoard().sheets.find((other) => other.id === column.ref);
  const value = row[column.id];
  const sc = stateCol(sheet);
  const tsc = target && stateCol(target);
  if (!target || !tsc || !isSet(value) || !canBeDone(tsc)) return undefined;
  if (sc && isDone(row[sc.id])) return undefined;
  const tp = present(primaryText(target));
  const blocker = target.rows.find((other) => linkText(other[tp.id]) === linkText(value));
  return !blocker || isDone(blocker[tsc.id]) ? undefined : or(blocker[tsc.id], "?");
}

export {
  PERCENT,
  VIEWS,
  backlinksFor,
  blockerState,
  caps,
  isCollapsed,
  isOffered,
  isSet,
  isValue,
  needle,
  or,
  percentOf,
  referenceValues,
  rowFamilyIds,
  textOr,
  visible,
};
export type { Caps, TreeRow };
