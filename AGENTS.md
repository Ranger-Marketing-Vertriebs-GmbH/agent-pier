# Repository Guidelines

## Project Structure & Module Organization

AgentPier is a local workspace for coding CLIs, built with React, Vite, Express, and tmux.

- `web/features/` contains feature UI; `web/components/` holds reusable components, and `web/app/` wires navigation and application state.
- `server/features/` contains backend features; `server/application/` coordinates services, and `server/http/` defines HTTP boundaries.
- `web/lib/i18n/de/` and `web/lib/i18n/en/` contain matching UI catalogs; import reactive messages from `web/lib/i18n/messages/`. `server/lib/i18n/de/` contains backend messages.
- `tests/` separates unit, integration, blackbox, property, matrix, and browser suites, and `tests/canary/` the texts the CLI canary looks for. Shared fixtures live in `tests/helpers/` and `tests/fixtures/`.
- `android-helper/` holds the Java source of the on-device overview helper for Android devices; its built file is committed under `server/features/devices/helper/`. After changing the source, rebuild with `node scripts/build-android-helper.mjs` (needs a JDK 21) and commit the result.
- AgentPier mods live in `server/features/mods/` (the API guide sessions read is `server/features/mods/guide/mod-guide.md`); the documented example mods (`reminders`, and `quick-notes` with a web part) are under `docs/mods/examples/`; `node scripts/build-mod-client.mjs` refreshes their client library copies.
- `public/` holds static assets, `docs/` holds architecture and operating guides, and `scripts/` contains development and release tooling. `dist/` is generated.

## Build, Test, and Development Commands

Use macOS or Linux with Node.js `^24.22.1 || >=26.12.1` (24.22.1+ or 26.12.1+; Node 22, 23 and 25 are not supported), Git, and tmux.

If a change requires additional runtime tools, provision them through the installation scripts and the update path for existing installations. Do not rely on manual fixes on one developer machine.

- `npm ci`: install locked dependencies, including native terminal support.
- `npm run build && npm start`: build and serve locally at `http://127.0.0.1:4380`.
- `npm run dev`: start Vite; run the backend separately with `AGENTPIER_DEV=1 npm start`. Vite serves on 5173 and proxies `/api` and `/auth` to port 4380; with a leased stage port block (`AGENTPIER_PORT`, `AGENTPIER_PORT_COUNT` ≥ 2) Vite uses `AGENTPIER_PORT + 1` and proxies to `AGENTPIER_PORT`.
- `npm run check`: run lint, formatting, structure checks, build, and backend tests.
- `npm test`: run all Node.js test suites; use `npm run test:integration` or another strategy script for focused checks.
- `npm run test:e2e`: run Playwright browser tests after building and installing the selected browser.

## Coding Style & Naming Conventions

Use JavaScript ES modules and JSX for React. Prettier enforces two-space indentation, double quotes, semicolons, trailing commas, and a 90-column target. Run `npm run format` and `npm run lint`.

Follow existing names: `AccountsPage.jsx`, `useAccountAuthStatus.js`, and `account-store.js`. Keep feature logic together. Source and style files checked by `check:structure` must not exceed 600 lines; language catalogs (`web/lib/i18n/de/`, `web/lib/i18n/en/`, `server/lib/i18n/de/`, `server/lib/i18n/en/`) and test files (`tests/`) are exempt. Do not split a file only to satisfy the limit.

UI: new or changed UI uses the components and tokens of `docs/ui-guide.md`. Add no new hex colours outside `web/styles/base.css`, no font sizes below 11px, no breakpoints other than those in `web/lib/breakpoints.js`, and no bespoke dialogs, menus or switches. When a screen needs a primitive that does not exist, add it to `web/components/`, the guide and the component gallery in the same change. `tests/unit/ui-guide-rules.test.js` enforces this with an allowlist that may only shrink.

Parts: a part of the owner app that mods may replace is declared in `web/lib/mods/parts.js` and rendered through `Part` with a documented contract. A part's version rises when a key of its contract is removed or the meaning of a key changes; new keys, and new values of a status, may appear within a version, so a mod ignores props it does not know and treats an unknown status value as the neutral case. Any change to that contract updates the mod guide in the same change. Register a further part when a mod needs it, not in advance.

Hook points: a point of the server that mods may observe or filter is declared in `server/features/mods/hook-points.js` and called through `services.hooks`, never by importing mods code. A change that removes a key of a point's payload or changes its meaning raises the point's version; new keys may appear within a version. Any change to a point updates the mod guide in the same change. Add a point when a mod needs it, not in advance. A kind of notification is filterable by mods only when it is on the allowlist in the notifications feature; a new kind is classified in the same change.

Search: a change that adds, renames, moves or removes a page, tab, settings group or user-facing action updates the ⌘K/Ctrl+K search index in the same change: `web/app/search-entries.js` for the owner app, and `web/features/users/user-search-entries.js` (the user app's search, `UserSearch.jsx`) wherever users see it. Keep old names as aliases, maintain German and English labels, and extend `tests/unit/search-index.test.js` and `tests/unit/quick-open.test.js`.

Live updates: server state the browser shows reaches it as a push over the live channel (`/api/live`). Define a topic on the server, signal it from the write path, and follow it in the web app with `useLiveTopic`; timed polling exists only as the channel's own fallback while the socket is down, or as a slow, visible-only safety read that the topic documents in `docs/architecture.md` (AgentBus every 60 s, the editor every 5 min) for changes its server watch may miss. `docs/architecture.md` (Live channel) covers topics, frames, limits, hidden tabs and testing with the live stub.

Every UI text change must maintain German and English translations in the same change, with matching keys and interpolation arguments. Use reactive exports from `web/lib/i18n/messages/`; do not hardcode product copy. Run the catalog parity tests and exercise changed UI in English. Every change confirms the keys it adds, changes or removes: review each German and English pair, run `npm run i18n:confirm` (optionally limited to keys or catalogs, e.g. `-- telegram-senders`) and commit the updated `translation-lock.json` files; the translation-lock test fails otherwise. Whitespace-only edits need no confirmation. Translate new browser-visible application messages through stable identifiers; native CLI output and diagnostic evidence keep their original language.

CLI versions: a change that adapts to a new CLI version raises that CLI's `minVersion` (`server/features/clis/<id>/definition.js`, table in `docs/cli-updates.md`) to the version it was verified with and removes handling for older layouts in the same change. AgentPier supports each CLI from its `minVersion` to the current release, covered by the real-CLI contract tests; review the minimums at every release.

CLI canary: a daily workflow runs these tests against the newest CLI releases and searches their binaries for the fixed texts AgentPier waits for (`docs/testing.md`, CLI canary). A change to such a text in a parser changes `tests/canary/terminal-texts.js` in the same change, and a new real-CLI test that runs signed out joins `scripts/cli-canary/targets.mjs`.

## Testing Guidelines

Use `node:test` with strict assertions, fast-check for properties, and Playwright for browser behavior. Name backend tests `*.test.js` and browser tests `*.spec.js`. Add regression coverage for changed behavior; no numeric coverage threshold is configured. Reuse isolated fixtures, and never target real user sessions or the default tmux server.

## Commit & Pull Request Guidelines

Always write commit messages, pull request titles and descriptions, release titles and notes, and changelog entries in English. Conversation with the user may remain in German.

Write new repository documentation in English, including guides under `docs/`, and translate an existing document to English when you substantially rewrite it. Small edits to a document that is still German stay in German. Explicitly localized documents such as `README.de.md` and German UI catalogs remain in their designated language. Keep public heading anchors stable when translating, or keep the old anchor reachable.

`main` is protected. Make changes on a feature or fix branch and submit a pull request; never push directly to `main` or bypass branch protection. Merge through the merge queue only after required CI checks pass and review conversations are resolved; keep the branch history linear (rebase, no merge commits).

Place Git worktrees under the repository's ignored `.worktrees/` directory, never beside the repository. After successful completion and merge, remove clean, inactive worktrees with `git worktree remove`. Preserve worktrees with uncommitted changes, unmerged work, or active sessions.

Plans, specs, and progress logs are working documents, never deliverables. Before opening every pull request, delete the ones the change created or completed: `docs/superpowers/plans/`, `docs/superpowers/specs/`, and similar files such as `docs/refactor/` progress logs. A pull request must not add or leave behind such documents unless they belong to unfinished work tracked elsewhere. Keep lasting architecture and operating guidance elsewhere in `docs/`. If a pull request is already open, finish this cleanup before merging.

Every pull request must review and update the documentation its change affects, in the same pull request: `README.md` and `README.de.md`, guides under `docs/`, ADRs, and every quoted UI path or label. This covers renamed or moved settings, new or removed features, changed behavior, and CLI or route changes. Name the docs you checked or updated in the description, or state why none were affected.

Follow the history's concise imperative prefixes: `fix:`, `feat:`, and `chore:`. Keep commits focused. Describe the problem, resulting behavior, and validation in PRs; list the docs you checked as part of validation, link relevant issues, and include screenshots for visible UI changes. Pull requests run the affected tests on Linux and Chromium; the merge queue runs the full Node and Chromium suites, and nightly and release runs cover Linux/macOS, Node 24/26 and Chromium/WebKit. Label a pull request `webkit` to run WebKit on it.

Every published release, stable or release candidate, gets handwritten notes above GitHub's generated pull request list: a short **Highlights** section with the user-visible changes, and an **Upgrade notes** section whenever behavior, permissions, defaults, data migrations or downgrade safety change. Write them against the previous published release, going through everything merged since its tag (`git log <previous tag>..<new tag>`) so that no change is missing, including other people's pull requests. A stable release compares with the previous stable release and ignores RCs in between; an RC may compare with the previous RC of the same version. Add them right after the release workflow publishes; see `docs/release-channels.md`.

## Security & Configuration

Keep tokens, passwords, private profiles, and runtime data out of Git, logs, and browser responses. Preserve account isolation and host-scoped credentials. Use disposable data directories for experiments; consult `docs/installation.md` or `docs/linux.md` before changing services or remote access.
