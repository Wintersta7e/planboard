import js from "@eslint/js";
import prettier from "eslint-config-prettier/flat";
import { createNodeResolver, importX } from "eslint-plugin-import-x";
import vitest from "@vitest/eslint-plugin";
import * as regexp from "eslint-plugin-regexp";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

// The files already held to the full rule set. The browser app follows.
const FULL = [
  "bin/**/*.js",
  "e2e/**/*.ts",
  "eslint.config.js",
  "scripts/**/*.mjs",
  "src/*.ts",
  "src/app/tree.ts",
  "test/**/*.ts",
  "vitest.config.ts",
];
// The browser app, held to unicorn so far; the rest of the full set follows.
const APP = ["src/app/**/*.ts"];

export default defineConfig(
  {
    // docs/ is local working material (never committed) and holds browser code from the design
    // handoff. It lives in the working tree, so the linter has to be told to skip it.
    ignores: [
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
      "docs/**",
      "playwright-report/**",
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
    files: ["**/*.{js,mjs}"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: "latest",
      globals: globals.node,
      sourceType: "module",
    },
  },
  {
    files: ["**/*.ts"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["**/*.ts"],
    ignores: ["src/app/**"],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    // The browser app runs in a page, never in Node.
    files: ["src/app/**/*.ts"],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: FULL,
    extends: [
      unicorn.configs.recommended,
      sonarjs.configs.recommended,
      importX.flatConfigs.recommended,
      importX.flatConfigs.typescript,
      regexp.configs.recommended,
    ],
    settings: {
      // Sources import each other as `./x.js` while the file on disk is `x.ts`, as Node's ESM
      // resolution under TypeScript requires.
      "import-x/resolver-next": [createNodeResolver({ extensionAlias: { ".js": [".ts", ".js"] } })],
    },
    // Each rule turned off here names why and how many findings it covered when it was turned off.
    rules: {
      // Duplicates tsc, which resolves every TypeScript import. 0 findings; 1 more, bin/gameplan.js
      // importing ../dist/cli.js, whenever dist/ has not been built yet.
      "import-x/no-unresolved": "off",
      // Duplicates tsc, which checks every named, namespace and default import. 0 findings each.
      "import-x/named": "off",
      "import-x/namespace": "off",
      "import-x/default": "off",
      // Duplicates @typescript-eslint/no-deprecated. 0 findings.
      "sonarjs/deprecation": "off",
      // Duplicates @typescript-eslint/no-unused-vars and tsc's noUnusedLocals. 0 findings each.
      "sonarjs/no-unused-vars": "off",
      "sonarjs/unused-import": "off",
      // Fights Prettier, which strips the parentheses this rule asks for; sonarjs/no-nested-conditional
      // stays on and covers the same code. 0 findings.
      "unicorn/no-nested-ternary": "off",
      // tsconfig keeps allowSyntheticDefaultImports off, so TypeScript cannot default-import
      // node:path as this rule asks; the namespace import is the form both accept. Settles the 7
      // findings in the TypeScript sources; the scripts keep their default import.
      "unicorn/import-style": ["error", { styles: { path: { namespace: true } } }],
    },
  },
  {
    files: APP,
    extends: [unicorn.configs.recommended],
    rules: {
      // As in the full set above: fights Prettier. 2 findings in the browser app.
      "unicorn/no-nested-ternary": "off",
    },
  },
  {
    // A function handed to `page.evaluate` runs in the page, where the browser's globals exist.
    files: ["e2e/**/*.ts"],
    rules: {
      "unicorn/isolated-functions": ["error", { overrideGlobals: globals.browser }],
    },
  },
  {
    files: ["test/**/*.ts"],
    extends: [vitest.configs.all],
    // The tests are linted with type information, so the plugin may use it: valid-title then accepts
    // the function a describe block is named after, as prefer-describe-function-title asks.
    settings: { vitest: { typecheck: true } },
    // Each rule turned off here names why and how many findings it covered when it was turned off.
    rules: {
      // Contradicts vitest/require-hook, which stays on and asks for setup in hooks. 1 finding.
      "vitest/no-hooks": "off",
      // Each duplicates vitest/padding-around-all, which stays on and covers the same blank lines.
      // padding-around-expect-groups: 44 findings, the same 44 sites as padding-around-all; the
      // other six: 0 findings each.
      "vitest/padding-around-after-all-blocks": "off",
      "vitest/padding-around-after-each-blocks": "off",
      "vitest/padding-around-before-all-blocks": "off",
      "vitest/padding-around-before-each-blocks": "off",
      "vitest/padding-around-describe-blocks": "off",
      "vitest/padding-around-expect-groups": "off",
      "vitest/padding-around-test-blocks": "off",
    },
  },
  {
    files: [...FULL, ...APP],
    extends: [prettier],
  },
);
