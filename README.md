# gameplan

`gameplan` is a local planning board for game projects. It serves a vanilla-JS table UI and
reads/writes one JSON file in the directory where you launch it.

```bash
gameplan
gameplan --port 8080
gameplan --file plan/story.json
gameplan --no-open
```

The default data file is `./gameplan.json`. Commit it with the game project, diff it, or edit it by
hand. The data file belongs to the user's game project, not this repository.

## Requirements

- Node.js 22 or newer.
- No runtime dependencies. The server uses built-in Node modules so it stays easy to start, copy, and
  archive with a project.

## WSL / Windows Mount Setup

This repo lives on a Windows mount under WSL. Always install with:

```bash
npm install --no-bin-links
```

Without `--no-bin-links`, npm may fail while creating symlinks on the mounted filesystem. The npm
scripts call package entry files directly instead of relying on `node_modules/.bin`.

## Development

From this repository:

```bash
npm install --no-bin-links
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run build:sea
npm run audit
```

Run the local server from this checkout:

```bash
npm run build
node bin/gameplan.js --no-open
```

For local global-link development:

```bash
npm link
cd /path/to/your/game
gameplan --no-open
```

## SEA Build

Build a portable single-file executable with:

```bash
npm run build:sea
```

The script uses Node 22's SEA support plus the dev-only `postject` injector. It writes
`dist/gameplan` on Linux/macOS and `dist/gameplan.exe` when run under Windows Node. Running it from
WSL produces a Linux executable; run the same command under Windows Node to produce the `.exe`.

## CI

CI runs install, Prettier check, lint, typecheck, tests with coverage, build, `npm audit`, OSV
Scanner, and Gitleaks.
