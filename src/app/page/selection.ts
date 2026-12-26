import type { Column, Sheet } from "../../types.js";
import { paint } from "./colours.js";
import { openCopy } from "./copy-rows.js";
import { actionButton, element } from "./dom.js";
import { mutate } from "./history.js";
import type { Caps } from "./model.js";
import { render } from "./redraw.js";
import { deleteRows } from "./rows.js";
import type { Selection } from "./state.js";
import { isSelected, present, state, storeSel } from "./state.js";

function toggleSel(rowId: string, ids: readonly string[], isShiftClick: boolean): void {
  const next = new Set(state.selection);
  // By id, because sorting moves the row. One that is no longer drawn starts no range.
  const anchor = ids.findIndex((id) => id === state.selAnchor);
  if (isShiftClick && anchor !== -1) {
    const index = ids.indexOf(rowId);
    const range = ids.slice(Math.min(anchor, index), Math.max(anchor, index) + 1);
    for (const id of range) next.add(id);
  } else {
    if (isSelected(rowId)) next.delete(rowId);
    else next.add(rowId);
    state.selAnchor = rowId;
  }
  storeSel(next);
  render();
}

function stateButtons(sheet: Sheet, sc: Column): HTMLDivElement {
  const states = element("div", "states");
  const options = sc.options ?? [];
  for (const option of options) {
    const button = actionButton({
      run: () => {
        mutate(() => {
          for (const row of sheet.rows) if (isSelected(row.id)) row[sc.id] = option;
        });
      },
      text: option,
    });
    paint(button, option);
    states.append(button);
  }
  return states;
}

function bulkBar({ sc, sheet }: Caps, selection: Selection): HTMLDivElement {
  const bar = element("div");
  bar.id = "bulk";
  bar.append(
    element("span", "count", `${String(selection.size)} selected`),
    element("span", "sep"),
  );
  if (sc) bar.append(element("span", "caps", "set state"), stateButtons(sheet, sc));
  bar.append(
    element("span", "grow"),
    actionButton({
      cls: "quiet",
      run: () => {
        openCopy(sheet);
      },
      text: "copy to…",
      title: "copy these rows into another sheet",
    }),
    actionButton({
      cls: "danger",
      run: () => {
        void deleteRows(sheet, [...present(state.selection)]);
      },
      text: "delete",
    }),
    actionButton({
      cls: "quiet",
      run: () => {
        state.selection = undefined;
        state.selAnchor = undefined;
        render();
      },
      text: "clear",
    }),
  );
  return bar;
}

export { bulkBar, toggleSel };
