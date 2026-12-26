import js from "@eslint/js";
import plugin from "@vitest/eslint-plugin";
import prettier from "eslint-config-prettier/flat";
import { createNodeResolver, importX } from "eslint-plugin-import-x";
import { configs as regexpConfigs } from "eslint-plugin-regexp";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const EVERY_SCRIPT = ["**/*.{js,mjs,ts}"];
const TESTS = ["e2e/**/*.ts", "test/**/*.ts"];

// Objects of the browser, Node and Playwright, which no type can make read-only, and the board, which
// the page and its tests edit in place.
const MUTABLE = [
  "Column",
  "PlanboardFile",
  "Row",
  "Sheet",
  "Buffer",
  "ChildProcess",
  "ErrnoException",
  "IncomingMessage",
  "Server",
  "ServerResponse",
  "Element",
  "Error",
  "Event",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "KeyboardEvent",
  "MouseEvent",
  "Node",
  "Response",
  "WritableStream",
  "Locator",
  "Page",
  "Route",
];

// Two plugins ship no preset with every rule on, so it is put together here.
const everyRule = (prefix, { rules }) =>
  Object.fromEntries(
    Object.entries(rules)
      .filter(([, rule]) => !rule.meta?.deprecated)
      .map(([name]) => [`${prefix}/${name}`, "error"]),
  );

export default defineConfig(
  {
    // docs/ is local working material (never committed) and holds browser code from the design
    // handoff. It lives in the working tree, so the linter has to be told to skip it.
    ignores: [
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
      "docs/**",
      ".stryker-tmp/**",
      "playwright-report/**",
      "reports/**",
      "test-results/**",
    ],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    },
  },
  {
    extends: [
      js.configs.all,
      unicorn.configs.all,
      regexpConfigs.all,
      importX.flatConfigs.typescript,
      { plugins: { "import-x": importX }, rules: everyRule("import-x", importX) },
      { plugins: { sonarjs }, rules: everyRule("sonarjs", sonarjs) },
    ],
    files: EVERY_SCRIPT,
    languageOptions: { ecmaVersion: "latest", globals: globals.node, sourceType: "module" },
    settings: {
      // Sources import each other as `./x.js` while the file on disk is `x.ts`, as Node's ESM
      // resolution under TypeScript requires.
      "import-x/resolver-next": [createNodeResolver({ extensionAlias: { ".js": [".ts", ".js"] } })],
    },
  },
  {
    extends: [tseslint.configs.all],
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    // The browser app runs in a page, never in Node.
    files: ["src/app/**/*.ts"],
    languageOptions: { globals: globals.browser },
  },
  {
    // 2: the shapes of JSON, where null is a value. Everywhere else its type is reported.
    files: ["src/types.ts"],
    rules: { "unicorn/no-null": "off" },
  },
  {
    // A function handed to `page.evaluate` runs in the page, where the browser's globals exist.
    files: ["e2e/**/*.ts"],
    rules: { "unicorn/isolated-functions": ["error", { overrideGlobals: globals.browser }] },
  },
  {
    extends: [plugin.configs.all],
    files: ["test/**/*.ts"],
    // The tests are linted with type information, so the plugin may use it: valid-title then accepts
    // the function a describe block is named after, as prefer-describe-function-title asks.
    settings: { vitest: { typecheck: true } },
  },
  {
    files: ["**/*.{js,mjs}"],
    rules: { "no-magic-numbers": ["error", { ignore: [-1, 0, 1, 2], ignoreDefaultValues: true }] },
  },
  {
    // Every rule of every plugin above is on. Below is each one that is not, or that is held to
    // other limits than its own: what it reports here at its defaults, and why that is no use.
    files: EVERY_SCRIPT,
    rules: {
      // Default: 189. A comment may open with an identifier or a file name, which keep their spelling.
      "capitalized-comments": [
        "error",
        "always",
        {
          ignoreConsecutiveComments: true,
          ignorePattern: String.raw`\w+(?:[/.(]|[A-Z])|wslview|planboard|stat\b`,
        },
      ],
      // Default: 145, every function declaration. They hoist, and the page is ordered by that.
      "func-style": ["error", "declaration", { allowArrowFunctions: true }],
      // Default: 53. An object's keys are the data's own names (`id`, `w`); `_` is an unused argument.
      "id-length": ["error", { exceptions: ["_"], properties: "never" }],
      // 25: flags every package that re-exports, vitest included. avoid-barrel-files is on.
      "import-x/avoid-importing-barrel-files": "off",
      // Default: 0. Names the style the code uses.
      "import-x/consistent-type-specifier-style": ["error", "prefer-top-level"],
      // 11: names chunks for webpack, which is not used here.
      "import-x/dynamic-import-chunkname": "off",
      // 1: contradicts Node, whose ESM imports must name the extension.
      "import-x/extensions": "off",
      // 10: contradicts knip, which reads `@internal` only on a separate export. exports-last is on.
      "import-x/group-exports": "off",
      // 62: forbids any path two folders deep. dependency-cruiser holds the real boundaries.
      "import-x/no-internal-modules": "off",
      // 30: contradicts no-default-export.
      "import-x/no-named-export": "off",
      // 137: this is a Node program. On again below for src/app, which is not.
      "import-x/no-nodejs-modules": "off",
      // 65: tests import what they test.
      "import-x/no-relative-parent-imports": "off",
      // Default: 1. The command runs the program by importing it.
      "import-x/no-unassigned-import": ["error", { allow: ["**/dist/cli.js"] }],
      // Does nothing under ESLint 10. knip finds unused exports.
      "import-x/no-unused-modules": "off",
      // 2: contradicts no-default-export.
      "import-x/prefer-default-export": "off",
      // Default: 2. Small error classes sit beside what throws them.
      "max-classes-per-file": ["error", 4],
      // Default: 15. Blank lines and comments are not counted, so nobody saves on either.
      "max-lines": ["error", { max: 500, skipBlankLines: true, skipComments: true }],
      // Default: 38.
      "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
      // Default: 153.
      "max-statements": ["error", 20],
      // 9: contradicts unicorn/prefer-continue.
      "no-continue": "off",
      // Default: 29. Types are imported on a line of their own.
      "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
      // 157: contradicts unicorn/prefer-ternary. Nested ones stay forbidden.
      "no-ternary": "off",
      // 178: contradicts unicorn/no-null, which asks for undefined.
      "no-undefined": "off",
      // Default: 18. `void` marks a promise left running on purpose (no-floating-promises).
      "no-void": ["error", { allowAsStatement: true }],
      // Default: 1607. One declaration per variable, not one for all of them.
      "one-var": ["error", "never"],
      // Default: 8. Properties of the page's one state object, checked again after each wait.
      "require-atomic-updates": ["error", { allowProperties: true }],
      // Default: 408. Parentheses always, as prettier writes them.
      "sonarjs/arrow-function-convention": [
        "error",
        { requireBodyBraces: false, requireParameterParentheses: true },
      ],
      // 76: asks for a licence header, and the project has none to repeat.
      "sonarjs/file-header": "off",
      // 1: duplicates max-lines.
      "sonarjs/max-lines": "off",
      // 1: duplicates max-lines-per-function.
      "sonarjs/max-lines-per-function": "off",
      // Default: 1. There are five kinds of column.
      "sonarjs/max-union-size": ["error", { threshold: 5 }],
      // 10: duplicates the type checker, and does not know its global types.
      "sonarjs/no-reference-error": "off",
      // 44: contradicts unicorn/no-null, like no-undefined.
      "sonarjs/no-undefined-assignment": "off",
      // 10: contradicts sort-keys.
      "sonarjs/shorthand-property-grouping": "off",
      // Default: 158. Orders the names within an import and leaves the order of the lines alone.
      "sort-imports": ["error", { ignoreCase: true, ignoreDeclarationSort: true }],
      // 82: contradicts arrow-body-style.
      "unicorn/consistent-arrow-return-style": "off",
      // 40: wants a comment on one line, however long. The code keeps to 100 columns.
      "unicorn/no-manually-wrapped-comments": "off",
      // 8, 1, 2 and 1: Node 22 has none of the four things these ask for.
      "unicorn/prefer-error-is-error": "off",
      "unicorn/prefer-iterator-concat": "off",
      "unicorn/prefer-temporal": "off",
      "unicorn/prefer-uint8array-hex": "off",
      // Default: 9.
      "unicorn/try-complexity": ["error", { max: 3 }],
    },
  },
  {
    files: ["**/*.ts"],
    rules: {
      // Default: 13. A callback's type comes from where it is passed.
      "@typescript-eslint/explicit-function-return-type": ["error", { allowExpressions: true }],
      // Default: 47. Constants may be UPPER_CASE.
      "@typescript-eslint/naming-convention": [
        "error",
        {
          format: ["camelCase"],
          leadingUnderscore: "allow",
          selector: [
            "accessor",
            "classProperty",
            "method",
            "parameterProperty",
            "typeProperty",
            "variableLike",
          ],
        },
        { format: ["camelCase", "PascalCase"], selector: "import" },
        { format: ["camelCase", "UPPER_CASE"], selector: "variable" },
        { format: ["PascalCase"], selector: "typeLike" },
        {
          // Header names, environment variables and rule names are spelled by their owners.
          filter: { match: false, regex: "[^A-Za-z0-9_]" },
          format: ["camelCase", "UPPER_CASE", "PascalCase"],
          selector: "objectLiteralProperty",
        },
      ],
      // Default: 625. Counting and indexing need no name; any other number does.
      "@typescript-eslint/no-magic-numbers": [
        "error",
        {
          ignore: [-1, 0, 1, 2],
          ignoreDefaultValues: true,
          ignoreEnums: true,
          ignoreNumericLiteralTypes: true,
          ignoreReadonlyClassProperties: true,
          ignoreTypeIndexes: true,
        },
      ],
      // Default: 62. Functions that call each other have no order to be in.
      "@typescript-eslint/no-use-before-define": ["error", { functions: false, variables: false }],
      // Default: 699. Reports what is writable by choice, not what no type can make read-only.
      "@typescript-eslint/prefer-readonly-parameter-types": [
        "error",
        { allow: MUTABLE, ignoreInferredTypes: true, treatMethodsAsReadonly: true },
      ],
    },
  },
  {
    // A describe block is one long function, and a test's numbers are its examples: 197 of them.
    files: TESTS,
    rules: {
      "@typescript-eslint/no-magic-numbers": "off",
      "max-lines": ["error", { max: 700, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 250, skipBlankLines: true, skipComments: true }],
      "max-statements": ["error", 30],
      "sonarjs/no-duplicate-string": ["error", { threshold: 10 }],
    },
  },
  {
    // 11: steps in one browser page happen in turn.
    files: ["e2e/**/*.ts"],
    rules: { "no-await-in-loop": "off" },
  },
  {
    // 11: temporary folders and servers have to be cleared away when a test fails, too.
    files: ["test/**/*.ts"],
    rules: { "vitest/no-hooks": "off" },
  },
  {
    files: ["src/app/**/*.ts"],
    rules: { "import-x/no-nodejs-modules": "error" },
  },
  {
    // 24: these keys are written to the board file in this order, for people to read.
    files: ["src/template.ts", "src/app/parts.ts"],
    rules: { "sort-keys": "off" },
  },
  {
    // One literal, the six sheets a new board starts with.
    files: ["src/template.ts"],
    rules: { "max-lines-per-function": "off" },
  },
  {
    // Each tool reads its settings from a default export (12), and limits and patterns are the
    // settings themselves (15).
    files: ["*.config.{js,mjs,ts}", "e2e/playwright.config.ts", ".dependency-cruiser.mjs"],
    rules: {
      "import-x/avoid-barrel-files": "off",
      "import-x/no-anonymous-default-export": "off",
      "import-x/no-default-export": "off",
      "no-magic-numbers": "off",
      "sonarjs/no-duplicate-string": "off",
    },
  },

  { extends: [prettier], files: EVERY_SCRIPT },
);
