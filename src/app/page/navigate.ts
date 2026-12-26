import type { Cell } from "../links.js";
import { linkText } from "../links.js";
import { stateCol } from "../states.js";
import { render } from "./redraw.js";
import { loadedBoard, state } from "./state.js";

// Opening a sheet is a fresh look at it: a filter, order or selection belongs to the one it was
// made on. Carrying "Mira" into Bugs would just show an empty sheet and read as a bug.
const openSheet = (id: string | undefined): void => {
  state.sheetId = id;
  state.dash = false;
  state.sort = undefined;
  state.selection = undefined;
  state.selAnchor = undefined;
  state.query = "";
  state.openRow = undefined;
  state.allDone = false;
};

const jumpTo = (targetId: string | undefined, value: Cell): void => {
  if (loadedBoard().sheets.every((sheet) => sheet.id !== targetId)) return;
  openSheet(targetId);
  state.view = "table";
  // Aimed at one row, so the filter is seeded with its name.
  state.query = linkText(value);
  render();
};

// A project opens on the cards of its task list when it has one, and else on its first sheet.
function openLanding(): void {
  const tasks = state.board?.sheets.find(
    (sheet) => sheet.id === "tasks" && stateCol(sheet) !== undefined,
  );
  if (!tasks) return;
  state.sheetId = tasks.id;
  state.view = "board";
}

export { jumpTo, openLanding, openSheet };
