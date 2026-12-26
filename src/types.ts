type CellType = "text" | "select" | "number" | "check" | "ref";

interface Column {
  id: string;
  name: string;
  type: CellType;
  // The column editor clears these by setting them to undefined; a save then omits the key.
  options?: readonly string[] | undefined;
  ref?: string | undefined;
  w?: number;
}

interface Row {
  [columnId: string]: boolean | number | string | null | undefined;
  id: string;
  parentId?: string;
  collapsed?: boolean;
}

interface Sheet {
  id: string;
  name: string;
  columns: Column[];
  rows: Row[];
}

interface PlanboardFile {
  version: 1;
  project: string;
  sheets: Sheet[];
}

// The shapes below cross the HTTP seam: the server builds its replies from them and the browser
// reads them, so neither side spells a shape out on its own.

interface ProjectEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

interface ProjectSummary {
  /**
  The file is there but holds no board: it will not parse, or has no sheets array.
  */
  readonly invalid: boolean;
  readonly items: number;
  readonly missing: boolean;
  /**
  Rows in the state "needs you".
  */
  readonly needsYou: number;
  /**
  Rows that can be done and are not.
  */
  readonly open: number;
  readonly sheets: number;
}

interface ProjectOverview extends ProjectEntry, ProjectSummary {}

interface ProjectListResponse {
  readonly activeId: string;
  readonly projects: readonly ProjectOverview[];
}

interface ProjectCreateResponse extends ProjectEntry {
  readonly created: boolean;
}

interface BrowseRoot {
  readonly name: string;
  readonly path: string;
}

interface BrowseDirectory {
  readonly hasBoard: boolean;
  readonly name: string;
  readonly path: string;
}

interface BrowseResponse {
  readonly dirs: readonly BrowseDirectory[];
  readonly parent: string | null;
  readonly path: string;
  readonly roots: readonly BrowseRoot[];
  readonly sep: string;
}

interface ErrorResponse {
  readonly error: string;
}

export type {
  BrowseDirectory,
  BrowseResponse,
  BrowseRoot,
  CellType,
  Column,
  ErrorResponse,
  PlanboardFile,
  ProjectCreateResponse,
  ProjectEntry,
  ProjectListResponse,
  ProjectOverview,
  ProjectSummary,
  Row,
  Sheet,
};
