import type {
  BrowseResponse,
  ErrorResponse,
  PlanboardFile,
  ProjectCreateResponse,
  ProjectListResponse,
} from "../../types.js";
import { state } from "./state.js";

/* ================= JSON boundary =================
   Every value parsed from JSON gets its type here and nowhere else. The server builds each reply
   from a shape in src/types.ts, and an undo snapshot is a board this page serialized itself, so
   the shape is trusted rather than re-checked: that it is an object at all is what is asked here.
   Only the board file, which anything can write, is
   checked first -- see readBoard. A failed request answers ErrorResponse instead, and
   a reply that is not JSON at all reads as {} where the caller asks for that: `error` is read only
   once `res.ok` has said the request failed. */
type Answer<T> = T & Partial<ErrorResponse>;

interface JsonShapes {
  board: PlanboardFile;
  browse: Answer<BrowseResponse>;
  created: Answer<ProjectCreateResponse>;
  failed: Partial<ErrorResponse>;
  projects: ProjectListResponse;
  removed: Answer<ProjectListResponse>;
}

const isReply = <K extends keyof JsonShapes>(_shape: K, json: unknown): json is JsonShapes[K] =>
  typeof json === "object" && json !== null;
const fromJson = <K extends keyof JsonShapes>(shape: K, json: unknown): JsonShapes[K] => {
  if (isReply(shape, json)) return json;
  throw new TypeError("expected a JSON object");
};
const NOT_FOUND = 404;
const JSON_HEADERS = { "Content-Type": "application/json" };

// A reply that is not JSON at all reads as {}, so the caller reports the status instead.
const replyJson = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const PROJECTS_URL = "/api/projects";

/* Tabs of one server can have different projects open. Each names its own in every request about a
   board, and in its address, so a reload stays with it. */
const PROJECT_HEADER = "Planboard-Project";

function ownHeaders(more: Readonly<Record<string, string>> = {}): Headers {
  const headers = new Headers(more);
  if (state.boardOf !== "") headers.set(PROJECT_HEADER, state.boardOf);
  return headers;
}

function keepProject(response: Response): void {
  const tag = response.headers.get(PROJECT_HEADER);
  if (tag === null) return;
  state.boardOf = tag;
  history.replaceState(undefined, "", `/?project=${tag}`);
}

export {
  JSON_HEADERS,
  NOT_FOUND,
  PROJECTS_URL,
  PROJECT_HEADER,
  fromJson,
  keepProject,
  ownHeaders,
  replyJson,
};
