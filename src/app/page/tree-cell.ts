import type { Row, Sheet } from "../../types.js";
import { actionButton, element, setLabel } from "./dom.js";
import type { TreeRow } from "./model.js";
import { isCollapsed } from "./model.js";
import { toggleRow } from "./rows.js";

// How far a row's name stands in: the room for the toggle, and a step for each level above it.
const TREE_GUTTER = 18;
const TREE_STEP = 16;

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

export { treeCell };
