import { isDone } from "../states.js";
import type { Column, Row } from "../../types.js";
import { renderCard } from "./card-panel.js";
import { blankView, element } from "./dom.js";
import type { Lane } from "./drop.js";
import { boardLane } from "./lane.js";
import type { Caps } from "./model.js";
import { isValue, needle, visible } from "./model.js";
import { state } from "./state.js";

// A long column of what is done hides what is not. The last ones are kept in sight; a filter looks
// through all of them.
const DONE_SHOWN = 5;
const isLongDone = (value: string, cards: readonly Row[]): boolean =>
  isDone(value) && cards.length > DONE_SHOWN && needle() === "";

const laneOf = (value: string, label: string, cards: readonly Row[]): Lane => {
  const isLong = isLongDone(value, cards);
  return {
    cards,
    isLong,
    label,
    shown: isLong && !state.allDone ? cards.slice(-DONE_SHOWN) : cards,
    value,
  };
};

function boardLanes(rows: readonly Row[], sc: Column): Lane[] {
  // A file can list one twice
  const options = [...new Set(sc.options)];
  const isIn = (row: Row, option: string): boolean => isValue(row[sc.id], option);
  const lanes = options.map((option) =>
    laneOf(
      option,
      option,
      rows.filter((row) => isIn(row, option)),
    ),
  );
  // Every row no option column holds -- no state, or one the options no longer list -- so that
  // no card silently drops off the board. A card dropped here loses its state.
  const others = rows.filter((row) => options.every((option) => !isIn(row, option)));
  return others.length > 0 ? [...lanes, laneOf("", "—", others)] : lanes;
}

const MAX_META = 3;

function renderBoard(shape: Caps, main: HTMLElement): void {
  const { pt, sc, sheet } = shape;
  // A state column means the sheet has columns, so it has a primary one too.
  if (!sc || !pt) {
    main.append(
      blankView(
        ["this sheet has no ", element("b", "", "select"), " column to group by."],
        "add one (e.g. “State”) to unlock the board.",
      ),
    );
    return;
  }
  if ((sc.options ?? []).length === 0 && sheet.rows.length === 0) {
    main.append(
      blankView(
        [element("b", "", sc.name), " has no options yet, so the board has no columns."],
        "edit the column in the table view to add some.",
      ),
    );
    return;
  }
  const metaCols = sheet.columns
    .filter((column) => column !== sc && column !== pt)
    .filter((column) => column.type === "select" || column.type === "check")
    .slice(0, MAX_META);
  const at = { metaCols, pt, sc, sheet };
  const board = element("div");
  board.id = "board";
  board.append(...boardLanes(visible(sheet), sc).map((lane) => boardLane(at, lane)));
  const box = element("div", "beside");
  main.append(box);
  box.append(board);
  renderCard(shape, box);
}

export { renderBoard };
