import { uid } from "../ids.js";
import type { Column, Row, Sheet } from "../../types.js";
import { actionButton, clear, element, required } from "./dom.js";
import { mutate } from "./history.js";
import { isCollapsed } from "./model.js";
import { openSheet } from "./navigate.js";
import { isSelected, loadedBoard, present, state, storeSel } from "./state.js";

// ---- copy rows into another sheet ----

// Columns are paired by name, so a row can cross into a sheet that is not shaped like its
// own. Whatever finds no name over there is dropped, and the dialog says so before you commit.
const pairKey = (column: Column): string => column.name.trim().toLowerCase();

function colPairs(from: Sheet, to: Sheet): { pairs: [string, string][]; dropped: string[] } {
  const there = new Map(to.columns.map((column) => [pairKey(column), column.id]));
  const pairs: [string, string][] = [];
  const dropped: string[] = [];
  for (const column of from.columns) {
    const hit = there.get(pairKey(column));
    if (hit === undefined) dropped.push(column.name);
    else pairs.push([column.id, hit]);
    // Taken: a second column of this name has nowhere to go
    there.delete(pairKey(column));
  }
  return { dropped, pairs };
}

function copyRowsTo(sheet: Sheet, to: Sheet): void {
  const { pairs } = colPairs(sheet, to);
  const originals = sheet.rows.filter((row) => isSelected(row.id));
  const copiedIds = new Map(originals.map((row) => [row.id, uid()]));
  const made = originals.map((item) => {
    const row: Row = { id: present(copiedIds.get(item.id)) };
    for (const [from, into] of pairs) if (item[from] !== undefined) row[into] = item[from];
    // Only a parent that is copied too has a copy to point at.
    const parentCopy = item.parentId === undefined ? undefined : copiedIds.get(item.parentId);
    if (parentCopy !== undefined) row.parentId = parentCopy;
    if (isCollapsed(item) && originals.some((other) => other.parentId === item.id))
      row.collapsed = true;
    return row;
  });
  // Land on the copies with them still selected: seeing the rows arrive beats being told they
  // did. Undo takes the whole paste back in one step.
  openSheet(to.id);
  storeSel(new Set(made.map((row) => row.id)));
  mutate(() => {
    to.rows.push(...made);
  });
}

function copyTarget(sheet: Sheet, to: Sheet): HTMLButtonElement {
  const { pairs, dropped } = colPairs(sheet, to);
  const carried = pairs.length;
  let hint = `${String(carried)}/${String(sheet.columns.length)} columns · drops ${dropped.join(", ")}`;
  if (dropped.length === 0) hint = `all ${String(carried)} columns carry`;
  if (carried === 0) hint = "no column names match";
  const button = actionButton({
    run: () => {
      required("#copyDlg", HTMLDialogElement).close();
      copyRowsTo(sheet, to);
    },
  });
  button.append(element("span", "nm", to.name), element("span", "cols", hint));
  // Nothing to carry means nothing but blank rows would land there.
  button.disabled = carried === 0;
  return button;
}

function openCopy(sheet: Sheet): void {
  const count = present(state.selection).size;
  required("#copyTitle", HTMLElement).textContent =
    `Copy ${String(count)} row${count === 1 ? "" : "s"} to…`;
  const others = loadedBoard().sheets.filter((other) => other.id !== sheet.id);
  const list = clear(required("#copyList", HTMLElement));
  if (others.length === 0) {
    list.append(element("div", "none", "there is no other sheet to copy into"));
  }
  list.append(...others.map((to) => copyTarget(sheet, to)));
  required("#copyDlg", HTMLDialogElement).showModal();
}

required("#copyCancel", HTMLElement).addEventListener("click", () => {
  required("#copyDlg", HTMLDialogElement).close();
});

export { openCopy };
