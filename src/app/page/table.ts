import type { VisibleTreeRow } from "../tree.js";
import { flattenTreeRows } from "../tree.js";
import type { Row, Sheet } from "../../types.js";
import { isTicked } from "./cells.js";
import { element } from "./dom.js";
import type { Caps } from "./model.js";
import { isValue, needle, visible } from "./model.js";
import { bulkBar } from "./selection.js";
import { state, storeSel } from "./state.js";
import { tableFoot } from "./table-foot.js";
import { emptyTable, tableHead } from "./table-head.js";
import { tableRow } from "./table-row.js";

function sortRows(sheet: Sheet, rows: readonly Row[]): Row[] {
  const order = state.sort;
  if (!order) return [...rows];
  const col = sheet.columns.find((column) => column.id === order.col);
  if (!col) return [...rows];
  const options = col.options ?? [];
  const numberKey = (row: Row): number => {
    const value = row[col.id];
    if (col.type === "check") return isTicked(value) ? 1 : 0;
    if (col.type === "select") {
      const index = options.findIndex((option) => isValue(value, option));
      // A value the options no longer list goes last.
      return index === -1 ? options.length : index;
    }
    return Number(value) || 0;
  };
  const textKey = (row: Row): string => String(row[col.id] ?? "").toLowerCase();
  const compare = <T extends number | string>(left: T, right: T): number => {
    if (left < right) return -order.dir;
    if (left > right) return order.dir;
    return 0;
  };
  const isNumeric = col.type === "check" || col.type === "select" || col.type === "number";
  const byNumber = (left: Row, right: Row): number => compare(numberKey(left), numberKey(right));
  const byText = (left: Row, right: Row): number => compare(textKey(left), textKey(right));

  return rows.toSorted(isNumeric ? byNumber : byText);
}

// Filtering exposes a matching child even when its parent is collapsed, and carries its
// ancestors along as context. Sorting is applied among siblings instead of flattening the
// tree, so a child never drifts away from its parent.
function tableRows(sheet: Sheet): VisibleTreeRow<Row>[] {
  const isFiltering = Boolean(needle());
  return flattenTreeRows({
    filtering: isFiltering,
    matches: visible(sheet),
    rows: sheet.rows,
    sortRows: (rows) => sortRows(sheet, rows),
  });
}

// A selected row the filter hides would still take bulk actions it is not shown under.
function dropHiddenFromSelection(shownIds: readonly string[]): void {
  const { selection } = state;
  if (!selection) return;
  const kept = new Set(shownIds.filter((id) => selection.has(id)));
  if (kept.size === selection.size) return;
  storeSel(kept);
  state.selAnchor = undefined;
}

function renderTable(shape: Caps, main: HTMLElement): void {
  const { sheet } = shape;
  const rows = tableRows(sheet);
  const ids = rows.map(({ row }) => row.id);
  dropHiddenFromSelection(ids);
  if (state.selection) main.append(bulkBar(shape, state.selection));

  const panel = element("div", "panel");
  if (rows.length === 0) emptyTable(sheet, panel);
  else {
    const rowNumbers = new Map(sheet.rows.map((row, index) => [row, index + 1]));
    const tbody = element("tbody");
    for (const tree of rows) tbody.append(tableRow({ ids, rowNumbers, shape }, tree));
    const table = element("table");
    table.append(tableHead(sheet), tbody);
    panel.append(table);
  }
  main.append(panel, tableFoot(sheet));
}

export { renderTable };
