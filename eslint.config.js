import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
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
);
