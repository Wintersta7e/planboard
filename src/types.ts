export type CellType = "text" | "select" | "number" | "check" | "ref";

export interface Column {
  id: string;
  name: string;
  type: CellType;
  // The column editor clears these by setting them to undefined; a save then omits the key.
  options?: string[] | undefined;
  ref?: string | undefined;
  w?: number;
}

export interface Row {
  id: string;
  parentId?: string;
  collapsed?: boolean;
  [columnId: string]: boolean | number | string | null | undefined;
}

export interface Sheet {
  id: string;
  name: string;
  columns: Column[];
  rows: Row[];
}

export interface GameplanFile {
  version: 1;
  project: string;
  sheets: Sheet[];
}

// The shapes below cross the HTTP seam: the server builds its replies from them and the browser
// reads them, so neither side spells a shape out on its own.

export interface ProjectEntry {
  id: string;
  name: string;
  path: string;
}

export interface ProjectSummary {
  /**
  The file is there but holds no board: it will not parse, or has no sheets array.
  */
  invalid: boolean;
  items: number;
  missing: boolean;
  sheets: number;
}

export interface ProjectOverview extends ProjectEntry, ProjectSummary {}

export interface ProjectListResponse {
  activeId: string;
  projects: ProjectOverview[];
}

export interface ProjectCreateResponse extends ProjectEntry {
  created: boolean;
}

export interface BrowseRoot {
  name: string;
  path: string;
}

export interface BrowseDirectory {
  hasBoard: boolean;
  name: string;
  path: string;
}

export interface BrowseResponse {
  dirs: BrowseDirectory[];
  parent: string | null;
  path: string;
  roots: BrowseRoot[];
  sep: string;
}

export interface ErrorResponse {
  error: string;
}
