interface TreeRow {
  readonly id: string;
  readonly collapsed?: boolean;
  readonly parentId?: string;
}

interface VisibleTreeRow<T extends TreeRow> {
  childCount: number;
  depth: number;
  matched: boolean;
  row: T;
}

interface FlattenTreeRowsOptions<T extends TreeRow> {
  readonly filtering: boolean;
  readonly matches: readonly T[];
  readonly rows: readonly T[];
  readonly sortRows: (rows: readonly T[]) => readonly T[];
}

interface RowRelations<T extends TreeRow> {
  byId: Map<string, T>;
  // An id outside the sheet (a stale selection root) has no children.
  childrenOf: (id: string) => T[];
}

const rowRelations = <T extends TreeRow>(rows: readonly T[]): RowRelations<T> => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map(rows.map((row) => [row.id, [] as T[]]));

  for (const row of rows) {
    if (typeof row.parentId !== "string" || row.parentId === row.id || !byId.has(row.parentId)) {
      continue;
    }
    children.get(row.parentId)?.push(row);
  }

  return { byId, childrenOf: (id) => children.get(id) ?? [] };
};

/**
Includes the roots themselves and tolerates malformed cycles.
*/
const collectRowFamilyIds = (
  rows: readonly TreeRow[],
  rootIds: Readonly<Iterable<string>>,
): Set<string> => {
  const { childrenOf } = rowRelations(rows);
  const family = new Set(rootIds);
  const pending = [...family];

  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const child of childrenOf(id)) {
      if (family.has(child.id)) continue;
      family.add(child.id);
      pending.push(child.id);
    }
  }

  return family;
};

// Adds every ancestor of each match, stopping at a cycle.
const includeAncestors = <T extends TreeRow>(
  matches: readonly T[],
  byId: ReadonlyMap<string, T>,
  included: Set<T>,
): void => {
  for (const match of matches) {
    const seen = new Set([match.id]);
    let parent = typeof match.parentId === "string" ? byId.get(match.parentId) : undefined;
    while (parent !== undefined && !seen.has(parent.id)) {
      included.add(parent);
      seen.add(parent.id);
      parent = typeof parent.parentId === "string" ? byId.get(parent.parentId) : undefined;
    }
  }
};

/**
Flattens parent/child rows for display without recursion. Filtering keeps matching rows plus
their ancestors, while sorting remains local to siblings so a child never leaves its parent.
*/
const flattenTreeRows = <T extends TreeRow>({
  filtering,
  matches,
  rows,
  sortRows,
}: FlattenTreeRowsOptions<T>): VisibleTreeRow<T>[] => {
  const matchSet = new Set(matches);
  const included = new Set(matches);
  const { byId, childrenOf } = rowRelations(rows);

  if (filtering) includeAncestors(matches, byId, included);

  const result: VisibleTreeRow<T>[] = [];
  const seen = new Set<string>();
  // Marks the entire hidden branch so the corrupt-cycle fallback cannot revive it as roots.
  const hideBranch = (children: readonly T[]): void => {
    const hidden = [...children];
    for (let child = hidden.pop(); child !== undefined; child = hidden.pop()) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      hidden.push(...childrenOf(child.id));
    }
  };

  const visit = (root: T): void => {
    const pending = [{ depth: 0, row: root }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { row } = next;
      if (seen.has(row.id) || !included.has(row)) continue;
      seen.add(row.id);

      const direct = childrenOf(row.id);
      result.push({
        childCount: direct.length,
        depth: next.depth,
        matched: matchSet.has(row),
        row,
      });

      if (!filtering && row.collapsed === true) {
        hideBranch(direct);
      } else {
        const ordered = sortRows(direct.filter((child) => included.has(child)));
        for (const child of ordered.toReversed()) {
          pending.push({ depth: next.depth + 1, row: child });
        }
      }
    }
  };

  const roots = rows.filter((row) => {
    if (!included.has(row)) return false;
    const parent = typeof row.parentId === "string" ? byId.get(row.parentId) : undefined;
    return parent === undefined || parent === row || !included.has(parent);
  });
  for (const row of sortRows(roots)) visit(row);

  // Cycles have no natural root. Render their rows once instead of losing data.
  const orphans = sortRows(rows.filter((item) => included.has(item) && !seen.has(item.id)));
  for (const row of orphans) visit(row);

  return result;
};

export { collectRowFamilyIds, flattenTreeRows };
export type { VisibleTreeRow };
/**
@internal Exported for the unit tests; the shipped entry reaches them through this module.
*/
export type { TreeRow };
