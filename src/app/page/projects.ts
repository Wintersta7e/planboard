import { boardProblem, repairRowIds } from "../intake.js";
import type { PlanboardFile, ProjectOverview } from "../../types.js";
import { isSure, tell } from "./ask.js";
import { holdBoard } from "./history.js";
import { or } from "./model.js";
import { openLanding, openSheet } from "./navigate.js";
import { render } from "./redraw.js";
import {
  fromJson,
  JSON_HEADERS,
  keepProject,
  ownHeaders,
  PROJECTS_URL,
  replyJson,
} from "./replies.js";
import { flush, setSaved, setStatus } from "./saving.js";
import { state, undoStack } from "./state.js";

async function loadProjects(): Promise<void> {
  try {
    const response = await fetch(PROJECTS_URL, { headers: ownHeaders() });
    if (response.ok) state.registry = fromJson("projects", await response.json());
  } catch {
    // The server is away: the list it gave last still stands.
  }
}

// The board a reply carries, with its rows told apart, or why it cannot be shown.
async function readBoard(response: Response): Promise<PlanboardFile | string> {
  if (!response.ok) {
    const body = fromJson("failed", await replyJson(response));
    return or(body.error, `the board could not be read (${String(response.status)})`);
  }
  const json: unknown = await response.json();
  const problem = boardProblem(json);
  if (problem !== undefined) return `board file is not valid: ${problem}`;
  const board = fromJson("board", json);
  repairRowIds(board);
  return board;
}

async function loadData(): Promise<void> {
  // Two switches can answer out of order; only the board asked for last may be taken in.
  state.loads += 1;
  const load = state.loads;
  const response = await fetch("/api/data", { headers: ownHeaders() });
  const board = await readBoard(response);
  if (load !== state.loads) return;
  keepProject(response);
  if (typeof board === "string") {
    // No board in memory means nothing can be edited, so nothing is ever saved over the file.
    state.board = undefined;
    state.etag = undefined;
    state.loadError = board;
    return;
  }
  state.loadError = undefined;
  holdBoard(board);
  state.etag = response.headers.get("ETag") ?? undefined;
}

async function switchProject(id: string): Promise<void> {
  // One at a time: the server ends on the last one it is asked for, and so must the page.
  const previous = state.switching;
  state.switching = (async () => {
    await previous;
    try {
      await openProject(id);
    } catch {
      setStatus("could not open that project: the server does not answer");
    }
  })();
  await state.switching;
}

// The other project starts clean: the unsaved edit and its failure stay behind.
function dropWork(): void {
  state.dirty = false;
  state.hasFailed = false;
  state.rename = undefined;
  state.stale = false;
  state.news.clear();
  setSaved("saved");
  undoStack.length = 0;
}

const LOSE_CHANGE = {
  text: "Your last change was not saved. Switch anyway and lose it?",
  title: "Switch project",
  yes: "switch",
};

async function openProject(id: string): Promise<void> {
  // Never carry an unsaved edit across a project switch, and never drop one unasked.
  await flush();
  if (state.dirty && !(await isSure(LOSE_CHANGE))) return;
  const response = await fetch("/api/projects/active", {
    body: JSON.stringify({ id }),
    headers: JSON_HEADERS,
    method: "PUT",
  });
  if (!response.ok) {
    const body = fromJson("failed", await replyJson(response));
    await loadProjects();
    render();
    setStatus(`could not open that project: ${or(body.error, String(response.status))}`);
    return;
  }
  dropWork();
  keepProject(response);
  openSheet(undefined);
  state.view = "table";
  setStatus("");
  await Promise.all([loadData(), loadProjects()]);
  openLanding();
  state.dash = false;
  render();
}

// Removes the bookmark, not the board. Saying so plainly matters: this list is the only place
// the tool looks like it owns your projects, and it does not.
async function removeProject(project: Readonly<ProjectOverview>): Promise<void> {
  // The picker opens the board of a folder by either of its names; a board of another name needs the command.
  const back = /[\/\\](?:gameplan|planboard)\.json$/iv.test(project.path)
    ? "by picking that folder again"
    : "by starting planboard with --file and that path";
  const text = project.missing
    ? `Remove “${project.name}” from the list?\n\nIts board file is already missing.`
    : `Remove “${project.name}” from the list?\n\nThe board file stays where it is:\n${project.path}\n\nYou can add it back any time ${back}.`;
  if (!(await isSure({ text, title: "Remove from the list", yes: "remove" }))) return;

  const response = await fetch(PROJECTS_URL, {
    body: JSON.stringify({ id: project.id }),
    headers: ownHeaders(JSON_HEADERS),
    method: "DELETE",
  });
  const body = fromJson("removed", await replyJson(response));
  if (!response.ok) {
    await tell(
      "Remove from the list",
      `Could not remove it: ${String(or(body.error, response.status))}`,
    );
    return;
  }
  // The server hands back the list it is left with
  state.registry = body;
  render();
}

export { loadData, loadProjects, readBoard, removeProject, switchProject };
