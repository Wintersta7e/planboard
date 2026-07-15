export type CellType = "text" | "select" | "number" | "check" | "ref";

export interface Column {
  id: string;
  name: string;
  type: CellType;
  options?: string[];
  ref?: string;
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
