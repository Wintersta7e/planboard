# planboard

`planboard` is a local planning board for your projects. It serves a vanilla-JS UI and reads/writes
one JSON file in the directory where you launch it.

```bash
planboard
planboard --port 8080
planboard --file plan/story.json
planboard --no-open
planboard --projects          # the overview of all your projects, from anywhere
```

The default data file is `./planboard.json`. Commit it with the project, diff it, or edit it by
hand. The data file belongs to the user's project, not this repository. A folder whose board is named
`gameplan.json`, from before the tool was renamed, keeps using that one; rename the file whenever you like.

An open page follows the file: a change another tab, an editor or a script writes to it shows up within
a couple of seconds. An unsaved edit, an open dialog, a drag or the caret in a number cell holds that
back until it is finished, and a save never overwrites a newer file. Taking in a newer file clears the
undo history.

## Views

A sheet is a table, a column is typed, a row is a bag of cell values. Every view is a projection
over that, and each one appears only when the sheet's shape can support it:

| View          | Appears when                                                                     |
| ------------- | -------------------------------------------------------------------------------- |
| **table**     | always — inline edit, sort, filter, multi-select and bulk edit                   |
| **board**     | always — kanban grouped by the sheet's `select` column; drag to restate or order |
| **day**       | a weekday/weekend-like `select` plus 3+ text columns besides the name            |
| **relations** | 3+ `select` columns (an aspect-rich sheet, e.g. characters)                      |
| **graph**     | a `ref` column pointing at its own sheet (e.g. Features "Blocked by")            |

Cell types are `text`, `select`, `number`, `check` and `ref`. A `ref` cell is a **loose link**: it
stores the target row's primary text, not a foreign key. Links render as chips you can jump through,
show a health dot when the row they point at is not done, and produce backlink badges on the target.
A done row waits for nothing, and a sheet whose state column has no done option holds nothing up.
Renaming a row in the page renames the links to it, unless another row still has the old name. A name
changed directly in the file leaves a visibly dangling link.

In table view, use the `+` action at the end of a row to add a nested sub-row. Sub-rows can nest to
any depth, and the chevron beside a parent expands or hides its branch without removing any data.

`⌘K` opens a command palette, `⌘Z` undoes, and the overview reads across every sheet for overall
completion plus live "blocked" and "needs attention" lists.

## From the command line

A script or a coding agent can read and change a board without the page, and without a running
server. A page that has the board open shows the change.

```bash
planboard list                                # the sheets
planboard list Features                       # its columns, what each one takes, and its rows
planboard list Features State=building        # != keeps the rest
planboard add Features "Feature=Night market" State=idea "Blocked by=Day cycle"
planboard add Features "Feature=Stall prices" --under "Night market"
planboard set Features "Night market" State=live "Note="
```

Sheets, columns and options go by the names the page shows, in any case. A row goes by its id, which
every command prints, or by its name while no other row has it. `Column=` empties a cell.

The commands keep the rules the page keeps: a select takes only its options, a link only a row that
exists, and a renamed row takes its links along. A save that comes in between is never written over.
What cannot be done changes nothing, says what would work, and exits with 1.

`planboard track` puts the board of the current folder (or the one `--file` names) on the list of
projects, also without a server.

## Requirements

- Node.js 22 or newer.
- No runtime dependencies. The server uses built-in Node modules so it stays easy to start, copy, and
  archive with a project.
- The UI is one self-contained file. Its fonts are embedded, so it renders identically offline and
  makes no outbound request.

## Projects

One server is enough for all of them. While one runs, `planboard` started again, from any folder,
opens another tab of it and exits; the board goes on the list first. Each tab keeps the project it has
open, over a reload too, and saves only into that one. With `--port`, only a server on that port
is joined. Start `planboard --projects` from a shortcut to have one way in.

A project opens on its first sheet. One with a sheet whose id is `tasks` and that has a column of
choices opens on that sheet's board instead, from the overview and by its address.

On a board, a click on a card opens all its fields beside it. A card says what it waits for while a row
it links to is not done, and `new` or `changed` after something other than this page wrote it, until
you point at it. A long done column shows its last five cards and a link to the rest.

The overview switches between projects and shows for each one how many rows are open and how many are
in a state named "needs you". The list of known boards lives outside any project:

- `%APPDATA%\planboard\projects.json` on Windows
- `$XDG_CONFIG_HOME/planboard/projects.json`, else `~/.config/planboard/projects.json`, elsewhere

It is a bookmark list of paths, nothing more — deleting it loses no plan.

Beside it, `backups/` holds one folder per board with copies of it, named by their time in UTC. When
a save replaces a board whose last copy is an hour old, the board as it was is copied there first;
the last 20 copies stay. To go back to one, copy it over the board file: an open page shows it within
seconds. That list and these copies are all `planboard` keeps on your machine.

Removing a project from the switcher forgets the bookmark and nothing else: its `planboard.json`
stays exactly where it is, and you can add it back by picking that folder again, or, for a board with
another file name, by starting with `--file`. Nothing in the UI deletes a board. The project you currently have open cannot be removed — switch away from it first.

**New project** opens a folder picker. A browser is not allowed to tell a page where a folder
actually lives (both `showDirectoryPicker()` and `webkitdirectory` withhold the real path), so the
server lists folders and the picker walks them; folders that already hold a board are marked. You
can still type a path into the box if you would rather. Choosing a folder creates `planboard.json`
there, and opens an existing one rather than ever overwriting it.

## WSL / Windows Mount Setup

This repo lives on a Windows mount under WSL. Always install with:

```bash
npm install --no-bin-links
```

Without `--no-bin-links`, npm may fail while creating symlinks on the mounted filesystem. The npm
scripts call package entry files directly instead of relying on `node_modules/.bin`.

## Development

The browser source is separated by responsibility: `src/app.html` contains markup, `src/app.css`
contains presentation, `src/app/main.ts` starts the UI, `src/app/page/` holds one module per part of
the page, and the other modules in `src/app/` hold typed model logic, most of it shared with the server. The build bundles and inlines those assets into the single offline `dist/app.html`.

From this repository:

```bash
npm install --no-bin-links
npm run check
```

`npm run check` runs every gate in order and stops at the first one that fails. Each one also runs
on its own:

```bash
npm run format:check # Prettier
npm run lint         # ESLint over the TypeScript and scripts
npm run lint:css     # stylelint over src/app.css
npm run typecheck    # the server, the browser app and the end-to-end suite
npm run knip         # unused files, exports and dependencies
npm run depcruise    # import boundaries and cycles
npm run jscpd        # copy-pasted code
npm test             # unit tests with coverage, in a shuffled order
npm run build
npm run e2e          # browser tests against the built dist/app.html, with coverage of the page
```

Outside `check`:

```bash
npm run build:sea
npm run build:sea:win
npm run audit
```

Run the local server from this checkout:

```bash
npm run build
node bin/planboard.js --no-open
```

For local global-link development:

```bash
npm link
cd /path/to/your/game
planboard --no-open
```

## SEA Build

Build a portable single-file executable with:

```bash
npm run build:sea
```

The script uses Node 22's SEA support plus the dev-only `postject` injector. It writes
`dist/planboard` on Linux/macOS and `dist/planboard.exe` when run under Windows Node. Running it from
WSL produces a Linux executable; run the same command under Windows Node to produce the `.exe`.

## CI

CI installs with `npm ci` and runs four jobs: `verify` (`npm run check`, end-to-end tests
included), `mutation` (`npm run mutation`), `security` (`npm audit`, OSV Scanner, Gitleaks) and
`workflows` (actionlint, zizmor). `ci-ok` fails unless all four succeeded, so it is the one check a
branch rule needs. Actions are pinned to commit SHAs and the scanners to checksummed releases;
Dependabot proposes npm and action updates weekly, grouped, a week after each release.
