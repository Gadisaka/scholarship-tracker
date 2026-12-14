# Master's scholarship tracker 2027

A small site to oversee the master's scholarship search, in a light theme with separate pages: Today (next deadline, what to work on), Applications (one page per picked programme with its steps), All options (open or closed, star to pick), Documents, Letters (status only, text stays private), Daily log and Settings (sync).

Live page: https://gadisaka.github.io/scholarship-tracker/

## How it's built

- `data.json` (branch `main`) holds the options, application steps, checklist and the daily log. The page reads it live from `main`, so editing it updates the page within a few minutes with no redeploy.
- `progress.json` (branch `main`) holds what you tick on the page: steps, documents, stars (picks) and your own notes. The page writes it through the GitHub API.
- The page code (`index.html`, `app.js`, `style.css`) is served from the `gh-pages` branch. Keep `main` and `gh-pages` code the same.

## Updating data.json

- Option `status`: `open`, `upcoming`, `closed` or `tbc`.
- Step `status`: `todo`, `doing` or `done`. A tick on the page overrides it.
- Letter `status`: `not-started`, `drafted`, `reviewed`, `final` or `sent`.
- Add each day's work as a new entry at the top of `log`, with the date as `YYYY-MM-DD`.
- The repo is public: never add personal details (grades, passport, income, letter text).

## Sync across devices

Each device needs a fine-grained GitHub token (this repo only, Contents: Read and write), pasted on the Settings page. The token is kept in that browser's localStorage only and is never committed. Without a token the page still shows synced progress but keeps new changes on that device only.

Always confirm dates on the official pages before applying.
