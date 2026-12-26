import type { PlanboardFile, Row, Sheet } from "../../types.js";
import { state } from "./state.js";

// What another tab, a command or an editor did to a card, until the user has looked at it.
type News = "changed" | "new";

const keyOf = (sheet: Sheet, row: Row): string => JSON.stringify([sheet.id, row.id]);

const newsOf = (sheet: Sheet, row: Row): News | undefined => state.news.get(keyOf(sheet, row));

const markSeen = (sheet: Sheet, row: Row): void => {
  state.news.delete(keyOf(sheet, row));
};

// What a row holds, however a program ordered its fields. Folding it away in the table is no change.
const textOf = (row: Row): string => {
  const fields = Object.entries(row).filter(([key]) => key !== "collapsed");
  return JSON.stringify(fields.toSorted(([one], [other]) => one.localeCompare(other)));
};

const textsOf = ({ sheets }: PlanboardFile): Map<string, string> =>
  new Map(sheets.flatMap((sheet) => sheet.rows.map((row) => [keyOf(sheet, row), textOf(row)])));

/**
Notes which rows of the board that comes in are new or not as they were. What was noted before and
not looked at yet stays.
*/
function noteNews(before: PlanboardFile, after: PlanboardFile): void {
  const old = textsOf(before);
  for (const [key, row] of textsOf(after)) {
    // A row that is new and changes again before anybody looked is still new.
    const news = old.has(key) ? (state.news.get(key) ?? "changed") : "new";
    if (old.get(key) !== row) state.news.set(key, news);
  }
}

export { markSeen, newsOf, noteNews };
