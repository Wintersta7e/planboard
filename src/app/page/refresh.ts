import type { PlanboardFile } from "../../types.js";
import { resumeTyping, typingAt } from "./focus.js";
import { holdBoard } from "./history.js";
import { openLanding } from "./navigate.js";
import { noteNews } from "./news.js";
import { loadData, loadProjects, readBoard } from "./projects.js";
import { render, UNFINISHED } from "./redraw.js";
import { ownHeaders, PROJECT_HEADER } from "./replies.js";
import { flush, setStatus } from "./saving.js";
import { state, undoStack } from "./state.js";

/* ---- live refresh ----
   The board file is also written by other tabs, editors and scripts. An idle page looks for a
   newer revision and shows it; a page with work in hand waits until that is saved or put down. */
const REFRESH_MS = 2000;

// Whether swapping the board now would pull it out from under the user. A dialog, a drag and a
// press hold objects of the board they began on. Any other field gets its caret back.
function isBusy(): boolean {
  const isMidEdit = !state.board || state.dirty || state.stale;
  const isMidMove = state.dragId !== undefined || state.isPressed;
  const isMidField = document.hasFocus() && document.activeElement?.matches(UNFINISHED) === true;
  return isMidEdit || isMidMove || isMidField || Boolean(document.querySelector("dialog[open]"));
}

const isAtRevision = (etag: string): boolean => state.etag === etag;

// The board file if it no longer holds this revision. Nothing when it does, when it cannot be read
// just now, or when the server is away: the page keeps its board, and the next save tells.
async function fetchNewer(etag: string): Promise<Response | undefined> {
  try {
    const response = await fetch("/api/data", { headers: ownHeaders({ "If-None-Match": etag }) });
    return response.ok ? response : undefined;
  } catch {
    return undefined;
  }
}

async function takeNewerBoard(): Promise<void> {
  const { boardOf, etag } = state;
  if (etag === undefined || isBusy()) return;
  const response = await fetchNewer(etag);
  if (response?.headers.get(PROJECT_HEADER) !== boardOf) return;
  const board = await readBoard(response);
  // Not a board just now: the page keeps the one it has, as for a file that does not parse.
  // Nor when work has begun, or a save finished, while the answer was on its way.
  if (typeof board === "string" || !isAtRevision(etag) || isBusy()) return;
  swapBoard(board, response.headers.get("ETag") ?? undefined);
}

function swapBoard(board: PlanboardFile, etag: string | undefined): void {
  const typing = typingAt();
  // Leaving the field commits it to the board it was typed into, which can itself start a save.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (isBusy()) return;
  if (state.board) noteNews(state.board, board);
  holdBoard(board);
  state.etag = etag;
  // A snapshot is a whole board, so undoing past this point would erase what was just taken in.
  undoStack.length = 0;
  state.selection = undefined;
  state.selAnchor = undefined;
  setStatus("updated from disk");
  render();
  resumeTyping(typing);
}

// Without a board there is only its reason to show, until the file can be read again.
async function retryLoad(): Promise<void> {
  const { loadError } = state;
  await loadProjects();
  try {
    await loadData();
  } catch {
    // The server is away
    return;
  }
  if (state.loadError === loadError) return;
  openLanding();
  render();
}

// What an idle look at the server does: get out of a failure first, and look for news otherwise.
async function lookAgain(): Promise<void> {
  if (state.loadError !== undefined) await retryLoad();
  else if (state.hasFailed && state.dirty) await flush();
  else {
    await takeNewerBoard();
    await renewOverview();
  }
}

const isOverviewIdle = (): boolean => state.dash && !isBusy();

// The overview counts the work of every project, and any of their boards can have changed.
async function renewOverview(): Promise<void> {
  if (!isOverviewIdle()) return;
  const before = JSON.stringify(state.registry);
  await loadProjects();
  if (isOverviewIdle() && JSON.stringify(state.registry) !== before) render();
}

async function refresh(): Promise<void> {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    await lookAgain();
  } finally {
    state.refreshing = false;
  }
}

export { REFRESH_MS, refresh };
