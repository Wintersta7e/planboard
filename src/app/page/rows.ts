import { uid } from "../ids.js";
import type { Row, Sheet } from "../../types.js";
import { focusRow } from "./focus.js";
import { isSure } from "./ask.js";
import { mutate } from "./history.js";
import { isCollapsed, rowFamilyIds } from "./model.js";
import { currentSheet, state, storeSel } from "./state.js";

function toggleRow(sheet: Sheet, row: Row): void {
  const isCollapsing = !isCollapsed(row);
  const hidden = rowFamilyIds(sheet, [row.id]);
  hidden.delete(row.id);
  mutate(() => {
    if (isCollapsing) row.collapsed = true;
    else delete row.collapsed;
    // A collapsed selected child would be invisible but still affected by bulk actions.
    if (!isCollapsing || !state.selection) return;
    const next = new Set(state.selection);
    for (const id of hidden) next.delete(id);
    storeSel(next);
    state.selAnchor = undefined;
  });
}

function addSubRow(sheet: Sheet, parent: Row): void {
  const family = rowFamilyIds(sheet, [parent.id]);
  let after = sheet.rows.indexOf(parent);
  for (const [index, row] of sheet.rows.entries()) {
    if (family.has(row.id)) after = Math.max(after, index);
  }
  const made: Row = { id: uid(), parentId: parent.id };
  // A blank row cannot match an active filter. Reveal it before rendering so focus has a
  // visible target and the add action never looks like it failed.
  state.query = "";
  // The filter also shows rows inside a collapsed branch, so every level above opens too.
  const byId = new Map(sheet.rows.map((row) => [row.id, row]));
  const opened = new Set<Row>();
  let above: Row | undefined = parent;
  while (above && !opened.has(above)) {
    opened.add(above);
    above = above.parentId === undefined ? undefined : byId.get(above.parentId);
  }
  mutate(() => {
    for (const row of opened) delete row.collapsed;
    sheet.rows.splice(after + 1, 0, made);
  });
  focusRow(made.id);
}

async function deleteRows(sheet: Sheet, rowIds: readonly string[]): Promise<void> {
  const requested = new Set(rowIds.filter((id) => sheet.rows.some((row) => row.id === id)));
  if (requested.size === 0) return;
  const family = rowFamilyIds(sheet, requested);
  const nested = [...family].filter((id) => !requested.has(id)).length;
  if (nested > 0) {
    const subject = requested.size === 1 ? "this row" : `${String(requested.size)} selected rows`;
    const text = `Delete ${subject} and ${String(nested)} nested sub-row${nested === 1 ? "" : "s"}?`;
    if (!(await isSure({ text, title: "Delete rows", yes: "delete" }))) return;
  }
  mutate(() => {
    sheet.rows = sheet.rows.filter((row) => !family.has(row.id));
    if (state.selection) {
      const next = new Set(state.selection);
      for (const id of family) next.delete(id);
      storeSel(next);
    }
    state.selAnchor = undefined;
  });
}

function addRow(): void {
  const sheet = currentSheet();
  const made: Row = { id: uid() };
  state.query = "";
  // The palette offers this on the overview too, where no row shows
  state.dash = false;
  mutate(() => {
    sheet.rows.push(made);
  });
  focusRow(made.id);
}

export { addRow, addSubRow, deleteRows, toggleRow };
