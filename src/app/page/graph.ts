import { isDone } from "../states.js";
import type { Row } from "../../types.js";
import { BLOCKED, paint, swatch } from "./colours.js";
import { actionButton, blankView, element } from "./dom.js";
import type { Caps } from "./model.js";
import { isSet, needle, textOr, visible } from "./model.js";
import { jumpTo } from "./navigate.js";
import { present } from "./state.js";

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
  readonly row: Row;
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
    if (from && to && blocker !== row) edges.push({ blocker, from, row, to });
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
  node.style.borderLeftColor = swatch(st).mark;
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
    // The first of two rows with one name, as everywhere else
    if (title && !byName.has(title)) byName.set(title, row);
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
  // Without a state column neither row can be done, so the edge counts as blocked.
  const isBlocked = ({ blocker, row }: Edge): boolean =>
    !sc || !(isDone(blocker[sc.id]) || isDone(row[sc.id]));
  svg.append(...edges.map((edge) => edgePath(edge, isBlocked(edge))));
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

export { renderGraph };
