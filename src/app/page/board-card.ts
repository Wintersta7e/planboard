import type { Column, Row, Sheet } from "../../types.js";
import { openCard } from "./card-panel.js";
import { isTicked } from "./cells.js";
import { FAINT, paint, swatch, TEXT } from "./colours.js";
import { element } from "./dom.js";
import { blockerState, isSet, textOr } from "./model.js";
import { markSeen, newsOf } from "./news.js";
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

function openOnClick(card: HTMLElement, row: Row): void {
  card.addEventListener("click", () => {
    openCard(row.id);
  });
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openCard(row.id);
  });
}

function startDrags(card: HTMLElement, row: Row): void {
  card.draggable = true;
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
}

// Says that the card changed on disk, until the mouse or the focus reaches it.
function showNews(card: HTMLElement, sheet: Sheet, row: Row): void {
  const news = newsOf(sheet, row);
  if (news === undefined) return;
  const badge = element("span", "news", news);
  card.append(badge);
  const see = (): void => {
    markSeen(sheet, row);
    badge.remove();
  };
  card.addEventListener("pointerenter", see);
  card.addEventListener("focus", see);
}

function boardCard(row: Row, { metaCols, pt, sheet }: BoardAt, colour: string): HTMLDivElement {
  const isOpen = row.id === state.openRow;
  const card = element("div", isOpen ? "card open" : "card");
  card.dataset["rowId"] = row.id;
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
  showNews(card, sheet, row);
  openOnClick(card, row);
  startDrags(card, row);
  return card;
}

export { boardCard };
export type { BoardAt };
