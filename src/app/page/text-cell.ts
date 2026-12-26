import type { Cell } from "../links.js";
import { actionButton, element, setLabel } from "./dom.js";
import { snapshot } from "./history.js";
import type { CellAt } from "./link-cell.js";
import { backlinksFor } from "./model.js";
import { jumpTo } from "./navigate.js";
import { renderSoon } from "./redraw.js";
import { addRow } from "./rows.js";
import { finishRename, save } from "./saving.js";
import { present, state } from "./state.js";

function navCell(event: KeyboardEvent, direction: 1 | -1): void {
  // An arrow key left to a number field steps its value, also where there is no row to move to.
  if (event.target instanceof HTMLInputElement && event.target.type === "number")
    event.preventDefault();
  const td = event.target instanceof Element ? event.target.closest("td") : undefined;
  if (!td) return;
  const tr = present(td.parentElement);
  const column = [...tr.children].indexOf(td);
  const rows = [...present(tr.parentElement).children];
  const next = rows[rows.indexOf(tr) + direction];
  const field = next?.children[column]?.querySelector("input,select,textarea");
  if (!(field instanceof HTMLElement)) return;
  event.preventDefault();
  field.focus();
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

// An <input> drops line breaks, so a value that has any is edited in a textarea, one row per line.
function textField(value: string, cls = ""): TextField {
  if (!value.includes("\n")) {
    const input = element("input", cls);
    input.type = "text";
    input.value = value;
    return input;
  }
  const area = element("textarea", cls);
  area.value = value;
  const fit = (): void => {
    area.rows = area.value.split("\n").length;
  };
  fit();
  area.addEventListener("input", fit);
  return area;
}

// The number a number input would read from this text, judged by such an input itself so the
// cell shows and stores the same thing.
const asNumber = (text: string): number | undefined => {
  const probe = element("input");
  probe.type = "number";
  probe.value = text;
  return text !== "" && probe.value === text ? probe.valueAsNumber : undefined;
};

// A number column's cell. A value that is no number, left by retyping the column, shows as the
// text it is rather than as a blank number field.
function numberField(value: Cell): HTMLInputElement {
  const text = String(value ?? "");
  const input = element("input", "flat");
  input.type = text === "" || asNumber(text) !== undefined ? "number" : "text";
  input.value = text;
  return input;
}

// A caret on the field's first line (up) or last line (down) leaves it with that arrow key.
const isAtEdgeLine = (field: TextField, direction: 1 | -1): boolean => {
  if (field instanceof HTMLInputElement) return true;
  const { selectionEnd, selectionStart, value } = field;
  return direction < 0
    ? !value.slice(0, selectionStart).includes("\n")
    : !value.slice(selectionEnd).includes("\n");
};

// Saves what is typed into a cell as it is typed.
function storeTyping(input: TextField, { column, isNaming, row, sheet }: CellAt): void {
  // Snapshot on the first keystroke after focus, not on every one, so one typed edit is one
  // undo step. Not on focus itself: a field focused and left, as a new row's is, would add a
  // step that undoes nothing. The model updates live but we do NOT re-render — that would eat
  // the caret.
  let before: Cell = row[column.id];
  let hasSnapshot = false;
  input.addEventListener("focus", () => {
    hasSnapshot = false;
    before = row[column.id];
  });
  input.addEventListener("input", () => {
    // A partial or invalid number ("1e", "-") keeps the stored value until it is a number.
    if (input instanceof HTMLInputElement && input.validity.badInput) return;
    if (!hasSnapshot) snapshot();
    hasSnapshot = true;
    // A number column stores a number; cleared it stores "", as a cleared text cell does, and
    // text that is no number (typed into a cell shown as text) stays text.
    row[column.id] =
      column.type === "number" ? (asNumber(input.value) ?? input.value) : input.value;
    // A link stores the target's primary text, so the rename has to be carried to every link to
    // the row. Same undo step as the rename itself: the snapshot predates the first keystroke.
    if (isNaming) state.rename ??= { col: column, from: before, row, sheet };
    save();
  });
  input.addEventListener("change", () => {
    finishRename();
    // Committed: refresh anything derived from this text.
    renderSoon();
  });
  // A name typed and put back is no change to the browser, but the rename it began is over too.
  // Leaving the window blurs the field as well, but does not leave it.
  input.addEventListener("blur", () => {
    if (document.activeElement !== input) finishRename();
  });
}

// In the table, Enter adds a row, and the arrows move between rows.
function moveByKey(input: TextField, event: KeyboardEvent): void {
  // The key belongs to the input method
  if (event.isComposing) return;
  switch (event.key) {
    case "Enter": {
      // Shift+Enter breaks a line in a multi-line cell; Enter still adds a row everywhere.
      if (event.shiftKey && input instanceof HTMLTextAreaElement) break;
      event.preventDefault();
      // Commits the name first, so that undoing the new row leaves its links whole
      input.blur();
      if (input.closest("td")) addRow();
      break;
    }
    case "ArrowDown": {
      if (isAtEdgeLine(input, 1)) navCell(event, 1);
      break;
    }
    case "ArrowUp": {
      if (isAtEdgeLine(input, -1)) navCell(event, -1);
      break;
    }
    // No default
  }
}

// How many rows link to this one by its name, and the way to them; nothing when none does.
function backlinkButton({ column, isNaming, row, sheet }: CellAt): HTMLButtonElement | undefined {
  const links = isNaming ? backlinksFor(sheet, row[column.id]) : undefined;
  if (links === undefined || links.count === 0) return undefined;
  return actionButton({
    cls: "backlink",
    run: () => {
      jumpTo(links.sheetId, row[column.id]);
    },
    text: `↰ ${String(links.count)}`,
    title: links.title,
  });
}

function textCell(at: CellAt): HTMLDivElement {
  const { column, isFirst, row } = at;
  const input =
    column.type === "number"
      ? numberField(row[column.id])
      : textField(String(row[column.id] ?? ""), "flat");
  if (isFirst) input.placeholder = "—";
  setLabel(input, column.name);
  storeTyping(input, at);
  // Listened to as an HTMLElement: on the input-or-textarea union, TS types the event as Event.
  const field: HTMLElement = input;
  field.addEventListener("keydown", (event) => {
    moveByKey(input, event);
  });
  const box = element("div", "cellrow");
  box.append(input);
  const links = backlinkButton(at);
  if (links) box.append(links);
  return box;
}

export { backlinkButton, storeTyping, textCell, textField };
