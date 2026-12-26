import type { Column, Row } from "../../types.js";
import { cellEditor } from "./cells.js";
import { actionButton, element, setLabel } from "./dom.js";
import { fieldKey } from "./focus.js";
import type { CellAt } from "./link-cell.js";
import type { Caps } from "./model.js";
import { textOr } from "./model.js";
import { render } from "./redraw.js";
import { state } from "./state.js";
import { backlinkButton, storeTyping } from "./text-cell.js";

const PANEL = "#card";

const cardOf = (rowId: string): HTMLElement | undefined =>
  [...document.querySelectorAll("#board .card")].find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.dataset["rowId"] === rowId,
  );

function openCard(rowId: string): void {
  state.openRow = rowId;
  // The next card starts at its top, however far down the last one was read.
  document.querySelector(PANEL)?.scrollTo(0, 0);
  render();
  document.querySelector<HTMLElement>(`${PANEL} .close`)?.focus();
}

function closeCard(): void {
  const rowId = state.openRow;
  if (rowId === undefined) return;
  // Leaving the field first commits what was typed into it.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  state.openRow = undefined;
  render();
  cardOf(rowId)?.focus();
}

// As tall as its text, wrapped lines included, so a long note needs no scrolling of its own.
const fit = (area: HTMLTextAreaElement): void => {
  area.style.height = "0";
  area.style.height = `${String(area.scrollHeight)}px`;
};

function textEditor(at: CellAt): HTMLDivElement {
  const { column, isNaming, row } = at;
  const area = element("textarea", "flat");
  area.value = String(row[column.id] ?? "");
  area.placeholder = "—";
  setLabel(area, column.name);
  storeTyping(area, at);
  area.addEventListener("input", () => {
    fit(area);
  });
  // A name is one line; anywhere else Enter breaks one.
  if (isNaming)
    area.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      area.blur();
    });
  const box = element("div", "cellrow");
  box.append(area);
  const links = backlinkButton(at);
  if (links) box.append(links);
  return box;
}

function cardField(at: CellAt): HTMLDivElement {
  const { column, row } = at;
  const line = element("div", `cardfield ${column.type}`);
  line.dataset["field"] = fieldKey(row, column);
  line.append(
    element("span", "caps", column.name),
    column.type === "text" ? textEditor(at) : cellEditor(at),
  );
  return line;
}

function cardHead(row: Row, pt: Column): HTMLDivElement {
  const close = actionButton({ cls: "close", run: closeCard, text: "✕", title: "close (esc)" });
  setLabel(close, "Close card");
  const head = element("div", "cardhead");
  head.dataset["field"] = fieldKey(row);
  head.append(element("span", "title", textOr(row[pt.id], "untitled")), close);
  return head;
}

/**
Every field of the card that was opened, to read and to edit, beside the board.
*/
function renderCard({ pt, sheet }: Caps, main: HTMLElement): void {
  const row = sheet.rows.find((other) => other.id === state.openRow);
  if (!row || !pt) return;
  const panel = element("aside");
  panel.id = "card";
  setLabel(panel, "Card");
  panel.append(
    cardHead(row, pt),
    ...sheet.columns.map((column) =>
      cardField({ column, isFirst: false, isNaming: column === pt, row, sheet }),
    ),
  );
  main.append(panel);
  for (const area of panel.querySelectorAll("textarea")) fit(area);
}

addEventListener("keydown", (event) => {
  // A dialog on top, or an input method, takes the key for itself.
  const isForPanel = event.key === "Escape" && !event.isComposing;
  if (!isForPanel || document.querySelector("dialog[open]") || !document.querySelector(PANEL))
    return;
  event.preventDefault();
  closeCard();
});

export { openCard, renderCard };
