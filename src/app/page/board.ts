import { uid } from "../ids.js";
import type { Column, Row, Sheet } from "../../types.js";
import { ask } from "./ask.js";
import { openCard, renderCard } from "./card-panel.js";
import { isTicked } from "./cells.js";
import { FAINT, paint, swatch, TEXT } from "./colours.js";
import { actionButton, blankView, element } from "./dom.js";
import { mutate } from "./history.js";
import type { Caps } from "./model.js";
import { blockerState, isSet, isValue, textOr, visible } from "./model.js";
import { present, state } from "./state.js";

function metaTag(row: Row, column: Column): HTMLSpanElement | undefined {
  const value = row[column.id];
  if (column.type === "check") {
    const isOn = isTicked(value);
    const tag = element("span", "tag", `${isOn ? "✓ " : "○ "}${column.name}`);
    tag.style.color = isOn ? TEXT : FAINT;
    return tag;
  }
  if (!isSet(value)) return undefined;
  const tag = element("span", "tag", value);
  paint(tag, value);
  return tag;
}

// What holds a card up, one line for each link that does.
function waitLines(sheet: Sheet, row: Row): HTMLDivElement[] {
  return sheet.columns.flatMap((column) => {
    const waitsFor = column.type === "ref" ? blockerState(sheet, row, column) : undefined;
    if (waitsFor === undefined) return [];
    const line = element("div", "waits", `waits for ${String(row[column.id])}`);
    line.title = `${column.name} · ${String(waitsFor)}`;
    line.style.color = swatch(waitsFor).fg;
    return [line];
  });
}

// What every column of a board shares.
interface BoardAt {
  readonly sheet: Sheet;
  readonly pt: Column;
  readonly sc: Column;
  readonly metaCols: readonly Column[];
}

function boardCard(row: Row, { metaCols, pt, sheet }: BoardAt, colour: string): HTMLDivElement {
  const isOpen = row.id === state.openRow;
  const card = element("div", isOpen ? "card open" : "card");
  card.dataset["rowId"] = row.id;
  card.draggable = true;
  // Not a button element: some browsers start no drag from one.
  card.role = "button";
  card.tabIndex = 0;
  card.ariaExpanded = String(isOpen);
  card.style.borderLeftColor = colour;
  card.append(element("div", "title", textOr(row[pt.id], "untitled")));
  const tags = metaCols.map((column) => metaTag(row, column)).filter((tag) => tag !== undefined);
  if (tags.length > 0) {
    const meta = element("div", "meta");
    meta.append(...tags);
    card.append(meta);
  }
  card.append(...waitLines(sheet, row));
  card.addEventListener("click", () => {
    openCard(row.id);
  });
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openCard(row.id);
  });
  card.addEventListener("dragstart", (event) => {
    state.dragId = row.id;
    card.classList.add("dragging");
    const transfer = present(event.dataTransfer);
    transfer.effectAllowed = "move";
    transfer.setData("text/plain", row.id);
  });
  card.addEventListener("dragend", () => {
    state.dragId = undefined;
    card.classList.remove("dragging");
  });
  return card;
}

// One column of the board: the state its cards have, what it is called, and the cards.
interface Lane {
  readonly value: string;
  readonly label: string;
  readonly cards: readonly Row[];
}

function laneHead({ pt, sc, sheet }: BoardAt, { cards, label, value }: Lane): HTMLDivElement {
  const colours = swatch(value);
  const dot = element("span", "dot");
  dot.style.background = colours.mark;
  dot.style.boxShadow = `0 0 0 3px ${colours.bg}`;
  const addCard = (name: string): void => {
    // The new card may not match an active filter; clear it, as the table's "+ row" does.
    state.query = "";
    mutate(() => {
      // The state last: a sheet without a text column is named by the state column itself.
      sheet.rows.push({ id: uid(), [pt.id]: name, [sc.id]: value });
    });
  };
  const head = element("div", "bhead");
  head.append(
    dot,
    element("span", "label", label),
    element("span", "n", String(cards.length)),
    actionButton({
      cls: "add",
      run: () => {
        // Only a text column can hold a name typed here; any other is filled in the table.
        if (pt.type === "text")
          ask({ done: addCard, title: value === "" ? "New card" : `New card in ${label}` });
        else addCard("");
      },
      text: "+",
      title: "add card",
    }),
  );
  return head;
}

function takeDrops(col: HTMLElement, { sc, sheet }: BoardAt, { cards, value }: Lane): void {
  col.addEventListener("dragover", (event) => {
    event.preventDefault();
    present(event.dataTransfer).dropEffect = "move";
    col.classList.add("over");
  });
  col.addEventListener("dragleave", () => {
    col.classList.remove("over");
  });
  col.addEventListener("drop", (event) => {
    event.preventDefault();
    col.classList.remove("over");
    // An empty id falls through to the drag payload too; the payload is read only then.
    const id = (state.dragId ?? "") || present(event.dataTransfer).getData("text/plain");
    const row = sheet.rows.find((other) => other.id === id);
    state.dragId = undefined;
    // A card already here stays as it is: in the trailing column that keeps a stray state.
    if (row && !cards.includes(row)) {
      mutate(() => {
        row[sc.id] = value;
      });
    }
  });
}

function boardLane(at: BoardAt, lane: Lane): HTMLDivElement {
  const { mark } = swatch(lane.value);
  const list = element("div", "bcards");
  list.append(...lane.cards.map((row) => boardCard(row, at, mark)));
  if (lane.cards.length === 0) list.append(element("div", "drop", "drop here"));
  const col = element("div", "bcol");
  col.append(laneHead(at, lane), list);
  takeDrops(col, at, lane);
  return col;
}

function boardLanes(rows: readonly Row[], sc: Column): Lane[] {
  // A file can list one twice
  const options = [...new Set(sc.options)];
  const isIn = (row: Row, option: string): boolean => isValue(row[sc.id], option);
  const lanes = options.map((option) => ({
    cards: rows.filter((row) => isIn(row, option)),
    label: option,
    value: option,
  }));
  // Every row no option column holds -- no state, or one the options no longer list -- so that
  // no card silently drops off the board. A card dropped here loses its state.
  const others = rows.filter((row) => options.every((option) => !isIn(row, option)));
  return others.length > 0 ? [...lanes, { cards: others, label: "—", value: "" }] : lanes;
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
