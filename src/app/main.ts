import type {
  BrowseResponse,
  CellType,
  Column,
  ErrorResponse,
  GameplanFile,
  ProjectCreateResponse,
  ProjectListResponse,
  ProjectOverview,
  Row,
  Sheet,
} from "../types.js";
import { uid } from "./ids.js";
import { boardProblem, repairRowIds } from "./intake.js";
import { makeColumn, makeSheet, starterColumns } from "./parts.js";
import { collectRowFamilyIds, flattenTreeRows } from "./tree.js";
import type { VisibleTreeRow } from "./tree.js";

// ================= types =================
type Cell = Row[string];
type ViewId = "table" | "board" | "day" | "cast" | "graph";
type CapKey = "day" | "relations" | "graph";
// The overview starts from an empty list, before the server has named the open project.
type Registry = Omit<ProjectListResponse, "activeId"> & { activeId: string | undefined };
// Row ids come from the file, so one can be an inherited name such as `constructor` or
// `__proto__`; a Set or Map holds any string as itself, where a plain object key would not.
type Selection = ReadonlySet<string>;
type TreeRow = Readonly<VisibleTreeRow<Row>>;

interface SortState {
  readonly col: string;
  readonly dir: 1 | -1;
}

interface ColDraft {
  readonly editing: Column | undefined;
  readonly name: string;
  readonly type: CellType;
  readonly opts: string;
  readonly ref: string;
}

interface Swatch {
  readonly bg: string;
  readonly fg: string;
  readonly bd: string;
}

interface Caps {
  readonly sheet: Sheet;
  readonly pt: Column | undefined;
  readonly sc: Column | undefined;
  readonly selCols: readonly Column[];
  readonly dayCol: Column | undefined;
  readonly slotCols: readonly Column[];
  readonly selfRef: Column | undefined;
  readonly day: boolean;
  readonly relations: boolean;
  readonly graph: boolean;
}

interface Backlinks {
  readonly count: number;
  readonly sheetId: string | undefined;
  readonly title: string;
}

interface ListEntry {
  readonly sheet: Sheet;
  readonly name: Cell;
  readonly tail: string;
  readonly state: Cell;
}

interface PaletteItem {
  readonly icon: string;
  readonly label: string;
  readonly hint: string;
  readonly run: () => void;
}

// A row being renamed in a cell that still has the caret, and the name its links carry.
interface Rename {
  readonly sheet: Sheet;
  readonly col: Column;
  readonly row: Row;
  readonly from: Cell;
}

// One cell of the table. The first column has a placeholder; the naming one carries the tree, the
// backlinks and the renames.
interface CellAt {
  readonly sheet: Sheet;
  readonly row: Row;
  readonly column: Column;
  readonly isFirst: boolean;
  readonly isNaming: boolean;
}

/* ================= JSON boundary =================
   Every value parsed from JSON gets its type here and nowhere else. The server builds each reply
   from a shape in src/types.ts, and an undo snapshot is a board this page serialized itself, so
   the shape is trusted rather than re-checked: that it is an object at all is what is asked here.
   Only the board file, which anything can write, is
   checked first -- see readBoard. A failed request answers ErrorResponse instead, and
   a reply that is not JSON at all reads as {} where the caller asks for that: `error` is read only
   once `res.ok` has said the request failed. */
type Answer<T> = T & Partial<ErrorResponse>;

interface JsonShapes {
  board: GameplanFile;
  browse: Answer<BrowseResponse>;
  created: Answer<ProjectCreateResponse>;
  failed: Partial<ErrorResponse>;
  projects: ProjectListResponse;
  removed: Answer<ProjectListResponse>;
}

const isReply = <K extends keyof JsonShapes>(_shape: K, json: unknown): json is JsonShapes[K] =>
  typeof json === "object" && json !== null;
const fromJson = <K extends keyof JsonShapes>(shape: K, json: unknown): JsonShapes[K] => {
  if (isReply(shape, json)) return json;
  throw new TypeError("expected a JSON object");
};

// ================= state =================
// Everything the page changes as it runs lives on this one object, so a function updates a field
// instead of rebinding a module variable.
interface AppState {
  // The whole gameplan.json
  board: GameplanFile | undefined;
  // Why the server would not serve the board; DB is then unset
  loadError: string | undefined;
  // Project registry
  registry: Registry;
  sheetId: string | undefined;
  view: ViewId;
  query: string;
  sort: SortState | undefined;
  selection: Selection | undefined;
  // The row a shift-click selects from
  selAnchor: string | undefined;
  dash: boolean;
  dragId: string | undefined;
  colDraft: ColDraft | undefined;
  promptDone: ((value: string) => void) | undefined;
  // When a tab was last clicked -- see renderTabs
  tabClickAt: number;
  palIndex: number;
  // Which project, sheet and view the main area shows -- see renderMain
  surface: string | undefined;
  // Read back from the stylesheet -- see readTheme
  isDark: boolean;
  saveTimer: number | undefined;
  // An edit has not reached the server yet
  dirty: boolean;
  // How many edits were made -- see put
  edits: number;
  // The last save did not reach the file, so it is due again -- see refresh
  hasFailed: boolean;
  // A rename whose links do not follow yet -- see hasCarriedRename
  rename: Rename | undefined;
  // The revision of the board file this page last read or wrote
  etag: string | undefined;
  // The project that board file belongs to -- see refresh
  boardOf: string;
  // Its entry in REG; another tab can have the server on another
  projectId: string | undefined;
  // The latest board asked for -- see loadData
  loads: number;
  // The latest project switch; the next one waits for it
  switching: Promise<void>;
  // A look for a newer board is on its way
  refreshing: boolean;
  // A mouse button or finger is down -- see renderSoon
  isPressed: boolean;
  // A redraw waits for its release
  isRedrawDue: boolean;
  // The board file changed elsewhere, so this page no longer saves
  stale: boolean;
  // The latest save; the next one waits for it -- see flush
  saving: Promise<void>;
  // The folder the picker shows -- see browseTo
  pickPath: string;
  // The folder above it, "" at a root
  pickParent: string;
  // The latest listing asked for -- see browseTo
  pickRequest: number;
}
const state: AppState = {
  board: undefined,
  boardOf: "",
  colDraft: undefined,
  dash: false,
  dirty: false,
  dragId: undefined,
  edits: 0,
  etag: undefined,
  hasFailed: false,
  isDark: true,
  isPressed: false,
  isRedrawDue: false,
  loadError: undefined,
  loads: 0,
  palIndex: 0,
  pickParent: "",
  pickPath: "",
  pickRequest: 0,
  projectId: undefined,
  promptDone: undefined,
  query: "",
  refreshing: false,
  registry: { activeId: undefined, projects: [] },
  rename: undefined,
  saveTimer: undefined,
  saving: Promise.resolve(),
  selAnchor: undefined,
  selection: undefined,
  sheetId: undefined,
  sort: undefined,
  stale: false,
  surface: undefined,
  switching: Promise.resolve(),
  tabClickAt: 0,
  view: "table",
};
const undoStack: string[] = [];

// Reads a value that is only ever missing in a broken state. It throws there, as reading a
// property of null or undefined does, instead of carrying on with something else.
const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new TypeError("expected a value");
  return value;
};
// The board is loaded before anything renders; every reader goes through here.
const loadedBoard = (): GameplanFile => present(state.board);
const isSelected = (rowId: string): boolean => state.selection?.has(rowId) === true;
// An empty selection is stored as none, so every reader asks one question.
const storeSel = (next: Selection): void => {
  state.selection = next.size > 0 ? next : undefined;
};

const required = <T extends Element>(selector: string, type: new () => T): T => {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new TypeError(`no ${selector} element`);
  return node;
};
const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  txt?: Cell,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (cls !== "") node.setAttribute("class", cls);
  if (txt !== undefined && txt !== null) node.textContent = String(txt);
  return node;
};
// What a screen reader calls a control that has no text of its own.
const setLabel = (node: Element, label: string): void => {
  node.setAttribute("aria-label", label);
};
interface ButtonParts {
  readonly cls?: string;
  readonly text?: string;
  readonly title?: string;
  readonly run: (event: MouseEvent) => void;
}
const actionButton = ({ cls, run, text, title }: ButtonParts): HTMLButtonElement => {
  const button = element("button", cls, text);
  if (title !== undefined) button.title = title;
  button.addEventListener("click", run);
  return button;
};

const clear = <T extends Node>(node: T): T => {
  while (node.firstChild) node.firstChild.remove();
  return node;
};
// `||` on purpose: an unset cell, "", 0 and false all take the fallback, where `??` would let ""
// and 0 through.
const or = <T extends Cell, F extends Cell>(value: T, fallback: F): NonNullable<T> | F =>
  isSet(value) ? (value ?? fallback) : fallback;
// Whether a cell holds anything: the same unset, "", 0 and false count as nothing.
const isSet: (value: Cell) => boolean = Boolean;
const textOr = (value: Cell, fallback: string): string => String(or(value, fallback));
// Read back from the stylesheet rather than re-deriving it, so the two cannot drift.
// Cached per render: swatch() is called once per cell.
const readTheme = (): void => {
  state.isDark =
    getComputedStyle(document.documentElement).getPropertyValue("--dark").trim() === "1";
};

/* ================= colour =================
   A select's value derives its own colour from its text, so the same word is the same
   colour in every sheet and the author never picks one. */
const FAINT = "var(--faint)";
const TEXT = "var(--text)";
const BLOCKED = "var(--block)";
const HUES: Readonly<Record<string, number>> = {
  blocked: 355,
  broken: 355,
  building: 40,
  crash: 355,
  dead: 355,
  doing: 40,
  done: 150,
  fixed: 150,
  fixing: 40,
  idea: 265,
  live: 150,
  nit: 220,
  none: 0,
  open: 355,
  partial: 40,
  planned: 265,
  playable: 150,
  "spec'd": 40,
  todo: 265,
  ugly: 45,
  weekday: 210,
  weekend: 300,
  wip: 40,
  wired: 150,
  wrong: 20,
};
// How a word without a hue of its own gets one, and how strong a colour made from one is.
const HUE_STEP = 31;
const FULL_CIRCLE = 360;
const SATURATION = 64;
const DARK_TEXT = { boost: 22, max: 85 };

const DONE = new Set(["done", "live", "fixed", "playable", "wired"]);
const BAD = new Set(["open", "broken", "crash", "dead", "blocked"]);

const hueOf = (value: Cell): number => {
  const word = textOr(value, "").toLowerCase();
  // Own keys only: `in` also matches inherited names such as "constructor". Every own key
  // holds a number; the fallback only satisfies the index type.
  if (Object.hasOwn(HUES, word)) return HUES[word] ?? 0;
  let hue = 0;
  // Each character adds its first UTF-16 unit, so a character outside the BMP adds its high
  // surrogate: that is the colour such a value has always had.
  for (const ch of word)
    hue = (hue * HUE_STEP + present(ch.slice(0, 1).codePointAt(0))) % FULL_CIRCLE;
  return hue;
};
const isDone = (value: Cell): boolean => DONE.has(textOr(value, "").toLowerCase());
const swatch = (value: Cell): Swatch => {
  if (!isSet(value)) return { bd: "transparent", bg: "transparent", fg: FAINT };
  const hue = String(hueOf(value));
  const sat = HUES[String(value).toLowerCase()] === 0 ? 0 : SATURATION;
  return {
    bd: `hsl(${hue} ${String(sat)}% 50% / .38)`,
    bg: `hsl(${hue} ${String(sat)}% 50% / .16)`,
    fg: state.isDark
      ? `hsl(${hue} ${String(Math.min(DARK_TEXT.max, sat + DARK_TEXT.boost))}% 74%)`
      : `hsl(${hue} ${String(sat)}% 40%)`,
  };
};
const paint = (node: HTMLElement, value: Cell): Swatch => {
  const colours = swatch(value);
  node.style.background = colours.bg;
  node.style.color = colours.fg;
  node.style.borderColor = colours.bd;
  return colours;
};

// ================= model helpers =================
const currentSheet = (): Sheet =>
  present(
    loadedBoard().sheets.find((sheet) => sheet.id === state.sheetId) ?? loadedBoard().sheets[0],
  );
const stateCol = (sheet: Sheet): Column | undefined => {
  const selects = sheet.columns.filter((column) => column.type === "select");
  return (
    selects.find((column) => /state/iv.test(column.name)) ??
    selects.find((column) => /art|day|severity/iv.test(column.name)) ??
    selects[0]
  );
};
// A sheet whose columns were all deleted has none.
const primaryText = (sheet: Sheet): Column | undefined =>
  sheet.columns.find((column) => column.type === "text" || column.type === "ref") ??
  sheet.columns[0];
// A link stores its target's name as text, but a sheet named by a number column holds numbers,
// so a link and the name it points at are always compared as text.
const linkText = (value: Cell): string => String(value ?? "");
const referenceValues = (targetId: string | undefined): string[] => {
  const sheet = loadedBoard().sheets.find((source) => source.id === targetId);
  if (!sheet) return [];
  const primary = primaryText(sheet);
  // A sheet whose every column was deleted leaves nothing to link to.
  const names = primary ? sheet.rows.map((row) => linkText(row[primary.id])) : [];
  return [...new Set(names.filter((name) => name !== ""))];
};
// A select's options are text, but its cells can hold numbers: from a script, or from before the
// column became a select.
const isValue = (value: Cell, option: string): boolean => linkText(value) === option;
// Q holds what the user typed, case and all -- it is shown back in the filter box, and
// jumping through a link seeds it with the target's real name. Matching lowercases here.
const needle = (): string => state.query.trim().toLowerCase();
const visible = (sheet: Sheet): Row[] => {
  const wanted = needle();
  return wanted
    ? sheet.rows.filter((row) =>
        // A check cell shows a box, not the word true or false it holds.
        sheet.columns.some(
          (column) =>
            column.type !== "check" &&
            String(row[column.id] ?? "")
              .toLowerCase()
              .includes(wanted),
        ),
      )
    : sheet.rows;
};

// Every row, in any sheet, whose ref column points at this value in this sheet.
const backlinksFor = (sheet: Sheet, value: Cell): Backlinks => {
  const name = linkText(value);
  if (name === "") return { count: 0, sheetId: undefined, title: "" };
  const linking = loadedBoard()
    .sheets.flatMap((other) =>
      other.columns
        .filter((column) => column.type === "ref" && column.ref === sheet.id)
        .map((column) => ({
          count: other.rows.filter((row) => linkText(row[column.id]) === name).length,
          other,
        })),
    )
    .filter(({ count }) => count > 0);
  const names = linking.map(({ count, other }) => `${other.name} (${String(count)})`);
  return {
    count: linking.reduce((total, { count }) => total + count, 0),
    sheetId: linking.at(0)?.other.id,
    title: `referenced by · ${names.join(", ")}`,
  };
};

// Moves the links to one sheet over to the new name, and answers with the sheets whose own rows are
// named by such a link and so have a new name now too.
const renameLinksTo = (target: Sheet, from: Cell, to: Cell): Sheet[] =>
  loadedBoard().sheets.filter((other) => {
    const moved = other.columns
      .filter((column) => column.type === "ref" && column.ref === target.id)
      .filter((column) => {
        const linked = other.rows.filter((row) => linkText(row[column.id]) === linkText(from));
        for (const row of linked) row[column.id] = linkText(to);
        return linked.length > 0;
      });
    return moved.some((column) => column === primaryText(other));
  });

// Rename in place: every ref cell pointing at `target` that held the old text now holds the
// new one. Links match by text, so without this a rename would silently strand its referrers.
// A sheet can be named by such a link itself; its rows are then renamed too, and so on.
const renameReferences = (target: Sheet, from: Cell, to: Cell): void => {
  const seen = new Set<Sheet>();
  let renamed = [target];
  while (renamed.length > 0) {
    for (const sheet of renamed) seen.add(sheet);
    renamed = renamed
      .flatMap((sheet) => renameLinksTo(sheet, from, to))
      .filter((sheet) => !seen.has(sheet));
  }
};

const isNamedElsewhere = ({ sheet, col, row }: Rename, name: Cell): boolean =>
  sheet.rows.some((other) => other !== row && linkText(other[col.id]) === linkText(name));

// Carries a finished rename to the links of the row. While another row still has the old name its
// links may mean that row, so they are left; the answer is how many.
const settleRename = (rename: Rename): number => {
  const { sheet, col, row, from } = rename;
  const to = row[col.id];
  if ([linkText(from), ""].includes(linkText(to)) || linkText(from) === "") return 0;
  if (isNamedElsewhere(rename, from)) return backlinksFor(sheet, from).count;
  renameReferences(sheet, from, to);
  return 0;
};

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
  settleRename(rename);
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
  noteLinksLeft(settleRename(rename), rename.from);
}

// Which views this sheet's shape can support.
const MIN_SLOTS = 3;
const MIN_SELECTS = 3;
const caps = (): Caps => {
  const sheet = currentSheet();
  const pt = primaryText(sheet);
  const selCols = sheet.columns.filter((column) => column.type === "select");
  const dayCol = sheet.columns.find(
    (column) =>
      column.type === "select" &&
      (/(?:^|\s)day(?:$|\s)/iv.test(column.name) ||
        (column.options ?? []).some((option) => /week(?:day|end)/iv.test(option))),
  );
  const slotCols = sheet.columns.filter((column) => column.type === "text" && column !== pt);
  return {
    day: Boolean(dayCol) && slotCols.length >= MIN_SLOTS,
    dayCol,
    graph: sheet.columns.some((column) => column.type === "ref" && column.ref === sheet.id),
    pt,
    relations: selCols.length >= MIN_SELECTS,
    sc: stateCol(sheet),
    selCols,
    selfRef: sheet.columns.find((column) => column.type === "ref" && column.ref === sheet.id),
    sheet,
    slotCols,
  };
};

// Opening a sheet is a fresh look at it: a filter, order or selection belongs to the one it was
// made on. Carrying "Mira" into Bugs would just show an empty sheet and read as a bug.
const openSheet = (id: string | undefined): void => {
  state.sheetId = id;
  state.dash = false;
  state.sort = undefined;
  state.selection = undefined;
  state.selAnchor = undefined;
  state.query = "";
};

const jumpTo = (targetId: string | undefined, value: Cell): void => {
  if (loadedBoard().sheets.every((sheet) => sheet.id !== targetId)) return;
  openSheet(targetId);
  state.view = "table";
  // Aimed at one row, so the filter is seeded with its name.
  state.query = linkText(value);
  render();
};

// ================= persistence =================
const SAVE_DELAY_MS = 550;
const SAVE_FAILED = "SAVE FAILED";
const NOT_FOUND = 404;
const PRECONDITION_FAILED = 412;
const JSON_HEADERS = { "Content-Type": "application/json" };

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
  const headers = new Headers(JSON_HEADERS);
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

// Makes this the board in memory. The open sheet stays open if the board still has it.
function holdBoard(board: GameplanFile): void {
  // Its row was one of the board before
  state.rename = undefined;
  if (board.sheets.every((sheet) => sheet.id !== state.sheetId)) {
    const { dash } = state;
    openSheet(present(board.sheets[0]).id);
    state.dash = dash;
  }
  state.board = board;
}

// Undo is a ring of whole-document snapshots. Cheap at this scale and it cannot get out
// of step with the model the way a per-field journal can.
const UNDO_DEPTH = 50;
function snapshot(): void {
  const json = JSON.stringify(state.board);
  if (undoStack.at(-1) === json) return;
  undoStack.push(json);
  if (undoStack.length > UNDO_DEPTH) undoStack.splice(0, undoStack.length - UNDO_DEPTH);
}
function mutate(change: () => void): void {
  const step = undoStack.at(-1);
  snapshot();
  const isNewStep = undoStack.at(-1) !== step;
  change();
  // Nothing changed, such as a dialog saved as it was opened: no save, and no undo step for it.
  if (undoStack.at(-1) === JSON.stringify(state.board)) {
    if (isNewStep) undoStack.pop();
  } else save();
  render();
}
function undo(): void {
  const previous = undoStack.pop();
  if (previous === undefined) return;
  holdBoard(fromJson("board", JSON.parse(previous)));
  state.selection = undefined;
  save();
  render();
}

// ================= header / tabs / subheader =================
type View =
  | { readonly id: ViewId; readonly label: string; readonly always: true }
  | { readonly id: ViewId; readonly label: string; readonly always?: never; readonly cap: CapKey };
const VIEWS: readonly View[] = [
  { always: true, id: "table", label: "☰ table" },
  { always: true, id: "board", label: "▦ board" },
  { cap: "day", id: "day", label: "◷ day" },
  { cap: "relations", id: "cast", label: "⬡ relations" },
  { cap: "graph", id: "graph", label: "⋔ graph" },
];
const isOffered = (view: View, shape: Caps): boolean => view.always === true || shape[view.cap];

function renderHeader(shape: Caps): void {
  required("#proj", HTMLElement).textContent = loadedBoard().project || "";
  required("#overview", HTMLElement).classList.toggle("on", state.dash);
  const box = clear(required("#views", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  for (const view of VIEWS) {
    if (!isOffered(view, shape)) continue;
    const button = actionButton({
      cls: state.view === view.id ? "on" : "",
      run: () => {
        state.view = view.id;
        render();
      },
      text: view.label,
    });
    box.append(button);
  }
}

const DOUBLE_CLICK_MS = 400;

function sheetTab(sheet: Sheet): HTMLButtonElement {
  const tab = actionButton({
    run: () => {
      // A dblclick handler here would never fire: the first click re-renders, so the second
      // one lands on a freshly built button and the browser sees two clicks on two nodes,
      // never a double-click. Pair the clicks ourselves instead.
      if (sheet.id === state.sheetId && Date.now() - state.tabClickAt < DOUBLE_CLICK_MS) {
        renameSheet(sheet);
        return;
      }
      state.tabClickAt = Date.now();
      openSheet(sheet.id);
      render();
    },
    title: "double-click to rename",
  });
  tab.role = "tab";
  tab.setAttribute("aria-selected", String(sheet.id === state.sheetId));
  tab.append(element("span", "", sheet.name), element("span", "n", String(sheet.rows.length)));
  return tab;
}

// The strip stays where it was scrolled to, except that a sheet just opened is brought into it.
function showOpenTab(nav: HTMLElement): void {
  const open = nav.querySelector('[aria-selected="true"]');
  if (!open || nav.dataset["shown"] === state.sheetId) return;
  nav.dataset["shown"] = state.sheetId;
  const strip = nav.getBoundingClientRect();
  const tab = open.getBoundingClientRect();
  nav.scrollLeft += Math.min(0, tab.left - strip.left) + Math.max(0, tab.right - strip.right);
}

function renderTabs(): void {
  const nav = required("#tabs", HTMLElement);
  const scrolled = nav.scrollLeft;
  clear(nav);
  nav.style.display = state.dash ? "none" : "";
  if (state.dash) {
    delete nav.dataset["shown"];
    return;
  }
  nav.append(
    ...loadedBoard().sheets.map((sheet) => sheetTab(sheet)),
    actionButton({ cls: "add", run: addSheet, text: "+", title: "new sheet" }),
  );
  nav.scrollLeft = scrolled;
  showOpenTab(nav);
}

function sheetTitle(sheet: Sheet): HTMLDivElement {
  const title = element("div");
  title.style.cssText = "display:flex;align-items:baseline;gap:9px";
  const { length } = sheet.rows;
  title.append(
    element("h1", "", sheet.name),
    element("span", "rowcount", `${String(length)} row${length === 1 ? "" : "s"}`),
  );
  return title;
}

const PERCENT = 100;
const percentOf = (part: number, whole: number): number => Math.round((part / whole) * PERCENT);

function progressBar(sheet: Sheet, sc: Column): HTMLDivElement {
  const done = sheet.rows.filter((row) => isDone(row[sc.id])).length;
  const pct = String(percentOf(done, sheet.rows.length));
  const wrap = element("div");
  wrap.style.cssText = "display:flex;align-items:center;gap:11px";
  const track = element("div", "track");
  const fill = element("i");
  fill.style.width = `${pct}%`;
  track.append(fill);
  wrap.append(
    track,
    element("span", "rowcount", `${pct}% · ${String(done)}/${String(sheet.rows.length)}`),
  );
  return wrap;
}

function filterField(sheet: Sheet): HTMLDivElement {
  const box = element("div", needle() ? "on" : "");
  box.id = "filter";
  box.dataset["field"] = "filter";
  const input = element("input");
  input.type = "text";
  input.value = state.query;
  input.placeholder = `filter ${sheet.name}…`;
  setLabel(input, `Filter ${sheet.name}`);
  const reset = actionButton({
    run: () => {
      state.query = "";
      render();
    },
    text: "✕",
    title: "clear filter",
  });
  reset.style.visibility = needle() ? "" : "hidden";
  // Re-render only the body, so the caret stays in the filter box while typing.
  input.addEventListener("input", () => {
    state.query = input.value;
    box.classList.toggle("on", Boolean(needle()));
    reset.style.visibility = needle() ? "" : "hidden";
    renderMain(caps());
  });
  box.append(element("span", "", "⌕"), input, reset);
  return box;
}

function stateLegend(sheet: Sheet, sc: Column): HTMLDivElement {
  const legend = element("div", "legend");
  const options = sc.options ?? [];
  for (const option of options) {
    const count = sheet.rows.filter((row) => isValue(row[sc.id], option)).length;
    const chip = element("span", "chip", option);
    chip.append(element("span", "n", String(count)));
    paint(chip, option);
    legend.append(chip);
  }
  return legend;
}

function renderSub(shape: Caps): void {
  const box = clear(required("#sub", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  const { sc, sheet } = shape;
  box.append(sheetTitle(sheet));
  // Progress + legend, both off the state column
  const isCompletable = (sc?.options ?? []).some((option) => isDone(option));
  if (sc && isCompletable && sheet.rows.length > 0) box.append(progressBar(sheet, sc));
  box.append(element("div", "grow"), filterField(sheet));
  if (sc) box.append(stateLegend(sheet, sc));
}

// ================= table =================
const TYPEMARK: Readonly<Record<CellType, string>> = {
  check: "☑",
  number: "#",
  ref: "↗",
  select: "◈",
  text: "Aa",
};

const rowFamilyIds = (sheet: Sheet, rootIds: Iterable<string>): Set<string> =>
  collectRowFamilyIds(sheet.rows, rootIds);

function sortRows(sheet: Sheet, rows: readonly Row[]): Row[] {
  const order = state.sort;
  if (!order) return [...rows];
  const col = sheet.columns.find((column) => column.id === order.col);
  if (!col) return [...rows];
  const options = col.options ?? [];
  const numberKey = (row: Row): number => {
    const value = row[col.id];
    if (col.type === "check") return isTicked(value) ? 1 : 0;
    if (col.type === "select") {
      const index = options.findIndex((option) => isValue(value, option));
      // A value the options no longer list goes last.
      return index === -1 ? options.length : index;
    }
    return Number(value) || 0;
  };
  const textKey = (row: Row): string => String(row[col.id] ?? "").toLowerCase();
  const compare = <T extends number | string>(left: T, right: T): number => {
    if (left < right) return -order.dir;
    if (left > right) return order.dir;
    return 0;
  };
  const isNumeric = col.type === "check" || col.type === "select" || col.type === "number";
  const byNumber = (left: Row, right: Row): number => compare(numberKey(left), numberKey(right));
  const byText = (left: Row, right: Row): number => compare(textKey(left), textKey(right));

  return rows.toSorted(isNumeric ? byNumber : byText);
}

// Filtering exposes a matching child even when its parent is collapsed, and carries its
// ancestors along as context. Sorting is applied among siblings instead of flattening the
// tree, so a child never drifts away from its parent.
function tableRows(sheet: Sheet): VisibleTreeRow<Row>[] {
  const isFiltering = Boolean(needle());
  return flattenTreeRows({
    filtering: isFiltering,
    matches: visible(sheet),
    rows: sheet.rows,
    sortRows: (rows) => sortRows(sheet, rows),
  });
}

function navCell(event: KeyboardEvent, direction: 1 | -1): void {
  // An arrow key left to a number field steps its value, also where there is no row to move to.
  if (event.target instanceof HTMLInputElement && event.target.type === "number")
    event.preventDefault();
  const td = event.target instanceof Element ? event.target.closest("td") : undefined;
  if (!td) return;
  const tr = present(td.parentElement);
  const column = [...tr.children].indexOf(td);
  const rows = [...present(tr.parentElement).children];
  const next = rows[rows.indexOf(tr) + direction];
  const field = next?.children[column]?.querySelector("input,select,textarea");
  if (!(field instanceof HTMLElement)) return;
  event.preventDefault();
  field.focus();
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
}

// How far a row's name stands in: the room for the toggle, and a step for each level above it.
const TREE_GUTTER = 18;
const TREE_STEP = 16;

const isCollapsed = (row: Row): boolean => Boolean(row.collapsed);

function treeToggle(sheet: Sheet, row: Row, childCount: number): HTMLButtonElement {
  const action = isCollapsed(row) ? "Expand" : "Collapse";
  const title = `${action} ${String(childCount)} sub-row${childCount === 1 ? "" : "s"}`;
  const toggle = actionButton({
    cls: "treetoggle",
    run: (event) => {
      event.stopPropagation();
      toggleRow(sheet, row);
    },
    text: isCollapsed(row) ? "▸" : "▾",
    title,
  });
  toggle.type = "button";
  setLabel(toggle, title);
  toggle.setAttribute("aria-expanded", String(!isCollapsed(row)));
  return toggle;
}

function treeCell(sheet: Sheet, tree: TreeRow, node: HTMLElement): HTMLElement {
  const branch = element("span", `treebranch${tree.depth > 0 ? " child" : ""}`);
  branch.style.width = `${String(TREE_GUTTER + tree.depth * TREE_STEP)}px`;
  branch.append(
    tree.childCount > 0
      ? treeToggle(sheet, tree.row, tree.childCount)
      : element("span", "treespacer"),
  );
  const wrap = element("div", "treecell");
  wrap.append(branch, node);
  return wrap;
}

// Words a text column can hold for "not done" before it is retyped to check.
const UNTICKED = new Set(["", "0", "false", "no"]);
const isTicked = (value: Cell): boolean => !UNTICKED.has(linkText(value).trim().toLowerCase());

function checkInput(row: Row, column: Column): HTMLInputElement {
  const input = element("input");
  input.type = "checkbox";
  input.checked = isTicked(row[column.id]);
  input.addEventListener("change", () => {
    mutate(() => {
      row[column.id] = input.checked;
    });
  });
  return input;
}

function selectPicker(row: Row, column: Column): HTMLDivElement {
  const pill = element("span", "pill", textOr(row[column.id], "—"));
  pill.append(element("span", "caret", "▾"));
  paint(pill, row[column.id]);
  const choices = column.options ?? [];
  const select = element("select");
  select.append(new Option("—", ""), ...choices.map((option) => new Option(option, option)));
  select.value = String(row[column.id] ?? "");
  setLabel(select, column.name);
  select.addEventListener("change", () => {
    mutate(() => {
      row[column.id] = select.value;
    });
  });
  const wrap = element("div", "picker");
  wrap.append(pill, select);
  return wrap;
}

// Health dot: the row a link points at exists but is not done, so the linking row is blocked.
function blockerState(target: Sheet | undefined, value: Cell): Cell {
  if (!target || !isSet(value)) return undefined;
  const tp = primaryText(target);
  const tsc = stateCol(target);
  const trow = target.rows.find((other) => linkText(other[present(tp).id]) === linkText(value));
  const st = trow && tsc ? trow[tsc.id] : undefined;
  return isSet(st) && !isDone(st) ? st : undefined;
}

// What a link cell shows: the name it holds, the sheet that name is looked up in, and whether it
// leads nowhere or to a row that is not done.
interface Link {
  readonly column: Column;
  readonly value: string | number | boolean;
  readonly target: Sheet | undefined;
  readonly names: readonly string[];
  readonly isDangling: boolean;
  readonly warnState: Cell;
}

function linkIn(row: Row, column: Column): Link {
  const value = or(row[column.id], "");
  const names = referenceValues(column.ref);
  const target = loadedBoard().sheets.find((other) => other.id === column.ref);
  const isDangling = isSet(value) && !names.includes(linkText(value));
  const warnState = isDangling ? undefined : blockerState(target, value);
  return { column, isDangling, names, target, value, warnState };
}

function linkTitle({ column, isDangling, target, value, warnState }: Link): string {
  if (isDangling) return `“${String(value)}” not found in ${String(target?.name ?? column.ref)}`;
  if (isSet(warnState)) return `blocked · ${String(warnState)}`;
  if (target) return `open in ${target.name}`;
  return "";
}

function linkChip(link: Link): HTMLSpanElement {
  const { isDangling, value, warnState } = link;
  const emptyClass = isSet(value) ? "" : " unset";
  const chip = element("span", `refchip${isDangling ? " dangling" : emptyClass}`);
  if (isSet(warnState)) {
    const dot = element("i", "dot");
    dot.style.background = swatch(warnState).fg;
    dot.title = `blocker is “${String(warnState)}” — not done yet`;
    chip.append(dot);
  }
  chip.append(textOr(value, "link…"));
  chip.title = linkTitle(link);
  return chip;
}

function linkPicker({ column, isNaming, row, sheet }: CellAt, link: Link): HTMLSelectElement {
  const { isDangling, names, value } = link;
  // Every ref cell listing every target row made each render quadratic in the rows, so the
  // picker holds only its own value until it is focused, which opening it by mouse or key does.
  const picker = element("select");
  const fill = (options: readonly string[]): void => {
    picker.replaceChildren(
      new Option("—", ""),
      ...options.map((option) => new Option(option, option)),
    );
    picker.value = String(value);
  };
  fill(isDangling || !isSet(value) ? [] : [linkText(value)]);
  picker.addEventListener("focus", () => {
    fill(names);
  });
  setLabel(picker, column.name);
  picker.addEventListener("change", () => {
    const from = row[column.id];
    let left = 0;
    mutate(() => {
      row[column.id] = picker.value;
      // The link a sheet is named by: picking another one renames the row.
      if (isNaming) left = settleRename({ col: column, from, row, sheet });
    });
    noteLinksLeft(left, from);
  });
  return picker;
}

function referenceCell(at: CellAt): HTMLDivElement {
  const { column, row } = at;
  const link = linkIn(row, column);
  const wrap = element("div", "picker");
  wrap.style.cssText = "flex:1;min-width:0";
  wrap.append(linkChip(link), linkPicker(at, link));
  const box = element("div", "refcell");
  box.append(wrap);
  if (!isSet(link.value)) return box;
  box.append(
    actionButton({
      cls: `jump${link.isDangling ? " dangling" : ""}`,
      run: (event) => {
        event.stopPropagation();
        jumpTo(column.ref, link.value);
      },
      text: "↗",
      title: linkTitle(link),
    }),
  );
  return box;
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

// An <input> drops line breaks, so a value that has any is edited in a textarea, one row per line.
function textField(value: string, cls = ""): TextField {
  if (!value.includes("\n")) {
    const input = element("input", cls);
    input.type = "text";
    input.value = value;
    return input;
  }
  const area = element("textarea", cls);
  area.value = value;
  const fit = (): void => {
    area.rows = area.value.split("\n").length;
  };
  fit();
  area.addEventListener("input", fit);
  return area;
}

// The number a number input would read from this text, judged by such an input itself so the
// cell shows and stores the same thing.
const asNumber = (text: string): number | undefined => {
  const probe = element("input");
  probe.type = "number";
  probe.value = text;
  return text !== "" && probe.value === text ? probe.valueAsNumber : undefined;
};

// A number column's cell. A value that is no number, left by retyping the column, shows as the
// text it is rather than as a blank number field.
function numberField(value: Cell): HTMLInputElement {
  const text = String(value ?? "");
  const input = element("input", "flat");
  input.type = text === "" || asNumber(text) !== undefined ? "number" : "text";
  input.value = text;
  return input;
}

// A caret on the field's first line (up) or last line (down) leaves it with that arrow key.
const isAtEdgeLine = (field: TextField, direction: 1 | -1): boolean => {
  if (field instanceof HTMLInputElement) return true;
  const { selectionEnd, selectionStart, value } = field;
  return direction < 0
    ? !value.slice(0, selectionStart).includes("\n")
    : !value.slice(selectionEnd).includes("\n");
};

// Saves what is typed into a cell as it is typed.
function storeTyping(input: TextField, { column, isNaming, row, sheet }: CellAt): void {
  // Snapshot on the first keystroke after focus, not on every one, so one typed edit is one
  // undo step. Not on focus itself: a field focused and left, as a new row's is, would add a
  // step that undoes nothing. The model updates live but we do NOT re-render — that would eat
  // the caret.
  let before: Cell = row[column.id];
  let hasSnapshot = false;
  input.addEventListener("focus", () => {
    hasSnapshot = false;
    before = row[column.id];
  });
  input.addEventListener("input", () => {
    // A partial or invalid number ("1e", "-") keeps the stored value until it is a number.
    if (input instanceof HTMLInputElement && input.validity.badInput) return;
    if (!hasSnapshot) snapshot();
    hasSnapshot = true;
    // A number column stores a number; cleared it stores "", as a cleared text cell does, and
    // text that is no number (typed into a cell shown as text) stays text.
    row[column.id] =
      column.type === "number" ? (asNumber(input.value) ?? input.value) : input.value;
    // A link stores the target's primary text, so the rename has to be carried to every link to
    // the row. Same undo step as the rename itself: the snapshot predates the first keystroke.
    if (isNaming) state.rename ??= { col: column, from: before, row, sheet };
    save();
  });
  input.addEventListener("change", () => {
    finishRename();
    // Committed: refresh anything derived from this text.
    renderSoon();
  });
  // A name typed and put back is no change to the browser, but the rename it began is over too.
  // Leaving the window blurs the field as well, but does not leave it.
  input.addEventListener("blur", () => {
    if (document.activeElement !== input) finishRename();
  });
}

// Enter adds a row, and the arrows move between rows.
function moveByKey(input: TextField, event: KeyboardEvent): void {
  // The key belongs to the input method
  if (event.isComposing) return;
  switch (event.key) {
    case "Enter": {
      // Shift+Enter breaks a line in a multi-line cell; Enter still adds a row everywhere.
      if (event.shiftKey && input instanceof HTMLTextAreaElement) break;
      event.preventDefault();
      // Commits the name first, so that undoing the new row leaves its links whole
      input.blur();
      addRow();
      break;
    }
    case "ArrowDown": {
      if (isAtEdgeLine(input, 1)) navCell(event, 1);
      break;
    }
    case "ArrowUp": {
      if (isAtEdgeLine(input, -1)) navCell(event, -1);
      break;
    }
    // No default
  }
}

function textCell(at: CellAt): HTMLDivElement {
  const { column, isFirst, isNaming, row, sheet } = at;
  const input =
    column.type === "number"
      ? numberField(row[column.id])
      : textField(String(row[column.id] ?? ""), "flat");
  if (isFirst) input.placeholder = "—";
  setLabel(input, column.name);
  storeTyping(input, at);
  // Listened to as an HTMLElement: on the input-or-textarea union, TS types the event as Event.
  const field: HTMLElement = input;
  field.addEventListener("keydown", (event) => {
    moveByKey(input, event);
  });
  const box = element("div", "cellrow");
  box.append(input);
  const links = isNaming ? backlinksFor(sheet, row[column.id]) : undefined;
  if (links === undefined || links.count === 0) return box;
  box.append(
    actionButton({
      cls: "backlink",
      run: () => {
        jumpTo(links.sheetId, row[column.id]);
      },
      text: `↰ ${String(links.count)}`,
      title: links.title,
    }),
  );
  return box;
}

interface CellKind {
  readonly cls?: string;
  readonly draw: (at: CellAt) => HTMLElement;
}
const CELL_KINDS: Readonly<Record<CellType, CellKind>> = {
  check: { cls: "mid", draw: ({ column, row }) => checkInput(row, column) },
  number: { draw: textCell },
  ref: { draw: referenceCell },
  select: { cls: "pad", draw: ({ column, row }) => selectPicker(row, column) },
  text: { draw: textCell },
};

function cellNode(at: CellAt, tree: TreeRow): HTMLTableCellElement {
  const { column, isNaming, row, sheet } = at;
  const { cls, draw } = CELL_KINDS[column.type];
  const td = element("td", cls);
  td.dataset["colId"] = column.id;
  td.dataset["field"] = fieldKey(row, column);
  const node = draw(at);
  td.append(isNaming ? treeCell(sheet, tree, node) : node);
  return td;
}

// Asc -> desc -> off
function sortBy(col: Column): void {
  if (state.sort?.col !== col.id) state.sort = { col: col.id, dir: 1 };
  else if (state.sort.dir > 0) state.sort = { col: col.id, dir: -1 };
  else state.sort = undefined;
  render();
}

function headCell(col: Column): HTMLTableCellElement {
  const order = state.sort?.col === col.id ? state.sort : undefined;
  const th = element("th", order ? "sorted" : "");
  if (isSet(col.w)) th.style.minWidth = `${String(col.w)}px`;
  th.title = "click to sort";
  const label = element("span", "h", col.name);
  label.append(element("span", "mark", TYPEMARK[col.type] || ""));
  if (order) label.append(element("span", "dir", order.dir > 0 ? "▲" : "▼"));
  label.append(
    actionButton({
      cls: "pencil",
      run: (event) => {
        event.stopPropagation();
        openCol(col);
      },
      text: "✎",
      title: "edit column",
    }),
  );
  th.append(label);
  th.addEventListener("click", () => {
    sortBy(col);
  });
  return th;
}

function tableHead(sheet: Sheet): HTMLTableSectionElement {
  const hr = element("tr");
  hr.append(
    element("th", "grip"),
    ...sheet.columns.map((col) => headCell(col)),
    element("th", "grip"),
  );
  const thead = element("thead");
  thead.append(hr);
  return thead;
}

// Head first, even with nothing under it. The columns are the whole point of a sheet that has no
// rows yet -- a fresh one, or a duplicate taken as a template -- and hiding them behind the
// placeholder reads as "the columns are gone".
function emptyTable(sheet: Sheet, panel: HTMLElement): void {
  const head = element("table");
  head.append(tableHead(sheet));
  const empty = element("div", "empty");
  empty.append(
    element("i", "", "∅"),
    element("p", "", needle() ? "nothing matches that filter" : "this sheet is empty"),
  );
  if (!needle())
    empty.append(actionButton({ cls: "primary", run: addRow, text: "+ add first row" }));
  panel.append(head, empty);
}

// The table a row is drawn into: its shape, the order its rows are shown in, and the number each
// row has in the sheet itself.
interface TableAt {
  readonly shape: Caps;
  readonly ids: readonly string[];
  readonly rowNumbers: ReadonlyMap<Row, number>;
}

function rowActions(sheet: Sheet, row: Row): HTMLTableCellElement {
  const add = actionButton({
    cls: "rowadd",
    run: () => {
      addSubRow(sheet, row);
    },
    text: "+",
    title: "add sub-row",
  });
  setLabel(add, "Add sub-row");
  const del = actionButton({
    cls: "rowdel",
    run: () => {
      deleteRows(sheet, [row.id]);
    },
    text: "✕",
    title: "delete row",
  });
  setLabel(del, "Delete row");
  const td = element("td", "mid rowactions");
  td.dataset["field"] = fieldKey(row);
  td.append(add, del);
  return td;
}

function tableRow({ ids, rowNumbers, shape }: TableAt, tree: TreeRow): HTMLTableRowElement {
  const { pt, sheet } = shape;
  const { row } = tree;
  const isPicked = isSelected(row.id);
  const classes = [
    isPicked ? "picked" : "",
    tree.depth > 0 ? "subrow" : "",
    needle() && !tree.matched ? "tree-context" : "",
  ].filter(Boolean);
  const tr = element("tr", classes.join(" "));
  tr.dataset["rowId"] = row.id;
  const grip = element("td", "grip", isPicked ? "✓" : String(rowNumbers.get(row)));
  grip.title = "select row · shift-click for range";
  grip.addEventListener("click", (event) => {
    toggleSel(row.id, ids, event.shiftKey);
  });
  const cells = sheet.columns.map((column, index) =>
    cellNode({ column, isFirst: index === 0, isNaming: column === pt, row, sheet }, tree),
  );
  tr.append(grip, ...cells, rowActions(sheet, row));
  return tr;
}

// A selected row the filter hides would still take bulk actions it is not shown under.
function dropHiddenFromSelection(shownIds: readonly string[]): void {
  const { selection } = state;
  if (!selection) return;
  const kept = new Set(shownIds.filter((id) => selection.has(id)));
  if (kept.size === selection.size) return;
  storeSel(kept);
  state.selAnchor = undefined;
}

function renderTable(shape: Caps, main: HTMLElement): void {
  const { sheet } = shape;
  const rows = tableRows(sheet);
  const ids = rows.map(({ row }) => row.id);
  dropHiddenFromSelection(ids);
  if (state.selection) main.append(bulkBar(shape, state.selection));

  const panel = element("div", "panel");
  if (rows.length === 0) emptyTable(sheet, panel);
  else {
    const rowNumbers = new Map(sheet.rows.map((row, index) => [row, index + 1]));
    const tbody = element("tbody");
    for (const tree of rows) tbody.append(tableRow({ ids, rowNumbers, shape }, tree));
    const table = element("table");
    table.append(tableHead(sheet), tbody);
    panel.append(table);
  }
  main.append(panel, tableFoot(sheet));
}

function tableFoot(sheet: Sheet): HTMLDivElement {
  const foot = element("div", "foot");
  foot.append(
    actionButton({ run: addRow, text: "+ row" }),
    actionButton({
      run: () => {
        openCol();
      },
      text: "+ column",
    }),
    actionButton({
      run: () => {
        renameSheet(sheet);
      },
      text: "rename sheet",
    }),
    actionButton({
      run: () => {
        dupSheet(sheet);
      },
      text: "duplicate sheet",
      title: "a new sheet with these columns and no rows",
    }),
    actionButton({
      cls: "del",
      run: () => {
        delSheet(sheet);
      },
      text: "delete sheet",
    }),
    element(
      "span",
      "hint",
      "row + adds a sub-row · click a row number to select · ⌘Z undo · ↑↓ move",
    ),
  );
  return foot;
}

function toggleSel(rowId: string, ids: readonly string[], isShiftClick: boolean): void {
  const next = new Set(state.selection);
  // By id, because sorting moves the row. One that is no longer drawn starts no range.
  const anchor = ids.findIndex((id) => id === state.selAnchor);
  if (isShiftClick && anchor !== -1) {
    const index = ids.indexOf(rowId);
    const range = ids.slice(Math.min(anchor, index), Math.max(anchor, index) + 1);
    for (const id of range) next.add(id);
  } else {
    if (isSelected(rowId)) next.delete(rowId);
    else next.add(rowId);
    state.selAnchor = rowId;
  }
  storeSel(next);
  render();
}

function stateButtons(sheet: Sheet, sc: Column): HTMLDivElement {
  const states = element("div", "states");
  const options = sc.options ?? [];
  for (const option of options) {
    const button = actionButton({
      run: () => {
        mutate(() => {
          for (const row of sheet.rows) if (isSelected(row.id)) row[sc.id] = option;
        });
      },
      text: option,
    });
    paint(button, option);
    states.append(button);
  }
  return states;
}

function bulkBar({ sc, sheet }: Caps, selection: Selection): HTMLDivElement {
  const bar = element("div");
  bar.id = "bulk";
  bar.append(
    element("span", "count", `${String(selection.size)} selected`),
    element("span", "sep"),
  );
  if (sc) bar.append(element("span", "caps", "set state"), stateButtons(sheet, sc));
  bar.append(
    element("span", "grow"),
    actionButton({
      cls: "quiet",
      run: () => {
        openCopy(sheet);
      },
      text: "copy to…",
      title: "copy these rows into another sheet",
    }),
    actionButton({
      cls: "danger",
      run: () => {
        deleteRows(sheet, [...present(state.selection)]);
      },
      text: "delete",
    }),
    actionButton({
      cls: "quiet",
      run: () => {
        state.selection = undefined;
        state.selAnchor = undefined;
        render();
      },
      text: "clear",
    }),
  );
  return bar;
}

// ================= board =================
function metaTag(row: Row, column: Column): HTMLSpanElement | undefined {
  const value = row[column.id];
  if (column.type === "check") {
    const isOn = isTicked(value);
    const tag = element("span", "tag", `${isOn ? "✓ " : "○ "}${column.name}`);
    tag.style.color = isOn ? TEXT : FAINT;
    return tag;
  }
  if (!isSet(value)) return undefined;
  const tag = element("span", "tag", value);
  paint(tag, value);
  return tag;
}

// What every column of a board shares.
interface BoardAt {
  readonly sheet: Sheet;
  readonly pt: Column;
  readonly sc: Column;
  readonly metaCols: readonly Column[];
}

function boardCard(row: Row, { metaCols, pt }: BoardAt, colour: string): HTMLDivElement {
  const card = element("div", "card");
  card.draggable = true;
  card.style.borderLeftColor = colour;
  card.append(element("div", "title", textOr(row[pt.id], "untitled")));
  const tags = metaCols.map((column) => metaTag(row, column)).filter((tag) => tag !== undefined);
  if (tags.length > 0) {
    const meta = element("div", "meta");
    meta.append(...tags);
    card.append(meta);
  }
  card.addEventListener("dragstart", (event) => {
    state.dragId = row.id;
    card.classList.add("dragging");
    const transfer = present(event.dataTransfer);
    transfer.effectAllowed = "move";
    transfer.setData("text/plain", row.id);
  });
  card.addEventListener("dragend", () => {
    state.dragId = undefined;
    card.classList.remove("dragging");
  });
  return card;
}

// One column of the board: the state its cards have, what it is called, and the cards.
interface Lane {
  readonly value: string;
  readonly label: string;
  readonly cards: readonly Row[];
}

function laneHead({ pt, sc, sheet }: BoardAt, { cards, label, value }: Lane): HTMLDivElement {
  const colours = swatch(value);
  const dot = element("span", "dot");
  dot.style.background = colours.fg;
  dot.style.boxShadow = `0 0 0 3px ${colours.bg}`;
  const head = element("div", "bhead");
  head.append(
    dot,
    element("span", "label", label),
    element("span", "n", String(cards.length)),
    actionButton({
      cls: "add",
      run: () => {
        // A blank card cannot match an active filter; clear it, as the table's "+ row" does.
        state.query = "";
        mutate(() => {
          // The state last: a sheet without a text column is named by the state column itself.
          sheet.rows.push({ id: uid(), [pt.id]: "", [sc.id]: value });
        });
      },
      text: "+",
      title: "add card",
    }),
  );
  return head;
}

function takeDrops(col: HTMLElement, { sc, sheet }: BoardAt, { cards, value }: Lane): void {
  col.addEventListener("dragover", (event) => {
    event.preventDefault();
    present(event.dataTransfer).dropEffect = "move";
    col.classList.add("over");
  });
  col.addEventListener("dragleave", () => {
    col.classList.remove("over");
  });
  col.addEventListener("drop", (event) => {
    event.preventDefault();
    col.classList.remove("over");
    // An empty id falls through to the drag payload too; the payload is read only then.
    const id = (state.dragId ?? "") || present(event.dataTransfer).getData("text/plain");
    const row = sheet.rows.find((other) => other.id === id);
    state.dragId = undefined;
    // A card already here stays as it is: in the trailing column that keeps a stray state.
    if (row && !cards.includes(row)) {
      mutate(() => {
        row[sc.id] = value;
      });
    }
  });
}

function boardLane(at: BoardAt, lane: Lane): HTMLDivElement {
  const { fg } = swatch(lane.value);
  const list = element("div", "bcards");
  list.append(...lane.cards.map((row) => boardCard(row, at, fg)));
  if (lane.cards.length === 0) list.append(element("div", "drop", "drop here"));
  const col = element("div", "bcol");
  col.append(laneHead(at, lane), list);
  takeDrops(col, at, lane);
  return col;
}

// A view's reason for showing nothing, one word of it in bold, and what to do about it.
function blankView(parts: readonly (Node | string)[], hint?: string): HTMLDivElement {
  const blank = element("div", "blank");
  blank.append(...parts);
  if (hint !== undefined) blank.append(element("small", "", hint));
  return blank;
}

function boardLanes(rows: readonly Row[], sc: Column): Lane[] {
  // A file can list one twice
  const options = [...new Set(sc.options)];
  const isIn = (row: Row, option: string): boolean => isValue(row[sc.id], option);
  const lanes = options.map((option) => ({
    cards: rows.filter((row) => isIn(row, option)),
    label: option,
    value: option,
  }));
  // Every row no option column holds -- no state, or one the options no longer list -- so that
  // no card silently drops off the board. A card dropped here loses its state.
  const others = rows.filter((row) => options.every((option) => !isIn(row, option)));
  return others.length > 0 ? [...lanes, { cards: others, label: "—", value: "" }] : lanes;
}

const MAX_META = 3;

function renderBoard({ pt, sc, sheet }: Caps, main: HTMLElement): void {
  // A state column means the sheet has columns, so it has a primary one too.
  if (!sc || !pt) {
    main.append(
      blankView(
        ["this sheet has no ", element("b", "", "select"), " column to group by."],
        "add one (e.g. “State”) to unlock the board.",
      ),
    );
    return;
  }
  if ((sc.options ?? []).length === 0 && sheet.rows.length === 0) {
    main.append(
      blankView(
        [element("b", "", sc.name), " has no options yet, so the board has no columns."],
        "edit the column in the table view to add some.",
      ),
    );
    return;
  }
  const metaCols = sheet.columns
    .filter((column) => column !== sc && column !== pt)
    .filter((column) => column.type === "select" || column.type === "check")
    .slice(0, MAX_META);
  const at = { metaCols, pt, sc, sheet };
  const board = element("div");
  board.id = "board";
  board.append(...boardLanes(visible(sheet), sc).map((lane) => boardLane(at, lane)));
  main.append(board);
}

// ================= day / timeline =================
const RAMP = ["205", "150", "42", "285", "250"];
const slotHue = (index: number): string => present(RAMP[index % RAMP.length]);

// What every section of the day view shares.
interface DayAt {
  readonly pt: Column;
  readonly slotCols: readonly Column[];
  readonly grid: string;
}

function slotHeads({ grid, slotCols }: DayAt): HTMLDivElement {
  const hdr = element("div", "dgrid");
  hdr.style.cssText = grid;
  hdr.append(element("div", "who", "who"));
  for (const [index, col] of slotCols.entries()) {
    const heading = element("div", "slot", col.name);
    heading.style.color = `hsl(${slotHue(index)} 55% ${state.isDark ? "68%" : "30%"})`;
    heading.style.background = `hsl(${slotHue(index)} 55% 50% / .08)`;
    hdr.append(heading);
  }
  return hdr;
}

function slotCell(row: Row, col: Column, rowName: string): HTMLDivElement {
  const input = textField(textOr(row[col.id], ""));
  input.placeholder = "—";
  setLabel(input, `${rowName} · ${col.name}`);
  // As in the table: one undo step per typed edit, taken at its first keystroke.
  let hasSnapshot = false;
  input.addEventListener("focus", () => {
    hasSnapshot = false;
  });
  input.addEventListener("input", () => {
    if (!hasSnapshot) snapshot();
    hasSnapshot = true;
    row[col.id] = input.value;
    save();
  });
  const box = element("div", "cell");
  box.dataset["field"] = fieldKey(row, col);
  box.append(input);
  return box;
}

function dayLine({ grid, pt, slotCols }: DayAt, row: Row): HTMLDivElement {
  const line = element("div", "dgrid");
  line.style.cssText = grid;
  line.append(element("div", "name", textOr(row[pt.id], "—")));
  for (const [index, col] of slotCols.entries()) {
    const box = slotCell(row, col, textOr(row[pt.id], "row"));
    const input = box.querySelector<HTMLElement>("input, textarea");
    if (input) input.style.borderLeft = `2px solid hsl(${slotHue(index)} 55% 50% / .35)`;
    line.append(box);
  }
  return line;
}

// `day` is "" for the rows on no listed day.
function daySection(at: DayAt, day: string, rows: readonly Row[]): HTMLDivElement {
  const pill = element("span", "chip", day || "unscheduled");
  paint(pill, day);
  const head = element("div", "dhead");
  head.append(
    pill,
    element("span", "count", `${String(rows.length)} ${day ? "scheduled" : "without a day"}`),
  );
  const panel = element("div", "panel");
  panel.append(element("div", "dband"), slotHeads(at), ...rows.map((row) => dayLine(at, row)));
  const section = element("div", "dsec");
  section.append(head, panel);
  return section;
}

function renderDay(shape: Caps, main: HTMLElement): void {
  const { sheet, slotCols } = shape;
  // The day view is offered only for a sheet with a day column, so both of these exist.
  const dayCol = present(shape.dayCol);
  const pt = present(shape.pt);
  const grid = `display:grid;grid-template-columns:170px repeat(${String(slotCols.length)},minmax(122px,1fr))`;
  const at = { grid, pt, slotCols };
  const box = element("div");
  box.id = "day";

  const days = dayCol.options ?? [];
  const shown = visible(sheet);
  const isOn = (row: Row, day: string): boolean => isValue(row[dayCol.id], day);
  for (const day of days) {
    const onDay = shown.filter((row) => isOn(row, day));
    if (onDay.length > 0) box.append(daySection(at, day, onDay));
  }
  // No day, or one the options no longer list: still shown, so that no row silently drops out.
  const unscheduled = shown.filter((row) => days.every((day) => !isOn(row, day)));
  if (unscheduled.length > 0) box.append(daySection(at, "", unscheduled));
  main.append(box);
}

// ================= relations =================
// done = 1, in-progress = ½, everything else 0 — averaged over the non-state selects.
const HALF_DONE = 0.5;
const IN_PROGRESS = new Set(["partial", "building", "wip", "fixing", "doing"]);
const score = (value: Cell): number => {
  const word = textOr(value, "").toLowerCase();
  if (isDone(word)) return 1;
  return IN_PROGRESS.has(word) ? HALF_DONE : 0;
};

// A ring filled to a percentage, with the figure in its hole.
function progressRing(pct: number, ringStyle: string, holeStyle: string): HTMLDivElement {
  const ring = element("div", "ring");
  ring.style.cssText = ringStyle;
  const hole = element("i", "", `${String(pct)}%`);
  hole.style.cssText = holeStyle;
  ring.append(hole);
  return ring;
}

function castHead(name: string, stateV: Cell, pct: number): HTMLDivElement {
  const colour = isSet(stateV) ? swatch(stateV).fg : "var(--brand)";
  const who = element("div");
  who.style.cssText = "flex:1;min-width:0";
  who.append(element("div", "name", name));
  if (isSet(stateV)) {
    const pill = element("span", "statepill", stateV);
    paint(pill, stateV);
    who.append(pill);
  }
  const head = element("div", "chead");
  head.append(
    progressRing(
      pct,
      `width:48px;height:48px;background:conic-gradient(${colour} ${String(pct)}%, var(--line) 0)`,
      "width:37px;height:37px;font-size:10px;color:var(--text)",
    ),
    who,
  );
  return head;
}

function aspectLine(row: Row, col: Column): HTMLDivElement {
  const value = or(row[col.id], "none");
  const isNone = value === "none";
  const fill = element("i");
  fill.style.width = `${String(percentOf(score(value), 1))}%`;
  fill.style.background = isNone ? "var(--line2)" : swatch(value).fg;
  const bar = element("div", "bar");
  bar.append(fill);
  const tag = element("span", "val", value);
  paint(tag, isNone ? "" : value);
  const line = element("div", "aspect");
  line.append(element("span", "lbl", col.name), bar, tag);
  return line;
}

// Every row in any sheet whose ref column points at this one, in sheet, column and row order.
const referrers = (sheet: Sheet, name: string): { sheet: Sheet; row: Row }[] =>
  loadedBoard().sheets.flatMap((other) =>
    other.columns
      .filter((col) => col.type === "ref" && col.ref === sheet.id)
      .flatMap((col) =>
        other.rows
          .filter((rr) => linkText(rr[col.id]) === name)
          .map((row) => ({ row, sheet: other })),
      ),
  );

interface Appearance {
  readonly sheet: Sheet;
  readonly desc: string;
}

// "appears in" -- one link per sheet and description.
function appearsIn(source: Sheet, name: string): Appearance[] {
  const links = new Map<string, Appearance>();
  for (const { sheet, row } of referrers(source, name)) {
    const dc = sheet.columns.find((candidate) => candidate.type === "text");
    const desc = dc ? textOr(row[dc.id], "").trim() : "";
    const key = `${sheet.id}|${desc}`;
    if (!links.has(key)) links.set(key, { desc, sheet });
  }
  return Array.from(links, ([, link]) => link);
}

function appearsBox(links: readonly Appearance[], name: string): HTMLDivElement {
  const row = element("div", "row");
  for (const { desc, sheet } of links) {
    const button = actionButton({
      run: () => {
        jumpTo(sheet.id, name);
      },
      title: `open in ${sheet.name}`,
    });
    button.append(element("b", "", sheet.name), desc || "—");
    row.append(button);
  }
  const box = element("div", "appears");
  box.append(element("div", "caps", "appears in"), row);
  return box;
}

// How far along a row is over these columns, as a percentage.
const aspectShare = (row: Row, aspectCols: readonly Column[]): number => {
  const sum = aspectCols.reduce((total, column) => total + score(row[column.id]), 0);
  return aspectCols.length > 0 ? percentOf(sum, aspectCols.length) : 0;
};

function renderRelations({ pt, sc, selCols, sheet }: Caps, main: HTMLElement): void {
  // Relations need three select columns, so the sheet has a primary column.
  const nameCol = present(pt);
  const aspectCols = selCols.filter((candidate) => candidate !== sc);
  const noteCol = sheet.columns.find(
    (candidate) => candidate.type === "text" && /desc|note/iv.test(candidate.name),
  );
  const grid = element("div");
  grid.id = "cast";
  for (const row of visible(sheet)) {
    const name = textOr(row[nameCol.id], "—");
    const aspects = element("div", "aspects");
    aspects.append(...aspectCols.map((col) => aspectLine(row, col)));
    const card = element("div", "ccard");
    card.append(castHead(name, sc && row[sc.id], aspectShare(row, aspectCols)), aspects);
    const links = appearsIn(sheet, name);
    if (links.length > 0) card.append(appearsBox(links, name));
    const note = noteCol ? textOr(row[noteCol.id], "") : "";
    if (note) card.append(element("div", "desc", note));
    grid.append(card);
  }
  main.append(grid);
}

// ================= dependency graph =================
const NW = 194;
const NH = 58;
const GX = 250;
const GY = 76;
const PX = 12;
const PY = 12;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Edge {
  readonly from: Point;
  readonly to: Point;
  readonly blocker: Row;
}

interface GraphLayout {
  readonly pos: ReadonlyMap<string, Point>;
  readonly width: number;
  readonly height: number;
}

type FindBlocker = (row: Row) => Row | undefined;

// Depth = longest chain of blockers behind a row; a cycle stops at 0 rather than recursing
// forever.
function graphDepths(rows: readonly Row[], blockerOf: FindBlocker): ReadonlyMap<string, number> {
  const depth = new Map<string, number>();
  const walk = (row: Row, seen: Set<string>): number => {
    const known = depth.get(row.id);
    if (known !== undefined) return known;
    if (seen.has(row.id)) return 0;
    seen.add(row.id);
    const blocker = blockerOf(row);
    const level = blocker && blocker !== row ? walk(blocker, seen) + 1 : 0;
    depth.set(row.id, level);
    return level;
  };
  for (const row of rows) walk(row, new Set());
  return depth;
}

function graphLayout(rows: readonly Row[], blockerOf: FindBlocker): GraphLayout {
  const depth = graphDepths(rows, blockerOf);
  const pos = new Map<string, Point>();
  // How many rows each level holds so far; the next one goes below them.
  const filled = new Map<number, number>();
  for (const row of rows) {
    const level = depth.get(row.id) ?? 0;
    const index = filled.get(level) ?? 0;
    filled.set(level, index + 1);
    pos.set(row.id, { x: PX + level * GX, y: PY + index * GY });
  }
  const maxLevel = Math.max(0, ...filled.keys());
  const maxRows = Math.max(1, ...filled.values());
  return {
    height: PY * 2 + (maxRows - 1) * GY + NH,
    pos,
    width: PX * 2 + maxLevel * GX + NW,
  };
}

const graphEdges = (
  rows: readonly Row[],
  blockerOf: FindBlocker,
  pos: GraphLayout["pos"],
): Edge[] => {
  const edges: Edge[] = [];
  for (const row of rows) {
    const blocker = blockerOf(row);
    const from = blocker && pos.get(blocker.id);
    const to = pos.get(row.id);
    if (from && to && blocker !== row) edges.push({ blocker, from, to });
  }
  return edges;
};

function graphNode({ pt, sc, sheet }: Caps, row: Row, point: Point): HTMLButtonElement {
  const nameCol = present(pt);
  const st = sc && row[sc.id];
  const node = actionButton({
    cls: "node",
    run: () => {
      jumpTo(sheet.id, row[nameCol.id]);
    },
  });
  node.style.left = `${String(point.x)}px`;
  node.style.top = `${String(point.y)}px`;
  node.style.borderLeftColor = swatch(st).fg;
  node.append(element("span", "nm", textOr(row[nameCol.id], "—")));
  if (isSet(st)) {
    const pill = element("span", "st", st);
    paint(pill, st);
    node.append(pill);
  }
  return node;
}

const SVG = "http://www.w3.org/2000/svg";

function edgePath({ from, to }: Edge, isBlocked: boolean): SVGPathElement {
  const x1 = String(from.x + NW);
  const y1 = String(from.y + NH / 2);
  const x2 = String(to.x);
  const y2 = String(to.y + NH / 2);
  const mx = String((from.x + NW + to.x) / 2);
  const line = document.createElementNS(SVG, "path");
  line.setAttribute("d", `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", isBlocked ? BLOCKED : "var(--line2)");
  line.setAttribute("stroke-width", "2");
  return line;
}

// The graph is offered only for a sheet that links to itself, so both of these columns exist.
function blockerLookup({ pt, selfRef }: Caps, rows: readonly Row[]): FindBlocker {
  const nameCol = present(pt);
  const linkCol = present(selfRef);
  const byName = new Map<string, Row>();
  for (const row of rows) {
    const title = textOr(row[nameCol.id], "");
    if (title) byName.set(title, row);
  }
  return (row) => {
    const link = row[linkCol.id];
    return isSet(link) ? byName.get(String(link)) : undefined;
  };
}

function drawGraph(
  shape: Caps,
  { height, pos, width }: GraphLayout,
  edges: readonly Edge[],
): HTMLElement {
  const { sc, sheet } = shape;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  // Without a state column no blocker can be done, so the edge counts as blocked.
  svg.append(...edges.map((edge) => edgePath(edge, !(sc && isDone(edge.blocker[sc.id])))));
  const wrap = element("div");
  wrap.id = "graphwrap";
  wrap.style.width = `${String(width)}px`;
  wrap.style.height = `${String(height)}px`;
  const nodes = visible(sheet).map((row) => graphNode(shape, row, present(pos.get(row.id))));
  wrap.append(svg, ...nodes);
  return wrap;
}

function renderGraph(shape: Caps, main: HTMLElement): void {
  const rows = visible(shape.sheet);
  const blockerOf = blockerLookup(shape, rows);
  const layout = graphLayout(rows, blockerOf);
  const edges = graphEdges(rows, blockerOf, layout.pos);

  const panel = element("div", "panel");
  main.append(panel);
  if (edges.length === 0) {
    const linkName = element("b", "", present(shape.selfRef).name);
    const reason = needle()
      ? ["no dependencies between the rows that match the filter."]
      : ["no dependencies yet — set a ", linkName, " link on a row to see the chain."];
    panel.append(blankView(reason));
    return;
  }
  panel.append(drawGraph(shape, layout, edges));
  main.append(
    element(
      "div",
      "note",
      "arrows point from blocker → dependent · pink = blocker not done · click a node to open it",
    ),
  );
}

// ================= overview =================
// A file that will not parse is there to be mended; one that is gone has to be found again.
const projectMeta = (project: Readonly<ProjectOverview>): string => {
  if (project.missing) return "file missing";
  if (project.invalid) return "invalid";
  return `${String(project.items)} items · ${String(project.sheets)} sheets`;
};

function projectCard(project: Readonly<ProjectOverview>, isActive: boolean): HTMLButtonElement {
  const hasNoBoard = project.missing || project.invalid;
  const button = element("button", `pcard${isActive ? " on" : ""}${hasNoBoard ? " gone" : ""}`);
  button.title = project.path;
  const nm = element("div", "nm");
  if (isActive) nm.append(element("i"));
  nm.append(project.name);
  button.append(nm, element("div", "meta", projectMeta(project)));
  // Another tab can have moved the server on: the project shown here then has to be opened again.
  if (!isActive || project.id !== state.registry.activeId) {
    button.addEventListener("click", () => {
      void switchProject(project.id);
    });
  }
  return button;
}

function projectSlot(project: Readonly<ProjectOverview>): HTMLDivElement {
  const isActive = project.id === state.projectId;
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

interface SheetProgress {
  readonly sheet: Sheet;
  readonly sc: Column | undefined;
  readonly options: readonly string[];
  readonly done: number;
  // Whether its state column has a done option, so that its rows count towards completion
  readonly isCompletable: boolean;
}

const sheetProgress = (sheet: Sheet): SheetProgress => {
  const sc = stateCol(sheet);
  const options = sc?.options ?? [];
  return {
    done: sc ? sheet.rows.filter((row) => isDone(row[sc.id])).length : 0,
    isCompletable: options.some((option) => isDone(option)),
    options,
    sc,
    sheet,
  };
};

// Completion over the sheets that can be completed.
function overallShare(cards: readonly SheetProgress[]): number {
  const counted = cards.filter(({ isCompletable }) => isCompletable);
  const total = counted.reduce((sum, { sheet }) => sum + sheet.rows.length, 0);
  const done = counted.reduce((sum, card) => sum + card.done, 0);
  return total > 0 ? percentOf(done, total) : 0;
}

// Rows whose link points at a row that is not done yet.
function blockedBy(sheet: Sheet, column: Column): ListEntry[] {
  const target = loadedBoard().sheets.find((other) => other.id === column.ref);
  const tsc = target && stateCol(target);
  if (!target || !tsc) return [];
  const tp = primaryText(target);
  const sp = primaryText(sheet);
  const blocked: ListEntry[] = [];
  for (const row of sheet.rows) {
    const value = row[column.id];
    const blocker = isSet(value)
      ? target.rows.find((other) => linkText(other[present(tp).id]) === linkText(value))
      : undefined;
    if (!blocker || isDone(blocker[tsc.id])) continue;
    blocked.push({
      name: row[present(sp).id],
      sheet,
      state: or(blocker[tsc.id], "?"),
      tail: `→ ${String(value)}`,
    });
  }
  return blocked;
}

const attentionEntries = (): ListEntry[] =>
  loadedBoard().sheets.flatMap((sheet) => {
    const sc = stateCol(sheet);
    const sp = primaryText(sheet);
    const rows = sc
      ? sheet.rows.filter((row) => BAD.has(textOr(row[sc.id], "").toLowerCase()))
      : [];
    return rows.map((row) => ({
      name: sp && row[sp.id],
      sheet,
      state: sc && row[sc.id],
      tail: sheet.name,
    }));
  });

function overallTile(overall: number): HTMLDivElement {
  const name = element("div", "", loadedBoard().project || "");
  name.style.cssText = "font-weight:600;font-size:15px";
  const caption = element("div", "", "overall completion");
  caption.style.cssText = "color:var(--muted);font-family:var(--mono);font-size:11px";
  const text = element("div");
  text.append(name, caption);
  const tile = element("div", "overall");
  tile.append(
    progressRing(
      overall,
      `width:70px;height:70px;background:conic-gradient(var(--brand) ${String(overall)}%, var(--line) 0)`,
      "width:54px;height:54px;font-size:15px",
    ),
    text,
  );
  return tile;
}

function countTile(label: string, count: number, colour: string): HTMLDivElement {
  const figure = element("div", "v", String(count));
  figure.style.color = colour;
  const tile = element("div", "tile");
  tile.append(figure, element("div", "k", label));
  return tile;
}

function dashTiles(overall: number, blocked: number, attention: number): HTMLDivElement {
  const { sheets } = loadedBoard();
  const items = sheets.reduce((total, sheet) => total + sheet.rows.length, 0);
  const tiles = element("div", "tiles");
  tiles.append(
    overallTile(overall),
    countTile("sheets", sheets.length, TEXT),
    countTile("items", items, TEXT),
    countTile("blocked", blocked, blocked > 0 ? BLOCKED : FAINT),
    countTile("needs attention", attention, attention > 0 ? "var(--warn)" : FAINT),
  );
  return tiles;
}

// One stripe per state, as wide as its share of the rows.
function stateStripes({ options, sheet }: SheetProgress, sc: Column): HTMLDivElement {
  const segs = element("div", "segs");
  for (const option of options) {
    const count = sheet.rows.filter((row) => isValue(row[sc.id], option)).length;
    if (count === 0) continue;
    const width = (count / sheet.rows.length) * PERCENT;
    const seg = element("div");
    seg.style.cssText = `height:100%;width:${String(width)}%;background:${swatch(option).fg}`;
    seg.title = `${option} · ${String(count)}`;
    segs.append(seg);
  }
  return segs;
}

function sheetCard(card: SheetProgress): HTMLButtonElement {
  const { done, isCompletable, sc, sheet } = card;
  const { length } = sheet.rows;
  const pct = isCompletable && length > 0 ? `${String(percentOf(done, length))}%` : "—";
  const top = element("div", "top");
  top.append(element("span", "nm", sheet.name), element("span", "pct", pct));
  const button = actionButton({
    cls: "scard",
    run: () => {
      openSheet(sheet.id);
      state.view = "table";
      render();
    },
  });
  button.append(top);
  if (sc && length > 0) button.append(stateStripes(card, sc));
  button.append(element("div", "rows", `${String(length)} rows`));
  return button;
}

function renderDash(main: HTMLElement): void {
  const { sheets } = loadedBoard();
  const cards = sheets.map((sheet) => sheetProgress(sheet));
  const blocked = sheets.flatMap((sheet) =>
    sheet.columns
      .filter((column) => column.type === "ref")
      .flatMap((column) => blockedBy(sheet, column)),
  );
  const attention = attentionEntries();

  const sheetGrid = element("div", "sheetgrid");
  sheetGrid.append(...cards.map((card) => sheetCard(card)));
  const perSheet = element("div");
  perSheet.append(element("div", "seccaps", "sheets"), sheetGrid);

  const lists = element("div", "lists");
  lists.append(
    listCard({
      colour: BLOCKED,
      emptyText: "nothing blocked — clear runway ✦",
      entries: blocked,
      title: "blocked",
    }),
    listCard({
      colour: "var(--warn)",
      emptyText: "all clear",
      entries: attention,
      title: "needs attention",
    }),
  );

  const box = element("div");
  box.id = "dash";
  box.append(
    projectsSection(),
    dashTiles(overallShare(cards), blocked.length, attention.length),
    perSheet,
    lists,
  );
  main.append(box);
}

interface EntryList {
  readonly title: string;
  readonly colour: string;
  readonly entries: readonly ListEntry[];
  readonly emptyText: string;
}

function entryButton(entry: ListEntry): HTMLButtonElement {
  const what = element("span", "what", textOr(entry.name, "—"));
  what.append(element("span", "", entry.tail));
  const chip = element("span", "chip", entry.state);
  paint(chip, entry.state);
  const button = actionButton({
    run: () => {
      jumpTo(entry.sheet.id, entry.name);
    },
  });
  button.append(what, chip);
  return button;
}

function listCard({ colour, emptyText, entries, title }: EntryList): HTMLDivElement {
  const dot = element("i");
  dot.style.background = colour;
  const top = element("div", "top");
  top.append(dot, element("span", "caps", title), element("span", "n", String(entries.length)));
  const items = element("div", "items");
  if (entries.length === 0) items.append(element("div", "none", emptyText));
  items.append(...entries.map((entry) => entryButton(entry)));
  const card = element("div", "list");
  card.append(top, items);
  return card;
}

// ================= render =================
// The table row drawn for this row id. Ids come from the file, so they are compared as strings
// rather than spliced into a selector.
const drawnRow = (rowId: string): HTMLElement | undefined =>
  [...document.querySelectorAll("#main tbody tr")].find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.dataset["rowId"] === rowId,
  );

// A redraw replaces every field, so each one that can hold the focus is named, and the one that
// had it gets it back by that name. Of a cell, the name is its row and column; of the buttons at
// the end of a row, the row alone.
const fieldKey = (row: Row, column?: Column): string =>
  JSON.stringify(column ? [row.id, column.id] : [row.id]);

// Told apart by kind, not by place: a redraw can put a button in front of the others.
const kindOf = (control: Element): string =>
  control instanceof HTMLButtonElement ? control.className : control.tagName;

interface TypingAt {
  readonly key: string | undefined;
  // Which of the field's controls: a cell can hold buttons beside its input
  readonly kind: string;
  // Of a text field
  readonly selection: readonly [start: number | null, end: number | null] | undefined;
}

function typingAt(): TypingAt | undefined {
  const active = document.activeElement;
  const field = active?.closest("[data-field]");
  if (!active || !(field instanceof HTMLElement)) return undefined;
  const at = { key: field.dataset["field"], kind: kindOf(active) };
  const isTextField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  return {
    ...at,
    selection: isTextField ? [active.selectionStart, active.selectionEnd] : undefined,
  };
}

function resumeTyping(at: TypingAt | undefined): void {
  if (!at) return;
  const field = [...document.querySelectorAll("[data-field]")].find(
    (node) => node instanceof HTMLElement && node.dataset["field"] === at.key,
  );
  const controls = field?.querySelectorAll<HTMLElement>("input, select, textarea, button") ?? [];
  const input = [...controls].find((control) => kindOf(control) === at.kind);
  if (!input) return;
  input.focus({ preventScroll: true });
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
  // A number field has no selection to restore, and setting one there throws.
  const canSelect = input.selectionStart !== null;
  if (canSelect && at.selection) input.setSelectionRange(...at.selection);
}

// Everything in the main area that scrolls on its own.
const scrollers = (): NodeListOf<Element> =>
  document.querySelectorAll("#main .panel, #board, .bcol");

const SURFACES: Readonly<Record<ViewId, (shape: Caps, main: HTMLElement) => void>> = {
  board: renderBoard,
  cast: renderRelations,
  day: renderDay,
  graph: renderGraph,
  table: renderTable,
};

function renderMain(shape: Caps): void {
  const surface = JSON.stringify([state.projectId, state.sheetId, state.view, state.dash]);
  const scroll =
    state.surface === surface
      ? {
          inner: Array.from(scrollers(), (node) => ({
            left: node.scrollLeft,
            top: node.scrollTop,
          })),
          windowX: window.scrollX,
          windowY: window.scrollY,
        }
      : undefined;
  const main = clear(required("#main", HTMLElement));
  if (state.dash) renderDash(main);
  else SURFACES[state.view](shape, main);

  state.surface = surface;
  if (!scroll) return;
  for (const [index, node] of scrollers().entries()) node.scrollTo(scroll.inner[index] ?? {});
  window.scrollTo(scroll.windowX, scroll.windowY);
}

// The page without a board: the reason in the main area, and the overview's projects to move on.
function renderLoadError(reason: string): void {
  const active = state.registry.projects.find((project) => project.id === state.projectId);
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

function render(): void {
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

// ================= actions =================
function focusRow(rowId: string): void {
  const field = drawnRow(rowId)?.querySelector("input, select");
  if (!(field instanceof HTMLElement)) return;
  field.focus();
  if (field instanceof HTMLInputElement) field.select();
}

function toggleRow(sheet: Sheet, row: Row): void {
  const isCollapsing = !isCollapsed(row);
  const hidden = rowFamilyIds(sheet, [row.id]);
  hidden.delete(row.id);
  mutate(() => {
    if (isCollapsing) row.collapsed = true;
    else delete row.collapsed;
    // A collapsed selected child would be invisible but still affected by bulk actions.
    if (!isCollapsing || !state.selection) return;
    const next = new Set(state.selection);
    for (const id of hidden) next.delete(id);
    storeSel(next);
    state.selAnchor = undefined;
  });
}

function addSubRow(sheet: Sheet, parent: Row): void {
  const family = rowFamilyIds(sheet, [parent.id]);
  let after = sheet.rows.indexOf(parent);
  for (const [index, row] of sheet.rows.entries()) {
    if (family.has(row.id)) after = Math.max(after, index);
  }
  const made: Row = { id: uid(), parentId: parent.id };
  // A blank row cannot match an active filter. Reveal it before rendering so focus has a
  // visible target and the add action never looks like it failed.
  state.query = "";
  // The filter also shows rows inside a collapsed branch, so every level above opens too.
  const byId = new Map(sheet.rows.map((row) => [row.id, row]));
  const opened = new Set<Row>();
  let above: Row | undefined = parent;
  while (above && !opened.has(above)) {
    opened.add(above);
    above = above.parentId === undefined ? undefined : byId.get(above.parentId);
  }
  mutate(() => {
    for (const row of opened) delete row.collapsed;
    sheet.rows.splice(after + 1, 0, made);
  });
  focusRow(made.id);
}

function deleteRows(sheet: Sheet, rowIds: readonly string[]): void {
  const requested = new Set(rowIds.filter((id) => sheet.rows.some((row) => row.id === id)));
  if (requested.size === 0) return;
  const family = rowFamilyIds(sheet, requested);
  const nested = [...family].filter((id) => !requested.has(id)).length;
  if (nested > 0) {
    const subject = requested.size === 1 ? "this row" : `${String(requested.size)} selected rows`;
    if (
      !confirm(`Delete ${subject} and ${String(nested)} nested sub-row${nested === 1 ? "" : "s"}?`)
    ) {
      return;
    }
  }
  mutate(() => {
    sheet.rows = sheet.rows.filter((row) => !family.has(row.id));
    if (state.selection) {
      const next = new Set(state.selection);
      for (const id of family) next.delete(id);
      storeSel(next);
    }
    state.selAnchor = undefined;
  });
}

function addRow(): void {
  const sheet = currentSheet();
  const made: Row = { id: uid() };
  state.query = "";
  // The palette offers this on the overview too, where no row shows
  state.dash = false;
  mutate(() => {
    sheet.rows.push(made);
  });
  focusRow(made.id);
}

// Puts a sheet on the board and opens it.
function placeSheet(sheet: Sheet): void {
  mutate(() => {
    loadedBoard().sheets.push(sheet);
  });
  openSheet(sheet.id);
  render();
}

function addSheet(): void {
  ask({
    done: (name) => {
      placeSheet(makeSheet(name, starterColumns()));
    },
    title: "New sheet name",
  });
}

// ---- copy rows into another sheet ----

// Columns are paired by name, so a row can cross into a sheet that is not shaped like its
// own. Whatever finds no name over there is dropped, and the dialog says so before you commit.
const pairKey = (column: Column): string => column.name.trim().toLowerCase();

function colPairs(from: Sheet, to: Sheet): { pairs: [string, string][]; dropped: string[] } {
  const there = new Map(to.columns.map((column) => [pairKey(column), column.id]));
  const pairs: [string, string][] = [];
  const dropped: string[] = [];
  for (const column of from.columns) {
    const hit = there.get(pairKey(column));
    if (hit === undefined) dropped.push(column.name);
    else pairs.push([column.id, hit]);
    // Taken: a second column of this name has nowhere to go
    there.delete(pairKey(column));
  }
  return { dropped, pairs };
}

function copyRowsTo(sheet: Sheet, to: Sheet): void {
  const { pairs } = colPairs(sheet, to);
  const originals = sheet.rows.filter((row) => isSelected(row.id));
  const copiedIds = new Map(originals.map((row) => [row.id, uid()]));
  const made = originals.map((item) => {
    const row: Row = { id: present(copiedIds.get(item.id)) };
    for (const [from, into] of pairs) if (item[from] !== undefined) row[into] = item[from];
    // Only a parent that is copied too has a copy to point at.
    const parentCopy = item.parentId === undefined ? undefined : copiedIds.get(item.parentId);
    if (parentCopy !== undefined) row.parentId = parentCopy;
    if (isCollapsed(item) && originals.some((other) => other.parentId === item.id))
      row.collapsed = true;
    return row;
  });
  // Land on the copies with them still selected: seeing the rows arrive beats being told they
  // did. Undo takes the whole paste back in one step.
  openSheet(to.id);
  storeSel(new Set(made.map((row) => row.id)));
  mutate(() => {
    to.rows.push(...made);
  });
}

function copyTarget(sheet: Sheet, to: Sheet): HTMLButtonElement {
  const { pairs, dropped } = colPairs(sheet, to);
  const carried = pairs.length;
  let hint = `${String(carried)}/${String(sheet.columns.length)} columns · drops ${dropped.join(", ")}`;
  if (dropped.length === 0) hint = `all ${String(carried)} columns carry`;
  if (carried === 0) hint = "no column names match";
  const button = actionButton({
    run: () => {
      required("#copyDlg", HTMLDialogElement).close();
      copyRowsTo(sheet, to);
    },
  });
  button.append(element("span", "nm", to.name), element("span", "cols", hint));
  // Nothing to carry means nothing but blank rows would land there.
  button.disabled = carried === 0;
  return button;
}

function openCopy(sheet: Sheet): void {
  const count = present(state.selection).size;
  required("#copyTitle", HTMLElement).textContent =
    `Copy ${String(count)} row${count === 1 ? "" : "s"} to…`;
  const others = loadedBoard().sheets.filter((other) => other.id !== sheet.id);
  const list = clear(required("#copyList", HTMLElement));
  if (others.length === 0) {
    list.append(element("div", "none", "there is no other sheet to copy into"));
  }
  list.append(...others.map((to) => copyTarget(sheet, to)));
  required("#copyDlg", HTMLDialogElement).showModal();
}

required("#copyCancel", HTMLElement).addEventListener("click", () => {
  required("#copyDlg", HTMLDialogElement).close();
});

function renameSheet(sheet: Sheet): void {
  ask({
    done: (name) => {
      mutate(() => {
        sheet.name = name;
      });
    },
    title: "Rename sheet",
    value: sheet.name,
  });
}

// Columns only, never rows. A ref column keeps pointing at the sheet it already pointed at:
// the link still means "a character", and re-aiming it at the empty copy would break it.
function dupSheet(sheet: Sheet): void {
  ask({
    done: (name) => {
      const columns = sheet.columns.map((column) => {
        // Fresh column ids: a column id is the key a cell lives under inside a row.
        const copy: Column = { ...column, id: uid() };
        if (column.options) copy.options = [...column.options];
        return copy;
      });
      placeSheet(makeSheet(name, columns));
    },
    hint: "same columns, no rows",
    title: "Duplicate sheet",
    value: `${sheet.name} copy`,
  });
}

function delSheet(sheet: Sheet): void {
  if (loadedBoard().sheets.length < 2) {
    alert("The last sheet stays.");
    return;
  }
  if (!confirm(`Delete the sheet “${sheet.name}” and its ${String(sheet.rows.length)} rows?`))
    return;
  mutate(() => {
    const board = loadedBoard();
    board.sheets = board.sheets.filter((other) => other !== sheet);
  });
  openSheet(present(loadedBoard().sheets[0]).id);
  render();
}

// ---- column editor ----
const COLTYPES: readonly (readonly [CellType, string])[] = [
  ["text", "text"],
  ["ref", "link"],
  ["select", "select"],
  ["number", "number"],
  ["check", "check"],
];

function openCol(column?: Column): void {
  const draft: ColDraft = {
    editing: column,
    name: column ? column.name : "",
    opts: column?.options ? column.options.join(", ") : "",
    ref: or(column?.ref, present(loadedBoard().sheets[0]).id),
    type: column ? column.type : "text",
  };
  state.colDraft = draft;
  required("#colTitle", HTMLElement).textContent = column ? "Edit column" : "New column";
  required("#colName", HTMLInputElement).value = draft.name;
  required("#colOpts", HTMLInputElement).value = draft.opts;
  required("#colDel", HTMLElement).style.display = column ? "" : "none";

  const referenceSelect = clear(required("#colRef", HTMLSelectElement));
  for (const sheet of loadedBoard().sheets)
    referenceSelect.append(new Option(sheet.name, sheet.id));
  referenceSelect.value = draft.ref;

  drawColTypes();
  required("#colDlg", HTMLDialogElement).showModal();
  required("#colName", HTMLInputElement).focus();
}

function drawColTypes(): void {
  const box = clear(required("#colTypes", HTMLElement));
  for (const [id, label] of COLTYPES) {
    const button = element("button", present(state.colDraft).type === id ? "on" : "", label);
    button.type = "button";
    button.addEventListener("click", () => {
      state.colDraft = { ...present(state.colDraft), type: id };
      drawColTypes();
    });
    box.append(button);
  }
  required("#colOptWrap", HTMLElement).style.display =
    present(state.colDraft).type === "select" ? "" : "none";
  required("#colRefWrap", HTMLElement).style.display =
    present(state.colDraft).type === "ref" ? "" : "none";
}

// The options as the dialog leaves them. An option in the file can hold a comma, which the box
// cannot tell from a separator, so a box left alone keeps the options it was filled from.
const editedOptions = (draft: ColDraft): readonly string[] | undefined => {
  if (draft.type !== "select") return undefined;
  const text = required("#colOpts", HTMLInputElement).value;
  const kept = draft.editing?.options;
  if (kept && text === draft.opts) return kept;
  const options = text.split(",").map((option) => option.trim());
  return [...new Set(options.filter(Boolean))];
};

// A sheet's links go by its naming column. When a column change moves that to another column, the
// links look for names that are not there, so say what happened.
const noteNaming = (sheet: Sheet, before: Column | undefined): void => {
  const now = primaryText(sheet);
  const isLinked = loadedBoard().sheets.some((other) =>
    other.columns.some(
      (column) =>
        column.type === "ref" &&
        column.ref === sheet.id &&
        other.rows.some((row) => isSet(row[column.id])),
    ),
  );
  if (isLinked && now && now !== before)
    setStatus(`links to ${sheet.name} now go by its column “${now.name}”`);
};

required("#colCancel", HTMLElement).addEventListener("click", () => {
  required("#colDlg", HTMLDialogElement).close();
});
required("#colSave", HTMLElement).addEventListener("click", () => {
  const name = required("#colName", HTMLInputElement).value.trim();
  if (!name) {
    required("#colName", HTMLInputElement).focus();
    return;
  }
  const sheet = currentSheet();
  const draft = present(state.colDraft);
  const { type } = draft;
  const options = editedOptions(draft);
  const reference = type === "ref" ? required("#colRef", HTMLSelectElement).value : undefined;
  const naming = primaryText(sheet);
  mutate(() => {
    if (draft.editing) Object.assign(draft.editing, { name, options, ref: reference, type });
    else sheet.columns.push(makeColumn({ name, options, ref: reference, type }));
  });
  noteNaming(sheet, naming);
  required("#colDlg", HTMLDialogElement).close();
});
required("#colDel", HTMLElement).addEventListener("click", () => {
  const column = present(state.colDraft).editing;
  if (!column || !confirm(`Delete column “${column.name}” and its data?`)) return;
  const sheet = currentSheet();
  const naming = primaryText(sheet);
  mutate(() => {
    sheet.columns = sheet.columns.filter((candidate) => candidate !== column);
    for (const row of sheet.rows) Reflect.deleteProperty(row, column.id);
  });
  noteNaming(sheet, naming);
  required("#colDlg", HTMLDialogElement).close();
});

// ---- prompt ----
const PROMPT_FIELD = "#promptVal";
const PROMPT_DIALOG = "#promptDlg";

interface Question {
  readonly title: string;
  readonly value?: string;
  readonly hint?: string;
  readonly done: (answer: string) => void;
}
function ask({ done, hint = "", title, value = "" }: Question): void {
  state.promptDone = done;
  required("#promptTitle", HTMLElement).textContent = title;
  required(PROMPT_FIELD, HTMLInputElement).value = value;
  required("#promptHint", HTMLElement).textContent = hint;
  required(PROMPT_DIALOG, HTMLDialogElement).showModal();
  required(PROMPT_FIELD, HTMLInputElement).select();
}

const okPrompt = (): void => {
  const answer = required(PROMPT_FIELD, HTMLInputElement).value.trim();
  required(PROMPT_DIALOG, HTMLDialogElement).close();
  if (answer && state.promptDone) state.promptDone(answer);
  state.promptDone = undefined;
};
required("#promptOk", HTMLElement).addEventListener("click", okPrompt);
required("#promptCancel", HTMLElement).addEventListener("click", () => {
  required(PROMPT_DIALOG, HTMLDialogElement).close();
});
required(PROMPT_FIELD, HTMLInputElement).addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  okPrompt();
});

// ================= projects =================
// A reply that is not JSON at all reads as {}, so the caller reports the status instead.
const replyJson = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const PROJECTS_URL = "/api/projects";

async function loadProjects(): Promise<void> {
  try {
    const response = await fetch(PROJECTS_URL);
    if (response.ok) state.registry = fromJson("projects", await response.json());
    state.projectId ??= state.registry.activeId;
  } catch {
    // The server is away: the list it gave last still stands.
  }
}

// The board a reply carries, with its rows told apart, or why it cannot be shown.
async function readBoard(response: Response): Promise<GameplanFile | string> {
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
  const response = await fetch("/api/data");
  const board = await readBoard(response);
  if (load !== state.loads) return;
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
  state.boardOf = response.headers.get(PROJECT_HEADER) ?? "";
}

/* ---- live refresh ----
   The board file is also written by other tabs, editors and scripts. An idle page looks for a
   newer revision and shows it; a page with work in hand waits until that is saved or put down. */
const PROJECT_HEADER = "Gameplan-Project";
const REFRESH_MS = 2000;

// Fields a redraw cannot put back as they were: a number field does not tell where its caret is,
// and an open list of choices closes. Not every browser can say that a list is open.
const UNFINISHED = CSS.supports("selector(select:open)")
  ? "input[type=number], select:open"
  : "input[type=number]";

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
    const response = await fetch("/api/data", { headers: { "If-None-Match": etag } });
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
  if (typeof board === "string") return;
  // The overview shows the project's own counts beside these
  if (state.dash) await loadProjects();
  // Work may have begun, or a save finished, while the answer was on its way.
  if (!isAtRevision(etag) || isBusy()) return;
  swapBoard(board, response.headers.get("ETag") ?? undefined);
}

function swapBoard(board: GameplanFile, etag: string | undefined): void {
  const typing = typingAt();
  // Leaving the field commits it to the board it was typed into, which can itself start a save.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (isBusy()) return;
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
  // Another tab moved the server on: its board is not the one this page is waiting for.
  if (state.registry.activeId !== state.projectId) return;
  try {
    await loadData();
  } catch {
    // The server is away
    return;
  }
  if (state.loadError !== loadError) render();
}

// What an idle look at the server does: get out of a failure first, and look for news otherwise.
async function lookAgain(): Promise<void> {
  if (state.loadError !== undefined) await retryLoad();
  else if (state.hasFailed && state.dirty) await flush();
  else await takeNewerBoard();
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
  setSaved("saved");
  undoStack.length = 0;
}

async function openProject(id: string): Promise<void> {
  // Never carry an unsaved edit across a project switch, and never drop one unasked.
  await flush();
  if (state.dirty && !confirm("Your last change was not saved. Switch anyway and lose it?")) return;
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
  state.projectId = id;
  openSheet(undefined);
  state.view = "table";
  setStatus("");
  await Promise.all([loadData(), loadProjects()]);
  state.dash = false;
  render();
}

// Removes the bookmark, not the board. Saying so plainly matters: this list is the only place
// the tool looks like it owns your projects, and it does not.
async function removeProject(project: Readonly<ProjectOverview>): Promise<void> {
  // The picker opens the gameplan.json of a folder; a board of another name needs the command.
  const back = /[\/\\]gameplan\.json$/iv.test(project.path)
    ? "by picking that folder again"
    : "by starting gameplan with --file and that path";
  const gone = project.missing
    ? `Remove “${project.name}” from the list?\n\nIts board file is already missing.`
    : `Remove “${project.name}” from the list?\n\nThe board file stays where it is:\n${project.path}\n\nYou can add it back any time ${back}.`;
  if (!confirm(gone)) return;

  const response = await fetch(PROJECTS_URL, {
    body: JSON.stringify({ id: project.id }),
    headers: JSON_HEADERS,
    method: "DELETE",
  });
  const body = fromJson("removed", await replyJson(response));
  if (!response.ok) {
    alert(`Could not remove that project:\n${String(or(body.error, response.status))}`);
    return;
  }
  // The server hands back the list it is left with
  state.registry = body;
  render();
}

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

// ================= command palette =================
const viewCommands = (shape: Caps): PaletteItem[] =>
  VIEWS.filter((view) => isOffered(view, shape))
    .filter((view) => view.id !== state.view || state.dash)
    .map((view) => ({
      hint: "view",
      icon: "▦",
      label: `Switch to ${view.id === "cast" ? "relations" : view.id}`,
      run: () => {
        state.view = view.id;
        state.dash = false;
        render();
      },
    }));

const sheetCommands = (): PaletteItem[] =>
  loadedBoard()
    .sheets.filter((other) => other.id !== state.sheetId)
    .map((other) => ({
      hint: "sheet",
      icon: "›",
      label: `Go to ${other.name}`,
      run: () => {
        openSheet(other.id);
        render();
      },
    }));

// The text of a row's cells, as one lowercase line.
const rowText = (sheet: Sheet, row: Row): string =>
  sheet.columns
    .map((col) => row[col.id])
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase();

// The first few rows of the open sheet whose text holds the query.
const MAX_ROW_HITS = 5;
function rowHits(sheet: Sheet, query: string, typed: string): PaletteItem[] {
  const pt = primaryText(sheet);
  return sheet.rows
    .filter((row) => rowText(sheet, row).includes(query))
    .slice(0, MAX_ROW_HITS)
    .map((row) => ({
      hint: sheet.name,
      icon: "·",
      label: textOr(row[present(pt).id], "row"),
      run: () => {
        state.query = typed;
        // Found across two of its cells, which the filter does not do: go by its name instead.
        if (!visible(sheet).includes(row)) state.query = linkText(row[present(pt).id]);
        state.view = "table";
        state.dash = false;
        render();
      },
    }));
}

function palItems(): PaletteItem[] {
  const typed = required("#palQ", HTMLInputElement).value.trim();
  const query = typed.toLowerCase();
  const sheet = currentSheet();
  const shape = caps();
  const cmds: PaletteItem[] = [
    { hint: "enter", icon: "+", label: "New row", run: addRow },
    {
      hint: "",
      icon: "▤",
      label: "New column",
      run: () => {
        openCol();
      },
    },
    { hint: "", icon: "⊞", label: "New sheet", run: addSheet },
    {
      hint: "",
      icon: "✎",
      label: "Rename sheet",
      run: () => {
        renameSheet(sheet);
      },
    },
    {
      hint: "columns",
      icon: "⧉",
      label: "Duplicate sheet",
      run: () => {
        dupSheet(sheet);
      },
    },
    { hint: "", icon: "◐", label: "Toggle theme", run: toggleTheme },
    {
      hint: "",
      icon: "◧",
      label: state.dash ? "Close overview" : "Open overview",
      run: () => {
        void toggleOverview();
      },
    },
    ...viewCommands(shape),
    ...sheetCommands(),
  ];

  const items = cmds.filter((item) => !query || item.label.toLowerCase().includes(query));
  if (query) items.push(...rowHits(sheet, query, typed));
  return items;
}

function drawPalette(): void {
  const items = palItems();
  if (state.palIndex >= items.length) state.palIndex = 0;
  const box = clear(required("#palList", HTMLElement));
  if (items.length === 0) {
    box.append(element("div", "none", "no matches"));
    return;
  }
  for (const [index, it] of items.entries()) {
    const button = element("button", index === state.palIndex ? "on" : "");
    button.append(element("span", "icon", it.icon));
    button.append(element("span", "lbl", it.label));
    button.append(element("span", "hint", it.hint));
    button.addEventListener("click", () => {
      required("#palDlg", HTMLDialogElement).close();
      it.run();
    });
    box.append(button);
  }
  box.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}

function openPalette(): void {
  // It lists the board's commands and rows, so it waits until the board loads
  if (!state.board) return;
  state.palIndex = 0;
  required("#palQ", HTMLInputElement).value = "";
  drawPalette();
  required("#palDlg", HTMLDialogElement).showModal();
  required("#palQ", HTMLInputElement).focus();
}
required("#palQ", HTMLInputElement).addEventListener("input", () => {
  state.palIndex = 0;
  drawPalette();
});
required("#palQ", HTMLInputElement).addEventListener("keydown", (event) => {
  // The key belongs to the input method
  if (event.isComposing) return;
  const items = palItems();
  switch (event.key) {
    case "ArrowDown": {
      event.preventDefault();
      state.palIndex = Math.min(state.palIndex + 1, items.length - 1);
      drawPalette();
      break;
    }
    case "ArrowUp": {
      event.preventDefault();
      state.palIndex = Math.max(state.palIndex - 1, 0);
      drawPalette();
      break;
    }
    case "Enter": {
      event.preventDefault();
      const it = items[state.palIndex];
      if (!it) return;
      required("#palDlg", HTMLDialogElement).close();
      it.run();
      break;
    }
    // No default
  }
});

// ================= chrome =================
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

// ================= boot =================
void (async () => {
  await Promise.all([loadData(), loadProjects()]);
  render();
  const look = (): void => {
    void refresh();
  };
  setInterval(look, REFRESH_MS);
  addEventListener("focus", look);
})();
