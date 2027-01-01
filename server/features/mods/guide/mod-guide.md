# AgentPier mod guide (API version 1)

This is a mod for AgentPier, not a plugin or mod for the coding CLI itself: use no
plugin-authoring skill and write no `.claude-plugin/`; start with `mod_create`.

A mod is a small Node.js program that AgentPier runs as its own process, plus, if it
wants, a **web part** that runs in the owner's AgentPier app in the browser. A mod can:

- offer **tools** to the owner's coding sessions (they appear as
  `mod__<id>__<tool>`, with `-` in the id written as `_`),
- react to **events** (a session finished a turn, a pipeline run ended) and change or
  suppress some notifications with **server hooks** (see [Server hooks](#server-hooks)),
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
  or components beyond those calls. Of the built-in parts only those listed under
  [Parts](#parts) can be replaced or wrapped (today the chat input); a mod cannot
  replace anything else. Its web part never runs in the restricted
  users' app, on the login screen or in the artifact viewer.
- **Routes only for its own web part.** A mod's routes answer the owner's browser
  (signed in as the owner); they are not public and cannot receive webhooks from
  other services. (Do not open your own listening port as a workaround.)
- **Hooks only at three points.** A mod can observe a finished session turn and a
  finished pipeline run, and change or suppress the informational notifications on the
  allowlist of [Server hooks](#server-hooks). It cannot hook tool calls, messages or CLI
  input, cannot change what a session does, and cannot filter approval requests, questions,
  warnings or failures.
- No package installation: AgentPier runs no `npm install` and no lifecycle scripts.
  Use Node.js built-ins; if you need a small library, copy (vendor) its file into the
  mod folder.
- No access to AgentPier's data, other mods' storage or secrets.

## Workflow

1. `mod_guide` – read this start page (you are here), then the chapters for your kind
   of mod (the table at its end; `mod_guide { topic: "all" }` is the whole guide). For
   a web part, look names up instead of guessing them: `mod_guide { topic: "tokens" }` lists the design tokens,
   `{ topic: "icons" }` the icon names, and `{ topic: "texts", query: "…" }` finds UI
   texts and their keys. The owner can read this same guide in AgentPier under
   Mods › Documentation (the Documentation button on the Mods page).
2. `mod_create { id, name, dir, web?, server? }` – writes a working template into `dir`
   (relative to your working folder; the folder must not exist or be empty):
   `mod.json`, `server.mjs` with one example tool, `agentpier-mod.mjs` (the client
   library; never edit it) and `README.md`. With `web: true` it also writes
   `web/main.mjs`, a web part with one page and one menu entry, and sets `"web"` in
   `mod.json`. For a mod with only a web part use `web: true, server: false`: no
   `server.mjs`, no client library, no tools and no permissions (`server` defaults to
   `true`; `server: false` needs `web: true`).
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
   text says. An `agentpier` line that starts with `web:` carries text the owner's
   browser reported about the web part (the message is the mod's own error text). Use it whenever a tool fails or the mod does not reach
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

| Field         | Required | Meaning                                                                                                                                                                                                                                                                                                |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`          | yes      | `^[a-z][a-z0-9-]{1,30}$` without `--`, not `docs`; stays the same across versions.                                                                                                                                                                                                                     |
| `name`        | yes      | 1–60 characters, shown to the owner.                                                                                                                                                                                                                                                                   |
| `version`     | yes      | `major.minor.patch`, for example `1.0.0`.                                                                                                                                                                                                                                                              |
| `apiVersion`  | yes      | Must be `1`.                                                                                                                                                                                                                                                                                           |
| `description` | no       | Up to 500 characters, shown to the owner.                                                                                                                                                                                                                                                              |
| `author`      | no       | Up to 100 characters.                                                                                                                                                                                                                                                                                  |
| `appliesTo`   | no       | `"all"` (default) or a list of coding CLI ids (for example `["claude", "codex"]`) whose sessions get the tools and are told of its hooks.                                                                                                                                                              |
| `permissions` | no       | What the mod may use; see below. Default `[]`.                                                                                                                                                                                                                                                         |
| `server`      | no       | Relative path of the entry file (`.js` or `.mjs`, no `..`). Without it the mod runs no process. Required with `tools`.                                                                                                                                                                                 |
| `hooks`       | no       | Up to 10 entries `{ "point", "version" }`, one per hook point (`session.turnFinished`, `run.finished`, `notification.beforeSend`), `version` the version of the point it was written for (now 1 for all); requires `server`. A new hook needs the owner's approval; see [Server hooks](#server-hooks). |
| `tools`       | no       | Up to 50 tools; requires the `tools` permission and `server`.                                                                                                                                                                                                                                          |
| `web`         | no       | Path of the web part's entry inside the `web/` folder, `web/<path>.mjs` or `.js` (subfolders allowed, for example `web/app/main.mjs`); see [The web part](#the-web-part).                                                                                                                              |
| `live`        | no       | Up to 10 live topic names, each `^[a-z][a-zA-Z0-9]{0,30}$`; requires the `live` permission and `server`.                                                                                                                                                                                               |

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

`connect({ tools, routes, live, hooks, onStart })` answers AgentPier's greeting (`mod.hello`),
its tool calls (`tool.call`), its hook deliveries (see [Server hooks](#server-hooks)) and, for a web part, its route calls and live reads (see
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
- Tool calls (and route calls and live reads, see
  [Routes and live topics](#routes-and-live-topics)) can arrive as soon as the process
  answered the greeting, also while `onStart` still runs. A handler that needs state
  `onStart` loads must wait for it (for example on a promise `onStart` resolves).

## Host API

### `notify.send` – permission `notify`

Params `{ title, message? }`: `title` 1–120 characters, `message` up to 1000.
Result `{ sent }`: `true` when at least one device was reached. It is `false`, without an
error, when no device is registered, the owner switched this kind off, the device's quiet
hours hold it or the delivery failed: keep what must not be lost and send it again later.
At most 30 per hour (`MOD_RATE_LIMIT`).

What a device shows depends on the detail level the owner set there: the `title` (its
first 80 characters) from "With names", the default, and the `message` (its first 140
characters) only with "With preview". So put what matters into the title. A tap opens the
mod on the Mods page.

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
`MOD_STORAGE_LIMIT`, `MOD_LIVE_UNKNOWN` (`live.signal` of a name not in `mod.json` `live`), `MOD_BUSY`
(more than 16 host calls at once), `MOD_INTERNAL` (AgentPier failed),
`MOD_TIMEOUT`, `MOD_STOPPED` (the connection closed).

## Server hooks

A **hook** is a function of the mod's process that AgentPier calls when something happens
in AgentPier. There are two kinds:

- An **event** tells the mod that something happened. The mod's result is ignored: an
  event can never change anything.
- A **filter** is asked about a value on its way out and may change it or veto it.

A hook needs no permission, but it is listed in `mod.json` `hooks` with the `version` of
the point it was written for, and the mod needs a `server` entry. Pass the functions to
`connect({ hooks })`, keyed by the point's name:

```js
const host = connect({
  hooks: {
    async "session.turnFinished"(payload, context) {},
    async "notification.beforeSend"(value, context) {
      return undefined;
    },
  },
});
```

Every handler is `async (payloadOrValue, context) => result` with
`context = { point, version, session }`. `session` is `{ id, cli, projectId }` of the
session the delivery is about (`projectId` may be `null`), and `null` when the delivery
belongs to no session: always for `run.finished`, and for a notification that is not about
a session (an update notice, for example).

### The points

| Point                     | Kind   | Version | Handler gets                                                   | Result                                    |
| ------------------------- | ------ | ------- | -------------------------------------------------------------- | ----------------------------------------- |
| `session.turnFinished`    | event  | 1       | `{ session: { id, cli, projectId, name } }` (`name` or `null`) | ignored                                   |
| `run.finished`            | event  | 1       | `{ run: { id, projectId, pipelineName, status } }`             | ignored                                   |
| `notification.beforeSend` | filter | 1       | the value `{ kind, title, preview }`                           | an object, `undefined` or `false` (below) |

**`session.turnFinished`**: a coding session went from working to idle: one finished
turn. The payload's `session` and `context.session` name the same session; `context.session`
is the one AgentPier's rule used to decide that you are told. A permission prompt in the middle of a turn is not a finished turn. It fires
whether or not a push device is registered. AgentPier sees a turn at its next check of the
sessions (every few seconds) or when the CLI reports the turn's start; a turn that starts
and ends between two checks, on a CLI that does not report its turn starts, is not seen.
A turn a background task started counts like any other. A mod that starts listening
(enabled, or started after a restart) while a turn is running may or may not be told
about that turn: it is, unless the turn ends before AgentPier's next check. After a pause
in listening (the mod was stopped or disabled during a turn and listens again once the
session is idle), one old turn may be announced once.

**`run.finished`**: a pipeline run ended. `status` is `completed`, `failed` or
`cancelled`; `pipelineName` and `projectId` may be `null`. The delivery has no session
(`context.session` is `null`).

**`notification.beforeSend`**: AgentPier is about to send a push notification. The filter
is asked as soon as the owner has a device registered for notifications, and not before.
Whether a device then shows the notification is decided afterwards: the mod is also asked
about a kind the owner switched off, during a device's quiet hours and while the owner has
the session open. So a call does not mean that the owner would have been notified. To
observe or count what happens, use an event: it does not need a device. The value is
`{ kind, title, preview }`, all strings:

- `kind` is the kind of notification; a mod cannot change it.
- `title` is `""` wherever AgentPier picks the title itself (every kind but
  `session-message`, whose title is the session's own).
- `preview` is the text of the notification, `""` when it has none.

A handler returns one of:

- an **object**: its `title` and `preview` replace those of the value, and a key it
  leaves out stays as it was (`{ preview }` changes only the preview, and so does
  returning the whole value with a new `preview`). `kind` and any other key are ignored. Each of the two must be a
  string, `title` up to 200 and `preview` up to 4000 characters; otherwise the answer is
  ignored and logged. An empty `title` leaves the title as it is; an empty `preview`
  removes the preview. The next mod is asked about the value as changed, with its `kind`.
- `undefined` (return nothing): the value stays as it is.
- `false`: the notification is not sent at all (a veto; later mods are not asked).

**Which notifications a mod is asked about, and what a change does.** Only these four
kinds pass through the filter. Every one can be suppressed; what a changed text does
depends on what a device shows for that kind:

| Kind                 | Can be suppressed | A changed `preview` shows | A changed `title` shows |
| -------------------- | ----------------- | ------------------------- | ----------------------- |
| `session-completed`  | yes               | yes                       | no                      |
| `session-message`    | yes               | yes                       | yes                     |
| `pipeline-completed` | yes               | no                        | no                      |
| `update-available`   | yes               | no                        | no                      |

A text that is not shown is simply not sent to the device. Where a text does show, it goes
through the same steps as AgentPier's own text for that kind, and AgentPier does not show
more than it showed before:

- A `preview` shows only on devices the owner set to show previews, and only the first 140
  characters of it (after code, link targets and Markdown marks are removed). Put what
  you add at the start of the preview: at the end it is cut off on a longer text. Leave
  the shortening to AgentPier. A `title`
  of a `session-message` shows on devices set to show labels or previews, beside the
  session's name, and only the first 80 characters of it.
- Control characters become spaces. A text that looks like a path, a link, a mail
  address, a command or a secret (an access token, a `key=value` assignment, a long
  string without spaces) is dropped whole, never shown in part. A prefix such as
  `[repo/app/web]` or `see docs/api.md` makes the whole preview disappear; a plain
  word such as `[web]` is fine.
- The data sent to a device is at most 1024 bytes; the preview is the first thing left
  out when it does not fit.
- The `session-completed` preview starts with the beginning of the session's last reply,
  and a `session-message` preview with the message the session wrote (the `notify` tool),
  at most 4000 characters each.

Approval requests, questions, warnings, failures, a session's end, everything about the
owner's agents, AgentPier's own notices about mods and notifications a mod sends itself
with `host.notify` never pass through the filter: a mod cannot hide something that waits
for the owner or something that went wrong. A `session-message` that a mod suppresses
tells the session that sent it that a mod suppressed it.
The kind names in the table are part of the point's contract: renaming one raises the
point's version.

### Who is told

The rule is the one that offers the mod's tools to a session. A delivery about a session
goes to a mod only when the session is one of the owner's interactive coding sessions
(not a shell, a pipeline stage, a sign-in session, a restricted user's session, an
agent's or Autopilot's session), the mod's `appliesTo` includes the session's CLI, and
the owner has not limited the mod to other projects. A delivery with a project and no
session goes to the mods the owner selected for that project (`run.finished`, and a
notification about a pipeline run, with the run's project); one with neither a session nor
a project (`update-available`) goes only to the mods set to all projects. A notification addressed to a
restricted user never passes through any mod. Disabled, stopped and unapproved mods receive nothing, and
mods are asked in the owner's order of mods.

### Time and failure

Hooks never block AgentPier and fail open: whatever goes wrong, the value stays as it was.

- A filter has **1000 ms** per mod and **3000 ms** for one value across all mods. A filter
  that does not answer in time is skipped for this value and **paused for 60 s**; it is
  asked again afterwards.
- An event has **10000 ms**. At most **8** events are in flight per mod; further ones are
  dropped (the log says how many). AgentPier hands events to one mod in the order they
  happened, but a handler may still run when the next arrives: change stored state one
  event at a time, as the example does. No order is promised between an event and a
  notification about the same turn: a filter works with the state it finds and does not
  wait for the event.
- A handler that throws, an answer of the wrong shape and a hook written for another
  version are logged and ignored.
- A hook that was written for another `version` than this AgentPier offers is skipped,
  and the owner sees "needs an update" on the Mods page. Raise the hook's `version` in
  `mod.json` when the point's payload changes in a way the mod can handle: new keys may
  appear within a version, so ignore keys you do not know.
- Failures go to the mod's log as `hook <point>: <message>`, at most one line per mod and
  point per minute (with the count of what was held back). Read it with `mod_logs`.
- A new hook is a widening: it needs the owner's approval, also in development mode, and
  the approval dialog lists it under "What this mod may do", marked "New".

### Example: a turn counter

A mod that counts the turns sessions finish today and prefixes the preview of "session
finished" notifications with that count. It uses one event handler and one filter
handler and the `storage` permission. The preview shows only on devices that show
previews.

```json mod.json
{
  "id": "turn-counter",
  "name": "Turn counter",
  "version": "1.0.0",
  "description": "Counts the turns finished today and adds the count to their notification.",
  "apiVersion": 1,
  "permissions": ["storage"],
  "server": "server.mjs",
  "hooks": [
    { "point": "session.turnFinished", "version": 1 },
    { "point": "notification.beforeSend", "version": 1 }
  ]
}
```

```js server.mjs
import { connect } from "./agentpier-mod.mjs";

// The owner's day, not the UTC day: the process runs in the host's time zone.
const today = () => new Date().toLocaleDateString("sv-SE"); // "2026-12-16"

// One count at a time: two events that arrive together must not overwrite each other.
let counting = Promise.resolve();

const host = connect({
  hooks: {
    "session.turnFinished": () => {
      const run = counting.then(async () => {
        const { value } = await host.storage.get("turns");
        const count = value?.day === today() ? value.count : 0;
        await host.storage.set("turns", { day: today(), count: count + 1 });
      });
      counting = run.catch(() => {});
      return run;
    },
    "notification.beforeSend": async (value) => {
      if (value.kind !== "session-completed") return; // leave every other kind alone
      const { value: turns } = await host.storage.get("turns");
      if (turns?.day !== today()) return;
      return {
        ...value,
        preview: `Turns finished today: ${turns.count}. ${value.preview}`.trim(),
      };
    },
  },
});
```

**Trying hooks out.** `mod_check` checks the manifest and the syntax of the server
entry; it does not call a hook. A hook is delivered only to an approved, enabled mod. After the owner
enabled the mod, finish a turn in a session and read `mod_logs`: write a line to stderr
in each handler while you develop, and look for `hook <point>: …` lines, which report
what went wrong. The filter also needs a device registered for notifications. To try a
handler before submitting, export it from a module of its own and call it with a sample
payload, as you would test any function.

What hooks cannot do: there are no hooks on tool calls, on messages or on what is typed
into a CLI, and approvals cannot be filtered. A mod cannot change what a session does.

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
- Hooks: at most 10 per mod; a filter has 1000 ms per mod and 3000 ms for one value, an event 10000 ms, with at most 8 events in flight per mod (further ones are dropped).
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
- **replace or wrap** a built-in **part** of the app that AgentPier offers for it
  (today the chat input, see [Parts](#parts)),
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
- **The entry exports a function `activate`.** `mod.json` `web` names the entry, for
  example `"web": "web/main.mjs"`. Write `export function activate(api) { … }`
  (or `async function`, or `export const activate = (api) => { … }`); `mod_check`
  accepts only such a function declared in the entry itself. The app imports the entry
  and calls `activate(api)`. It may call `activate` again on the same module in one
  tab (disable then enable, a rollback to a revision the tab already loaded), and the
  browser then returns the cached module with its module-level state from the earlier
  run. Keep state (a registered flag, a cache, a listener set) inside `activate`, and
  undo it in the function `activate` returns, which the app calls on dispose.
- Only these file types are served from `web/`: `.mjs`, `.js` (as JavaScript), `.css`,
  `.json`, `.svg`, `.png`, `.jpg`, `.webp`, `.woff2`. Any other file answers 404, and
  `mod_check` reports it as "will not be served". The 200 files and 5 MiB of a mod
  folder include `web/`.
- A web part needs no server process; `routes` and `live` do (`server` in `mod.json`).
  An enabled mod without `server` shows the status `app` ("Active in the app") in
  `mods_list` and on the Mods page: it has no process, so there is nothing to run, and
  that is its normal state, not a failure; `stopped` then only means it is disabled. For a mod with only a web part
  create it with `mod_create { web: true, server: false }`, which writes no server
  file, client library or tool.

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
import { randomUUID } from "node:crypto";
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
      const note = { id: randomUUID(), text, at: new Date().toISOString() };
      const notes = [...(await readNotes()), note];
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
        style: { background: "var(--surface-input)", color: "var(--text)" },
        onChange: (event) => setText(event.target.value),
      }),
      h(ui.Button, { variant: "primary", onClick: add, disabled: !text.trim() }, "Add"),
      error ? h("p", { role: "alert" }, error) : null,
      live.error ? h("p", { role: "alert" }, live.error) : null,
      h(
        "ul",
        null,
        notes.map((note) => h("li", { key: note.id }, note.text)),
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

Then `mod_check`, `mod_install`, and ask the owner to approve and enable the mod. The web
part then appears in every open AgentPier tab on its own: no reload of the session is
needed (**Reload & resume** is only for the mod's _tools_ in an already running
session). You are not told when the owner approves: when the owner says the mod is
enabled (or reports a problem), call `mods_list` and `mod_logs` to check that it runs and
that the log has `web: loaded in the app` and no `web:` failure lines. The
page is at `/m/quick-notes`; the menu entry "Notes" appears in the sidebar's **Menu**,
in its group **Mods**.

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

There is no text field component: use `h("input", …)` or `h("textarea", …)` with
token styles, for example `background: "var(--surface-input)"`,
`border: "1px solid var(--line)"`, `borderRadius: "var(--radius-md)"`,
`color: "var(--text)"` and `font: "inherit"`. For colours and spacing use the app's
tokens in styles, for example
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

A menu entry that opens the page `path`, in the group **Mods** of the sidebar's
**Menu**. `icon` is one of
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
throws (or a promise it rejects) is caught and shown on the Mods page. `run` is not a
component and cannot render anything: to open a dialog, give it a page of its own (for
example `api.routes.add({ path: "new", … })` with a page that shows the dialog) and
navigate there with `api.navigate("new")`.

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

`composer.toolbar` is the toolbar of the chat input in a session's **Chat** tab; it is
not shown in the Terminal tab.

The component gets exactly one prop, `session`: `{ id, cli }` of the session it is
shown for (`cli` is the coding CLI id, for example `"claude"` or `"codex"`), or `null`.
Keep it small: a compact button, a status dot.

`api.ui.Modal` and `api.ui.ConfirmDialog` open above the page, outside the markup
around your component: a `<form>` with Enter to submit works in them, and their keys,
clicks and submits never reach the chat input or other handlers around the area. The
area component itself sits inside AgentPier's markup (`composer.toolbar` inside the
chat input's `<form>`), so put a form into such a dialog, not into the area.

Option `cli` (a CLI id or a list) shows
the component only for sessions of those CLIs, so it only makes sense in the session
areas; with `cli` set it never shows in `sidebar` or `settings`.

```js
api.parts.add(
  "session.header",
  ({ session }) => h(ui.StatusDot, { tone: "ok", title: session.id }),
  { cli: "claude" },
);
```

#### `api.parts.replace(id, component, { version, cli? })` and `api.parts.wrap(id, component, { version, cli? })`

`replace` shows `component` instead of the built-in part `id`; `wrap` shows it around
the built-in part (or around the replacement, when one applies). The parts and their
props are listed under [Parts](#parts); an override gets exactly the props of its part
and version and no host internals. Unknown `id` (not one of the parts listed there) and a
`version` that is missing, not an integer, or below 1 throw a `TypeError` in
`activate`. `cli` is
a CLI id or a non-empty list of them, as for `api.parts.add`: the override applies
only in sessions of those CLIs (an empty list is refused); without it, in all.

`version` is the version of the part's contract you wrote the component for (the number
in its heading under [Parts](#parts)). If AgentPier offers another version, the call
does not throw: the override is registered but skipped, the built-in part shows, and
the mod's log gets
`web: part chat.composer: written for version 2, this AgentPier offers version 1`
(`2` and `1` as the case may be); the Mods page tells the owner that the mod needs an
update.

- **Who wins.** Of several replacements that apply to one rendering, the **later mod in
  the owner's order** wins (the Mods page tells the owner which mod is not shown);
  within one mod the later `replace` wins. Wrappers all apply and nest in the owner's
  order, the first one innermost.
- **Fallback.** An error thrown while the component renders shows what it covered
  instead (the built-in part for a replacement, the inner rendering for a wrapper) and
  is logged once as `web: part chat.composer: <message>`; the component is tried again
  after the mod is updated. An error thrown in a `useEffect` or
  `useLayoutEffect` (body or cleanup) is caught in the same way. Errors in event
  handlers, timers and promises are not: catch them yourself.
- **Taking effect.** In every open tab as soon as the owner has approved and enabled
  the mod, without a reload; disabling the mod brings the built-in part back at once.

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
of the process's `live` reader (`null` until the first read), read when the component
mounts and again after every `host.live.signal(name)`. `error` is a message string,
`""` while all is well; when a read fails (for example while the process is stopped or
restarting) `error` holds the reason and `data` keeps the last value. `loading` is
`true` until the first answer. Changes arrive over AgentPier's live channel; only while
that connection is down does the tab read the topic itself, every 30 seconds while it is
visible.

#### `api.tokens.set(values)`

Sets design tokens (CSS custom properties of AgentPier's stylesheet) on the page, for
example `{ "--accent": "#7c3aed" }`. Names must be existing AgentPier tokens (such as
`--accent`, `--space-2`); unknown names, keyboard-layout tokens, non-string values,
values over 200 characters, and values with `;`, `{`, `}`, `\`, `url(` or `image-set(`
are refused with a `TypeError`. A value can still break the layout: test it. When two
mods set the same token, the later in the owner's order wins; a token nobody sets any
more returns to AgentPier's value. A value applies in both the light and the dark
theme: it does not follow the theme. `mod_guide { topic: "tokens" }` lists every token
name, grouped by its first word.

#### `api.icons.replace(name, pathData)`

Replaces the drawing of an AgentPier icon (one of the names under `api.sidebar.add`)
everywhere in the app. `pathData` is the `d` of an SVG path on a 24×24 grid, at most
4000 characters of path commands and numbers. `mod_guide { topic: "icons" }` lists the
names.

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
mod keeps running. Texts of pages that load later are applied when they load. Find a
key with `mod_guide { topic: "texts", query: "…" }`: it returns up to 30 plain texts
whose key, German or English text contains the query, as `{ key, de, en }`.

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

### Parts

A **part** is a piece of AgentPier's own app that a mod may replace or wrap with
`api.parts.replace` and `api.parts.wrap`. AgentPier offers few parts, each with a
**contract** (its props) and a **version**. The version rises when a key is removed or
the meaning of a key changes; new keys, and new values of `status`, of an item's
`status` and of `session.status`, may appear within a version. So ignore props you
do not know, and treat an unknown status value as the neutral case (`"idle"`, not
ready). Look a part up here, write the component for the version shown in its heading
and pass that number as `version`.

#### `chat.composer` – version 1

The input of a session's **Chat** tab: the text field, the attachments, the send
button. The component gets these props (and no host internals), rebuilt on every render:

- `session`: `{ id, cli, status }`: the session's id, its coding CLI id and its status
  (`"running"` while it accepts input).
- `text`: the draft. `setText(value)` sets it; it ignores a value that is not a
  string and cuts a longer one to `maxLength`. **The draft lives in AgentPier**: bind
  the field to `text` and `setText` and keep no copy of your own. That is why the
  built-in composer can take over with the text intact when your component fails.
- `maxLength`: the most characters the draft holds (32000, the built-in field's limit).
  Set it as `maxLength` on your field so that typing and pasting stop there.
- `canType`: the draft may be typed into (the session is running and not headless).
- `busy`: a message is being delivered, or delivery is locked: show the field read-only.
- `canSend`: whether sending is allowed right now; the built-in Send button is disabled
  exactly when it is `false`; it is also `false` while the draft is empty and nothing is
  attached, so you need no check of your own. Bind your send button's `disabled` to
  `!canSend`.
- `send()`: sends the draft with its attachments; does nothing unless `canSend`. It
  returns nothing.
- `canStop`: the CLI is writing an answer that can be stopped; `stopping`: a stop was
  asked for and the answer has not ended yet. `stop()` ends the answer and nothing else:
  the session goes on, and messages waiting behind it follow. It does nothing unless
  `canStop`. AgentPier shows a failed stop above the composer itself. Show the button
  only while `canStop || stopping`, disabled while `stopping`.
- `status`: `"idle"`, `"pending"` (a request of the session is open) or `"sent"` (the
  last message was sent). It is for a hint beside the field (the built-in composer
  shows one); sending is governed by `canSend` alone.
- `attachments`: `{ items, canAdd, add(files), canRemove, remove(id), uploading, error }`.
  `items` is a list of `{ id, name, status, error }` with `status` `"ready"` (saved),
  `"uploading"` (waiting or in progress) or `"failed"`; `error` is the reason of a
  failed upload as text, else `null`: show it beside a failed item. `add(files)` takes a `FileList`
  or an array of `File`s and does **nothing while `canAdd` is `false`**; `remove(id)`
  removes an item and does **nothing while `canRemove` is `false`** (a delivery runs, the
  session cannot take input, or files load or upload): disable your × then. A `"failed"` item keeps `canSend` `false` until it is removed (add
  the file again afterwards). `uploading` is `true` while any item uploads. `error` is
  the text AgentPier shows for the last attachment problem, or `null`: show it when it
  is set.

A **replacement** loses everything the built-in composer has that is not in the
contract: the slash command completion, the dictation button, the paste of files, the
attachments control, the `composer.toolbar` area (other mods' buttons there disappear)
and the send hint, and returning the focus to the field after a delivery. A
replacement can bring files back itself: an attach button with a file input, or a
`paste` handler on its field, that passes the files to `attachments.add`. Prefer a
**wrapper** when the mod only adds something: it gets the same props plus `children`,
the built-in composer. **A wrapper that does not render `children` hides the
composer.** For a single button, `api.parts.add("composer.toolbar", …)` is still the
simplest. A wrapper's own button that calls `send()` does not move the focus back into
the field.

A replacement (`web/main.mjs`; write the markup with `api.h`, no JSX):

```js
export function activate(api) {
  const { h, ui } = api;

  function Composer({
    text,
    setText,
    maxLength,
    canType,
    busy,
    canSend,
    send,
    status,
    attachments,
  }) {
    const pick = (event) => {
      attachments.add(Array.from(event.target.files));
      event.target.value = "";
    };
    return h(
      "div",
      { style: { display: "grid", gap: "var(--space-2)" } },
      attachments.items.map((item) =>
        h(
          "div",
          { key: item.id, style: { display: "flex", gap: "var(--space-2)" } },
          h("span", null, `${item.name} (${item.status})`),
          item.error && h("span", { role: "alert" }, item.error),
          h(
            ui.Button,
            {
              compact: true,
              disabled: !attachments.canRemove,
              "aria-label": `Remove ${item.name}`,
              onClick: () => attachments.remove(item.id),
            },
            "×",
          ),
        ),
      ),
      attachments.error && h("div", { role: "alert" }, attachments.error),
      h("textarea", {
        "aria-label": "Message",
        value: text,
        onChange: (event) => setText(event.target.value),
        disabled: !canType,
        readOnly: busy,
        maxLength,
        rows: 2,
        style: {
          background: "var(--surface-input)",
          border: "1px solid var(--line)",
          borderRadius: "var(--radius-md)",
          color: "var(--text)",
          font: "inherit",
          padding: "var(--space-2)",
        },
      }),
      h(
        "div",
        { style: { display: "flex", gap: "var(--space-2)", alignItems: "center" } },
        h("input", {
          type: "file",
          multiple: true,
          disabled: !attachments.canAdd,
          onChange: pick,
        }),
        status === "sent" && h("span", null, "Sent"),
        h(ui.Button, { variant: "primary", disabled: !canSend, onClick: send }, "Send"),
      ),
    );
  }

  api.parts.replace("chat.composer", Composer, { version: 1 });
}
```

A wrapper that adds a row above the built-in composer, only for Claude sessions:

```js
export function activate(api) {
  const { h } = api;

  function Banner({ session, status, children }) {
    return h(
      "div",
      null,
      h("div", { style: { color: "var(--text-meta)" } }, `${session.cli}: ${status}`),
      children,
    );
  }

  api.parts.wrap("chat.composer", Banner, { version: 1, cli: "claude" });
}
```

Check it as for any web part: after the owner approved and enabled the mod, open a
session's Chat tab and read `mod_logs` for `web: part chat.composer: …` lines.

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
- **Errors.** Throw an error with a `status` to answer with it, for example
  `throw Object.assign(new Error("Not found"), { status: 404 })`; the browser gets
  `{ error: message }` and `api.request` rejects with that message and status. The
  status counts only if it is an integer from 400 to 599 other than 401 and 407 (those
  would make the app ask the owner to sign in); any other status, and an error without
  one, answers 500. A route cannot choose a success status: it always answers 200.
- **Live topics** need the `live` permission and their names in `mod.json` `live`. A
  reader `async () => value` returns the topic's current JSON value (at most 512 KiB).
  After a change, call `await host.live.signal(name)`: every open component with
  `api.live.useTopic(name)` reads the topic again. Signalling a name not in `mod.json`
  fails with `MOD_LIVE_UNKNOWN`.

Statuses the web part can get from `api.request`:

| Status  | Code               | Meaning                                                         |
| ------- | ------------------ | --------------------------------------------------------------- |
| 200     | –                  | The handler returned a value.                                   |
| 4xx/5xx | –                  | The handler threw an error with that `status` (else 500).       |
| 404     | –                  | No route matches (also: the mod lacks the `routes` permission). |
| 502     | `MOD_ROUTE_RESULT` | The answer is not JSON or larger than 512 KiB.                  |
| 502     | `MOD_ROUTE_FAILED` | The process failed to answer.                                   |
| 503     | `MOD_NOT_RUNNING`  | The process is not running (disabled, crashed, restarting).     |
| 504     | `MOD_TIMEOUT`      | The handler took longer than 30 seconds.                        |

Routes and live topics are for the owner's browser only; the addresses are
`/api/mods/<id>/x/<path>` and `/api/mods/<id>/live/<name>`, and the live channel names
the topic `mod.<id>.<name>`. You never need these: use `api.request` and
`api.live.useTopic`.

### Checking a web part

`mod_check` checks the web part without running it, and reports each problem with the
file and, for imports, the specifier:

- the entry of `mod.json` `web` exists and exports a function named `activate`
  declared in it;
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
crashed" with the message; an area component simply disappears; a part override gives
way to the built-in part), a command's `run`,
and text overrides with unknown keys. The owner sees them on the **Mods page**, in the
mod's details under **In the app** (state "Failed" and each failure with where it
happened and its message, such as `activate: …` or `area composer.toolbar: …`). That
list belongs to the browser tab: a reload starts it over, while the log keeps the lines.

The same failures reach the mod's log, so **read `mod_logs` after the owner approved
and enabled the mod** (and after every `mod_reload`): an AgentPier line
`web: loaded in the app` says an open tab loaded the current version (written once per
version while AgentPier runs, not on every page load), a line
`web: <where>: <message>` (for example `web: activate: …`) says what failed. Each
failure is written once per tab, at most 20 failure lines per mod and minute (loads
count apart), and only for the
active version. These lines need an AgentPier tab open in the owner's browser: with no
tab open nothing loads, so the log says nothing about the web part; ask the owner to
open AgentPier. A failed web part loads again after a new version is published or the
tab is reloaded.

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
- Keeping your own copy of the draft in a part override: bind the field to `text` and
  `setText`, or the built-in composer cannot take over with the text when yours fails.
- Querying or changing AgentPier's own DOM (`document.querySelector(...)`) to adjust a
  part: it is not part of the contract and breaks with any release; replace or wrap
  the part instead.
- Writing `version` from memory: use the number in the part's heading under
  [Parts](#parts), or the override is skipped.
- A wrapper that does not render `children`: it hides the built-in part.
- A `<form>` directly in a `composer.toolbar` component: it sits inside the chat
  input's form. Put it into an `api.ui.Modal`.
- Rendering from a command's `run`: navigate to a page that shows the dialog.
- A token, icon or text name guessed instead of looked up with `mod_guide { topic }`:
  it is refused.
- Starting timers in `activate` without returning a dispose function that stops them.
