import type { Column, Row } from "../../types.js";

// The table row drawn for this row id. Ids come from the file, so they are compared as strings
// rather than spliced into a selector.
const drawnRow = (rowId: string): HTMLElement | undefined =>
  [...document.querySelectorAll("#main tbody tr")].find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.dataset["rowId"] === rowId,
  );

// A redraw replaces every field, so each one that can hold the focus is named, and the one that
// had it gets it back by that name. Of a cell, the name is its row and column; of the buttons at
// the end of a row, the row alone.
const fieldKey = (row: Row, column?: Column): string =>
  JSON.stringify(column ? [row.id, column.id] : [row.id]);

// Told apart by kind, not by place: a redraw can put a button in front of the others.
const kindOf = (control: Element): string =>
  control instanceof HTMLButtonElement ? control.className : control.tagName;

interface TypingAt {
  readonly key: string | undefined;
  // Which of the field's controls: a cell can hold buttons beside its input
  readonly kind: string;
  // Of a text field
  readonly selection:
    | readonly [start: HTMLInputElement["selectionStart"], end: HTMLInputElement["selectionEnd"]]
    | undefined;
}

function typingAt(): TypingAt | undefined {
  const active = document.activeElement;
  const field = active?.closest("[data-field]");
  if (!active || !(field instanceof HTMLElement)) return undefined;
  const at = { key: field.dataset["field"], kind: kindOf(active) };
  const isTextField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  return {
    ...at,
    selection: isTextField ? [active.selectionStart, active.selectionEnd] : undefined,
  };
}

function resumeTyping(at: TypingAt | undefined): void {
  if (!at) return;
  const field = [...document.querySelectorAll("[data-field]")].find(
    (node) => node instanceof HTMLElement && node.dataset["field"] === at.key,
  );
  const controls = field?.querySelectorAll<HTMLElement>("input, select, textarea, button") ?? [];
  const input = [...controls].find((control) => kindOf(control) === at.kind);
  if (!input) return;
  input.focus({ preventScroll: true });
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
  // A number field has no selection to restore, and setting one there throws.
  const canSelect = input.selectionStart !== null;
  if (canSelect && at.selection) input.setSelectionRange(...at.selection);
}

function focusRow(rowId: string): void {
  const field = drawnRow(rowId)?.querySelector("input, select");
  if (!(field instanceof HTMLElement)) return;
  field.focus();
  if (field instanceof HTMLInputElement) field.select();
}

export { fieldKey, focusRow, resumeTyping, typingAt };
