# AgentPier mod guide (API version 1)

This is a mod for AgentPier, not a plugin or mod for the coding CLI itself: use no
plugin-authoring skill and write no `.claude-plugin/`; start with `mod_create`.

A mod is a small Node.js program that AgentPier runs as its own process, plus, if it
wants, a **web part** that runs in the owner's AgentPier app in the browser. A mod can:

- offer **tools** to the owner's coding sessions (they appear as
  `mod__<id>__<tool>`, with `-` in the id written as `_`),
- run in the **background** (timers, schedules) and use the **host API**: notify the
  owner, list sessions, send text to a session, start or resume a session, and keep
  data in its own storage, and
- add to the **app** through its web part: pages, menu entries, search entries and
  commands, components in named places, design tokens, icons and texts, backed by
  HTTP-style **routes** and **live topics** of its process (see
  [The web part](#the-web-part)).

## What mods cannot do in this version

Say so plainly to the user instead of trying:

- **UI only through the web part.** A mod changes the app only with the calls of
  [The web part](#the-web-part): it cannot replace or restyle AgentPier's own pages
  or components beyond those calls, and its web part never runs in the restricted
  users' app, on the login screen or in the artifact viewer.
- **Routes only for its own web part.** A mod's routes answer the owner's browser
  (signed in as the owner); they are not public and cannot receive webhooks from
  other services. (Do not open your own listening port as a workaround.)
- **No hooks.** A mod cannot intercept or change sessions, tool calls, messages or
  any AgentPier event. It only acts when one of its tools is called or on its own
  timers.
- No package installation: AgentPier runs no `npm install` and no lifecycle scripts.
  Use Node.js built-ins; if you need a small library, copy (vendor) its file into the
  mod folder.
- No access to AgentPier's data, other mods' storage or secrets.

## Workflow

1. `mod_guide` – read this guide (you are here).
2. `mod_create { id, name, dir, web? }` – writes a working template into `dir`
   (relative to your working folder; the folder must not exist or be empty):
   `mod.json`, `server.mjs` with one example tool, `agentpier-mod.mjs` (the client
   library; never edit it) and `README.md`. With `web: true` it also writes
   `web/main.mjs`, a web part with one page and one menu entry, and sets `"web"` in
   `mod.json`.
   **Where to put it.** `dir` must lie inside your working folder, which is often
   the owner's repository. The folder is only the draft: `mod_install` copies it into
   AgentPier's data directory, and AgentPier runs its own copy. Pick a folder whose
   name says what it is (for example `agentpier-mods/<id>`), do not commit it and do
   not offer to, unless the owner wants the mod's source versioned in this project;
   ask the owner when unsure. Because AgentPier runs its own copy, a later edit of the
   draft takes effect only after `mod_reload`.
3. Edit `mod.json` and `server.mjs` (and the files under `web/`).
4. `mod_check { dir }` – parses `mod.json` and syntax-checks the server entry with
   `node --check`; for a web part it also checks every script under `web/` (see
   [Checking a web part](#checking-a-web-part)). It never runs your code. Fix every
   issue it reports.
5. `mod_install { dir }` – submits the folder. A new mod always waits for the
   **owner's approval in AgentPier** (Mods page); tell the user to approve it. After
   approval the owner **enables** it, and the process starts.
6. The mod's tools appear as `mod__<id>__<tool>` in **new** sessions, and in a
   running session (this one too) after the owner reloads it with **Reload & resume**
   in AgentPier; the conversation continues. A running session does not see a changed
   tool list on its own. Once the owner has approved and enabled the mod, ask the owner
   to reload this session; do not fall back to another scheduler or tool instead.
   AgentPier offers sessions no tool to reload themselves.
7. After changes: `mod_check`, then `mod_reload { dir }`. A change that adds a
   permission or a tool needs the owner's approval again. Any other change (code, tool
   descriptions and schemas, `appliesTo`, removed permissions or tools) also waits for
   approval, unless the owner turned on the mod's **development mode**; then it is
   published at once and the running process restarts on the new code. Any session
   that may write mods can submit a new version, not only the one that wrote it.
   `mod_reload` republishes the mod's files; it does not reload this session. **Reload
   & resume** is the owner's action on a session in AgentPier.
8. `mod_logs { id, tail? }` shows the mod's stderr, its `console` output and what
   AgentPier noticed (crashes, a failed start, unsupported schemas, and each start
   and stop with its reason). Each line reads `<UTC time> agentpier: <text>` or
   `<UTC time> mod: <text>`; the field before the colon says who wrote it, whatever the
   text says. Use it whenever a tool fails or the mod does not reach
   `running` (see `mods_list`).
9. `mod_disable { id }` stops a mod whose active version you submitted; only the owner
   enables it again.

The owner can start AgentPier without any mod with the environment setting
`AGENTPIER_MODS=off`: then no mod process runs and no mod tool (and no `mod_*` tool)
is offered.

## The manifest: `mod.json`

```json
{
  "id": "standup-reminder",
  "name": "Standup reminder",
  "version": "1.0.0",
  "description": "Reminds the owner of the daily standup and summarizes sessions.",
  "author": "Jane",
  "apiVersion": 1,
  "appliesTo": "all",
  "permissions": ["tools", "notify", "sessions.read", "storage"],
  "server": "server.mjs",
  "tools": [
    {
      "name": "set_reminder",
      "description": "Sets the daily reminder time (HH:MM, 24 h).",
      "inputSchema": {
        "type": "object",
        "properties": { "time": { "type": "string", "pattern": "^\\d{2}:\\d{2}$" } },
        "required": ["time"]
      },
      "readOnly": false
    }
  ]
}
```

| Field         | Required | Meaning                                                                                                                |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | `^[a-z][a-z0-9-]{1,30}$` without `--`; stays the same across versions.                                                 |
| `name`        | yes      | 1–60 characters, shown to the owner.                                                                                   |
| `version`     | yes      | `major.minor.patch`, for example `1.0.0`.                                                                              |
| `apiVersion`  | yes      | Must be `1`.                                                                                                           |
| `description` | no       | Up to 500 characters, shown to the owner.                                                                              |
| `author`      | no       | Up to 100 characters.                                                                                                  |
| `appliesTo`   | no       | `"all"` (default) or a list of coding CLI ids (for example `["claude", "codex"]`) whose sessions get the tools.        |
| `permissions` | no       | What the mod may use; see below. Default `[]`.                                                                         |
| `server`      | no       | Relative path of the entry file (`.js` or `.mjs`, no `..`). Without it the mod runs no process. Required with `tools`. |
| `tools`       | no       | Up to 50 tools; requires the `tools` permission and `server`.                                                          |
| `web`         | no       | Path of the web part's entry, `web/<name>.mjs` (or `.js`) inside the `web/` folder; see [The web part](#the-web-part). |
| `live`        | no       | Up to 10 live topic names (`^[a-z][a-zA-Z0-9]{0,30}# AgentPier mod guide (API version 1)                               |

This is a mod for AgentPier, not a plugin or mod for the coding CLI itself: use no
plugin-authoring skill and write no `.claude-plugin/`; start with `mod_create`.

A mod is a small Node.js program that AgentPier runs as its own process, plus, if it
wants, a **web part** that runs in the owner's AgentPier app in the browser. A mod can:

- offer **tools** to the owner's coding sessions (they appear as
  `mod__<id>__<tool>`, with `-` in the id written as `_`),
- run in the **background** (timers, schedules) and use the **host API**: notify the
  owner, list sessions, send text to a session, start or resume a session, and keep
  data in its own storage, and
- add to the **app** through its web part: pages, menu entries, search entries and
  commands, components in named places, design tokens, icons and texts, backed by
  HTTP-style **routes** and **live topics** of its process (see
  [The web part](#the-web-part)).

## What mods cannot do in this version

Say so plainly to the user instead of trying:

- **UI only through the web part.** A mod changes the app only with the calls of
  [The web part](#the-web-part): it cannot replace or restyle AgentPier's own pages
  or components beyond those calls, and its web part never runs in the restricted
  users' app, on the login screen or in the artifact viewer.
- **Routes only for its own web part.** A mod's routes answer the owner's browser
  (signed in as the owner); they are not public and cannot receive webhooks from
  other services. (Do not open your own listening port as a workaround.)
- **No hooks.** A mod cannot intercept or change sessions, tool calls, messages or
  any AgentPier event. It only acts when one of its tools is called or on its own
  timers.
- No package installation: AgentPier runs no `npm install` and no lifecycle scripts.
  Use Node.js built-ins; if you need a small library, copy (vendor) its file into the
  mod folder.
- No access to AgentPier's data, other mods' storage or secrets.

## Workflow

1. `mod_guide` – read this guide (you are here).
2. `mod_create { id, name, dir, web? }` – writes a working template into `dir`
   (relative to your working folder; the folder must not exist or be empty):
   `mod.json`, `server.mjs` with one example tool, `agentpier-mod.mjs` (the client
   library; never edit it) and `README.md`. With `web: true` it also writes
   `web/main.mjs`, a web part with one page and one menu entry, and sets `"web"` in
   `mod.json`.
   **Where to put it.** `dir` must lie inside your working folder, which is often
   the owner's repository. The folder is only the draft: `mod_install` copies it into
   AgentPier's data directory, and AgentPier runs its own copy. Pick a folder whose
   name says what it is (for example `agentpier-mods/<id>`), do not commit it and do
   not offer to, unless the owner wants the mod's source versioned in this project;
   ask the owner when unsure. Because AgentPier runs its own copy, a later edit of the
   draft takes effect only after `mod_reload`.
3. Edit `mod.json` and `server.mjs` (and the files under `web/`).
4. `mod_check { dir }` – parses `mod.json` and syntax-checks the server entry with
   `node --check`; for a web part it also checks every script under `web/` (see
   [Checking a web part](#checking-a-web-part)). It never runs your code. Fix every
   issue it reports.
5. `mod_install { dir }` – submits the folder. A new mod always waits for the
   **owner's approval in AgentPier** (Mods page); tell the user to approve it. After
   approval the owner **enables** it, and the process starts.
6. The mod's tools appear as `mod__<id>__<tool>` in **new** sessions, and in a
   running session (this one too) after the owner reloads it with **Reload & resume**
   in AgentPier; the conversation continues. A running session does not see a changed
   tool list on its own. Once the owner has approved and enabled the mod, ask the owner
   to reload this session; do not fall back to another scheduler or tool instead.
   AgentPier offers sessions no tool to reload themselves.
7. After changes: `mod_check`, then `mod_reload { dir }`. A change that adds a
   permission or a tool needs the owner's approval again. Any other change (code, tool
   descriptions and schemas, `appliesTo`, removed permissions or tools) also waits for
   approval, unless the owner turned on the mod's **development mode**; then it is
   published at once and the running process restarts on the new code. Any session
   that may write mods can submit a new version, not only the one that wrote it.
   `mod_reload` republishes the mod's files; it does not reload this session. **Reload
   & resume** is the owner's action on a session in AgentPier.
8. `mod_logs { id, tail? }` shows the mod's stderr, its `console` output and what
   AgentPier noticed (crashes, a failed start, unsupported schemas, and each start
   and stop with its reason). Each line reads `<UTC time> agentpier: <text>` or
   `<UTC time> mod: <text>`; the field before the colon says who wrote it, whatever the
   text says. Use it whenever a tool fails or the mod does not reach
   `running` (see `mods_list`).
9. `mod_disable { id }` stops a mod whose active version you submitted; only the owner
   enables it again.

The owner can start AgentPier without any mod with the environment setting
`AGENTPIER_MODS=off`: then no mod process runs and no mod tool (and no `mod_*` tool)
is offered.

## The manifest: `mod.json`

```json
{
  "id": "standup-reminder",
  "name": "Standup reminder",
  "version": "1.0.0",
  "description": "Reminds the owner of the daily standup and summarizes sessions.",
  "author": "Jane",
  "apiVersion": 1,
  "appliesTo": "all",
  "permissions": ["tools", "notify", "sessions.read", "storage"],
  "server": "server.mjs",
  "tools": [
    {
      "name": "set_reminder",
      "description": "Sets the daily reminder time (HH:MM, 24 h).",
      "inputSchema": {
        "type": "object",
        "properties": { "time": { "type": "string", "pattern": "^\\d{2}:\\d{2}$" } },
        "required": ["time"]
      },
      "readOnly": false
    }
  ]
}
```

| Field                                           | Required | Meaning                                                                                                                |
| ----------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`                                            | yes      | `^[a-z][a-z0-9-]{1,30}$` without `--`; stays the same across versions.                                                 |
| `name`                                          | yes      | 1–60 characters, shown to the owner.                                                                                   |
| `version`                                       | yes      | `major.minor.patch`, for example `1.0.0`.                                                                              |
| `apiVersion`                                    | yes      | Must be `1`.                                                                                                           |
| `description`                                   | no       | Up to 500 characters, shown to the owner.                                                                              |
| `author`                                        | no       | Up to 100 characters.                                                                                                  |
| `appliesTo`                                     | no       | `"all"` (default) or a list of coding CLI ids (for example `["claude", "codex"]`) whose sessions get the tools.        |
| `permissions`                                   | no       | What the mod may use; see below. Default `[]`.                                                                         |
| `server`                                        | no       | Relative path of the entry file (`.js` or `.mjs`, no `..`). Without it the mod runs no process. Required with `tools`. |
| ); requires the `live` permission and `server`. |

Each tool: `name` (`^[a-z][a-z0-9_]{0,40}$` without `__`, unique), `description` (up to 500
characters; sessions read it, so say what the tool does and returns), `inputSchema`
(a JSON Schema with `"type": "object"`, at most 16 KiB) and `readOnly` (default
`false`). Keep schemas simple: `type`, `properties`, `required`, `enum`, `minLength`,
`maxLength`, `minimum`, `maximum`, `pattern`, `items`, `additionalProperties` work;
`$ref` to definitions you do not include, `if`/`then`/`else` and
`unevaluatedProperties` are not supported, and a tool with such a schema is not
offered (a line in `mod_logs` says why). The input must be `"type": "object"` with its fields
in top-level `properties`: `anyOf`, `oneOf`, `allOf`, `patternProperties` and
`propertyNames` at the top level are refused by `mod_check` and on submit (inside a
property they are fine). AgentPier checks every call's input against
the schema before your handler runs.

Write the mod as ES modules (`import`/`export`) in `.mjs` files, as the template does:
`.mjs` is always an ES module, whatever a surrounding `package.json` says
(`"type": "commonjs"` would break `import` in a `.js` file). Do not use `require`.

## Permissions

Each permission is a separate approval by the owner; ask only for what you use.

| Permission       | Unlocks                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `tools`          | Offering the tools of `mod.json` to the owner's sessions.                                        |
| `notify`         | `notify.send`: push notifications to the owner's devices.                                        |
| `sessions.read`  | `sessions.list`: the owner's interactive coding sessions (id, name, CLI, project, status).       |
| `sessions.send`  | `sessions.send`: typing text into a running session and submitting it.                           |
| `sessions.start` | `sessions.start`: delivering text to a session, resuming a stopped one or starting a new one.    |
| `storage`        | `storage.get`, `storage.set`, `storage.delete`, `storage.list`: the mod's own key-value storage. |
| `routes`         | `connect({ routes })`: HTTP-style routes the mod's web part calls with `api.request`.            |
| `live`           | `connect({ live })` and `live.signal`: the live topics of `mod.json` `live`.                     |

A call without its permission fails with `MOD_PERMISSION`. A web part (`web`) needs
no permission of its own: a new web part always needs the owner's approval.

## The client library

```js
import { connect } from "./agentpier-mod.mjs";

const host = connect({
  tools: {
    async set_reminder(input, session) {
      await host.storage.set("reminder", input.time);
      return { ok: true, time: input.time };
    },
  },
  async onStart(host) {
    // Runs after AgentPier greeted the process: restore schedules here.
  },
});
```

`connect({ tools, routes, live, onStart })` answers AgentPier's greeting (`mod.hello`),
its tool calls (`tool.call`) and, for a web part, its route calls and live reads (see
[Routes and live topics](#routes-and-live-topics)) and returns the host API object `host` with `host.modId`,
`host.storageDir` (a private folder you may also write files to), `host.notify`,
`host.sessions.*`, `host.live.signal` and `host.storage.*`. Every host method returns a promise and
rejects with an `Error` whose `code` is one of the codes below.

The sections below are named by the protocol method; the client call is given first:
`host.notify(title, message?)`, `host.sessions.list()`,
`host.sessions.send(sessionId, text)`, `host.sessions.start({ sessionId?, projectId?, cli?, launchMode?, text })`,
`host.storage.get(key)`, `host.storage.set(key, value)`, `host.storage.delete(key)` and
`host.storage.list()`. Each resolves to the result shown in its section.

### Tool handlers

`async (input, session) => result`

- `input`: the arguments, already checked against the tool's `inputSchema`.
- `session`: `{ id, cli, projectId }` of the calling session (`projectId` may be
  `null`).
- `result`: anything JSON-serializable (object, array, string, number, `null`). It
  is returned to the session as the tool result.
- A handler has **60 seconds**; after that the call fails with `MOD_TIMEOUT`.
- Throw an `Error` to fail the call; its message reaches the session.
- Tool calls can arrive as soon as the process answered the greeting, also while
  `onStart` still runs. A handler that needs state `onStart` loads must wait for it
  (for example on a promise `onStart` resolves).

## Host API

### `notify.send` – permission `notify`

Params `{ title, message? }`: `title` 1–120 characters, `message` up to 1000.
Result `{ sent }` (`true` when at least one device was reached). At most 30 per hour
(`MOD_RATE_LIMIT`).

```js
const { sent } = await host.notify("Standup", "Starts in 5 minutes.");
```

### `sessions.list` – permission `sessions.read`

Params `{}`. Result: an array of `{ id, name, cli, projectId, status }` for the
owner interactive sessions. An owner interactive session is a coding session the owner started: not a shell, a pipeline stage, a sign-in session, a restricted user's session, a session an agent started, a session an Autopilot order holds (also one the owner attached to an order later, for as long as the order holds it) or a work or repair session of an automatic ticket sequence; a session the owner started from a ticket by hand is one. `status` is for example `"running"` or `"stopped"`.

```js
const sessions = await host.sessions.list();
const running = sessions.filter((s) => s.status === "running");
```

### `sessions.send` – permission `sessions.send`

Params `{ sessionId, text }`: `text` 1–32000 characters; it is typed into the session
and submitted. Result `{ delivered: true }`. Fails with `MOD_SESSION_UNKNOWN` (no such
reachable session), `MOD_SESSION_NOT_RUNNING` or `MOD_DELIVERY_FAILED`.

```js
await host.sessions.send(sessionId, "Please run the tests again.");
```

### `sessions.start` – permission `sessions.start`

Params `{ sessionId?, projectId?, cli?, launchMode?, text }`, with `sessionId` or
`projectId` required; `cli` is a coding CLI id for a new session (default: the
owner's default CLI); `text` 1–32000 characters. `launchMode` is one of the launch
modes the session's CLI offers (Claude Code: `default`, `auto`, `bypass`; Codex:
`default`, `yolo`; OpenCode: `default`, `auto`); any other value fails with
`MOD_LAUNCH_MODE_INVALID`, whose message names the valid modes. It applies only when a
new session is launched (also one that replaces a session) and wins over the replaced
session's mode; a running or resumed session keeps its own. Without it a new session
in a project uses the launch mode the owner last selected for that CLI, or the CLI's
default. Delivers `text` to the session if it is running,
otherwise resumes it, otherwise starts a new session (in the session's folder, or in
the project `projectId`). A new session that replaces one which cannot be resumed
keeps its sandbox profile, launch mode, AgentBus setting and AgentPier tools (never
the scope to write mods); a new session in a project gets the defaults of a launch
with untouched options. Result `{ sessionId, started, delivered }` with `started`
one of `"delivered"`, `"resumed"`, `"new"` or `"notified"`. When nothing could be
started (or the limit is reached) AgentPier notifies the owner with `text` instead and
answers `{ sessionId: null, started: "notified", delivered: false }`. A result can
also carry a real `sessionId` with `started: "new"` or `"resumed"` and
`delivered: false`: the session was brought up but the text did not arrive, and the
owner was notified with it; do not start another session for it. These notices count
against the mod's 30 notifications per hour (also without the `notify` permission);
beyond that no notice is sent and the result also carries `notified: false`. Limit: 6
starts per hour by default;
the owner can change it per mod (1–60). Resuming can take up to a minute.

```js
const { sessionId, started } = await host.sessions.start({
  projectId: "my-project",
  text: "Summarize yesterday's commits.",
});
```

### `storage.get` – permission `storage`

Params `{ key }` (1–200 characters). Result `{ value }`; `value` is `null` when the key
is not set.

```js
const { value: time } = await host.storage.get("reminder");
```

### `storage.set` – permission `storage`

Params `{ key, value }`: any JSON value up to 256 KiB; all of the mod's storage up to
16 MiB (`MOD_STORAGE_LIMIT`). Result `{ ok }`, once the value is on disk. Writes of
one mod are stored in the order they were made, so the last one wins. Use the storage
methods, not `kv.json` itself: AgentPier keeps the storage in memory while the mod
runs and does not see edits of the file.

```js
await host.storage.set("reminder", "09:25");
```

### `storage.delete` – permission `storage`

Params `{ key }`. Result `{ deleted }` (`false` when the key was not set).

```js
const { deleted } = await host.storage.delete("reminder");
```

### `storage.list` – permission `storage`

Params `{}`. Result `{ keys }`.

```js
const { keys } = await host.storage.list();
```

### Error codes

`MOD_PERMISSION` (permission missing), `MOD_PARAMS_INVALID` (bad params),
`MOD_METHOD_UNKNOWN`, `MOD_RATE_LIMIT`, `MOD_SESSION_UNKNOWN`,
`MOD_SESSION_NOT_RUNNING`, `MOD_DELIVERY_FAILED`, `MOD_LAUNCH_MODE_INVALID`,
`MOD_STORAGE_LIMIT`, `MOD_BUSY`
(more than 16 host calls at once), `MOD_INTERNAL` (AgentPier failed),
`MOD_TIMEOUT`, `MOD_STOPPED` (the connection closed).

## Rules of the process

- **stdout is the protocol.** Never write to it. The client library redirects
  `console.log`, `console.info`, `console.debug` and `process.stdout.write` to stderr;
  stderr goes to the mod log (`mod_logs`). Do not spawn children that inherit stdout.
- **The process restarts.** AgentPier restarts the mod after a crash (with a growing
  pause; after 5 failures in a row it stays `failed` until the owner enables it again),
  on every publish and on every AgentPier restart. Keep nothing important only in
  memory: persist schedules and state with `host.storage` and restore them in
  `onStart`. Timers do not survive a restart. A mod that cannot load its state at
  start should exit (`process.exit(1)`) rather than run with empty state, which it
  would save over the stored one; AgentPier restarts it after a pause.
- The process starts with the mod folder as its working directory and a minimal
  environment (`PATH`, `HOME`, `LANG`, `TZ`, `AGENTPIER_MOD_ID`,
  `AGENTPIER_MOD_STORAGE`, `AGENTPIER_MOD_API`). It must answer AgentPier's greeting
  within 5 seconds, so do slow setup in `onStart`, not before `connect`.
- Uncaught exceptions and unhandled rejections end the process; catch errors in
  timers.
- Node.js timers cannot wait longer than about 24.8 days (a longer `setTimeout` fires
  at once). For far-off times, store the due time and re-check on a shorter timer, for
  example once a minute.

## Limits

- 200 files and 5 MiB per mod folder; no symbolic links.
- 50 mods, installed or waiting for approval: submitting a new id beyond them fails
  with `MOD_LIMIT` until the owner deletes one. Submitting an existing mod again works.
- 50 tools; 16 KiB per input schema.
- 60 seconds per tool call; 16 concurrent host calls (`MOD_BUSY` beyond).
- Storage: keys up to 200 characters, values up to 256 KiB, 16 MiB in all.
- Notifications: 30 per hour. Session starts: 6 per hour by default (owner-set).
- Texts sent to sessions: up to 32000 characters.
- Log: 200 lines per second (a burst of 200); further lines are dropped, and the log
  says how many (`<n> lines dropped`). It keeps about the last 1 MiB.

## The web part

A web part is a set of plain JavaScript modules in the mod's `web/` folder that the
owner's AgentPier app loads in the browser. Through the `api` object it gets, it can:

- add **pages** at `/m/<id>/…` and **menu entries** that open them,
- add **search entries** and **commands** to the owner's search (⌘K / Ctrl+K),
- put React components into **named areas** of the app (session header, composer
  toolbar, sidebar, settings),
- change **design tokens** (CSS custom properties), replace **icons** and override
  **texts**,
- call its own process through **routes** and follow its **live topics**.

It runs only in the owner's app (never in the restricted users' app, on the login
screen or in the artifact viewer), in the owner's browser tab and **with the owner's
rights there**: it can do in AgentPier whatever the owner can. The owner's approval
dialog says so, and a new web part always needs the owner's approval.

### Rules for web code

- **Plain ES modules, no build step.** Write `.mjs` (or `.js`) files that a browser can
  load as they are. **No JSX**: `<div>` is a syntax error. Build elements with
  `api.h(type, props, ...children)` (React's `createElement`).
- **No package imports.** `import React from "react"` fails in the browser (and in
  `mod_check`). React is `api.React`; take hooks from it (`api.React.useState`,
  `api.React.useEffect`, …). Never bundle or copy your own React: the host's React
  renders your components.
- **Relative imports inside `web/` only**, as string literals:
  `import { list } from "./list.mjs"` and `import("./big.mjs")` work. Absolute paths
  (`/…`), URLs (`https://…`) and paths that leave `web/` (`../server.mjs`) do not. Only
  `.mjs` and `.js` files can be imported; reach your other files (images, fonts, JSON,
  CSS) by URL: `new URL("./logo.svg", import.meta.url).href`.
- **No inline scripts, `eval`, `new Function`, `blob:` or `data:` modules**: the app's
  content security policy blocks them. Inline `style` props are fine.
- **The entry exports `activate`.** `mod.json` `web` names the entry, for example
  `"web": "web/main.mjs"`. The app imports it and calls `activate(api)` once.
- Only these file types are served from `web/`: `.mjs`, `.js` (as JavaScript), `.css`,
  `.json`, `.svg`, `.png`, `.jpg`, `.webp`, `.woff2`. Any other file answers 404, and
  `mod_check` reports it as "will not be served". The 200 files and 5 MiB of a mod
  folder include `web/`.
- A web part needs no server process; `routes` and `live` do (`server` in `mod.json`).

### A complete example

A mod with a notes page, a menu entry that opens it, and a button in the chat
composer's toolbar. The process keeps the notes and answers one route and one live
topic. Create the folder with `mod_create { id, name, dir, web: true }` (it writes
`agentpier-mod.mjs`), then replace the three files:

```json mod.json
{
  "id": "quick-notes",
  "name": "Quick notes",
  "version": "1.0.0",
  "description": "A notes page, a menu entry and a composer button.",
  "apiVersion": 1,
  "permissions": ["routes", "live", "storage"],
  "server": "server.mjs",
  "web": "web/main.mjs",
  "live": ["notes"]
}
```

```js server.mjs
import { connect } from "./agentpier-mod.mjs";

async function readNotes() {
  const { value } = await host.storage.get("notes");
  return value ?? [];
}

const host = connect({
  routes: {
    // api.request("notes", { method: "POST", body: { text } }) in the web part.
    "POST /notes": async ({ body }) => {
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 500)
        throw Object.assign(new Error("A note needs 1 to 500 characters."), {
          status: 400,
        });
      const notes = [...(await readNotes()), { text, at: new Date().toISOString() }];
      await host.storage.set("notes", notes.slice(-100));
      await host.live.signal("notes");
      return { ok: true };
    },
  },
  live: {
    // api.live.useTopic("notes") in the web part.
    notes: async () => ({ notes: await readNotes() }),
  },
});
```

```js web/main.mjs
export function activate(api) {
  const { h, React, ui } = api;
  const title = { de: "Notizen", en: "Notes" };

  function NotesPage() {
    const [text, setText] = React.useState("");
    const [error, setError] = React.useState("");
    const live = api.live.useTopic("notes");
    const notes = live.data?.notes ?? [];
    async function add() {
      setError("");
      try {
        await api.request("notes", { method: "POST", body: { text } });
        setText("");
      } catch (failure) {
        setError(failure.message);
      }
    }
    return h(
      "div",
      null,
      h("input", {
        value: text,
        "aria-label": "Note",
        onChange: (event) => setText(event.target.value),
      }),
      h(ui.Button, { variant: "primary", onClick: add, disabled: !text.trim() }, "Add"),
      error ? h("p", { role: "alert" }, error) : null,
      live.error ? h("p", { role: "alert" }, live.error.message) : null,
      h(
        "ul",
        null,
        notes.map((note) => h("li", { key: note.at }, note.text)),
      ),
    );
  }

  function ComposerButton({ session }) {
    if (!session) return null;
    return h(ui.Button, { compact: true, onClick: () => api.navigate("") }, "Notes");
  }

  api.routes.add({ path: "", component: NotesPage, title });
  api.sidebar.add({ id: "notes", label: title, icon: "edit", path: "" });
  api.parts.add("composer.toolbar", ComposerButton);
}
```

Then `mod_check`, `mod_install`, and ask the owner to approve and enable the mod. The
page is at `/m/quick-notes`; the menu entry "Notes" appears in the sidebar.

### `activate(api)`

`export function activate(api)` (it may be `async`) registers everything the web part
adds. It may return a **dispose function** (or a promise of one): the app calls it when
the web part is unloaded (mod disabled, updated or removed, mods turned off), so stop
timers and remove listeners or elements you added there. Everything registered through
`api` is removed by the app itself.

The import of the entry and `activate` each have **10 seconds**. A module that fails to
load, an `activate` that throws, rejects or takes longer, counts as a failure of the web
part: whatever it registered is removed, the rest of the app runs as without the mod,
and the failure is shown on the Mods page (see [Failures](#failures)).

### The `api` object

Every registering call checks its arguments and throws a `TypeError` naming the call
and the field, for example `api.sidebar.add: id must match ^[a-z][a-z0-9-]{0,40}$`.
Thrown inside `activate`, it fails the web part, so the message shows on the Mods page.

**Ids.** Own ids (`id` of menu entries, search entries and commands) match
`^[a-z][a-z0-9-]{0,40}$` and must be unique per kind within the mod; the host stores
them as `mod:<mod id>:<own id>`, so two mods may use the same own id.

**Labels and titles** are a non-empty string (used for both languages) or
`{ de: "…", en: "…" }` with both set. **Aliases** (extra search words) are a string, a
list of strings, or `{ de, en }` of either.

**Page paths** are `""` (the mod's main page, `/m/<id>`) or one to three segments of
`[a-z0-9-]{1,40}` joined by `/`, for example `"settings"` or `"notes/archive"`
(`/m/<id>/notes/archive`). No leading or trailing `/`.

#### `api.mod`, `api.React`, `api.h`, `api.ui`

- `api.mod.id` and `api.mod.version`: the mod's id and version.
- `api.React`: the app's React. Hooks: `api.React.useState`, `api.React.useEffect`, …
- `api.h`: `React.createElement`. `h("p", { className: "x" }, "text")`,
  `h(Component, props, ...children)`.
- `api.ui`: AgentPier components, so the web part looks like the app:
  - `api.ui.Button`: `{ variant, compact, onClick, disabled, type, children, … }`;
    `variant` is `"primary"`, `"secondary"` (default), `"danger"` or `"destructive"`,
    `compact` a boolean for dense rows; other props go to the `<button>`.
  - `api.ui.Modal`: a dialog; `{ title, close, footer, wide, children }` (`close` is
    called on Escape and the close button; render it only while open).
  - `api.ui.ConfirmDialog`: props `title`, `body`, `confirmLabel`, `onConfirm`,
    `onCancel` and `destructive`; `onConfirm` may be async (the dialog shows busy and
    errors).
  - `api.ui.Switch`: `{ label, checked, onChange }`; `onChange` gets the new boolean.
  - `api.ui.StatusDot`: `{ tone, pulse, label, title }`; `tone` is one of `working`,
    `waiting`, `ok`, `error`, `idle`, `warning`, `pending`, `unknown`.
  - `api.ui.Icon`: `{ name, size }` (default 18); names as for menu entries below.

For colours and spacing use the app's tokens in styles, for example
`style: { color: "var(--accent)", padding: "var(--space-2)" }`.

#### `api.routes.add({ path, component, title? })`

Adds a page. `component` is a React component; it gets `{ path, navigate }`, where
`navigate(path)` opens another page of the same mod. `title` (optional, a label) is
shown in the page's top bar; without it the mod's name is shown. One page per path.

```js
api.routes.add({ path: "", component: HomePage, title: "Weather" });
api.routes.add({ path: "city/berlin", component: CityPage });
```

An address of the mod without a registered page (or while the mod is off) shows "not
available" with a link to the Mods page.

#### `api.sidebar.add({ id, label, icon?, path })`

A menu entry in the sidebar's mods group that opens the page `path`. `icon` is one of
AgentPier's icon names: `upload`, `download`, `history`, `chats`, `summarise`,
`refresh`, `plus`, `terminal`, `grid`, `users`, `folder`, `folder-plus`, `arrow`,
`back`, `up`, `close`, `menu`, `edit`, `stop`, `mic`, `talk`, `trash`, `link`,
`chevron`, `down`, `more`, `external`, `book`, `shield`, `check`, `lock`, `copy`,
`search`, `zoom-in`, `zoom-out`, `fit-width`, `settings`, `info`, `help`, `inbox`,
`paperclip`, `diff`, `file`, `video`, `image`, `audio`, `pin`, `globe`, `phone`, `star`.

```js
api.sidebar.add({
  id: "weather",
  label: { de: "Wetter", en: "Weather" },
  icon: "globe",
  path: "",
});
```

#### `api.search.add({ id, label, aliases?, path })`

An entry in the owner's search that opens the page `path`. The search shows the mod's
name beside it.

```js
api.search.add({
  id: "forecast",
  label: "Weather forecast",
  aliases: ["rain"],
  path: "",
});
```

#### `api.commands.add({ id, label, aliases?, run })`

An action in the owner's search. `run()` is called after the search closed; an error it
throws (or a promise it rejects) is caught and shown on the Mods page.

```js
api.commands.add({
  id: "refresh",
  label: "Refresh the weather",
  run: () => api.request("refresh", { method: "POST" }),
});
```

#### `api.parts.add(area, component, { cli }?)`

Puts `component` into a named area. Several components of several mods sit side by
side, in the owner's order of mods.

| Area               | Where                                                       | `session` prop |
| ------------------ | ----------------------------------------------------------- | -------------- |
| `session.header`   | The action row of a session's header (also in split panes). | `{ id, cli }`  |
| `composer.toolbar` | The chat composer's toolbar, before the dictation button.   | `{ id, cli }`  |
| `sidebar`          | The end of the sidebar, below the menu.                     | `null`         |
| `settings`         | Settings, general tab, under a heading "Mods".              | `null`         |

The component gets exactly one prop, `session`: `{ id, cli }` of the session it is
shown for (`cli` is the coding CLI id, for example `"claude"` or `"codex"`), or `null`.
Keep it small: a compact button, a status dot. Option `cli` (a CLI id or a list) shows
the component only for sessions of those CLIs, so it only makes sense in the session
areas; with `cli` set it never shows in `sidebar` or `settings`.

```js
api.parts.add(
  "session.header",
  ({ session }) => h(ui.StatusDot, { tone: "ok", title: session.id }),
  { cli: "claude" },
);
```

#### `api.navigate(path)` and `api.pageUrl(path)`

`api.navigate(path)` opens a page of this mod (`""` for the main page);
`api.pageUrl(path)` returns its address, `/m/<id>` or `/m/<id>/<path>`, for showing or
copying a link.

#### `api.request(path, { method, body }?)`

Calls a route of this mod's process (see
[Routes and live topics](#routes-and-live-topics)) and resolves to its JSON answer.
`path` is relative to the mod's routes: `api.request("notes")` calls the route
`GET /notes`, `api.request("notes/7?full=1", { method: "DELETE" })` the route
`DELETE /notes/:id` with `params.id` `"7"` and `query.full` `"1"`. One leading or
trailing `/` is ignored; the path needs at least one segment; `..`, `.`, `#`,
backslashes, encoded slashes and other origins are refused with a `TypeError`.
`method` is `GET` (default), `POST`, `PUT`, `PATCH` or `DELETE`; `body` an object sent
as JSON (up to 64 KiB).

A failed call rejects with an `Error` whose `message` is the route's error text and
whose `status` is the HTTP status (see the table there); after the web part was
unloaded it rejects with "no longer active".

#### `api.live.useTopic(name)`

A React hook (call it in a component, not in `activate`) that follows the live topic
`name` of `mod.json` `live`. It returns `{ data, error, loading }`: `data` is the value
of the process's `live` reader, read when the component mounts and again after every
`host.live.signal(name)`; `error` is set while the process does not answer (for example
while it is stopped). Nothing is polled.

#### `api.tokens.set(values)`

Sets design tokens (CSS custom properties of AgentPier's stylesheet) on the page, for
example `{ "--accent": "#7c3aed" }`. Names must be existing AgentPier tokens (such as
`--accent`, `--space-2`); unknown names, keyboard-layout tokens, non-string values,
values over 200 characters, and values with `;`, `{`, `}`, `\`, `url(` or `image-set(`
are refused with a `TypeError`. A value can still break the layout: test it. When two
mods set the same token, the later in the owner's order wins; a token nobody sets any
more returns to AgentPier's value.

#### `api.icons.replace(name, pathData)`

Replaces the drawing of an AgentPier icon (one of the names under `api.sidebar.add`)
everywhere in the app. `pathData` is the `d` of an SVG path on a 24×24 grid, at most
4000 characters of path commands and numbers.

```js
api.icons.replace("star", "M12 2l3 7h7l-5.5 4.5L18.5 21 12 16.8 5.5 21l2-7.5L2 9h7z");
```

#### `api.messages.override({ de?, en? })`

Replaces UI texts of AgentPier per language. Keys are `<exportName>.<path>`: the export
name of one of AgentPier's message modules (`web/lib/i18n/messages/*.js`, for example
`modsCopy`) and the dotted path of the text in it, such as `modsCopy.title`. Only plain
texts can be replaced, not messages with arguments (functions); values are strings of
at most 2000 characters. The call checks only the shape: a key that does not name a
plain text is not applied and shows as a failure on the Mods page, naming the key; the
mod keeps running. Texts of pages that load later are applied when they load.

```js
api.messages.override({
  en: { "modsCopy.title": "Extensions" },
  de: { "modsCopy.title": "Erweiterungen" },
});
```

#### `api.language()` and `api.useLanguage()`

`api.language()` returns the current language, `"de"` or `"en"`.
`api.useLanguage()` is a hook that returns it and re-renders on a change; pick a text
with `label[api.useLanguage()]`.

### Routes and live topics

The process answers its web part with `connect({ routes, live })`:

```js
const host = connect({
  routes: {
    "GET /notes": async ({ query }) => ({ notes: await readNotes(query.tag) }),
    "DELETE /notes/:id": async ({ params }) => removeNote(params.id),
  },
  live: {
    notes: async () => ({ notes: await readNotes() }),
  },
});
```

- **Routes** need the `routes` permission. A key is `"<METHOD> /<path>"` with method
  `GET`, `POST`, `PUT`, `PATCH` or `DELETE`; a segment `:name` matches any one segment
  and arrives in `params.name` (decoded). The handler gets `{ query, body, params }`:
  `query` holds the first value of each query parameter as a string, `body` the JSON
  request body or `null`. Its return value is the JSON answer (status 200); `undefined`
  becomes `null`. Answers are JSON and at most 512 KiB.
- **Errors.** Throw an error with a `status` (an integer, 400–599) to answer with it,
  for example `throw Object.assign(new Error("Not found"), { status: 404 })`; the
  browser gets `{ error: message }` and `api.request` rejects with that message and
  status. Any other throw answers 500.
- **Live topics** need the `live` permission and their names in `mod.json` `live`. A
  reader `async () => value` returns the topic's current JSON value (at most 512 KiB).
  After a change, call `await host.live.signal(name)`: every open component with
  `api.live.useTopic(name)` reads the topic again. Signalling a name not in `mod.json`
  fails with `MOD_LIVE_UNKNOWN`.

Statuses the web part can get from `api.request`:

| Status  | Code               | Meaning                                                          |
| ------- | ------------------ | ---------------------------------------------------------------- |
| 200     | –                  | The handler returned a value.                                    |
| 4xx/5xx | –                  | The handler threw an error with that `status` (500 without one). |
| 404     | –                  | No route matches (also: the mod lacks the `routes` permission).  |
| 502     | `MOD_ROUTE_RESULT` | The answer is not JSON or larger than 512 KiB.                   |
| 502     | `MOD_ROUTE_FAILED` | The process failed to answer.                                    |
| 503     | `MOD_NOT_RUNNING`  | The process is not running (disabled, crashed, restarting).      |
| 504     | `MOD_TIMEOUT`      | The handler took longer than 30 seconds.                         |

Routes and live topics are for the owner's browser only; the addresses are
`/api/mods/<id>/x/<path>` and `/api/mods/<id>/live/<name>`, and the live channel names
the topic `mod.<id>.<name>`. You never need these: use `api.request` and
`api.live.useTopic`.

### Checking a web part

`mod_check` checks the web part without running it, and reports each problem with the
file and, for imports, the specifier:

- the entry of `mod.json` `web` exists and exports a function named `activate`;
- every `.mjs`/`.js` file under `web/` parses as an ES module (`node --check`); JSX
  fails here;
- every `import … from "…"`, `import "…"`, `export … from "…"` and `import("…")` names a
  relative `.mjs`/`.js` file inside `web/` that exists; `import()` needs a string
  literal;
- every file under `web/` has a type that is served.

It cannot find mistakes that only show when the code runs (a wrong token name, an
unknown icon, a `TypeError` from an `api` call): those show on the Mods page.

### Updates

A change of a file under `web/` is a code change like a change of `server.mjs`: submit
it with `mod_reload`; it waits for the owner's approval, or is published at once while
the mod's development mode is on. Adding a web part to a mod that had none always needs
approval. Once published, open AgentPier tabs switch to the new version **without a
reload**: the old version's dispose function runs, its pages, entries and components
disappear, and the new entry is imported and activated. An open page of the mod shows
the new version's page (or "not available" if it no longer exists).

### Failures

A failing web part never breaks the app. These are caught and recorded as a failure of
the mod: the import of a module, `activate` (throw, rejection, over 10 seconds), the
dispose function, a component that throws while rendering (a page shows "This page
crashed" with the message; an area component simply disappears), a command's `run`,
and text overrides with unknown keys. The owner sees them on the **Mods page**, in the
mod's details under **In the app** (state "Failed" and each failure with where it
happened and its message, such as `activate: …` or `area composer.toolbar: …`). Ask the
owner to read them to you, and use `mod_logs` for the process's side. A failed web
part loads again after a new version is published or the tab is reloaded.

The owner can start the app without any web part: adding `?mods=off` to the address
(for example `http://<host>/?mods=off`) turns web parts off for that browser tab, with
a banner to turn them on again; the app's error screen offers the same link. The mods'
processes keep running.

### Web part mistakes

- `import React from "react"` or any package import: use `api.React` and `api.h`.
- JSX (`<div>`): use `api.h("div", …)`.
- Calling hooks (`useState`, `api.live.useTopic`, `api.useLanguage`) in `activate`
  instead of inside a component.
- `api.request("/x/notes")` or a full URL: the path is relative to the mod's routes,
  `api.request("notes")`.
- A route that returns before saving, or a change without `host.live.signal(name)`: the
  page shows old data.
- A live topic used in `api.live.useTopic` but missing in `mod.json` `live`, or `live`
  without the `live` permission.
- A `cli` condition on `sidebar` or `settings` parts: they then never show.
- A token or text name guessed instead of taken from AgentPier: it is refused.
- Starting timers in `activate` without returning a dispose function that stops them.
