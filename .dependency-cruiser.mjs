/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    {
      comment: "A cycle makes load order matter and the modules impossible to read alone.",
      from: {},
      name: "no-circular",
      severity: "error",
      to: { circular: true },
    },
    {
      comment: "A module nothing imports and that imports nothing is dead or misplaced.",
      // Tool configs are read by their tool, never imported.
      from: { orphan: true, pathNot: [String.raw`(^|/)[^/]+[.]config[.](?:js|mjs|ts)$`] },
      name: "no-orphans",
      severity: "error",
      to: {},
    },
    {
      comment: "An import that resolves to nothing fails at run time.",
      from: {},
      name: "not-to-unresolvable",
      severity: "error",
      // The launcher's one import is the compiled server, which exists only after a build; the
      // check runs before the build and must give the same answer either way.
      to: { couldNotResolve: true, pathNot: [String.raw`^[.][.]/dist/cli[.]js$`] },
    },
    {
      comment: "A package not listed in package.json works here by accident and nowhere else.",
      from: {},
      name: "no-non-package-json",
      severity: "error",
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      comment: "The shipped tool has no runtime dependencies, so it must not reach a dev one.",
      from: { path: "^(?:bin|src)/" },
      name: "not-to-dev-dep",
      severity: "error",
      to: { dependencyTypes: ["npm-dev"] },
    },
    {
      comment: "The browser app sees only its own modules and the shared data shapes.",
      from: { path: "^src/app/" },
      name: "app-stays-in-the-browser",
      severity: "error",
      to: { pathNot: ["^src/app/", String.raw`^src/types[.]ts$`] },
    },
    {
      comment:
        "The modules both worlds load use neither DOM nor Node, so they import only each other.",
      from: { path: String.raw`^src/app/(?:ids|tree)[.]ts$` },
      name: "shared-modules-stay-pure",
      severity: "error",
      to: { pathNot: [String.raw`^src/app/(?:ids|tree)[.]ts$`, String.raw`^src/types[.]ts$`] },
    },
    {
      comment: "The server ships the browser app as a built page, never as a module.",
      from: { path: String.raw`^src/[^/]+[.]ts$` },
      name: "server-never-imports-the-app",
      severity: "error",
      to: { path: String.raw`^src/app/main[.]ts$` },
    },
  ],
  options: {
    // Build output is cruised from its sources, never followed as code of its own.
    doNotFollow: { path: ["^dist/", "node_modules"] },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};
