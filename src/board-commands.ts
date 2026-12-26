import { uid } from "./app/ids.js";
import { boardProblem, repairRowIds } from "./app/intake.js";
import { linkText, primaryText, settleRename } from "./app/links.js";
import type { Cell } from "./app/links.js";
import { collectRowFamilyIds, flattenTreeRows } from "./app/tree.js";
import { saveBoard } from "./backups.js";
import type { BoardOnDisk } from "./backups.js";
import { MissingBoardError, parseJsonText, readBoardText, StaleBoardError } from "./store.js";
import type { BoardRead } from "./store.js";
import type { CellType, Column, PlanboardFile, Row, Sheet } from "./types.js";

const HEX = 16;
const ESCAPE_DIGITS = 4;

const escapeControl = (control: string): string => {
  const digits = (control.codePointAt(0) ?? 0).toString(HEX).padStart(ESCAPE_DIGITS, "0");
  return String.raw`\u` + digits;
};

// A board can come from anywhere, and a terminal obeys the control characters it is sent. Only the
// line breaks of the report itself get through.
const escapeControls = (text: string): string =>
  text.replaceAll(/[\p{Cc}--\n]/gv, (control) => escapeControl(control));

/**
A command that cannot be carried out. The message says what would have worked, and is the whole
report; nothing was written.
*/
class CommandError extends Error {
  public override name = "CommandError";
}

const refusal = (message: string, options?: Readonly<ErrorOptions>): CommandError =>
  new CommandError(escapeControls(message.replaceAll("\n", String.raw`\n`)), options);

/**
What to do with the open board: the text to print. A command that changes the board edits it in
place, and may run again on a newer one.
*/
type Command = (board: PlanboardFile) => string;

interface CommandLine {
  readonly name: string;
  readonly words: readonly string[];
  /**
  The row a new one goes under.
  */
  readonly under?: string | undefined;
}

interface Target {
  readonly board: PlanboardFile;
  readonly sheet: Sheet;
}

// `Column=value`, or `Column!=value` for a filter that keeps the rest.
interface Assignment {
  readonly column: Column;
  readonly isNegated: boolean;
  readonly value: Cell;
}

const isSameWord = (value: Cell, word: string): boolean =>
  linkText(value).trim().toLowerCase() === word.trim().toLowerCase();

// Quoted when it would not stay on its line.
const showValue = (value: Cell): string => {
  const text = linkText(value);
  return /\p{Cc}/v.test(text) ? JSON.stringify(text) : text;
};

const listed = (names: readonly Cell[]): string => names.map((name) => showValue(name)).join(", ");

const sheetNamed = ({ sheets }: PlanboardFile, word: string): Sheet => {
  const found =
    sheets.find((sheet) => sheet.id === word) ??
    sheets.find((sheet) => isSameWord(sheet.name, word));
  if (found === undefined) {
    throw refusal(
      `no sheet "${word}"; the sheets are: ${listed(sheets.map((sheet) => sheet.name))}`,
    );
  }

  return found;
};

const columnNamed = ({ columns, name }: Sheet, word: string): Column => {
  const found =
    columns.find((column) => isSameWord(column.name, word)) ??
    columns.find((column) => column.id === word);
  if (found === undefined) {
    throw refusal(
      `no column "${word}" in ${name}; the columns are: ${listed(columns.map((column) => column.name))}`,
    );
  }

  return found;
};

const nameColumn = (sheet: Sheet): Column => {
  const column = primaryText(sheet);
  if (column === undefined) {
    throw refusal(`${sheet.name} has no columns`);
  }

  return column;
};

// A row by its id, or by its name while only one row has it.
const rowNamed = (sheet: Sheet, word: string): Row => {
  const { id } = nameColumn(sheet);
  const byId = sheet.rows.find((row) => row.id === word);
  const [first, ...others] =
    byId === undefined ? sheet.rows.filter((row) => isSameWord(row[id], word)) : [byId];
  if (first === undefined) {
    throw refusal(`no row "${word}" in ${sheet.name}; name it by its id or its full name`);
  }

  if (others.length > 0) {
    const ids = listed([first, ...others].map((row) => row.id));
    throw refusal(`more than one row in ${sheet.name} is called "${word}"; use an id: ${ids}`);
  }

  return first;
};

const CHECKS = new Map([
  ["false", false],
  ["no", false],
  ["true", true],
  ["yes", true],
]);

const refuse = ({ name }: Column, word: string, wanted: string): never => {
  throw refusal(`${name} cannot be "${word}"; it takes ${wanted}`);
};

// What each kind of cell holds for the text given, as the page would store it.
const CELL_READERS: Readonly<
  Record<CellType, (word: string, column: Column, board: PlanboardFile) => Cell>
> = {
  check: (word, column) =>
    CHECKS.get(word.trim().toLowerCase()) ?? refuse(column, word, "true or false"),
  number: (word, column) =>
    /^-?\d+(?:\.\d+)?$/v.test(word.trim()) ? Number(word) : refuse(column, word, "a number"),
  // Stored as the row's name, so an id given here ends up as the link the page understands.
  ref: (word, column, board) => {
    const target = board.sheets.find((sheet) => sheet.id === column.ref);
    if (target === undefined) throw refusal(`${column.name} has no sheet to link to`);
    return linkText(rowNamed(target, word)[nameColumn(target).id]);
  },
  select: (word, column) => {
    const options = column.options ?? [];
    return (
      options.find((option) => isSameWord(option, word)) ??
      refuse(column, word, `one of: ${listed(options)}`)
    );
  },
  text: (word) => word,
};

const readAssignment = ({ board, sheet }: Target, word: string): Assignment => {
  const at = word.indexOf("=");
  if (at < 1) {
    throw refusal(`"${word}" is not Column=value`);
  }

  const isNegated = word[at - 1] === "!";
  const column = columnNamed(sheet, word.slice(0, isNegated ? at - 1 : at));
  const text = word.slice(at + 1);
  // An empty value empties the cell.
  const value = text === "" ? undefined : CELL_READERS[column.type](text, column, board);
  return { column, isNegated, value };
};

const readChanges = (target: Target, words: readonly string[]): Assignment[] => {
  const changes = words.map((word) => readAssignment(target, word));
  if (changes.some(({ isNegated }) => isNegated)) {
    throw refusal("!= only filters a list");
  }

  const { id, name } = nameColumn(target.sheet);
  if (changes.some(({ column, value }) => column.id === id && linkText(value).trim() === "")) {
    throw refusal(`${name} names the row and cannot be empty`);
  }

  return changes;
};

const showName = (sheet: Sheet, row: Row): string =>
  `${showValue(row.id)}  ${showValue(row[nameColumn(sheet).id])}`;

// One row: its id and name, then every other cell that holds something, as it would be typed.
const showRow = (sheet: Sheet, row: Row, depth = 0): string => {
  const naming = nameColumn(sheet);
  const cells = sheet.columns
    .filter((column) => column !== naming && linkText(row[column.id]) !== "")
    .map((column) => `${showValue(column.name)}=${showValue(row[column.id])}`);
  const indent = "  ".repeat(depth);
  const head = `${indent}${showName(sheet, row)}\n`;
  return cells.length === 0 ? head : `${head}${indent}    ${cells.join("  ")}\n`;
};

const showColumn = ({ sheets }: PlanboardFile, column: Column): string => {
  const { name, ref, type } = column;
  const title = showValue(name);
  if (type === "select") {
    return `${title} (${(column.options ?? []).map((option) => showValue(option)).join(" | ")})`;
  }

  if (type !== "ref") return `${title} (${type})`;
  const target = sheets.find((sheet) => sheet.id === ref);
  return `${title} (a row of ${target === undefined ? "a sheet that is gone" : showValue(target.name)})`;
};

const isMatch = (row: Row, { column, isNegated, value }: Assignment): boolean => {
  const held = row[column.id] ?? (column.type === "check" ? false : undefined);
  return isSameWord(held, linkText(value)) !== isNegated;
};

const listSheets = ({ sheets }: PlanboardFile): string =>
  sheets
    .map(
      ({ id, name, rows }) =>
        `${showValue(id)}  ${showValue(name)}  rows: ${String(rows.length)}\n`,
    )
    .join("");

const listRows = (target: Target, words: readonly string[]): string => {
  const { board, sheet } = target;
  const filters = words.map((word) => readAssignment(target, word));
  const matches = sheet.rows.filter((row) => filters.every((filter) => isMatch(row, filter)));
  // Filtering shows the rows of a collapsed branch too, and what a match is nested under: those
  // get their name alone, so they cannot be taken for matches.
  const shown = flattenTreeRows({
    filtering: true,
    matches,
    rows: sheet.rows,
    sortRows: (rows) => rows,
  });
  const columns = sheet.columns.map((column) => showColumn(board, column)).join(", ");
  const rows = shown
    .map(({ depth, matched, row }) =>
      matched
        ? showRow(sheet, row, depth)
        : `${"  ".repeat(depth)}(under ${showName(sheet, row)})\n`,
    )
    .join("");
  return `columns: ${columns}\n${rows === "" ? "no rows\n" : rows}`;
};

const list =
  (words: readonly string[]): Command =>
  (board) => {
    const [name, ...filters] = words;
    return name === undefined
      ? listSheets(board)
      : listRows({ board, sheet: sheetNamed(board, name) }, filters);
  };

// Right after the parent and all that is nested under it, or at the end.
const placeRow = (sheet: Sheet, row: Row): void => {
  const family =
    row.parentId === undefined ? undefined : collectRowFamilyIds(sheet.rows, [row.parentId]);
  const after = sheet.rows.findLastIndex((other) => family?.has(other.id) ?? true);
  sheet.rows.splice(after + 1, 0, row);
};

const add =
  (words: readonly string[], under?: string): Command =>
  (board) => {
    const [name = "", ...rest] = words;
    const sheet = sheetNamed(board, name);
    const changes = readChanges({ board, sheet }, rest);
    const naming = nameColumn(sheet);
    if (changes.every(({ column }) => column !== naming)) {
      throw refusal(`a new row needs a name: "${naming.name}=..."`);
    }

    const row: Row = { id: uid() };
    if (under !== undefined) row.parentId = rowNamed(sheet, under).id;
    for (const { column, value } of changes) row[column.id] = value;
    placeRow(sheet, row);
    return showRow(sheet, row);
  };

const set =
  (words: readonly string[]): Command =>
  (board) => {
    const [name = "", word = "", ...rest] = words;
    const sheet = sheetNamed(board, name);
    const row = rowNamed(sheet, word);
    const changes = readChanges({ board, sheet }, rest);
    if (changes.length === 0) {
      throw refusal("nothing to set; give at least one Column=value");
    }

    const col = nameColumn(sheet);
    const from = row[col.id];
    for (const { column, value } of changes) row[column.id] = value;
    const left = settleRename(board.sheets, { col, from, row, sheet });
    const note = `links left at "${showValue(from)}", as another row has that name: ${String(left)}\n`;
    return left === 0 ? showRow(sheet, row) : `${showRow(sheet, row)}${note}`;
  };

function assertBoard(data: unknown): asserts data is PlanboardFile {
  const problem = boardProblem(data);
  if (problem !== undefined) throw refusal(`board file is not valid: ${problem}`);
}

const readText = async (filePath: string): Promise<BoardRead> => {
  try {
    return await readBoardText(filePath);
  } catch (error) {
    if (!(error instanceof MissingBoardError)) throw error;
    throw refusal(
      `no board at ${filePath}; name one with --file, or start planboard there to create it`,
      { cause: error },
    );
  }
};

const readBoard = async (filePath: string): Promise<{ board: PlanboardFile; etag: string }> => {
  const { etag, text } = await readText(filePath);
  const board = parseJsonText(text);
  assertBoard(board);
  repairRowIds(board);
  return { board, etag };
};

// Several commands may run at once, and each time one of them gets through, the others start over.
const MAX_TRIES = 20;

// A save by the open page in between is not written over: the command runs again on the newer board.
const change = async (
  target: BoardOnDisk,
  command: Command,
  triesLeft = MAX_TRIES,
): Promise<string> => {
  const { board, etag } = await readBoard(target.filePath);
  const report = command(board);
  try {
    await saveBoard(target, JSON.stringify(board), etag);
    return report;
  } catch (error) {
    if (!(error instanceof StaleBoardError) || triesLeft <= 1) throw error;
  }

  return change(target, command, triesLeft - 1);
};

const BOARD_COMMANDS: ReadonlySet<string> = new Set(["add", "list", "set"]);

const show = async (filePath: string, words: readonly string[]): Promise<string> => {
  const { board } = await readBoard(filePath);
  return list(words)(board);
};

/**
Runs one command on the board file and returns what to print. No server is needed, and one that is
running shows the change like any other edit of the file.
*/
const runBoardCommand = async (target: BoardOnDisk, line: CommandLine): Promise<string> => {
  const { name, under, words } = line;
  if (under !== undefined && name !== "add") {
    throw refusal("--under goes with add");
  }

  const command = name === "add" ? add(words, under) : set(words);
  const report =
    name === "list" ? await show(target.filePath, words) : await change(target, command);
  return escapeControls(report);
};

export { BOARD_COMMANDS, CommandError, runBoardCommand };
