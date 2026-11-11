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
import { collectRowFamilyIds, flattenTreeRows } from "./tree.js";
import type { VisibleTreeRow } from "./tree.js";

// ================= types =================
type Cell = Row[string];
type ViewId = "table" | "board" | "day" | "cast" | "graph";
type CapKey = "day" | "relations" | "graph";
// The overview starts from an empty list, before the server has named the open project.
type Registry = Omit<ProjectListResponse, "activeId"> & { activeId: string | null };
type Selection = Record<string, true>;

interface SortState {
  col: string;
  dir: 1 | -1;
}

interface ColDraft {
  editing: Column | null;
  name: string;
  type: CellType;
  opts: string;
  ref: string;
}

interface RenderState {
  projectId: string | null;
  sheetId: string | null;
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
  sc: Column | null;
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
  sheetId: string | null;
  title: string;
}

interface ListEntry {
  sheet: Sheet;
  item: string;
  tail: string;
  state: Cell;
}

interface PaletteItem {
  icon: string;
  label: string;
  hint: string;
  run: () => void;
}

/* ================= JSON boundary =================
   Every value parsed from JSON gets its type here and nowhere else. The server builds each reply
   from a shape in src/types.ts, and an undo snapshot is a board this page serialized itself, so
   the shape is trusted rather than re-checked. A failed request answers ErrorResponse instead, and
   a reply that is not JSON at all reads as {} where the caller asks for that: `error` is read only
   once `res.ok` has said the request failed. */
type Answer<T> = T & Partial<ErrorResponse>;

interface JsonShapes {
  board: GameplanFile;
  browse: Answer<BrowseResponse>;
  created: Answer<ProjectCreateResponse>;
  projects: ProjectListResponse;
  removed: Answer<ProjectListResponse>;
}

const fromJson = <K extends keyof JsonShapes>(_shape: K, json: unknown): JsonShapes[K] =>
  json as JsonShapes[K];

// ================= state =================
let DB: GameplanFile | null = null; // the whole gameplan.json
let REG: Registry = { activeId: null, projects: [] }; // project registry
let sheetId: string | null = null;
let view: ViewId = "table";
let q = "";
let sort: SortState | null = null;
let sel: Selection | null = null;
let selAnchor: number | null = null;
let dash = false;
let dragId: string | null = null;
let colDraft: ColDraft | null = null;
let promptDone: ((value: string) => void) | null = null;
let tabClickAt = 0; // when a tab was last clicked -- see renderTabs
let palIndex = 0;
let mainRenderState: RenderState | null = null;
const undoStack: string[] = [];

// Reads a value that is only ever missing in a broken state. It throws there, as reading a
// property of null or undefined does, instead of carrying on with something else.
const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new TypeError("expected a value");
  return value;
};
// The board is loaded before anything renders; every reader goes through here.
const db = (): GameplanFile => present(DB);

const $ = <T extends Element>(selector: string, type: new () => T): T => {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new TypeError(`no ${selector} element`);
  return node;
};
const uid = (): string => Math.random().toString(36).slice(2, 9);
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string | null,
  txt?: Cell,
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = String(txt);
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
// Read back from the stylesheet rather than re-deriving it, so the two cannot drift.
// Cached per render: swatch() is called once per cell.
let DARK = true;
const readTheme = (): void => {
  DARK = getComputedStyle(document.documentElement).getPropertyValue("--dark").trim() === "1";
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
  const k = String(or(v, "")).toLowerCase();
  // Own keys only: `in` also matches inherited names such as "constructor". Every own key
  // holds a number; the fallback only satisfies the index type.
  if (Object.hasOwn(HUES, k)) return HUES[k] ?? 0;
  let h = 0;
  for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
};
const isDone = (v: Cell): boolean => DONE.has(String(or(v, "")).toLowerCase());
const swatch = (v: Cell): Swatch => {
  if (!v) return { bg: "transparent", fg: "var(--faint)", bd: "transparent" };
  const h = String(hueOf(v));
  const sat = HUES[String(v).toLowerCase()] === 0 ? 0 : 64;
  return {
    bg: `hsl(${h} ${String(sat)}% 50% / .16)`,
    fg: DARK ? `hsl(${h} ${String(Math.min(85, sat + 22))}% 74%)` : `hsl(${h} ${String(sat)}% 40%)`,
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
const sheet = (): Sheet => present(db().sheets.find((s) => s.id === sheetId) ?? db().sheets[0]);
const stateCol = (s: Sheet): Column | null => {
  const opts = s.columns.filter((c) => c.type === "select");
  return (
    opts.find((c) => /state/i.test(c.name)) ??
    opts.find((c) => /severity|day|art/i.test(c.name)) ??
    opts[0] ??
    null
  );
};
// A sheet whose columns were all deleted has none.
const primaryText = (s: Sheet): Column | undefined =>
  s.columns.find((c) => c.type === "text" || c.type === "ref") ?? s.columns[0];
const refValues = (targetId: string | undefined): Cell[] => {
  const t = db().sheets.find((s) => s.id === targetId);
  if (!t) return [];
  const p = primaryText(t);
  return [...new Set(t.rows.map((r) => r[present(p).id]).filter(Boolean))];
};
// q holds what the user typed, case and all -- it is shown back in the filter box, and
// jumping through a link seeds it with the target's real name. Matching lowercases here.
const needle = (): string => q.trim().toLowerCase();
const visible = (s: Sheet): Row[] => {
  const n = needle();
  return n
    ? s.rows.filter((r) =>
        s.columns.some((c) =>
          String(r[c.id] ?? "")
            .toLowerCase()
            .includes(n),
        ),
      )
    : s.rows;
};

// Every row, in any sheet, whose ref column points at this value in this sheet.
const backlinksFor = (s: Sheet, value: Cell): Backlinks => {
  if (!value) return { count: 0, sheetId: null, title: "" };
  let count = 0;
  let first: string | null = null;
  const names: string[] = [];
  for (const other of db().sheets) {
    for (const c of other.columns) {
      if (c.type !== "ref" || c.ref !== s.id) continue;
      const n = other.rows.filter((r) => r[c.id] === value).length;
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
const renameRefs = (target: Sheet, from: Cell, to: Cell): number => {
  let moved = 0;
  for (const other of db().sheets) {
    for (const c of other.columns) {
      if (c.type !== "ref" || c.ref !== target.id) continue;
      for (const row of other.rows) {
        if (row[c.id] !== from) continue;
        row[c.id] = to;
        moved += 1;
      }
    }
  }
  if (moved) save();
  return moved;
};

// Which views this sheet's shape can support.
const caps = (): Caps => {
  const s = sheet();
  const pt = primaryText(s);
  const selCols = s.columns.filter((c) => c.type === "select");
  const dayCol = s.columns.find(
    (c) =>
      c.type === "select" &&
      (/(^|\s)day($|\s)/i.test(c.name) || (c.options ?? []).some((o) => /week(day|end)/i.test(o))),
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
    graph: !!s.columns.find((c) => c.type === "ref" && c.ref === s.id),
  };
};

const jumpTo = (targetId: string | null | undefined, value: Cell): void => {
  if (!db().sheets.find((s) => s.id === targetId)) return;
  sheetId = targetId ?? null;
  view = "table";
  dash = false;
  q = String(or(value, ""));
  sel = null;
  render();
};

// ================= persistence =================
let saveTimer: number | undefined;
let dirty = false;

const setSaved = (text: string, cls = ""): void => {
  const n = $("#saved", HTMLElement);
  n.textContent = text;
  n.className = cls;
};

function save(): void {
  dirty = true;
  setSaved("saving…", "busy");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 550);
}

async function flush(): Promise<void> {
  clearTimeout(saveTimer);
  if (!dirty) return;
  try {
    const res = await fetch("/api/data", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DB),
    });
    if (!res.ok) throw new Error(String(res.status));
    dirty = false;
    setSaved("saved");
  } catch {
    setSaved("SAVE FAILED", "failed");
  }
}

addEventListener("beforeunload", (e) => {
  if (dirty) e.preventDefault();
});

// Undo is a ring of whole-document snapshots. Cheap at this scale and it cannot get out
// of step with the model the way a per-field journal can.
function snapshot(): void {
  const json = JSON.stringify(DB);
  if (undoStack.at(-1) === json) return;
  undoStack.push(json);
  if (undoStack.length > 50) undoStack.shift();
}
function mutate(fn: () => void): void {
  snapshot();
  fn();
  save();
  render();
}
function undo(): void {
  const prev = undoStack.pop();
  if (!prev) return;
  const board = fromJson("board", JSON.parse(prev));
  DB = board;
  if (board.sheets.every((s) => s.id !== sheetId)) sheetId = present(board.sheets[0]).id;
  sel = null;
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
  $("#proj", HTMLElement).textContent = db().project || "";
  $("#overview", HTMLElement).classList.toggle("on", dash);
  const box = clear($("#views", HTMLElement));
  box.style.display = dash ? "none" : "";
  if (dash) return;
  for (const v of VIEWS) {
    if (!v.always && !c[v.cap]) continue;
    const b = el("button", view === v.id ? "on" : "", v.label);
    b.onclick = () => {
      view = v.id;
      render();
    };
    box.append(b);
  }
}

function renderTabs(): void {
  const nav = clear($("#tabs", HTMLElement));
  nav.style.display = dash ? "none" : "";
  if (dash) return;
  for (const s of db().sheets) {
    const b = el("button");
    b.role = "tab";
    b.setAttribute("aria-selected", String(s.id === sheetId));
    b.append(el("span", null, s.name));
    b.append(el("span", "n", String(s.rows.length)));
    b.onclick = () => {
      // A dblclick handler here would never fire: the first click re-renders, so the second
      // one lands on a freshly built button and the browser sees two clicks on two nodes,
      // never a double-click. Pair the clicks ourselves instead.
      if (s.id === sheetId && Date.now() - tabClickAt < 400) {
        renameSheet(s);
        return;
      }
      tabClickAt = Date.now();
      // Picking a sheet is a fresh look at it. A filter only survives when it was aimed at
      // something -- jumping through a link seeds it on purpose; carrying "Mira" into Bugs
      // would just show an empty sheet and read as a bug.
      sheetId = s.id;
      sel = null;
      sort = null;
      q = "";
      render();
    };
    b.title = "double-click to rename";
    nav.append(b);
  }
  const add = el("button", "add", "+");
  add.title = "new sheet";
  add.onclick = addSheet;
  nav.append(add);
}

function renderSub(c: Caps): void {
  const box = clear($("#sub", HTMLElement));
  box.style.display = dash ? "none" : "";
  if (dash) return;
  const s = c.s;
  const sc = c.sc;

  const title = el("div");
  title.style.cssText = "display:flex;align-items:baseline;gap:9px";
  title.append(el("h1", null, s.name));
  title.append(
    el("span", "rowcount", `${String(s.rows.length)} row${s.rows.length === 1 ? "" : "s"}`),
  );
  box.append(title);

  // progress + legend, both off the state column
  if (sc) {
    const opts = sc.options ?? [];
    const doneN = s.rows.filter((r) => isDone(r[sc.id])).length;
    if (s.rows.length > 0 && opts.some((o) => isDone(o))) {
      const pct = Math.round((doneN / s.rows.length) * 100);
      const wrap = el("div");
      wrap.style.cssText = "display:flex;align-items:center;gap:11px";
      const track = el("div", "track");
      const fill = el("i");
      fill.style.width = `${String(pct)}%`;
      track.append(fill);
      wrap.append(track);
      wrap.append(
        el("span", "rowcount", `${String(pct)}% · ${String(doneN)}/${String(s.rows.length)}`),
      );
      box.append(wrap);
    }
  }

  box.append(el("div", "grow"));

  const f = el("div");
  f.id = "filter";
  f.className = needle() ? "on" : "";
  f.append(el("span", null, "⌕"));
  const fi = el("input");
  fi.type = "text";
  fi.value = q;
  fi.placeholder = `filter ${s.name}…`;
  fi.setAttribute("aria-label", `Filter ${s.name}`);
  f.append(fi);

  const x = el("button", null, "✕");
  x.title = "clear filter";
  x.style.visibility = needle() ? "" : "hidden";
  x.onclick = () => {
    q = "";
    render();
  };
  f.append(x);

  // Re-render only the body, so the caret stays in the filter box while typing.
  fi.oninput = () => {
    q = fi.value;
    f.classList.toggle("on", !!needle());
    x.style.visibility = needle() ? "" : "hidden";
    renderMain(caps());
  };
  box.append(f);

  if (sc) {
    const lg = el("div", "legend");
    for (const o of sc.options ?? []) {
      const n = s.rows.filter((r) => r[sc.id] === o).length;
      const chip = el("span", "chip");
      chip.append(document.createTextNode(o));
      chip.append(el("span", "n", String(n)));
      paint(chip, o);
      lg.append(chip);
    }
    box.append(lg);
  }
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
  const order = sort;
  if (!order) return rows;
  const col = s.columns.find((c) => c.id === order.col);
  if (!col) return rows;
  const opts = col.options ?? [];
  const key = (r: Row): number | string => {
    const v = r[col.id];
    if (col.type === "check") return v ? 1 : 0;
    if (col.type === "select") {
      const i = opts.findIndex((o) => o === v);
      return i === -1 ? 999 : i;
    }
    return col.type === "number" ? Number(v) || 0 : String(v ?? "").toLowerCase();
  };
  return rows.slice().sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka < kb) return -order.dir;
    if (ka > kb) return order.dir;
    return 0;
  });
}

// Filtering exposes a matching child even when its parent is collapsed, and carries its
// ancestors along as context. Sorting is applied among siblings instead of flattening the
// tree, so a child never drifts away from its parent.
function tableRows(s: Sheet): VisibleTreeRow<Row>[] {
  const filtering = !!needle();
  return flattenTreeRows({
    filtering,
    matches: visible(s),
    rows: s.rows,
    sortRows: (rows) => sortRows(s, rows),
  });
}

function navCell(e: KeyboardEvent, dir: 1 | -1): void {
  const td = e.target instanceof Element ? e.target.closest("td") : null;
  if (!td) return;
  const tr = present(td.parentElement);
  const i = [...tr.children].indexOf(td);
  const rows = [...present(tr.parentElement).children];
  const next = rows[rows.indexOf(tr) + dir];
  const field = next?.children[i]?.querySelector("input,select");
  if (!(field instanceof HTMLElement)) return;
  e.preventDefault();
  field.focus();
  if (field instanceof HTMLInputElement) field.select();
}

function treeCell(s: Sheet, r: Row, meta: VisibleTreeRow<Row>, node: HTMLElement): HTMLElement {
  const wrap = el("div", "treecell");
  const branch = el("span", `treebranch${meta.depth ? " child" : ""}`);
  branch.style.width = `${String(18 + meta.depth * 16)}px`;
  if (meta.childCount) {
    const action = r.collapsed ? "Expand" : "Collapse";
    const count = `${String(meta.childCount)} sub-row${meta.childCount === 1 ? "" : "s"}`;
    const toggle = el("button", "treetoggle", r.collapsed ? "▸" : "▾");
    toggle.type = "button";
    toggle.title = `${action} ${count}`;
    toggle.setAttribute("aria-label", `${action} ${count}`);
    toggle.setAttribute("aria-expanded", String(!r.collapsed));
    toggle.onclick = (e) => {
      e.stopPropagation();
      toggleRow(s, r);
    };
    branch.append(toggle);
  } else {
    branch.append(el("span", "treespacer"));
  }
  wrap.append(branch);
  wrap.append(node);
  return wrap;
}

function cellNode(
  s: Sheet,
  r: Row,
  c: Column,
  ci: number,
  pt: Column | undefined,
  tree: VisibleTreeRow<Row>,
): HTMLTableCellElement {
  const td = el("td");
  const finish = (node: HTMLElement): HTMLTableCellElement => {
    td.append(c === pt ? treeCell(s, r, tree, node) : node);
    return td;
  };

  if (c.type === "check") {
    td.className = "mid";
    const i = el("input");
    i.type = "checkbox";
    i.checked = !!r[c.id];
    i.onchange = () => {
      mutate(() => {
        r[c.id] = i.checked;
      });
    };
    return finish(i);
  }

  if (c.type === "select") {
    td.className = "pad";
    const wrap = el("div", "picker");
    const pill = el("span", "pill");
    pill.append(document.createTextNode(String(or(r[c.id], "—"))));
    pill.append(el("span", "caret", "▾"));
    paint(pill, r[c.id]);
    const sel2 = el("select");
    sel2.append(new Option("—", ""));
    for (const o of c.options ?? []) sel2.append(new Option(o, o));
    sel2.value = String(r[c.id] ?? "");
    sel2.setAttribute("aria-label", c.name);
    sel2.onchange = () => {
      mutate(() => {
        r[c.id] = sel2.value;
      });
    };
    wrap.append(pill);
    wrap.append(sel2);
    return finish(wrap);
  }

  if (c.type === "ref") {
    const v = or(r[c.id], "");
    const values = refValues(c.ref);
    const target = db().sheets.find((x) => x.id === c.ref);
    const dangling = !!v && !values.includes(v);

    // Health dot: the row we point at exists but is not done, so this row is blocked.
    let warnState: Cell = null;
    if (target && v && !dangling) {
      const tp = primaryText(target);
      const tsc = stateCol(target);
      const trow = target.rows.find((x) => x[present(tp).id] === v);
      const st = trow && tsc ? trow[tsc.id] : null;
      if (st && !isDone(st)) warnState = st;
    }

    const box = el("div", "refcell");
    const wrap = el("div", "picker");
    wrap.style.cssText = "flex:1;min-width:0";
    const chip = el("span", `refchip${dangling ? " dangling" : v ? "" : " unset"}`);
    if (warnState) {
      const dot = el("i", "dot");
      dot.style.background = swatch(warnState).fg;
      dot.title = `blocker is “${String(warnState)}” — not done yet`;
      chip.append(dot);
    }
    chip.append(document.createTextNode(String(or(v, "link…"))));
    chip.title = dangling
      ? `“${String(v)}” not found in ${String(target ? target.name : c.ref)}`
      : warnState
        ? `blocked · ${String(warnState)}`
        : target
          ? `open in ${target.name}`
          : "";

    const picker = el("select");
    picker.append(new Option("—", ""));
    for (const o of values) picker.append(new Option(String(o), String(o)));
    picker.value = String(v);
    picker.setAttribute("aria-label", c.name);
    picker.onchange = () => {
      mutate(() => {
        r[c.id] = picker.value;
      });
    };
    wrap.append(chip);
    wrap.append(picker);
    box.append(wrap);

    if (v) {
      const j = el("button", `jump${dangling ? " dangling" : ""}`, "↗");
      j.title = chip.title;
      j.onclick = (e) => {
        e.stopPropagation();
        jumpTo(c.ref, v);
      };
      box.append(j);
    }
    return finish(box);
  }

  // text / number
  const row = el("div", "cellrow");
  const i = el("input", "flat");
  i.type = c.type === "number" ? "number" : "text";
  i.value = String(r[c.id] ?? "");
  if (ci === 0) i.placeholder = "—";
  i.setAttribute("aria-label", c.name);
  // Snapshot on focus, not per keystroke, so one typed edit is one undo step. The model
  // updates live but we do NOT re-render — that would eat the caret.
  let before: Cell = r[c.id] ?? "";
  i.onfocus = () => {
    snapshot();
    before = i.value;
  };
  i.oninput = () => {
    r[c.id] = i.value;
    save();
  };
  i.onchange = () => {
    // A link stores the target's primary text, so renaming a row would strand every
    // reference to it. Carry the rename across instead of leaving dangling links behind.
    // Same undo step as the rename itself — the snapshot was taken on focus.
    if (c === pt && before && i.value && before !== i.value) renameRefs(s, before, i.value);
    render(); // committed: refresh anything derived from this text
  };
  i.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addRow();
    } else if (e.key === "ArrowDown") navCell(e, 1);
    else if (e.key === "ArrowUp") navCell(e, -1);
  };
  row.append(i);

  if (c === pt) {
    const bl = backlinksFor(s, r[c.id]);
    if (bl.count) {
      const b = el("button", "backlink", `↰ ${String(bl.count)}`);
      b.title = bl.title;
      b.onclick = () => {
        jumpTo(bl.sheetId, r[c.id]);
      };
      row.append(b);
    }
  }
  return finish(row);
}

function tableHead(s: Sheet): HTMLTableSectionElement {
  const thead = el("thead");
  const hr = el("tr");
  hr.append(el("th", "grip"));
  for (const col of s.columns) {
    const th = el("th", sort?.col === col.id ? "sorted" : "");
    if (col.w) th.style.minWidth = `${String(col.w)}px`;
    th.title = "click to sort";
    const h = el("span", "h");
    h.append(document.createTextNode(col.name));
    h.append(el("span", "mark", TYPEMARK[col.type] || ""));
    if (sort?.col === col.id) {
      h.append(el("span", "dir", sort.dir > 0 ? "▲" : "▼"));
    }
    const pencil = el("button", "pencil", "✎");
    pencil.title = "edit column";
    pencil.onclick = (e) => {
      e.stopPropagation();
      openCol(col);
    };
    h.append(pencil);
    th.append(h);
    // asc -> desc -> off
    th.onclick = () => {
      if (sort?.col !== col.id) sort = { col: col.id, dir: 1 };
      else if (sort.dir > 0) sort = { col: col.id, dir: -1 };
      else sort = null;
      render();
    };
    hr.append(th);
  }
  hr.append(el("th", "grip"));
  thead.append(hr);
  return thead;
}

function renderTable(c: Caps, main: HTMLElement): void {
  const s = c.s;

  if (sel && Object.keys(sel).length > 0) main.append(bulkBar(c));

  const panel = el("div", "panel");
  const rows = tableRows(s);

  if (rows.length === 0) {
    // Head first, even with nothing under it. The columns are the whole point of a sheet that
    // has no rows yet -- a fresh one, or a duplicate taken as a template -- and hiding them
    // behind the placeholder reads as "the columns are gone".
    const head = el("table");
    head.append(tableHead(s));
    panel.append(head);
    const e = el("div", "empty");
    e.append(el("i", null, "∅"));
    e.append(el("p", null, needle() ? "nothing matches that filter" : "this sheet is empty"));
    if (!needle()) {
      const b = el("button", "primary", "+ add first row");
      b.onclick = addRow;
      e.append(b);
    }
    panel.append(e);
    main.append(panel);
    main.append(tableFoot(s));
    return;
  }

  const table = el("table");
  table.append(tableHead(s));

  const tbody = el("tbody");
  const ids = rows.map(({ row }) => row.id);
  const rowNumbers = new Map(s.rows.map((row, index) => [row, index + 1]));
  for (const [ri, tree] of rows.entries()) {
    const r = tree.row;
    const picked = !!sel?.[r.id];
    const classes = [
      picked ? "picked" : "",
      tree.depth ? "subrow" : "",
      needle() && !tree.matched ? "tree-context" : "",
    ].filter(Boolean);
    const tr = el("tr", classes.join(" "));
    tr.dataset["rowId"] = r.id;
    const n = rowNumbers.get(r);
    const grip = el("td", "grip", picked ? "✓" : String(n));
    grip.title = "select row · shift-click for range";
    grip.onclick = (e) => {
      toggleSel(r.id, ids, ri, e.shiftKey);
    };
    tr.append(grip);
    for (const [ci, col] of s.columns.entries()) tr.append(cellNode(s, r, col, ci, c.pt, tree));
    const dtd = el("td", "mid rowactions");
    const add = el("button", "rowadd", "+");
    add.title = "add sub-row";
    add.setAttribute("aria-label", "Add sub-row");
    add.onclick = () => {
      addSubRow(s, r);
    };
    dtd.append(add);
    const del = el("button", "rowdel", "✕");
    del.title = "delete row";
    del.setAttribute("aria-label", "Delete row");
    del.onclick = () => {
      deleteRows(s, [r.id]);
    };
    dtd.append(del);
    tr.append(dtd);
    tbody.append(tr);
  }
  table.append(tbody);
  panel.append(table);
  main.append(panel);
  main.append(tableFoot(s));
}

function tableFoot(s: Sheet): HTMLDivElement {
  const foot = el("div", "foot");
  const add = el("button", null, "+ row");
  add.onclick = addRow;
  const col = el("button", null, "+ column");
  col.onclick = () => {
    openCol(null);
  };
  const ren = el("button", null, "rename sheet");
  ren.onclick = () => {
    renameSheet(s);
  };
  const dup = el("button", null, "duplicate sheet");
  dup.title = "a new sheet with these columns and no rows";
  dup.onclick = () => {
    dupSheet(s);
  };
  const del = el("button", "del", "delete sheet");
  del.onclick = () => {
    delSheet(s);
  };
  foot.append(add);
  foot.append(col);
  foot.append(ren);
  foot.append(dup);
  foot.append(del);
  foot.append(
    el("span", "hint", "row + adds a sub-row · click a row number to select · ⌘Z undo · ↑↓ move"),
  );
  return foot;
}

function toggleSel(rowId: string, ids: string[], idx: number, shift: boolean): void {
  const next: Selection = { ...sel };
  if (shift && selAnchor != null) {
    const lo = Math.min(selAnchor, idx);
    const hi = Math.max(selAnchor, idx);
    // An anchor from a longer, unfiltered list can reach past `ids`; the range stops at the
    // rows that are drawn.
    for (const id of ids.slice(lo, hi + 1)) next[id] = true;
  } else {
    if (next[rowId]) Reflect.deleteProperty(next, rowId);
    else next[rowId] = true;
    selAnchor = idx;
  }
  sel = Object.keys(next).length > 0 ? next : null;
  render();
}

function bulkBar(c: Caps): HTMLDivElement {
  const s = c.s;
  const sc = c.sc;
  const n = Object.keys(present(sel)).length;
  const bar = el("div");
  bar.id = "bulk";
  bar.append(el("span", "count", `${String(n)} selected`));
  bar.append(el("span", "sep"));

  if (sc) {
    bar.append(el("span", "caps", "set state"));
    const states = el("div", "states");
    for (const o of sc.options ?? []) {
      const b = el("button", null, o);
      paint(b, o);
      b.onclick = () => {
        mutate(() => {
          for (const r of s.rows) if (present(sel)[r.id]) r[sc.id] = o;
        });
      };
      states.append(b);
    }
    bar.append(states);
  }

  bar.append(el("span", "grow"));
  const cp = el("button", "quiet", "copy to…");
  cp.title = "copy these rows into another sheet";
  cp.onclick = () => {
    openCopy(s);
  };
  bar.append(cp);
  const del = el("button", "danger", "delete");
  del.onclick = () => {
    deleteRows(s, Object.keys(present(sel)));
  };
  const cl = el("button", "quiet", "clear");
  cl.onclick = () => {
    sel = null;
    selAnchor = null;
    render();
  };
  bar.append(del);
  bar.append(cl);
  return bar;
}

// ================= board =================
function renderBoard(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  if (!sc) {
    const b = el("div", "blank");
    b.append(document.createTextNode("this sheet has no "));
    b.append(el("b", null, "select"));
    b.append(document.createTextNode(" column to group by."));
    b.append(el("small", null, "add one (e.g. “State”) to unlock the board."));
    main.append(b);
    return;
  }
  // A state column means the sheet has columns, so it has a primary one.
  const pt = present(c.pt);

  const board = el("div");
  board.id = "board";
  const rows = visible(s);
  const metaCols = s.columns
    .filter((x) => x !== sc && x !== pt && (x.type === "select" || x.type === "check"))
    .slice(0, 3);

  const column = (value: string, label: string): HTMLDivElement => {
    const sw = swatch(value);
    const col = el("div", "bcol");
    const cards = rows.filter((r) => (r[sc.id] ?? "") === value);

    const head = el("div", "bhead");
    const dot = el("span", "dot");
    dot.style.background = sw.fg;
    dot.style.boxShadow = `0 0 0 3px ${sw.bg}`;
    head.append(dot);
    head.append(el("span", "label", label));
    head.append(el("span", "n", String(cards.length)));
    const add = el("button", "add", "+");
    add.title = "add card";
    add.onclick = () => {
      mutate(() => s.rows.push({ id: uid(), [sc.id]: value, [pt.id]: "" }));
    };
    head.append(add);
    col.append(head);

    const list = el("div", "bcards");
    for (const r of cards) {
      const card = el("div", "card");
      card.draggable = true;
      card.style.borderLeftColor = sw.fg;
      card.append(el("div", "title", String(or(r[pt.id], "untitled"))));
      if (metaCols.length > 0) {
        const meta = el("div", "meta");
        for (const mc of metaCols) {
          if (mc.type === "check") {
            const t = el("span", "tag", `${r[mc.id] ? "✓ " : "○ "}${mc.name}`);
            t.style.color = r[mc.id] ? "var(--text)" : "var(--faint)";
            meta.append(t);
            continue;
          }
          if (!r[mc.id]) continue;
          const t = el("span", "tag", r[mc.id]);
          paint(t, r[mc.id]);
          meta.append(t);
        }
        if (meta.childNodes.length > 0) card.append(meta);
      }
      card.ondragstart = (e) => {
        dragId = r.id;
        card.classList.add("dragging");
        const transfer = present(e.dataTransfer);
        transfer.effectAllowed = "move";
        transfer.setData("text/plain", r.id);
      };
      card.ondragend = () => {
        dragId = null;
        card.classList.remove("dragging");
      };
      list.append(card);
    }
    if (cards.length === 0) list.append(el("div", "drop", "drop here"));
    col.append(list);

    col.ondragover = (e) => {
      e.preventDefault();
      present(e.dataTransfer).dropEffect = "move";
      col.classList.add("over");
    };
    col.ondragleave = () => {
      col.classList.remove("over");
    };
    col.ondrop = (e) => {
      e.preventDefault();
      col.classList.remove("over");
      // An empty id falls through to the drag payload too; the payload is read only then.
      const id = (dragId ?? "") || present(e.dataTransfer).getData("text/plain");
      const row = s.rows.find((x) => x.id === id);
      dragId = null;
      if (row) {
        mutate(() => {
          row[sc.id] = value;
        });
      }
    };
    return col;
  };

  for (const o of sc.options ?? []) board.append(column(o, o));
  if (rows.some((r) => !r[sc.id])) board.append(column("", "· unassigned"));
  main.append(board);
}

// ================= day / timeline =================
const RAMP = [205, 150, 42, 285, 250];

function renderDay(c: Caps, main: HTMLElement): void {
  const s = c.s;
  // The day view is offered only for a sheet with a day column, so both of these exist.
  const dayCol = present(c.dayCol);
  const pt = present(c.pt);
  const box = el("div");
  box.id = "day";
  const grid = `display:grid;grid-template-columns:170px repeat(${String(c.slotCols.length)},minmax(122px,1fr))`;

  for (const day of dayCol.options ?? []) {
    const rows = visible(s).filter((r) => or(r[dayCol.id], "") === day);
    if (rows.length === 0) continue;

    const sec = el("div", "dsec");
    const head = el("div", "dhead");
    const pill = el("span", "chip");
    pill.textContent = day;
    paint(pill, day);
    head.append(pill);
    head.append(el("span", "count", `${String(rows.length)} scheduled`));
    sec.append(head);

    const panel = el("div", "panel");
    panel.append(el("div", "dband"));

    const hdr = el("div", "dgrid");
    hdr.style.cssText = grid;
    hdr.append(el("div", "who", "who"));
    for (const [i, col] of c.slotCols.entries()) {
      const h = String(RAMP[i % RAMP.length]);
      const d = el("div", "slot", col.name);
      d.style.color = `hsl(${h} 55% 68%)`;
      d.style.background = `hsl(${h} 55% 50% / .08)`;
      hdr.append(d);
    }
    panel.append(hdr);

    for (const r of rows) {
      const line = el("div", "dgrid");
      line.style.cssText = grid;
      line.append(el("div", "name", String(or(r[pt.id], "—"))));
      for (const [i, col] of c.slotCols.entries()) {
        const h = String(RAMP[i % RAMP.length]);
        const cellBox = el("div", "cell");
        const i2 = el("input");
        i2.type = "text";
        i2.value = String(or(r[col.id], ""));
        i2.placeholder = "—";
        i2.setAttribute("aria-label", `${String(or(r[pt.id], "row"))} · ${col.name}`);
        i2.style.borderLeft = `2px solid hsl(${h} 55% 50% / .35)`;
        i2.onfocus = snapshot;
        i2.oninput = () => {
          r[col.id] = i2.value;
          save();
        };
        cellBox.append(i2);
        line.append(cellBox);
      }
      panel.append(line);
    }
    sec.append(panel);
    box.append(sec);
  }
  main.append(box);
}

// ================= relations =================
// done = 1, in-progress = ½, everything else 0 — averaged over the non-state selects.
const score = (v: Cell): number => {
  const k = String(or(v, "")).toLowerCase();
  if (isDone(k)) return 1;
  if (["partial", "building", "wip", "fixing", "doing"].includes(k)) return 0.5;
  return 0;
};

function renderRelations(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  // Relations need three select columns, so the sheet has a primary column.
  const pt = present(c.pt);
  const aspectCols = c.selCols.filter((x) => x !== sc);
  const noteCol = s.columns.find((x) => x.type === "text" && /note|desc/i.test(x.name));

  const grid = el("div");
  grid.id = "cast";

  for (const r of visible(s)) {
    const name = String(or(r[pt.id], "—"));
    const stateV = sc ? or(r[sc.id], "") : "";
    const ssw = swatch(stateV);
    const sum = aspectCols.reduce((a, x) => a + score(r[x.id]), 0);
    const pct = aspectCols.length > 0 ? Math.round((sum / aspectCols.length) * 100) : 0;

    const card = el("div", "ccard");
    const head = el("div", "chead");
    const ring = el("div", "ring");
    ring.style.cssText = `width:48px;height:48px;background:conic-gradient(${
      stateV ? ssw.fg : "var(--brand)"
    } ${String(pct)}%, var(--line) 0)`;
    const hole = el("i", null, `${String(pct)}%`);
    hole.style.cssText = "width:37px;height:37px;font-size:10px;color:var(--text)";
    ring.append(hole);
    head.append(ring);

    const who = el("div");
    who.style.cssText = "flex:1;min-width:0";
    who.append(el("div", "name", name));
    if (stateV) {
      const p = el("span", "statepill", stateV);
      paint(p, stateV);
      who.append(p);
    }
    head.append(who);
    card.append(head);

    const asp = el("div", "aspects");
    for (const col of aspectCols) {
      const v = or(r[col.id], "none");
      const sw = swatch(v === "none" ? "" : v);
      const line = el("div", "aspect");
      line.append(el("span", "lbl", col.name));
      const bar = el("div", "bar");
      const fill = el("i");
      fill.style.width = `${String(Math.round(score(v) * 100))}%`;
      fill.style.background = v === "none" ? "var(--line2)" : sw.fg;
      bar.append(fill);
      line.append(bar);
      const tag = el("span", "val", v);
      paint(tag, v === "none" ? "" : v);
      line.append(tag);
      asp.append(line);
    }
    card.append(asp);

    // "appears in" — every row in any sheet whose ref column points at this one.
    const links: { sheet: Sheet; desc: string }[] = [];
    const seen = new Set<string>();
    for (const other of db().sheets) {
      for (const col of other.columns) {
        if (col.type !== "ref" || col.ref !== s.id) continue;
        for (const rr of other.rows) {
          if (rr[col.id] !== name) continue;
          const dc = other.columns.find((x) => x.type === "text");
          const desc = dc ? String(or(rr[dc.id], "")).trim() : "";
          const key = `${other.id}|${desc}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({ sheet: other, desc });
        }
      }
    }
    if (links.length > 0) {
      const box = el("div", "appears");
      box.append(el("div", "caps", "appears in"));
      const row = el("div", "row");
      for (const lk of links) {
        const b = el("button");
        b.title = `open in ${lk.sheet.name}`;
        b.append(el("b", null, lk.sheet.name));
        b.append(document.createTextNode(lk.desc || "—"));
        b.onclick = () => {
          jumpTo(lk.sheet.id, name);
        };
        row.append(b);
      }
      box.append(row);
      card.append(box);
    }

    const note = noteCol ? String(or(r[noteCol.id], "")) : "";
    if (note) card.append(el("div", "desc", note));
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

function renderGraph(c: Caps, main: HTMLElement): void {
  const s = c.s;
  const sc = c.sc;
  // The graph is offered only for a sheet that links to itself, so both of these exist.
  const selfRef = present(c.selfRef);
  const pt = present(c.pt);
  const rows = visible(s);
  const byName: Record<string, Row> = {};
  for (const r of rows) {
    const n = String(or(r[pt.id], ""));
    if (n) byName[n] = r;
  }

  // depth = longest chain of blockers behind this row; a cycle stops at 0 rather than
  // recursing forever.
  const depth: Record<string, number> = {};
  const walk = (r: Row, seen: Record<string, number>): number => {
    const known = depth[r.id];
    if (known != null) return known;
    if (seen[r.id]) return 0;
    seen[r.id] = 1;
    const bv = r[selfRef.id];
    const blocker = bv ? byName[String(bv)] : null;
    const d = blocker && blocker !== r ? walk(blocker, seen) + 1 : 0;
    depth[r.id] = d;
    return d;
  };
  for (const r of rows) walk(r, {});

  const layers: Record<number, Row[]> = {};
  for (const r of rows) (layers[depth[r.id] ?? 0] ??= []).push(r);

  const pos: Record<string, Point> = {};
  for (const d of Object.keys(layers)
    .map(Number)
    .sort((a, b) => a - b)) {
    for (const [i, r] of present(layers[d]).entries()) {
      pos[r.id] = { x: PX + d * GX, y: PY + i * GY };
    }
  }
  const maxL = Math.max(0, ...Object.keys(layers).map(Number));
  const maxR = Math.max(1, ...Object.values(layers).map((a) => a.length));
  const W = PX * 2 + maxL * GX + NW;
  const H = PY * 2 + (maxR - 1) * GY + NH;

  const panel = el("div", "panel");
  const edges: { from: Point; to: Point; blocked: boolean }[] = [];
  for (const r of rows) {
    const bv = r[selfRef.id];
    const blocker = bv ? byName[String(bv)] : null;
    if (!blocker || blocker === r) continue;
    const from = pos[blocker.id];
    const to = pos[r.id];
    if (!from || !to) continue;
    // Without a state column no blocker can be done, so the edge counts as blocked.
    edges.push({ from, to, blocked: !(sc && isDone(blocker[sc.id])) });
  }

  if (edges.length === 0) {
    const b = el("div", "blank");
    b.append(document.createTextNode("no dependencies yet — set a "));
    b.append(el("b", null, selfRef.name));
    b.append(document.createTextNode(" link on a row to see the chain."));
    panel.append(b);
    main.append(panel);
    return;
  }

  const wrap = el("div");
  wrap.id = "graphwrap";
  wrap.style.width = `${String(W)}px`;
  wrap.style.height = `${String(H)}px`;

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(W));
  svg.setAttribute("height", String(H));
  for (const e of edges) {
    const x1 = String(e.from.x + NW);
    const y1 = String(e.from.y + NH / 2);
    const x2 = String(e.to.x);
    const y2 = String(e.to.y + NH / 2);
    const mx = String((e.from.x + NW + e.to.x) / 2);
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", e.blocked ? "var(--block)" : "var(--line2)");
    p.setAttribute("stroke-width", "2");
    svg.append(p);
  }
  wrap.append(svg);

  for (const r of rows) {
    const st = sc ? r[sc.id] : "";
    const sw = swatch(st);
    const p = present(pos[r.id]);
    const name = String(or(r[pt.id], "—"));
    const node = el("button", "node");
    node.style.left = `${String(p.x)}px`;
    node.style.top = `${String(p.y)}px`;
    node.style.borderLeftColor = sw.fg;
    node.append(el("span", "nm", name));
    if (st) {
      const pill = el("span", "st", st);
      paint(pill, st);
      node.append(pill);
    }
    node.onclick = () => {
      jumpTo(s.id, name);
    };
    wrap.append(node);
  }

  panel.append(wrap);
  main.append(panel);
  main.append(
    el(
      "div",
      "note",
      "arrows point from blocker → dependent · pink = blocker not done · click a node to open it",
    ),
  );
}

// ================= overview =================
function renderDash(main: HTMLElement): void {
  const box = el("div");
  box.id = "dash";

  // projects
  const psec = el("div");
  const phead = el("div");
  phead.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px";
  const pcaps = el("span", "seccaps", "projects");
  pcaps.style.marginBottom = "0";
  phead.append(pcaps);
  const np = el("button", "primary", "+ new project");
  np.style.cssText = "padding:6px 12px;font-size:12px;border-radius:8px";
  np.onclick = newProject;
  phead.append(np);
  psec.append(phead);

  const prow = el("div", "prow");
  for (const p of REG.projects) {
    const active = p.id === REG.activeId;
    const slot = el("div", "pslot");
    const b = el("button", `pcard${active ? " on" : ""}${p.missing ? " gone" : ""}`);
    const nm = el("div", "nm");
    if (active) nm.append(el("i"));
    nm.append(document.createTextNode(p.name));
    b.append(nm);
    b.append(
      el(
        "div",
        "meta",
        p.missing ? "file missing" : `${String(p.items)} items · ${String(p.sheets)} sheets`,
      ),
    );
    b.title = p.path;
    if (!active) {
      b.onclick = () => {
        void switchProject(p.id);
      };
    }
    slot.append(b);

    // The open project has nowhere to switch back to if it removes itself, so it keeps no ✕.
    if (!active) {
      const x = el("button", "pdel", "✕");
      x.title = `remove ${p.name} from this list`;
      x.setAttribute("aria-label", `Remove ${p.name} from the list`);
      x.onclick = (e) => {
        e.stopPropagation();
        void removeProject(p);
      };
      slot.append(x);
    }
    prow.append(slot);
  }
  psec.append(prow);
  box.append(psec);

  // overall ring + tiles
  let total = 0;
  let done = 0;
  const sheetCards = db().sheets.map((s) => {
    const sc = stateCol(s);
    const opts = sc?.options ?? [];
    const completable = opts.some((o) => isDone(o));
    const n = s.rows.length;
    const d = sc ? s.rows.filter((r) => isDone(r[sc.id])).length : 0;
    if (completable) {
      total += n;
      done += d;
    }
    return {
      s,
      sc,
      opts,
      total: n,
      pct: completable && n ? Math.round((d / n) * 100) : null,
    };
  });

  const blocked: ListEntry[] = [];
  for (const s of db().sheets) {
    for (const c of s.columns) {
      if (c.type !== "ref") continue;
      const target = db().sheets.find((x) => x.id === c.ref);
      if (!target) continue;
      const tsc = stateCol(target);
      if (!tsc) continue;
      const tp = primaryText(target);
      const sp = primaryText(s);
      for (const r of s.rows) {
        const v = r[c.id];
        if (!v) continue;
        const trow = target.rows.find((x) => x[present(tp).id] === v);
        if (!trow || isDone(trow[tsc.id])) continue;
        blocked.push({
          sheet: s,
          item: String(or(r[present(sp).id], "—")),
          tail: `→ ${String(v)}`,
          state: or(trow[tsc.id], "?"),
        });
      }
    }
  }

  const attention: ListEntry[] = [];
  for (const s of db().sheets) {
    const sc = stateCol(s);
    if (!sc) continue;
    const sp = primaryText(s);
    for (const r of s.rows) {
      if (!BAD.has(String(or(r[sc.id], "")).toLowerCase())) continue;
      attention.push({
        sheet: s,
        item: String(or(r[present(sp).id], "—")),
        tail: s.name,
        state: r[sc.id],
      });
    }
  }

  const overall = total ? Math.round((done / total) * 100) : 0;
  const tiles = el("div", "tiles");
  const ov = el("div", "overall");
  const ring = el("div", "ring");
  ring.style.cssText = `width:70px;height:70px;background:conic-gradient(var(--brand) ${String(overall)}%, var(--line) 0)`;
  const hole = el("i", null, `${String(overall)}%`);
  hole.style.cssText = "width:54px;height:54px;font-size:15px";
  ring.append(hole);
  ov.append(ring);
  const ovt = el("div");
  const ovName = el("div", null, db().project || "");
  ovName.style.cssText = "font-weight:600;font-size:15px";
  const ovSub = el("div", null, "overall completion");
  ovSub.style.cssText = "color:var(--muted);font-family:var(--mono);font-size:11px";
  ovt.append(ovName);
  ovt.append(ovSub);
  ov.append(ovt);
  tiles.append(ov);

  const items = db().sheets.reduce((a, s) => a + s.rows.length, 0);
  const tileData = [
    { k: "sheets", v: String(db().sheets.length), c: "var(--text)" },
    { k: "items", v: String(items), c: "var(--text)" },
    {
      k: "blocked",
      v: String(blocked.length),
      c: blocked.length > 0 ? "var(--block)" : "var(--faint)",
    },
    {
      k: "needs attention",
      v: String(attention.length),
      c: attention.length > 0 ? "var(--warn)" : "var(--faint)",
    },
  ];
  for (const t of tileData) {
    const d = el("div", "tile");
    const v = el("div", "v", t.v);
    v.style.color = t.c;
    d.append(v);
    d.append(el("div", "k", t.k));
    tiles.append(d);
  }
  box.append(tiles);

  // per-sheet progress
  const ssec = el("div");
  ssec.append(el("div", "seccaps", "sheets"));
  const sgrid = el("div", "sheetgrid");
  for (const card of sheetCards) {
    const sc = card.sc;
    const b = el("button", "scard");
    const top = el("div", "top");
    top.append(el("span", "nm", card.s.name));
    top.append(el("span", "pct", card.pct === null ? "—" : `${String(card.pct)}%`));
    b.append(top);
    if (sc && card.total) {
      const segs = el("div", "segs");
      for (const o of card.opts) {
        const n = card.s.rows.filter((r) => r[sc.id] === o).length;
        if (!n) continue;
        const seg = el("div");
        seg.style.cssText = `height:100%;width:${String((n / card.total) * 100)}%;background:${
          swatch(o).fg
        }`;
        seg.title = `${o} · ${String(n)}`;
        segs.append(seg);
      }
      b.append(segs);
    }
    b.append(el("div", "rows", `${String(card.total)} rows`));
    b.onclick = () => {
      dash = false;
      sheetId = card.s.id;
      view = "table";
      q = "";
      render();
    };
    sgrid.append(b);
  }
  ssec.append(sgrid);
  box.append(ssec);

  // live lists
  const lists = el("div", "lists");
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
  const card = el("div", "list");
  const top = el("div", "top");
  const dot = el("i");
  dot.style.background = colour;
  top.append(dot);
  top.append(el("span", "caps", title));
  top.append(el("span", "n", String(entries.length)));
  card.append(top);

  const items = el("div", "items");
  if (entries.length === 0) items.append(el("div", "none", emptyText));
  for (const e of entries) {
    const b = el("button");
    const what = el("span", "what");
    what.append(document.createTextNode(e.item));
    what.append(el("span", null, e.tail));
    b.append(what);
    const st = el("span", "chip", e.state);
    paint(st, e.state);
    b.append(st);
    b.onclick = () => {
      jumpTo(e.sheet.id, e.item);
    };
    items.append(b);
  }
  card.append(items);
  return card;
}

// ================= render =================
function renderMain(c: Caps): void {
  const sameSurface =
    mainRenderState?.projectId === REG.activeId &&
    mainRenderState.sheetId === sheetId &&
    mainRenderState.view === view &&
    mainRenderState.dash === dash;
  const oldPanel = sameSurface ? document.querySelector("#main .panel") : null;
  const scroll = sameSurface
    ? {
        windowX: window.scrollX,
        windowY: window.scrollY,
        panelLeft: oldPanel ? oldPanel.scrollLeft : null,
        panelTop: oldPanel ? oldPanel.scrollTop : null,
      }
    : null;
  const main = clear($("#main", HTMLElement));
  if (dash) renderDash(main);
  else
    switch (view) {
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
      default:
        renderTable(c, main);
    }

  mainRenderState = { projectId: REG.activeId, sheetId, view, dash };
  if (!scroll) return;
  const newPanel = main.querySelector(".panel");
  if (newPanel && scroll.panelLeft !== null && scroll.panelTop !== null) {
    newPanel.scrollLeft = scroll.panelLeft;
    newPanel.scrollTop = scroll.panelTop;
  }
  window.scrollTo(scroll.windowX, scroll.windowY);
}

function render(): void {
  readTheme();
  const c = caps();
  // a view whose shape has gone away falls back rather than rendering nothing
  if (
    (view === "day" && !c.day) ||
    (view === "cast" && !c.relations) ||
    (view === "graph" && !c.graph)
  ) {
    view = "table";
  }
  renderHeader(c);
  renderTabs();
  renderSub(c);
  renderMain(c);
}

// ================= actions =================
function focusRow(rowId: string): void {
  const row = [...document.querySelectorAll("#main tbody tr")].find(
    (node) => node instanceof HTMLElement && node.dataset["rowId"] === rowId,
  );
  const field = row?.querySelector("input, select");
  if (!(field instanceof HTMLElement)) return;
  field.focus();
  if (field instanceof HTMLInputElement) field.select();
}

function toggleRow(s: Sheet, r: Row): void {
  const collapsing = !r.collapsed;
  const hidden = rowFamilyIds(s, [r.id]);
  hidden.delete(r.id);
  mutate(() => {
    if (collapsing) r.collapsed = true;
    else delete r.collapsed;
    // A collapsed selected child would be invisible but still affected by bulk actions.
    if (collapsing && sel) {
      const next = { ...sel };
      for (const id of hidden) Reflect.deleteProperty(next, id);
      sel = Object.keys(next).length > 0 ? next : null;
      selAnchor = null;
    }
  });
}

function addSubRow(s: Sheet, parent: Row): void {
  const family = rowFamilyIds(s, [parent.id]);
  let after = s.rows.indexOf(parent);
  for (const [i, r] of s.rows.entries()) {
    if (family.has(r.id)) after = Math.max(after, i);
  }
  const made: Row = { id: uid(), parentId: parent.id };
  // A blank row cannot match an active filter. Reveal it before rendering so focus has a
  // visible target and the add action never looks like it failed.
  q = "";
  mutate(() => {
    delete parent.collapsed;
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
    if (sel) {
      const next = { ...sel };
      for (const id of family) Reflect.deleteProperty(next, id);
      sel = Object.keys(next).length > 0 ? next : null;
    }
    selAnchor = null;
  });
}

function addRow(): void {
  const s = sheet();
  const made: Row = { id: uid() };
  q = "";
  mutate(() => s.rows.push(made));
  focusRow(made.id);
}

function addSheet(): void {
  ask("New sheet name", "", "", (v) => {
    const id = uid();
    mutate(() =>
      db().sheets.push({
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
      }),
    );
    sheetId = id;
    q = "";
    render();
  });
}

// ---- copy rows into another sheet ----

// Columns are paired by name, so a row can cross into a sheet that is not shaped like its
// own. Whatever finds no name over there is dropped, and the dialog says so before you commit.
function colPairs(from: Sheet, to: Sheet): { pairs: [string, string][]; dropped: string[] } {
  const key = (c: Column): string => c.name.trim().toLowerCase();
  const there = new Map(to.columns.map((c) => [key(c), c.id]));
  const pairs: [string, string][] = [];
  const dropped: string[] = [];
  for (const c of from.columns) {
    const hit = there.get(key(c));
    if (hit) pairs.push([c.id, hit]);
    else dropped.push(c.name);
  }
  return { pairs, dropped };
}

function copyRowsTo(s: Sheet, to: Sheet): void {
  const { pairs } = colPairs(s, to);
  const originals = s.rows.filter((r) => present(sel)[r.id]);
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
  sheetId = to.id;
  sel = Object.fromEntries(made.map((r): [string, true] => [r.id, true]));
  selAnchor = null;
  sort = null;
  q = "";
  mutate(() => to.rows.push(...made));
}

function openCopy(s: Sheet): void {
  const n = Object.keys(present(sel)).length;
  $("#copyTitle", HTMLElement).textContent = `Copy ${String(n)} row${n === 1 ? "" : "s"} to…`;
  const list = clear($("#copyList", HTMLElement));
  const others = db().sheets.filter((x) => x.id !== s.id);
  if (others.length === 0) {
    list.append(el("div", "none", "there is no other sheet to copy into"));
  }
  for (const to of others) {
    const { pairs, dropped } = colPairs(s, to);
    const b = el("button");
    b.append(el("span", "nm", to.name));
    const carried = pairs.length;
    let hint;
    if (!carried) hint = "no column names match";
    else if (dropped.length === 0) hint = `all ${String(carried)} columns carry`;
    else
      hint = `${String(carried)}/${String(s.columns.length)} columns · drops ${dropped.join(", ")}`;
    b.append(el("span", "cols", hint));
    // Nothing to carry means nothing but blank rows would land there.
    b.disabled = !carried;
    b.onclick = () => {
      $("#copyDlg", HTMLDialogElement).close();
      copyRowsTo(s, to);
    };
    list.append(b);
  }
  $("#copyDlg", HTMLDialogElement).showModal();
}
$("#copyCancel", HTMLElement).onclick = () => {
  $("#copyDlg", HTMLDialogElement).close();
};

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
    mutate(() => db().sheets.push({ id, name: v, columns, rows: [] }));
    sheetId = id;
    sel = null;
    sort = null;
    q = "";
    render();
  });
}

function delSheet(s: Sheet): void {
  if (db().sheets.length < 2) {
    alert("The last sheet stays.");
    return;
  }
  if (!confirm(`Delete the sheet “${s.name}” and its ${String(s.rows.length)} rows?`)) return;
  mutate(() => {
    const board = db();
    board.sheets = board.sheets.filter((x) => x !== s);
  });
  sheetId = present(db().sheets[0]).id;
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

function openCol(c: Column | null): void {
  const draft: ColDraft = {
    editing: c,
    name: c ? c.name : "",
    type: c ? c.type : "text",
    opts: c?.options ? c.options.join(", ") : "",
    ref: or(c?.ref, present(db().sheets[0]).id),
  };
  colDraft = draft;
  $("#colTitle", HTMLElement).textContent = c ? "Edit column" : "New column";
  $("#colName", HTMLInputElement).value = draft.name;
  $("#colOpts", HTMLInputElement).value = draft.opts;
  $("#colDel", HTMLElement).style.display = c ? "" : "none";

  const refSel = clear($("#colRef", HTMLSelectElement));
  for (const s of db().sheets) refSel.append(new Option(s.name, s.id));
  refSel.value = draft.ref;

  drawColTypes();
  $("#colDlg", HTMLDialogElement).showModal();
  $("#colName", HTMLInputElement).focus();
}

function drawColTypes(): void {
  const box = clear($("#colTypes", HTMLElement));
  for (const [id, label] of COLTYPES) {
    const b = el("button", present(colDraft).type === id ? "on" : "", label);
    b.type = "button";
    b.onclick = () => {
      present(colDraft).type = id;
      drawColTypes();
    };
    box.append(b);
  }
  $("#colOptWrap", HTMLElement).style.display = present(colDraft).type === "select" ? "" : "none";
  $("#colRefWrap", HTMLElement).style.display = present(colDraft).type === "ref" ? "" : "none";
}

$("#colCancel", HTMLElement).onclick = () => {
  $("#colDlg", HTMLDialogElement).close();
};
$("#colSave", HTMLElement).onclick = () => {
  const name = $("#colName", HTMLInputElement).value.trim();
  if (!name) {
    $("#colName", HTMLInputElement).focus();
    return;
  }
  const s = sheet();
  const draft = present(colDraft);
  const type = draft.type;
  const options =
    type === "select"
      ? $("#colOpts", HTMLInputElement)
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : undefined;
  const ref = type === "ref" ? $("#colRef", HTMLSelectElement).value : undefined;
  mutate(() => {
    if (draft.editing) Object.assign(draft.editing, { name, type, options, ref });
    else s.columns.push({ id: uid(), name, type, options, ref, w: 150 });
  });
  $("#colDlg", HTMLDialogElement).close();
};
$("#colDel", HTMLElement).onclick = () => {
  const c = present(colDraft).editing;
  if (!c || !confirm(`Delete column “${c.name}” and its data?`)) return;
  const s = sheet();
  mutate(() => {
    s.columns = s.columns.filter((x) => x !== c);
    for (const r of s.rows) Reflect.deleteProperty(r, c.id);
  });
  $("#colDlg", HTMLDialogElement).close();
};

// ---- prompt ----
function ask(title: string, value: string, hint: string, done: (value: string) => void): void {
  promptDone = done;
  $("#promptTitle", HTMLElement).textContent = title;
  $("#promptVal", HTMLInputElement).value = value || "";
  $("#promptHint", HTMLElement).textContent = hint || "";
  $("#promptDlg", HTMLDialogElement).showModal();
  $("#promptVal", HTMLInputElement).select();
}
const okPrompt = (): void => {
  const v = $("#promptVal", HTMLInputElement).value.trim();
  $("#promptDlg", HTMLDialogElement).close();
  if (v && promptDone) promptDone(v);
  promptDone = null;
};
$("#promptOk", HTMLElement).onclick = okPrompt;
$("#promptCancel", HTMLElement).onclick = () => {
  $("#promptDlg", HTMLDialogElement).close();
};
$("#promptVal", HTMLInputElement).onkeydown = (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  okPrompt();
};

// ================= projects =================
async function loadProjects(): Promise<void> {
  try {
    REG = fromJson("projects", await (await fetch("/api/projects")).json());
  } catch {
    REG = { activeId: null, projects: [] };
  }
}

async function loadData(): Promise<void> {
  const board = fromJson("board", await (await fetch("/api/data")).json());
  DB = board;
  if (board.sheets.every((s) => s.id !== sheetId)) sheetId = present(board.sheets[0]).id;
}

async function switchProject(id: string): Promise<void> {
  await flush(); // never carry an unsaved edit across a project switch
  const res = await fetch("/api/projects/active", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) return;
  undoStack.length = 0;
  sheetId = null;
  sort = null;
  sel = null;
  q = "";
  view = "table";
  await Promise.all([loadData(), loadProjects()]);
  dash = false;
  render();
}

// Removes the bookmark, not the board. Saying so plainly matters: this list is the only place
// the tool looks like it owns your projects, and it does not.
async function removeProject(p: ProjectOverview): Promise<void> {
  const gone = p.missing
    ? `Remove “${p.name}” from the list?\n\nIts board file is already missing.`
    : `Remove “${p.name}” from the list?\n\nThe board file stays where it is:\n${p.path}\n\nYou can add it back any time by picking that folder again.`;
  if (!confirm(gone)) return;

  const res = await fetch("/api/projects", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: p.id }),
  });
  const body = fromJson("removed", await res.json().catch(() => ({})));
  if (!res.ok) {
    alert(`Could not remove that project:\n${String(or(body.error, res.status))}`);
    return;
  }
  REG = body; // the server hands back the list it is left with
  render();
}

/* ---- folder picker ----
   A browser cannot hand us a real directory path (showDirectoryPicker and
   webkitdirectory both withhold it), so the server lists folders and we browse them
   here. Typing a path still works — the box is live. */
let pickPath = "";

const setNote = (text: string, bad?: boolean): void => {
  const n = $("#pickNote", HTMLElement);
  n.textContent = text || "";
  n.className = bad ? "bad" : "";
};

async function browseTo(dir: string | null): Promise<void> {
  const url = dir ? `/api/browse?dir=${encodeURIComponent(dir)}` : "/api/browse";
  let data: Answer<BrowseResponse>;
  try {
    const res = await fetch(url);
    data = fromJson("browse", await res.json());
    if (!res.ok) throw new Error(or(data.error, String(res.status)));
  } catch (error) {
    setNote((error instanceof Error ? error.message : "") || "cannot read that folder", true);
    return;
  }
  setNote("");
  pickPath = data.path;
  $("#pickPath", HTMLInputElement).value = data.path;
  $("#pickUp", HTMLButtonElement).disabled = !data.parent;
  $("#pickUp", HTMLButtonElement).onclick = () => {
    void browseTo(data.parent);
  };

  const roots = clear($("#pickRoots", HTMLElement));
  for (const r of data.roots) {
    const b = el("button", null, r.name);
    b.type = "button";
    b.title = r.path;
    b.onclick = () => {
      void browseTo(r.path);
    };
    roots.append(b);
  }

  const list = clear($("#pickList", HTMLElement));
  if (data.dirs.length === 0) {
    list.append(el("div", "none", "no sub-folders here"));
    return;
  }
  for (const d of data.dirs) {
    const b = el("button");
    b.type = "button";
    b.append(el("span", "ico", "▸"));
    b.append(el("span", "nm", d.name));
    if (d.hasBoard) b.append(el("span", "board", "board"));
    b.onclick = () => {
      void browseTo(d.path);
    };
    list.append(b);
  }
}

function newProject(): void {
  setNote("");
  $("#pickDlg", HTMLDialogElement).showModal();
  void browseTo(""); // starts in the folder of the project you already have open
}

async function pickProject(): Promise<void> {
  const dir = $("#pickPath", HTMLInputElement).value.trim() || pickPath;
  if (!dir) return;
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir }),
  });
  const body = fromJson("created", await res.json().catch(() => ({})));
  if (!res.ok) {
    setNote(or(body.error, `could not use that folder (${String(res.status)})`), true);
    return;
  }
  $("#pickDlg", HTMLDialogElement).close();
  await switchProject(body.id); // an existing board is opened, never overwritten
}

$("#pickCancel", HTMLElement).onclick = () => {
  $("#pickDlg", HTMLDialogElement).close();
};
$("#pickPath", HTMLInputElement).onkeydown = (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  void browseTo($("#pickPath", HTMLInputElement).value.trim());
};
$("#pickOk", HTMLElement).onclick = () => {
  void pickProject();
};

// ================= command palette =================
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
        openCol(null);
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
      label: dash ? "Close overview" : "Open overview",
      hint: "",
      run: () => {
        dash = !dash;
        render();
      },
    },
  ];
  for (const v of VIEWS) {
    if (v.id === view && !dash) continue;
    if (!v.always && !c[v.cap]) continue;
    cmds.push({
      icon: "▦",
      label: `Switch to ${v.id === "cast" ? "relations" : v.id}`,
      hint: "view",
      run: () => {
        view = v.id;
        dash = false;
        render();
      },
    });
  }
  for (const other of db().sheets) {
    if (other.id === sheetId) continue;
    cmds.push({
      icon: "›",
      label: `Go to ${other.name}`,
      hint: "sheet",
      run: () => {
        sheetId = other.id;
        dash = false;
        sel = null;
        q = "";
        render();
      },
    });
  }

  let items = cmds.filter((x) => !query || x.label.toLowerCase().includes(query));
  if (query) {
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
        label: String(or(r[present(pt).id], "row")),
        hint: s.name,
        run: () => {
          q = typed;
          view = "table";
          dash = false;
          render();
        },
      });
      if (hits.length >= 5) break;
    }
    items = items.concat(hits);
  }
  return items;
}

function drawPalette(): void {
  const items = palItems();
  if (palIndex >= items.length) palIndex = 0;
  const box = clear($("#palList", HTMLElement));
  if (items.length === 0) {
    box.append(el("div", "none", "no matches"));
    return;
  }
  for (const [i, it] of items.entries()) {
    const b = el("button", i === palIndex ? "on" : "");
    b.append(el("span", "icon", it.icon));
    b.append(el("span", "lbl", it.label));
    b.append(el("span", "hint", it.hint));
    b.onclick = () => {
      $("#palDlg", HTMLDialogElement).close();
      it.run();
    };
    box.append(b);
  }
}

function openPalette(): void {
  if (!DB) return; // it lists the board's commands and rows, so it waits until the board loads
  palIndex = 0;
  $("#palQ", HTMLInputElement).value = "";
  drawPalette();
  $("#palDlg", HTMLDialogElement).showModal();
  $("#palQ", HTMLInputElement).focus();
}
$("#palQ", HTMLInputElement).oninput = () => {
  palIndex = 0;
  drawPalette();
};
$("#palQ", HTMLInputElement).onkeydown = (e) => {
  const items = palItems();
  if (e.key === "ArrowDown") {
    e.preventDefault();
    palIndex = Math.min(palIndex + 1, items.length - 1);
    drawPalette();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    palIndex = Math.max(palIndex - 1, 0);
    drawPalette();
  } else if (e.key === "Enter") {
    e.preventDefault();
    const it = items[palIndex];
    if (!it) return;
    $("#palDlg", HTMLDialogElement).close();
    it.run();
  }
};

// ================= chrome =================
function toggleTheme(): void {
  if (!DB) return; // the repaint below draws the board, so the button waits until it loads
  document.documentElement.dataset["theme"] = DARK ? "light" : "dark";
  render(); // re-reads --dark, then repaints every hue-derived colour for the new theme
}
async function toggleOverview(): Promise<void> {
  if (!DB) return; // the overview summarises the board, so it waits until the board loads
  dash = !dash;
  if (dash) await loadProjects();
  render();
}
$("#theme", HTMLElement).onclick = toggleTheme;
$("#search", HTMLElement).onclick = openPalette;
$("#overview", HTMLElement).onclick = () => {
  void toggleOverview();
};

addEventListener("keydown", (e) => {
  const typing = e.target instanceof Element && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if ($("#palDlg", HTMLDialogElement).open) $("#palDlg", HTMLDialogElement).close();
    else openPalette();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    if (typing) return; // let the field handle its own undo
    e.preventDefault();
    undo();
  }
});

// ================= boot =================
void (async () => {
  await Promise.all([loadData(), loadProjects()]);
  render();
})();
