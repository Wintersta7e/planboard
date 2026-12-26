import { toggleOverview, toggleTheme } from "./page/chrome.js";
import { required } from "./page/dom.js";
import { undo } from "./page/history.js";
import { openLanding } from "./page/navigate.js";
import { openPalette } from "./page/palette.js";
import { loadData, loadProjects } from "./page/projects.js";
import { drawWith, render, renderUnlessHeld } from "./page/redraw.js";
import { refresh, REFRESH_MS } from "./page/refresh.js";
import { drawPage } from "./page/screen.js";
import { state } from "./page/state.js";

// The system can switch themes by itself; colours drawn from a value are set per element.
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  // Drawing would commit a name that is still being typed.
  if (state.board) renderUnlessHeld("#main input, #main textarea");
});
required("#theme", HTMLElement).addEventListener("click", toggleTheme);
required("#search", HTMLElement).addEventListener("click", openPalette);
required("#overview", HTMLElement).addEventListener("click", () => {
  void toggleOverview();
});

// There is no redo, and undoing once more would be the opposite of what its keys ask for.
const isRedo = (event: KeyboardEvent): boolean => event.shiftKey || event.key.toLowerCase() === "y";

function undoByKey(event: KeyboardEvent, isInDialog: boolean): void {
  // Let the field handle its own undo
  if (
    event.target instanceof Element &&
    event.target.matches("input:not([type=checkbox]), textarea")
  )
    return;
  // Kept from the browser too: with the focus on no field, its own undo and redo still
  // rewrite the field typed in last, which in a dialog is the dialog's.
  if (isInDialog || event.key.toLowerCase() === "z") event.preventDefault();
  if (!isInDialog && !isRedo(event)) undo();
}

addEventListener("keydown", (event) => {
  if (!event.metaKey && !event.ctrlKey) return;
  // A dialog holds objects from the board it opened on: undo would swap the board out from
  // under it, and the palette's commands would act behind it.
  const isInDialog = document.querySelector("dialog[open]") !== null;
  switch (event.key.toLowerCase()) {
    case "k": {
      event.preventDefault();
      // The palette itself is the one dialog this key closes
      if (isInDialog) required("#palDlg", HTMLDialogElement).close();
      else openPalette();
      break;
    }
    case "y":
    case "z": {
      undoByKey(event, isInDialog);
      break;
    }
    // No default
  }
});

drawWith(drawPage);
void (async () => {
  const address = new URLSearchParams(location.search);
  state.boardOf = address.get("project") ?? "";
  // How the shortcut to all projects opens the page
  state.dash = address.has("projects");
  await Promise.all([loadData(), loadProjects()]);
  openLanding();
  render();
  const look = (): void => {
    void refresh();
  };
  setInterval(look, REFRESH_MS);
  addEventListener("focus", look);
})();
