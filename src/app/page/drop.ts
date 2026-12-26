import type { Row, Sheet } from "../../types.js";
import type { BoardAt } from "./board-card.js";
import { mutate } from "./history.js";
import { present, state } from "./state.js";

// One column of the board: the state its cards have, what it is called, and the cards.
interface Lane {
  readonly value: string;
  readonly label: string;
  readonly cards: readonly Row[];
  // Which of them are drawn; the others are earlier done ones
  readonly shown: readonly Row[];
  // Whether there is more than the few that are drawn unasked
  readonly isLong: boolean;
}

// The card a dragged one is put in front of when it is let go at this height; none at the end.
const cardBelow = (col: HTMLElement, height: number): HTMLElement | undefined =>
  [...col.querySelectorAll<HTMLElement>(".card:not(.dragging)")].find((card) => {
    const { bottom, top } = card.getBoundingClientRect();
    return height < (top + bottom) / 2;
  });

// Shows where the card would go.
function markPlace(col: HTMLElement, height?: number): void {
  for (const marked of col.querySelectorAll(".before, .last"))
    marked.classList.remove("before", "last");
  if (height === undefined) return;
  const below = cardBelow(col, height);
  if (below) below.classList.add("before");
  else [...col.querySelectorAll(".card:not(.dragging)")].at(-1)?.classList.add("last");
}

// The order of a column is the order its rows have in the sheet, so moving a card moves its row.
interface Move {
  readonly row: Row;
  // The cards of the column it goes to, and the one it goes in front of
  readonly cards: readonly Row[];
  readonly below: Row | undefined;
}

function placeRow(sheet: Sheet, { below, cards, row }: Move): void {
  const others = cards.filter((other) => other !== row);
  const place = below ? others.indexOf(below) : others.length;
  // Put back where it was: rows of other columns in between are no reason to move it.
  if (cards.indexOf(row) === place) return;
  const above = others.at(-1);
  const rows = sheet.rows.filter((other) => other !== row);
  if (below) rows.splice(rows.indexOf(below), 0, row);
  else if (above) rows.splice(rows.indexOf(above) + 1, 0, row);
  else return;
  sheet.rows = rows;
}

function takeDrops(col: HTMLElement, { sc, sheet }: BoardAt, { cards, shown, value }: Lane): void {
  // Above the cards drawn are those left out, so a card put there would be gone from sight.
  const placeAt = (height: number): number => (shown.length < cards.length ? Infinity : height);
  col.addEventListener("dragover", (event) => {
    event.preventDefault();
    present(event.dataTransfer).dropEffect = "move";
    col.classList.add("over");
    markPlace(col, placeAt(event.clientY));
  });
  col.addEventListener("dragleave", (event) => {
    // Going from one card to the next leaves the first, not the column.
    if (event.relatedTarget instanceof Node && col.contains(event.relatedTarget)) return;
    col.classList.remove("over");
    markPlace(col);
  });
  col.addEventListener("drop", (event) => {
    event.preventDefault();
    col.classList.remove("over");
    markPlace(col);
    // An empty id falls through to the drag payload too; the payload is read only then.
    const id = (state.dragId ?? "") || present(event.dataTransfer).getData("text/plain");
    const row = sheet.rows.find((other) => other.id === id);
    const belowId = cardBelow(col, placeAt(event.clientY))?.dataset["rowId"];
    const below = cards.find((other) => other.id === belowId);
    state.dragId = undefined;
    if (!row) return;
    mutate(() => {
      // A card already here keeps its state: in the trailing column that is a stray one.
      if (!cards.includes(row)) row[sc.id] = value;
      placeRow(sheet, { below, cards, row });
    });
  });
}

export { takeDrops };
export type { Lane };
