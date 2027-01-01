# Testing AgentPier

Tests are organized by the invariant they exercise. Temporary profiles, repository fixtures and local application servers must never use the developer's real `.data`, CLI profiles, credentials or tmux sessions.

## Test strategies

| Strategy    | Directory           | What it proves                                                                                                                                                                                          |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Property    | `tests/property`    | Route identity round trips, invalid encoded IDs, Unicode name preservation, control/length rejection, HTTPS host normalization, URL confusion rejection and cross-host clone isolation.                 |
| Matrix      | `tests/matrix`      | Native argument and profile configuration across CLI, launch mode, local/managed profile and login/work; API-key login restrictions; Shell isolation; platform/architecture/npm installer availability. |
| Blackbox    | `tests/blackbox`    | Public HTTP persistence across restart, origin and malformed-input boundaries, secret redaction, private file exclusion and an isolated Shell lifecycle.                                                |
| Unit        | `tests/unit`        | Parser, route, security and pure runtime contracts, with inert text fixtures where needed.                                                                                                              |
| Integration | `tests/integration` | Real filesystem persistence, native adapter protocols, isolated subprocesses, local HTTPS Git transport and HTTP/WebSocket boundaries.                                                                  |
| Browser     | `tests/browser`     | User-visible flows, keyboard and pointer interaction, mobile layouts, deep links, terminal transport and reconnect.                                                                                     |

Run a strategy directly:

```sh
node scripts/test.mjs unit
node scripts/test.mjs integration
node scripts/test.mjs property
node scripts/test.mjs matrix
node scripts/test.mjs blackbox
```

Run all Node strategies together:

```sh
npm test
```

`scripts/test.mjs` discovers `*.test.js` files under `tests/` of the checkout it belongs
to, never of the current directory. Discovery skips `node_modules`, `dist`, `.git` and
nested `.worktrees` folders and does not follow symbolic links, so a run in one
worktree never collects a sibling worktree's tests. Source scans in tests resolve their
folders from `import.meta.dirname` for the same reason. Parallel runs in different
worktrees must also write their logs to different files: a shared log path mixes one
run's failures into another's report.

With `AGENTPIER_TEST_TIMEOUT_MS` (CI and local checks set it) every test file gets that
per-test ceiling. A file whose tests need longer, such as a native package build or
real CLIs in the matrix, declares its own in its first lines,
`// test-runner-timeout-ms: 600000`, and `scripts/test-runner.mjs` runs it in its own
class with the longer ceiling. Load-sensitive checks assert outcomes, not wall-clock
ratios: a step that must not wait is given a poll too long for any test, and race
tests interleave the competing step deterministically through a test seam.

node:test enforces that ceiling on the test file's own event loop, and its runner waits
for a file's process and output without a limit. Three stalls therefore never time out:
a synchronous call that does not return (`execFileSync` without `timeout`), an exit
handler that blocks, and a process the file started that keeps the file's output open
after the file ended. With the ceiling set, the runner's reporter also watches every
running file (`scripts/test-stall-watch.mjs`): one without any test starting or ending
for twice the ceiling (at least a minute) is reported on stderr as
`STUCK TEST FILE: <file>` with its unfinished test and its process tree (the child a
synchronous call waits on is in it), on macOS also with the call graph of up to three
of those processes (`sample`, one second), and those processes are killed. The file then
fails by name and takes part in the retry; when no process is left to kill, the runner
ends the run instead. A synchronous child process in a test still gets its own
`timeout`, which fails faster and with the command's output. Listing, sampling and
killing block the runner for seconds; the watch starts every running file's limit
again afterwards, so that time is never read as a second stall.

A file whose process ends by a signal or an exit code while none of its tests failed
(a crash, a kill from outside, an exit in the middle of a test) fails with nothing but
`test failed` in the readable report. The runner adds
`ENDED WITHOUT A FAILING TEST: <file> (signal <name>)` or `(exit code <n>)`, so the
log says what ended it.

With the ceiling the runner also ends every file with `--test-force-exit` and loads
`tests/helpers/forced-exit-collect.js` into it. `process.exit()` joins V8's worker
threads before it releases the heap; a concurrent compile that waits there for a
garbage collection of the main thread never ends, and the file's process stays after
all its tests passed (seen for files that end right after allocating large buffers).
The helper runs a full collection in the exit handler, so no thread is left waiting
for one.

The contract steps of `assistant-runtime.yml` call `node --test` directly, with
`--test-force-exit`: since Node 24 a file whose timed-out test left a handle open (a
Gateway socket, a timer) otherwise never exits and holds the job until its timeout.

Telling a project folder's Git work tree apart from a plain folder runs
`git rev-parse` with a 3 s limit, after which the request fails with 409. Under the
parallel files of a full run that limit can pass, so `scripts/test-runner.mjs` sets
`AGENTPIER_GIT_DISCOVERY_TIMEOUT_MS` to 20 000 for its test files unless the
environment already sets it. A test of the timeout itself sets its own value.

## Reproduce and shrink a generated failure

`tests/helpers/property.js` configures fast-check with seed `20260906` and 100 runs by default. Individual properties can request a smaller count for more expensive operations. Shrinking remains enabled: a failure includes its seed, replay path and minimized counterexample.

```sh
FC_SEED=123456 FC_RUNS=500 node --test tests/property/*.test.js
```

Replay exactly one failed property using the seed and path printed by fast-check:

```sh
FC_SEED=123456 FC_PATH='0:1:2' node --test \
  --test-name-pattern='generated public session' tests/property/routes.test.js
```

The path above is illustrative; use the actual failure's path. Restrict replay to the affected test because a path belongs to one property's generated values. `FC_RUNS` accepts 1–10000. A failure should become a targeted regression when it reveals a stable edge case, while the generated property remains in place.

Generated tests assert observable invariants rather than reproducing parser regular expressions. A valid route preserves its identity; an invalid clone origin cannot create a destination; secrets do not occur in public metadata or error messages. All credential strings are inert fixture values. Invalid clone properties fail validation before Git or network activity.

## Isolated application fixture

`tests/helpers/application.js` exports `applicationFixture(t)`. It starts the real application on a loopback ephemeral port with separate temporary `home` and `data` directories. Its request helper sends the correct same-origin header by default and supports deliberate foreign or absent origins. `restart()` closes the entire application and creates a new instance over the same fixture data.

Cleanup stops only sessions from this application's private store, closes application resources, kills only the tmux server whose socket is derived from the fixture's unique data directory, and removes that socket directory, the `/tmp/agentpier-*` socket folders of its local brokers (requests, session MCP, SSH, memory, AgentBus) and the fixture files. It never targets the default tmux server. Cleanup is registered before startup completes and is idempotent. Explicit fixture disposal is available for cleanup assertions. A startup or cleanup step still pending after 30 s is named on stderr (`applicationFixture: still waiting on application.close() after 30 s`), so a test that times out inside its fixture says what the fixture was waiting on.

`npm test` and the other strategy scripts give every run a private temp folder (`/tmp/ap-XXXXXX`, set as `TMPDIR` for the test files) and remove it afterwards, so a leaked fixture cannot fill the shared temp folder; a test that lists a huge temp folder slows down for everyone. The folder stays short because Unix socket paths built inside it must fit the 104-byte limit on macOS. Caches meant to outlive a run, such as the downloaded MCP Python toolchains, use `AGENTPIER_TEST_SHARED_TMPDIR`, the original temp folder. Test files still remove what they create, so direct `node --test` runs stay clean too.

Every test process also inherits `AGENTPIER_TEST_RUN=<id>`; the assistant runtime passes it on to the Gateway, whose environment is otherwise curated. When a test file group ends, the runner looks for processes that carry the marker or the run's temp folder in their environment, command line or working folder (`scripts/test-process-sweep.mjs`). Each one is printed as `LEAKED PROCESS (stopped): <pid> <command>` and stopped: its whole process group when every member belongs to the run, otherwise the process alone, first with SIGTERM and then with SIGKILL. A leak fails the run so that the fixture gets fixed. `AGENTPIER_TEST_ALLOW_LEAKS=1` still reports and stops leaks but keeps the status, for local diagnosis only. Processes of other runs, worktrees and the owner's sessions never carry the marker and are never touched.

The tmux safety net (`tests/helpers/tmux-reaper.js`, loaded by the runner and by the application fixture, so also in direct `node --test` runs) kills each test tmux server when its process exits. A process killed by a signal or a timeout cannot do that, so every server is also recorded in `/tmp/agentpier-test-tmux-<uid>/`; the next test process that loads the reaper stops recorded servers older than an hour and removes their socket folders. Only private `/tmp/agentpier-*` sockets recorded by tests are touched.

Composer orders are written under one writer lock per user, `/tmp/agentpier-composer-writes-<uid>/writer.sqlite`, which the server and the helper in every CLI session share on purpose. A test must never hold it: a running AgentPier on the same machine would wait for the test. `tests/helpers/composer-writes.js` (imported by the application fixture, the Autopilot store tests and `playwright.config.js`) gives each test process a lock folder of its own through `AGENTPIER_COMPOSER_WRITES_DIR`, which child processes inherit. Without that variable the helper refuses to take the lock in a process of Node's test runner (`ORDER_TEST_LOCK`), so a test that forgets the import fails instead of sharing the lock; `tests/unit/composer-writes-isolation.test.js` covers both.

Fixtures that start long-lived or signal-ignoring processes register them with `guardProcess(t, child, { group })` from `tests/helpers/process-guard.js`: the test's `t.after` sends SIGTERM and then SIGKILL, and a process still registered when the test process exits (after a failure, timeout or `process.exit`) is killed outright. `GuardedRuntimeSupervisor` from the same helper guards every Gateway a contract test starts. Stopping it also waits (up to 10 s, then SIGKILL) for the OpenClaw worker processes (`openclaw/dist/**/*.worker.js`) the Gateway had when the stop began, so a contract can remove its data directory right after `runtime.close()`; exec commands, such as a background exec that outlives a restart on macOS, are left alone. A fixture that uses the assistant graph's own supervisor gets the same wait from `guardRuntimeWorkers(runtime)`.

Tests that start the real Codex use `tests/helpers/codex-cli.js`. On startup Codex syncs its curated plugin marketplace with `git ls-remote` and `git fetch` of `github.com/openai/plugins` into `CODEX_HOME/.tmp/plugins`; a test that ends Codex before that finishes leaves the Git processes behind and the leak sweep fails the run. `CODEX_NO_PLUGIN_SYNC` (`-c features.plugins=false`) turns the sync off, and `runCodex(t, args, { cwd, env })` adds it, closes stdin, starts Codex as its own process group and stops the whole group at its timeout and when the test ends.

Only a persistent instance writes its marked block into `~/.ssh/config` (for bare
`ssh <alias>` in sessions with an SSH agent). Dev runs (`AGENTPIER_DEV=1`) and data folders
under the temp folder (test servers, `applicationFixture`) never do. A separate spike or
review instance with its own data folder outside the temp folder sets
`AGENTPIER_SSH_USER_CONFIG=0`; otherwise it adds its own block, keyed by its data folder,
which `npm run ssh-config:remove` with that instance's `AGENTPIER_DATA_DIR` takes out
again. A block whose data folder was deleted stays harmless.

The Shell lifecycle test launches a local shell with the fixture's empty home. It exercises HTTP creation, restart persistence, rejection of deletion while running, explicit stop and deletion. It sends no shell input and invokes no coding model. The helper requires Node, Git and tmux prerequisites used by the application itself.

## Matrix interpretation and remaining gaps

The opt-in tests below that start an installed Claude Code, Codex or OpenCode run by hand
with the switches shown. The [CLI canary](#cli-canary) runs those listed in
`scripts/cli-canary/targets.mjs` daily against the newest releases. A test that needs a
signed-in account, such as the one for plan limits, is not among them; the
[login check](#login-check) uses one on a person's own computer.

The installed Codex reload compatibility test is opt-in:

```sh
AGENTPIER_TEST_CODEX_BIN=/absolute/path/to/codex node --test tests/integration/codex-remote-reload-native.test.js
```

It starts the real TUI and owned app-server in disposable profiles on a private tmux
socket, using only a synthetic loopback model provider. Both normal and YOLO sessions
must retain their conversation, model, permissions and attachment access across a
reload, then accept a message through the Chat HTTP endpoint without a hook receipt.
Without the executable variable these cases are reported as skipped.

Two activity checks are opt-in as well. The first starts the installed Codex through
the request bridge in the same isolated way and checks that its turns reach the
session activity; the second runs the installed Claude Code in a temporary HOME on a
private tmux socket against a local mock of the Messages API (no account, no model
calls) and checks the activity hooks for a turn, a background shell, Esc and exit. The
same switch runs the plan approval contract: Claude Code starts in plan mode, the mock
writes a plan file and calls `ExitPlanMode`, and a PermissionRequest hook answers
with AgentPier's own plan answer. Each approval must leave plan mode without Claude's
"Ready to code?" dialog, and Keep planning must stay in plan mode:

```sh
AGENTPIER_TEST_CODEX_BIN=/absolute/path/to/codex node --test tests/integration/codex-activity-native.test.js
AGENTPIER_CLI_HOOK_CONTRACT=1 node --test tests/integration/claude-activity-hooks-contract.test.js
AGENTPIER_CLI_HOOK_CONTRACT=1 node --test tests/integration/claude-plan-approval-contract.test.js
```

The question check asks the installed Codex questions it does not wait for (`request_user_input_async`), signed out against a local model. It compares AgentPier's answer with the one Codex's own terminal sends, and covers an answer while Codex works, a second browser's answer, a message that replaces the question, a server restart and a session reload:

```sh
AGENTPIER_TEST_CODEX_BIN=/absolute/path/to/codex node --test tests/integration/codex-question-native.test.js
```

The answer stop contract sends chat messages through AgentPier's own launch and delivery
to each installed CLI, signed out against a local mock provider, and stops the answer: in
mid-text, before the first word, with messages waiting, and with an open approval or
question card. The turn must end, its text and the note must stay in the chat, and each
waiting message must reach the model once, as a message of its own. A message sent while
the CLI writes, for Codex also from the terminal, must leave the text before it in its
place, for Codex also after a reload and a restart of AgentPier:

```sh
AGENTPIER_CLI_HOOK_CONTRACT=1 node --test tests/integration/answer-stop-claude.test.js
AGENTPIER_TEST_CODEX_BIN=/absolute/path/to/codex node --test tests/integration/answer-stop-codex.test.js
AGENTPIER_TEST_OPENCODE=/absolute/path/to/opencode node --test tests/matrix/opencode-real-answer-stop.test.js
```

Reading plan limits is checked against the installed CLIs with the signed-in account of
the shell that runs the test, so only the owner of that account runs it, never the CLI
canary, which only looks for the fixed texts of these answers in the binaries. It takes no
model turn:

```sh
AGENTPIER_TEST_CLAUDE_LIMITS=1 AGENTPIER_TEST_CODEX_LIMITS=1 node --test tests/integration/plan-limits-native.test.js
```

The GitHub MCP server contract for agents is opt-in as well. It starts the pinned
`github-mcp-server` with each level's arguments against a fake GitHub Enterprise API
on loopback (`GITHUB_HOST=http://127.0.0.1:<port>`), lists the tools of both levels,
calls one with a test token and checks that the token never appears in a result or
the server's log output:

```sh
AGENTPIER_GITHUB_MCP_BINARY=/absolute/path/to/github-mcp-server node --test tests/integration/github-mcp-contract.test.js
AGENTPIER_GITHUB_MCP_CONTRACT=1 node --test tests/integration/github-mcp-contract.test.js
```

The second form downloads and checks the pinned release into a temporary folder first.
Without either variable the test is reported as skipped.

The model door contract is opt-in too. `tests/integration/model-vault-e2e.test.js`
always runs a real vault daemon, unprivileged, with provider keys moved into it, a
loopback fake provider, nono with curl (and Claude Code, where the CLI contract runs), server and vault restarts, a down
vault and a sweep of the data directory for the key. With the switch it also runs the
installed Claude Code, Codex and OpenCode, each launched as AgentPier launches them,
against OpenRouter, Z.ai, an endpoint with its own key header, an adapter route and a
catalog-provider account through the model door; a CLI that is missing or below its
minimum version is skipped. The door's unscaled long cases (a 9-minute answer head
against the real daemon's bounds) take about nine minutes and run only on request:

```sh
AGENTPIER_CLI_MODEL_DOOR_CONTRACT=1 node --test tests/integration/model-vault-e2e.test.js
AGENTPIER_LONG_TESTS=1 node --test tests/integration/model-door-load.test.js
```

The Deepgram live dictation contract is opt-in too. It streams a second of a quiet tone
through `DictationService` to Deepgram's real live endpoint and expects a clean
close after `CloseStream`. It uses only a key of its own, never a key stored in
AgentPier, and is reported as skipped without one:

```sh
AGENTPIER_DEEPGRAM_TEST_KEY=... node --test tests/integration/dictation-deepgram-live.test.js
```

### Agent service keys in the key vault

The bot tokens of agents' own bots, the Deepgram key and the Brave key in the key vault
([ADR 0014](adr/0014-agent-service-keys-in-the-vault.md)) are tested against fakes
only; every key in these tests is a word string built at run time:

- unit: `vault-forwarder-upgrade.test.js` (the WebSocket pass-through and its end
  paths), `vault-forwarder-bounds.test.js` and `vault-token-wire.test.js` (kinds,
  budgets, the 8-character minimum), `door-rules.test.js`, `service-door.test.js`
  (every step of the check order with all three token carriers), `service-access.test.js`,
  `service-keys.test.js`, `native-telegram-vault.test.js`,
  `speech-deepgram-vault.test.js`, `web-search-brave-vault.test.js`,
  `key-storage-view.test.js`, `service-key-storage-line.test.js`,
  `telegram-door-inputs.test.js` and `vault-websocket.test.js`, plus door cases in the
  OpenClaw and Hermes compiler tests against the golden fixtures
  `openclaw-golden/telegram-door.json`, `openclaw-golden/web-search-door.json`,
  `hermes-door-golden/telegram-door-bot.txt` and `hermes-door-golden/brave-door-search.txt`;
- integration: `service-door-broker.test.js` (the broker's routing),
  `service-vault-wiring.test.js` (the move against the real vault daemon,
  unprivileged), `dictation-vault.test.js` (dictation and talk turns through the
  vault's WebSocket against a `ws` fake) and `service-door-e2e.test.js`: a real
  forwarder and broker, the real stores and both runtimes' compiled configurations
  against the fakes of `tests/helpers/fake-service-upstreams.js` (a Bot API with a
  scaled long poll, Deepgram and Brave), with a stopped vault, a removed record, a
  closed broker and a sweep of the data directory, the compiled files and the logs.

The opt-in contracts have door cases, and the contract run of the `Assistant runtime`
workflow (run 48272785381, 2026-12-09, Linux, the pinned OpenClaw and Hermes of that
workflow) passed them against loopback fakes, not against the real service door, the
real vault or the real Telegram, Brave and Deepgram:
`assistant-telegram-senders-contract.test.js` ("door values: a 43-character token part
and a per-account apiRoot": OpenClaw accepts a bot token with 43 characters after the
id, polls only the account's own `apiRoot`, and a voice note reaches the Deepgram
loopback address with the door token),
`assistant-web-tools-compiled-contract.test.js` ("a Brave key in the key vault searches
through a loopback door address": OpenClaw's Brave plugin sends a search to a loopback
`http:` base URL) and `hermes-telegram-bots-contract.test.js` (Hermes runs a bot with a
door-shaped token and calls none of `setWebhook`, `logOut` or `close` while polling).
They do not cover OpenClaw copying `models.providers.deepgram` into the agents'
`models.json`, the TLS path of the WebSocket upgrade, or any turn through the real door
and a real vault daemon. They run with the variables of their
[qualification](assistant-telegram-senders-qualification.md).

Before a release that ships this change, the final key vault test checks with real
runtimes and a real vault daemon, on OpenClaw 2026.11.13 and Hermes 0.23.5:

- each runtime receives and answers a Telegram message, a photo and a voice note
  through the service door;
- Brave search on both (Hermes with `agentpier-brave`);
- the bots' update offsets after the move (updates pending at the move may repeat or
  be skipped once on OpenClaw);
- the token-format and method assumptions: both runtimes accept a bot token whose
  part after the bot id has 43 characters, and call neither `setWebhook`, `logOut`
  nor `close` while polling;
- OpenClaw's Brave plugin accepting the loopback `http:` door URL, OpenClaw copying
  `models.providers.deepgram` into the agents' `models.json`, and
  `request.allowPrivateNetwork` letting voice notes reach the Deepgram door;
- dictation and a 30-minute talk session through the vault, which also covers the TLS
  path of the WebSocket upgrade to Deepgram;
- vault and server restarts in between;
- export → a start in file mode → a voice note on OpenClaw (the `models.json` scrub of
  the Deepgram door entry runs only in vault mode);
- OpenClaw using the per-account `apiRoot` for file downloads too, not only for Bot
  API calls;
- the Brave plugin's schema accepting `webSearch.baseUrl` (the Gateway starts);
- a sweep of the data directory, both runtime homes and the logs for the three keys.

### MCP headers in the key vault

The header values of remote MCP servers in the key vault
([ADR 0015](adr/0015-mcp-headers-in-the-vault.md)) are tested against fakes only; every
value in these tests is a word string:

- unit: `vault-forwarder-multi.test.js` (multi-record forwards and their refusals, the
  16-character reflected rule, the kind's budget), `vault-token-wire.test.js` and
  `vault-token-files.test.js` (the kind's placement rule, the 2000-record limit),
  `vault-forwarder-upgrade.test.js` (no upgrade for the kind), `mcp-header-rules.test.js`,
  `mcp-header-markers.test.js`, `mcp-proxy-vault.test.js` (the proxy route through an
  in-process forwarder against `tests/helpers/fake-mcp-upstream.js`: three headers,
  SSE, redirects, every failure answer, dropped client credentials, the log lines),
  `mcp-inputs-vault.test.js` (both agent compilers), `mcp-header-storage-line.test.js`,
  `runtime-proxy.test.js` and `proxy-access.test.js`;
- integration: `mcp-header-vault.test.js`, `mcp-header-save.test.js` and
  `mcp-header-vault-wiring.test.js` (the move, saves, an older vault, the take-in, a full
  vault, a missing record and the start wiring against the real vault daemon,
  unprivileged), `cli-mcp-vault.test.js` (proxy entries in temporary CLI homes, no
  adoption of proxy entries, the sandbox port), `runtime-proxy-host.test.js` (the proxy
  as a host service), `mcp-server-backup-crafted.test.js` (a marker through a backup and
  restore) and `mcp-header-door-e2e.test.js`: the real store, `McpHeaderVault`, the
  start's move, the host proxy, the CLI reconciler and both agent compilers with an
  in-process forwarder and fake MCP servers; all three CLIs, the Gateway and a Hermes
  agent reach a Streamable HTTP server with three headers and an SSE server, a
  same-origin redirect is followed and a foreign one refused, a stopped forwarder and a
  removed record answer 502, and a sweep of the data directory, the home, the compiled
  files and the logs finds no value.

The opt-in `cli-mcp-contract.test.js` ([CLI MCP qualification](cli-mcp-qualification.md))
writes a proxy-shaped entry for each installed CLI and checks that the CLI accepts and
lists it; it calls no tool through the proxy.

Before a release that ships this change, the final key vault test checks with a real
vault daemon:

- a real remote MCP server over Streamable HTTP and one over legacy SSE, each with
  several headers, through the vault over TLS;
- Claude Code, Codex and OpenCode each calling a tool through the proxy against such a
  server, from a session and from a terminal while AgentPier runs;
- OpenClaw and a Hermes agent each calling a tool through the proxy for a header
  server;
- a long quiet event stream against the 15-minute idle bound, and the client
  reconnecting;
- a sandboxed session on Linux reaching the proxy port;
- vault and server restarts in between, and a proxy port taken at start;
- export → a start in file mode → the CLI entries back with plaintext headers;
- a sweep of the data directory, the CLI files, the runtime homes and the logs for the
  header values.

### MCP OAuth logins in the key vault

The OAuth logins of MCP servers in the key vault
([ADR 0016](adr/0016-oauth-logins-in-the-vault.md)) are tested against fakes only:
`tests/helpers/mcp-oauth-test-server.js` serves an MCP server and its authorization
server on loopback HTTP (the record's origin rule allows http on a loopback host, and
the token endpoint follows that rule), and every token in these tests is a word string:

- unit: `vault-token-wire.test.js` and `vault-token-files.test.js` (the record rules,
  version 2, the put and the daemon's rewrite), `vault-forwarder-renew.test.js` (the
  renewal: the 60-second window, one renewal per ref, the budget of 8, the time and size
  caps, rotation, a missing `expires_in`, terminal and transient answers, a record
  removed or replaced meanwhile, `renew-not-stored`, no redirect, no token in log or
  audit lines), `vault-forwarder-oauth.test.js` (placement, the generation and renew
  headers, waiting forwards and their budget, the reflected refresh token, a client
  leaving during a renewal), `vault-forwarder.test.js`, `vault-forwarder-upgrade.test.js`
  (no WebSocket for the kind), `vault-agent-server.test.js` and `vault-manifest.test.js`
  (protocol 8 and later, the new file), `mcp-login-rules.test.js` (bindings, tokens, file
  reasons), `mcp-proxy-login-vault.test.js` (path (c) through an in-process forwarder:
  the retry with the renew header, two clients renewing once, every answer, no CLI
  access, dropped headers, log lines, a file login its renewal moved),
  `vault-export-tokens.test.js`, `mcp-login-storage-line.test.js`,
  `mcp-oauth-status-render.test.js` and `vault-status.test.js`;
- integration: `mcp-oauth-agentpier.test.js` (the recorded grant, the seal's checks, a
  login file of the previous version, tokens over a stale marker, no server renewal of
  a marker); against the real vault daemon, unprivileged: `mcp-login-vault.test.js`
  (seals, failed and unproven puts, renewals racing a seal, stale markers, reasons,
  status, logout, removal, a changed URL, the adapter), `mcp-login-vault-wiring.test.js`
  (the start's move, agents off, the reconciliation waiting for a seal, a missing and
  an unreadable login file, an older vault, take-in), `token-backend-vault.test.js`,
  `vault-forwarder-daemon.test.js`, `vault-token-move.test.js` and
  `mcp-login-vault-e2e.test.js`: a login made in AgentPier used through the real daemon,
  rotation across renewals, one shared renewal, a stale token after a 401, a transient
  and a terminal failure, a daemon restart keeping the rotated token, a login made
  before this change moving at its next renewal with that request answered, and a
  sweep that finds no token outside the vault.

What no run verified: real OAuth MCP servers (their rotation behaviour, how they handle
`resource`, and the error bodies of their token endpoints) and a hard kill (SIGKILL) of
the vault in the middle of a renewal. Before a release that ships this change, the
final key vault test checks with a real vault daemon (protocol 8 or later, `install` run
again):

- a login made before the update stays a file ("it moves when the login is next
  renewed") and moves after its next renewal, while an agent's tool call that triggered
  it is answered;
- a new login to a real OAuth MCP server with rotating refresh tokens lands in the
  vault (**In the key vault**), and `mcp-oauth.json` holds no token;
- an agent (OpenClaw and Hermes) calls a tool through the proxy across at least two
  renewals, and a server that sends `resource` keeps working;
- a revoked login (revoked at the provider) reads **Login required** and the agent
  gets 401 `agentpier_login_required`; a new login replaces the record;
- a stopped vault answers 502 `agentpier_vault_unreachable`, and the login works again
  once it runs;
- the vault killed (`kill -9`) during a renewal, restarted, and the login checked: it
  either works or reads **Login required**;
- logout and deleting the server remove the record (`vault.mjs status` counts);
- export → a start in file mode → the login back as a file and working;
- the vault's audit log has `token-renew` lines without a token, and a sweep of the
  data directory, the runtime homes and the logs finds no token.

### Email passwords in the key vault

Email passwords in the key vault ([ADR 0017](adr/0017-mail-passwords-in-the-vault.md))
are tested against fakes only: `tests/helpers/fake-imap-server.js` and
`tests/helpers/fake-smtp-server.js` serve IMAP and SMTP with TLS from a test CA;
`tests/helpers/vault-mail-fixture.js` serves the mail relay in-process with scripted
servers and a plain loopback transport; the store tests run the vault's agent server
and relay in-process; only `vault-mail-daemon.test.js` spawns the real daemon,
unprivileged (`tests/helpers/vault-daemon-fixture.js`). Every password in these tests is built at run time from plain
words.

- unit: `vault-mail-files.test.js` (the record, its bounds, `same` and conflict, 8
  revisions, the record limit, removal), `vault-mail-wire.test.js` (socket path,
  request line, failure lines and codes), `vault-mail-imap.test.js` and
  `vault-mail-smtp.test.js` (both sign-in state machines: `AUTHENTICATE PLAIN`,
  `LOGIN` literals, `AUTH PLAIN`, `AUTH LOGIN`, STARTTLS, refusals, exact tags, the
  `PREAUTH` greeting, the filtered `EHLO` answer, the 8 KiB line reader, user names and
  passwords byte for byte), `vault-mail-relay.test.js` (the relay over real TLS against
  the fake servers through the `transport` seam of `serveMailRelay`: every failure
  code, the request, line and time limits, clear text after STARTTLS, bytes right after
  the sign-in, a record removed during a session, the 33rd connection, idle and hard
  limits, clients leaving early, no host, user or password in audit or log lines),
  `mail-password-backend.test.js`, `mail-storage-line.test.js` (English and German
  copy), `vault-export-mail.test.js`, and the extended `mail-connection-options.test.js`,
  `mail-account-form.test.js`, `vault-agent-server.test.js` (protocol 9, the mail
  messages), `vault-command.test.js`, `vault-command-export.test.js`,
  `vault-status.test.js`, `vault-manifest.test.js` and `assistant-tool-errors.test.js`;
- integration: `mail-vault-store.test.js` (saves, bound user names, plain-text accounts,
  a stopped vault, a failed commit, an account edited during an open connection,
  removal, **Test connection**), `mail-vault-move.test.js` (the first start's move and
  its failures, a crash between put and commit, the wiring),
  `mail-relay-connection.test.js` (list, send and test through the relay with no
  password in the server, every code, `MAIL_BUSY`, `MAIL_VAULT_UNREACHABLE`),
  `vault-mail-daemon.test.js` (the spawned daemon binds and serves the mail socket; it
  cannot be given the test CA, so it covers records, `unknown-record` and
  `unreachable` only), and the extended `mail-backup.test.js` and
  `mail-account-store.test.js`.

What no run verified. Before a release that ships this change, the final key vault
test checks with a real vault daemon (protocol 9, `install` run again):

- real providers' sign-in quirks: Gmail and Microsoft 365 app passwords, Exchange
  `LOGIN`, Dovecot, Postfix, Exim;
- servers that change their capabilities after the sign-in in unusual ways;
- a real send through SMTP with the relay answering `EHLO`, and a sent copy saved;
- large attachments through the pipe, read and sent;
- the update: before `install` is run again the accounts read "Password stays a file:
  the installed key vault is too old and must be set up again."; after it and a
  restart, existing password files move into the vault and `mail/passwords/` holds none;
- a stopped vault gives `MAIL_VAULT_UNREACHABLE` and mail works again once it runs;
- `export` on a real installation writes the passwords back and mail works in file
  mode; `remove` refuses while mail records remain;
- the vault's audit log has `mail-relay` lines without a host, user or password.

### The vault access key

The access key of vault protocol 10 and the session side before it
([ADR 0018](adr/0018-vault-use-protection.md)) are tested with a spawned vault daemon,
unprivileged, and real OpenSSH where the suites already use it:

- unit: `vault-access-wire.test.js`, `vault-access-key.test.js` (modes, links, owner,
  length, concurrent creation), `vault-access.test.js` (re-probe, `refused`,
  `standing`, no key in errors), `vault-access-gate.test.js` (audit rate limit),
  `vault-agent-server.test.js`, `vault-relay.test.js`, `vault-mail-relay.test.js`,
  `vault-forwarder-access.test.js` (each socket without, with a wrong and with the
  right key, the deadline, no key in audit or log, the forwarder strips it),
  `vault-client-access.test.js`, `vault-access-install.test.js` (install registers the
  digests, skips and keeps), `ssh-call-agent.test.js`, `backup-access-key.test.js` and
  `ssh-session-grants-guard.test.js` (no session launch names the key folder, the SSH
  store, the session records, the enrollment or a vault socket);
- integration: `ssh-vault-status.test.js` (the notice states), `vault-daemon.test.js`
  (`ssh -o IdentityAgent=<vault socket>` is refused), `ssh-session-relay-openssh.test.js`
  (a session admitted for one access cannot sign in as another) and
  `ssh-session-agent-openssh.test.js` (the server's own `ssh` through the call agent).

Before the release, the release candidate is tested on a Linux VM and then on macOS
with a real installed vault: after the update and before `install`, everything works
against the protocol-9 vault and the notice says that the vault does not check who uses it yet, with the setup command and the reload hint; after it, without restarting AgentPier, `vault.mjs status` shows `access key       registered, known to the running vault` and the notice is gone after a page reload; from inside a sandboxed session
every vault socket, the SSH store and another session's capability are tried and
refused; **Test connection**, the SFTP tools, plain `ssh`, `sftp` and `scp` and the
manual helper work.

### Android devices

Tests of Android devices never start Google's emulator or adb. `fakeAndroidSdk()` from
`tests/helpers/fake-android-sdk.js` builds a disposable SDK whose `emulator` and `adb`
are launchers for `tests/fixtures/fake-emulator.mjs` and `tests/fixtures/fake-adb.mjs`:
real child processes that hold real loopback ports, boot after a moment, save a
snapshot on `emu kill` and can be told to hang, die, crash or ignore the kill request
(`sdk.behaviour({ mode })`). `installFakeSdk()` puts that SDK into a data folder as a
finished installation leaves it, and `freeDevicePorts(pairs)` gives a test its own adb
server port and console ports, so no test uses AgentPier's device ports (47600 to 47621) or adb's default port 5037; the fake adb refuses to run on 5037. The fakes are
Node scripts, so a running fake's executable is the node binary: pass
`identity: sdk.identity` to `EmulatorSource` and `AdbClient`, which reports the launcher
below the SDK as `processIdentity` does for the native executables. `sdk.launches()`,
`sdk.calls()`, `sdk.emulators()` and `sdk.servers()` show what the code under test
started, and `await sdk.cleanup()` in `t.after` returns every pid a fake recorded so the
test can assert that none is alive. For the device tools the fake adb also answers
`exec-out screencap -p`, `exec-out uiautomator dump /dev/tty`, AgentPier's overview
helper once its file was pushed (`tests/fixtures/fake-overview-helper.mjs` prints the
same screen in the helper's wire format, written independently of the server's
parser; `behaviour({ overview: "no-window" })` makes it decline), `install`, `push`, `pull`
and the shell commands AgentPier builds (`input`, `am`, `pm`, `cmd package`, `logcat`,
`stat`, `pidof`, `wm size`) as the pinned emulator answered them
(`tests/fixtures/fake-android-device.mjs`): what was typed, tapped, installed and
pushed is in `<state>/device-<serial>.json` and `<state>/files-<serial>/`, and nothing
of a command is ever run on the host. The fake adb server also answers adb's own
protocol (`host:transport:<serial>`, then `localabstract:scrcpy_<id>`), and
`adb shell CLASSPATH=… app_process / com.genymobile.scrcpy.Server …` runs
`tests/fixtures/fake-scrcpy-server.mjs`: a stand-in for scrcpy's server that speaks its
wire format (the handshake, a session, a config packet and frames; touches, keys, the
clipboard with its acknowledgement and a paste into the fake's focused field), written
independently of the product's encoders and parsers. So a video session, the owner's
live touches and typing through the clipboard run in the ordinary suites
(`tests/helpers/fake-device-service.js`; `behaviour({ scrcpy: … })` makes the helper
slow, silent, deaf to pastes and so on). `tests/helpers/device-actions-fixture.js` runs the
device actions on a source in memory whose adb answers a test scripts. Browser specs
decode real H.264 in the browser: `tests/helpers/h264-fixture.js` writes a small valid
stream (key frames of plain bands, delta frames that change nothing).

One native contract runs the real pinned emulator, in two tests. The first creates a
device, boots it cold, stops it, boots it from its snapshot, kills it, boots it cold
again, resets and removes it, and checks that `~/.android` is unchanged, that every
listening socket of its processes is on loopback and none is port 5037, and that no
process is left. The second runs every device action once through the device service:
a screenshot, the UI overview (read by the helper on the device: its list of a screen
at rest must be exactly `uiautomator dump`'s, a page in Chrome must still be listed
seven seconds later, a run from the snapshot must have the helper again, and both
paths are timed), a tap by number, text with shell metacharacters typed
into Chrome's address bar and read back, a text with umlauts, CJK and an emoji typed
through the clipboard and read back (and ten more, after which the clipboard must hold
what it held before), 3,000 characters of ASCII through the clipboard and 600 as keys
without the scrcpy server, each compared with the field character for character, keys,
a scroll, a URL, apps, a file pushed and
pulled, an APK pulled from the device and installed, shell commands and logs; then the
owner's view: pictures, the device's video (its size, a config packet, a key frame,
at least 30 frames in six seconds of a moving screen, a joiner's key frame), a list
dragged with live touches, and text from the owner's text field. Every typing step
focuses Chrome's address bar anew, types and reads the bar back, up to four times: a
call cannot see where its text went, and Chrome can take the focus back between the tap
and the text. An attempt that did not arrive is reported as a diagnostic with what the
bar held and what had the focus (`mCurrentFocus`), the attempts each step needed are
reported at the end, and a step that never arrives fails the test. Both together take
about four minutes on an Apple silicon Mac. It needs
macOS arm64 or Linux x64 with a usable `/dev/kvm`, about 14 GB of disk and one
emulator's worth of free memory (4 GB), and is reported as skipped without its variable:

```sh
node scripts/android-device-assets.mjs --root /absolute/disposable/data-folder
AGENTPIER_ANDROID_CONTRACT_SDK=/absolute/disposable/data-folder node --test tests/integration/android-devices-contract.test.js
```

The first command installs the pinned SDK below `<data folder>/devices/sdk` (a 2.2 GB
download; `--archives <folder>` takes the three zip archives and the file
`scrcpy-server-v<version>` from a local folder instead, each still checked against its
pinned SHA-256). The data folder must be a
disposable one, never AgentPier's own. `AGENTPIER_ANDROID_CONTRACT_PORT` moves the
contract's adb server port (47600) and the console ports after it, for a host whose
AgentPier runs devices at the same time. `.github/workflows/android-devices.yml` runs
the contract on a Linux x64 runner for pull requests that touch
`server/features/devices/`, nightly and before a release through `full.yml`, and on
demand; there `AGENTPIER_ANDROID_CONTRACT_REQUIRED=1` turns a missing prerequisite into
a failure. The installed SDK is cached by its pins, except in a release run, which
downloads it. When it cannot be downloaded, the contract is left out with a warning;
a pull request that changes the feature fails instead, and so does a release run after
three more tries.

A second native contract checks a device bridge's iOS Simulators against the real Xcode
and the pinned WebDriverAgent runner (downloaded from GitHub): it boots a simulator,
fetches and starts the runner and checks that it listens on loopback only, reads the
screen's overview, taps, types "Grüße 👋", takes screenshots through simctl
and WebDriverAgent, reads MJPEG frames, and prints what it measured as diagnostics. It
works in a simulator set of its own (a temp folder named by
`AGENTPIER_DEVICE_BRIDGE_SIM_SET`), creates its one simulator there and deletes it and
the folder afterwards, even when it fails; the default set, the one Simulator.app and
Xcode show, is never listed, booted or touched. It takes about a minute on an Apple
silicon Mac and is reported as skipped without its variable, on another system, or
when Xcode is not usable (no licence, first launch not done, no iOS runtime):

```sh
AGENTPIER_IOS_CONTRACT=1 node --test tests/integration/ios-simulator-contract.test.js
```

`.github/workflows/ios-simulators.yml` runs it on a hosted macOS runner for pull
requests that touch the bridge's iOS side, on its own nightly schedule and on demand;
there `AGENTPIER_IOS_CONTRACT_REQUIRED=1` turns an Xcode that is not usable into a
failure. It is not a required check and is not called from `full.yml`, so it never
holds up a release.

A third native contract checks a device bridge's iPhone screen against a real iPhone,
the Mac's Xcode, its keychain and usbmuxd: it builds WebDriverAgent from the pinned
source for your Apple team, starts it in Xcode's test session, and through the usbmux
forwards (which it checks listen on the Mac's `127.0.0.1` only, with `lsof`) reads
the screen's size, a PNG screenshot and the element tree, taps once on an empty spot
of the home screen (not at all when another app is in front), reads MJPEG frames,
forgets the phone (which ends the runner and uninstalls its app) and starts the runner
once more, printing what it measured as diagnostics. It runs the bridge in this
process with a bridge home of its own (a temp folder, removed afterwards with the
build in it) and stops every test session it started, even when it fails. On the phone
it installs and runs only AgentPier's runner app (`dev.agentpier.wda.<team>.xctrunner`),
never another app, and presses no button and types nothing. It needs a Mac with the
iPhone plugged in by cable, unlocked, trusted and in Developer Mode, a paid team that
Xcode lists, and the owner's desktop session for the build (run it in Terminal there,
or as a job of `launchctl bootstrap gui/<uid>`; see
[iPhones on a Mac](devices.md#iphones-on-a-mac) for the one-time keychain setup):

```sh
AGENTPIER_IPHONE_CONTRACT=<the iPhone's hardware UDID> AGENTPIER_IPHONE_CONTRACT_TEAM=<TEAM ID> node --test tests/integration/iphone-contract.test.js
```

Without both variables, or on another system, it is reported as skipped. No workflow
sets them, so `npm test` and every CI run skip it; it runs only by hand, before an
iPhone change merges. `node scripts/measure-device-bridge.mjs --port <n> --iphone
<UDID>` measures the same phone through a disposable AgentPier and a paired bridge
(never port 4380): the UI driver's first start, the element tree, a tap on the status
bar's corner, typing into the focused field, screenshots, the live view's frames and
the owner's tap, with p50 and p95; it adds the iPhone for the run and forgets it at
the end, waiting until the Mac removed the UI driver app. The measuring bridge has a
home of its own (`AGENTPIER_DEVICE_BRIDGE_HOME=/tmp/bridge-measure`) and the same
runner app as the Mac's paired bridge, so the script tells you to stop the paired
bridge first (`agentpier-device-bridge autostart off`), prints the exact `ios team`
command for the measuring bridge once the Mac lists its teams, stops when another
driver uses the iPhone (`DEVICE_IPHONE_DRIVER_IN_USE`), and tells you to delete
`/tmp/bridge-measure` and turn the autostart on again afterwards.

What these tests do not cover: by hand the contract ran on macOS (Apple silicon) only;
its Linux run is the workflow's. The agents' tool runs through the pinned runtimes in
two contracts, `tests/integration/assistant-device-tool-contract.test.js` (OpenClaw;
the device on a source in memory) and
`tests/integration/hermes-device-tool-contract.test.js` (Hermes; the devices on the fake
SDK), both run by hand on macOS only, with their Linux runs in `assistant-runtime.yml`.
In both the model's request after the tool call carries the screenshot as an image
part: on OpenClaw in a user message after the tool result ("Image(s) from tool result
#1 (agentpier_device):", how OpenClaw hands a tool result's image to a
chat-completions model), on Hermes inside the tool message. Neither boots Google's
emulator, so the device actions run on a real device through a session only.
`request_takeover` runs through no pinned runtime; it is tested on the shared bridge
with and without a run id, and its schema through the Hermes plugin check of
`tests/unit/agent-device-tool.test.js`. The owner's view is tested against a stubbed
stream in the browser (`tests/helpers/device-view-fixture.js`) and against the fake SDK
on the server (`tests/integration/device-stream.test.js`); the hand-back note to a
session is tested with a replaced chat delivery, not with a paste into a real CLI.

The launch matrix exercises actual `AccountStore` commands and generated profile configuration. It does not start Codex, Claude Code or OpenCode, and does not prove that a remote provider accepts a model, endpoint or entitlement. Provider-specific matrices and isolated MCP tests cover those contracts separately.

The platform matrix checks the installation availability policy for macOS/Linux/Windows, ARM64/x64/ia32 and npm presence. It does not execute native binaries on simulated platforms. Run the blackbox suite on real macOS and Linux CI workers; an in-process platform parameter is not cross-platform runtime evidence.

The new blackbox suite currently covers HTTP and process lifecycle. Existing WebSocket/browser suites still supply terminal transport, reconnect, keyboard, mobile viewport and accessibility coverage. No generated suite authorizes global installations, real credentials or paid model calls. Live provider checks must remain separately opt-in and report skipped prerequisites truthfully.

Run `npm run check` in a fresh checkout: it builds the frontend before HTTP document tests execute. If running `npm test` or `npm run test:integration` directly, first run `npm run build`; pure strategy suites do not require generated assets.

## Browser fixtures and shared setup

Playwright discovers `tests/browser/*.spec.js`. `npm run test:e2e` starts a disposable application at `http://127.0.0.1:4389` after a production build. Its temporary home and data directory are removed on shutdown; Playwright stops the server with `SIGTERM` and a 5-second grace period so this cleanup runs. Set `AGENTPIER_TEST_URL` only when intentionally using a separately owned fixture Vite/application server. These suites intercept API and terminal traffic; `live.spec.js` instead starts its own isolated application and inert shell/transcript fixtures. Neither mode authorizes interaction with real coding sessions.

`terminal-viewport.spec.js` simulates mobile visual-viewport height and offset changes in Chromium and WebKit, verifies terminal row resizing and toolbar visibility, and checks cleanup when switching views or returning to desktop. `terminal-touch-scroll.spec.js` also covers native Chromium swipes and pinch zoom. These fixtures do not open a real device keyboard; use a phone to confirm browser-specific keyboard animation and focus behavior.

`image-viewer-gestures.spec.js` drives the image viewer's pinch, one-finger pan, double tap and swipe-to-close with synthetic touch pointers at phone size, and double click, ctrl + wheel and mouse drag on desktop, in Chromium and WebKit. Neither engine's emulation replays a native iOS multi-finger gesture, so confirm Safari's gesture handling on an iPhone. `image-viewer-tall.spec.js` checks that a tall image fits at rest, that a double click or double tap fills the width from its top, and that wheel, drag, pinch and one-finger pans reach its top and bottom edges.

`touch-input-size-views.spec.js` and `touch-input-size-forms.spec.js` open the main views, dialogs and forms at 390×844 with touch and fail with a list of every visible text-entry control under 16px (the size below which iOS Safari zooms on focus) or any view that scrolls sideways. Add a step there when a new form or dialog appears.

`assistant-chat-composer-scroll.spec.js` types a wrapping draft into the agent and session chat composers and samples the transcript's distance from its bottom in every painted frame. It turns off CSS scroll anchoring, so Chromium fails like Safari (which has none) when a composer resize leaves the newest lines hidden.

`chat-live-row-bottom.spec.js` keeps a followed session chat at desktop, tablet and phone size, then grows the live reply through `stream` frames alone (no new snapshot), names a tool call being written in the status line without adding a row, and grows the composer with a multi-line draft. The newest live row must end above the composer each time; the chat follows the size of its rows, not only new snapshots.

```sh
npm run build
npm run test:e2e
AGENTPIER_TEST_BROWSER=webkit npm run test:e2e
# Optional externally owned fixture frontend:
AGENTPIER_TEST_URL=http://127.0.0.1:5188 npm run test:e2e
```

Install Playwright browser binaries as development prerequisites. To keep them inside this checkout, use `PLAYWRIGHT_BROWSERS_PATH=.cache/playwright npx playwright install chromium webkit` and set the same variable on test runs. This installs test browsers, not coding CLIs or background services.

Specs that capture the documentation's screenshots name their `docs/screenshots/` file through `docScreenshot()` from `tests/helpers/doc-screenshots.js`. A normal run writes those images into the test's Playwright output folder and leaves `docs/` untouched. To refresh the checked-in images, run the specs with `AGENTPIER_UPDATE_DOC_SCREENSHOTS=1`, for example `AGENTPIER_UPDATE_DOC_SCREENSHOTS=1 AGENTPIER_TEST_BROWSER=chromium npx playwright test tests/browser/pipelines-profiles.spec.js`, and review the changed images before committing them.

Concurrent local Playwright invocations need distinct `AGENTPIER_TEST_PORT` values and `--output` directories. Each invocation clears its output directory at startup; sharing it can delete another run's active trace files.

`tests/helpers/repository-browser.js` shares the repository feature state machine across access, clone and discovery scenarios. Unknown API requests fail explicitly, so a newly introduced endpoint cannot silently succeed with an empty object. Other features keep their specific fixtures because their state transitions differ. Browser fixtures must not replace failing assertions with permissive default responses.

Chat fixtures must mock both HTTP and the chat WebSocket using `mockChatStream`; an HTTP-only fixture otherwise connects its invented session ID to the real test backend and can show unrelated errors. For geometry checks, read related bounds in one browser evaluation and retry the complete invariant after viewport changes. To test concurrent operations in two tabs, queue sequential pointer clicks behind a shared lock instead of racing mouse actions across pages.

### Traces of failed attempts

Playwright keeps a trace, a screenshot and the page snapshot (`error-context.md`) of every failed attempt (`trace: "retain-on-failure"` in `playwright.config.js`). In CI a test gets one retry, so a flaky test fails once and leaves the job green; the browser shard action uploads what was kept in either case, as the artifact `browser-traces-<browser>-shard<N>-attempt<run attempt>`, for 7 days. A run without a failed attempt uploads nothing. The job summary names the tests that passed only on their retry.

```sh
gh run download <run id> -R Ranger-Marketing-Vertriebs-GmbH/agent-pier -n browser-traces-chromium-shard3-attempt1 -D /tmp/traces
npx playwright show-trace /tmp/traces/process-1/<test folder>/trace.zip
```

`gh run view <run id>` lists the artifacts of a run; without `-n` the download takes all of them. The folder of a first attempt ends in the project name (`-desktop`), that of a retry in `-retry1`. The traces hold only what the fixtures and the job's disposable server produced: no browser job has secrets, and no spec signs in anywhere else.

### Typing into the file editor

Replace the content of the file editor (CodeMirror) with `fillEditor(editor, text)` from `tests/helpers/file-editor-browser.js`, never with `locator.fill()`. `fill()` selects the content with a DOM range and sends the text at once, while CodeMirror learns of a DOM selection only from the browser's later `selectionchange` event. On a busy runner the text arrives first; CodeMirror still holds its old cursor, reads the browser's replacement as an edit of the first line, and a document that ended with a line break keeps it: the save then carries `draft\n` where the spec expects `draft`. The helper announces the selection before it types, so the order is certain. Typing at the cursor (`pressSequentially`, `keyboard.type`) is not affected.

### Route handlers at the end of a test

A request sent just before a test ends (a poll, a topic read of the live stub) can still be inside the spec's route handler when the context closes. A handler that awaits fails at its next step then, for example `response.json()` after `route.fetch()` with "Response has been disposed", and Playwright reports that as the failure of a test whose body passed. A test whose handler awaits and whose page keeps requesting the route ends with `await page.unrouteAll({ behavior: "wait" })`, which removes the routes and lets a running handler finish (`system-status.spec.js`, "the open details stay put"); `"ignoreErrors"` suits a handler that may not finish. Do not move this into the shared `page` fixture: a page that is held open by a `beforeunload` dialog (`pipelines-draft-guard.spec.js`) does not answer the call, and the teardown runs into the test timeout.

### Clicks while a page still loads

A click is a press and a release, and Playwright sends them as two steps. If the page replaces the pressed node in between (skeletons that give way to loaded content), the browser produces no click; if the pressed element moves away, the release lands elsewhere. A field that becomes editable one render before its value arrives joins typed text to the value that replaces it. Where the app can prevent this, fix it there: the start page's system tile takes the press itself (`pointer-events: none` on its content), and the workspace settings keep the directory locked until its draft holds the loaded value. A page that still moves while it loads is waited for: `startPageLoaded(page)` from `tests/helpers/start-page.js` before a click on a start page tile. To cover such a race, hold the answer back, as `system-status.spec.js` does with `page.mouse.down()`, the release of a held route, and `page.mouse.up()`; `tests/helpers/held-rendering.js` holds back React's scheduled rendering, so a spec can let a second update or an animation frame come first.

### Live socket stub

Every browser spec imports `test` and `expect` from `tests/helpers/browser-test.js`, never from `@playwright/test` (`tests/unit/browser-spec-imports.test.js` enforces this). Its `page` fixture routes the live channel of every page in the default context (the first page and every later one from `context.newPage()` or a popup), `/api/live`, to `stubLive(page, { mode })` from `tests/helpers/live-stub.js` before the spec runs, so live topics answer from the spec's own mocks instead of the test server. Choose the mode with the `live` option:

- `test.use({ live: "rest" })` (default): each `sub` is answered from the topic's REST route (`topicInfo(topic).path(param)` in `web/lib/live/live-topics.js`, plus the routes of its `sections`: `agent.list` reads `/api/assistants` and adds `runtime` from `/api/assistant-runtime`). The stub reads it through the page with `fetch("/api" + path)`, so the spec's `page.route` mocks answer, sends a `snapshot`, then re-reads at the topic's interval and sends a frame only when the JSON changed. A mock that changes mid-test therefore reaches the page as a push. A state topic without a REST route of its own (`file.meta`) sends nothing until the spec calls `push(topic, value)`. While the tab is hidden it pauses only sampled topics (`session.requests`, `session.models`); `state` and `inbox` keep coming, as the server keeps pushing them to a hidden tab. Its reads carry the `x-agentpier-live-stub` header; `recordApiRequests` and the user request logs skip them, and a spec that counts requests itself skips them with `isLiveStubRequest(request)`.
- `test.use({ live: "manual" })`: the stub sends nothing until the test calls `liveStub.push(topic, value)`; a later subscription gets the last pushed value. `push(topic, value, { readAt })` adds the server's read stamp to the frame, to test that an older REST answer does not replace a newer push.
- `test.use({ live: "real" })`: no stub; the page talks to the isolated test server's live channel (`scripts/test-server.mjs`, never the service on port 4380), and `liveStub` is `null`. `tests/browser/live-end-to-end.spec.js` uses it to show that a loaded page reads no `GET /api/state` and that a `PATCH /api/preferences` sent with `page.request` reaches the page as a push; a spec that writes server state this way restores it afterwards, because later specs share the server.

The `liveStub` fixture returns the stub's controls: `subscriptions()`, `received()` (the frames the page sent, in order, to prove for example that a hidden tab sends no `sub` for a sampled topic), `connections()` (the sockets the page opened, refused ones included), `waitForSubscribe(topic)`, `push(topic, value)`, `pushRest(topic)` (manual mode: push what the topic's routes answer now), `reread(topic)` (rest mode: read the topic's routes now and push what changed, as the server does after a change event), `changed(topic)`, `stale(topic)`, `revoke(topic)`, `refuse()` (every later socket closes before `hello`, so the client falls back to polling after three failed handshakes) and `close(code)`. Row topics (`state`) are sent as ChatSync rows of `listRows`, as the server sends them: a subscription's first frame is a full `snapshot`, every later one a `delta` onto its previous frame. An unknown topic gets the `unknown-topic` error. A signal topic (`pipeline.runs.changed`) is answered `same` in both modes, as the server does; the page reads its own route, and `changed(topic)` makes it read once more. Helpers that get only the page reach its stub with `liveStubOf(page)`. A server-side agent event is `agentEvent(page, event)` from `tests/helpers/agent-feed-fake.js`: `change`, `connected` or `runtime` rereads `agent.list` and every subscribed agent detail topic (`agent.actions:<id>`, `agent.channels:<id>`, ...) and makes the fake agent chat feeds read their chats again, and a `delta` streams into its conversation's feed. A spec's own `page.routeWebSocket("**/api/**", ...)` registered later takes precedence over the stub, as does any socket route that matches `/api/live`. A spec that makes its own context with `browser.newContext()` calls `await stubContext(context, { mode })` from `tests/helpers/live-stub.js` before opening pages; it stubs the context's open and later pages and returns `{ stubFor(page), dispose() }` (a closed page stops its stub by itself). The import test fails for a spec that calls `newContext(` without `stubContext(`, unless it carries a `// Real live channel: <reason>` comment, as the specs running against their own `applicationFixture` server do. The stub is installed per page, not with `context.routeWebSocket`, because it reads REST answers through the page.

A failed or hung model read on the server is part of the `session.models` value (`{ ...lastModel, error: { code } }`), not an error frame, so a model fixture mocks a failure as such a payload with status 200. `tests/browser/live-steady-state.spec.js` (manual mode) holds the push-only steady state: after the first snapshots neither the session chat nor the start page reads `/api/state`, `/requests` or `/models` for 10 s, the session chat reads no `/api/pipeline-runs` (the start page follows once its pipelines card is pushed), a hidden tab sends nothing and no `sub` for a sampled topic, and with `refuse()` the old visible-only polling starts after three handshakes.

Configure a scenario's initial fixture state before navigating. A setup-only reload can interrupt the first authentication request before the application has initialized; retain reloads when reload behavior is itself under test.

Reproduce asynchronous backend races with explicit gates around the relevant handoff, rather than sleeps. Upload retry coverage holds an older directory-preparation pass while admitting a new attempt, then verifies that receiving bytes waits for the pass that prepares its parent. Native filesystem failures retain operation and errno in the server-side error cause; HTTP responses continue to expose only the public error contract.

The nightly WebKit run repeats the WebKit model resize, model error polling and two-tab upload cases five times without retries. Every run must pass. Failure artifacts include Playwright traces as well as screenshots; inspect a downloaded trace with `npx playwright show-trace path/to/trace.zip` before classifying a failure as flaky. To repeat those cases locally:

```sh
AGENTPIER_TEST_BROWSER=webkit npx playwright test tests/browser/model-control.spec.js tests/browser/chat-upload-recovery.spec.js --grep 'two tabs retry|model field.*390x500|model errors remain' --repeat-each=10
```

The HTTP API, image and preference integration suites share `applicationFixture`. Tests that stub public session listings cannot affect its cleanup: it captures the original fixture-owned listing method at startup. Repository integration scenarios share a temporary store and local authenticated HTTPS Git fixture; their credential, clone and discovery assertions live in separate files. Specialized transport fixtures retain their own setup when lifecycle semantics differ.

## Automated CI matrix

CI runs in three tiers. The CLI canary runs beside them and gates nothing.

| Tier                         | Workflow         | Runs                                                                                                                                                                                                                                                                                                                                                                                                                                     | Required checks                                     |
| ---------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Pull request                 | `verify.yml`     | Lint, formatting, structure checks and the frontend build. It also runs the node tests and Chromium specs the change affects (Linux, Node 24). Documentation alone runs no test, and the required jobs still report. A macOS backend job (Node 24) runs only when changed platform code is under test; it builds and tests, and leaves lint, formatting and structure checks to Linux. A backend job may take 60 minutes.                | `backend (ubuntu-latest, 24)`, `browser (chromium)` |
| Merge queue                  | `verify.yml`     | The same required jobs run the full node suite and all four Chromium shards, with one visible retry per failed file. Advisory: `backend (macos-latest, 24)` and the Linux native filesystem matrix. WebKit does not run in the queue.                                                                                                                                                                                                    | `backend (ubuntu-latest, 24)`, `browser (chromium)` |
| Nightly and before a release | `full.yml`       | Everything: Linux and macOS × Node 24 and 26, Chromium and WebKit (with the iPad-size `tablet` project), the native filesystem matrices, the repeats, the extra property seeds, the assistant runtime's fresh installs and native contracts, and the Android device contract. `release.yml` builds no package unless this suite passed on the release commit, and packages and publishes a tag only when the tagged commit is on `main`. | –                                                   |
| Daily, beside the tiers      | `cli-canary.yml` | The newest release of each coding CLI against the real-CLI tests, on Linux and macOS ([CLI canary](#cli-canary)). It is not part of `full.yml`, so a CLI release never blocks a merge or an AgentPier release.                                                                                                                                                                                                                           | –                                                   |

"Node 24" and "Node 26" in job names are majors; every `actions/setup-node` step installs at least the `package.json` `engines` floor of that major, for example `">=24.22.1 <25"`, never a bare `24`, because setup-node takes an older cached Node from the runner image when it matches a bare major. `npm run check:structure` (`scripts/ci-node-versions.mjs`) fails for a workflow or composite action, including its matrix values, whose Node version can resolve outside `engines`. `release.yml` pins the bundled runtime's exact version. Raise the ranges in the same change that raises `engines`; the verify plan derives its range from `engines` itself.

A new pull-request revision cancels the obsolete Verify run for that same PR. `Verify` can also be started by hand (`gh workflow run verify.yml --ref <branch>`); a manual run plans everything, like the merge queue.

WebKit (`.github/workflows/webkit.yml`, six shards plus the `tablet` project) runs nightly and before a release through `full.yml`, by hand (`gh workflow run webkit.yml --ref <branch>`), and on a pull request labelled `webkit`: adding the label starts it, and every later push to the labelled pull request runs it again. Add the label to a change that touches browser-specific behavior, such as layout, touch input, media or service workers. It is advisory.

The assistant runtime workflow runs its Linux jobs on pull requests that touch its paths, except a pull request that changes only the `version` of `package.json` and `package-lock.json` (a release): its `Plan assistant runtime checks` job (`scripts/assistant-runtime-paths.mjs`, with the version check of `scripts/affected/version-only.mjs` that the test selection also uses) then skips every other job. Its macOS jobs run nightly, before a release and on demand, not after each merge. Its native contracts on Linux arm64 and its cross-version update job also run only nightly, on demand and before a release. The native contracts run in parallel shards per runner, four each; a shard job may take 30 minutes on Linux and 45 on macOS, whose hosted runners vary up to twofold in speed between runs. Intel Macs (darwin-x64) are supported but their agents are not covered by the native contracts; only the fresh install and MCP toolchain jobs run there. `scripts/assistant-contract-shards.mjs` splits the files listed in `scripts/assistant-contract-shards.json` by their recorded seconds; add a new native contract to that list (`tests/unit/assistant-contract-shards.test.js` fails for an integration test gated on `AGENTPIER_ASSISTANT_PROVIDER_RUNTIME` that is missing from it), and refresh its seconds from a CI log when the shards drift apart. `Assistant runtime (queue)` runs the core native contracts in the merge queue only, when assistant paths changed beyond a version bump. The required `secrets` check scans pull requests, merge-queue entries and pushes to `main`; other branch pushes are covered by their pull request.

#### Browser shard balance

Each Chromium shard of `Verify` gets its own spec list from the `select tests` job, and every shard job runs its list in two parallel Playwright processes, each with its own test server port (4741, 4742), temporary data and `test-results/process-<n>` output directory; with two processes every log line starts with `[p1]` or `[p2]`, and the job fails when either process fails. WebKit shards and the nightly Chromium shards compute their lists the same way. `scripts/browser-shards.mjs` assigns specs longest-first to the lightest shard by the seconds recorded in `scripts/browser-shard-timings.json`; a spec without a measurement weighs the median, and without the file every process falls back to Playwright's `--shard`. A pull request plans one shard per about 600 recorded seconds, at most four.

Every browser shard job (`.github/actions/browser-shard/action.yml`) restores the newest cached set of the browser's Ubuntu system packages and hands them to apt before `playwright install-deps`, so apt downloads only the packages that changed since. Right after the install, a changed set is saved under a key named after its file list, so a later failing or cancelled spec run does not lose it. The Ubuntu mirror has trickled the 117 MB of WebKit packages for longer than a shard's time limit. A release run uses neither this cache nor any other ([release channels](release-channels.md#publishing)), so there the shards get 20 minutes more for a slow mirror.

Refresh the timings when shards drift apart, for example after many new specs. The command reads the logs of the latest successful merge-queue and nightly runs through the GitHub CLI and keeps each spec's median:

```sh
node scripts/browser-shard-timings.mjs            # latest 3 runs of each kind
node scripts/browser-shard-timings.mjs --run <run-id> --run <run-id> --dry-run
```

### Red advisory checks

Advisory jobs do not block a merge, but `release.yml` builds no package unless the full suite passed, so a red advisory job must be fixed before the next release. The advisory jobs are every job of `Verify`, `WebKit`, `Assistant runtime` and `Assistant runtime (queue)` other than the required checks and the jobs that feed them (`select tests`, the Chromium shards): today `backend (macos-latest, 24)`, the native filesystem matrix, the assistant runtime fresh installs and native contracts, `Assistant runtime (queue)`, and `browser (webkit)` and its shards on a labelled pull request. Node 26 runs only in `full.yml`.

The `Advisory report` workflow (`.github/workflows/advisory-report.yml`, `scripts/ci-advisory-report.mjs`) runs when one of those workflows completes for a pull request or a merge group. It reads the run's job results through the API and keeps one comment on the pull request, found by a hidden marker: one section per workflow and event (pull request or merge queue) with the commit, a link to the run and a link to each failed advisory job, headed “fix before the next release”. Later runs update the comment instead of adding new ones; once every section is green it says that all advisory checks are green again. A pull request whose advisory jobs never failed gets no comment. A merge-group run reports on the pull request named in its `gh-readonly-queue/main/pr-<number>-<sha>` ref, also after that pull request has merged; its section reads “merge group containing #<number>”, because the group also contains the pull requests queued ahead of it, which the ref does not name. Runs that were cancelled, belong to an older revision than the pull request's head, or are older than the result already shown are ignored.

A red section stops counting once it is superseded. A pull request section whose commit is no longer the pull request's head is shown as an older revision; a workflow with a paths filter, such as `Assistant runtime`, may never run again for the new head. A pull request section is also cleared by a later green merge-queue section of the same workflow, which runs the same jobs. Merge-queue sections count until the next merge-queue run of that workflow. Each section lists at most 30 failed jobs and the number of the rest, and the comment stays below 60,000 characters (GitHub allows 65,536). Each report also writes a job summary. A comment that was deleted or rewritten by a concurrent report is merged or recreated; when the last of three attempts still does not stick, the report says “unverified” instead of failing the job. The reporter runs from the default branch, never checks out the pull request's code and is the only job with `pull-requests: write`; it creates no issue.

### CLI canary

The **CLI canary** workflow (`.github/workflows/cli-canary.yml`) finds coding CLI releases that break AgentPier. It is scheduled daily for 05:17 UTC, though GitHub often starts scheduled runs hours later, and always checks npm's `latest` release of Claude Code, Codex and OpenCode, also when it is the one of the day before, because `main` changes too. What to do about an issue it opens is in [CLI updates](cli-updates.md#when-the-cli-canary-opens-an-issue).

- **`canary versions`** reads the releases from npm, trying up to three times. Prereleases are never checked. A CLI whose release npm does not name is reported as not checked and its issue stays as it is; the others are checked, and the job **`canary versions complete`** turns the run red.
- **`canary <cli> (<system>)`**, one job per CLI and system, runs `scripts/cli-canary/check.mjs`. It installs exactly that release into a throwaway folder and runs the tests listed for the CLI in `scripts/cli-canary/targets.mjs`, each with a fresh home folder. Of a file that covers several CLIs it leaves out the tests whose titles name only other CLIs, so a finding stands under the CLI it is about; a new test in such a file names its CLI in the title. It also searches the installed binary for the texts AgentPier waits for on the CLI's screens (`tests/canary/terminal-texts.js`). A file that fails runs once more; one that then passes is only noted as flaky. What failed twice also runs with the CLI's `minVersion`, as far as time allows, to tell a break in the release from a fault in AgentPier or the runner. The macOS checks run one at a time over all runs, because the repository gets only a few macOS runners at once and the merge queue and releases need them too.
- **`canary report`** runs `scripts/cli-canary/report.mjs`, which writes the run's summary and keeps the issues.

A listed file in which nothing ran, or a test that was skipped without being named in `allowedSkips` of `targets.mjs`, is a failure: a CLI that is no longer found must not look healthy. A check that could not run at all (installation, tmux, nono, a kernel without user namespaces for Codex or without Landlock's network rules, which came with Linux 6.7) leaves its job red and says nothing about the CLI. A release that is installed but cannot say its version, for whatever reason (no program under the expected name, one this system cannot run, a crash, no answer), while `minVersion` can on the same runner, is a finding: it does not start, and no test runs. A failed download or installation is not: it leaves the job red. After the tests the CLI is asked for its version once more: another version than the checked one makes the run one that could not run, no answer at all keeps what failed. The check gives itself 65 minutes and ends within 70: when the time is up, what failed until then is reported, also without a second run, and a check in which nothing had failed yet counts as one that could not run. An issue says how many of the listed files were not reached; which ones differs from day to day and is no change of the findings: what an earlier run found with the same version counts until a run reaches every file. The result and the full log of each check are kept for 14 days as the artifact `canary-<cli>-<system>`.

There is at most one open issue per CLI, written by `github-actions[bot]` with the label `cli-canary` and recognized by its author and a hidden marker:

- It is opened when at least one system has a finding, and names the version and per system the failed tests with how they fare with `minVersion`, the missing texts with the parser that needs each, or that the release does not start there.
- Its text is updated with every daily run that checked at least one system. A comment is added only when a newer version fails too or when the findings change.
- When only one system was checked, the other one keeps its last findings, marked with the version and run they come from. When none was checked, the issue stays as it is. When a checked system finds nothing and the other was not checked, the text says so.
- It is closed with a comment once both systems pass in the same run. A closed issue is never reopened; the next finding opens a new one. That includes an earlier failed run started again after the issue was closed: the next daily run closes the new issue.
- A run that checked an older release than the one the issue names, such as an earlier run started again, leaves the issue alone. If a CLI's maker withdraws a release and npm's `latest` goes back to an older one, close the issue by hand.
- A second open issue of a CLI is closed with a pointer to the older one, or together with it when both systems pass.

The report takes one result per CLI and system, delivered under their names; several for the same pair are all refused and the system counts as not checked. A request to GitHub that fails leaves the other CLIs' issues and the summary in place, and the job ends red.

The repository is public and the check jobs run third-party code. They have a read-only token, no secret, no Git credentials and no cache. The report job alone has `issues: write`. It runs no CLI, installs no package and prints only names found in our own lists and test files: a test title it does not know appears as a number, and the CLI's output stays in the log.

Two limits remain, because a release that takes its runner over can use the runner's own token, which `permissions` does not restrict. It could replace the result of another check, so the results of a run are only as trustworthy as the least trustworthy CLI in it: a false finding, or a false pass that closes an issue. It could also save a cache entry on `main`. [Release runs](release-channels.md#publishing) therefore restore no cache; nightly runs, the merge queue and pull requests do.

A pull request that changes the canary or one of its tests runs the checks without the report; add a test file to the workflow's `paths` when you add it to `targets.mjs` (`tests/unit/cli-canary-workflow.test.js` compares them). These checks are not required, and the `Advisory report` comment does not cover them. A run by hand, for all CLIs or one of them, writes its summary and touches no issue:

```sh
gh workflow run cli-canary.yml
gh workflow run cli-canary.yml --ref <branch> -f cli=codex -f version=0.180.0
```

The check also runs locally, with nono and tmux installed. It keeps the CLI and its home in throwaway folders and never uses your own installation or accounts. It refuses to start (exit code 2) when Claude Code, Codex or OpenCode is installed in a system-wide folder such as `/opt/homebrew/bin` or `/usr/local/bin`, because AgentPier would find that one too; start a run by hand on GitHub instead. It writes the result file and, beside it, `<file>.log`:

```sh
node scripts/cli-canary/check.mjs --cli codex --version 0.180.0 --out test-results/codex.json
```

Its exit code is 0 when the release passed, 1 for a finding and 2 when the check could not run.

The canary has no login, so it does not see screens that need one, such as usage limit notices and the model list of a subscription; the [login check](#login-check) covers a part of these. Of the usage limit detection it finds the texts that are whole in the binaries: parts of Claude Code's notices, the `StopFailure` hook and the `billing_error` it names, and Codex's warning, error codes and limit request. Not covered are the notices Claude Code assembles at run time ("Approaching ...", the rows of `/usage`, the reset times) and everything the provider's server words: the text and the reset time of a reached limit (which the chat shows as they come), the limit names, and the fields of Codex's limit answer. A text found in the binary is no proof that the CLI still draws it in the same place. GitHub stops schedules after 60 days without activity in the repository.

### Login check

What a release does with a real subscription is checked on a person's own computer, macOS or Linux, by `scripts/cli-canary/login-check.mjs`, for Claude Code and Codex. No workflow runs it: tokens of a subscription never go to CI. It uses a login made for it alone.

Sign in once per CLI, in your own terminal. The CLI's own sign-in shows a link, and Codex a code to enter there, so the browser may run on another computer; pick the account the check may use:

```sh
node scripts/cli-canary/login-check.mjs --login claude
node scripts/cli-canary/login-check.mjs --login codex
```

Then check npm's latest release, or an exact one:

```sh
node scripts/cli-canary/login-check.mjs --cli claude
node scripts/cli-canary/login-check.mjs --cli codex --version 0.180.0
```

A run installs the release into a throwaway folder, starts a temporary AgentPier from the checkout with its own data, port and tmux server, and uses it over HTTP and the live stream like the browser. What counts is what the chat would show and what is on the disk, never how the model words an answer:

| Check (`--only`) | Passes when                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign-in`        | The account is shown as signed in.                                                                                                                                                                                                                                                    |
| `limits`         | The plan limits hold every window the CLI itself names, with the same percentage, and a reset time that fits the window. A window or reset time AgentPier does not read is a finding. No plan's windows are assumed.                                                                  |
| `session`        | A session starts and waits for a prompt; questions at the start are answered as cards.                                                                                                                                                                                                |
| `models`         | The model list opens with choices and closes again.                                                                                                                                                                                                                                   |
| `answer`         | The answer in the chat holds a random code word.                                                                                                                                                                                                                                      |
| `reload`         | The reloaded session still knows it.                                                                                                                                                                                                                                                  |
| `switch`         | Another model, and for Codex another effort, is chosen in the list and named by the model control; then the cheap ones again. Claude Code's list asks for no effort.                                                                                                                  |
| `approval`       | A command and a file change that were allowed happened and stand in the chat with output and change; a denied command did not happen. Codex changes files in the project without a card.                                                                                              |
| `live`           | The answer grows in the live stream before it is complete.                                                                                                                                                                                                                            |
| `queue`          | A message sent during a turn and the one before it both arrive, stand in the chat once each, and both are answered. Codex cuts the text it is writing short for a message; that text stays before the message, once, and is not called stopped.                                       |
| `stop`           | Stopping a long answer ends the turn; the text written so far stays once, with one note that the owner stopped it, and the next message is answered. A message that waited (with Claude Code behind a running answer, with Codex behind a request card) arrives and is answered once. |
| `question`       | Claude Code's question appears as a card and the chosen answer comes back. Codex asks without waiting (`request_user_input_async`): its question must be a card too, the answer goes out in Codex's own form, the card is then gone and the chosen label comes back.                  |
| `image`          | The answer names the colours of an uploaded picture in their order.                                                                                                                                                                                                                   |
| `subagent`       | A subagent is listed as running, then as completed, and the word only it was sent to read comes back.                                                                                                                                                                                 |
| `usage`          | Context and token numbers are there, belong to the chosen model and grow with the next answer.                                                                                                                                                                                        |
| `compact`        | `/compact` makes the context smaller, and the conversation still knows the code word.                                                                                                                                                                                                 |
| `pipeline`       | A pipeline with one stage, which runs the CLI without a terminal, completes with a readable result, its change and its token usage.                                                                                                                                                   |

A usage limit cannot be caused on purpose. When a run meets one, or a warning of one, the line "usage limit or its warning recognized" says whether AgentPier noticed it: the notice in the chat, the mark on the session with the reset the CLI names, the warning above the composer, and a pipeline run that waits for the reset. A limit the CLI names and AgentPier missed is a finding.

A run sends about 20 to 25 messages, 50 at most when checks are repeated, and takes about 2 to 4 minutes; it ends after 45. Claude Code runs on Haiku, Codex on a mini, nano or Luna model when its list has one, at low effort. Claude Code makes a few small requests of its own beside each message. Claude Code is set to ask for approvals, because some plans start it in auto mode.

A check is repeated until it passes once, fails twice, or the model twice does not do what it was asked (another file, no question, no subagent, one of the picture's stripes overlooked). A check after one that did not pass gets a new session, so that one fault does not become several. Without an answer in the chat only the pipeline is still checked.

| Exit code | Meaning                                                                                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0         | Every check passed. One that failed first and passed when repeated is marked flaky.                                                                                                                                                                                |
| 1         | A finding: a check failed twice.                                                                                                                                                                                                                                   |
| 2         | The check could not run, with the reason in one sentence: not signed in, login expired or without a plan, plan limit reached, no network, a fault of the provider, another run in progress, a release that cannot be installed, time or messages used up, stopped. |
| 3         | No finding, but a check could not be judged, because the model did not do what it was asked. It is named in the output; run it again with `--only`.                                                                                                                |

`--only` runs a part, for example to verify a fix; the sign-in status and, where needed, the session start always belong to it:

```sh
node scripts/cli-canary/login-check.mjs --cli codex --only answer,image
```

Errors of a CLI are sorted by their wording (`login-verdict.mjs`). One in new words counts as a finding, so read the log before you trust a finding. Plan limits that the provider refuses to give twice in a row are a finding too, although the release may be fine.

`--if-new` returns 0 at once when this version already passed with the same commit of the checkout. A checkout with changes or untracked files has no such commit: nothing is remembered for it or skipped. A run with `--only` or with exit code 3 never counts as passed.

Not checked: Codex's plan mode with its waiting questions, Claude Code's effort levels, and the limit notices as long as no run meets one.

**What it keeps.** Everything lies in `~/.agentpier-login-check` (mode 0700; another place with `--folder` or `AGENTPIER_LOGIN_CHECK_DIR`): per CLI the login, the last result, the last raw log and the last version that passed. Result and terminal output name only checks, versions and the reasons above. **The log (`claude.log`, `codex.log`, mode 0600) holds the chat and the screen and may hold private data, such as the account's e-mail address: do not attach it to an issue.** To sign out, delete the folder; the provider's account settings end the login itself.

**How the login stays apart.** The CLI runs with its config folder inside that folder, and the login is a file there: `.credentials.json` for Claude Code, `auth.json` for Codex. On macOS Claude Code would use the keychain. The check puts a `security` stand-in first in its `PATH` that holds nothing and takes nothing, and Claude Code then keeps the login in the file. Codex is told to use the file by its credential store settings. The environment is built from scratch with a throwaway `HOME`: of the caller's variables only the proxy and certificate ones are passed on, and for the sign-in those of a Linux desktop. So API keys, `~/.claude`, `~/.codex`, AgentPier's accounts and existing keychain items are never used.

A run that is stopped cleans up. One that was killed is cleaned up by the next run of the same CLI; the login survives both, since the CLI renews it in place.

`tests/unit/cli-login-check.test.js` tests how each check judges, against a stand-in AgentPier; `tests/integration/cli-login-check.test.js` runs the first ones through a real AgentPier with a stand-in Claude Code. Neither needs a login.

### Affected-test selection

`scripts/affected-tests.mjs` chooses the tests a change can affect, for fast pull-request feedback; the merge queue, nightly and release runs still run everything.

```sh
node scripts/affected-tests.mjs --base origin/main --json   # print the selection
npm run test:affected -- --base origin/main                 # run the selected node tests
```

It prints `{ mode, node, browser, reasons }`. `mode` is `all`, `selected` or `none`.

- **Node tests** are selected through a static graph. The graph follows imports, re-exports and dynamic imports of string literals across the repository. It also follows paths that tests name, such as a fixture they spawn or a screenshot they write. A server message catalog (`server/lib/i18n/de/<name>.js`) selects only the modules that read its namespace, plus the catalog tests. Any web or server catalog file and the `translation-lock.json` files also select the catalog-wide `i18n` unit tests, which load every catalog at run time; a lock-only change selects no browser specs.
- **Browser specs** are selected when they import the change, or when their file name contains the changed feature's name. The feature name comes from `web/features/<name>`, `server/features/<name>`, `server/http/routes/<name>.js` or a catalog of that name; `scripts/affected/browser-map.mjs` lists the extra names. Shared code selects every spec: `web/{app,components,lib,styles,startup}`, `public/`, `server/{app,application,http,lib}` and similar.
- **Everything runs** when any of these change: dependencies (not a bare version bump), `.github/workflows/verify.yml`, the test runners or their configuration, the build configuration or the selector. Everything also runs when the diff cannot be computed, a changed module does not parse, or no test imports or names a changed file. Above 60 % of a suite, that whole suite runs. Other workflows and `.github` files are inert.
- **macOS** is requested (`macos: true`) when a changed file other than a unit test or documentation either has `darwin` or `macos` in its path, or contains (case-insensitively) `process.platform`, `process.arch`, `os.platform(`, `darwin`, `macos`, `hdiutil`, `launchctl`, `diskutil`, `libSystem`, `.dylib` or `uname -s`.
- **Nothing runs** when only documentation that no test names has changed.

CI must use disposable homes and independent data directories. Cache dependency downloads, never generated credential files or test profiles. Mocked platform selection is useful contract coverage but does not replace actual Linux/macOS subprocess runs. External provider checks and tests with real credentials remain separate opt-in jobs, and CLIs are installed only by the [CLI canary](#cli-canary); a skipped prerequisite must be reported as skipped rather than passed.

## Nightly quality and mutation pilot

The separate **Nightly quality** workflow runs on the default branch at 01:23 UTC
(02:23 CET / 03:23 CEST) and can also be started with **Run workflow** on a selected
branch. It uses one Linux worker with Node 24 and runs the Stryker mutation pilot;
mutation testing is not part of `npm test` or `npm run check`. The nightly baseline,
three property seeds with 1000 runs each and ten repetitions of chat
delivery/recovery and upload recovery tests run in the **Full suite** at the same
time. All fixtures remain isolated; these checks do not use real CLI sessions,
credentials or paid provider calls.

Stryker mutates three modules: archive path/ZIP entry validation, MCP tool policy
and pipeline graph navigation. `stryker.config.json` explicitly lists the selected
tests. This is a pilot score for that selection, not a measure of the entire test
suite or application. The TAP runner uses the existing `node:test` files and
selects tests at file granularity. Two workers bound concurrency, individual
mutations have timeouts, and the CI mutation step has a 15-minute budget.

The pilot pins Stryker 9.6.1: Stryker 10's Babel 8 dependencies require a newer Node
minimum than this project's documented range `^24.22.1 || >=26.12.1`. The `typed-rest-client` dependency's
`qs` override keeps Stryker's development-only dependency tree on the patched 6.16
line. Stryker and its TAP runner are not needed by installed production instances.

Run the same pilot locally after installing development dependencies:

```sh
npm ci
npm run build
FC_SEED=20260906 FC_RUNS=100 npm run test:mutation
node scripts/mutation-summary.mjs
```

Build first because the selected integration tests start the application. Stryker
works in a disposable `.cache/stryker-tmp` copy and writes reports under
`coverage/mutation/`; both locations are ignored by Git, lint and formatting.
Runtime data, environment files and nested worktrees are excluded from the copy.
Runs are full rather than incremental so changes to shared helpers and dependencies
cannot leave stale mutation results in the pilot.

The Actions summary lists every check outcome and mutation counts per module.
Download the **mutation-report** artifact (retained for 14 days) and open
`index.html` for source-level findings; `mutation.json` supports further analysis.
A missing report is reported explicitly rather than presented as a successful
score. Baseline failures, runner errors, failed stress tests and job timeouts fail
the workflow. Surviving mutants do not fail a score threshold during the pilot.

Review **Survived** and **NoCoverage** findings for meaningful missing assertions,
and turn confirmed gaps into focused tests in the normal suite. Some mutations are
behaviorally equivalent or change diagnostic wording without violating a contract;
do not add assertions or broad exclusions just to raise the score. **Timeout** is
counted as detected by Stryker, but should be reviewed separately from mutations
caught by assertions. Expand the pilot only after measuring its runtime and value.

## Pipeline contracts

Pipeline blackbox tests drive all three native CLI adapters with inert executables. A public HTTP lifecycle test uses an owned tmux session, temporary Git worktree, verdict, verification command, artifact and stage diff; it restarts the web application at a human gate and checks that no native turn is duplicated. Native account/provider matrices reuse actual launch configuration without paid requests.

Generated graph tests cover finite repair cycles and conditional routing; policy properties cover verdict severity and verification outcomes. Engine integration tests cover durable intents, exact native identities, late verdicts, operator overrides, usage waits, retries, selected-branch side effects and interrupted recovery. Verification tests exercise timeouts, bounded log metadata and owned descendant cleanup. Worktree tests retain the source checkout and reject unowned paths, dirty worktrees and unpublished commits; PR tests use local Git remotes and a synthetic GitHub CLI.

Desktop and mobile browser tests cover profile editing/launch, graph preservation, deep links, run actions, stage-scoped evidence, verification settings and read-only headless Chat/Terminal sessions. Actual installed CLI argument parsing is an optional offline check; live provider inference and external PR publication are not asserted by these fixtures.
