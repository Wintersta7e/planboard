import type { Column, Row, Sheet } from "../types.js";

type Cell = Row[string];

/**
A row whose name was changed: `from` is the name it had.
*/
interface Rename {
  readonly sheet: Sheet;
  readonly col: Column;
  readonly row: Row;
  readonly from: Cell;
}

interface SheetLinks {
  readonly count: number;
  readonly other: Sheet;
}

/**
The column a sheet's rows are named by. A sheet whose columns were all deleted has none.
*/
const primaryText = (sheet: Sheet): Column | undefined =>
  sheet.columns.find((column) => column.type === "text" || column.type === "ref") ??
  sheet.columns[0];

/**
A link stores its target's name as text, but a sheet named by a number column holds numbers, so a
link and the name it points at are always compared as text.
*/
const linkText = (value: Cell): string => String(value ?? "");

/**
How many cells link to the rows of this name, for each ref column that has any.
*/
const linksTo = (sheets: readonly Sheet[], sheet: Sheet, value: Cell): SheetLinks[] => {
  const name = linkText(value);
  if (name === "") return [];
  return sheets
    .flatMap((other) =>
      other.columns
        .filter((column) => column.type === "ref" && column.ref === sheet.id)
        .map((column) => ({
          count: other.rows.filter((row) => linkText(row[column.id]) === name).length,
          other,
        })),
    )
    .filter(({ count }) => count > 0);
};

const isNamedElsewhere = ({ sheet, col, row }: Rename, name: Cell): boolean =>
  sheet.rows.some((other) => other !== row && linkText(other[col.id]) === linkText(name));

// Moves the links to one sheet over to the new name, and answers with the sheets whose own rows are
// named by such a link and so have a new name now too.
const renameLinksTo = (sheets: readonly Sheet[], { sheet, from }: Rename, to: Cell): Sheet[] =>
  sheets.filter((other) => {
    const moved = other.columns
      .filter((column) => column.type === "ref" && column.ref === sheet.id)
      .filter((column) => {
        const linked = other.rows.filter((row) => linkText(row[column.id]) === linkText(from));
        for (const row of linked) row[column.id] = linkText(to);
        return linked.length > 0;
      });
    return moved.some((column) => column === primaryText(other));
  });

// Rename in place: every ref cell pointing at the sheet that held the old text now holds the
// new one. Links match by text, so without this a rename would silently strand its referrers.
// A sheet can be named by such a link itself; its rows are then renamed too, and so on.
const renameReferences = (sheets: readonly Sheet[], rename: Rename, to: Cell): void => {
  const seen = new Set<Sheet>();
  let renamed = [rename.sheet];
  while (renamed.length > 0) {
    for (const sheet of renamed) seen.add(sheet);
    renamed = renamed
      .flatMap((sheet) => renameLinksTo(sheets, { ...rename, sheet }, to))
      .filter((sheet) => !seen.has(sheet));
  }
};

/**
Carries a finished rename to the links of the row. While another row still has the old name its
links may mean that row, so they are left; the answer is how many.
*/
const settleRename = (sheets: readonly Sheet[], rename: Rename): number => {
  const { sheet, col, row, from } = rename;
  const to = row[col.id];
  if ([linkText(from), ""].includes(linkText(to)) || linkText(from) === "") return 0;
  if (isNamedElsewhere(rename, from)) {
    return linksTo(sheets, sheet, from).reduce((total, { count }) => total + count, 0);
  }

  renameReferences(sheets, rename, to);
  return 0;
};

export { isNamedElsewhere, linksTo, linkText, primaryText, settleRename };
export type { Cell, Rename };
