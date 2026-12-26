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
type Selection = Set<string>;

interface SortState {
  col: string;
  dir: 1 | -1;
}

interface ColDraft {
  editing: Column | undefined;
  name: string;
  type: CellType;
  opts: string;
  ref: string;
}

interface RenderState {
  projectId: string | undefined;
  sheetId: string | undefined;
  view: ViewId;
  dash: boolean;
}

interface Swatch {
  bg: string;
  fg: string;
  bd: string;
}

interface Caps {
  s: Sheet;
  pt: Column | undefined;
  sc: Column | undefined;
  selCols: Column[];
  dayCol: Column | undefined;
  slotCols: Column[];
  selfRef: Column | undefined;
  day: boolean;
  relations: boolean;
  graph: boolean;
}

interface Backlinks {
  count: number;
  sheetId: string | undefined;
  title: string;
}

interface ListEntry {
  sheet: Sheet;
  name: Cell;
  tail: string;
  state: Cell;
}

interface PaletteItem {
  icon: string;
  label: string;
  hint: string;
  run: () => void;
}

// A row being renamed in a cell that still has the caret, and the name its links carry.
interface Rename {
  sheet: Sheet;
  col: Column;
  row: Row;
  from: Cell;
}

/* ================= JSON boundary =================
   Every value parsed from JSON gets its type here and nowhere else. The server builds each reply
   from a shape in src/types.ts, and an undo snapshot is a board this page serialized itself, so
   the shape is trusted rather than re-checked. Only the board file, which anything can write, is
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

const fromJson = <K extends keyof JsonShapes>(_shape: K, json: unknown): JsonShapes[K] =>
  json as JsonShapes[K];

// ================= state =================
// Everything the page changes as it runs lives on this one object, so a function updates a field
// instead of rebinding a module variable.
interface AppState {
  DB: GameplanFile | undefined; // the whole gameplan.json
  loadError: string | undefined; // why the server would not serve the board; DB is then unset
  REG: Registry; // project registry
  sheetId: string | undefined;
  view: ViewId;
  q: string;
  sort: SortState | undefined;
  sel: Selection | undefined;
  selAnchor: string | undefined; // the row a shift-click selects from
  dash: boolean;
  dragId: string | undefined;
  colDraft: ColDraft | undefined;
  promptDone: ((value: string) => void) | undefined;
  tabClickAt: number; // when a tab was last clicked -- see renderTabs
  palIndex: number;
  mainRenderState: RenderState | undefined;
  DARK: boolean; // read back from the stylesheet -- see readTheme
  saveTimer: number | undefined;
  dirty: boolean; // an edit has not reached the server yet
  edits: number; // how many edits were made -- see put
  hasFailed: boolean; // the last save did not reach the file, so it is due again -- see refresh
  rename: Rename | undefined; // a rename whose links do not follow yet -- see hasCarriedRename
  etag: string | undefined; // the revision of the board file this page last read or wrote
  boardOf: string; // the project that board file belongs to -- see refresh
  projectId: string | undefined; // its entry in REG; another tab can have the server on another
  loads: number; // the latest board asked for -- see loadData
  switching: Promise<void>; // the latest project switch; the next one waits for it
  refreshing: boolean; // a look for a newer board is on its way
  isPressed: boolean; // a mouse button or finger is down -- see renderSoon
  isRedrawDue: boolean; // a redraw waits for its release
  stale: boolean; // the board file changed elsewhere, so this page no longer saves
  saving: Promise<void>; // the latest save; the next one waits for it -- see flush
  pickPath: string; // the folder the picker shows -- see browseTo
  pickParent: string; // the folder above it, "" at a root
  pickRequest: number; // the latest listing asked for -- see browseTo
}
const state: AppState = {
  DB: undefined,
  loadError: undefined,
  REG: { activeId: undefined, projects: [] },
  sheetId: undefined,
  view: "table",
  q: "",
  sort: undefined,
  sel: undefined,
  selAnchor: undefined,
  dash: false,
  dragId: undefined,
  colDraft: undefined,
  promptDone: undefined,
  tabClickAt: 0,
  palIndex: 0,
  mainRenderState: undefined,
  DARK: true,
  saveTimer: undefined,
  dirty: false,
  edits: 0,
  hasFailed: false,
  rename: undefined,
  etag: undefined,
  boardOf: "",
  projectId: undefined,
  loads: 0,
  switching: Promise.resolve(),
  refreshing: false,
  isPressed: false,
  isRedrawDue: false,
  stale: false,
  saving: Promise.resolve(),
  pickPath: "",
  pickParent: "",
  pickRequest: 0,
};
const undoStack: string[] = [];

// Reads a value that is only ever missing in a broken state. It throws there, as reading a
// property of null or undefined does, instead of carrying on with something else.
const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new TypeError("expected a value");
  return value;
};
// The board is loaded before anything renders; every reader goes through here.
const loadedBoard = (): GameplanFile => present(state.DB);
const isSelected = (rowId: string): boolean => state.sel?.has(rowId) === true;
// An empty selection is stored as none, so every reader asks one question.
const storeSel = (next: Selection): void => {
  state.sel = next.size > 0 ? next : undefined;
};

const $ = <T extends Element>(selector: string, type: new () => T): T => {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new TypeError(`no ${selector} element`);
  return node;
};
const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  txt?: Cell,
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != undefined) n.textContent = String(txt);
  return n;
};
const clear = <T extends Node>(n: T): T => {
  while (n.firstChild) n.firstChild.remove();
  return n;
};
// `||` on purpose: an unset cell, "", 0 and false all take the fallback, where `??` would let ""
// and 0 through.
const or = <T extends Cell, F extends Cell>(value: T, fallback: F): NonNullable<T> | F =>
  (value ?? fallback) || fallback;
const textOr = (value: Cell, fallback: string): string => String(or(value, fallback));
// Read back from the stylesheet rather than re-deriving it, so the two cannot drift.
// Cached per render: swatch() is called once per cell.
const readTheme = (): void => {
  state.DARK = getComputedStyle(document.documentElement).getPropertyValue("--dark").trim() === "1";
};

/* ================= colour =================
   A select's value derives its own colour from its text, so the same word is the same
   colour in every sheet and the author never picks one. */
const HUES: Record<string, number> = {
  done: 150,
  live: 150,
  fixed: 150,
  playable: 150,
  wired: 150,
  building: 40,
  fixing: 40,
  doing: 40,
  partial: 40,
  wip: 40,
  "spec'd": 40,
  broken: 355,
  crash: 355,
  dead: 355,
  blocked: 355,
  open: 355,
  idea: 265,
  planned: 265,
  todo: 265,
  none: 0,
  wrong: 20,
  ugly: 45,
  nit: 220,
  weekday: 210,
  weekend: 300,
};
const DONE = new Set(["done", "live", "fixed", "playable", "wired"]);
const BAD = new Set(["open", "broken", "crash", "dead", "blocked"]);

const hueOf = (v: Cell): number => {
  const k = textOr(v, "").toLowerCase();
  // Own keys only: `in` also matches inherited names such as "constructor". Every own key
  // holds a number; the fallback only satisfies the index type.
  if (Object.hasOwn(HUES, k)) return HUES[k] ?? 0;
  let h = 0;
  // Each character adds its first UTF-16 unit, so a character outside the BMP adds its high
  // surrogate: that is the colour such a value has always had.
  for (const ch of k) h = (h * 31 + present(ch.slice(0, 1).codePointAt(0))) % 360;
  return h;
};
const isDone = (v: Cell): boolean => DONE.has(textOr(v, "").toLowerCase());
const swatch = (v: Cell): Swatch => {
  if (!v) return { bg: "transparent", fg: "var(--faint)", bd: "transparent" };
  const h = String(hueOf(v));
  const sat = HUES[String(v).toLowerCase()] === 0 ? 0 : 64;
  return {
    bg: `hsl(${h} ${String(sat)}% 50% / .16)`,
    fg: state.DARK
      ? `hsl(${h} ${String(Math.min(85, sat + 22))}% 74%)`
      : `hsl(${h} ${String(sat)}% 40%)`,
    bd: `hsl(${h} ${String(sat)}% 50% / .38)`,
  };
};
const paint = (node: HTMLElement, v: Cell): Swatch => {
  const s = swatch(v);
  node.style.background = s.bg;
  node.style.color = s.fg;
  node.style.borderColor = s.bd;
  return s;
};

// ================= model helpers =================
const sheet = (): Sheet =>
  present(loadedBoard().sheets.find((s) => s.id === state.sheetId) ?? loadedBoard().sheets[0]);
const stateCol = (s: Sheet): Column | undefined => {
  const selects = s.columns.filter((c) => c.type === "select");
  return (
    selects.find((c) => /state/i.test(c.name)) ??
    selects.find((c) => /severity|day|art/i.test(c.name)) ??
    selects[0]
  );
};
// A sheet whose columns were all deleted has none.
const primaryText = (s: Sheet): Column | undefined =>
  s.columns.find((c) => c.type === "text" || c.type === "ref") ?? s.columns[0];
// A link stores its target's name as text, but a sheet named by a number column holds numbers,
// so a link and the name it points at are always compared as text.
const linkText = (value: Cell): string => String(value ?? "");
const referenceValues = (targetId: string | undefined): string[] => {
  const t = loadedBoard().sheets.find((s) => s.id === targetId);
  if (!t) return [];
  const p = primaryText(t);
  // A sheet whose every column was deleted leaves nothing to link to.
  const names = p ? t.rows.map((r) => linkText(r[p.id])) : [];
  return [...new Set(names.filter((name) => name !== ""))];
};
// A select's options are text, but its cells can hold numbers: from a script, or from before the
// column became a select.
const isValue = (value: Cell, option: string): boolean => linkText(value) === option;
// q holds what the user typed, case and all -- it is shown back in the filter box, and
// jumping through a link seeds it with the target's real name. Matching lowercases here.
const needle = (): string => state.q.trim().toLowerCase();
const visible = (s: Sheet): Row[] => {
  const n = needle();
  return n
    ? s.rows.filter((r) =>
        // A check cell shows a box, not the word true or false it holds.
        s.columns.some(
          (c) =>
            c.type !== "check" &&
            String(r[c.id] ?? "")
              .toLowerCase()
              .includes(n),
        ),
      )
    : s.rows;
};

// Every row, in any sheet, whose ref column points at this value in this sheet.
const backlinksFor = (s: Sheet, value: Cell): Backlinks => {
  if (linkText(value) === "") return { count: 0, sheetId: undefined, title: "" };
  let count = 0;
  let first: string | undefined;
  const names: string[] = [];
  for (const other of loadedBoard().sheets) {
    for (const c of other.columns) {
      if (c.type !== "ref" || c.ref !== s.id) continue;
      const n = other.rows.filter((r) => linkText(r[c.id]) === linkText(value)).length;
      if (!n) continue;
      count += n;
      first = or(first, other.id);
      names.push(`${other.name} (${String(n)})`);
    }
  }
  return { count, sheetId: first, title: `referenced by · ${names.join(", ")}` };
};

// Rename in place: every ref cell pointing at `target` that held the old text now holds the
// new one. Links match by text, so without this a rename would silently strand its referrers.
// A sheet can be named by such a link itself; its rows are then renamed too, and so on.
const renameReferences = (target: Sheet, from: Cell, to: Cell, seen = new Set<Sheet>()): void => {
  if (seen.has(target)) return;
  seen.add(target);
  for (const other of loadedBoard().sheets) {
    const linking = other.columns.filter((c) => c.type === "ref" && c.ref === target.id);
    for (const c of linking) {
      const linked = other.rows.filter((row) => linkText(row[c.id]) === linkText(from));
      for (const row of linked) row[c.id] = linkText(to);
      if (linked.length > 0 && c === primaryText(other)) renameReferences(other, from, to, seen);
    }
  }
};

const isNamedElsewhere = ({ sheet: s, col, row }: Rename, name: Cell): boolean =>
  s.rows.some((x) => x !== row && linkText(x[col.id]) === linkText(name));

// Carries a finished rename to the links of the row. While another row still has the old name its
// links may mean that row, so they are left; the answer is how many.
const settleRename = (rename: Rename): number => {
  const { sheet: s, col, row, from } = rename;
  const to = row[col.id];
  if ([linkText(from), ""].includes(linkText(to)) || linkText(from) === "") return 0;
  if (isNamedElsewhere(rename, from)) return backlinksFor(s, from).count;
  renameReferences(s, from, to);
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
  rename.from = to;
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
const caps = (): Caps => {
  const s = sheet();
  const pt = primaryText(s);
  const selCols = s.columns.filter((c) => c.type === "select");
  const dayCol = s.columns.find(
    (c) =>
      c.type === "select" &&
      (/(?:^|\s)day(?:$|\s)/i.test(c.name) ||
        (c.options ?? []).some((o) => /week(?:day|end)/i.test(o))),
  );
  const slotCols = s.columns.filter((c) => c.type === "text" && c !== pt);
  return {
    s,
    pt,
    sc: stateCol(s),
    selCols,
    dayCol,
    slotCols,
    selfRef: s.columns.find((c) => c.type === "ref" && c.ref === s.id),
    day: !!dayCol && slotCols.length >= 3,
    relations: selCols.length >= 3,
    graph: s.columns.some((c) => c.type === "ref" && c.ref === s.id),
  };
};

// Opening a sheet is a fresh look at it: a filter, order or selection belongs to the one it was
// made on. Carrying "Mira" into Bugs would just show an empty sheet and read as a bug.
const openSheet = (id: string | undefined): void => {
  state.sheetId = id;
  state.dash = false;
  state.sort = undefined;
  state.sel = undefined;
  state.selAnchor = undefined;
  state.q = "";
};

const jumpTo = (targetId: string | undefined, value: Cell): void => {
  if (loadedBoard().sheets.every((s) => s.id !== targetId)) return;
  openSheet(targetId);
  state.view = "table";
  // Aimed at one row, so the filter is seeded with its name.
  state.q = linkText(value);
  render();
};

// ================= persistence =================

const setSaved = (text: string, cls = ""): void => {
  const n = $("#saved", HTMLElement);
  n.textContent = text;
  n.className = cls;
};

// A one-line notice beside the save state. It stands until the next edit.
const setStatus = (text: string): void => {
  $("#status", HTMLElement).textContent = text;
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
  state.saveTimer = setTimeout(flush, 550);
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

async function put(): Promise<void> {
  if (!state.dirty || state.stale || !hasCarriedRename()) return;
  // An edit made once the body is taken is not in it, so it keeps the page dirty.
  const edits = state.edits;
  const headers = new Headers({ "Content-Type": "application/json" });
  // The server writes only while its file still holds the revision this page last saw.
  if (state.etag !== undefined) headers.set("If-Match", state.etag);
  try {
    const response = await fetch("/api/data", {
      method: "PUT",
      headers,
      body: JSON.stringify(state.DB),
    });
    if (response.status === 412) {
      state.stale = true;
      setSaved("changed elsewhere — reload", "failed");
      return;
    }
    if (response.status === 404) {
      const body = fromJson("failed", await replyJson(response));
      state.hasFailed = true;
      setSaved(or(body.error, "SAVE FAILED"), "failed");
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    state.etag = response.headers.get("ETag") ?? undefined;
    state.hasFailed = false;
    if (edits !== state.edits) return; // the newer edit's own save is already due
    state.dirty = false;
    setSaved("saved");
  } catch {
    state.hasFailed = true;
    setSaved("SAVE FAILED", "failed");
  }
}

addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});

// Makes this the board in memory. The open sheet stays open if the board still has it.
function holdBoard(board: GameplanFile): void {
  state.rename = undefined; // its row was one of the board before
  if (board.sheets.every((s) => s.id !== state.sheetId)) {
    const { dash } = state;
    openSheet(present(board.sheets[0]).id);
    state.dash = dash;
  }
  state.DB = board;
}

// Undo is a ring of whole-document snapshots. Cheap at this scale and it cannot get out
// of step with the model the way a per-field journal can.
function snapshot(): void {
  const json = JSON.stringify(state.DB);
  if (undoStack.at(-1) === json) return;
  undoStack.push(json);
  if (undoStack.length > 50) undoStack.shift();
}
function mutate(change: () => void): void {
  const step = undoStack.at(-1);
  snapshot();
  const isNewStep = undoStack.at(-1) !== step;
  change();
  // Nothing changed, such as a dialog saved as it was opened: no save, and no undo step for it.
  if (undoStack.at(-1) === JSON.stringify(state.DB)) {
    if (isNewStep) undoStack.pop();
  } else save();
  render();
}
function undo(): void {
  const previous = undoStack.pop();
  if (!previous) return;
  holdBoard(fromJson("board", JSON.parse(previous)));
  state.sel = undefined;
  save();
  render();
}

// ================= header / tabs / subheader =================
const VIEWS: (
  | { id: ViewId; label: string; always: true }
  | { id: ViewId; label: string; always?: never; cap: CapKey }
)[] = [
  { id: "table", label: "☰ table", always: true },
  { id: "board", label: "▦ board", always: true },
  { id: "day", label: "◷ day", cap: "day" },
  { id: "cast", label: "⬡ relations", cap: "relations" },
  { id: "graph", label: "⋔ graph", cap: "graph" },
];

function renderHeader(c: Caps): void {
  $("#proj", HTMLElement).textContent = loadedBoard().project || "";
  $("#overview", HTMLElement).classList.toggle("on", state.dash);
  const box = clear($("#views", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  for (const v of VIEWS) {
    if (!v.always && !c[v.cap]) continue;
    const b = element("button", state.view === v.id ? "on" : "", v.label);
    b.addEventListener("click", () => {
      state.view = v.id;
      render();
    });
    box.append(b);
  }
}

function renderTabs(): void {
  const nav = $("#tabs", HTMLElement);
  const scrolled = nav.scrollLeft;
  clear(nav);
  nav.style.display = state.dash ? "none" : "";
  if (state.dash) {
    delete nav.dataset["shown"];
    return;
  }
  for (const s of loadedBoard().sheets) {
    const b = element("button");
    b.role = "tab";
    b.setAttribute("aria-selected", String(s.id === state.sheetId));
    b.append(element("span", undefined, s.name));
    b.append(element("span", "n", String(s.rows.length)));
    b.addEventListener("click", () => {
      // A dblclick handler here would never fire: the first click re-renders, so the second
      // one lands on a freshly built button and the browser sees two clicks on two nodes,
      // never a double-click. Pair the clicks ourselves instead.
      if (s.id === state.sheetId && Date.now() - state.tabClickAt < 400) {
        renameSheet(s);
        return;
      }
      state.tabClickAt = Date.now();
      openSheet(s.id);
      render();
    });
    b.title = "double-click to rename";
    nav.append(b);
  }
  const add = element("button", "add", "+");
  add.title = "new sheet";
  add.addEventListener("click", addSheet);
  nav.append(add);

  // The strip stays where it was scrolled to, except that a sheet just opened is brought into it.
  nav.scrollLeft = scrolled;
  const open = nav.querySelector('[aria-selected="true"]');
  if (!open || nav.dataset["shown"] === state.sheetId) return;
  nav.dataset["shown"] = state.sheetId;
  const strip = nav.getBoundingClientRect();
  const tab = open.getBoundingClientRect();
  nav.scrollLeft += Math.min(0, tab.left - strip.left) + Math.max(0, tab.right - strip.right);
}

function renderSub(c: Caps): void {
  const box = clear($("#sub", HTMLElement));
  box.style.display = state.dash ? "none" : "";
  if (state.dash) return;
  const s = c.s;
  const sc = c.sc;

  const title = element("div");
  title.style.cssText = "display:flex;align-items:baseline;gap:9px";
  title.append(element("h1", undefined, s.name));
  title.append(
    element("span", "rowcount", `${String(s.rows.length)} row${s.rows.length === 1 ? "" : "s"}`),
  );
  box.append(title);

  // progress + legend, both off the state column
  if (sc) {
    const options = sc.options ?? [];
    const doneN = s.rows.filter((r) => isDone(r[sc.id])).length;
    if (s.rows.length > 0 && options.some((o) => isDone(o))) {
      const pct = Math.round((doneN / s.rows.length) * 100);
      const wrap = element("div");
      wrap.style.cssText = "display:flex;align-items:center;gap:11px";
      const track = element("div", "track");
      const fill = element("i");
      fill.style.width = `${String(pct)}%`;
      track.append(fill);
      wrap.append(track);
      wrap.append(
        element("span", "rowcount", `${String(pct)}% · ${String(doneN)}/${String(s.rows.length)}`),
      );
      box.append(wrap);
    }
  }

  box.append(element("div", "grow"));

  const f = element("div");
  f.id = "filter";
  f.dataset["field"] = "filter";
  f.className = needle() ? "on" : "";
  f.append(element("span", undefined, "⌕"));
  const fi = element("input");
  fi.type = "text";
  fi.value = state.q;
  fi.placeholder = `filter ${s.name}…`;
  fi.setAttribute("aria-label", `Filter ${s.name}`);
  f.append(fi);

  const x = element("button", undefined, "✕");
  x.title = "clear filter";
  x.style.visibility = needle() ? "" : "hidden";
  x.addEventListener("click", () => {
    state.q = "";
    render();
  });
  f.append(x);

  // Re-render only the body, so the caret stays in the filter box while typing.
  fi.addEventListener("input", () => {
    state.q = fi.value;
    f.classList.toggle("on", !!needle());
    x.style.visibility = needle() ? "" : "hidden";
    renderMain(caps());
  });
  box.append(f);

  if (!sc) return;
  const lg = element("div", "legend");
  const stateOptions = sc.options ?? [];
  for (const o of stateOptions) {
    const n = s.rows.filter((r) => isValue(r[sc.id], o)).length;
    const chip = element("span", "chip");
    chip.append(document.createTextNode(o));
    chip.append(element("span", "n", String(n)));
    paint(chip, o);
    lg.append(chip);
  }
  box.append(lg);
}

// ================= table =================
const TYPEMARK: Record<CellType, string> = {
  text: "Aa",
  number: "#",
  select: "◈",
  check: "☑",
  ref: "↗",
};

const rowFamilyIds = (sheet: Sheet, rootIds: Iterable<string>): Set<string> =>
  collectRowFamilyIds(sheet.rows, rootIds);

function sortRows(s: Sheet, rows: Row[]): Row[] {
  const order = state.sort;
  if (!order) return rows;
  const col = s.columns.find((c) => c.id === order.col);
  if (!col) return rows;
  const options = col.options ?? [];
  const numberKey = (r: Row): number => {
    const v = r[col.id];
    if (col.type === "check") return isTicked(v) ? 1 : 0;
    if (col.type === "select") {
      const index = options.findIndex((o) => isValue(v, o));
      return index === -1 ? 999 : index;
    }
    return Number(v) || 0;
  };
  const textKey = (r: Row): string => String(r[col.id] ?? "").toLowerCase();
  const compare = (isBefore: boolean, isAfter: boolean): number => {
    if (isBefore) return -order.dir;
    if (isAfter) return order.dir;
    return 0;
  };
  const isNumeric = col.type === "check" || col.type === "select" || col.type === "number";
  const byNumber = (a: Row, b: Row): number =>
    compare(numberKey(a) < numberKey(b), numberKey(a) > numberKey(b));
  const byText = (a: Row, b: Row): number =>
    compare(textKey(a) < textKey(b), textKey(a) > textKey(b));
  return rows.toSorted(isNumeric ? byNumber : byText);
}

// Filtering exposes a matching child even when its parent is collapsed, and carries its
// ancestors along as context. Sorting is applied among siblings instead of flattening the
// tree, so a child never drifts away from its parent.
function tableRows(s: Sheet): VisibleTreeRow<Row>[] {
  const isFiltering = !!needle();
  return flattenTreeRows({
    filtering: isFiltering,
    matches: visible(s),
    rows: s.rows,
    sortRows: (rows) => sortRows(s, rows),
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

function treeCell(s: Sheet, r: Row, meta: VisibleTreeRow<Row>, node: HTMLElement): HTMLElement {
  const wrap = element("div", "treecell");
  const branch = element("span", `treebranch${meta.depth ? " child" : ""}`);
  branch.style.width = `${String(18 + meta.depth * 16)}px`;
  if (meta.childCount) {
    const action = r.collapsed ? "Expand" : "Collapse";
    const count = `${String(meta.childCount)} sub-row${meta.childCount === 1 ? "" : "s"}`;
    const toggle = element("button", "treetoggle", r.collapsed ? "▸" : "▾");
    toggle.type = "button";
    toggle.title = `${action} ${count}`;
    toggle.setAttribute("aria-label", `${action} ${count}`);
    toggle.setAttribute("aria-expanded", String(!r.collapsed));
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleRow(s, r);
    });
    branch.append(toggle);
  } else {
    branch.append(element("span", "treespacer"));
  }
  wrap.append(branch);
  wrap.append(node);
  return wrap;
}

// Words a text column can hold for "not done" before it is retyped to check.
const UNTICKED = new Set(["", "0", "false", "no"]);
const isTicked = (v: Cell): boolean => !UNTICKED.has(linkText(v).trim().toLowerCase());

function checkInput(r: Row, c: Column): HTMLInputElement {
  const input = element("input");
  input.type = "checkbox";
  input.checked = isTicked(r[c.id]);
  input.addEventListener("change", () => {
    mutate(() => {
      r[c.id] = input.checked;
    });
  });
  return input;
}

function selectPicker(r: Row, c: Column): HTMLDivElement {
  const wrap = element("div", "picker");
  const pill = element("span", "pill");
  pill.append(document.createTextNode(textOr(r[c.id], "—")));
  pill.append(element("span", "caret", "▾"));
  paint(pill, r[c.id]);
  const sel2 = element("select");
  sel2.append(new Option("—", ""));
  const choices = c.options ?? [];
  for (const o of choices) sel2.append(new Option(o, o));
  sel2.value = String(r[c.id] ?? "");
  sel2.setAttribute("aria-label", c.name);
  sel2.addEventListener("change", () => {
    mutate(() => {
      r[c.id] = sel2.value;
    });
  });
  wrap.append(pill);
  wrap.append(sel2);
  return wrap;
}

// Health dot: the row a link points at exists but is not done, so the linking row is blocked.
function blockerState(target: Sheet | undefined, v: Cell): Cell {
  if (!target || !v) return undefined;
  const tp = primaryText(target);
  const tsc = stateCol(target);
  const trow = target.rows.find((x) => linkText(x[present(tp).id]) === linkText(v));
  const st = trow && tsc ? trow[tsc.id] : undefined;
  return st && !isDone(st) ? st : undefined;
}

function referenceTitle(
  v: Cell,
  c: Column,
  target: Sheet | undefined,
  isDangling: boolean,
  warnState: Cell,
): string {
  if (isDangling) return `“${String(v)}” not found in ${String(target?.name ?? c.ref)}`;
  if (warnState) return `blocked · ${String(warnState)}`;
  if (target) return `open in ${target.name}`;
  return "";
}

function referenceCell(s: Sheet, r: Row, c: Column): HTMLDivElement {
  const v = or(r[c.id], "");
  const values = referenceValues(c.ref);
  const target = loadedBoard().sheets.find((x) => x.id === c.ref);
  const isDangling = !!v && !values.includes(linkText(v));

  const warnState = isDangling ? undefined : blockerState(target, v);

  const box = element("div", "refcell");
  const wrap = element("div", "picker");
  wrap.style.cssText = "flex:1;min-width:0";
  let chipState = "";
  if (isDangling) chipState = " dangling";
  else if (!v) chipState = " unset";
  const chip = element("span", `refchip${chipState}`);
  if (warnState) {
    const dot = element("i", "dot");
    dot.style.background = swatch(warnState).fg;
    dot.title = `blocker is “${String(warnState)}” — not done yet`;
    chip.append(dot);
  }
  chip.append(document.createTextNode(textOr(v, "link…")));
  chip.title = referenceTitle(v, c, target, isDangling, warnState);

  // Every ref cell listing every target row made each render quadratic in the rows, so the
  // picker holds only its own value until it is focused, which opening it by mouse or key does.
  const picker = element("select");
  const fill = (options: string[]): void => {
    picker.replaceChildren(new Option("—", ""), ...options.map((o) => new Option(o, o)));
    picker.value = String(v);
  };
  fill(isDangling || !v ? [] : [linkText(v)]);
  picker.addEventListener("focus", () => {
    fill(values);
  });
  picker.setAttribute("aria-label", c.name);
  picker.addEventListener("change", () => {
    const from = r[c.id];
    let left = 0;
    mutate(() => {
      r[c.id] = picker.value;
      // The link a sheet is named by: picking another one renames the row.
      if (c === primaryText(s)) left = settleRename({ sheet: s, col: c, row: r, from });
    });
    noteLinksLeft(left, from);
  });
  wrap.append(chip);
  wrap.append(picker);
  box.append(wrap);

  if (v) {
    const jump = element("button", `jump${isDangling ? " dangling" : ""}`, "↗");
    jump.title = chip.title;
    jump.addEventListener("click", (event) => {
      event.stopPropagation();
      jumpTo(c.ref, v);
    });
    box.append(jump);
  }
  return box;
}

// An <input> drops line breaks, so a value that has any is edited in a textarea, one row per line.
function textField(value: string, cls?: string): HTMLInputElement | HTMLTextAreaElement {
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
const isAtEdgeLine = (
  field: HTMLInputElement | HTMLTextAreaElement,
  direction: 1 | -1,
): boolean => {
  if (field instanceof HTMLInputElement) return true;
  const { selectionEnd, selectionStart, value } = field;
  return direction < 0
    ? !value.slice(0, selectionStart).includes("\n")
    : !value.slice(selectionEnd).includes("\n");
};

function textCell(s: Sheet, r: Row, c: Column, ci: number, pt: Column | undefined): HTMLDivElement {
  const row = element("div", "cellrow");
  const input =
    c.type === "number" ? numberField(r[c.id]) : textField(String(r[c.id] ?? ""), "flat");
  if (ci === 0) input.placeholder = "—";
  input.setAttribute("aria-label", c.name);
  // Snapshot on the first keystroke after focus, not on every one, so one typed edit is one
  // undo step. Not on focus itself: a field focused and left, as a new row's is, would add a
  // step that undoes nothing. The model updates live but we do NOT re-render — that would eat
  // the caret.
  let before: Cell = r[c.id];
  let hasSnapshot = false;
  input.addEventListener("focus", () => {
    hasSnapshot = false;
    before = r[c.id];
  });
  input.addEventListener("input", () => {
    // A partial or invalid number ("1e", "-") keeps the stored value until it is a number.
    if (input instanceof HTMLInputElement && input.validity.badInput) return;
    if (!hasSnapshot) snapshot();
    hasSnapshot = true;
    // A number column stores a number; cleared it stores "", as a cleared text cell does, and
    // text that is no number (typed into a cell shown as text) stays text.
    r[c.id] = c.type === "number" ? (asNumber(input.value) ?? input.value) : input.value;
    // A link stores the target's primary text, so the rename has to be carried to every link to
    // the row. Same undo step as the rename itself: the snapshot predates the first keystroke.
    if (c === pt) state.rename ??= { sheet: s, col: c, row: r, from: before };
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
  // Listened to as an HTMLElement: on the input-or-textarea union, TS types the event as Event.
  const field: HTMLElement = input;
  field.addEventListener("keydown", (event) => {
    if (event.isComposing) return; // the key belongs to the input method
    switch (event.key) {
      case "Enter": {
        // Shift+Enter breaks a line in a multi-line cell; Enter still adds a row everywhere.
        if (event.shiftKey && input instanceof HTMLTextAreaElement) break;
        event.preventDefault();
        input.blur(); // commits the name first, so that undoing the new row leaves its links whole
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
    }
  });
  row.append(input);

  if (c === pt) {
    const bl = backlinksFor(s, r[c.id]);
    if (bl.count) {
      const b = element("button", "backlink", `↰ ${String(bl.count)}`);
      b.title = bl.title;
      b.addEventListener("click", () => {
        jumpTo(bl.sheetId, r[c.id]);
      });
      row.append(b);
    }
  }
  return row;
}

function cellNode(
  s: Sheet,
  r: Row,
  c: Column,
  ci: number,
  pt: Column | undefined,
  tree: VisibleTreeRow<Row>,
): HTMLTableCellElement {
  const td = element("td");
  td.dataset["colId"] = c.id;
  td.dataset["field"] = fieldKey(r, c);
  let node: HTMLElement;
  switch (c.type) {
    case "check": {
      td.className = "mid";
      node = checkInput(r, c);
      break;
    }
    case "select": {
      td.className = "pad";
      node = selectPicker(r, c);
      break;
    }
    case "ref": {
      node = referenceCell(s, r, c);
      break;
    }
    default: {
      // text / number
      node = textCell(s, r, c, ci, pt);
    }
  }
  td.append(c === pt ? treeCell(s, r, tree, node) : node);
  return td;
}

function tableHead(s: Sheet): HTMLTableSectionElement {
  const thead = element("thead");
  const hr = element("tr");
  hr.append(element("th", "grip"));
  for (const col of s.columns) {
    const th = element("th", state.sort?.col === col.id ? "sorted" : "");
    if (col.w) th.style.minWidth = `${String(col.w)}px`;
    th.title = "click to sort";
    const h = element("span", "h");
    h.append(document.createTextNode(col.name));
    h.append(element("span", "mark", TYPEMARK[col.type] || ""));
    if (state.sort?.col === col.id) {
      h.append(element("span", "dir", state.sort.dir > 0 ? "▲" : "▼"));
    }
    const pencil = element("button", "pencil", "✎");
    pencil.title = "edit column";
    pencil.addEventListener("click", (event) => {
      event.stopPropagation();
      openCol(col);
    });
    h.append(pencil);
    th.append(h);
    // asc -> desc -> off
    th.addEventListener("click", () => {
      if (state.sort?.col !== col.id) state.sort = { col: col.id, dir: 1 };
      else if (state.sort.dir > 0) state.sort = { col: col.id, dir: -1 };
      else state.sort = undefined;
      render();
    });
    hr.append(th);
  }
  hr.append(element("th", "grip"));
  thead.append(hr);
  return thead;
}

// Head first, even with nothing under it. The columns are the whole point of a sheet that has no
// rows yet -- a fresh one, or a duplicate taken as a template -- and hiding them behind the
// placeholder reads as "the columns are gone".
function emptyTable(s: Sheet, panel: HTMLDivElement): void {
  const head = element("table");
  head.append(tableHead(s));
  panel.append(head);
  const empty = element("div", "empty");
  empty.append(element("i", undefined, "∅"));
  empty.append(
    element("p", undefined, needle() ? "nothing matches that filter" : "this sheet is empty"),
  );
  if (!needle()) {
    const b = element("button", "primary", "+ add first row");
    b.addEventListener("click", addRow);
    empty.append(b);
  }
  panel.append(empty);
}

function tableRow(
  c: Caps,
  tree: VisibleTreeRow<Row>,
  ids: string[],
  rowNumbers: Map<Row, number>,
): HTMLTableRowElement {
  const s = c.s;
  const r = tree.row;
  const isPicked = isSelected(r.id);
  const classes = [
    isPicked ? "picked" : "",
    tree.depth ? "subrow" : "",
    needle() && !tree.matched ? "tree-context" : "",
  ].filter(Boolean);
  const tr = element("tr", classes.join(" "));
  tr.dataset["rowId"] = r.id;
  const n = rowNumbers.get(r);
  const grip = element("td", "grip", isPicked ? "✓" : String(n));
  grip.title = "select row · shift-click for range";
  grip.addEventListener("click", (event) => {
    toggleSel(r.id, ids, event.shiftKey);
  });
  tr.append(grip);
  for (const [ci, col] of s.columns.entries()) tr.append(cellNode(s, r, col, ci, c.pt, tree));
  const dtd = element("td", "mid rowactions");
  dtd.dataset["field"] = fieldKey(r);
  const add = element("button", "rowadd", "+");
  add.title = "add sub-row";
  add.setAttribute("aria-label", "Add sub-row");
  add.addEventListener("click", () => {
    addSubRow(s, r);
  });
  dtd.append(add);
  const del = element("button", "rowdel", "✕");
  del.title = "delete row";
  del.setAttribute("aria-label", "Delete row");
  del.addEventListener("click", () => {
    deleteRows(s, [r.id]);
  });
  dtd.append(del);
  tr.append(dtd);
  return tr;
}

function renderTable(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const rows = tableRows(s);
  // A selected row the filter hides would still take bulk actions it is not shown under.
  if (state.sel) {
    const kept: Selection = new Set();
    for (const { row } of rows) if (state.sel.has(row.id)) kept.add(row.id);
    if (kept.size < state.sel.size) {
      storeSel(kept);
      state.selAnchor = undefined;
    }
  }

  if (state.sel) main.append(bulkBar(c));

  const panel = element("div", "panel");

  if (rows.length === 0) {
    emptyTable(s, panel);
    main.append(panel);
    main.append(tableFoot(s));
    return;
  }

  const table = element("table");
  table.append(tableHead(s));

  const tbody = element("tbody");
  const ids = rows.map(({ row }) => row.id);
  const rowNumbers = new Map(s.rows.map((row, index) => [row, index + 1]));
  for (const tree of rows) tbody.append(tableRow(c, tree, ids, rowNumbers));
  table.append(tbody);
  panel.append(table);
  main.append(panel);
  main.append(tableFoot(s));
}

function tableFoot(s: Sheet): HTMLDivElement {
  const foot = element("div", "foot");
  const add = element("button", undefined, "+ row");
  add.addEventListener("click", addRow);
  const col = element("button", undefined, "+ column");
  col.addEventListener("click", () => {
    openCol();
  });
  const ren = element("button", undefined, "rename sheet");
  ren.addEventListener("click", () => {
    renameSheet(s);
  });
  const dup = element("button", undefined, "duplicate sheet");
  dup.title = "a new sheet with these columns and no rows";
  dup.addEventListener("click", () => {
    dupSheet(s);
  });
  const del = element("button", "del", "delete sheet");
  del.addEventListener("click", () => {
    delSheet(s);
  });
  foot.append(add);
  foot.append(col);
  foot.append(ren);
  foot.append(dup);
  foot.append(del);
  foot.append(
    element(
      "span",
      "hint",
      "row + adds a sub-row · click a row number to select · ⌘Z undo · ↑↓ move",
    ),
  );
  return foot;
}

function toggleSel(rowId: string, ids: string[], isShiftClick: boolean): void {
  const next = new Set(state.sel);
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

function bulkBar(c: Caps): HTMLDivElement {
  const s = c.s;
  const sc = c.sc;
  const n = present(state.sel).size;
  const bar = element("div");
  bar.id = "bulk";
  bar.append(element("span", "count", `${String(n)} selected`));
  bar.append(element("span", "sep"));

  if (sc) {
    bar.append(element("span", "caps", "set state"));
    const states = element("div", "states");
    const stateOptions = sc.options ?? [];
    for (const o of stateOptions) {
      const b = element("button", undefined, o);
      paint(b, o);
      b.addEventListener("click", () => {
        mutate(() => {
          for (const r of s.rows) if (isSelected(r.id)) r[sc.id] = o;
        });
      });
      states.append(b);
    }
    bar.append(states);
  }

  bar.append(element("span", "grow"));
  const cp = element("button", "quiet", "copy to…");
  cp.title = "copy these rows into another sheet";
  cp.addEventListener("click", () => {
    openCopy(s);
  });
  bar.append(cp);
  const del = element("button", "danger", "delete");
  del.addEventListener("click", () => {
    deleteRows(s, [...present(state.sel)]);
  });
  const cl = element("button", "quiet", "clear");
  cl.addEventListener("click", () => {
    state.sel = undefined;
    state.selAnchor = undefined;
    render();
  });
  bar.append(del);
  bar.append(cl);
  return bar;
}

// ================= board =================
function cardMeta(r: Row, metaCols: Column[]): HTMLDivElement {
  const meta = element("div", "meta");
  for (const mc of metaCols) {
    const metaValue = r[mc.id];
    if (mc.type === "check") {
      const isOn = isTicked(metaValue);
      const t = element("span", "tag", `${isOn ? "✓ " : "○ "}${mc.name}`);
      t.style.color = isOn ? "var(--text)" : "var(--faint)";
      meta.append(t);
      continue;
    }
    if (!metaValue) continue;
    const t = element("span", "tag", metaValue);
    paint(t, metaValue);
    meta.append(t);
  }
  return meta;
}

function boardCard(r: Row, pt: Column, colour: string, metaCols: Column[]): HTMLDivElement {
  const card = element("div", "card");
  card.draggable = true;
  card.style.borderLeftColor = colour;
  card.append(element("div", "title", textOr(r[pt.id], "untitled")));
  if (metaCols.length > 0) {
    const meta = cardMeta(r, metaCols);
    if (meta.childNodes.length > 0) card.append(meta);
  }
  card.addEventListener("dragstart", (event) => {
    state.dragId = r.id;
    card.classList.add("dragging");
    const transfer = present(event.dataTransfer);
    transfer.effectAllowed = "move";
    transfer.setData("text/plain", r.id);
  });
  card.addEventListener("dragend", () => {
    state.dragId = undefined;
    card.classList.remove("dragging");
  });
  return card;
}

function renderBoard(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  if (!sc) {
    const b = element("div", "blank");
    b.append(document.createTextNode("this sheet has no "));
    b.append(element("b", undefined, "select"));
    b.append(document.createTextNode(" column to group by."));
    b.append(element("small", undefined, "add one (e.g. “State”) to unlock the board."));
    main.append(b);
    return;
  }
  // A state column means the sheet has columns, so it has a primary one.
  const pt = present(c.pt);

  const board = element("div");
  board.id = "board";
  const rows = visible(s);
  const metaCols = s.columns
    .filter((x) => x !== sc && x !== pt && (x.type === "select" || x.type === "check"))
    .slice(0, 3);

  const column = (value: string, label: string, cards: Row[]): HTMLDivElement => {
    const sw = swatch(value);
    const col = element("div", "bcol");

    const head = element("div", "bhead");
    const dot = element("span", "dot");
    dot.style.background = sw.fg;
    dot.style.boxShadow = `0 0 0 3px ${sw.bg}`;
    head.append(dot);
    head.append(element("span", "label", label));
    head.append(element("span", "n", String(cards.length)));
    const add = element("button", "add", "+");
    add.title = "add card";
    add.addEventListener("click", () => {
      // A blank card cannot match an active filter; clear it, as the table's "+ row" does.
      state.q = "";
      mutate(() => {
        // The state last: a sheet without a text column is named by the state column itself.
        s.rows.push({ id: uid(), [pt.id]: "", [sc.id]: value });
      });
    });
    head.append(add);
    col.append(head);

    const list = element("div", "bcards");
    for (const r of cards) list.append(boardCard(r, pt, sw.fg, metaCols));
    if (cards.length === 0) list.append(element("div", "drop", "drop here"));
    col.append(list);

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
      const row = s.rows.find((x) => x.id === id);
      state.dragId = undefined;
      // A card already here stays as it is: in the trailing column that keeps a stray state.
      if (row && !cards.includes(row)) {
        mutate(() => {
          row[sc.id] = value;
        });
      }
    });
    return col;
  };

  const stateOptions = [...new Set(sc.options)]; // a file can list one twice
  if (stateOptions.length === 0 && s.rows.length === 0) {
    const b = element("div", "blank");
    b.append(element("b", undefined, sc.name));
    b.append(document.createTextNode(" has no options yet, so the board has no columns."));
    b.append(element("small", undefined, "edit the column in the table view to add some."));
    main.append(b);
    return;
  }
  const isIn = (r: Row, o: string): boolean => isValue(r[sc.id], o);
  for (const o of stateOptions) {
    const cards = rows.filter((r) => isIn(r, o));
    board.append(column(o, o, cards));
  }
  // Every row no option column holds -- no state, or one the options no longer list -- so that
  // no card silently drops off the board. A card dropped here loses its state.
  const others = rows.filter((r) => stateOptions.every((o) => !isIn(r, o)));
  if (others.length > 0) board.append(column("", "—", others));
  main.append(board);
}

// ================= day / timeline =================
const RAMP = [205, 150, 42, 285, 250];

function renderDay(c: Caps, main: HTMLElement): void {
  const s = c.s;
  // The day view is offered only for a sheet with a day column, so both of these exist.
  const dayCol = present(c.dayCol);
  const pt = present(c.pt);
  const box = element("div");
  box.id = "day";
  const grid = `display:grid;grid-template-columns:170px repeat(${String(c.slotCols.length)},minmax(122px,1fr))`;

  // `day` is "" for the rows on no listed day.
  const section = (day: string, rows: Row[]): void => {
    const sec = element("div", "dsec");
    const head = element("div", "dhead");
    const pill = element("span", "chip");
    pill.textContent = day || "unscheduled";
    paint(pill, day);
    head.append(pill);
    head.append(
      element("span", "count", `${String(rows.length)} ${day ? "scheduled" : "without a day"}`),
    );
    sec.append(head);

    const panel = element("div", "panel");
    panel.append(element("div", "dband"));

    const hdr = element("div", "dgrid");
    hdr.style.cssText = grid;
    hdr.append(element("div", "who", "who"));
    for (const [index, col] of c.slotCols.entries()) {
      const h = String(RAMP[index % RAMP.length]);
      const d = element("div", "slot", col.name);
      d.style.color = `hsl(${h} 55% ${state.DARK ? "68%" : "30%"})`;
      d.style.background = `hsl(${h} 55% 50% / .08)`;
      hdr.append(d);
    }
    panel.append(hdr);

    for (const r of rows) {
      const line = element("div", "dgrid");
      line.style.cssText = grid;
      line.append(element("div", "name", textOr(r[pt.id], "—")));
      for (const [index, col] of c.slotCols.entries()) {
        const h = String(RAMP[index % RAMP.length]);
        const cellBox = element("div", "cell");
        cellBox.dataset["field"] = fieldKey(r, col);
        const input = textField(textOr(r[col.id], ""));
        input.placeholder = "—";
        input.setAttribute("aria-label", `${textOr(r[pt.id], "row")} · ${col.name}`);
        input.style.borderLeft = `2px solid hsl(${h} 55% 50% / .35)`;
        // As in the table: one undo step per typed edit, taken at its first keystroke.
        let hasSnapshot = false;
        input.addEventListener("focus", () => {
          hasSnapshot = false;
        });
        input.addEventListener("input", () => {
          if (!hasSnapshot) snapshot();
          hasSnapshot = true;
          r[col.id] = input.value;
          save();
        });
        cellBox.append(input);
        line.append(cellBox);
      }
      panel.append(line);
    }
    sec.append(panel);
    box.append(sec);
  };

  const days = dayCol.options ?? [];
  const shown = visible(s);
  const isOn = (r: Row, day: string): boolean => isValue(r[dayCol.id], day);
  for (const day of days) {
    const onDay = shown.filter((r) => isOn(r, day));
    if (onDay.length > 0) section(day, onDay);
  }
  // No day, or one the options no longer list: still shown, so that no row silently drops out.
  const unscheduled = shown.filter((r) => days.every((day) => !isOn(r, day)));
  if (unscheduled.length > 0) section("", unscheduled);
  main.append(box);
}

// ================= relations =================
// done = 1, in-progress = ½, everything else 0 — averaged over the non-state selects.
const score = (v: Cell): number => {
  const k = textOr(v, "").toLowerCase();
  if (isDone(k)) return 1;
  if (["partial", "building", "wip", "fixing", "doing"].includes(k)) return 0.5;
  return 0;
};

function castHead(name: string, stateV: Cell, pct: number): HTMLDivElement {
  const ssw = swatch(stateV);
  const head = element("div", "chead");
  const ring = element("div", "ring");
  ring.style.cssText = `width:48px;height:48px;background:conic-gradient(${
    stateV ? ssw.fg : "var(--brand)"
  } ${String(pct)}%, var(--line) 0)`;
  const hole = element("i", undefined, `${String(pct)}%`);
  hole.style.cssText = "width:37px;height:37px;font-size:10px;color:var(--text)";
  ring.append(hole);
  head.append(ring);

  const who = element("div");
  who.style.cssText = "flex:1;min-width:0";
  who.append(element("div", "name", name));
  if (stateV) {
    const p = element("span", "statepill", stateV);
    paint(p, stateV);
    who.append(p);
  }
  head.append(who);
  return head;
}

function aspectLine(r: Row, col: Column): HTMLDivElement {
  const v = or(r[col.id], "none");
  const sw = swatch(v === "none" ? "" : v);
  const line = element("div", "aspect");
  line.append(element("span", "lbl", col.name));
  const bar = element("div", "bar");
  const fill = element("i");
  fill.style.width = `${String(Math.round(score(v) * 100))}%`;
  fill.style.background = v === "none" ? "var(--line2)" : sw.fg;
  bar.append(fill);
  line.append(bar);
  const tag = element("span", "val", v);
  paint(tag, v === "none" ? "" : v);
  line.append(tag);
  return line;
}

// Every row in any sheet whose ref column points at this one, in sheet, column and row order.
const referrers = (s: Sheet, name: string): { sheet: Sheet; row: Row }[] =>
  loadedBoard().sheets.flatMap((other) =>
    other.columns
      .filter((col) => col.type === "ref" && col.ref === s.id)
      .flatMap((col) =>
        other.rows
          .filter((rr) => linkText(rr[col.id]) === name)
          .map((row) => ({ row, sheet: other })),
      ),
  );

// "appears in" -- one link per sheet and description.
function appearsIn(s: Sheet, name: string): { sheet: Sheet; desc: string }[] {
  const links: { sheet: Sheet; desc: string }[] = [];
  const seen = new Set<string>();
  for (const { sheet, row } of referrers(s, name)) {
    const dc = sheet.columns.find((x) => x.type === "text");
    const desc = dc ? textOr(row[dc.id], "").trim() : "";
    const key = `${sheet.id}|${desc}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ desc, sheet });
  }
  return links;
}

function appearsBox(links: { sheet: Sheet; desc: string }[], name: string): HTMLDivElement {
  const box = element("div", "appears");
  box.append(element("div", "caps", "appears in"));
  const row = element("div", "row");
  for (const lk of links) {
    const b = element("button");
    b.title = `open in ${lk.sheet.name}`;
    b.append(element("b", undefined, lk.sheet.name));
    b.append(document.createTextNode(lk.desc || "—"));
    b.addEventListener("click", () => {
      jumpTo(lk.sheet.id, name);
    });
    row.append(b);
  }
  box.append(row);
  return box;
}

function renderRelations(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  // Relations need three select columns, so the sheet has a primary column.
  const pt = present(c.pt);
  const aspectCols = c.selCols.filter((x) => x !== sc);
  const noteCol = s.columns.find((x) => x.type === "text" && /note|desc/i.test(x.name));

  const grid = element("div");
  grid.id = "cast";

  for (const r of visible(s)) {
    const name = textOr(r[pt.id], "—");
    const stateV = sc ? or(r[sc.id], "") : "";
    const sum = aspectCols.reduce((a, x) => a + score(r[x.id]), 0);
    const pct = aspectCols.length > 0 ? Math.round((sum / aspectCols.length) * 100) : 0;

    const card = element("div", "ccard");
    card.append(castHead(name, stateV, pct));

    const asp = element("div", "aspects");
    for (const col of aspectCols) asp.append(aspectLine(r, col));
    card.append(asp);

    const links = appearsIn(s, name);
    if (links.length > 0) card.append(appearsBox(links, name));

    const note = noteCol ? textOr(r[noteCol.id], "") : "";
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
  x: number;
  y: number;
}

interface Edge {
  from: Point;
  to: Point;
  blocked: boolean;
}

interface GraphLayout {
  pos: Map<string, Point>;
  W: number;
  H: number;
}

function graphLayout(rows: Row[], blockerOf: (r: Row) => Row | undefined): GraphLayout {
  // depth = longest chain of blockers behind this row; a cycle stops at 0 rather than
  // recursing forever.
  const depth = new Map<string, number>();
  const walk = (r: Row, seen: Set<string>): number => {
    const known = depth.get(r.id);
    if (known !== undefined) return known;
    if (seen.has(r.id)) return 0;
    seen.add(r.id);
    const blocker = blockerOf(r);
    const d = blocker && blocker !== r ? walk(blocker, seen) + 1 : 0;
    depth.set(r.id, d);
    return d;
  };
  for (const r of rows) walk(r, new Set());

  const layers: Record<number, Row[]> = {};
  for (const r of rows) {
    const d = depth.get(r.id) ?? 0;
    const layer = layers[d] ?? [];
    layers[d] = layer;
    layer.push(r);
  }

  const pos = new Map<string, Point>();
  const depths = Object.keys(layers)
    .map(Number)
    .toSorted((a, b) => a - b);
  for (const d of depths) {
    const layer = present(layers[d]);
    for (const [index, r] of layer.entries()) {
      pos.set(r.id, { x: PX + d * GX, y: PY + index * GY });
    }
  }
  const maxL = Math.max(0, ...Object.keys(layers).map(Number));
  const maxR = Math.max(1, ...Object.values(layers).map((a) => a.length));
  const W = PX * 2 + maxL * GX + NW;
  const H = PY * 2 + (maxR - 1) * GY + NH;

  return { pos, W, H };
}

function graphEdges(
  rows: Row[],
  blockerOf: (r: Row) => Row | undefined,
  sc: Column | undefined,
  pos: Map<string, Point>,
): Edge[] {
  const edges: Edge[] = [];
  for (const r of rows) {
    const blocker = blockerOf(r);
    if (!blocker || blocker === r) continue;
    const from = pos.get(blocker.id);
    const to = pos.get(r.id);
    if (!from || !to) continue;
    // Without a state column no blocker can be done, so the edge counts as blocked.
    edges.push({ from, to, blocked: !(sc && isDone(blocker[sc.id])) });
  }

  return edges;
}

function graphNode(c: Caps, r: Row, p: Point): HTMLButtonElement {
  const s = c.s;
  const sc = c.sc;
  const pt = present(c.pt);
  const st = sc ? r[sc.id] : "";
  const sw = swatch(st);
  const name = textOr(r[pt.id], "—");
  const node = element("button", "node");
  node.style.left = `${String(p.x)}px`;
  node.style.top = `${String(p.y)}px`;
  node.style.borderLeftColor = sw.fg;
  node.append(element("span", "nm", name));
  if (st) {
    const pill = element("span", "st", st);
    paint(pill, st);
    node.append(pill);
  }
  node.addEventListener("click", () => {
    jumpTo(s.id, r[pt.id]);
  });
  return node;
}

function renderGraph(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  // The graph is offered only for a sheet that links to itself, so both of these exist.
  const selfReference = present(c.selfRef);
  const pt = present(c.pt);
  const rows = visible(s);
  const byName = new Map<string, Row>();
  for (const r of rows) {
    const n = textOr(r[pt.id], "");
    if (n) byName.set(n, r);
  }
  const blockerOf = (r: Row): Row | undefined => {
    const bv = r[selfReference.id];
    return bv ? byName.get(String(bv)) : undefined;
  };

  const { pos, W, H } = graphLayout(rows, blockerOf);
  const edges = graphEdges(rows, blockerOf, sc, pos);

  const panel = element("div", "panel");
  if (edges.length === 0) {
    const b = element("div", "blank");
    if (needle()) b.append("no dependencies between the rows that match the filter.");
    else {
      b.append(document.createTextNode("no dependencies yet — set a "));
      b.append(element("b", undefined, selfReference.name));
      b.append(document.createTextNode(" link on a row to see the chain."));
    }
    panel.append(b);
    main.append(panel);
    return;
  }

  const wrap = element("div");
  wrap.id = "graphwrap";
  wrap.style.width = `${String(W)}px`;
  wrap.style.height = `${String(H)}px`;

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(W));
  svg.setAttribute("height", String(H));
  for (const edge of edges) {
    const x1 = String(edge.from.x + NW);
    const y1 = String(edge.from.y + NH / 2);
    const x2 = String(edge.to.x);
    const y2 = String(edge.to.y + NH / 2);
    const mx = String((edge.from.x + NW + edge.to.x) / 2);
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", edge.blocked ? "var(--block)" : "var(--line2)");
    p.setAttribute("stroke-width", "2");
    svg.append(p);
  }
  wrap.append(svg);

  for (const r of rows) {
    const at = present(pos.get(r.id));
    wrap.append(graphNode(c, r, at));
  }

  panel.append(wrap);
  main.append(panel);
  main.append(
    element(
      "div",
      "note",
      "arrows point from blocker → dependent · pink = blocker not done · click a node to open it",
    ),
  );
}

// ================= overview =================
type ProjectEntry = Registry["projects"][number];

// A file that will not parse is there to be mended; one that is gone has to be found again.
const projectMeta = (p: ProjectEntry): string => {
  if (p.missing) return "file missing";
  if (p.invalid) return "invalid";
  return `${String(p.items)} items · ${String(p.sheets)} sheets`;
};

function projectSlot(p: ProjectEntry): HTMLDivElement {
  const isActive = p.id === state.projectId;
  const slot = element("div", "pslot");
  const hasNoBoard = p.missing || p.invalid;
  const b = element("button", `pcard${isActive ? " on" : ""}${hasNoBoard ? " gone" : ""}`);
  const nm = element("div", "nm");
  if (isActive) nm.append(element("i"));
  nm.append(document.createTextNode(p.name));
  b.append(nm);
  b.append(element("div", "meta", projectMeta(p)));
  b.title = p.path;
  // Another tab can have moved the server on: the project shown here then has to be opened again.
  if (!isActive || p.id !== state.REG.activeId) {
    b.addEventListener("click", () => {
      void switchProject(p.id);
    });
  }
  slot.append(b);

  // The open project has nowhere to switch back to if it removes itself, so it keeps no ✕.
  if (!isActive) {
    const x = element("button", "pdel", "✕");
    x.title = `remove ${p.name} from this list`;
    x.setAttribute("aria-label", `Remove ${p.name} from the list`);
    x.addEventListener("click", (event) => {
      event.stopPropagation();
      void removeProject(p);
    });
    slot.append(x);
  }
  return slot;
}

function projectsSection(): HTMLDivElement {
  const psec = element("div");
  const phead = element("div");
  phead.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px";
  const pcaps = element("span", "seccaps", "projects");
  pcaps.style.marginBottom = "0";
  phead.append(pcaps);
  const np = element("button", "primary", "+ new project");
  np.style.cssText = "padding:6px 12px;font-size:12px;border-radius:8px";
  np.addEventListener("click", newProject);
  phead.append(np);
  psec.append(phead);

  const prow = element("div", "prow");
  for (const p of state.REG.projects) prow.append(projectSlot(p));
  psec.append(prow);
  return psec;
}

interface SheetProgress {
  s: Sheet;
  sc: Column | undefined;
  opts: string[];
  total: number;
  pct: number | undefined;
}

// Completion over the sheets whose state column has a done option, and each sheet's own share.
function sheetProgress(): { done: number; total: number; sheetCards: SheetProgress[] } {
  let total = 0;
  let done = 0;
  const sheetCards = loadedBoard().sheets.map((s) => {
    const sc = stateCol(s);
    const options = sc?.options ?? [];
    const isCompletable = options.some((o) => isDone(o));
    const n = s.rows.length;
    const d = sc ? s.rows.filter((r) => isDone(r[sc.id])).length : 0;
    if (isCompletable) {
      total += n;
      done += d;
    }
    return {
      s,
      sc,
      opts: options,
      total: n,
      pct: isCompletable && n ? Math.round((d / n) * 100) : undefined,
    };
  });
  return { done, sheetCards, total };
}

// Rows whose link points at a row that is not done yet.
function blockedBy(s: Sheet, c: Column): ListEntry[] {
  const blocked: ListEntry[] = [];
  const target = loadedBoard().sheets.find((x) => x.id === c.ref);
  if (!target) return blocked;
  const tsc = stateCol(target);
  if (!tsc) return blocked;
  const tp = primaryText(target);
  const sp = primaryText(s);
  for (const r of s.rows) {
    const v = r[c.id];
    if (!v) continue;
    const trow = target.rows.find((x) => linkText(x[present(tp).id]) === linkText(v));
    if (!trow || isDone(trow[tsc.id])) continue;
    blocked.push({
      sheet: s,
      name: r[present(sp).id],
      tail: `→ ${String(v)}`,
      state: or(trow[tsc.id], "?"),
    });
  }
  return blocked;
}

function attentionEntries(): ListEntry[] {
  const attention: ListEntry[] = [];
  for (const s of loadedBoard().sheets) {
    const sc = stateCol(s);
    if (!sc) continue;
    const sp = primaryText(s);
    for (const r of s.rows) {
      if (!BAD.has(textOr(r[sc.id], "").toLowerCase())) continue;
      attention.push({
        sheet: s,
        name: r[present(sp).id],
        tail: s.name,
        state: r[sc.id],
      });
    }
  }
  return attention;
}

function dashTiles(overall: number, blocked: number, attention: number): HTMLDivElement {
  const tiles = element("div", "tiles");
  const ov = element("div", "overall");
  const ring = element("div", "ring");
  ring.style.cssText = `width:70px;height:70px;background:conic-gradient(var(--brand) ${String(overall)}%, var(--line) 0)`;
  const hole = element("i", undefined, `${String(overall)}%`);
  hole.style.cssText = "width:54px;height:54px;font-size:15px";
  ring.append(hole);
  ov.append(ring);
  const ovt = element("div");
  const ovName = element("div", undefined, loadedBoard().project || "");
  ovName.style.cssText = "font-weight:600;font-size:15px";
  const ovSub = element("div", undefined, "overall completion");
  ovSub.style.cssText = "color:var(--muted);font-family:var(--mono);font-size:11px";
  ovt.append(ovName);
  ovt.append(ovSub);
  ov.append(ovt);
  tiles.append(ov);

  const items = loadedBoard().sheets.reduce((a, s) => a + s.rows.length, 0);
  const tileData = [
    { k: "sheets", v: String(loadedBoard().sheets.length), c: "var(--text)" },
    { k: "items", v: String(items), c: "var(--text)" },
    {
      k: "blocked",
      v: String(blocked),
      c: blocked > 0 ? "var(--block)" : "var(--faint)",
    },
    {
      k: "needs attention",
      v: String(attention),
      c: attention > 0 ? "var(--warn)" : "var(--faint)",
    },
  ];
  for (const t of tileData) {
    const d = element("div", "tile");
    const v = element("div", "v", t.v);
    v.style.color = t.c;
    d.append(v);
    d.append(element("div", "k", t.k));
    tiles.append(d);
  }
  return tiles;
}

function sheetCard(card: SheetProgress): HTMLButtonElement {
  const sc = card.sc;
  const b = element("button", "scard");
  const top = element("div", "top");
  top.append(element("span", "nm", card.s.name));
  top.append(element("span", "pct", card.pct === undefined ? "—" : `${String(card.pct)}%`));
  b.append(top);
  if (sc && card.total) {
    const segs = element("div", "segs");
    for (const o of card.opts) {
      const n = card.s.rows.filter((r) => isValue(r[sc.id], o)).length;
      if (!n) continue;
      const seg = element("div");
      seg.style.cssText = `height:100%;width:${String((n / card.total) * 100)}%;background:${
        swatch(o).fg
      }`;
      seg.title = `${o} · ${String(n)}`;
      segs.append(seg);
    }
    b.append(segs);
  }
  b.append(element("div", "rows", `${String(card.total)} rows`));
  b.addEventListener("click", () => {
    openSheet(card.s.id);
    state.view = "table";
    render();
  });
  return b;
}

function renderDash(main: HTMLElement): void {
  const box = element("div");
  box.id = "dash";

  box.append(projectsSection());

  // overall ring + tiles
  const { done, total, sheetCards } = sheetProgress();
  const blocked = loadedBoard().sheets.flatMap((s) =>
    s.columns.filter((c) => c.type === "ref").flatMap((c) => blockedBy(s, c)),
  );
  const attention = attentionEntries();
  const overall = total ? Math.round((done / total) * 100) : 0;
  box.append(dashTiles(overall, blocked.length, attention.length));

  // per-sheet progress
  const ssec = element("div");
  ssec.append(element("div", "seccaps", "sheets"));
  const sgrid = element("div", "sheetgrid");
  for (const card of sheetCards) sgrid.append(sheetCard(card));
  ssec.append(sgrid);
  box.append(ssec);

  // live lists
  const lists = element("div", "lists");
  lists.append(listCard("blocked", "var(--block)", blocked, "nothing blocked — clear runway ✦"));
  lists.append(listCard("needs attention", "var(--warn)", attention, "all clear"));
  box.append(lists);

  main.append(box);
}

function listCard(
  title: string,
  colour: string,
  entries: ListEntry[],
  emptyText: string,
): HTMLDivElement {
  const card = element("div", "list");
  const top = element("div", "top");
  const dot = element("i");
  dot.style.background = colour;
  top.append(dot);
  top.append(element("span", "caps", title));
  top.append(element("span", "n", String(entries.length)));
  card.append(top);

  const items = element("div", "items");
  if (entries.length === 0) items.append(element("div", "none", emptyText));
  for (const entry of entries) {
    const b = element("button");
    const what = element("span", "what");
    what.append(document.createTextNode(textOr(entry.name, "—")));
    what.append(element("span", undefined, entry.tail));
    b.append(what);
    const st = element("span", "chip", entry.state);
    paint(st, entry.state);
    b.append(st);
    b.addEventListener("click", () => {
      jumpTo(entry.sheet.id, entry.name);
    });
    items.append(b);
  }
  card.append(items);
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
const fieldKey = (r: Row, c?: Column): string => JSON.stringify(c ? [r.id, c.id] : [r.id]);

// Told apart by kind, not by place: a redraw can put a button in front of the others.
const kindOf = (control: Element): string =>
  control instanceof HTMLButtonElement ? control.className : control.tagName;

interface TypingAt {
  key: string | undefined;
  kind: string; // which of the field's controls: a cell can hold buttons beside its input
  selection: [start: number | null, end: number | null] | undefined; // of a text field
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

function renderMain(c: Caps): void {
  const isSameSurface =
    state.mainRenderState !== undefined &&
    state.mainRenderState.projectId === state.projectId &&
    state.mainRenderState.sheetId === state.sheetId &&
    state.mainRenderState.view === state.view &&
    state.mainRenderState.dash === state.dash;
  const scroll = isSameSurface
    ? {
        windowX: window.scrollX,
        windowY: window.scrollY,
        inner: Array.from(scrollers(), (node) => ({ left: node.scrollLeft, top: node.scrollTop })),
      }
    : undefined;
  const main = clear($("#main", HTMLElement));
  if (state.dash) renderDash(main);
  else
    switch (state.view) {
      case "board": {
        renderBoard(c, main);
        break;
      }
      case "day": {
        renderDay(c, main);
        break;
      }
      case "cast": {
        renderRelations(c, main);
        break;
      }
      case "graph": {
        renderGraph(c, main);
        break;
      }
      default: {
        renderTable(c, main);
      }
    }

  state.mainRenderState = {
    projectId: state.projectId,
    sheetId: state.sheetId,
    view: state.view,
    dash: state.dash,
  };
  if (!scroll) return;
  for (const [index, node] of scrollers().entries()) node.scrollTo(scroll.inner[index] ?? {});
  window.scrollTo(scroll.windowX, scroll.windowY);
}

// The page without a board: the reason in the main area, and the overview's projects to move on.
function renderLoadError(reason: string): void {
  const active = state.REG.projects.find((p) => p.id === state.projectId);
  $("#proj", HTMLElement).textContent = active?.name ?? "";
  $("#overview", HTMLElement).classList.toggle("on", state.dash);
  for (const id of ["#views", "#tabs", "#sub"]) clear($(id, HTMLElement)).style.display = "none";
  const main = clear($("#main", HTMLElement));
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
  const c = caps();
  // a view whose shape has gone away falls back rather than rendering nothing
  if (
    (state.view === "day" && !c.day) ||
    (state.view === "cast" && !c.relations) ||
    (state.view === "graph" && !c.graph)
  ) {
    state.view = "table";
  }
  const typing = typingAt();
  renderHeader(c);
  renderTabs();
  renderSub(c);
  renderMain(c);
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
  if (active?.matches(held)) active.addEventListener("blur", renderSoon, { once: true });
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

function toggleRow(s: Sheet, r: Row): void {
  const isCollapsing = !r.collapsed;
  const hidden = rowFamilyIds(s, [r.id]);
  hidden.delete(r.id);
  mutate(() => {
    if (isCollapsing) r.collapsed = true;
    else delete r.collapsed;
    // A collapsed selected child would be invisible but still affected by bulk actions.
    if (!isCollapsing || !state.sel) return;
    const next = new Set(state.sel);
    for (const id of hidden) next.delete(id);
    storeSel(next);
    state.selAnchor = undefined;
  });
}

function addSubRow(s: Sheet, parent: Row): void {
  const family = rowFamilyIds(s, [parent.id]);
  let after = s.rows.indexOf(parent);
  for (const [index, r] of s.rows.entries()) {
    if (family.has(r.id)) after = Math.max(after, index);
  }
  const made: Row = { id: uid(), parentId: parent.id };
  // A blank row cannot match an active filter. Reveal it before rendering so focus has a
  // visible target and the add action never looks like it failed.
  state.q = "";
  // The filter also shows rows inside a collapsed branch, so every level above opens too.
  const byId = new Map(s.rows.map((r) => [r.id, r]));
  const opened = new Set<Row>();
  let above: Row | undefined = parent;
  while (above && !opened.has(above)) {
    opened.add(above);
    above = above.parentId === undefined ? undefined : byId.get(above.parentId);
  }
  mutate(() => {
    for (const r of opened) delete r.collapsed;
    s.rows.splice(after + 1, 0, made);
  });
  focusRow(made.id);
}

function deleteRows(s: Sheet, rowIds: string[]): void {
  const requested = new Set(rowIds.filter((id) => s.rows.some((r) => r.id === id)));
  if (requested.size === 0) return;
  const family = rowFamilyIds(s, requested);
  const nested = [...family].filter((id) => !requested.has(id)).length;
  if (nested) {
    const subject = requested.size === 1 ? "this row" : `${String(requested.size)} selected rows`;
    if (
      !confirm(`Delete ${subject} and ${String(nested)} nested sub-row${nested === 1 ? "" : "s"}?`)
    ) {
      return;
    }
  }
  mutate(() => {
    s.rows = s.rows.filter((r) => !family.has(r.id));
    if (state.sel) {
      const next = new Set(state.sel);
      for (const id of family) next.delete(id);
      storeSel(next);
    }
    state.selAnchor = undefined;
  });
}

function addRow(): void {
  const s = sheet();
  const made: Row = { id: uid() };
  state.q = "";
  state.dash = false; // the palette offers this on the overview too, where no row shows
  mutate(() => {
    s.rows.push(made);
  });
  focusRow(made.id);
}

function addSheet(): void {
  ask("New sheet name", "", "", (v) => {
    const id = uid();
    mutate(() => {
      loadedBoard().sheets.push({
        id,
        name: v,
        columns: [
          { id: uid(), name: "Item", type: "text", w: 240 },
          {
            id: uid(),
            name: "State",
            type: "select",
            w: 120,
            options: ["todo", "doing", "done"],
          },
        ],
        rows: [],
      });
    });
    openSheet(id);
    render();
  });
}

// ---- copy rows into another sheet ----

// Columns are paired by name, so a row can cross into a sheet that is not shaped like its
// own. Whatever finds no name over there is dropped, and the dialog says so before you commit.
const pairKey = (c: Column): string => c.name.trim().toLowerCase();

function colPairs(from: Sheet, to: Sheet): { pairs: [string, string][]; dropped: string[] } {
  const there = new Map(to.columns.map((c) => [pairKey(c), c.id]));
  const pairs: [string, string][] = [];
  const dropped: string[] = [];
  for (const c of from.columns) {
    const hit = there.get(pairKey(c));
    if (hit) pairs.push([c.id, hit]);
    else dropped.push(c.name);
    there.delete(pairKey(c)); // taken: a second column of this name has nowhere to go
  }
  return { pairs, dropped };
}

function copyRowsTo(s: Sheet, to: Sheet): void {
  const { pairs } = colPairs(s, to);
  const originals = s.rows.filter((r) => isSelected(r.id));
  const copiedIds = new Map(originals.map((r) => [r.id, uid()]));
  const made = originals.map((r) => {
    const row: Row = { id: present(copiedIds.get(r.id)) };
    for (const [from, into] of pairs) if (r[from] !== undefined) row[into] = r[from];
    // Only a parent that is copied too has a copy to point at.
    const parentCopy = r.parentId === undefined ? undefined : copiedIds.get(r.parentId);
    if (parentCopy !== undefined) row.parentId = parentCopy;
    if (r.collapsed && originals.some((x) => x.parentId === r.id)) row.collapsed = true;
    return row;
  });
  // Land on the copies with them still selected: seeing the rows arrive beats being told they
  // did. Undo takes the whole paste back in one step.
  openSheet(to.id);
  storeSel(new Set(made.map((r) => r.id)));
  mutate(() => {
    to.rows.push(...made);
  });
}

function openCopy(s: Sheet): void {
  const n = present(state.sel).size;
  $("#copyTitle", HTMLElement).textContent = `Copy ${String(n)} row${n === 1 ? "" : "s"} to…`;
  const list = clear($("#copyList", HTMLElement));
  const others = loadedBoard().sheets.filter((x) => x.id !== s.id);
  if (others.length === 0) {
    list.append(element("div", "none", "there is no other sheet to copy into"));
  }
  for (const to of others) {
    const { pairs, dropped } = colPairs(s, to);
    const b = element("button");
    b.append(element("span", "nm", to.name));
    const carried = pairs.length;
    let hint;
    if (!carried) hint = "no column names match";
    else if (dropped.length === 0) hint = `all ${String(carried)} columns carry`;
    else
      hint = `${String(carried)}/${String(s.columns.length)} columns · drops ${dropped.join(", ")}`;
    b.append(element("span", "cols", hint));
    // Nothing to carry means nothing but blank rows would land there.
    b.disabled = !carried;
    b.addEventListener("click", () => {
      $("#copyDlg", HTMLDialogElement).close();
      copyRowsTo(s, to);
    });
    list.append(b);
  }
  $("#copyDlg", HTMLDialogElement).showModal();
}
$("#copyCancel", HTMLElement).addEventListener("click", () => {
  $("#copyDlg", HTMLDialogElement).close();
});

function renameSheet(s: Sheet): void {
  ask("Rename sheet", s.name, "", (v) => {
    mutate(() => {
      s.name = v;
    });
  });
}

// Columns only, never rows. A ref column keeps pointing at the sheet it already pointed at:
// the link still means "a character", and re-aiming it at the empty copy would break it.
function dupSheet(s: Sheet): void {
  ask("Duplicate sheet", `${s.name} copy`, "same columns, no rows", (v) => {
    const id = uid();
    const columns = s.columns.map((c) => {
      // Fresh column ids: a column id is the key a cell lives under inside a row.
      const copy: Column = { ...c, id: uid() };
      if (c.options) copy.options = [...c.options];
      return copy;
    });
    mutate(() => {
      loadedBoard().sheets.push({ id, name: v, columns, rows: [] });
    });
    openSheet(id);
    render();
  });
}

function delSheet(s: Sheet): void {
  if (loadedBoard().sheets.length < 2) {
    alert("The last sheet stays.");
    return;
  }
  if (!confirm(`Delete the sheet “${s.name}” and its ${String(s.rows.length)} rows?`)) return;
  mutate(() => {
    const board = loadedBoard();
    board.sheets = board.sheets.filter((x) => x !== s);
  });
  openSheet(present(loadedBoard().sheets[0]).id);
  render();
}

// ---- column editor ----
const COLTYPES: [CellType, string][] = [
  ["text", "text"],
  ["ref", "link"],
  ["select", "select"],
  ["number", "number"],
  ["check", "check"],
];

function openCol(c?: Column): void {
  const draft: ColDraft = {
    editing: c,
    name: c ? c.name : "",
    type: c ? c.type : "text",
    opts: c?.options ? c.options.join(", ") : "",
    ref: or(c?.ref, present(loadedBoard().sheets[0]).id),
  };
  state.colDraft = draft;
  $("#colTitle", HTMLElement).textContent = c ? "Edit column" : "New column";
  $("#colName", HTMLInputElement).value = draft.name;
  $("#colOpts", HTMLInputElement).value = draft.opts;
  $("#colDel", HTMLElement).style.display = c ? "" : "none";

  const referenceSelect = clear($("#colRef", HTMLSelectElement));
  for (const s of loadedBoard().sheets) referenceSelect.append(new Option(s.name, s.id));
  referenceSelect.value = draft.ref;

  drawColTypes();
  $("#colDlg", HTMLDialogElement).showModal();
  $("#colName", HTMLInputElement).focus();
}

function drawColTypes(): void {
  const box = clear($("#colTypes", HTMLElement));
  for (const [id, label] of COLTYPES) {
    const b = element("button", present(state.colDraft).type === id ? "on" : "", label);
    b.type = "button";
    b.addEventListener("click", () => {
      present(state.colDraft).type = id;
      drawColTypes();
    });
    box.append(b);
  }
  $("#colOptWrap", HTMLElement).style.display =
    present(state.colDraft).type === "select" ? "" : "none";
  $("#colRefWrap", HTMLElement).style.display =
    present(state.colDraft).type === "ref" ? "" : "none";
}

// The options as the dialog leaves them. An option in the file can hold a comma, which the box
// cannot tell from a separator, so a box left alone keeps the options it was filled from.
const editedOptions = (draft: ColDraft): string[] | undefined => {
  if (draft.type !== "select") return undefined;
  const text = $("#colOpts", HTMLInputElement).value;
  const kept = draft.editing?.options;
  if (kept && text === draft.opts) return kept;
  const options = text.split(",").map((x) => x.trim());
  return [...new Set(options.filter(Boolean))];
};

// A sheet's links go by its naming column. When a column change moves that to another column, the
// links look for names that are not there, so say what happened.
const noteNaming = (s: Sheet, before: Column | undefined): void => {
  const now = primaryText(s);
  const isLinked = loadedBoard().sheets.some((x) =>
    x.columns.some((c) => c.type === "ref" && c.ref === s.id && x.rows.some((r) => r[c.id])),
  );
  if (isLinked && now && now !== before)
    setStatus(`links to ${s.name} now go by its column “${now.name}”`);
};

$("#colCancel", HTMLElement).addEventListener("click", () => {
  $("#colDlg", HTMLDialogElement).close();
});
$("#colSave", HTMLElement).addEventListener("click", () => {
  const name = $("#colName", HTMLInputElement).value.trim();
  if (!name) {
    $("#colName", HTMLInputElement).focus();
    return;
  }
  const s = sheet();
  const draft = present(state.colDraft);
  const type = draft.type;
  const options = editedOptions(draft);
  const reference = type === "ref" ? $("#colRef", HTMLSelectElement).value : undefined;
  const naming = primaryText(s);
  mutate(() => {
    if (draft.editing) Object.assign(draft.editing, { name, type, options, ref: reference });
    else s.columns.push({ id: uid(), name, type, options, ref: reference, w: 150 });
  });
  noteNaming(s, naming);
  $("#colDlg", HTMLDialogElement).close();
});
$("#colDel", HTMLElement).addEventListener("click", () => {
  const c = present(state.colDraft).editing;
  if (!c || !confirm(`Delete column “${c.name}” and its data?`)) return;
  const s = sheet();
  const naming = primaryText(s);
  mutate(() => {
    s.columns = s.columns.filter((x) => x !== c);
    for (const r of s.rows) Reflect.deleteProperty(r, c.id);
  });
  noteNaming(s, naming);
  $("#colDlg", HTMLDialogElement).close();
});

// ---- prompt ----
function ask(title: string, value: string, hint: string, done: (value: string) => void): void {
  state.promptDone = done;
  $("#promptTitle", HTMLElement).textContent = title;
  $("#promptVal", HTMLInputElement).value = value || "";
  $("#promptHint", HTMLElement).textContent = hint || "";
  $("#promptDlg", HTMLDialogElement).showModal();
  $("#promptVal", HTMLInputElement).select();
}
const okPrompt = (): void => {
  const v = $("#promptVal", HTMLInputElement).value.trim();
  $("#promptDlg", HTMLDialogElement).close();
  if (v && state.promptDone) state.promptDone(v);
  state.promptDone = undefined;
};
$("#promptOk", HTMLElement).addEventListener("click", okPrompt);
$("#promptCancel", HTMLElement).addEventListener("click", () => {
  $("#promptDlg", HTMLDialogElement).close();
});
$("#promptVal", HTMLInputElement).addEventListener("keydown", (event) => {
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

async function loadProjects(): Promise<void> {
  try {
    const response = await fetch("/api/projects");
    if (response.ok) state.REG = fromJson("projects", await response.json());
    state.projectId ??= state.REG.activeId;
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
    state.DB = undefined;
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
  const isMidEdit = !state.DB || state.dirty || state.stale;
  const isMidMove = state.dragId !== undefined || state.isPressed;
  const isMidField = document.hasFocus() && document.activeElement?.matches(UNFINISHED) === true;
  return isMidEdit || isMidMove || isMidField || !!document.querySelector("dialog[open]");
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
  if (state.dash) await loadProjects(); // the overview shows the project's own counts beside these
  // Work may have begun, or a save finished, while the answer was on its way.
  if (!isAtRevision(etag) || isBusy()) return;
  const typing = typingAt();
  // Leaving the field commits it to the board it was typed into, which can itself start a save.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (isBusy()) return;
  holdBoard(board);
  state.etag = response.headers.get("ETag") ?? undefined;
  // A snapshot is a whole board, so undoing past this point would erase what was just taken in.
  undoStack.length = 0;
  state.sel = undefined;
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
  if (state.REG.activeId !== state.projectId) return;
  try {
    await loadData();
  } catch {
    return; // the server is away
  }
  if (state.loadError !== loadError) render();
}

async function refresh(): Promise<void> {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    if (state.loadError !== undefined) await retryLoad();
    else if (state.hasFailed && state.dirty) await flush();
    else await takeNewerBoard();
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

async function openProject(id: string): Promise<void> {
  // Never carry an unsaved edit across a project switch, and never drop one unasked.
  await flush();
  if (state.dirty && !confirm("Your last change was not saved. Switch anyway and lose it?")) return;
  const response = await fetch("/api/projects/active", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!response.ok) {
    const body = fromJson("failed", await replyJson(response));
    await loadProjects();
    render();
    setStatus(`could not open that project: ${or(body.error, String(response.status))}`);
    return;
  }
  // The other project starts clean: the unsaved edit and its failure stay behind.
  state.dirty = false;
  state.hasFailed = false;
  state.rename = undefined;
  state.stale = false;
  setSaved("saved");
  undoStack.length = 0;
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
async function removeProject(p: ProjectOverview): Promise<void> {
  // The picker opens the gameplan.json of a folder; a board of another name needs the command.
  const back = /[/\\]gameplan\.json$/i.test(p.path)
    ? "by picking that folder again"
    : "by starting gameplan with --file and that path";
  const gone = p.missing
    ? `Remove “${p.name}” from the list?\n\nIts board file is already missing.`
    : `Remove “${p.name}” from the list?\n\nThe board file stays where it is:\n${p.path}\n\nYou can add it back any time ${back}.`;
  if (!confirm(gone)) return;

  const response = await fetch("/api/projects", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: p.id }),
  });
  const body = fromJson("removed", await replyJson(response));
  if (!response.ok) {
    alert(`Could not remove that project:\n${String(or(body.error, response.status))}`);
    return;
  }
  state.REG = body; // the server hands back the list it is left with
  render();
}

/* ---- folder picker ----
   A browser cannot hand us a real directory path (showDirectoryPicker and
   webkitdirectory both withhold it), so the server lists folders and we browse them
   here. Typing a path still works — the box is live. */

const setNote = (text: string, isError?: boolean): void => {
  const n = $("#pickNote", HTMLElement);
  n.textContent = text || "";
  n.className = isError ? "bad" : "";
};

async function browseTo(directory: string | null): Promise<void> {
  const url = directory ? `/api/browse?dir=${encodeURIComponent(directory)}` : "/api/browse";
  // Listings can answer out of order; only the one asked for last may draw, or a slow earlier
  // folder would replace the one the user moved on to, and "use this folder" would take it.
  state.pickRequest += 1;
  const request = state.pickRequest;
  const pathField = $("#pickPath", HTMLInputElement);
  const asked = pathField.value;
  let data: Answer<BrowseResponse>;
  try {
    const response = await fetch(url);
    data = fromJson("browse", await response.json());
    if (!response.ok) throw new Error(or(data.error, String(response.status)));
  } catch (error) {
    if (request !== state.pickRequest) return;
    setNote((error instanceof Error ? error.message : "") || "cannot read that folder", true);
    return;
  }
  if (request !== state.pickRequest) return;
  setNote("");
  state.pickPath = data.path;
  // A path typed while this listing was on its way is the user's: leave it.
  if (pathField.value === asked) pathField.value = data.path;
  $("#pickUp", HTMLButtonElement).disabled = !data.parent;
  state.pickParent = data.parent ?? "";

  const roots = clear($("#pickRoots", HTMLElement));
  for (const r of data.roots) {
    const b = element("button", undefined, r.name);
    b.type = "button";
    b.title = r.path;
    b.addEventListener("click", () => {
      void browseTo(r.path);
    });
    roots.append(b);
  }

  const list = clear($("#pickList", HTMLElement));
  if (data.dirs.length === 0) {
    list.append(element("div", "none", "no sub-folders here"));
    return;
  }
  for (const d of data.dirs) {
    const b = element("button");
    b.type = "button";
    b.append(element("span", "ico", "▸"));
    b.append(element("span", "nm", d.name));
    if (d.hasBoard) b.append(element("span", "board", "board"));
    b.addEventListener("click", () => {
      void browseTo(d.path);
    });
    list.append(b);
  }
}

function newProject(): void {
  setNote("");
  $("#pickDlg", HTMLDialogElement).showModal();
  void browseTo(""); // starts in the folder of the project you already have open
}

async function pickProject(): Promise<void> {
  // A folder's name can end in a space, so only a path typed by hand is trimmed.
  const typed = $("#pickPath", HTMLInputElement).value;
  const directory = typed === state.pickPath ? typed : typed.trim() || state.pickPath;
  if (!directory) return;
  const response = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir: directory }),
  });
  const body = fromJson("created", await replyJson(response));
  if (!response.ok) {
    setNote(or(body.error, `could not use that folder (${String(response.status)})`), true);
    return;
  }
  $("#pickDlg", HTMLDialogElement).close();
  await switchProject(body.id); // an existing board is opened, never overwritten
}

// Bound once: each folder the picker shows only moves the parent this button goes up to.
$("#pickUp", HTMLButtonElement).addEventListener("click", () => {
  if (state.pickParent) void browseTo(state.pickParent);
});
$("#pickCancel", HTMLElement).addEventListener("click", () => {
  $("#pickDlg", HTMLDialogElement).close();
});
$("#pickPath", HTMLInputElement).addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  void browseTo($("#pickPath", HTMLInputElement).value.trim());
});
$("#pickOk", HTMLElement).addEventListener("click", () => {
  void pickProject();
});

// ================= command palette =================
function viewCommands(c: Caps): PaletteItem[] {
  const cmds: PaletteItem[] = [];
  for (const v of VIEWS) {
    if (v.id === state.view && !state.dash) continue;
    if (!v.always && !c[v.cap]) continue;
    cmds.push({
      icon: "▦",
      label: `Switch to ${v.id === "cast" ? "relations" : v.id}`,
      hint: "view",
      run: () => {
        state.view = v.id;
        state.dash = false;
        render();
      },
    });
  }
  return cmds;
}

function sheetCommands(): PaletteItem[] {
  const cmds: PaletteItem[] = [];
  for (const other of loadedBoard().sheets) {
    if (other.id === state.sheetId) continue;
    cmds.push({
      icon: "›",
      label: `Go to ${other.name}`,
      hint: "sheet",
      run: () => {
        openSheet(other.id);
        render();
      },
    });
  }
  return cmds;
}

// Up to five rows of the open sheet whose text holds the query.
function rowHits(s: Sheet, query: string, typed: string): PaletteItem[] {
  const pt = primaryText(s);
  const hits: PaletteItem[] = [];
  for (const r of s.rows) {
    const text = s.columns
      .map((col) => r[col.id])
      .filter((v) => typeof v === "string")
      .join(" ")
      .toLowerCase();
    if (!text.includes(query)) continue;
    hits.push({
      icon: "·",
      label: textOr(r[present(pt).id], "row"),
      hint: s.name,
      run: () => {
        state.q = typed;
        // Found across two of its cells, which the filter does not do: go by its name instead.
        if (!visible(s).includes(r)) state.q = linkText(r[present(pt).id]);
        state.view = "table";
        state.dash = false;
        render();
      },
    });
    if (hits.length >= 5) break;
  }
  return hits;
}

function palItems(): PaletteItem[] {
  const typed = $("#palQ", HTMLInputElement).value.trim();
  const query = typed.toLowerCase();
  const s = sheet();
  const c = caps();
  const cmds: PaletteItem[] = [
    { icon: "+", label: "New row", hint: "enter", run: addRow },
    {
      icon: "▤",
      label: "New column",
      hint: "",
      run: () => {
        openCol();
      },
    },
    { icon: "⊞", label: "New sheet", hint: "", run: addSheet },
    {
      icon: "✎",
      label: "Rename sheet",
      hint: "",
      run: () => {
        renameSheet(s);
      },
    },
    {
      icon: "⧉",
      label: "Duplicate sheet",
      hint: "columns",
      run: () => {
        dupSheet(s);
      },
    },
    { icon: "◐", label: "Toggle theme", hint: "", run: toggleTheme },
    {
      icon: "◧",
      label: state.dash ? "Close overview" : "Open overview",
      hint: "",
      run: () => {
        void toggleOverview();
      },
    },
    ...viewCommands(c),
    ...sheetCommands(),
  ];

  const items = cmds.filter((x) => !query || x.label.toLowerCase().includes(query));
  if (query) items.push(...rowHits(s, query, typed));
  return items;
}

function drawPalette(): void {
  const items = palItems();
  if (state.palIndex >= items.length) state.palIndex = 0;
  const box = clear($("#palList", HTMLElement));
  if (items.length === 0) {
    box.append(element("div", "none", "no matches"));
    return;
  }
  for (const [index, it] of items.entries()) {
    const b = element("button", index === state.palIndex ? "on" : "");
    b.append(element("span", "icon", it.icon));
    b.append(element("span", "lbl", it.label));
    b.append(element("span", "hint", it.hint));
    b.addEventListener("click", () => {
      $("#palDlg", HTMLDialogElement).close();
      it.run();
    });
    box.append(b);
  }
  box.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}

function openPalette(): void {
  if (!state.DB) return; // it lists the board's commands and rows, so it waits until the board loads
  state.palIndex = 0;
  $("#palQ", HTMLInputElement).value = "";
  drawPalette();
  $("#palDlg", HTMLDialogElement).showModal();
  $("#palQ", HTMLInputElement).focus();
}
$("#palQ", HTMLInputElement).addEventListener("input", () => {
  state.palIndex = 0;
  drawPalette();
});
$("#palQ", HTMLInputElement).addEventListener("keydown", (event) => {
  if (event.isComposing) return; // the key belongs to the input method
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
      $("#palDlg", HTMLDialogElement).close();
      it.run();
      break;
    }
  }
});

// ================= chrome =================
function toggleTheme(): void {
  if (!state.DB) return; // the repaint below draws the board, so the button waits until it loads
  document.documentElement.dataset["theme"] = state.DARK ? "light" : "dark";
  render(); // re-reads --dark, then repaints every hue-derived colour for the new theme
}
async function toggleOverview(): Promise<void> {
  // The overview summarises the board, so it waits until the board loads -- or until the server
  // has said why it cannot, when the projects are the way on.
  if (!state.DB && state.loadError === undefined) return;
  state.dash = !state.dash;
  if (state.dash) await loadProjects();
  render();
}
// The system can switch themes by itself; colours drawn from a value are set per element.
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  // Drawing would commit a name that is still being typed.
  if (state.DB) renderUnlessHeld("#main input, #main textarea");
});
$("#theme", HTMLElement).addEventListener("click", toggleTheme);
$("#search", HTMLElement).addEventListener("click", openPalette);
$("#overview", HTMLElement).addEventListener("click", () => {
  void toggleOverview();
});

// There is no redo, and undoing once more would be the opposite of what its keys ask for.
const isRedo = (event: KeyboardEvent): boolean => event.shiftKey || event.key.toLowerCase() === "y";

addEventListener("keydown", (event) => {
  if (!event.metaKey && !event.ctrlKey) return;
  const isTyping =
    event.target instanceof Element && event.target.matches("input:not([type=checkbox]), textarea");
  // A dialog holds objects from the board it opened on: undo would swap the board out from
  // under it, and the palette's commands would act behind it.
  const isInDialog = document.querySelector("dialog[open]") !== null;
  const key = event.key.toLowerCase();
  if (key === "k") {
    event.preventDefault();
    if ($("#palDlg", HTMLDialogElement).open) $("#palDlg", HTMLDialogElement).close();
    else if (!isInDialog) openPalette();
  } else if (key === "z" || key === "y") {
    if (isTyping) return; // let the field handle its own undo
    // Kept from the browser too: with the focus on no field, its own undo and redo still
    // rewrite the field typed in last, which in a dialog is the dialog's.
    if (key === "z" || isInDialog) event.preventDefault();
    if (!isInDialog && !isRedo(event)) undo();
  }
});

// ================= boot =================
void (async () => {
  await Promise.all([loadData(), loadProjects()]);
  render();
  setInterval(() => void refresh(), REFRESH_MS);
  addEventListener("focus", () => void refresh());
})();
