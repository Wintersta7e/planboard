import type { Cell } from "../links.js";
import { linkText } from "../links.js";
import { isDone } from "../states.js";
import type { Column, Row, Sheet } from "../../types.js";
import { paint, swatch } from "./colours.js";
import { actionButton, element, progressRing } from "./dom.js";
import type { Caps } from "./model.js";
import { isSet, or, percentOf, textOr, visible } from "./model.js";
import { jumpTo } from "./navigate.js";
import { loadedBoard, present } from "./state.js";

// Done = 1, in-progress = ½, everything else 0 — averaged over the non-state selects.
const HALF_DONE = 0.5;
const IN_PROGRESS = new Set(["partial", "building", "wip", "fixing", "doing"]);
const score = (value: Cell): number => {
  const word = textOr(value, "").toLowerCase();
  if (isDone(word)) return 1;
  return IN_PROGRESS.has(word) ? HALF_DONE : 0;
};

function castHead(name: string, stateV: Cell, pct: number): HTMLDivElement {
  const colour = isSet(stateV) ? swatch(stateV).mark : "var(--brand)";
  const who = element("div");
  who.style.cssText = "flex:1;min-width:0";
  who.append(element("div", "name", name));
  if (isSet(stateV)) {
    const pill = element("span", "statepill", stateV);
    paint(pill, stateV);
    who.append(pill);
  }
  const head = element("div", "chead");
  head.append(
    progressRing(
      pct,
      `width:48px;height:48px;background:conic-gradient(${colour} ${String(pct)}%, var(--line) 0)`,
      "width:37px;height:37px;font-size:10px;color:var(--text)",
    ),
    who,
  );
  return head;
}

function aspectLine(row: Row, col: Column): HTMLDivElement {
  const value = or(row[col.id], "none");
  const isNone = value === "none";
  const fill = element("i");
  fill.style.width = `${String(percentOf(score(value), 1))}%`;
  fill.style.background = isNone ? "var(--line2)" : swatch(value).mark;
  const bar = element("div", "bar");
  bar.append(fill);
  const tag = element("span", "val", value);
  paint(tag, isNone ? "" : value);
  const line = element("div", "aspect");
  line.append(element("span", "lbl", col.name), bar, tag);
  return line;
}

// Every row in any sheet whose ref column points at this one, in sheet, column and row order.
const referrers = (sheet: Sheet, name: string): { sheet: Sheet; row: Row }[] =>
  loadedBoard().sheets.flatMap((other) =>
    other.columns
      .filter((col) => col.type === "ref" && col.ref === sheet.id)
      .flatMap((col) =>
        other.rows
          .filter((rr) => linkText(rr[col.id]) === name)
          .map((row) => ({ row, sheet: other })),
      ),
  );

interface Appearance {
  readonly sheet: Sheet;
  readonly desc: string;
}

// "appears in" -- one link per sheet and description.
function appearsIn(source: Sheet, name: string): Appearance[] {
  const links = new Map<string, Appearance>();
  for (const { sheet, row } of referrers(source, name)) {
    const dc = sheet.columns.find((candidate) => candidate.type === "text");
    const desc = dc ? textOr(row[dc.id], "").trim() : "";
    const key = `${sheet.id}|${desc}`;
    if (!links.has(key)) links.set(key, { desc, sheet });
  }
  return Array.from(links, ([, link]) => link);
}

function appearsBox(links: readonly Appearance[], name: string): HTMLDivElement {
  const row = element("div", "row");
  for (const { desc, sheet } of links) {
    const button = actionButton({
      run: () => {
        jumpTo(sheet.id, name);
      },
      title: `open in ${sheet.name}`,
    });
    button.append(element("b", "", sheet.name), desc || "—");
    row.append(button);
  }
  const box = element("div", "appears");
  box.append(element("div", "caps", "appears in"), row);
  return box;
}

// How far along a row is over these columns, as a percentage.
const aspectShare = (row: Row, aspectCols: readonly Column[]): number => {
  const sum = aspectCols.reduce((total, column) => total + score(row[column.id]), 0);
  return aspectCols.length > 0 ? percentOf(sum, aspectCols.length) : 0;
};

function renderRelations({ pt, sc, selCols, sheet }: Caps, main: HTMLElement): void {
  // Relations need three select columns, so the sheet has a primary column.
  const nameCol = present(pt);
  const aspectCols = selCols.filter((candidate) => candidate !== sc);
  const noteCol = sheet.columns.find(
    (candidate) => candidate.type === "text" && /desc|note/iv.test(candidate.name),
  );
  const grid = element("div");
  grid.id = "cast";
  for (const row of visible(sheet)) {
    const name = textOr(row[nameCol.id], "—");
    const aspects = element("div", "aspects");
    aspects.append(...aspectCols.map((col) => aspectLine(row, col)));
    const card = element("div", "ccard");
    card.append(castHead(name, sc && row[sc.id], aspectShare(row, aspectCols)), aspects);
    const links = appearsIn(sheet, name);
    if (links.length > 0) card.append(appearsBox(links, name));
    const note = noteCol ? textOr(row[noteCol.id], "") : "";
    if (note) card.append(element("div", "desc", note));
    grid.append(card);
  }
  main.append(grid);
}

export { renderRelations };
