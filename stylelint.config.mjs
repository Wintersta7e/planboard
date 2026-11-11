/** @type {import("stylelint").Config} */
export default {
  extends: ["stylelint-config-standard"],
  // Generated base64 font subsets, never hand-edited.
  ignoreFiles: ["src/fonts.css"],
  reportDescriptionlessDisables: true,
  reportInvalidScopeDisables: true,
  reportNeedlessDisables: true,
  rules: {
    // The stylesheet's ids are camelCase because the app script, the page and the browser tests
    // look them up by name (#addRow, #treeToggle, ...); kebab-case would flag 36 of them. Held to
    // the project's own shape instead of a rename across all three.
    "selector-id-pattern": "^[a-z][a-zA-Z0-9]*$",
  },
};
