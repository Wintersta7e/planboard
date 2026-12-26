import { describe, expect, it } from "vitest";

import { collectRowFamilyIds, flattenTreeRows } from "../src/app/tree.js";
import type { TreeRow } from "../src/app/tree.js";

interface NamedRow extends TreeRow {
  name: string;
  order: number;
}

const row = (
  id: string,
  order: number,
  options: { readonly collapsed?: boolean; readonly parentId?: string } = {},
): NamedRow => {
  const name = id;
  return { id, name, order, ...options };
};

type Rows = readonly Readonly<NamedRow>[];

const inOrder = (rows: Rows): NamedRow[] => [...rows];

// Unfiltered, the app passes every row as a match.
const showAll = (
  rows: Rows,
  sortRows: (siblings: Rows) => NamedRow[] = inOrder,
): ReturnType<typeof flattenTreeRows<NamedRow>> => {
  const matches = rows;
  return flattenTreeRows<NamedRow>({ filtering: false, matches, rows, sortRows });
};

describe(flattenTreeRows, () => {
  it("keeps sorted siblings attached to their parents", () => {
    expect.hasAssertions();

    const rows = [
      row("root-a", 2),
      row("child-2", 2, { parentId: "root-a" }),
      row("grandchild", 0, { parentId: "child-2" }),
      row("child-1", 1, { parentId: "root-a" }),
      row("root-b", 1),
    ];

    const visible = showAll(rows, (siblings) =>
      siblings.toSorted((left, right) => left.order - right.order),
    );

    expect(visible.map(({ row: item }) => item.id)).toStrictEqual([
      "root-b",
      "root-a",
      "child-1",
      "child-2",
      "grandchild",
    ]);
    expect(visible.map(({ depth }) => depth)).toStrictEqual([0, 0, 1, 1, 2]);
    expect(visible.map(({ childCount }) => childCount)).toStrictEqual([0, 2, 0, 1, 0]);
    expect(visible.every(({ matched }) => matched)).toBe(true);
  });

  it("reveals a filtered descendant and carries collapsed ancestors as context", () => {
    expect.hasAssertions();

    const root = row("root", 0, { collapsed: true });
    const child = row("child", 0, { parentId: root.id });
    const leaf = row("leaf", 0, { parentId: child.id });

    const visible = flattenTreeRows({
      filtering: true,
      matches: [leaf],
      rows: [root, child, leaf],
      sortRows: inOrder,
    });

    expect(visible.map(({ row: item }) => item.id)).toStrictEqual(["root", "child", "leaf"]);
    expect(visible.map(({ depth }) => depth)).toStrictEqual([0, 1, 2]);
    expect(visible.map(({ matched }) => matched)).toStrictEqual([false, false, true]);
  });

  it("hides a collapsed branch without reviving its descendants as roots", () => {
    expect.hasAssertions();

    const root = row("root", 0, { collapsed: true });
    const child = row("child", 0, { parentId: root.id });
    const grandchild = row("grandchild", 0, { parentId: child.id });
    const sibling = row("sibling", 0);
    const rows = [root, child, grandchild, sibling];

    const visible = showAll(rows);

    expect(visible.map(({ row: item }) => item.id)).toStrictEqual(["root", "sibling"]);
    expect(visible[0]?.childCount).toBe(1);
  });

  it("renders orphaned, self-parented and cyclic rows exactly once", () => {
    expect.hasAssertions();

    const rows = [
      row("a", 0, { parentId: "c" }),
      row("b", 0, { parentId: "a" }),
      row("c", 0, { parentId: "b" }),
      row("orphan", 0, { parentId: "missing" }),
      row("self", 0, { parentId: "self" }),
    ];

    const visible = showAll(rows);
    const ids = visible.map(({ row: item }) => item.id);
    const distinct = new Set(ids);

    expect(ids).toStrictEqual(["orphan", "self", "a", "b", "c"]);
    expect(distinct.size).toBe(rows.length);
  });

  it("handles a deeply nested sheet without recursive stack growth", () => {
    expect.hasAssertions();

    const rows = Array.from({ length: 15_000 }, (_, index) =>
      row(
        `row-${String(index)}`,
        index,
        index === 0 ? {} : { parentId: `row-${String(index - 1)}` },
      ),
    );

    const visible = showAll(rows);

    expect(visible).toHaveLength(rows.length);
    expect(visible.at(-1)?.depth).toBe(rows.length - 1);
  });
});

describe(collectRowFamilyIds, () => {
  it("collects complete branches, preserves missing roots and terminates on cycles", () => {
    expect.hasAssertions();

    const rows = [
      row("root", 0),
      row("child", 0, { parentId: "root" }),
      row("grandchild", 0, { parentId: "child" }),
      row("other", 0),
      row("cycle-a", 0, { parentId: "cycle-b" }),
      row("cycle-b", 0, { parentId: "cycle-a" }),
    ];

    expect([...collectRowFamilyIds(rows, ["root"])]).toStrictEqual(["root", "child", "grandchild"]);
    expect([...collectRowFamilyIds(rows, ["cycle-a"])]).toStrictEqual(["cycle-a", "cycle-b"]);
    expect([...collectRowFamilyIds(rows, ["missing"])]).toStrictEqual(["missing"]);
  });
});
