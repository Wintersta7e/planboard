import { renderBoard } from "./board.js";
import { renderDay } from "./day.js";
import { clear, required } from "./dom.js";
import { renderGraph } from "./graph.js";
import type { Caps } from "./model.js";
import { renderDash } from "./overview.js";
import { renderRelations } from "./relations.js";
import type { ViewId } from "./state.js";
import { state } from "./state.js";
import { renderTable } from "./table.js";

// Everything in the main area that scrolls on its own.
const scrollers = (): NodeListOf<Element> =>
  document.querySelectorAll("#main .panel, #board, .bcol, #card");

const SURFACES: Readonly<Record<ViewId, (shape: Caps, main: HTMLElement) => void>> = {
  board: renderBoard,
  cast: renderRelations,
  day: renderDay,
  graph: renderGraph,
  table: renderTable,
};

function renderMain(shape: Caps): void {
  const surface = JSON.stringify([state.boardOf, state.sheetId, state.view, state.dash]);
  const scroll =
    state.surface === surface
      ? {
          inner: Array.from(scrollers(), (node) => ({
            left: node.scrollLeft,
            top: node.scrollTop,
          })),
          windowX: window.scrollX,
          windowY: window.scrollY,
        }
      : undefined;
  const main = clear(required("#main", HTMLElement));
  if (state.dash) renderDash(main);
  else SURFACES[state.view](shape, main);

  state.surface = surface;
  if (!scroll) return;
  for (const [index, node] of scrollers().entries()) node.scrollTo(scroll.inner[index] ?? {});
  window.scrollTo(scroll.windowX, scroll.windowY);
}

export { renderMain };
