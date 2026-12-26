import { uid } from "../ids.js";
import { makeSheet, starterColumns } from "../parts.js";
import type { Column, Sheet } from "../../types.js";
import { ask, isSure, tell } from "./ask.js";
import { mutate } from "./history.js";
import { openSheet } from "./navigate.js";
import { render } from "./redraw.js";
import { loadedBoard, present } from "./state.js";

// Puts a sheet on the board and opens it.
function placeSheet(sheet: Sheet): void {
  mutate(() => {
    loadedBoard().sheets.push(sheet);
  });
  openSheet(sheet.id);
  render();
}

function addSheet(): void {
  ask({
    done: (name) => {
      placeSheet(makeSheet(name, starterColumns()));
    },
    title: "New sheet name",
  });
}

function renameSheet(sheet: Sheet): void {
  ask({
    done: (name) => {
      mutate(() => {
        sheet.name = name;
      });
    },
    title: "Rename sheet",
    value: sheet.name,
  });
}

// Columns only, never rows. A ref column keeps pointing at the sheet it already pointed at:
// the link still means "a character", and re-aiming it at the empty copy would break it.
function dupSheet(sheet: Sheet): void {
  ask({
    done: (name) => {
      const columns = sheet.columns.map((column) => {
        // Fresh column ids: a column id is the key a cell lives under inside a row.
        const copy: Column = { ...column, id: uid() };
        if (column.options) copy.options = [...column.options];
        return copy;
      });
      placeSheet(makeSheet(name, columns));
    },
    hint: "same columns, no rows",
    title: "Duplicate sheet",
    value: `${sheet.name} copy`,
  });
}

async function delSheet(sheet: Sheet): Promise<void> {
  if (loadedBoard().sheets.length < 2) {
    await tell("Delete sheet", "The last sheet stays.");
    return;
  }
  const text = `Delete the sheet “${sheet.name}” and its ${String(sheet.rows.length)} rows?`;
  if (!(await isSure({ text, title: "Delete sheet", yes: "delete" }))) return;
  mutate(() => {
    const board = loadedBoard();
    board.sheets = board.sheets.filter((other) => other !== sheet);
  });
  openSheet(present(loadedBoard().sheets[0]).id);
  render();
}

export { addSheet, delSheet, dupSheet, renameSheet };
