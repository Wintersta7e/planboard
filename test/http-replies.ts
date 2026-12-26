import type {
  BrowseDirectory,
  BrowseResponse,
  BrowseRoot,
  ProjectCreateResponse,
  ProjectListResponse,
  ProjectOverview,
} from "../src/types.js";
import { checked, isBoolean, isNumber, isString, listOf, shapeOf } from "./shapes.js";

const isBrowseReply = shapeOf<BrowseResponse>({
  dirs: listOf(shapeOf<BrowseDirectory>({ hasBoard: isBoolean, name: isString, path: isString })),
  parent: (value) => value === null || isString(value),
  path: isString,
  roots: listOf(shapeOf<BrowseRoot>({ name: isString, path: isString })),
  sep: isString,
});

const isProjectOverview = shapeOf<ProjectOverview>({
  id: isString,
  invalid: isBoolean,
  items: isNumber,
  missing: isBoolean,
  name: isString,
  needsYou: isNumber,
  open: isNumber,
  path: isString,
  sheets: isNumber,
});

const isProjectList = shapeOf<ProjectListResponse>({
  activeId: isString,
  projects: listOf(isProjectOverview),
});

const isCreatedProject = shapeOf<ProjectCreateResponse>({
  created: isBoolean,
  id: isString,
  name: isString,
  path: isString,
});

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const fetchText = async (url: string): Promise<string> => {
  const response = await fetch(url);
  return response.text();
};

const fetchJson = async (url: string): Promise<unknown> => parseJson(await fetchText(url));

const readFolder = async (response: Response): Promise<BrowseResponse> =>
  checked(await response.json(), isBrowseReply, "a folder listing");

const readProjects = async (response: Response): Promise<ProjectListResponse> =>
  checked(await response.json(), isProjectList, "a project list");

const readCreated = async (response: Response): Promise<ProjectCreateResponse> =>
  checked(await response.json(), isCreatedProject, "a created project");

const fetchProjects = async (url: string): Promise<ProjectListResponse> =>
  readProjects(await fetch(`${url}/api/projects`));

export { fetchJson, fetchProjects, parseJson, readCreated, readFolder, readProjects };
