/**
@type {import("stylelint").Config}
*/
export default {
  extends: ["stylelint-config-standard"],
  // Generated base64 font subsets, never hand-edited.
  ignoreFiles: ["src/fonts.css"],
  reportDescriptionlessDisables: true,
  reportInvalidScopeDisables: true,
  reportNeedlessDisables: true,
  // The standard config has 86 of the 153 rules on. Below is every other rule that means something
  // here; what is left takes a list of names (allowed and disallowed properties, units, functions,
  // at-rules, and mappings to logical units) and has nothing to say without one.
  rules: {
    "color-hex-alpha": "never",
    "color-named": "never",
    "declaration-no-important": true,
    // A colour is written once, as a custom property, and used by its name everywhere else. This
    // stands in for color-no-hex, which would flag the 50 places that define them.
    "declaration-property-value-disallowed-list": { "/^(?!--)/": [String.raw`/#[\da-f]{3,8}\b/i`] },
    "display-notation": "short",
    "font-weight-notation": "numeric",
    "function-url-no-scheme-relative": true,
    "function-url-scheme-allowed-list": ["data"],
    "max-nesting-depth": 0,
    "no-unknown-animations": true,
    "no-unknown-custom-media": true,
    "no-unknown-custom-properties": true,
    "relative-selector-nesting-notation": "explicit",
    // The stylesheet's ids are camelCase because the app script, the page and the browser tests
    // look them up by name (#addRow, #treeToggle, ...); kebab-case would flag 36 of them. Held to
    // the project's own shape instead of a rename across all three.
    "selector-id-pattern": "^[a-z][a-zA-Z0-9]*$",
    "selector-max-attribute": 1,
    "selector-max-class": 3,
    "selector-max-combinators": 3,
    "selector-max-compound-selectors": 4,
    "selector-max-id": 1,
    "selector-max-pseudo-class": 3,
    "selector-max-specificity": "1,3,3",
    "selector-max-type": 2,
    "selector-max-universal": 1,
    // Held for ids. A class or attribute beside its element (td.grip, input[type="text"]) is how
    // the table and the dialogs outrank their own defaults: 23 selectors.
    "selector-no-qualifying-type": [true, { ignore: ["attribute", "class"] }],
    "time-min-milliseconds": 50,
  },
};
