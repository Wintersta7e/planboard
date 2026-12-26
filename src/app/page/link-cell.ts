import type { Cell } from "../links.js";
import { linkText, settleRename } from "../links.js";
import type { Column, Row, Sheet } from "../../types.js";
import { swatch } from "./colours.js";
import { actionButton, element, setLabel } from "./dom.js";
import { mutate } from "./history.js";
import { blockerState, isSet, or, referenceValues, textOr } from "./model.js";
import { jumpTo } from "./navigate.js";
import { noteLinksLeft } from "./saving.js";
import { loadedBoard } from "./state.js";

// One cell of the table. The first column has a placeholder; the naming one carries the tree, the
// backlinks and the renames.
interface CellAt {
  readonly sheet: Sheet;
  readonly row: Row;
  readonly column: Column;
  readonly isFirst: boolean;
  readonly isNaming: boolean;
}

// What a link cell shows: the name it holds, the sheet that name is looked up in, and whether it
// leads nowhere or to a row that is not done.
interface Link {
  readonly column: Column;
  readonly value: string | number | boolean;
  readonly target: Sheet | undefined;
  readonly names: readonly string[];
  readonly isDangling: boolean;
  readonly warnState: Cell;
}

function linkIn({ column, row, sheet }: CellAt): Link {
  const value = or(row[column.id], "");
  const names = referenceValues(column.ref);
  const target = loadedBoard().sheets.find((other) => other.id === column.ref);
  const isDangling = isSet(value) && !names.includes(linkText(value));
  const warnState = isDangling ? undefined : blockerState(sheet, row, column);
  return { column, isDangling, names, target, value, warnState };
}

function linkTitle({ column, isDangling, target, value, warnState }: Link): string {
  if (isDangling) return `“${String(value)}” not found in ${String(target?.name ?? column.ref)}`;
  if (isSet(warnState)) return `blocked · ${String(warnState)}`;
  if (target) return `open in ${target.name}`;
  return "";
}

function linkChip(link: Link): HTMLSpanElement {
  const { isDangling, value, warnState } = link;
  const emptyClass = isSet(value) ? "" : " unset";
  const chip = element("span", `refchip${isDangling ? " dangling" : emptyClass}`);
  if (isSet(warnState)) {
    const dot = element("i", "dot");
    dot.style.background = swatch(warnState).mark;
    dot.title = `blocker is “${String(warnState)}” — not done yet`;
    chip.append(dot);
  }
  chip.append(textOr(value, "link…"));
  chip.title = linkTitle(link);
  return chip;
}

function linkPicker({ column, isNaming, row, sheet }: CellAt, link: Link): HTMLSelectElement {
  const { isDangling, names, value } = link;
  // Every ref cell listing every target row made each render quadratic in the rows, so the
  // picker holds only its own value until it is focused, which opening it by mouse or key does.
  const picker = element("select");
  const fill = (options: readonly string[]): void => {
    picker.replaceChildren(
      new Option("—", ""),
      ...options.map((option) => new Option(option, option)),
    );
    picker.value = String(value);
  };
  fill(isDangling || !isSet(value) ? [] : [linkText(value)]);
  picker.addEventListener("focus", () => {
    fill(names);
  });
  setLabel(picker, column.name);
  picker.addEventListener("change", () => {
    const from = row[column.id];
    let left = 0;
    mutate(() => {
      row[column.id] = picker.value;
      // The link a sheet is named by: picking another one renames the row.
      if (isNaming) left = settleRename(loadedBoard().sheets, { col: column, from, row, sheet });
    });
    noteLinksLeft(left, from);
  });
  return picker;
}

function referenceCell(at: CellAt): HTMLDivElement {
  const { column } = at;
  const link = linkIn(at);
  const wrap = element("div", "picker");
  wrap.style.cssText = "flex:1;min-width:0";
  wrap.append(linkChip(link), linkPicker(at, link));
  const box = element("div", "refcell");
  box.append(wrap);
  if (!isSet(link.value)) return box;
  box.append(
    actionButton({
      cls: `jump${link.isDangling ? " dangling" : ""}`,
      run: (event) => {
        event.stopPropagation();
        jumpTo(column.ref, link.value);
      },
      text: "↗",
      title: linkTitle(link),
    }),
  );
  return box;
}

export { referenceCell };
export type { CellAt };
