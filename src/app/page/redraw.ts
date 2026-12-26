import { state } from "./state.js";

// Every part of the page asks for a redraw, and the redraw draws every part. So the parts know only
// this, and the start of the page says what draws -- see drawPage.
const drawing = {
  draw: (): void => {
    throw new TypeError("nothing draws the page yet");
  },
};
const drawWith = (draw: () => void): void => {
  drawing.draw = draw;
};
const render = (): void => {
  drawing.draw();
};

/* A cell commits as it loses the focus, which is in the middle of the press or Tab that moves on.
   Drawing right then removes the button or cell being moved to: the click never comes and the next
   keys go nowhere. So the redraw waits for the key to be done, or for the press to be released. */
function renderSoon(): void {
  if (state.isPressed) state.isRedrawDue = true;
  else
    setTimeout(() => {
      renderUnlessHeld();
    }, 0);
}

// Moving on to a field that a redraw cannot put back as it was holds the redraw until that is left:
// what is typed next would go in at another place in the number.
function renderUnlessHeld(held = UNFINISHED): void {
  const active = document.activeElement;
  if (active?.matches(held) === true) active.addEventListener("blur", renderSoon, { once: true });
  else render();
}

function release(): void {
  state.isPressed = false;
  if (!state.isRedrawDue) return;
  state.isRedrawDue = false;
  // The press opened a list of choices, which a redraw would close. Leaving it draws.
  if (document.activeElement instanceof HTMLSelectElement)
    document.activeElement.addEventListener("blur", renderSoon, { once: true });
  else renderSoon();
}
addEventListener(
  "pointerdown",
  () => {
    state.isPressed = true;
  },
  true,
);
addEventListener("pointerup", release, true);
addEventListener("pointercancel", release, true);
// A list of choices can swallow the release; the next move or key shows that it happened.
addEventListener("keydown", release, true);
addEventListener(
  "pointermove",
  (event) => {
    if (state.isPressed && event.buttons === 0) release();
  },
  true,
);

// Fields a redraw cannot put back as they were: a number field does not tell where its caret is,
// and an open list of choices closes. Not every browser can say that a list is open.
const UNFINISHED = CSS.supports("selector(select:open)")
  ? "input[type=number], select:open"
  : "input[type=number]";

export { UNFINISHED, drawWith, render, renderSoon, renderUnlessHeld };
