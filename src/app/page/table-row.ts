import type { Row, Sheet } from "../../types.js";
import { cellNode } from "./cells.js";
import { actionButton, element, setLabel } from "./dom.js";
import { fieldKey } from "./focus.js";
import type { Caps, TreeRow } from "./model.js";
import { needle } from "./model.js";
import { addSubRow, deleteRows } from "./rows.js";
import { toggleSel } from "./selection.js";
import { isSelected } from "./state.js";

// The table a row is drawn into: its shape, the order its rows are shown in, and the number each
// row has in the sheet itself.
interface TableAt {
  readonly shape: Caps;
  readonly ids: readonly string[];
  readonly rowNumbers: ReadonlyMap<Row, number>;
}

function rowActions(sheet: Sheet, row: Row): HTMLTableCellElement {
  const add = actionButton({
    cls: "rowadd",
    run: () => {
      addSubRow(sheet, row);
    },
    text: "+",
    title: "add sub-row",
  });
  setLabel(add, "Add sub-row");
  const del = actionButton({
    cls: "rowdel",
    run: () => {
      void deleteRows(sheet, [row.id]);
    },
    text: "✕",
    title: "delete row",
  });
  setLabel(del, "Delete row");
  const td = element("td", "mid rowactions");
  td.dataset["field"] = fieldKey(row);
  td.append(add, del);
  return td;
}

function tableRow({ ids, rowNumbers, shape }: TableAt, tree: TreeRow): HTMLTableRowElement {
  const { pt, sheet } = shape;
  const { row } = tree;
  const isPicked = isSelected(row.id);
  const classes = [
    isPicked ? "picked" : "",
    tree.depth > 0 ? "subrow" : "",
    needle() && !tree.matched ? "tree-context" : "",
  ].filter(Boolean);
  const tr = element("tr", classes.join(" "));
  tr.dataset["rowId"] = row.id;
  const grip = element("td", "grip", isPicked ? "✓" : String(rowNumbers.get(row)));
  grip.title = "select row · shift-click for range";
  grip.addEventListener("click", (event) => {
    toggleSel(row.id, ids, event.shiftKey);
  });
  const cells = sheet.columns.map((column, index) =>
    cellNode({ column, isFirst: index === 0, isNaming: column === pt, row, sheet }, tree),
  );
  tr.append(grip, ...cells, rowActions(sheet, row));
  return tr;
}

export { tableRow };
