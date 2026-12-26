import type { Cell } from "../links.js";
import { primaryText } from "../links.js";
import { canBeDone, isDone, stateCol } from "../states.js";
import type { Column, Sheet } from "../../types.js";
import { BAD, BLOCKED, FAINT, paint, swatch, TEXT } from "./colours.js";
import { actionButton, element, progressRing } from "./dom.js";
import { blockerState, isSet, isValue, PERCENT, percentOf, textOr } from "./model.js";
import { jumpTo, openSheet } from "./navigate.js";
import { projectsSection } from "./project-cards.js";
import { render } from "./redraw.js";
import { loadedBoard, present, state } from "./state.js";

interface ListEntry {
  readonly sheet: Sheet;
  readonly name: Cell;
  readonly tail: string;
  readonly state: Cell;
}

interface SheetProgress {
  readonly sheet: Sheet;
  readonly sc: Column | undefined;
  readonly options: readonly string[];
  readonly done: number;
  // Whether its state column has a done option, so that its rows count towards completion
  readonly isCompletable: boolean;
}

const sheetProgress = (sheet: Sheet): SheetProgress => {
  const sc = stateCol(sheet);
  const options = sc?.options ?? [];
  return {
    done: sc ? sheet.rows.filter((row) => isDone(row[sc.id])).length : 0,
    isCompletable: canBeDone(sc),
    options,
    sc,
    sheet,
  };
};

// Completion over the sheets that can be completed.
function overallShare(cards: readonly SheetProgress[]): number {
  const counted = cards.filter(({ isCompletable }) => isCompletable);
  const total = counted.reduce((sum, { sheet }) => sum + sheet.rows.length, 0);
  const done = counted.reduce((sum, card) => sum + card.done, 0);
  return total > 0 ? percentOf(done, total) : 0;
}

// Rows whose link points at a row that is not done yet.
function blockedBy(sheet: Sheet, column: Column): ListEntry[] {
  const entries: ListEntry[] = [];
  const pt = present(primaryText(sheet));
  for (const row of sheet.rows) {
    const waitsFor = blockerState(sheet, row, column);
    const tail = `→ ${String(row[column.id])}`;
    if (isSet(waitsFor)) entries.push({ name: row[pt.id], sheet, state: waitsFor, tail });
  }
  return entries;
}

const attentionEntries = (): ListEntry[] =>
  loadedBoard().sheets.flatMap((sheet) => {
    const sc = stateCol(sheet);
    const sp = primaryText(sheet);
    const rows = sc
      ? sheet.rows.filter((row) => BAD.has(textOr(row[sc.id], "").toLowerCase()))
      : [];
    return rows.map((row) => ({
      name: sp && row[sp.id],
      sheet,
      state: sc && row[sc.id],
      tail: sheet.name,
    }));
  });

function overallTile(overall: number): HTMLDivElement {
  const name = element("h1", "", loadedBoard().project || "");
  name.style.cssText = "margin:0;font-weight:600;font-size:15px";
  const caption = element("div", "", "overall completion");
  caption.style.cssText = "color:var(--muted);font-family:var(--mono);font-size:11px";
  const text = element("div");
  text.append(name, caption);
  const tile = element("div", "overall");
  tile.append(
    progressRing(
      overall,
      `width:70px;height:70px;background:conic-gradient(var(--brand) ${String(overall)}%, var(--line) 0)`,
      "width:54px;height:54px;font-size:15px",
    ),
    text,
  );
  return tile;
}

function countTile(label: string, count: number, colour: string): HTMLDivElement {
  const figure = element("div", "v", String(count));
  figure.style.color = colour;
  const tile = element("div", "tile");
  tile.append(figure, element("div", "k", label));
  return tile;
}

function dashTiles(overall: number, blocked: number, attention: number): HTMLDivElement {
  const { sheets } = loadedBoard();
  const items = sheets.reduce((total, sheet) => total + sheet.rows.length, 0);
  const tiles = element("div", "tiles");
  tiles.append(
    overallTile(overall),
    countTile("sheets", sheets.length, TEXT),
    countTile("items", items, TEXT),
    countTile("blocked", blocked, blocked > 0 ? BLOCKED : FAINT),
    countTile("needs attention", attention, attention > 0 ? "var(--warn)" : FAINT),
  );
  return tiles;
}

// One stripe per state, as wide as its share of the rows.
function stateStripes({ options, sheet }: SheetProgress, sc: Column): HTMLDivElement {
  const segs = element("div", "segs");
  for (const option of options) {
    const count = sheet.rows.filter((row) => isValue(row[sc.id], option)).length;
    if (count === 0) continue;
    const width = (count / sheet.rows.length) * PERCENT;
    const seg = element("div");
    seg.style.cssText = `height:100%;width:${String(width)}%;background:${swatch(option).mark}`;
    seg.title = `${option} · ${String(count)}`;
    segs.append(seg);
  }
  return segs;
}

function sheetCard(card: SheetProgress): HTMLButtonElement {
  const { done, isCompletable, sc, sheet } = card;
  const { length } = sheet.rows;
  const pct = isCompletable && length > 0 ? `${String(percentOf(done, length))}%` : "—";
  const top = element("div", "top");
  top.append(element("span", "nm", sheet.name), element("span", "pct", pct));
  const button = actionButton({
    cls: "scard",
    run: () => {
      openSheet(sheet.id);
      state.view = "table";
      render();
    },
  });
  button.append(top);
  if (sc && length > 0) button.append(stateStripes(card, sc));
  button.append(element("div", "rows", `${String(length)} rows`));
  return button;
}

function renderDash(main: HTMLElement): void {
  const { sheets } = loadedBoard();
  const cards = sheets.map((sheet) => sheetProgress(sheet));
  const blocked = sheets.flatMap((sheet) =>
    sheet.columns
      .filter((column) => column.type === "ref")
      .flatMap((column) => blockedBy(sheet, column)),
  );
  const attention = attentionEntries();

  const sheetGrid = element("div", "sheetgrid");
  sheetGrid.append(...cards.map((card) => sheetCard(card)));
  const perSheet = element("div");
  perSheet.append(element("div", "seccaps", "sheets"), sheetGrid);

  const lists = element("div", "lists");
  lists.append(
    listCard({
      colour: BLOCKED,
      emptyText: "nothing blocked — clear runway ✦",
      entries: blocked,
      title: "blocked",
    }),
    listCard({
      colour: "var(--warn)",
      emptyText: "all clear",
      entries: attention,
      title: "needs attention",
    }),
  );

  const box = element("div");
  box.id = "dash";
  box.append(
    projectsSection(),
    dashTiles(overallShare(cards), blocked.length, attention.length),
    perSheet,
    lists,
  );
  main.append(box);
}

interface EntryList {
  readonly title: string;
  readonly colour: string;
  readonly entries: readonly ListEntry[];
  readonly emptyText: string;
}

function entryButton(entry: ListEntry): HTMLButtonElement {
  const what = element("span", "what", textOr(entry.name, "—"));
  what.append(element("span", "", entry.tail));
  const chip = element("span", "chip", entry.state);
  paint(chip, entry.state);
  const button = actionButton({
    run: () => {
      jumpTo(entry.sheet.id, entry.name);
    },
  });
  button.append(what, chip);
  return button;
}

function listCard({ colour, emptyText, entries, title }: EntryList): HTMLDivElement {
  const dot = element("i");
  dot.style.background = colour;
  const top = element("div", "top");
  top.append(dot, element("span", "caps", title), element("span", "n", String(entries.length)));
  const items = element("div", "items");
  if (entries.length === 0) items.append(element("div", "none", emptyText));
  items.append(...entries.map((entry) => entryButton(entry)));
  const card = element("div", "list");
  card.append(top, items);
  return card;
}

export { renderDash };
