import { uid } from "../ids.js";
import { ask } from "./ask.js";
import type { BoardAt } from "./board-card.js";
import { boardCard } from "./board-card.js";
import { swatch } from "./colours.js";
import { actionButton, element } from "./dom.js";
import type { Lane } from "./drop.js";
import { takeDrops } from "./drop.js";
import { mutate } from "./history.js";
import { render } from "./redraw.js";
import { state } from "./state.js";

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

// Says how many done cards are left out and shows them, or puts them away again.
function doneToggle({ cards, shown }: Lane): HTMLButtonElement {
  return actionButton({
    cls: "alldone",
    run: () => {
      state.allDone = !state.allDone;
      render();
    },
    text: state.allDone ? "show fewer" : `show ${String(cards.length - shown.length)} earlier`,
  });
}

function boardLane(at: BoardAt, lane: Lane): HTMLDivElement {
  const { mark } = swatch(lane.value);
  const list = element("div", "bcards");
  if (lane.isLong) list.append(doneToggle(lane));
  list.append(...lane.shown.map((row) => boardCard(row, at, mark)));
  if (lane.cards.length === 0) list.append(element("div", "drop", "drop here"));
  const col = element("div", "bcol");
  col.append(laneHead(at, lane), list);
  takeDrops(col, at, lane);
  return col;
}

export { boardLane };
