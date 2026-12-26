import type { PlanboardFile } from "../../types.js";
import { openSheet } from "./navigate.js";
import { render } from "./redraw.js";
import { fromJson } from "./replies.js";
import { save } from "./saving.js";
import { present, state, undoStack } from "./state.js";

// Makes this the board in memory. The open sheet stays open if the board still has it.
function holdBoard(board: PlanboardFile): void {
  // Its row was one of the board before
  state.rename = undefined;
  if (board.sheets.every((sheet) => sheet.id !== state.sheetId)) {
    const { dash } = state;
    openSheet(present(board.sheets[0]).id);
    state.dash = dash;
  }
  state.board = board;
}

// Undo is a ring of whole-document snapshots. Cheap at this scale and it cannot get out
// of step with the model the way a per-field journal can.
const UNDO_DEPTH = 50;
function snapshot(): void {
  const json = JSON.stringify(state.board);
  if (undoStack.at(-1) === json) return;
  undoStack.push(json);
  if (undoStack.length > UNDO_DEPTH) undoStack.splice(0, undoStack.length - UNDO_DEPTH);
}
function mutate(change: () => void): void {
  const step = undoStack.at(-1);
  snapshot();
  const isNewStep = undoStack.at(-1) !== step;
  change();
  // Nothing changed, such as a dialog saved as it was opened: no save, and no undo step for it.
  if (undoStack.at(-1) === JSON.stringify(state.board)) {
    if (isNewStep) undoStack.pop();
  } else save();
  render();
}
function undo(): void {
  const previous = undoStack.pop();
  if (previous === undefined) return;
  holdBoard(fromJson("board", JSON.parse(previous)));
  state.selection = undefined;
  save();
  render();
}

export { holdBoard, mutate, snapshot, undo };
