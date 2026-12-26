import type { Cell } from "../links.js";
import { linkText } from "../links.js";
import type { CellType, Column, Row } from "../../types.js";
import { paint } from "./colours.js";
import { element, setLabel } from "./dom.js";
import { fieldKey } from "./focus.js";
import { mutate } from "./history.js";
import type { CellAt } from "./link-cell.js";
import { referenceCell } from "./link-cell.js";
import type { TreeRow } from "./model.js";
import { textOr } from "./model.js";
import { textCell } from "./text-cell.js";
import { treeCell } from "./tree-cell.js";

// Words a text column can hold for "not done" before it is retyped to check.
const UNTICKED = new Set(["", "0", "false", "no"]);
const isTicked = (value: Cell): boolean => !UNTICKED.has(linkText(value).trim().toLowerCase());

function checkInput(row: Row, column: Column): HTMLInputElement {
  const input = element("input");
  input.type = "checkbox";
  input.checked = isTicked(row[column.id]);
  input.addEventListener("change", () => {
    mutate(() => {
      row[column.id] = input.checked;
    });
  });
  return input;
}

function selectPicker(row: Row, column: Column): HTMLDivElement {
  const pill = element("span", "pill", textOr(row[column.id], "—"));
  pill.append(element("span", "caret", "▾"));
  paint(pill, row[column.id]);
  const choices = column.options ?? [];
  const select = element("select");
  select.append(new Option("—", ""), ...choices.map((option) => new Option(option, option)));
  select.value = String(row[column.id] ?? "");
  setLabel(select, column.name);
  select.addEventListener("change", () => {
    mutate(() => {
      row[column.id] = select.value;
    });
  });
  const wrap = element("div", "picker");
  wrap.append(pill, select);
  return wrap;
}

interface CellKind {
  readonly cls?: string;
  readonly draw: (at: CellAt) => HTMLElement;
}
const CELL_KINDS: Readonly<Record<CellType, CellKind>> = {
  check: { cls: "mid", draw: ({ column, row }) => checkInput(row, column) },
  number: { draw: textCell },
  ref: { draw: referenceCell },
  select: { cls: "pad", draw: ({ column, row }) => selectPicker(row, column) },
  text: { draw: textCell },
};

// The control that shows and changes one field of a row.
const cellEditor = (at: CellAt): HTMLElement => CELL_KINDS[at.column.type].draw(at);

function cellNode(at: CellAt, tree: TreeRow): HTMLTableCellElement {
  const { column, isNaming, row, sheet } = at;
  const { cls } = CELL_KINDS[column.type];
  const td = element("td", cls);
  td.dataset["colId"] = column.id;
  td.dataset["field"] = fieldKey(row, column);
  const node = cellEditor(at);
  td.append(isNaming ? treeCell(sheet, tree, node) : node);
  return td;
}

export { cellEditor, cellNode, isTicked };
