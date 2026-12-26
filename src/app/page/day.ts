import type { Column, Row } from "../../types.js";
import { paint } from "./colours.js";
import { element, setLabel } from "./dom.js";
import { fieldKey } from "./focus.js";
import { snapshot } from "./history.js";
import type { Caps } from "./model.js";
import { isValue, textOr, visible } from "./model.js";
import { save } from "./saving.js";
import { present, state } from "./state.js";
import { textField } from "./text-cell.js";

const RAMP = ["205", "150", "42", "285", "250"];
const slotHue = (index: number): string => present(RAMP[index % RAMP.length]);

// What every section of the day view shares.
interface DayAt {
  readonly pt: Column;
  readonly slotCols: readonly Column[];
  readonly grid: string;
}

function slotHeads({ grid, slotCols }: DayAt): HTMLDivElement {
  const hdr = element("div", "dgrid");
  hdr.style.cssText = grid;
  hdr.append(element("div", "who", "who"));
  for (const [index, col] of slotCols.entries()) {
    const heading = element("div", "slot", col.name);
    heading.style.color = `hsl(${slotHue(index)} 55% ${state.isDark ? "68%" : "30%"})`;
    heading.style.background = `hsl(${slotHue(index)} 55% 50% / .08)`;
    hdr.append(heading);
  }
  return hdr;
}

function slotCell(row: Row, col: Column, rowName: string): HTMLDivElement {
  const input = textField(textOr(row[col.id], ""));
  input.placeholder = "—";
  setLabel(input, `${rowName} · ${col.name}`);
  // As in the table: one undo step per typed edit, taken at its first keystroke.
  let hasSnapshot = false;
  input.addEventListener("focus", () => {
    hasSnapshot = false;
  });
  input.addEventListener("input", () => {
    if (!hasSnapshot) snapshot();
    hasSnapshot = true;
    row[col.id] = input.value;
    save();
  });
  const box = element("div", "cell");
  box.dataset["field"] = fieldKey(row, col);
  box.append(input);
  return box;
}

function dayLine({ grid, pt, slotCols }: DayAt, row: Row): HTMLDivElement {
  const line = element("div", "dgrid");
  line.style.cssText = grid;
  line.append(element("div", "name", textOr(row[pt.id], "—")));
  for (const [index, col] of slotCols.entries()) {
    const box = slotCell(row, col, textOr(row[pt.id], "row"));
    const input = box.querySelector<HTMLElement>("input, textarea");
    if (input) input.style.borderLeft = `2px solid hsl(${slotHue(index)} 55% 50% / .35)`;
    line.append(box);
  }
  return line;
}

// `day` is "" for the rows on no listed day.
function daySection(at: DayAt, day: string, rows: readonly Row[]): HTMLDivElement {
  const pill = element("span", "chip", day || "unscheduled");
  paint(pill, day);
  const head = element("div", "dhead");
  head.append(
    pill,
    element("span", "count", `${String(rows.length)} ${day ? "scheduled" : "without a day"}`),
  );
  const panel = element("div", "panel");
  panel.append(element("div", "dband"), slotHeads(at), ...rows.map((row) => dayLine(at, row)));
  const section = element("div", "dsec");
  section.append(head, panel);
  return section;
}

function renderDay(shape: Caps, main: HTMLElement): void {
  const { sheet, slotCols } = shape;
  // The day view is offered only for a sheet with a day column, so both of these exist.
  const dayCol = present(shape.dayCol);
  const pt = present(shape.pt);
  const grid = `display:grid;grid-template-columns:170px repeat(${String(slotCols.length)},minmax(122px,1fr))`;
  const at = { grid, pt, slotCols };
  const box = element("div");
  box.id = "day";

  const days = dayCol.options ?? [];
  const shown = visible(sheet);
  const isOn = (row: Row, day: string): boolean => isValue(row[dayCol.id], day);
  for (const day of days) {
    const onDay = shown.filter((row) => isOn(row, day));
    if (onDay.length > 0) box.append(daySection(at, day, onDay));
  }
  // No day, or one the options no longer list: still shown, so that no row silently drops out.
  const unscheduled = shown.filter((row) => days.every((day) => !isOn(row, day)));
  if (unscheduled.length > 0) box.append(daySection(at, "", unscheduled));
  main.append(box);
}

export { renderDay };
