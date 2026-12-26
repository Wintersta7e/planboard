/**
@type {import("dependency-cruiser").IConfiguration}
*/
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
      from: { orphan: true, pathNot: ["(^|/)[^/]+[.]config[.](?:js|mjs|ts)$"] },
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
      to: { couldNotResolve: true, pathNot: ["^[.][.]/dist/cli[.]js$"] },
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
      to: { pathNot: ["^src/app/", "^src/types[.]ts$"] },
    },
    {
      comment:
        "The modules both worlds load use neither DOM nor Node, so they import only each other.",
      from: { path: "^src/app/(?:ids|intake|links|states|tree)[.]ts$" },
      name: "shared-modules-stay-pure",
      severity: "error",
      to: { pathNot: ["^src/app/(?:ids|intake|links|states|tree)[.]ts$", "^src/types[.]ts$"] },
    },
    {
      comment: "The server ships the browser app as a built page, never as a module.",
      from: { path: "^src/[^/]+[.]ts$" },
      name: "server-never-imports-the-app",
      severity: "error",
      to: { path: "^src/app/(?:main[.]ts$|page/)" },
    },
  ],
  options: {
    // Build output is cruised from its sources, never followed as code of its own.
    doNotFollow: { path: ["^dist/", "node_modules"] },
    // A package may name its entry only under "exports", which is not read by default.
    enhancedResolveOptions: {
      conditionNames: ["import", "types", "default"],
      exportsFields: ["exports"],
    },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};
