# planboard

[![CI](https://img.shields.io/github/actions/workflow/status/Wintersta7e/planboard/ci.yml?branch=main&label=CI)](https://github.com/Wintersta7e/planboard/actions/workflows/ci.yml)
[![Licence](https://img.shields.io/github/license/Wintersta7e/planboard?label=licence)](LICENSE)
[![Node](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FWintersta7e%2Fplanboard%2Fmain%2Fpackage.json&query=%24.engines.node&label=node)](package.json)
[![Last commit](https://img.shields.io/github/last-commit/Wintersta7e/planboard)](https://github.com/Wintersta7e/planboard/commits/main)

planboard keeps the tasks and plans of a project in one JSON file inside the project's folder. You
read and change that file in the browser, as a table or a kanban board, or with commands in the
terminal.

I work on several projects at once, partly together with coding agents. I needed one place per
project to see what is open, what is being worked on and what waits for me, and the agents had to be
able to update it too. A file in the project does that without an account or an online service, and
it can be committed together with the code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/board-dark.png">
  <img alt="A board with the columns backlog, next, doing, needs you and done" src=".github/images/board-light.png">
</picture>

## Install

You need Node.js 22 or newer. There is no npm package yet, so install it from the source:

```bash
git clone https://github.com/Wintersta7e/planboard.git
cd planboard
npm ci
npm run build
npm install --global .
```

The last line makes the `planboard` command available in every folder. The command runs from the cloned
folder, so keep it.

## Use

Run it in the folder of a project:

```bash
planboard
```

This opens the board in your browser. If the folder has no `planboard.json`, a new one is created. A
new board starts with example sheets for planning a game; rename or delete the ones you do not need.

| Command                            | What it does                                             |
| ---------------------------------- | -------------------------------------------------------- |
| `planboard`                        | Opens the board of this folder                           |
| `planboard --projects`             | Opens the overview of all your projects, from any folder |
| `planboard --file plan/story.json` | Uses another file                                        |
| `planboard --port 8080`            | Uses another port                                        |
| `planboard --no-open`              | Starts without opening the browser                       |
| `planboard track`                  | Puts this folder's board on the project list, then exits |

You only need one running planboard. If you start it again in another folder, it opens a new tab in
the one that already runs.

## Sheets and views

A board has sheets, for example "Tasks" and "Parts". A sheet has columns and rows like a
spreadsheet. A column holds text, a number, a checkbox, a choice from a list, or a link to a row in
another sheet or the same one.

You can look at the same sheet in different ways:

| View      | Shows                                             | Available when                                      |
| --------- | ------------------------------------------------- | --------------------------------------------------- |
| table     | All rows and columns, to edit, sort and filter    | always                                              |
| board     | One column of cards per state; drag cards to move | always                                              |
| graph     | Which row waits for which                         | the sheet has a link column that points at itself   |
| day       | A schedule                                        | it has a weekday/weekend choice and 3+ text columns |
| relations | Rows grouped by what they share                   | it has 3+ choice columns                            |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/graph-dark.png">
  <img alt="The graph view: tasks joined by lines, with the ones that are still blocked in pink" src=".github/images/graph-light.png">
</picture>

Click a card to see and edit all its fields. A card also shows which unfinished row it waits for, and
is marked `new` or `changed` when something other than this page wrote it. In the table, `+` at the
end of a row adds a sub-row.

`Ctrl+K` (`⌘K`) searches and lists commands. `Ctrl+Z` (`⌘Z`) undoes.

## Several projects

The overview lists your projects with the number of open rows and the number of rows in a state
called "needs you".

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/overview-dark.png">
  <img alt="The overview: three projects, their progress, and lists of blocked rows and rows that need attention" src=".github/images/overview-light.png">
</picture>

A project gets on the list when you start planboard in its folder, run `planboard track` there, or
add it with **new project** in the overview. Removing a project from the list does not delete its
board file.

## Commands for scripts and agents

These commands read and change the board without the browser. planboard does not have to be running.
If the board is open in a browser, the change shows up there within a few seconds.

```bash
planboard list                                   # the sheets
planboard list Tasks                             # columns and rows of a sheet
planboard list Tasks State=doing Type!=bug       # only some rows
planboard add Tasks "Task=Order the parts" State=next
planboard add Tasks "Task=Compare prices" --under "Order the parts"
planboard set Tasks "Order the parts" State=done "Note="
```

A row is named by its id, which every command prints, or by its name if no other row has the same
one. `"Note="` empties the cell. A command that cannot be carried out changes nothing, prints the
reason and exits with 1.

## How it works

```mermaid
flowchart LR
  subgraph browser [Browser]
    tabA[Tab: project A]
    tabB[Tab: project B]
  end
  subgraph computer [Your computer]
    server[planboard server<br>127.0.0.1 only]
    commands[planboard list, add, set]
    fileA[(project A<br>planboard.json)]
    fileB[(project B<br>planboard.json)]
  end
  tabA <--> server
  tabB <--> server
  server <--> fileA
  server <--> fileB
  commands <--> fileA
```

The server only accepts connections from your own computer, and the page loads nothing from the
internet. planboard has no runtime dependencies.

An open page checks its file for changes. If someone else changed the file since the page read it, a
save from the page is refused, so it cannot overwrite the newer version:

```mermaid
sequenceDiagram
  participant P as Page
  participant S as Server
  participant F as planboard.json
  participant A as Editor or agent
  P->>S: read the board
  S->>F: read
  S-->>P: board, version 1
  A->>F: change a row (version 2)
  P->>S: save, based on version 1
  S-->>P: refused, the file is newer
  P->>S: read the board again
  S-->>P: board, version 2
```

A link stores the name of the row it points at. If you rename a row in the page or with
`planboard set`, the links to it are renamed too. If you rename it directly in the file, they are not,
and the page shows them as broken.

### Files

| File                   | Where                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| The board              | `planboard.json` in the project's folder. An older board named `gameplan.json` still works         |
| The list of projects   | Windows: `%APPDATA%\planboard\projects.json`<br>Other systems: `~/.config/planboard/projects.json` |
| Copies of older boards | `backups/` next to the list of projects                                                            |

A save first copies the old board to `backups/` if the last copy is at least an hour old. The last 20
copies of each board are kept. To go back to one, copy it over the board file.

On Linux and macOS, `$XDG_CONFIG_HOME` is used instead of `~/.config` if it is set.

## Development

```bash
npm ci
node node_modules/@playwright/test/cli.js install chromium   # once, for the browser tests
npm run check                     # formatting, lint, types, unit tests, build, browser tests
npm run dev                       # builds and starts it without opening the browser
npm run mutation                  # mutation tests, takes several minutes
npm run build:sea                 # one executable file, dist/planboard or dist/planboard.exe
```

On a Windows drive under WSL, install with `npm ci --no-bin-links`; npm cannot create its links there.
There, `npm run build:sea:win` builds the Windows executable; it needs Node installed on Windows too.

The server is in `src/`, the page in `src/app/`. The build puts the page into one file,
`dist/app.html`, with its styles and fonts inside.

## Licence

[MIT](LICENSE). The embedded fonts, Space Grotesk and JetBrains Mono, are under the
[SIL Open Font License](licenses/fonts-OFL.txt).
