# AgentPier mod guide (API version 1)

This is a mod for AgentPier, not a plugin or mod for the coding CLI itself: use no
plugin-authoring skill and write no `.claude-plugin/`; start with `mod_create`.

A mod is a small Node.js program that AgentPier runs as its own process. In this
version a mod can do two things:

- offer **tools** to the owner's coding sessions (they appear as
  `mod__<id>__<tool>`, with `-` in the id written as `_`), and
- run in the **background** (timers, schedules) and use the **host API**: notify the
  owner, list sessions, send text to a session, start or resume a session, and keep
  data in its own storage.

## What mods cannot do in this version

Say so plainly to the user instead of trying:

- **No UI changes.** A mod cannot add pages, buttons, panels or styles to AgentPier.
- **No HTTP routes.** A mod cannot serve web pages or receive webhooks through
  AgentPier. (Do not open your own listening port as a workaround.)
- **No hooks.** A mod cannot intercept or change sessions, tool calls, messages or
  any AgentPier event. It only acts when one of its tools is called or on its own
  timers.
- No package installation: AgentPier runs no `npm install` and no lifecycle scripts.
  Use Node.js built-ins; if you need a small library, copy (vendor) its file into the
  mod folder.
- No access to AgentPier's data, other mods' storage or secrets.

## Workflow

1. `mod_guide` – read this guide (you are here).
2. `mod_create { id, name, dir }` – writes a working template into `dir` (relative to
   your working folder; the folder must not exist or be empty): `mod.json`,
   `server.mjs` with one example tool, `agentpier-mod.mjs` (the client library; never
   edit it) and `README.md`.
   **Where to put it.** `dir` must lie inside your working folder, which is often
   the owner's repository. The folder is only the draft: `mod_install` copies it into
   AgentPier's data directory, and AgentPier runs its own copy. Pick a folder whose
   name says what it is (for example `agentpier-mods/<id>`), do not commit it and do
   not offer to, unless the owner wants the mod's source versioned in this project;
   ask the owner when unsure. Because AgentPier runs its own copy, a later edit of the
   draft takes effect only after `mod_reload`.
3. Edit `mod.json` and `server.mjs`.
4. `mod_check { dir }` – parses `mod.json` and syntax-checks the server entry with
   `node --check`. It never runs your code. Fix every issue it reports.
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

A call without its permission fails with `MOD_PERMISSION`.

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

`connect({ tools, onStart })` answers AgentPier's greeting (`mod.hello`) and its tool
calls (`tool.call`) and returns the host API object `host` with `host.modId`,
`host.storageDir` (a private folder you may also write files to), `host.notify`,
`host.sessions.*` and `host.storage.*`. Every host method returns a promise and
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
