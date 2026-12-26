import { toggleOverview, toggleTheme } from "./chrome.js";
import { openCol } from "./columns.js";
import { required } from "./dom.js";
import type { PaletteItem } from "./jumps.js";
import { rowHits, sheetCommands, viewCommands } from "./jumps.js";
import { caps } from "./model.js";
import { addRow } from "./rows.js";
import { addSheet, dupSheet, renameSheet } from "./sheets.js";
import { currentSheet, state } from "./state.js";

function palItems(): PaletteItem[] {
  const typed = required("#palQ", HTMLInputElement).value.trim();
  const query = typed.toLowerCase();
  const sheet = currentSheet();
  const shape = caps();
  const cmds: PaletteItem[] = [
    { hint: "enter", icon: "+", label: "New row", run: addRow },
    {
      hint: "",
      icon: "▤",
      label: "New column",
      run: () => {
        openCol();
      },
    },
    { hint: "", icon: "⊞", label: "New sheet", run: addSheet },
    {
      hint: "",
      icon: "✎",
      label: "Rename sheet",
      run: () => {
        renameSheet(sheet);
      },
    },
    {
      hint: "columns",
      icon: "⧉",
      label: "Duplicate sheet",
      run: () => {
        dupSheet(sheet);
      },
    },
    { hint: "", icon: "◐", label: "Toggle theme", run: toggleTheme },
    {
      hint: "",
      icon: "◧",
      label: state.dash ? "Close overview" : "Open overview",
      run: () => {
        void toggleOverview();
      },
    },
    ...viewCommands(shape),
    ...sheetCommands(),
  ];

  const items = cmds.filter((item) => !query || item.label.toLowerCase().includes(query));
  if (query) items.push(...rowHits(sheet, query, typed));
  return items;
}

export { palItems };
