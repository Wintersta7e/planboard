import { readTheme } from "./colours.js";
import { clear, element, required } from "./dom.js";
import { resumeTyping, typingAt } from "./focus.js";
import { renderHeader, renderSub, renderTabs } from "./header.js";
import { renderMain } from "./main-area.js";
import { caps, isOffered, VIEWS } from "./model.js";
import { projectsSection } from "./project-cards.js";
import { state } from "./state.js";

// The page without a board: the reason in the main area, and the overview's projects to move on.
function renderLoadError(reason: string): void {
  const active = state.registry.projects.find((project) => project.id === state.registry.activeId);
  required("#proj", HTMLElement).textContent = active?.name ?? "";
  required("#overview", HTMLElement).classList.toggle("on", state.dash);
  for (const id of ["#views", "#tabs", "#sub"])
    clear(required(id, HTMLElement)).style.display = "none";
  const main = clear(required("#main", HTMLElement));
  if (state.dash) {
    const box = element("div");
    box.id = "dash";
    box.append(projectsSection());
    main.append(box);
    return;
  }
  const notice = element("div", "empty");
  notice.role = "alert";
  notice.append(element("i", undefined, "!"));
  notice.append(element("p", undefined, reason));
  if (active) notice.append(element("p", undefined, active.path));
  main.append(notice);
}

function drawPage(): void {
  readTheme();
  if (state.loadError !== undefined) {
    renderLoadError(state.loadError);
    return;
  }
  const shape = caps();
  // A view whose shape has gone away falls back rather than rendering nothing
  const shown = VIEWS.find((view) => view.id === state.view);
  if (!shown || !isOffered(shown, shape)) state.view = "table";
  const typing = typingAt();
  renderHeader(shape);
  renderTabs();
  renderSub(shape);
  renderMain(shape);
  resumeTyping(typing);
}

export { drawPage };
