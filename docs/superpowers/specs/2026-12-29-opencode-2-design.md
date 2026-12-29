# OpenCode 2: design

Working document. Delete before the pull request is opened (AGENTS.md).

## Intent

AgentPier refuses OpenCode 2 today (`unsupportedFrom: "2.0.0"`). OpenCode 1 is the old
release line and is expected to get no more features, and package managers (Homebrew,
mise) already install OpenCode 2 as `opencode`. AgentPier moves to OpenCode 2 and drops
OpenCode 1. Decided by the owner on 2026-12-29: one integration, not two in parallel.

## Goals

- An OpenCode session in AgentPier runs OpenCode 2 (verified with 2.7.0) with what an
  OpenCode 1 session has today: terminal, chat (send, live reply, history, activity),
  model choice, permission and question requests, subagent view and stop, revert,
  attachments, AgentBus, memory, session tools, SSH, MCP servers, pipelines, sandbox,
  reload, several accounts side by side.
- `minVersion` becomes the verified OpenCode 2 release; the OpenCode 1 paths are
  removed in the same change (project rule for CLI versions).
- AgentPier installs and updates OpenCode 2 itself.
- An existing account's OpenCode 1 data is kept safe when it first starts with
  OpenCode 2.

## Non-goals

- Running OpenCode 1 and 2 side by side.
- OpenCode 2 features AgentPier has no surface for yet: remote machines, `pair`,
  automations, worktree sessions, the web UI of `opencode serve`, plugin GUIs, voice.
- A downgrade path back to OpenCode 1.

## Anti-goals

- A start that migrates an account's OpenCode data without a copy to go back to.
- Two accounts sharing one OpenCode server, port or credential store.
- A server reachable without its password, or on anything but loopback.
- AgentPier depending on API routes under `/api/experimental` where a stable route
  does the job.

## What the spike showed (2.7.0, isolated home, loopback model provider)

Verified:

- The background service still defaults to one fixed port (49374) per user: a second
  home fails to start it. `opencode serve --hostname 127.0.0.1 --port <p>` with
  `OPENCODE_SERVER_PASSWORD` starts a private server instead; two ran side by side in
  two homes. Requests without the password get 401 (Basic auth, user `opencode`).
- `opencode --server <url> --session <id>` attaches the terminal UI to that server.
  The session id can be chosen by the caller (`ses_…`), on `POST /api/session` too,
  and the session survives a server restart.
- `OPENCODE_CONFIG_CONTENT` still works, with the same `model` and `provider` shape
  AgentPier writes today. The session reported the configured model.
- `POST /api/session/{id}/prompt` sends a prompt; the terminal UI showed it at once.
  A prompt typed in the terminal UI appeared in `GET /api/session/{id}/message`.
- `GET /api/event` streams `session.execution.started|succeeded`,
  `session.text.started|delta|ended`, `session.step.*`, `session.usage.updated`,
  `session.inbox.*`. `GET /api/session/{id}` carries `time.busy`/`time.idle`,
  `outcome`, `model` and token totals. Messages come paged with cursors.
- Answers wrap their payload in `data` (lists add `cursor`, some routes `location`),
  but not all: `GET /api/info` and `POST …/interrupt` (`{ interrupted }`) answer
  unwrapped.
- The API has routes for permission requests and replies, forms (questions), model
  switch, interrupt, revert (stage/commit/clear), fork, compact, commands, MCP,
  credentials and plugins. `opencode run --format json --model …` still exists.
- Migration: OpenCode 2 migrates an OpenCode 1 database in place on first use (same
  `opencode.db`, new tables beside the old ones). A session made with 1.19.6 was listed
  by 2.7.0 afterwards, and 1.19.6 could still list it. Whether OpenCode 1 can still
  continue such a session was not tested.
- Gone: `OPENCODE_TUI_CONFIG`, `OPENCODE_DB`, `--model` on the interactive command,
  `mcp debug`. The database has new tables (`session_v2`, `session_message`, …).

Verified by a second round of probes (same setup, scripted tool calls):

- Permissions: a `permissions` rule with effect `ask` raises `permission.asked`;
  `GET /api/session/{id}/permission` lists the request (action, resources, the tool
  call it belongs to); `POST …/permission/{requestID}/reply` with
  `{ decision: "once" | "always" | "reject", message? }` answers it. Without a rule
  the server allows tools in the project folder without asking. Under an `ask` rule
  the `question` tool asks for permission before it shows its form.
- Questions: the `question` tool raises `form.created`; `GET …/form` lists fields
  (`key`, `title`, `description`, `options`, `custom`); `POST …/form/{formID}/reply`
  with `{ answer: { <key>: value } }` answers it and the model receives the answer.
- Subagents: the `subagent` tool creates a child session (`session.created` with
  `parentID`); every session event names its `sessionID`. `POST …/interrupt` stops a
  running session (outcome `interrupted`). `GET /api/session/active` names the running
  ones.
- Prompts: `delivery: "queue"` waits for the running turn, the default `steer` is
  delivered before the next model call. `files: [{ uri: "file://…" }]` attaches a file.
- Model: `POST …/model` with `{ model: { providerID, id } }` switches from the next
  call (`session.model.selected`).
- History: messages carry `type` (`user`, `assistant`, `idle`, `synthetic`,
  `model-switched`), newest first unless `?order=asc` is asked; an assistant message
  holds `content` parts (`text`, `tool` with `state.status|input|content`), `model`,
  `tokens`, `finish`. `?limit=` and cursors page.
- Revert: `POST …/revert/stage` with `{ messageID }` and `DELETE …/revert` answer.
- MCP: servers under `mcp.servers` in the config connect; their tools reach the model
  through OpenCode's `execute` tool ("Code Mode", `tools.<server>.<tool>(input)`), and
  a direct call by the old name `<server>_<tool>` is repaired and runs. Each call asks
  for permission under the action `<server>_<tool>`.
- Config: the file format changed (`providers` with `settings`, `mcp.servers` with
  `disabled`, `plugins`, `permissions`, `model` as `{ providerID, model }`). OpenCode 2
  reads an OpenCode 1 file and translates it in memory; it did not rewrite the file.
- One-shot commands: with `--standalone`, `auth list`, `mcp list`, `plugin list`,
  `models`, `session list` and `run --format json` started no background service and
  left no `service.json`. Without the flag, `auth list` started the service.
  `run --format json` still prints `step_start`, `text` and `step_finish` lines.
  `mcp list --standalone` printed "No MCP servers configured" although the config file
  named two (the plain command listed them): MCP status is read from a running server.

Still open, settled inside the task that needs it:

- Whether a migrated OpenCode 1 session shows its full history and can be continued.
- A browser (subscription) login, to be done once by the owner with OpenAI in a
  disposable profile. An API-key login is verified: `auth login` asks for the
  integration and the key in a terminal dialog, does not check the key, stores it in
  the `credential` table of `opencode.db` (no `auth.json`), and `auth list` then prints
  one line per integration (`OpenRouter  OpenRouter  stored`).
- The nono sandbox and Linux.

Rule when a probe fails (builder's call): a goal with no stable route may use an
`/api/experimental` route, named in `docs/cli-updates.md`; screen parsing is the
second choice. A goal that can be met neither way goes back to the owner before the
work continues, because everything ships in one pull request.

## Approaches

1. **AgentPier talks to a private OpenCode server per session (chosen).** Each
   AgentPier session starts `opencode serve` on its own loopback port with its own
   password and attaches the terminal UI with `--server`. AgentPier's server is an API
   client: events for activity and live reply, message routes for history, routes for
   prompts, requests, model and commands. No AgentPier code is loaded into OpenCode.
   Trade-off: one more process per session and its lifecycle; a new client to write.
   In return the screen parsing, the two TUI plugins, the SQLite reader and the plugin
   bridge go away, and the surface AgentPier depends on is a documented HTTP API.
2. **Port the plugins to the OpenCode 2 plugin API.** Keeps today's shape (TUI plugin
   reports the session and activity, server plugins add tools). Rejected: the TUI
   plugin hook is gone as an environment switch, the new plugin API is another unknown
   to qualify, plugins need installs inside the sandbox, and history would still need a
   new database reader.
3. **Use the per-user background service with a port per account.** Rejected: its
   state lives in the account's config (`service set port`), it outlives sessions, one
   server would carry sessions of several AgentPier sessions with different sandboxes
   and inline configurations, and a session's bearer-carrying MCP entries would be
   shared.

The owner handed the how to the builder ("your recommendation fits"); approach 1 is
the builder's call.

## Design

### Process model

- Per AgentPier session: one `opencode serve` and one terminal UI, both inside the
  session's tmux session so they survive an AgentPier restart, both with the account's
  profile environment (`HOME`/XDG folders as today) and, when sandboxed, inside the
  session's sandbox.
- Port: free loopback port picked at launch. Password: random per launch, passed as
  `OPENCODE_SERVER_PASSWORD`, stored with the session's private launch state (mode
  600), never logged or sent to the browser.
- The pane runs a launch wrapper, as Codex sessions do today
  (`server/features/requests/codex-launch.js`): it starts the server in its own process
  group, waits for it to answer, follows its events, and then runs the terminal UI.
  When the terminal UI ends, the server ends. The wrapper reports to AgentPier over
  the existing native request channel (`NativeRequestChannel`): activity, live reply,
  permission and question requests, stoppable tasks, and it takes commands.
- Native session id: AgentPier chooses it at launch and passes `--session <id>`
  (`sessionIdArgs` in the definition). The binding no longer waits for a plugin
  receipt. Resume passes the stored id.
- No AgentPier call may start the per-user background service: every one-shot command
  (`run`, `auth`, `mcp`, `plugin`, `session`, `upgrade`) runs with `--standalone` or
  against the session's own server. A test asserts that no `serve --service` process
  and no `service.json` appear in an account's folders. (`service status` started the
  service in the spike, so this is not the default.)
- Reload and stop end both processes; a reload starts a new server on a new port with
  a new password.

### AgentPier as API client

A new module per concern under `server/features/clis/opencode/` (and the chat feature
where the callers live), all on one small authenticated client:

| Today (OpenCode 1) | OpenCode 2 |
| --- | --- |
| TUI plugin `agentpier-reader`: session id, activity | chosen session id; `session.execution.*` events and `time.busy/idle` |
| `opencode-reply-stream.js` inside the TUI | `session.text.*` and tool events from `/api/event` |
| `opencode-history-page.js` SQLite reader, `opencode export` | `GET /api/session/{id}/message` with cursors |
| `agentpier-requests` TUI plugin: permissions, questions, abort | permission and form routes, `interrupt` |
| typing the prompt into the terminal | stays (the chat's shared delivery path); `session.inbox.*` events confirm that OpenCode took it. AgentBus wakes a session with `POST …/prompt`, `delivery: "queue"` |
| `--model` at launch, model picker screen parsing | `model` in the inline config, `POST /api/session/{id}/model` |
| `opencode-revert.js` | revert routes |
| `tui.js` screen parsing | removed where the API answers; kept only for what only the screen knows |

History of a session that is not running has no server to ask: it comes from
`opencode --standalone session export <id>`, as `opencode export` does today.
AgentPier writes the OpenCode 2 config format; files in the OpenCode 1 format that an
account already has keep working because OpenCode 2 reads them.

The event stream is volatile by contract: after a reconnect the client reads the
session and its messages again instead of trusting the stream.

### Tools: AgentBus, memory, session tools, SSH

They become MCP entries in the session's inline config instead of OpenCode plugins,
the way Claude Code and Codex sessions get them. `capabilities.pluginBridge` becomes
false and the plugin-bridge branches in the AgentBus broker go. AgentBus registers
the session from the host (the session id and server process are known at launch)
and wakes it with `POST …/prompt`. A wake never interrupts a running turn: it is
delivered queued, as for the other CLIs (the prompt's `delivery` field; to verify).
The plugins did nothing a user sees beyond tools, the wake and the session receipt.
If MCP tools do not reach the model in
OpenCode 2 as expected, this section comes back to the owner.

### Installation, version, migration

- Installer `https://opencode.ai/v2/install` (same flags and target folder as today),
  update through `opencode upgrade`; `minVersion` 2.7.0 or the release verified at
  merge; `unsupportedFrom` leaves the OpenCode definition. The generic
  `unsupportedFrom` handling stays in the code for a future CLI.
- An OpenCode 1 installation is "below minimum" and gets the existing update flow.
  A managed installation is updated by AgentPier; an external one gets the existing
  hint with the OpenCode 2 installer command.
  Both are the existing flow on the user's click; AgentPier never moves an
  installation to OpenCode 2 by itself. Until then OpenCode sessions are refused with
  the existing "update required" message.
- Before an account's first start with OpenCode 2, AgentPier copies the account's
  OpenCode data folder aside once (name carries the date), also for the owner's
  built-in local profile (`~/.local/share/opencode`). "First start" means a database
  that OpenCode 2 has not migrated yet; one already migrated outside AgentPier is not
  copied. A copy that fails refuses the start and says why. AgentPier never
  deletes the copy by itself, and the owner can delete it (owner's decision,
  2026-12-29): the account's OpenCode entry lists each copy with its date, size and
  path and offers **Delete** behind the usual confirmation. Where exactly the list
  sits is the builder's call (existing components, both languages, search index). The
  start message and `docs/cli-updates.md` name the path too. Only the
  data folder is copied, unless the probes show the migration rewriting config or
  state.
- Existing AgentPier sessions keep their stored native session id: the migration keeps
  the ids, so resume passes the same id. A session still running OpenCode 1 when
  AgentPier is updated keeps its terminal and shows the existing **CLI out of date**
  notice; its chat features return with a reload, which starts OpenCode 2.
- Release notes get an upgrade note: OpenCode 1 is no longer supported, data is
  migrated on first start, there is no way back except the copy.

### Other surfaces

- Pipelines: `opencode run --format json` stays; event parsing is checked against
  2.7.0 output.
- MCP management, plugin management and account login keep their screens; parsers for
  `auth list`, `mcp list` and `plugin list` are rewritten for the new output, or read
  the API where a session is running. `mcp debug` leaves the setup steps.
- Sandbox: the nono needs of OpenCode are measured again (`docs/sandbox.md`,
  `tests/matrix/nono-opencode-needs.test.js`); the server's loopback listener and the
  absence of plugin installs are the expected differences.
- Docs: `docs/cli-updates.md` (minimum table, the OpenCode 2 section), `coding-clis.md`,
  `cli-mcp-qualification.md`, `sandbox.md`, `agentbus.md`, `chat-observability.md`,
  `architecture.md`, both READMEs where they name OpenCode versions.

### Tests

Real-CLI contract tests and TUI probes move to OpenCode 2. The API client gets
integration tests against a fixture server that speaks the recorded shapes, and one
real-CLI test with the loopback model provider (as in the spike) covering launch,
prompt, live reply, history, reload and two accounts side by side. OpenCode 1
fixtures and tests go with the code they covered.

## Order of work

One branch and one pull request (main cannot support half of each line):

1. Settle the "not verified yet" list with throwaway probes; update this document.
2. Launch: server plus terminal UI, chosen session id, binding, stop, reload.
3. API client: activity, live reply, history, prompt.
4. Requests, model, revert, subagents, attachments.
5. Tools as MCP, AgentBus registration and wake.
6. Installer, version rule, data copy, login and management parsers.
7. Pipelines, sandbox, removal of OpenCode 1 code, docs, real-CLI qualification.

## Left to the builder

Module layout, how the two processes share the tmux session, the client's reconnect
policy, fixture formats, and every decision the unverified list settles without
changing what a user sees.
