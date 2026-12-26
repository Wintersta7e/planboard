import type { ProjectOverview } from "../../types.js";
import { actionButton, element, setLabel } from "./dom.js";
import { openLanding, openSheet } from "./navigate.js";
import { openPicker } from "./picker.js";
import { removeProject, switchProject } from "./projects.js";
import { render } from "./redraw.js";
import { state } from "./state.js";

// A file that will not parse is there to be mended; one that is gone has to be found again.
const projectMeta = (project: Readonly<ProjectOverview>): string => {
  if (project.missing) return "file missing";
  if (project.invalid) return "invalid";
  const { items, needsYou, open } = project;
  const counts = [
    needsYou > 0 && `${String(needsYou)} need${needsYou === 1 ? "s" : ""} you`,
    open > 0 && `${String(open)} open`,
    `${String(items)} items`,
  ];
  return counts.filter(Boolean).join(" · ");
};

function projectCard(project: Readonly<ProjectOverview>, isActive: boolean): HTMLButtonElement {
  const hasNoBoard = project.missing || project.invalid;
  const button = element("button", `pcard${isActive ? " on" : ""}${hasNoBoard ? " gone" : ""}`);
  button.title = project.path;
  const nm = element("div", "nm");
  if (isActive) nm.append(element("i"));
  nm.append(project.name);
  button.append(nm, element("div", "meta", projectMeta(project)));
  button.addEventListener("click", () => {
    if (!isActive) {
      void switchProject(project.id);
      return;
    }
    // Already loaded: there is only the overview to leave.
    openSheet(state.sheetId);
    openLanding();
    render();
  });
  return button;
}

function projectSlot(project: Readonly<ProjectOverview>): HTMLDivElement {
  const isActive = project.id === state.registry.activeId;
  const slot = element("div", "pslot");
  slot.append(projectCard(project, isActive));
  // The open project has nowhere to switch back to if it removes itself, so it keeps no ✕.
  if (isActive) return slot;
  const cross = actionButton({
    cls: "pdel",
    run: (event) => {
      event.stopPropagation();
      void removeProject(project);
    },
    text: "✕",
    title: `remove ${project.name} from this list`,
  });
  setLabel(cross, `Remove ${project.name} from the list`);
  slot.append(cross);
  return slot;
}

function projectsSection(): HTMLDivElement {
  const caption = element("span", "seccaps", "projects");
  caption.style.marginBottom = "0";
  const add = actionButton({ cls: "primary", run: openPicker, text: "+ new project" });
  add.style.cssText = "padding:6px 12px;font-size:12px;border-radius:8px";
  const head = element("div");
  head.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px";
  head.append(caption, add);
  const slots = element("div", "prow");
  slots.append(...state.registry.projects.map((project) => projectSlot(project)));
  const section = element("div");
  section.append(head, slots);
  return section;
}

export { projectsSection };
