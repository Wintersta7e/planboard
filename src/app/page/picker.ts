import type { BrowseResponse } from "../../types.js";
import { actionButton, clear, element, required } from "./dom.js";
import { or } from "./model.js";
import { switchProject } from "./projects.js";
import { fromJson, JSON_HEADERS, PROJECTS_URL, replyJson } from "./replies.js";
import { state } from "./state.js";

/* ---- folder picker ----
   A browser cannot hand us a real directory path (showDirectoryPicker and
   webkitdirectory both withhold it), so the server lists folders and we browse them
   here. Typing a path still works — the box is live. */

const setNote = (text: string, isError = false): void => {
  const note = required("#pickNote", HTMLElement);
  note.textContent = text;
  note.setAttribute("class", isError ? "bad" : "");
};

interface FolderPlace {
  readonly name: string;
  readonly path: string;
  readonly hasBoard?: boolean;
}

// A place the picker can go to: a root, by its name alone, or a folder in the list.
function placeButton({ path }: FolderPlace): HTMLButtonElement {
  const button = actionButton({
    run: () => {
      void browseTo(path);
    },
  });
  button.type = "button";
  return button;
}

function rootButton(root: FolderPlace): HTMLButtonElement {
  const button = placeButton(root);
  button.title = root.path;
  button.append(root.name);
  return button;
}

function folderButton(folder: FolderPlace): HTMLButtonElement {
  const button = placeButton(folder);
  button.append(element("span", "ico", "▸"), element("span", "nm", folder.name));
  if (folder.hasBoard === true) button.append(element("span", "board", "board"));
  return button;
}

function drawListing(data: Readonly<BrowseResponse>): void {
  state.pickPath = data.path;
  state.pickParent = data.parent ?? "";
  required("#pickUp", HTMLButtonElement).disabled = state.pickParent === "";
  clear(required("#pickRoots", HTMLElement)).append(...data.roots.map((root) => rootButton(root)));
  const list = clear(required("#pickList", HTMLElement));
  if (data.dirs.length === 0) list.append(element("div", "none", "no sub-folders here"));
  list.append(...data.dirs.map((folder) => folderButton(folder)));
}

// The folder's listing, or why there is none.
async function fetchListing(directory: string): Promise<BrowseResponse | string> {
  const url = directory ? `/api/browse?dir=${encodeURIComponent(directory)}` : "/api/browse";
  try {
    const response = await fetch(url);
    const data = fromJson("browse", await response.json());
    return response.ok ? data : or(data.error, String(response.status));
  } catch (error) {
    return (error instanceof Error ? error.message : "") || "cannot read that folder";
  }
}

async function browseTo(directory: string): Promise<void> {
  // Listings can answer out of order; only the one asked for last may draw, or a slow earlier
  // folder would replace the one the user moved on to, and "use this folder" would take it.
  state.pickRequest += 1;
  const request = state.pickRequest;
  const pathField = required("#pickPath", HTMLInputElement);
  const asked = pathField.value;
  const data = await fetchListing(directory);
  if (request !== state.pickRequest) return;
  if (typeof data === "string") {
    setNote(data, true);
    return;
  }
  setNote("");
  // A path typed while this listing was on its way is the user's: leave it.
  if (pathField.value === asked) pathField.value = data.path;
  drawListing(data);
}

function openPicker(): void {
  setNote("");
  required("#pickDlg", HTMLDialogElement).showModal();
  // Starts in the folder of the project you already have open
  void browseTo("");
}

async function pickProject(): Promise<void> {
  // A folder's name can end in a space, so only a path typed by hand is trimmed.
  const typed = required("#pickPath", HTMLInputElement).value;
  const directory = typed === state.pickPath ? typed : typed.trim() || state.pickPath;
  if (!directory) return;
  const response = await fetch(PROJECTS_URL, {
    body: JSON.stringify({ dir: directory }),
    headers: JSON_HEADERS,
    method: "POST",
  });
  const body = fromJson("created", await replyJson(response));
  if (!response.ok) {
    setNote(or(body.error, `could not use that folder (${String(response.status)})`), true);
    return;
  }
  required("#pickDlg", HTMLDialogElement).close();
  // An existing board is opened, never overwritten
  await switchProject(body.id);
}

// Bound once: each folder the picker shows only moves the parent this button goes up to.
required("#pickUp", HTMLButtonElement).addEventListener("click", () => {
  if (state.pickParent) void browseTo(state.pickParent);
});
required("#pickCancel", HTMLElement).addEventListener("click", () => {
  required("#pickDlg", HTMLDialogElement).close();
});
required("#pickPath", HTMLInputElement).addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  void browseTo(required("#pickPath", HTMLInputElement).value.trim());
});
required("#pickOk", HTMLElement).addEventListener("click", () => {
  void pickProject();
});

export { openPicker };
