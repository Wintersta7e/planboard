import { linkText, primaryText } from "../links.js";
import type { Row, Sheet } from "../../types.js";
import type { Caps } from "./model.js";
import { isOffered, textOr, VIEWS, visible } from "./model.js";
import { openSheet } from "./navigate.js";
import { render } from "./redraw.js";
import { loadedBoard, present, state } from "./state.js";

interface PaletteItem {
  readonly icon: string;
  readonly label: string;
  readonly hint: string;
  readonly run: () => void;
}

const viewCommands = (shape: Caps): PaletteItem[] =>
  VIEWS.filter((view) => isOffered(view, shape))
    .filter((view) => view.id !== state.view || state.dash)
    .map((view) => ({
      hint: "view",
      icon: "▦",
      label: `Switch to ${view.id === "cast" ? "relations" : view.id}`,
      run: () => {
        state.view = view.id;
        state.dash = false;
        render();
      },
    }));

const sheetCommands = (): PaletteItem[] =>
  loadedBoard()
    .sheets.filter((other) => other.id !== state.sheetId)
    .map((other) => ({
      hint: "sheet",
      icon: "›",
      label: `Go to ${other.name}`,
      run: () => {
        openSheet(other.id);
        render();
      },
    }));

// The text of a row's cells, as one lowercase line.
const rowText = (sheet: Sheet, row: Row): string =>
  sheet.columns
    .map((col) => row[col.id])
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase();

// The first few rows of the open sheet whose text holds the query.
const MAX_ROW_HITS = 5;
function rowHits(sheet: Sheet, query: string, typed: string): PaletteItem[] {
  const pt = primaryText(sheet);
  return sheet.rows
    .filter((row) => rowText(sheet, row).includes(query))
    .slice(0, MAX_ROW_HITS)
    .map((row) => ({
      hint: sheet.name,
      icon: "·",
      label: textOr(row[present(pt).id], "row"),
      run: () => {
        state.query = typed;
        // Found across two of its cells, which the filter does not do: go by its name instead.
        if (!visible(sheet).includes(row)) state.query = linkText(row[present(pt).id]);
        state.view = "table";
        state.dash = false;
        render();
      },
    }));
}

export { rowHits, sheetCommands, viewCommands };
export type { PaletteItem };
