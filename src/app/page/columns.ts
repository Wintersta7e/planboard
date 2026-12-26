import { primaryText } from "../links.js";
import { makeColumn } from "../parts.js";
import type { CellType, Column, Sheet } from "../../types.js";
import { isSure } from "./ask.js";
import { clear, element, required } from "./dom.js";
import { mutate } from "./history.js";
import { isSet, or } from "./model.js";
import { setStatus } from "./saving.js";
import type { ColDraft } from "./state.js";
import { currentSheet, loadedBoard, present, state } from "./state.js";

// ---- column editor ----
const COLTYPES: readonly (readonly [CellType, string])[] = [
  ["text", "text"],
  ["ref", "link"],
  ["select", "select"],
  ["number", "number"],
  ["check", "check"],
];

function openCol(column?: Column): void {
  const draft: ColDraft = {
    editing: column,
    name: column ? column.name : "",
    opts: column?.options ? column.options.join(", ") : "",
    ref: or(column?.ref, present(loadedBoard().sheets[0]).id),
    type: column ? column.type : "text",
  };
  state.colDraft = draft;
  required("#colTitle", HTMLElement).textContent = column ? "Edit column" : "New column";
  required("#colName", HTMLInputElement).value = draft.name;
  required("#colOpts", HTMLInputElement).value = draft.opts;
  required("#colDel", HTMLElement).style.display = column ? "" : "none";

  const referenceSelect = clear(required("#colRef", HTMLSelectElement));
  for (const sheet of loadedBoard().sheets)
    referenceSelect.append(new Option(sheet.name, sheet.id));
  referenceSelect.value = draft.ref;

  drawColTypes();
  required("#colDlg", HTMLDialogElement).showModal();
  required("#colName", HTMLInputElement).focus();
}

function drawColTypes(): void {
  const box = clear(required("#colTypes", HTMLElement));
  for (const [id, label] of COLTYPES) {
    const button = element("button", present(state.colDraft).type === id ? "on" : "", label);
    button.type = "button";
    button.addEventListener("click", () => {
      state.colDraft = { ...present(state.colDraft), type: id };
      drawColTypes();
    });
    box.append(button);
  }
  required("#colOptWrap", HTMLElement).style.display =
    present(state.colDraft).type === "select" ? "" : "none";
  required("#colRefWrap", HTMLElement).style.display =
    present(state.colDraft).type === "ref" ? "" : "none";
}

// The options as the dialog leaves them. An option in the file can hold a comma, which the box
// cannot tell from a separator, so a box left alone keeps the options it was filled from.
const editedOptions = (draft: ColDraft): readonly string[] | undefined => {
  if (draft.type !== "select") return undefined;
  const text = required("#colOpts", HTMLInputElement).value;
  const kept = draft.editing?.options;
  if (kept && text === draft.opts) return kept;
  const options = text.split(",").map((option) => option.trim());
  return [...new Set(options.filter(Boolean))];
};

// A sheet's links go by its naming column. When a column change moves that to another column, the
// links look for names that are not there, so say what happened.
const noteNaming = (sheet: Sheet, before: Column | undefined): void => {
  const now = primaryText(sheet);
  const isLinked = loadedBoard().sheets.some((other) =>
    other.columns.some(
      (column) =>
        column.type === "ref" &&
        column.ref === sheet.id &&
        other.rows.some((row) => isSet(row[column.id])),
    ),
  );
  if (isLinked && now && now !== before)
    setStatus(`links to ${sheet.name} now go by its column “${now.name}”`);
};

required("#colCancel", HTMLElement).addEventListener("click", () => {
  required("#colDlg", HTMLDialogElement).close();
});
required("#colSave", HTMLElement).addEventListener("click", () => {
  const name = required("#colName", HTMLInputElement).value.trim();
  if (!name) {
    required("#colName", HTMLInputElement).focus();
    return;
  }
  const sheet = currentSheet();
  const draft = present(state.colDraft);
  const { type } = draft;
  const options = editedOptions(draft);
  const reference = type === "ref" ? required("#colRef", HTMLSelectElement).value : undefined;
  const naming = primaryText(sheet);
  mutate(() => {
    if (draft.editing) Object.assign(draft.editing, { name, options, ref: reference, type });
    else sheet.columns.push(makeColumn({ name, options, ref: reference, type }));
  });
  noteNaming(sheet, naming);
  required("#colDlg", HTMLDialogElement).close();
});
async function deleteColumn(): Promise<void> {
  const column = present(state.colDraft).editing;
  if (!column) return;
  const text = `Delete column “${column.name}” and its data?`;
  if (!(await isSure({ text, title: "Delete column", yes: "delete" }))) return;
  const sheet = currentSheet();
  const naming = primaryText(sheet);
  mutate(() => {
    sheet.columns = sheet.columns.filter((candidate) => candidate !== column);
    for (const row of sheet.rows) Reflect.deleteProperty(row, column.id);
  });
  noteNaming(sheet, naming);
  required("#colDlg", HTMLDialogElement).close();
}
required("#colDel", HTMLElement).addEventListener("click", () => {
  void deleteColumn();
});

export { openCol };
