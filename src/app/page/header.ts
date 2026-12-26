import { canBeDone, isDone } from "../states.js";
import type { Column, Sheet } from "../../types.js";
import { paint } from "./colours.js";
import { actionButton, clear, element, required, setLabel } from "./dom.js";
import { renderMain } from "./main-area.js";
import type { Caps } from "./model.js";
import { caps, isOffered, isValue, needle, percentOf, VIEWS } from "./model.js";
import { openSheet } from "./navigate.js";
import { render } from "./redraw.js";
import { addSheet, renameSheet } from "./sheets.js";
import { loadedBoard, state } from "./state.js";

function renderHeader(shape: Caps): void {
  required("#proj", HTMLElement).textContent = loadedBoard().project || "";
  required("#overview", HTMLElement).classList.toggle("on", state.dash);
  const box = clear(required("#views", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  for (const view of VIEWS) {
    if (!isOffered(view, shape)) continue;
    const button = actionButton({
      cls: state.view === view.id ? "on" : "",
      run: () => {
        state.view = view.id;
        render();
      },
      text: view.label,
    });
    box.append(button);
  }
}

const DOUBLE_CLICK_MS = 400;

function sheetTab(sheet: Sheet): HTMLButtonElement {
  const tab = actionButton({
    run: () => {
      // A dblclick handler here would never fire: the first click re-renders, so the second
      // one lands on a freshly built button and the browser sees two clicks on two nodes,
      // never a double-click. Pair the clicks ourselves instead.
      if (sheet.id === state.sheetId && Date.now() - state.tabClickAt < DOUBLE_CLICK_MS) {
        renameSheet(sheet);
        return;
      }
      state.tabClickAt = Date.now();
      openSheet(sheet.id);
      render();
    },
    title: "double-click to rename",
  });
  tab.role = "tab";
  tab.setAttribute("aria-selected", String(sheet.id === state.sheetId));
  tab.append(element("span", "", sheet.name), element("span", "n", String(sheet.rows.length)));
  return tab;
}

// The strip stays where it was scrolled to, except that a sheet just opened is brought into it.
function showOpenTab(nav: HTMLElement): void {
  const open = nav.querySelector('[aria-selected="true"]');
  if (!open || nav.dataset["shown"] === state.sheetId) return;
  nav.dataset["shown"] = state.sheetId;
  const strip = nav.getBoundingClientRect();
  const tab = open.getBoundingClientRect();
  nav.scrollLeft += Math.min(0, tab.left - strip.left) + Math.max(0, tab.right - strip.right);
}

function renderTabs(): void {
  const nav = required("#tabs", HTMLElement);
  const scrolled = nav.scrollLeft;
  clear(nav);
  nav.style.display = state.dash ? "none" : "";
  if (state.dash) {
    delete nav.dataset["shown"];
    return;
  }
  // The button beside the tabs is none of them, and a tab list may hold nothing else.
  const tabs = element("div", "strip");
  tabs.role = "tablist";
  tabs.append(...loadedBoard().sheets.map((sheet) => sheetTab(sheet)));
  nav.append(tabs, actionButton({ cls: "add", run: addSheet, text: "+", title: "new sheet" }));
  nav.scrollLeft = scrolled;
  showOpenTab(nav);
}

function sheetTitle(sheet: Sheet): HTMLDivElement {
  const title = element("div");
  title.style.cssText = "display:flex;align-items:baseline;gap:9px";
  const { length } = sheet.rows;
  title.append(
    element("h1", "", sheet.name),
    element("span", "rowcount", `${String(length)} row${length === 1 ? "" : "s"}`),
  );
  return title;
}

function progressBar(sheet: Sheet, sc: Column): HTMLDivElement {
  const done = sheet.rows.filter((row) => isDone(row[sc.id])).length;
  const pct = String(percentOf(done, sheet.rows.length));
  const wrap = element("div");
  wrap.style.cssText = "display:flex;align-items:center;gap:11px";
  const track = element("div", "track");
  const fill = element("i");
  fill.style.width = `${pct}%`;
  track.append(fill);
  wrap.append(
    track,
    element("span", "rowcount", `${pct}% · ${String(done)}/${String(sheet.rows.length)}`),
  );
  return wrap;
}

function filterField(sheet: Sheet): HTMLDivElement {
  const box = element("div", needle() ? "on" : "");
  box.id = "filter";
  box.dataset["field"] = "filter";
  const input = element("input");
  input.type = "text";
  input.value = state.query;
  input.placeholder = `filter ${sheet.name}…`;
  setLabel(input, `Filter ${sheet.name}`);
  const reset = actionButton({
    run: () => {
      state.query = "";
      render();
    },
    text: "✕",
    title: "clear filter",
  });
  reset.style.visibility = needle() ? "" : "hidden";
  // Re-render only the body, so the caret stays in the filter box while typing.
  input.addEventListener("input", () => {
    state.query = input.value;
    box.classList.toggle("on", Boolean(needle()));
    reset.style.visibility = needle() ? "" : "hidden";
    renderMain(caps());
  });
  box.append(element("span", "", "⌕"), input, reset);
  return box;
}

function stateLegend(sheet: Sheet, sc: Column): HTMLDivElement {
  const legend = element("div", "legend");
  const options = sc.options ?? [];
  for (const option of options) {
    const count = sheet.rows.filter((row) => isValue(row[sc.id], option)).length;
    const chip = element("span", "chip", option);
    chip.append(element("span", "n", String(count)));
    paint(chip, option);
    legend.append(chip);
  }
  return legend;
}

function renderSub(shape: Caps): void {
  const box = clear(required("#sub", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  const { sc, sheet } = shape;
  box.append(sheetTitle(sheet));
  // Progress + legend, both off the state column
  if (sc && canBeDone(sc) && sheet.rows.length > 0) box.append(progressBar(sheet, sc));
  box.append(element("div", "grow"), filterField(sheet));
  if (sc) box.append(stateLegend(sheet, sc));
}

export { renderHeader, renderSub, renderTabs };
