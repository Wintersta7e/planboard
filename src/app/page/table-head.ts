import type { CellType, Column, Sheet } from "../../types.js";
import { openCol } from "./columns.js";
import { actionButton, element } from "./dom.js";
import { isSet, needle } from "./model.js";
import { render } from "./redraw.js";
import { addRow } from "./rows.js";
import { state } from "./state.js";

const TYPEMARK: Readonly<Record<CellType, string>> = {
  check: "☑",
  number: "#",
  ref: "↗",
  select: "◈",
  text: "Aa",
};

// Asc -> desc -> off
function sortBy(col: Column): void {
  if (state.sort?.col !== col.id) state.sort = { col: col.id, dir: 1 };
  else if (state.sort.dir > 0) state.sort = { col: col.id, dir: -1 };
  else state.sort = undefined;
  render();
}

function headCell(col: Column): HTMLTableCellElement {
  const order = state.sort?.col === col.id ? state.sort : undefined;
  const th = element("th", order ? "sorted" : "");
  if (isSet(col.w)) th.style.minWidth = `${String(col.w)}px`;
  th.title = "click to sort";
  const label = element("span", "h", col.name);
  label.append(element("span", "mark", TYPEMARK[col.type] || ""));
  if (order) label.append(element("span", "dir", order.dir > 0 ? "▲" : "▼"));
  label.append(
    actionButton({
      cls: "pencil",
      run: (event) => {
        event.stopPropagation();
        openCol(col);
      },
      text: "✎",
      title: "edit column",
    }),
  );
  th.append(label);
  th.addEventListener("click", () => {
    sortBy(col);
  });
  return th;
}

// The columns that hold no cells: what they are for is said, not shown.
function gripHead(purpose: string): HTMLTableCellElement {
  const th = element("th", "grip");
  th.append(element("span", "unseen", purpose));
  return th;
}

function tableHead(sheet: Sheet): HTMLTableSectionElement {
  const hr = element("tr");
  hr.append(
    gripHead("select row"),
    ...sheet.columns.map((col) => headCell(col)),
    gripHead("row actions"),
  );
  const thead = element("thead");
  thead.append(hr);
  return thead;
}

// Head first, even with nothing under it. The columns are the whole point of a sheet that has no
// rows yet -- a fresh one, or a duplicate taken as a template -- and hiding them behind the
// placeholder reads as "the columns are gone".
function emptyTable(sheet: Sheet, panel: HTMLElement): void {
  const head = element("table");
  head.append(tableHead(sheet));
  const empty = element("div", "empty");
  empty.append(
    element("i", "", "∅"),
    element("p", "", needle() ? "nothing matches that filter" : "this sheet is empty"),
  );
  if (!needle())
    empty.append(actionButton({ cls: "primary", run: addRow, text: "+ add first row" }));
  panel.append(head, empty);
}

export { emptyTable, tableHead };
