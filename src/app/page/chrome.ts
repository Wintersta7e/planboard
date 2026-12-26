import { loadProjects } from "./projects.js";
import { render } from "./redraw.js";
import { state } from "./state.js";

function toggleTheme(): void {
  // The repaint below draws the board, so the button waits until it loads
  if (!state.board) return;
  document.documentElement.dataset["theme"] = state.isDark ? "light" : "dark";
  // Re-reads --dark, then repaints every hue-derived colour for the new theme
  render();
}
async function toggleOverview(): Promise<void> {
  // The overview summarises the board, so it waits until the board loads -- or until the server
  // has said why it cannot, when the projects are the way on.
  if (!state.board && state.loadError === undefined) return;
  state.dash = !state.dash;
  if (state.dash) await loadProjects();
  render();
}

export { toggleOverview, toggleTheme };
