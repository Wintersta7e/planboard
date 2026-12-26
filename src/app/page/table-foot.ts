import type { Sheet } from "../../types.js";
import { openCol } from "./columns.js";
import { actionButton, element } from "./dom.js";
import { addRow } from "./rows.js";
import { delSheet, dupSheet, renameSheet } from "./sheets.js";

function tableFoot(sheet: Sheet): HTMLDivElement {
  const foot = element("div", "foot");
  foot.append(
    actionButton({ run: addRow, text: "+ row" }),
    actionButton({
      run: () => {
        openCol();
      },
      text: "+ column",
    }),
    actionButton({
      run: () => {
        renameSheet(sheet);
      },
      text: "rename sheet",
    }),
    actionButton({
      run: () => {
        dupSheet(sheet);
      },
      text: "duplicate sheet",
      title: "a new sheet with these columns and no rows",
    }),
    actionButton({
      cls: "del",
      run: () => {
        void delSheet(sheet);
      },
      text: "delete sheet",
    }),
    element(
      "span",
      "hint",
      "row + adds a sub-row · click a row number to select · ⌘Z undo · ↑↓ move",
    ),
  );
  return foot;
}

export { tableFoot };
