# scripts

| Script                  | What it does                                                                                                                                                                                              | Run with                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `copy-gameplan-app.mjs` | Builds `dist/app.html`: bundles `src/app/main.ts` and its modules, then inlines the bundle, `src/app.css`, and `src/fonts.css` into the markup so the served page remains self-contained.                 | `npm run build`         |
| `build-sea.mjs`         | Single-file executable for the platform you run it on — `dist/gameplan` on Linux/macOS, `dist/gameplan.exe` under Windows Node.                                                                           | `npm run build:sea`     |
| `build-sea-win.mjs`     | `dist/gameplan.exe` **from a Linux/WSL shell**. Compiles and bundles with Linux Node, then hands the blob, the executable copy and the injection to Windows Node (`node.exe` on PATH, or set `WIN_NODE`). | `npm run build:sea:win` |

`npm run build` is also one step of `npm run check`, which runs every gate in order and stops at the
first failure: `format:check`, `lint`, `lint:css`, `typecheck`, `knip`, `depcruise`, `jscpd`,
`test`, `build`, `e2e`. The gates other than `build` call their tools directly and need no script
here.
