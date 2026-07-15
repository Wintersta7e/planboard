import { collectRowFamilyIds, flattenTreeRows } from "./app/tree.ts";

("use strict");

/* ================= state ================= */
let DB = null; // the whole gameplan.json
let REG = { activeId: null, projects: [] }; // project registry
let sheetId = null;
let view = "table";
let q = "";
let sort = null; // {col, dir}
let sel = null; // {rowId: true}
let selAnchor = null;
let dash = false;
let dragId = null;
let colDraft = null; // {editing, name, type, opts, ref}
let promptDone = null;
let tabClickAt = 0; // when a tab was last clicked -- see renderTabs
let palIndex = 0;
let mainRenderState = null; // {projectId, sheetId, view, dash}
const undoStack = [];

const $ = (s) => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 9);
const el = (tag, cls, txt) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
};
const clear = (n) => {
  while (n.firstChild) n.removeChild(n.firstChild);
  return n;
};
// Read back from the stylesheet rather than re-deriving it, so the two cannot drift.
// Cached per render: swatch() is called once per cell.
let DARK = true;
const readTheme = () => {
  DARK = getComputedStyle(document.documentElement).getPropertyValue("--dark").trim() === "1";
};

/* ================= colour =================
   A select's value derives its own colour from its text, so the same word is the same
   colour in every sheet and the author never picks one. */
const HUES = {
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
const DONE = ["done", "live", "fixed", "playable", "wired"];
const BAD = ["open", "broken", "crash", "dead", "blocked"];

const hueOf = (v) => {
  const k = String(v || "").toLowerCase();
  if (k in HUES) return HUES[k];
  let h = 0;
  for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
};
const isDone = (v) => DONE.includes(String(v || "").toLowerCase());
const swatch = (v) => {
  if (!v) return { bg: "transparent", fg: "var(--faint)", bd: "transparent" };
  const h = hueOf(v);
  const sat = HUES[String(v).toLowerCase()] === 0 ? 0 : 64;
  return {
    bg: `hsl(${h} ${sat}% 50% / .16)`,
    fg: DARK ? `hsl(${h} ${Math.min(85, sat + 22)}% 74%)` : `hsl(${h} ${sat}% 40%)`,
    bd: `hsl(${h} ${sat}% 50% / .38)`,
  };
};
const paint = (node, v) => {
  const s = swatch(v);
  node.style.background = s.bg;
  node.style.color = s.fg;
  node.style.borderColor = s.bd;
  return s;
};

/* ================= model helpers ================= */
const sheet = () => DB.sheets.find((s) => s.id === sheetId) || DB.sheets[0];
const stateCol = (s) => {
  const opts = s.columns.filter((c) => c.type === "select");
  return (
    opts.find((c) => /state/i.test(c.name)) ||
    opts.find((c) => /severity|day|art/i.test(c.name)) ||
    opts[0] ||
    null
  );
};
const primaryText = (s) =>
  s.columns.find((c) => c.type === "text" || c.type === "ref") || s.columns[0];
const refValues = (targetId) => {
  const t = DB.sheets.find((s) => s.id === targetId);
  if (!t) return [];
  const p = primaryText(t);
  return [...new Set(t.rows.map((r) => r[p.id]).filter(Boolean))];
};
// q holds what the user typed, case and all -- it is shown back in the filter box, and
// jumping through a link seeds it with the target's real name. Matching lowercases here.
const needle = () => q.trim().toLowerCase();
const visible = (s) => {
  const n = needle();
  if (!n) return s.rows;
  return s.rows.filter((r) =>
    s.columns.some((c) =>
      String(r[c.id] ?? "")
        .toLowerCase()
        .includes(n),
    ),
  );
};

// Every row, in any sheet, whose ref column points at this value in this sheet.
const backlinksFor = (s, value) => {
  if (!value) return { count: 0 };
  let count = 0;
  let first = null;
  const names = [];
  for (const other of DB.sheets) {
    for (const c of other.columns) {
      if (c.type !== "ref" || c.ref !== s.id) continue;
      const n = other.rows.filter((r) => r[c.id] === value).length;
      if (!n) continue;
      count += n;
      if (!first) first = other.id;
      names.push(`${other.name} (${n})`);
    }
  }
  return { count, sheetId: first, title: `referenced by · ${names.join(", ")}` };
};

// Rename in place: every ref cell pointing at `target` that held the old text now holds the
// new one. Links match by text, so without this a rename would silently strand its referrers.
const renameRefs = (target, from, to) => {
  let moved = 0;
  for (const other of DB.sheets) {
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
const caps = () => {
  const s = sheet();
  const pt = primaryText(s);
  const selCols = s.columns.filter((c) => c.type === "select");
  const dayCol = s.columns.find(
    (c) =>
      c.type === "select" &&
      (/(^|\s)day($|\s)/i.test(c.name) || (c.options || []).some((o) => /week(day|end)/i.test(o))),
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

const jumpTo = (targetId, value) => {
  if (!DB.sheets.find((s) => s.id === targetId)) return;
  sheetId = targetId;
  view = "table";
  dash = false;
  q = String(value || "");
  sel = null;
  render();
};

/* ================= persistence ================= */
let saveTimer = null;
let dirty = false;

const setSaved = (text, cls) => {
  const n = $("#saved");
  n.textContent = text;
  n.className = cls || "";
};

function save() {
  dirty = true;
  setSaved("saving…", "busy");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 550);
}

async function flush() {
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
function snapshot() {
  const json = JSON.stringify(DB);
  if (undoStack[undoStack.length - 1] === json) return;
  undoStack.push(json);
  if (undoStack.length > 50) undoStack.shift();
}
function mutate(fn) {
  snapshot();
  fn();
  save();
  render();
}
function undo() {
  const prev = undoStack.pop();
  if (!prev) return;
  DB = JSON.parse(prev);
  if (!DB.sheets.some((s) => s.id === sheetId)) sheetId = DB.sheets[0].id;
  sel = null;
  save();
  render();
}

/* ================= header / tabs / subheader ================= */
const VIEWS = [
  { id: "table", label: "☰ table", always: true },
  { id: "board", label: "▦ board", always: true },
  { id: "day", label: "◷ day", cap: "day" },
  { id: "cast", label: "⬡ relations", cap: "relations" },
  { id: "graph", label: "⋔ graph", cap: "graph" },
];

function renderHeader(c) {
  $("#proj").textContent = DB.project || "";
  $("#overview").classList.toggle("on", dash);
  const box = clear($("#views"));
  box.style.display = dash ? "none" : "";
  if (dash) return;
  for (const v of VIEWS) {
    if (!v.always && !c[v.cap]) continue;
    const b = el("button", view === v.id ? "on" : "", v.label);
    b.onclick = () => {
      view = v.id;
      render();
    };
    box.appendChild(b);
  }
}

function renderTabs() {
  const nav = clear($("#tabs"));
  nav.style.display = dash ? "none" : "";
  if (dash) return;
  for (const s of DB.sheets) {
    const b = el("button");
    b.role = "tab";
    b.setAttribute("aria-selected", String(s.id === sheetId));
    b.appendChild(el("span", null, s.name));
    b.appendChild(el("span", "n", String(s.rows.length)));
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
    nav.appendChild(b);
  }
  const add = el("button", "add", "+");
  add.title = "new sheet";
  add.onclick = addSheet;
  nav.appendChild(add);
}

function renderSub(c) {
  const box = clear($("#sub"));
  box.style.display = dash ? "none" : "";
  if (dash) return;
  const s = c.s;

  const title = el("div");
  title.style.cssText = "display:flex;align-items:baseline;gap:9px";
  title.appendChild(el("h1", null, s.name));
  title.appendChild(
    el("span", "rowcount", `${s.rows.length} row${s.rows.length === 1 ? "" : "s"}`),
  );
  box.appendChild(title);

  // progress + legend, both off the state column
  if (c.sc) {
    const opts = c.sc.options || [];
    const doneN = s.rows.filter((r) => isDone(r[c.sc.id])).length;
    if (s.rows.length && opts.some((o) => isDone(o))) {
      const pct = Math.round((doneN / s.rows.length) * 100);
      const wrap = el("div");
      wrap.style.cssText = "display:flex;align-items:center;gap:11px";
      const track = el("div", "track");
      const fill = el("i");
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      wrap.appendChild(track);
      wrap.appendChild(el("span", "rowcount", `${pct}% · ${doneN}/${s.rows.length}`));
      box.appendChild(wrap);
    }
  }

  box.appendChild(el("div", "grow"));

  const f = el("div");
  f.id = "filter";
  f.className = needle() ? "on" : "";
  f.appendChild(el("span", null, "⌕"));
  const fi = el("input");
  fi.type = "text";
  fi.value = q;
  fi.placeholder = `filter ${s.name}…`;
  fi.setAttribute("aria-label", `Filter ${s.name}`);
  f.appendChild(fi);

  const x = el("button", null, "✕");
  x.title = "clear filter";
  x.style.visibility = needle() ? "" : "hidden";
  x.onclick = () => {
    q = "";
    render();
  };
  f.appendChild(x);

  // Re-render only the body, so the caret stays in the filter box while typing.
  fi.oninput = () => {
    q = fi.value;
    f.classList.toggle("on", !!needle());
    x.style.visibility = needle() ? "" : "hidden";
    renderMain(caps());
  };
  box.appendChild(f);

  if (c.sc) {
    const lg = el("div", "legend");
    for (const o of c.sc.options || []) {
      const n = s.rows.filter((r) => r[c.sc.id] === o).length;
      const chip = el("span", "chip");
      chip.appendChild(document.createTextNode(o));
      chip.appendChild(el("span", "n", String(n)));
      paint(chip, o);
      lg.appendChild(chip);
    }
    box.appendChild(lg);
  }
}

/* ================= table ================= */
const TYPEMARK = { text: "Aa", number: "#", select: "◈", check: "☑", ref: "↗" };

const rowFamilyIds = (sheet, rootIds) => collectRowFamilyIds(sheet.rows, rootIds);

function sortRows(s, rows) {
  if (!sort) return rows;
  const col = s.columns.find((c) => c.id === sort.col);
  if (!col) return rows;
  const opts = col.options || [];
  const key = (r) => {
    const v = r[col.id];
    if (col.type === "check") return v ? 1 : 0;
    if (col.type === "select") {
      const i = opts.indexOf(v);
      return i < 0 ? 999 : i;
    }
    if (col.type === "number") return Number(v) || 0;
    return String(v ?? "").toLowerCase();
  };
  return rows.slice().sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka < kb) return -sort.dir;
    if (ka > kb) return sort.dir;
    return 0;
  });
}

// Filtering exposes a matching child even when its parent is collapsed, and carries its
// ancestors along as context. Sorting is applied among siblings instead of flattening the
// tree, so a child never drifts away from its parent.
function tableRows(s) {
  const filtering = !!needle();
  return flattenTreeRows({
    filtering,
    matches: visible(s),
    rows: s.rows,
    sortRows: (rows) => sortRows(s, rows),
  });
}

function navCell(e, dir) {
  const td = e.target.closest("td");
  if (!td) return;
  const tr = td.parentNode;
  const i = [...tr.children].indexOf(td);
  const rows = [...tr.parentNode.children];
  const next = rows[rows.indexOf(tr) + dir];
  const field = next && next.children[i] && next.children[i].querySelector("input,select");
  if (!field) return;
  e.preventDefault();
  field.focus();
  if (field.select) field.select();
}

function treeCell(s, r, meta, node) {
  const wrap = el("div", "treecell");
  const branch = el("span", `treebranch${meta.depth ? " child" : ""}`);
  branch.style.width = `${18 + meta.depth * 16}px`;
  if (meta.childCount) {
    const action = r.collapsed ? "Expand" : "Collapse";
    const count = `${meta.childCount} sub-row${meta.childCount === 1 ? "" : "s"}`;
    const toggle = el("button", "treetoggle", r.collapsed ? "▸" : "▾");
    toggle.type = "button";
    toggle.title = `${action} ${count}`;
    toggle.setAttribute("aria-label", `${action} ${count}`);
    toggle.setAttribute("aria-expanded", String(!r.collapsed));
    toggle.onclick = (e) => {
      e.stopPropagation();
      toggleRow(s, r);
    };
    branch.appendChild(toggle);
  } else {
    branch.appendChild(el("span", "treespacer"));
  }
  wrap.appendChild(branch);
  wrap.appendChild(node);
  return wrap;
}

function cellNode(s, r, c, ci, pt, tree) {
  const td = el("td");
  const finish = (node) => {
    td.appendChild(c === pt ? treeCell(s, r, tree, node) : node);
    return td;
  };

  if (c.type === "check") {
    td.className = "mid";
    const i = el("input");
    i.type = "checkbox";
    i.checked = !!r[c.id];
    i.onchange = () => mutate(() => (r[c.id] = i.checked));
    return finish(i);
  }

  if (c.type === "select") {
    td.className = "pad";
    const wrap = el("div", "picker");
    const pill = el("span", "pill");
    pill.appendChild(document.createTextNode(r[c.id] || "—"));
    pill.appendChild(el("span", "caret", "▾"));
    paint(pill, r[c.id]);
    const sel2 = el("select");
    sel2.appendChild(new Option("—", ""));
    for (const o of c.options || []) sel2.appendChild(new Option(o, o));
    sel2.value = r[c.id] ?? "";
    sel2.setAttribute("aria-label", c.name);
    sel2.onchange = () => mutate(() => (r[c.id] = sel2.value));
    wrap.appendChild(pill);
    wrap.appendChild(sel2);
    return finish(wrap);
  }

  if (c.type === "ref") {
    const v = r[c.id] || "";
    const values = refValues(c.ref);
    const target = DB.sheets.find((x) => x.id === c.ref);
    const dangling = !!v && !values.includes(v);

    // Health dot: the row we point at exists but is not done, so this row is blocked.
    let warnState = null;
    if (target && v && !dangling) {
      const tp = primaryText(target);
      const tsc = stateCol(target);
      const trow = target.rows.find((x) => x[tp.id] === v);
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
      dot.title = `blocker is “${warnState}” — not done yet`;
      chip.appendChild(dot);
    }
    chip.appendChild(document.createTextNode(v || "link…"));
    chip.title = dangling
      ? `“${v}” not found in ${target ? target.name : c.ref}`
      : warnState
        ? `blocked · ${warnState}`
        : target
          ? `open in ${target.name}`
          : "";

    const picker = el("select");
    picker.appendChild(new Option("—", ""));
    for (const o of values) picker.appendChild(new Option(o, o));
    picker.value = v;
    picker.setAttribute("aria-label", c.name);
    picker.onchange = () => mutate(() => (r[c.id] = picker.value));
    wrap.appendChild(chip);
    wrap.appendChild(picker);
    box.appendChild(wrap);

    if (v) {
      const j = el("button", `jump${dangling ? " dangling" : ""}`, "↗");
      j.title = chip.title;
      j.onclick = (e) => {
        e.stopPropagation();
        jumpTo(c.ref, v);
      };
      box.appendChild(j);
    }
    return finish(box);
  }

  // text / number
  const row = el("div", "cellrow");
  const i = el("input", "flat");
  i.type = c.type === "number" ? "number" : "text";
  i.value = r[c.id] ?? "";
  if (ci === 0) i.placeholder = "—";
  i.setAttribute("aria-label", c.name);
  // Snapshot on focus, not per keystroke, so one typed edit is one undo step. The model
  // updates live but we do NOT re-render — that would eat the caret.
  let before = r[c.id] ?? "";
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
  row.appendChild(i);

  if (c === pt) {
    const bl = backlinksFor(s, r[c.id]);
    if (bl.count) {
      const b = el("button", "backlink", `↰ ${bl.count}`);
      b.title = bl.title;
      b.onclick = () => jumpTo(bl.sheetId, r[c.id]);
      row.appendChild(b);
    }
  }
  return finish(row);
}

function tableHead(s) {
  const thead = el("thead");
  const hr = el("tr");
  hr.appendChild(el("th", "grip"));
  for (const col of s.columns) {
    const th = el("th", sort && sort.col === col.id ? "sorted" : "");
    if (col.w) th.style.minWidth = `${col.w}px`;
    th.title = "click to sort";
    const h = el("span", "h");
    h.appendChild(document.createTextNode(col.name));
    h.appendChild(el("span", "mark", TYPEMARK[col.type] || ""));
    if (sort && sort.col === col.id) {
      h.appendChild(el("span", "dir", sort.dir > 0 ? "▲" : "▼"));
    }
    const pencil = el("button", "pencil", "✎");
    pencil.title = "edit column";
    pencil.onclick = (e) => {
      e.stopPropagation();
      openCol(col);
    };
    h.appendChild(pencil);
    th.appendChild(h);
    // asc -> desc -> off
    th.onclick = () => {
      if (!sort || sort.col !== col.id) sort = { col: col.id, dir: 1 };
      else if (sort.dir > 0) sort = { col: col.id, dir: -1 };
      else sort = null;
      render();
    };
    hr.appendChild(th);
  }
  hr.appendChild(el("th", "grip"));
  thead.appendChild(hr);
  return thead;
}

function renderTable(c, main) {
  const s = c.s;

  if (sel && Object.keys(sel).length) main.appendChild(bulkBar(c));

  const panel = el("div", "panel");
  const rows = tableRows(s);

  if (!rows.length) {
    // Head first, even with nothing under it. The columns are the whole point of a sheet that
    // has no rows yet -- a fresh one, or a duplicate taken as a template -- and hiding them
    // behind the placeholder reads as "the columns are gone".
    const head = el("table");
    head.appendChild(tableHead(s));
    panel.appendChild(head);
    const e = el("div", "empty");
    e.appendChild(el("i", null, "∅"));
    e.appendChild(el("p", null, needle() ? "nothing matches that filter" : "this sheet is empty"));
    if (!needle()) {
      const b = el("button", "primary", "+ add first row");
      b.onclick = addRow;
      e.appendChild(b);
    }
    panel.appendChild(e);
    main.appendChild(panel);
    main.appendChild(tableFoot(s));
    return;
  }

  const table = el("table");
  table.appendChild(tableHead(s));

  const tbody = el("tbody");
  const ids = rows.map(({ row }) => row.id);
  const rowNumbers = new Map(s.rows.map((row, index) => [row, index + 1]));
  rows.forEach((tree, ri) => {
    const r = tree.row;
    const picked = !!(sel && sel[r.id]);
    const classes = [
      picked ? "picked" : "",
      tree.depth ? "subrow" : "",
      needle() && !tree.matched ? "tree-context" : "",
    ].filter(Boolean);
    const tr = el("tr", classes.join(" "));
    tr.dataset.rowId = r.id;
    const n = rowNumbers.get(r);
    const grip = el("td", "grip", picked ? "✓" : String(n));
    grip.title = "select row · shift-click for range";
    grip.onclick = (e) => toggleSel(r.id, ids, ri, e.shiftKey);
    tr.appendChild(grip);
    s.columns.forEach((col, ci) => tr.appendChild(cellNode(s, r, col, ci, c.pt, tree)));
    const dtd = el("td", "mid rowactions");
    const add = el("button", "rowadd", "+");
    add.title = "add sub-row";
    add.setAttribute("aria-label", "Add sub-row");
    add.onclick = () => addSubRow(s, r);
    dtd.appendChild(add);
    const del = el("button", "rowdel", "✕");
    del.title = "delete row";
    del.setAttribute("aria-label", "Delete row");
    del.onclick = () => deleteRows(s, [r.id]);
    dtd.appendChild(del);
    tr.appendChild(dtd);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  panel.appendChild(table);
  main.appendChild(panel);
  main.appendChild(tableFoot(s));
}

function tableFoot(s) {
  const foot = el("div", "foot");
  const add = el("button", null, "+ row");
  add.onclick = addRow;
  const col = el("button", null, "+ column");
  col.onclick = () => openCol(null);
  const ren = el("button", null, "rename sheet");
  ren.onclick = () => renameSheet(s);
  const dup = el("button", null, "duplicate sheet");
  dup.title = "a new sheet with these columns and no rows";
  dup.onclick = () => dupSheet(s);
  const del = el("button", "del", "delete sheet");
  del.onclick = () => delSheet(s);
  foot.appendChild(add);
  foot.appendChild(col);
  foot.appendChild(ren);
  foot.appendChild(dup);
  foot.appendChild(del);
  foot.appendChild(
    el("span", "hint", "row + adds a sub-row · click a row number to select · ⌘Z undo · ↑↓ move"),
  );
  return foot;
}

function toggleSel(rowId, ids, idx, shift) {
  const next = { ...(sel || {}) };
  if (shift && selAnchor != null) {
    const lo = Math.min(selAnchor, idx);
    const hi = Math.max(selAnchor, idx);
    for (let i = lo; i <= hi; i++) next[ids[i]] = true;
  } else {
    if (next[rowId]) delete next[rowId];
    else next[rowId] = true;
    selAnchor = idx;
  }
  sel = Object.keys(next).length ? next : null;
  render();
}

function bulkBar(c) {
  const s = c.s;
  const n = Object.keys(sel).length;
  const bar = el("div");
  bar.id = "bulk";
  bar.appendChild(el("span", "count", `${n} selected`));
  bar.appendChild(el("span", "sep"));

  if (c.sc) {
    bar.appendChild(el("span", "caps", "set state"));
    const states = el("div", "states");
    for (const o of c.sc.options || []) {
      const b = el("button", null, o);
      paint(b, o);
      b.onclick = () =>
        mutate(() => {
          for (const r of s.rows) if (sel[r.id]) r[c.sc.id] = o;
        });
      states.appendChild(b);
    }
    bar.appendChild(states);
  }

  bar.appendChild(el("span", "grow"));
  const cp = el("button", "quiet", "copy to…");
  cp.title = "copy these rows into another sheet";
  cp.onclick = () => openCopy(s);
  bar.appendChild(cp);
  const del = el("button", "danger", "delete");
  del.onclick = () => deleteRows(s, Object.keys(sel));
  const cl = el("button", "quiet", "clear");
  cl.onclick = () => {
    sel = null;
    selAnchor = null;
    render();
  };
  bar.appendChild(del);
  bar.appendChild(cl);
  return bar;
}

/* ================= board ================= */
function renderBoard(c, main) {
  const s = c.s;
  if (!c.sc) {
    const b = el("div", "blank");
    b.appendChild(document.createTextNode("this sheet has no "));
    b.appendChild(el("b", null, "select"));
    b.appendChild(document.createTextNode(" column to group by."));
    b.appendChild(el("small", null, "add one (e.g. “State”) to unlock the board."));
    main.appendChild(b);
    return;
  }

  const board = el("div");
  board.id = "board";
  const rows = visible(s);
  const metaCols = s.columns
    .filter((x) => x !== c.sc && x !== c.pt && (x.type === "select" || x.type === "check"))
    .slice(0, 3);

  const column = (value, label) => {
    const sw = swatch(value);
    const col = el("div", "bcol");
    const cards = rows.filter((r) => (r[c.sc.id] ?? "") === value);

    const head = el("div", "bhead");
    const dot = el("span", "dot");
    dot.style.background = sw.fg;
    dot.style.boxShadow = `0 0 0 3px ${sw.bg}`;
    head.appendChild(dot);
    head.appendChild(el("span", "label", label));
    head.appendChild(el("span", "n", String(cards.length)));
    const add = el("button", "add", "+");
    add.title = "add card";
    add.onclick = () => mutate(() => s.rows.push({ id: uid(), [c.sc.id]: value, [c.pt.id]: "" }));
    head.appendChild(add);
    col.appendChild(head);

    const list = el("div", "bcards");
    for (const r of cards) {
      const card = el("div", "card");
      card.draggable = true;
      card.style.borderLeftColor = sw.fg;
      card.appendChild(el("div", "title", String(r[c.pt.id] || "untitled")));
      if (metaCols.length) {
        const meta = el("div", "meta");
        for (const mc of metaCols) {
          if (mc.type === "check") {
            const t = el("span", "tag", `${r[mc.id] ? "✓ " : "○ "}${mc.name}`);
            t.style.color = r[mc.id] ? "var(--text)" : "var(--faint)";
            meta.appendChild(t);
            continue;
          }
          if (!r[mc.id]) continue;
          const t = el("span", "tag", r[mc.id]);
          paint(t, r[mc.id]);
          meta.appendChild(t);
        }
        if (meta.childNodes.length) card.appendChild(meta);
      }
      card.ondragstart = (e) => {
        dragId = r.id;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", r.id);
      };
      card.ondragend = () => {
        dragId = null;
        card.classList.remove("dragging");
      };
      list.appendChild(card);
    }
    if (!cards.length) list.appendChild(el("div", "drop", "drop here"));
    col.appendChild(list);

    col.ondragover = (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      col.classList.add("over");
    };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = (e) => {
      e.preventDefault();
      col.classList.remove("over");
      const id = dragId || e.dataTransfer.getData("text/plain");
      const row = s.rows.find((x) => x.id === id);
      dragId = null;
      if (row) mutate(() => (row[c.sc.id] = value));
    };
    return col;
  };

  for (const o of c.sc.options || []) board.appendChild(column(o, o));
  if (rows.some((r) => !r[c.sc.id])) board.appendChild(column("", "· unassigned"));
  main.appendChild(board);
}

/* ================= day / timeline ================= */
const RAMP = [205, 150, 42, 285, 250];

function renderDay(c, main) {
  const s = c.s;
  const box = el("div");
  box.id = "day";
  const grid = `display:grid;grid-template-columns:170px repeat(${c.slotCols.length},minmax(122px,1fr))`;

  for (const day of c.dayCol.options || []) {
    const rows = visible(s).filter((r) => (r[c.dayCol.id] || "") === day);
    if (!rows.length) continue;

    const sec = el("div", "dsec");
    const head = el("div", "dhead");
    const pill = el("span", "chip");
    pill.textContent = day;
    paint(pill, day);
    head.appendChild(pill);
    head.appendChild(el("span", "count", `${rows.length} scheduled`));
    sec.appendChild(head);

    const panel = el("div", "panel");
    panel.appendChild(el("div", "dband"));

    const hdr = el("div", "dgrid");
    hdr.style.cssText = grid;
    hdr.appendChild(el("div", "who", "who"));
    c.slotCols.forEach((col, i) => {
      const h = RAMP[i % RAMP.length];
      const d = el("div", "slot", col.name);
      d.style.color = `hsl(${h} 55% 68%)`;
      d.style.background = `hsl(${h} 55% 50% / .08)`;
      hdr.appendChild(d);
    });
    panel.appendChild(hdr);

    for (const r of rows) {
      const line = el("div", "dgrid");
      line.style.cssText = grid;
      line.appendChild(el("div", "name", String(r[c.pt.id] || "—")));
      c.slotCols.forEach((col, i) => {
        const h = RAMP[i % RAMP.length];
        const cellBox = el("div", "cell");
        const i2 = el("input");
        i2.type = "text";
        i2.value = r[col.id] || "";
        i2.placeholder = "—";
        i2.setAttribute("aria-label", `${r[c.pt.id] || "row"} · ${col.name}`);
        i2.style.borderLeft = `2px solid hsl(${h} 55% 50% / .35)`;
        i2.onfocus = snapshot;
        i2.oninput = () => {
          r[col.id] = i2.value;
          save();
        };
        cellBox.appendChild(i2);
        line.appendChild(cellBox);
      });
      panel.appendChild(line);
    }
    sec.appendChild(panel);
    box.appendChild(sec);
  }
  main.appendChild(box);
}

/* ================= relations ================= */
// done = 1, in-progress = ½, everything else 0 — averaged over the non-state selects.
const score = (v) => {
  const k = String(v || "").toLowerCase();
  if (isDone(k)) return 1;
  if (["partial", "building", "wip", "fixing", "doing"].includes(k)) return 0.5;
  return 0;
};

function renderRelations(c, main) {
  const s = c.s;
  const aspectCols = c.selCols.filter((x) => x !== c.sc);
  const noteCol = s.columns.find((x) => x.type === "text" && /note|desc/i.test(x.name));

  const grid = el("div");
  grid.id = "cast";

  for (const r of visible(s)) {
    const name = String(r[c.pt.id] || "—");
    const stateV = c.sc ? r[c.sc.id] || "" : "";
    const ssw = swatch(stateV);
    const sum = aspectCols.reduce((a, x) => a + score(r[x.id]), 0);
    const pct = aspectCols.length ? Math.round((sum / aspectCols.length) * 100) : 0;

    const card = el("div", "ccard");
    const head = el("div", "chead");
    const ring = el("div", "ring");
    ring.style.cssText = `width:48px;height:48px;background:conic-gradient(${
      stateV ? ssw.fg : "var(--brand)"
    } ${pct}%, var(--line) 0)`;
    const hole = el("i", null, `${pct}%`);
    hole.style.cssText = "width:37px;height:37px;font-size:10px;color:var(--text)";
    ring.appendChild(hole);
    head.appendChild(ring);

    const who = el("div");
    who.style.cssText = "flex:1;min-width:0";
    who.appendChild(el("div", "name", name));
    if (stateV) {
      const p = el("span", "statepill", stateV);
      paint(p, stateV);
      who.appendChild(p);
    }
    head.appendChild(who);
    card.appendChild(head);

    const asp = el("div", "aspects");
    for (const col of aspectCols) {
      const v = r[col.id] || "none";
      const sw = swatch(v === "none" ? "" : v);
      const line = el("div", "aspect");
      line.appendChild(el("span", "lbl", col.name));
      const bar = el("div", "bar");
      const fill = el("i");
      fill.style.width = `${Math.round(score(v) * 100)}%`;
      fill.style.background = v === "none" ? "var(--line2)" : sw.fg;
      bar.appendChild(fill);
      line.appendChild(bar);
      const tag = el("span", "val", v);
      paint(tag, v === "none" ? "" : v);
      line.appendChild(tag);
      asp.appendChild(line);
    }
    card.appendChild(asp);

    // "appears in" — every row in any sheet whose ref column points at this one.
    const links = [];
    const seen = new Set();
    for (const other of DB.sheets) {
      for (const col of other.columns) {
        if (col.type !== "ref" || col.ref !== s.id) continue;
        for (const rr of other.rows) {
          if (rr[col.id] !== name) continue;
          const dc = other.columns.find((x) => x.type === "text");
          const desc = dc ? String(rr[dc.id] || "").trim() : "";
          const key = `${other.id}|${desc}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({ sheet: other, desc });
        }
      }
    }
    if (links.length) {
      const box = el("div", "appears");
      box.appendChild(el("div", "caps", "appears in"));
      const row = el("div", "row");
      for (const lk of links) {
        const b = el("button");
        b.title = `open in ${lk.sheet.name}`;
        b.appendChild(el("b", null, lk.sheet.name));
        b.appendChild(document.createTextNode(lk.desc || "—"));
        b.onclick = () => jumpTo(lk.sheet.id, name);
        row.appendChild(b);
      }
      box.appendChild(row);
      card.appendChild(box);
    }

    const note = noteCol ? String(r[noteCol.id] || "") : "";
    if (note) card.appendChild(el("div", "desc", note));
    grid.appendChild(card);
  }
  main.appendChild(grid);
}

/* ================= dependency graph ================= */
const NW = 194;
const NH = 58;
const GX = 250;
const GY = 76;
const PX = 12;
const PY = 12;

function renderGraph(c, main) {
  const s = c.s;
  const rows = visible(s);
  const byName = {};
  for (const r of rows) {
    const n = String(r[c.pt.id] || "");
    if (n) byName[n] = r;
  }

  // depth = longest chain of blockers behind this row; a cycle stops at 0 rather than
  // recursing forever.
  const depth = {};
  const walk = (r, seen) => {
    if (depth[r.id] != null) return depth[r.id];
    if (seen[r.id]) return 0;
    seen[r.id] = 1;
    const bv = r[c.selfRef.id];
    const blocker = bv ? byName[bv] : null;
    const d = blocker && blocker !== r ? walk(blocker, seen) + 1 : 0;
    depth[r.id] = d;
    return d;
  };
  for (const r of rows) walk(r, {});

  const layers = {};
  for (const r of rows) (layers[depth[r.id] || 0] ||= []).push(r);

  const pos = {};
  for (const d of Object.keys(layers)
    .map(Number)
    .sort((a, b) => a - b)) {
    layers[d].forEach((r, i) => (pos[r.id] = { x: PX + d * GX, y: PY + i * GY }));
  }
  const maxL = Math.max(0, ...Object.keys(layers).map(Number));
  const maxR = Math.max(1, ...Object.values(layers).map((a) => a.length));
  const W = PX * 2 + maxL * GX + NW;
  const H = PY * 2 + (maxR - 1) * GY + NH;

  const panel = el("div", "panel");
  const edges = [];
  for (const r of rows) {
    const bv = r[c.selfRef.id];
    const blocker = bv ? byName[bv] : null;
    if (!blocker || blocker === r || !pos[blocker.id] || !pos[r.id]) continue;
    edges.push({ from: pos[blocker.id], to: pos[r.id], blocked: !isDone(blocker[c.sc?.id]) });
  }

  if (!edges.length) {
    const b = el("div", "blank");
    b.appendChild(document.createTextNode("no dependencies yet — set a "));
    b.appendChild(el("b", null, c.selfRef.name));
    b.appendChild(document.createTextNode(" link on a row to see the chain."));
    panel.appendChild(b);
    main.appendChild(panel);
    return;
  }

  const wrap = el("div");
  wrap.id = "graphwrap";
  wrap.style.width = `${W}px`;
  wrap.style.height = `${H}px`;

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(W));
  svg.setAttribute("height", String(H));
  for (const e of edges) {
    const x1 = e.from.x + NW;
    const y1 = e.from.y + NH / 2;
    const x2 = e.to.x;
    const y2 = e.to.y + NH / 2;
    const mx = (x1 + x2) / 2;
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", e.blocked ? "var(--block)" : "var(--line2)");
    p.setAttribute("stroke-width", "2");
    svg.appendChild(p);
  }
  wrap.appendChild(svg);

  for (const r of rows) {
    const st = c.sc ? r[c.sc.id] : "";
    const sw = swatch(st);
    const p = pos[r.id];
    const name = String(r[c.pt.id] || "—");
    const node = el("button", "node");
    node.style.left = `${p.x}px`;
    node.style.top = `${p.y}px`;
    node.style.borderLeftColor = sw.fg;
    node.appendChild(el("span", "nm", name));
    if (st) {
      const pill = el("span", "st", st);
      paint(pill, st);
      node.appendChild(pill);
    }
    node.onclick = () => jumpTo(s.id, name);
    wrap.appendChild(node);
  }

  panel.appendChild(wrap);
  main.appendChild(panel);
  main.appendChild(
    el(
      "div",
      "note",
      "arrows point from blocker → dependent · pink = blocker not done · click a node to open it",
    ),
  );
}

/* ================= overview ================= */
function renderDash(main) {
  const box = el("div");
  box.id = "dash";

  // projects
  const psec = el("div");
  const phead = el("div");
  phead.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px";
  const pcaps = el("span", "seccaps", "projects");
  pcaps.style.marginBottom = "0";
  phead.appendChild(pcaps);
  const np = el("button", "primary", "+ new project");
  np.style.cssText = "padding:6px 12px;font-size:12px;border-radius:8px";
  np.onclick = newProject;
  phead.appendChild(np);
  psec.appendChild(phead);

  const prow = el("div", "prow");
  for (const p of REG.projects) {
    const active = p.id === REG.activeId;
    const slot = el("div", "pslot");
    const b = el("button", `pcard${active ? " on" : ""}${p.missing ? " gone" : ""}`);
    const nm = el("div", "nm");
    if (active) nm.appendChild(el("i"));
    nm.appendChild(document.createTextNode(p.name));
    b.appendChild(nm);
    b.appendChild(
      el("div", "meta", p.missing ? "file missing" : `${p.items} items · ${p.sheets} sheets`),
    );
    b.title = p.path;
    if (!active) b.onclick = () => switchProject(p.id);
    slot.appendChild(b);

    // The open project has nowhere to switch back to if it removes itself, so it keeps no ✕.
    if (!active) {
      const x = el("button", "pdel", "✕");
      x.title = `remove ${p.name} from this list`;
      x.setAttribute("aria-label", `Remove ${p.name} from the list`);
      x.onclick = (e) => {
        e.stopPropagation();
        void removeProject(p);
      };
      slot.appendChild(x);
    }
    prow.appendChild(slot);
  }
  psec.appendChild(prow);
  box.appendChild(psec);

  // overall ring + tiles
  let total = 0;
  let done = 0;
  const sheetCards = DB.sheets.map((s) => {
    const sc = stateCol(s);
    const opts = sc ? sc.options || [] : [];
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

  const blocked = [];
  for (const s of DB.sheets) {
    for (const c of s.columns) {
      if (c.type !== "ref") continue;
      const target = DB.sheets.find((x) => x.id === c.ref);
      if (!target) continue;
      const tsc = stateCol(target);
      if (!tsc) continue;
      const tp = primaryText(target);
      const sp = primaryText(s);
      for (const r of s.rows) {
        const v = r[c.id];
        if (!v) continue;
        const trow = target.rows.find((x) => x[tp.id] === v);
        if (!trow || isDone(trow[tsc.id])) continue;
        blocked.push({
          sheet: s,
          item: String(r[sp.id] || "—"),
          tail: `→ ${v}`,
          state: trow[tsc.id] || "?",
        });
      }
    }
  }

  const attention = [];
  for (const s of DB.sheets) {
    const sc = stateCol(s);
    if (!sc) continue;
    const sp = primaryText(s);
    for (const r of s.rows) {
      if (!BAD.includes(String(r[sc.id] || "").toLowerCase())) continue;
      attention.push({
        sheet: s,
        item: String(r[sp.id] || "—"),
        tail: s.name,
        state: r[sc.id],
      });
    }
  }

  const overall = total ? Math.round((done / total) * 100) : 0;
  const tiles = el("div", "tiles");
  const ov = el("div", "overall");
  const ring = el("div", "ring");
  ring.style.cssText = `width:70px;height:70px;background:conic-gradient(var(--brand) ${overall}%, var(--line) 0)`;
  const hole = el("i", null, `${overall}%`);
  hole.style.cssText = "width:54px;height:54px;font-size:15px";
  ring.appendChild(hole);
  ov.appendChild(ring);
  const ovt = el("div");
  const ovName = el("div", null, DB.project || "");
  ovName.style.cssText = "font-weight:600;font-size:15px";
  const ovSub = el("div", null, "overall completion");
  ovSub.style.cssText = "color:var(--muted);font-family:var(--mono);font-size:11px";
  ovt.appendChild(ovName);
  ovt.appendChild(ovSub);
  ov.appendChild(ovt);
  tiles.appendChild(ov);

  const items = DB.sheets.reduce((a, s) => a + s.rows.length, 0);
  const tileData = [
    { k: "sheets", v: String(DB.sheets.length), c: "var(--text)" },
    { k: "items", v: String(items), c: "var(--text)" },
    {
      k: "blocked",
      v: String(blocked.length),
      c: blocked.length ? "var(--block)" : "var(--faint)",
    },
    {
      k: "needs attention",
      v: String(attention.length),
      c: attention.length ? "var(--warn)" : "var(--faint)",
    },
  ];
  for (const t of tileData) {
    const d = el("div", "tile");
    const v = el("div", "v", t.v);
    v.style.color = t.c;
    d.appendChild(v);
    d.appendChild(el("div", "k", t.k));
    tiles.appendChild(d);
  }
  box.appendChild(tiles);

  // per-sheet progress
  const ssec = el("div");
  ssec.appendChild(el("div", "seccaps", "sheets"));
  const sgrid = el("div", "sheetgrid");
  for (const card of sheetCards) {
    const b = el("button", "scard");
    const top = el("div", "top");
    top.appendChild(el("span", "nm", card.s.name));
    top.appendChild(el("span", "pct", card.pct !== null ? `${card.pct}%` : "—"));
    b.appendChild(top);
    if (card.sc && card.total) {
      const segs = el("div", "segs");
      for (const o of card.opts) {
        const n = card.s.rows.filter((r) => r[card.sc.id] === o).length;
        if (!n) continue;
        const seg = el("div");
        seg.style.cssText = `height:100%;width:${(n / card.total) * 100}%;background:${
          swatch(o).fg
        }`;
        seg.title = `${o} · ${n}`;
        segs.appendChild(seg);
      }
      b.appendChild(segs);
    }
    b.appendChild(el("div", "rows", `${card.total} rows`));
    b.onclick = () => {
      dash = false;
      sheetId = card.s.id;
      view = "table";
      q = "";
      render();
    };
    sgrid.appendChild(b);
  }
  ssec.appendChild(sgrid);
  box.appendChild(ssec);

  // live lists
  const lists = el("div", "lists");
  lists.appendChild(
    listCard("blocked", "var(--block)", blocked, "nothing blocked — clear runway ✦"),
  );
  lists.appendChild(listCard("needs attention", "var(--warn)", attention, "all clear"));
  box.appendChild(lists);

  main.appendChild(box);
}

function listCard(title, colour, entries, emptyText) {
  const card = el("div", "list");
  const top = el("div", "top");
  const dot = el("i");
  dot.style.background = colour;
  top.appendChild(dot);
  top.appendChild(el("span", "caps", title));
  top.appendChild(el("span", "n", String(entries.length)));
  card.appendChild(top);

  const items = el("div", "items");
  if (!entries.length) items.appendChild(el("div", "none", emptyText));
  for (const e of entries) {
    const b = el("button");
    const what = el("span", "what");
    what.appendChild(document.createTextNode(e.item));
    what.appendChild(el("span", null, e.tail));
    b.appendChild(what);
    const st = el("span", "chip");
    st.textContent = e.state;
    paint(st, e.state);
    b.appendChild(st);
    b.onclick = () => jumpTo(e.sheet.id, e.item);
    items.appendChild(b);
  }
  card.appendChild(items);
  return card;
}

/* ================= render ================= */
function renderMain(c) {
  const sameSurface =
    mainRenderState &&
    mainRenderState.projectId === REG.activeId &&
    mainRenderState.sheetId === sheetId &&
    mainRenderState.view === view &&
    mainRenderState.dash === dash;
  const oldPanel = sameSurface ? $("#main .panel") : null;
  const scroll = sameSurface
    ? {
        windowX: window.scrollX,
        windowY: window.scrollY,
        panelLeft: oldPanel ? oldPanel.scrollLeft : null,
        panelTop: oldPanel ? oldPanel.scrollTop : null,
      }
    : null;
  const main = clear($("#main"));
  if (dash) renderDash(main);
  else if (view === "board") renderBoard(c, main);
  else if (view === "day") renderDay(c, main);
  else if (view === "cast") renderRelations(c, main);
  else if (view === "graph") renderGraph(c, main);
  else renderTable(c, main);

  mainRenderState = { projectId: REG.activeId, sheetId, view, dash };
  if (!scroll) return;
  const newPanel = main.querySelector(".panel");
  if (newPanel && scroll.panelLeft !== null && scroll.panelTop !== null) {
    newPanel.scrollLeft = scroll.panelLeft;
    newPanel.scrollTop = scroll.panelTop;
  }
  window.scrollTo(scroll.windowX, scroll.windowY);
}

function render() {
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

/* ================= actions ================= */
function focusRow(rowId) {
  const row = [...document.querySelectorAll("#main tbody tr")].find(
    (node) => node.dataset.rowId === rowId,
  );
  const field = row && row.querySelector("input, select");
  if (!field) return;
  field.focus();
  if (field.select) field.select();
}

function toggleRow(s, r) {
  const collapsing = !r.collapsed;
  const hidden = rowFamilyIds(s, [r.id]);
  hidden.delete(r.id);
  mutate(() => {
    if (collapsing) r.collapsed = true;
    else delete r.collapsed;
    // A collapsed selected child would be invisible but still affected by bulk actions.
    if (collapsing && sel) {
      const next = { ...sel };
      for (const id of hidden) delete next[id];
      sel = Object.keys(next).length ? next : null;
      selAnchor = null;
    }
  });
}

function addSubRow(s, parent) {
  const family = rowFamilyIds(s, [parent.id]);
  let after = s.rows.indexOf(parent);
  s.rows.forEach((r, i) => {
    if (family.has(r.id)) after = Math.max(after, i);
  });
  const made = { id: uid(), parentId: parent.id };
  // A blank row cannot match an active filter. Reveal it before rendering so focus has a
  // visible target and the add action never looks like it failed.
  q = "";
  mutate(() => {
    delete parent.collapsed;
    s.rows.splice(after + 1, 0, made);
  });
  focusRow(made.id);
}

function deleteRows(s, rowIds) {
  const requested = new Set(rowIds.filter((id) => s.rows.some((r) => r.id === id)));
  if (!requested.size) return;
  const family = rowFamilyIds(s, requested);
  const nested = [...family].filter((id) => !requested.has(id)).length;
  if (nested) {
    const subject = requested.size === 1 ? "this row" : `${requested.size} selected rows`;
    if (!confirm(`Delete ${subject} and ${nested} nested sub-row${nested === 1 ? "" : "s"}?`)) {
      return;
    }
  }
  mutate(() => {
    s.rows = s.rows.filter((r) => !family.has(r.id));
    if (sel) {
      const next = { ...sel };
      for (const id of family) delete next[id];
      sel = Object.keys(next).length ? next : null;
    }
    selAnchor = null;
  });
}

function addRow() {
  const s = sheet();
  const made = { id: uid() };
  q = "";
  mutate(() => s.rows.push(made));
  focusRow(made.id);
}

function addSheet() {
  ask("New sheet name", "", "", (v) => {
    const id = uid();
    mutate(() =>
      DB.sheets.push({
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

/* ---- copy rows into another sheet ---- */

// Columns are paired by name, so a row can cross into a sheet that is not shaped like its
// own. Whatever finds no name over there is dropped, and the dialog says so before you commit.
function colPairs(from, to) {
  const key = (c) => c.name.trim().toLowerCase();
  const there = new Map(to.columns.map((c) => [key(c), c.id]));
  const pairs = [];
  const dropped = [];
  for (const c of from.columns) {
    const hit = there.get(key(c));
    if (hit) pairs.push([c.id, hit]);
    else dropped.push(c.name);
  }
  return { pairs, dropped };
}

function copyRowsTo(s, to) {
  const { pairs } = colPairs(s, to);
  const originals = s.rows.filter((r) => sel[r.id]);
  const copiedIds = new Map(originals.map((r) => [r.id, uid()]));
  const selectedIds = new Set(copiedIds.keys());
  const made = originals.map((r) => {
    const row = { id: copiedIds.get(r.id) };
    for (const [from, into] of pairs) if (r[from] !== undefined) row[into] = r[from];
    if (selectedIds.has(r.parentId)) row.parentId = copiedIds.get(r.parentId);
    if (r.collapsed && originals.some((x) => x.parentId === r.id)) row.collapsed = true;
    return row;
  });
  // Land on the copies with them still selected: seeing the rows arrive beats being told they
  // did. Undo takes the whole paste back in one step.
  sheetId = to.id;
  sel = Object.fromEntries(made.map((r) => [r.id, true]));
  selAnchor = null;
  sort = null;
  q = "";
  mutate(() => to.rows.push(...made));
}

function openCopy(s) {
  const n = Object.keys(sel).length;
  $("#copyTitle").textContent = `Copy ${n} row${n === 1 ? "" : "s"} to…`;
  const list = clear($("#copyList"));
  const others = DB.sheets.filter((x) => x.id !== s.id);
  if (!others.length) {
    list.appendChild(el("div", "none", "there is no other sheet to copy into"));
  }
  for (const to of others) {
    const { pairs, dropped } = colPairs(s, to);
    const b = el("button");
    b.appendChild(el("span", "nm", to.name));
    const carried = pairs.length;
    let hint;
    if (!carried) hint = "no column names match";
    else if (!dropped.length) hint = `all ${carried} columns carry`;
    else hint = `${carried}/${s.columns.length} columns · drops ${dropped.join(", ")}`;
    b.appendChild(el("span", "cols", hint));
    // Nothing to carry means nothing but blank rows would land there.
    b.disabled = !carried;
    b.onclick = () => {
      $("#copyDlg").close();
      copyRowsTo(s, to);
    };
    list.appendChild(b);
  }
  $("#copyDlg").showModal();
}
$("#copyCancel").onclick = () => $("#copyDlg").close();

function renameSheet(s) {
  ask("Rename sheet", s.name, "", (v) => mutate(() => (s.name = v)));
}

// Columns only, never rows. A ref column keeps pointing at the sheet it already pointed at:
// the link still means "a character", and re-aiming it at the empty copy would break it.
function dupSheet(s) {
  ask("Duplicate sheet", `${s.name} copy`, "same columns, no rows", (v) => {
    const id = uid();
    const columns = s.columns.map((c) => {
      // Fresh column ids: a column id is the key a cell lives under inside a row.
      const copy = { ...c, id: uid() };
      if (c.options) copy.options = [...c.options];
      return copy;
    });
    mutate(() => DB.sheets.push({ id, name: v, columns, rows: [] }));
    sheetId = id;
    sel = null;
    sort = null;
    q = "";
    render();
  });
}

function delSheet(s) {
  if (DB.sheets.length < 2) {
    alert("The last sheet stays.");
    return;
  }
  if (!confirm(`Delete the sheet “${s.name}” and its ${s.rows.length} rows?`)) return;
  mutate(() => (DB.sheets = DB.sheets.filter((x) => x !== s)));
  sheetId = DB.sheets[0].id;
  render();
}

/* ---- column editor ---- */
const COLTYPES = [
  ["text", "text"],
  ["ref", "link"],
  ["select", "select"],
  ["number", "number"],
  ["check", "check"],
];

function openCol(c) {
  colDraft = {
    editing: c,
    name: c ? c.name : "",
    type: c ? c.type : "text",
    opts: c && c.options ? c.options.join(", ") : "",
    ref: c && c.ref ? c.ref : DB.sheets[0].id,
  };
  $("#colTitle").textContent = c ? "Edit column" : "New column";
  $("#colName").value = colDraft.name;
  $("#colOpts").value = colDraft.opts;
  $("#colDel").style.display = c ? "" : "none";

  const refSel = clear($("#colRef"));
  for (const s of DB.sheets) refSel.appendChild(new Option(s.name, s.id));
  refSel.value = colDraft.ref;

  drawColTypes();
  $("#colDlg").showModal();
  $("#colName").focus();
}

function drawColTypes() {
  const box = clear($("#colTypes"));
  for (const [id, label] of COLTYPES) {
    const b = el("button", colDraft.type === id ? "on" : "", label);
    b.type = "button";
    b.onclick = () => {
      colDraft.type = id;
      drawColTypes();
    };
    box.appendChild(b);
  }
  $("#colOptWrap").style.display = colDraft.type === "select" ? "" : "none";
  $("#colRefWrap").style.display = colDraft.type === "ref" ? "" : "none";
}

$("#colCancel").onclick = () => $("#colDlg").close();
$("#colSave").onclick = () => {
  const name = $("#colName").value.trim();
  if (!name) {
    $("#colName").focus();
    return;
  }
  const s = sheet();
  const type = colDraft.type;
  const options =
    type === "select"
      ? $("#colOpts")
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : undefined;
  const ref = type === "ref" ? $("#colRef").value : undefined;
  mutate(() => {
    if (colDraft.editing) Object.assign(colDraft.editing, { name, type, options, ref });
    else s.columns.push({ id: uid(), name, type, options, ref, w: 150 });
  });
  $("#colDlg").close();
};
$("#colDel").onclick = () => {
  const c = colDraft.editing;
  if (!c) return;
  if (!confirm(`Delete column “${c.name}” and its data?`)) return;
  const s = sheet();
  mutate(() => {
    s.columns = s.columns.filter((x) => x !== c);
    for (const r of s.rows) delete r[c.id];
  });
  $("#colDlg").close();
};

/* ---- prompt ---- */
function ask(title, value, hint, done) {
  promptDone = done;
  $("#promptTitle").textContent = title;
  $("#promptVal").value = value || "";
  $("#promptHint").textContent = hint || "";
  $("#promptDlg").showModal();
  $("#promptVal").select();
}
const okPrompt = () => {
  const v = $("#promptVal").value.trim();
  $("#promptDlg").close();
  if (v && promptDone) promptDone(v);
  promptDone = null;
};
$("#promptOk").onclick = okPrompt;
$("#promptCancel").onclick = () => $("#promptDlg").close();
$("#promptVal").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    okPrompt();
  }
};

/* ================= projects ================= */
async function loadProjects() {
  try {
    REG = await (await fetch("/api/projects")).json();
  } catch {
    REG = { activeId: null, projects: [] };
  }
}

async function loadData() {
  DB = await (await fetch("/api/data")).json();
  if (!DB.sheets.some((s) => s.id === sheetId)) sheetId = DB.sheets[0].id;
}

async function switchProject(id) {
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
async function removeProject(p) {
  const gone = p.missing
    ? `Remove “${p.name}” from the list?\n\nIts board file is already missing.`
    : `Remove “${p.name}” from the list?\n\nThe board file stays where it is:\n${p.path}\n\nYou can add it back any time by picking that folder again.`;
  if (!confirm(gone)) return;

  const res = await fetch("/api/projects", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: p.id }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(`Could not remove that project:\n${body.error || res.status}`);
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

const setNote = (text, bad) => {
  const n = $("#pickNote");
  n.textContent = text || "";
  n.className = bad ? "bad" : "";
};

async function browseTo(dir) {
  const url = dir ? `/api/browse?dir=${encodeURIComponent(dir)}` : "/api/browse";
  let data;
  try {
    const res = await fetch(url);
    data = await res.json();
    if (!res.ok) throw new Error(data.error || String(res.status));
  } catch (err) {
    setNote(err.message || "cannot read that folder", true);
    return;
  }
  setNote("");
  pickPath = data.path;
  $("#pickPath").value = data.path;
  $("#pickUp").disabled = !data.parent;
  $("#pickUp").onclick = () => browseTo(data.parent);

  const roots = clear($("#pickRoots"));
  for (const r of data.roots || []) {
    const b = el("button", null, r.name);
    b.type = "button";
    b.title = r.path;
    b.onclick = () => browseTo(r.path);
    roots.appendChild(b);
  }

  const list = clear($("#pickList"));
  if (!data.dirs.length) {
    list.appendChild(el("div", "none", "no sub-folders here"));
    return;
  }
  for (const d of data.dirs) {
    const b = el("button");
    b.type = "button";
    b.appendChild(el("span", "ico", "▸"));
    b.appendChild(el("span", "nm", d.name));
    if (d.hasBoard) b.appendChild(el("span", "board", "board"));
    b.onclick = () => browseTo(d.path);
    list.appendChild(b);
  }
}

function newProject() {
  setNote("");
  $("#pickDlg").showModal();
  void browseTo(""); // starts in the folder of the project you already have open
}

$("#pickCancel").onclick = () => $("#pickDlg").close();
$("#pickPath").onkeydown = (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  void browseTo($("#pickPath").value.trim());
};
$("#pickOk").onclick = async () => {
  const dir = $("#pickPath").value.trim() || pickPath;
  if (!dir) return;
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setNote(body.error || `could not use that folder (${res.status})`, true);
    return;
  }
  $("#pickDlg").close();
  await switchProject(body.id); // an existing board is opened, never overwritten
};

/* ================= command palette ================= */
function palItems() {
  const typed = $("#palQ").value.trim();
  const query = typed.toLowerCase();
  const s = sheet();
  const c = caps();
  const cmds = [
    { icon: "+", label: "New row", hint: "enter", run: addRow },
    { icon: "▤", label: "New column", hint: "", run: () => openCol(null) },
    { icon: "⊞", label: "New sheet", hint: "", run: addSheet },
    { icon: "✎", label: "Rename sheet", hint: "", run: () => renameSheet(s) },
    { icon: "⧉", label: "Duplicate sheet", hint: "columns", run: () => dupSheet(s) },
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
  for (const other of DB.sheets) {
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
    const hits = [];
    for (const r of s.rows) {
      const text = s.columns
        .map((col) => r[col.id])
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLowerCase();
      if (!text.includes(query)) continue;
      hits.push({
        icon: "·",
        label: String(r[pt.id] || "row"),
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

function drawPalette() {
  const items = palItems();
  if (palIndex >= items.length) palIndex = 0;
  const box = clear($("#palList"));
  if (!items.length) {
    box.appendChild(el("div", "none", "no matches"));
    return;
  }
  items.forEach((it, i) => {
    const b = el("button", i === palIndex ? "on" : "");
    b.appendChild(el("span", "icon", it.icon));
    b.appendChild(el("span", "lbl", it.label));
    b.appendChild(el("span", "hint", it.hint));
    b.onclick = () => {
      $("#palDlg").close();
      it.run();
    };
    box.appendChild(b);
  });
}

function openPalette() {
  palIndex = 0;
  $("#palQ").value = "";
  drawPalette();
  $("#palDlg").showModal();
  $("#palQ").focus();
}
$("#palQ").oninput = () => {
  palIndex = 0;
  drawPalette();
};
$("#palQ").onkeydown = (e) => {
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
    $("#palDlg").close();
    it.run();
  }
};

/* ================= chrome ================= */
function toggleTheme() {
  document.documentElement.dataset.theme = DARK ? "light" : "dark";
  render(); // re-reads --dark, then repaints every hue-derived colour for the new theme
}
$("#theme").onclick = toggleTheme;
$("#search").onclick = openPalette;
$("#overview").onclick = async () => {
  dash = !dash;
  if (dash) await loadProjects();
  render();
};

addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if ($("#palDlg").open) $("#palDlg").close();
    else openPalette();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    if (typing) return; // let the field handle its own undo
    e.preventDefault();
    undo();
  }
});

/* ================= boot ================= */
(async () => {
  await Promise.all([loadData(), loadProjects()]);
  render();
})();
