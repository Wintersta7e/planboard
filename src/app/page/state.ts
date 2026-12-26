import type { Rename } from "../links.js";
import type { CellType, Column, PlanboardFile, ProjectListResponse, Sheet } from "../../types.js";

type ViewId = "table" | "board" | "day" | "cast" | "graph";
// The overview starts from an empty list, before the server has named the open project.
type Registry = Omit<ProjectListResponse, "activeId"> & { activeId: string | undefined };
// Row ids come from the file, so one can be an inherited name such as `constructor` or
// `__proto__`; a Set or Map holds any string as itself, where a plain object key would not.
type Selection = ReadonlySet<string>;

interface SortState {
  readonly col: string;
  readonly dir: 1 | -1;
}

interface ColDraft {
  readonly editing: Column | undefined;
  readonly name: string;
  readonly type: CellType;
  readonly opts: string;
  readonly ref: string;
}

// Everything the page changes as it runs lives on this one object, so a function updates a field
// instead of rebinding a module variable.
interface AppState {
  // The whole planboard.json
  board: PlanboardFile | undefined;
  // Why the server would not serve the board; DB is then unset
  loadError: string | undefined;
  // Project registry
  registry: Registry;
  sheetId: string | undefined;
  view: ViewId;
  query: string;
  sort: SortState | undefined;
  selection: Selection | undefined;
  // The row a shift-click selects from
  selAnchor: string | undefined;
  dash: boolean;
  dragId: string | undefined;
  // The board shows every done card, not only the last few
  allDone: boolean;
  // The row whose card is open beside the board
  openRow: string | undefined;
  colDraft: ColDraft | undefined;
  promptDone: ((value: string) => void) | undefined;
  // The latest question; the next one waits for its answer -- see inTurn
  asking: Promise<unknown>;
  // When a tab was last clicked -- see renderTabs
  tabClickAt: number;
  palIndex: number;
  // Which project, sheet and view the main area shows -- see renderMain
  surface: string | undefined;
  // Read back from the stylesheet -- see readTheme
  isDark: boolean;
  saveTimer: number | undefined;
  // An edit has not reached the server yet
  dirty: boolean;
  // How many edits were made -- see put
  edits: number;
  // The last save did not reach the file, so it is due again -- see refresh
  hasFailed: boolean;
  // A rename whose links do not follow yet -- see hasCarriedRename
  rename: Rename | undefined;
  // The revision of the board file this page last read or wrote
  etag: string | undefined;
  // The project that board file belongs to -- see refresh
  boardOf: string;
  // Its entry in REG; another tab can have the server on another
  // The latest board asked for -- see loadData
  loads: number;
  // The latest project switch; the next one waits for it
  switching: Promise<void>;
  // The rows changed on disk that the user has not looked at -- see noteNews
  readonly news: Map<string, "changed" | "new">;
  // A look for a newer board is on its way
  refreshing: boolean;
  // A mouse button or finger is down -- see renderSoon
  isPressed: boolean;
  // A redraw waits for its release
  isRedrawDue: boolean;
  // The board file changed elsewhere, so this page no longer saves
  stale: boolean;
  // The latest save; the next one waits for it -- see flush
  saving: Promise<void>;
  // The folder the picker shows -- see browseTo
  pickPath: string;
  // The folder above it, "" at a root
  pickParent: string;
  // The latest listing asked for -- see browseTo
  pickRequest: number;
}
const state: AppState = {
  allDone: false,
  asking: Promise.resolve(),
  board: undefined,
  boardOf: "",
  colDraft: undefined,
  dash: false,
  dirty: false,
  dragId: undefined,
  edits: 0,
  etag: undefined,
  hasFailed: false,
  isDark: true,
  isPressed: false,
  isRedrawDue: false,
  loadError: undefined,
  loads: 0,
  news: new Map(),
  openRow: undefined,
  palIndex: 0,
  pickParent: "",
  pickPath: "",
  pickRequest: 0,
  promptDone: undefined,
  query: "",
  refreshing: false,
  registry: { activeId: undefined, projects: [] },
  rename: undefined,
  saveTimer: undefined,
  saving: Promise.resolve(),
  selAnchor: undefined,
  selection: undefined,
  sheetId: undefined,
  sort: undefined,
  stale: false,
  surface: undefined,
  switching: Promise.resolve(),
  tabClickAt: 0,
  view: "table",
};
const undoStack: string[] = [];

// Reads a value that is only ever missing in a broken state. It throws there, as reading a
// property of null or undefined does, instead of carrying on with something else.
const present = <T>(value: T): NonNullable<T> => {
  const found = value ?? undefined;
  if (found === undefined) throw new TypeError("expected a value");
  return found;
};
// The board is loaded before anything renders; every reader goes through here.
const loadedBoard = (): PlanboardFile => present(state.board);
const isSelected = (rowId: string): boolean => state.selection?.has(rowId) === true;
// An empty selection is stored as none, so every reader asks one question.
const storeSel = (next: Selection): void => {
  state.selection = next.size > 0 ? next : undefined;
};

const currentSheet = (): Sheet =>
  present(
    loadedBoard().sheets.find((sheet) => sheet.id === state.sheetId) ?? loadedBoard().sheets[0],
  );

export { currentSheet, isSelected, loadedBoard, present, state, storeSel, undoStack };
export type { ColDraft, Selection, ViewId };
