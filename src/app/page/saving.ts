import type { Cell } from "../links.js";
import { isNamedElsewhere, linkText, settleRename } from "../links.js";
import { required } from "./dom.js";
import { backlinksFor, or } from "./model.js";
import { fromJson, JSON_HEADERS, NOT_FOUND, ownHeaders, replyJson } from "./replies.js";
import { loadedBoard, state } from "./state.js";

// A name is saved while it is still being typed, and its links have to go along: a page closed
// then would leave them on a name no row has. Whether the board may be saved as it is. It may not
// while the text so far is empty or a name that links already go by, another row's or none's: they
// could no longer be told apart from these.
const hasCarriedRename = (): boolean => {
  const { rename } = state;
  if (!rename) return true;
  const to = rename.row[rename.col.id];
  const isSettled = linkText(to) === linkText(rename.from);
  const hasOwnLinks =
    backlinksFor(rename.sheet, rename.from).count > 0 && !isNamedElsewhere(rename, rename.from);
  if (isSettled || !hasOwnLinks) return true;
  const isTaken = backlinksFor(rename.sheet, to).count > 0 || isNamedElsewhere(rename, to);
  if (isTaken || linkText(to) === "") return false;
  settleRename(loadedBoard().sheets, rename);
  state.rename = { ...rename, from: to };
  return true;
};

const noteLinksLeft = (count: number, name: Cell): void => {
  if (count === 0) return;
  const links = count === 1 ? "1 link still points" : `${String(count)} links still point`;
  setStatus(`${links} at "${String(name)}" (another row has that name)`);
};

function finishRename(): void {
  const { rename } = state;
  if (!rename) return;
  state.rename = undefined;
  // A save that waited for the name to be finished is due now.
  if (state.dirty && !state.stale) saveSoon();
  noteLinksLeft(settleRename(loadedBoard().sheets, rename), rename.from);
}

const SAVE_DELAY_MS = 550;
const SAVE_FAILED = "SAVE FAILED";
const PRECONDITION_FAILED = 412;

const setSaved = (text: string, cls = ""): void => {
  const mark = required("#saved", HTMLElement);
  mark.textContent = text;
  mark.setAttribute("class", cls);
};

// A one-line notice beside the save state. It stands until the next edit.
const setStatus = (text: string): void => {
  required("#status", HTMLElement).textContent = text;
};

function save(): void {
  setStatus("");
  state.dirty = true;
  state.edits += 1;
  // The board file changed elsewhere: the edit stays in the page, and so does the notice.
  if (state.stale) return;
  setSaved("saving…", "busy");
  saveSoon();
}

function saveSoon(): void {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(flush, SAVE_DELAY_MS);
}

// Saves run one after another, so each one sends the revision the one before it answered with.
// Whatever is still unsaved once it resolves leaves the page dirty.
async function flush(): Promise<void> {
  clearTimeout(state.saveTimer);
  state.saving = putAfter(state.saving);
  await state.saving;
}

async function putAfter(previous: Promise<void>): Promise<void> {
  await previous;
  await put();
}

async function sendBoard(): Promise<Response> {
  const headers = ownHeaders(JSON_HEADERS);
  // The server writes only while its file still holds the revision this page last saw.
  if (state.etag !== undefined) headers.set("If-Match", state.etag);
  return fetch("/api/data", { body: JSON.stringify(state.board), headers, method: "PUT" });
}

function noteSaveFailed(reason = SAVE_FAILED): void {
  state.hasFailed = true;
  setSaved(reason, "failed");
}

// `edits` is how many edits the board that was sent held.
async function noteSaveReply(response: Response, edits: number): Promise<void> {
  if (response.status === PRECONDITION_FAILED) {
    state.stale = true;
    setSaved("changed elsewhere — reload", "failed");
    return;
  }
  if (response.status === NOT_FOUND) {
    const body = fromJson("failed", await replyJson(response));
    noteSaveFailed(or(body.error, SAVE_FAILED));
    return;
  }
  if (!response.ok) {
    noteSaveFailed();
    return;
  }
  state.etag = response.headers.get("ETag") ?? undefined;
  state.hasFailed = false;
  // The newer edit's own save is already due
  if (edits !== state.edits) return;
  state.dirty = false;
  setSaved("saved");
}

async function put(): Promise<void> {
  if (!state.dirty || state.stale || !hasCarriedRename()) return;
  // An edit made once the body is taken is not in it, so it keeps the page dirty.
  const { edits } = state;
  try {
    await noteSaveReply(await sendBoard(), edits);
  } catch {
    noteSaveFailed();
  }
}

addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});

export { finishRename, flush, noteLinksLeft, save, setSaved, setStatus };
