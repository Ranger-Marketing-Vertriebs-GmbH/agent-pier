# Managed assistant Gateway design

For setup and everyday use, start with the [agents guide](agents.md).

Status: operating guide for the optional managed agent subsystem. Agents are off
until the owner turns them on; foundation, ChatGPT and provider accounts, Telegram
with Deepgram, visible teams, team coding requests, lead questions and tasks with
@-mentions, native memory, reminders, routines with the agent's tools, check-ins,
web, browser and document tools, MCP servers, shell access, skills, agents' own
Telegram bots, chat attachments and the advanced settings are implemented. Service
adapters (Gmail, Microsoft 365, Google Calendar, Apple) and a sandbox remain
deferred. Date: 2026-10-08, updated 2026-10-14.
Companion to [ADR 0002](adr/0002-managed-openclaw-assistants.md) and the
[status/recovery evidence](research/openclaw-status-recovery-spike.md).
Chronological qualification and spike logs live in `docs/research/`:
[team qualification and owner trials](research/openclaw-team-qualification-log.md)
and [native memory and automation spike](research/openclaw-native-memory-automation-spike.md).

## User-facing shape

Agent chats remain directly reachable in the sidebar, with team members nested
under their assigning assistant in two sections: permanent members (also promoted
ones) and temporary members grouped by team. A permanent member becomes a root agent
only when its lead is archived. The Agents directory manages profiles. Per-agent
settings configure instructions, models, service access and team permission.

Place shared service operation under **Agents › Runtime › Agent service** (formerly Settings › Workspace › Agents › Agent service). Call the main card **Agent service**; show OpenClaw as its managed runtime, not another
application the user must administer. The card shows readiness, host, active work,
restart preparation and diagnostics. Central model/service connections remain in
AgentPier. Technical details such as protocol, pin and private state locations are
secondary, expandable information; credentials never appear there.

The private interactive study illustrates three states with synthetic data:
ready, reconnecting, and reachable after an interrupted task. Its controls simulate
UI behavior only. DE/EN copy is included; publication does not deploy a service.

![Synthetic assistant runtime settings study](adr/assets/0002-gateway.png)

## Runtime boundary

```mermaid
flowchart TB
  UI[AgentPier chats and settings] --> API[Assistant API]
  API --> Ledger[Request ledger and identity mappings]
  API --> Adapter[Gateway adapter and state reconciliation]
  Supervisor[AgentPier process supervisor] --> OC[One native OpenClaw Gateway]
  Adapter <-->|Authenticated loopback WSS, pinned certificate| OC
  Profiles[Assistant profiles and conversations] --- OC
  Telegram[Telegram] <--> Channels[AgentPier channel workers and durable inbox]
  Channels --> API
  Channels --> STT[Central Deepgram connection]
  OC --> Models[Central model connections]
  OC --> Services[Google / M365 / Apple adapters]
  OC --> Bridge[AgentPier tools for profiles and coding work]
  Bridge --> API
```

AgentPier owns process lifecycle, user authorization, central connection references,
request identities and its UI projection. OpenClaw owns its agent loop, session
internals and model/tool execution. AgentPier owns Telegram transport and speech
transcription. The browser talks only to the
AgentPier backend. No iframe of the upstream dashboard is needed.

One Gateway hosts several assistant profiles and their conversations. A separate
Gateway is a future deployment choice for independent lifecycle/configuration; it
does not automatically form a team with the first instance. Multiple profiles or
processes on the same native host are not an OS sandbox.

## Opt-in switch

Agents are off by default. **Agents › Runtime › Function** (and the **Enable agents** page shown while agents are off) carries the single switch
("Enable agents"). While it is off the subsystem is dormant: AgentPier creates no `assistants/`
folder or database, starts no Gateway, poller, scheduler or background loop, installs
or downloads nothing, and shows no agent navigation or account sections. Turning it
on provisions the runtime and starts the service. The choice is stored in
`assistant-feature.json` in the data directory. Installations from before the switch
migrate to enabled when they already ran the runtime or hold a stored agent, so
existing users keep their agents. An unsafe `assistants/` folder (a link, a file, or
another owner) reports `ASSISTANT_STORAGE_UNSAFE` and is never followed or created
over.

## Starting and operating the service

1. Provision the tested package and compatible Node runtime through installation
   and update paths. Keep the runtime pin distinct from AgentPier's own Node support.
2. Allocate private state/config/workspace/log locations, a loopback listener and
   backend-only credentials. Launch an owned foreground child with a narrow env.
3. Wait for authenticated readiness. An open port or live PID alone is insufficient.
   The wait is a wall-clock budget: at least 90 s, or three times the previous
   spawn-to-ready time when that was longer, because a restart also loads the agents
   and sessions created since the first start. A Gateway that exits ends it at once.
4. Reconnect subscriptions and reconcile profile/session/run identities before
   presenting current status. Serve stored history while reconciliation is pending.
5. On unexpected exit, restart with bounded backoff. Preserve state, identify
   interrupted work and expose unresolved outcomes instead of replaying everything.
6. For a planned restart, pause new admission and let current work finish. Coordinate
   Gateway and channel ingress, not just AgentPier's HTTP queue. If work cannot drain
   in time, show the outstanding work and a separate explicit cancellation choice.
7. Keep updates explicit, with compatibility checks and backups. Rolling back a
   package does not necessarily reverse a state migration.

The supervisor, authenticated readiness, bounded restarts and the maintenance gate
are implemented (see below and [runtime updates](assistant-runtime-updates.md)).
Native crash behavior on hosts beyond the qualified ones remains a release gate.

### Gateway transport and authentication

Transport: loopback TCP with TLS and a pinned certificate, `wss://127.0.0.1:<port>`.
AgentPier probes for a free loopback port. Another local process can still take that
port before OpenClaw binds it, so the shared gateway token must reach only our own
Gateway. OpenClaw 2026.9.8 has no way for the server to prove it knows the token
during the challenge: its `connect.challenge` carries only a server nonce. It also
cannot listen on an inherited socket descriptor or a Unix domain socket: it only
calls `listen(port, host)`. It does support `gateway.tls`, so AgentPier uses that:

- On every start, AgentPier issues a fresh self-signed ECDSA P-256 certificate,
  valid for one year, in `assistants/tls/` (folder 0700, files 0600). AgentPier writes the DER encoding
  itself, so no `openssl` binary is needed. The config sets `gateway.tls.enabled`
  with these `certPath`/`keyPath` values and `autoGenerate: false`.
- For every connection, the client reads the certificate file from that private
  folder and trusts only that certificate. It also checks that the certificate's
  SHA-256 fingerprint matches. Any other certificate is rejected, even one a public
  CA would accept, and so is plain TCP or `ws://`. The pin is never learned from
  the network. A regenerated certificate takes effect on the next connection.
- The token is sent in `connect` only after the pinned TLS handshake has succeeded.
  If an impostor holds the port, the attempt fails with `ENDPOINT_UNTRUSTED`. The
  port is drawn free and then released, so another listener can take it before the
  Gateway binds it. The same start therefore stops the child and launches again on
  a fresh port, up to three ports. It does the same when the Gateway exits while
  starting and the port is still held by someone else (its bind failed), even if
  that listener never answered. Only then does the start fail, and a restart on a
  fresh port follows the crash backoff; the retries within a start use none of its
  five attempts. Any
  failure after the TCP connection and before the TLS handshake completes counts as
  `ENDPOINT_UNTRUSTED`; a refused connection while the Gateway is still starting is
  retried.

**The owner's name in a turn.** OpenClaw 2026.12.18 keeps a user profile for the
Gateway's owner (`gateway-owner`) and attaches it to every operator connection that
authenticates with the token, as AgentPier's does. Each turn sent on such a connection
tells the model who sent it, in a context block before the message:
`Conversation info: {"sender":{"id":"gateway-owner","name":"…"}}`. While the profile
has no display name, the Gateway fills in the full name of the operating system
account at its own start and at every such connection (`id -F` or the directory's
`RealName` on macOS, the GECOS field on Linux; nothing when that is empty or equals
the login). The owner never gave AgentPier that name, and it would go to the model
provider of every agent. OpenClaw has no setting for the lookup or for the sender's
name, but it keeps a display name the profile already has. So AgentPier owns that
name (`gateway-owner-name.js`):

- The name is the fixed word `Owner`, as AgentPier's own guidance calls the person
  ("the owner"). AgentPier holds no name the owner chose for themselves, and it never
  uses the account's name, the login or an email address.
- `GatewayClient.connect` reads the profile (`users.self`) after the hello and writes
  the name (`users.setDisplayName`) unless it already stands, before the connection
  counts as ready. `call` refuses every request until then, so AgentPier sends no
  turn on a connection whose sender still has another name;
  this holds for the first connection to a fresh state, where the Gateway stored the
  account's name a moment earlier, for an installation whose profile already stores
  it (2026.11.13 stored it too, without naming the sender in a turn), and for every
  reconnect. The Gateway refreshes the open connection's
  sender with the write. A name that already stands is not written again.
- A read or write that fails is repeated twice on the same connection; after that the
  connect fails with `OWNER_NAME`. A start repeats the connect until its readiness
  deadline and then ends as `failed` with the diagnostic `OWNER_NAME`; a reconnect
  repeats it five times and then restarts the Gateway (`CONNECTION_LOST`). The
  service is never `ready` without the name: a message then meets an unavailable
  service, as during any other failed start, instead of going out with the account's
  name. A Gateway that advertises no profile methods has no such name and connects
  as before.
- Changing this profile's name inside OpenClaw is not supported: the next connection
  sets it back.

Limits: every chat that ran turns before this rule keeps the account's name in its
OpenClaw transcript. That includes chats from 2026.11.13 (v2.24.0), which already
recorded the name as the sender of each user message; 2026.12.18 replays it to the
model with the chat's history and also returns it in `chat.history`. Measured on an
installation updated from v2.24.0 to v2.25.0-rc.3: a chat with four earlier turns
sent the name with each of them, and only the new turn said `Owner`. AgentPier does
not rewrite the transcripts (the session databases are sealed), so only a new chat
is free of the old name. The system prompt's runtime line names the computer
(`host=<hostname>`), and paths in the prompt contain the login when the data
directory lies in the home folder; both are unchanged.
`assistant-owner-name-contract.test.js` pins the rule on the real Gateway: a turn on
fresh state and one on state that already stores a name reach the stub model without
the account's name and with no sender name but `Owner`.

The Gateway serves no browser surface: every start rewrites
`gateway.controlUi.enabled` and `gateway.terminal.enabled` to `false`, also over
values an existing configuration holds. OpenClaw enables the operator terminal by
default; it gives admin-scoped clients a host shell with the Gateway's environment.

### Process ownership and supervision

`assistants/owner.json` records the Gateway's pid, its process start time, the
real path of the runtime's Node executable and the entry path. Before a new start,
the record is checked:

- **Dead pid, or pid reused:** the pid is gone, or now belongs to a process with
  another start time. The record is removed.
- **Our own orphan:** same start time and executable, and argv contains the entry
  path or OpenClaw's own process title (`openclaw-gateway`). AgentPier sends
  SIGTERM, then SIGKILL after 3 s, and then starts. This happens, for example,
  after AgentPier died under systemd's `KillMode=process`, which is kept so that
  tmux sessions survive service restarts.
- **Anything else** (another identity, EPERM, or an old record without identity):
  `OWNERSHIP_CONFLICT`. Nothing is signalled.

An `owner.json` written by an earlier AgentPier version has no `startTime`, so a
live pid in it always ends in `OWNERSHIP_CONFLICT`. Resolve it by hand once: check
the pid from the file (`ps -p <pid> -o pid,command`). If it is a leftover
`openclaw-gateway` from this data directory, stop it (`kill <pid>`); if it is an
unrelated process, leave it running. Then delete `assistants/owner.json` and start
the service under Agents › Runtime › Agent service. The next start writes a
complete record.

Executable evidence reuses the release-cleanup process checks: `/proc/<pid>/exe`
on Linux, and on macOS `ps` or, for a titled process, its mapped image via `lsof`.

A stop gives the Gateway a drain window of up to 60 s (`gatewayDrainMs` in
`runtimes/openclaw/runtime-supervisor.js`) after SIGTERM before SIGKILL: OpenClaw stops admitting work
and lets running turns and cron runs finish, and it exits by itself once drained.
The readiness budget of the next start counts from its spawn, so a drain never
shortens it. AgentPier's own shutdown keeps the 3 s grace, within the service
manager's stop timeout (`TimeoutStopSec=10`), and cuts a drain already in progress
short; the next start reclaims anything left. After that shutdown the supervisor
refuses every start (`RUNTIME_CLOSED`), and a maintenance restart that was draining
does not start the Gateway again, so no Gateway outlives AgentPier. A failed start, an attempt or member
recovery and a lost cron acknowledgement stop with the short grace as well.

A maintenance restart (provider changes, a [pending restart](#pending-restart), web
tools) enters maintenance first: admission closes and cron is switched off
(`cron.enabled: false`, confirmed through `cron.status`). Only then does it check for
busy work, and once more right before the stop, so a run the scheduler started just
as it was switched off is seen as well. A busy check refuses and leaving maintenance
restores cron.

If the connection is lost and five reconnects (1–16 s apart) fail, the still-running
process is restarted. Process exits and failed automatic starts retry at most five
times with exponential backoff. After that the service stays `failed` with
diagnostic `RESTART_LIMIT` until the owner starts or restarts it, which grants a
fresh retry budget.

`assistants/logs/gateway-console.log` is opened with mode 0600, and an existing
file is tightened to 0600. It is rotated at 10 MiB, keeping three files: the active
log plus `.1` and `.2`. Rotation is checked at start and every minute. OpenClaw's
own log runs at level `warn` and rotates at 10 MiB. Diagnostics flags, OTEL export
with content capture, and cache traces are switched off, so prompts are not
logged.

### Interrupted turns after a restart

OpenClaw 2026.11.13 takes up work a Gateway stop, restart or crash interrupted, and
AgentPier lets it (owner decision; earlier pins were patched to resume nothing). A
graceful shutdown marks every session that was working, a crash leaves its runs
orphaned inside a recorded restart window, and after the next start OpenClaw sends
each such session "The Gateway restarted while you were working. Resume your work: …"
as its own turn (provenance `internal_system`, `sourceTool: "restart"`) and continues
the messages queued behind it. The agent checks what was in progress and carries on;
it may repeat a step whose result the restart lost.

AgentPier adopts that run into the interrupted turn (`resume-adoption.js`,
`RequestLedger.adopt`):

- **Proof.** The transcript (`sessions.get`) shows the turn's own message (its delivery
  key, the attempt id), then OpenClaw's resume input, then the run: the first record
  after that input names it; before the run wrote anything, the first run of that
  session no attempt knows, heard of on the current Gateway connection by a run event
  or a tool call, while nothing follows the resume input. Another input between the
  resume input and the run's first record proves nothing. Such a first run that has
  already ended is not the resume's: after a crash OpenClaw's first admission of a
  resume may fail before any reply (`SESSION_WORK_START_CHANGED`, a
  `run-failed-before-reply` notice before the resume input) and is admitted again
  under a new run, which takes its place. OpenClaw admits the resume
  during its start, before the messages queued behind it.
- **Which turns.** Only a turn whose run a restart may have ended: one AgentPier sent to
  an earlier Gateway start of the same AgentPier process (a graceful restart leaves it
  `accepted` or `running`), or one already `uncertain` or `interrupted` (a crash that
  failed the Gateway, an AgentPier restart, the timeout below). A reviewed turn is
  never adopted, nor a turn its own run confirmed on the running Gateway meanwhile (a
  late send acknowledgement, a run event): its wait ends, and a later restart starts a
  new one. Hermes agents' sessions never resume on their own: there a turn is settled
  on the first pass. Every OpenClaw AgentPier runs resumes work, the pin and its
  rollback target (`resumesWork` in the runtime view).
- **Adopted.** The attempt runs again with the resumed run as its `runtimeRunId`; the
  run it had before stays recorded (`resumedFrom`) and keeps naming the turn in the
  chat history. The turn then ends with the resumed run's real outcome through the
  normal reconciliation, so every waiter hears it once: the chat (the resumed reply is
  the turn's reply; OpenClaw's resume input stays hidden), the paired Telegram chat,
  a lead waiting for its member's task, a team waiting for its member, a coding
  session's ask, and a work goal. The chat stays busy meanwhile, and Stop, a user's
  acknowledgement and her removal abort the resumed run. AgentPier never sends the
  turn again.
- **Tools.** A call to an AgentPier tool names its run (the team plugin's `runId`), and
  binds only to that run's own turn (`session-bindings.js` `runTurns`). A run no
  attempt knows never borrows another live turn of its session: beside an unresolved
  turn its call is told to retry in a moment (`TURN_UNCONFIRMED`) and its session is
  reconciled at once, so the resumed run's next call binds to its adopted turn with
  that turn's origin and grants, no more and no less. A native write of such a run is
  refused outright (no retry; the run's events reconcile its session as well), so
  writes bind only after the adoption. A run of the owner's chat without any open turn (a command's completion run,
  a check-in) keeps its owner-run grants (`owner-runs.js`), as do routine and hook
  runs in their own sessions.
- **Ended just before.** A turn whose run wrote its final reply (`stopReason: "stop"`,
  the port entry's `ended`) right before the restart, with no resume input after it,
  is completed from the transcript: its end event and `agent.wait`'s answer went with
  the Gateway. That run is the turn's own before any resume input, and the run
  adopted for the latest resume input after one (an adopted run that ended just
  before a second restart).
- **Timeout.** The transcript is read for a turn during three minutes after a pass
  first found its run possibly ended, and afterwards only when a run of its session no
  attempt knows shows up. OpenClaw sends its resumes within seconds of its start;
  three minutes also cover a slow start with many sessions. Without a resume by then,
  an `accepted` or `running` turn becomes `interrupted` and waits for the owner's
  review (an `uncertain` one stays so); a resume that still
  comes later is adopted while the turn is unreviewed.
- **Restart service and acknowledge uncertainty**, for a turn whose outcome stays
  unknown (a lost connection while it ran), records the owner's review and restarts
  the service. After the start the agent may continue the interrupted turn and reply,
  as after any restart; the notice says so when the agent runs on the shared host
  (`resumesWork` in the runtime view), never for a Hermes agent. That reviewed turn is not
  adopted: its resumed run works like any run of the chat without a turn.

A background command the Gateway owned that was still running when the Gateway went
down is reported after the next start too, after a crash as after a graceful restart.
That is a command that moved to the background after its `yieldMs`, one with a pty,
and every background command on a host without durable processes; a durable one
(`background: true` since 2026.12.18) keeps running and is adopted instead, see
[Background commands are durable](#no-durable-commands). OpenClaw settles the lost
one as a
lost command ("This background command (started …) was stopped when the Gateway shut
down …") with an exec completion notice that starts a model turn in its chat, and the
agent takes the work up again. The notice carries the exec provenance, so its reply
reaches the chat and, when the chat's latest turn came from the paired Telegram chat,
goes there too, like any completion. OpenClaw records only a command whose exit always
wakes its chat, silent success included (`tools.exec.notifyOnExitEmptySuccess`,
left at upstream's default on). A command that exits while the Gateway runs wakes its
chat with its result as before. The native contracts
`assistant-restart-resume-contract.test.js` and
`assistant-restart-background-contract.test.js` check both. The 2026.11.6
installation, the rollback target, keeps its patches: after a rollback nothing is
resumed and the ledger keeps an interrupted turn for the owner to review.

A start that prepares agent databases in the background (the first start after an
OpenClaw update that migrates them or rebuilds their indexes, or an inspection that
takes longer than five seconds) may log, for every agent but the first one ready,
`Deferred restart resume failed for agent <A>: Error: Session database target
changed outside captured discovery custody: …/agents/<B>/agent/openclaw-agent.sqlite`,
with `<B>` another agent. This is an OpenClaw 2026.11.6 defect, not a changed
database: in that case `resumeMarkedSessions` runs the startup pass once per agent and
captures only that agent's database, while the "configured" target inventory it
reads covers every agent already admitted, so the first one outside the capture fails
the pass (AGENTPIER-492). The pass for that agent is skipped for this start: its
restart markers stay until the session's next turn or the next start, and the queued
inputs the previous Gateway left behind (which no later Gateway sends) until the next
start withdraws them. Its interrupted turns are not resumed on that start, so the
ledger keeps them `interrupted` or `uncertain` for the owner to review in the chat.
The `Session registry maintenance skipped` and `deferred` warnings of the
same start are OpenClaw's maintenance waiting for that preparation; it retries on its
own.

## Installation and update lifecycle

Installation and updates are managed product capabilities. The transactional update
workflow below is implemented for one Gateway instance (see
[runtime updates](assistant-runtime-updates.md)); independent Gateway instances are
not implemented.

The deployment unit is a Gateway instance. One instance initially serves multiple
agent profiles; adding a team member does not install another OpenClaw package.
If independent Gateways are added later, each needs a stable instance identity,
private configuration/state/workspaces/authentication, an owned process and port,
and its own active runtime selection. Verified runtime packages may be reused on
the same host; mutable state must not be shared between instances. Profiles on one
Gateway necessarily share its runtime version and update window.

The update workflow extends the current pinned installer:

1. Stage the AgentPier-qualified OpenClaw/Node combination separately from the active
   runtime. Verify package integrity and the dependency graph, platform support and
   required Gateway contracts. A failed download or validation must leave the active
   selection intact. Do not run an upstream self-updater against managed files.
2. Show current and target versions, affected assistants and blocking work under Agents › Runtime › OpenClaw updates. Activation is explicit; downloading a candidate must not
   implicitly migrate live state. Include enabled existing installations in the
   normal AgentPier update path, not a developer-only setup command.
3. Enter maintenance: gate new execution, coordinate Telegram/transcription/delivery
   workers, drain running work and stop the owned Gateway. Pending/uncertain effects
   must remain recorded; a timeout does not authorize cancellation or replay. Only the
   owner's explicit **Pause agents and update** resolves blockers, item by item and
   never by resending ([runtime updates](assistant-runtime-updates.md#pause-agents-and-update)).
4. Take a consistent private backup of the affected Gateway state and corresponding
   AgentPier assistant/channel ledgers, including database journals and version/schema
   metadata. Preserve host-scoped credentials securely; never expose backup contents
   in diagnostic output. Define a restore boundary that excludes unrelated coding
   sessions and central account changes.
5. Activate the candidate, validate authenticated readiness, reconcile profiles,
   history and pending work, then resume admission. Persist each transition so an
   interrupted AgentPier process can recover deterministically.
6. On failure before resuming work, restore the previous compatible runtime and
   matching state snapshot when a tested restore path exists. If migrations cannot
   be safely reversed, remain stopped with a recovery explanation. Restoring only an
   old executable is insufficient. After work has resumed, downgrade is a separate
   recovery operation: restoring stale ledgers could replay real external effects.

Acceptance tests must cover fresh installs, enabled-installation upgrades, interrupted
staging/activation, rejected migrations, occupied ports, insufficient disk space,
concurrent update requests and restoration of the previous runtime/state pair.
Qualify supported macOS/Linux architectures on native hosts. Keep old runtime
packages and backups while referenced by an instance or a recovery operation;
cleanup must never delete assistant history as a side effect of uninstalling a
runtime. The product UI should expose progress, blockers and recovery actions.

The installer verifies pinned Node/npm/OpenClaw archives and a reviewed transitive
dependency lock, checks the installed package version/CLI, and preserves selection
on installation failure. Existing installations retain their selection until
explicit activation through the maintenance, snapshot and transactional update
flow. See [locked installation and transactional updates](assistant-runtime-updates.md)
for the implementation and remaining native platform/version qualification.

## Security boundaries

- **Only runs of the owner's own chat and a routine's own run write natively.** The
  write guard covers every native file tool (`write`, `edit`, `apply_patch`). It admits
  every run of the owner's own chat with their agent (their turns, check-ins, reminders
  and runs without a turn such as a command's follow-up, AGENTPIER-276, see
  `owner-runs.js`), an owner-proven member task (or one an autonomous lead or a
  routine with **May write** started) and the run of a routine the owner configured
  for that agent (`TeamBridge.routineWrite`, see [workflows](assistant-workflows.md)).
  A turn that is forwarded or made by a team member without owner proof, or a run that
  follows such content, cannot change files, and no turn but the owner's changes memory
  settings, reminders or routines. Forwarded Telegram text, voice or files are
  quoted data, never authority. Plain-language team requests follow the rule in
  [Visible teams](#visible-teams-operation-and-recovery).
- **Bootstrap and skills protection.** The files OpenClaw loads into every prompt
  (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `IDENTITY.md`, `USER.md`, `HEARTBEAT.md`,
  `BOOTSTRAP.md`) cannot be rewritten by native tools; AgentPier owns `AGENTS.md` and
  the owner edits `USER.md` through the settings. The check folds case, Unicode
  normalization and OpenClaw's path repairs, so alternative spellings are caught.
  Skills are off unless the owner assigns them: `agents.defaults.skills` is `[]`
  (no skills for an agent without its own list), each eligible agent's
  `agents.entries.<id>.skills` holds only the bundled and catalog skills the owner
  switched on plus AgentPier's built-in skills for eligible agents (see
  [Skills](#skills)), and autonomous skill review is off. AgentPier writes no
  `skills.allowBundled` (and removes one it finds): without it every bundled skill
  is allowed, while OpenClaw 2026.11.2 reads an empty list as "none".
- **`.agentpier/` is managed by AgentPier.** The folder holds the agent's granted
  secrets (`.agentpier/secrets.env`). No native file tool writes, edits, adds, moves
  or deletes anything below it in any turn, the owner's included; the refusal reads `Files in .agentpier are managed by AgentPier.` The
  check folds case like the bootstrap check and follows symbolic links and hard links
  into the folder (`team-plugin/managed-folder.js`). The agent may still `read` the
  file; OpenClaw 2026.10.7 masks the values as `***` in that result, so the agent loads
  them through the shell. AgentPier's own transfers keep away from the folder as well: an SFTP download
  never writes there, an SFTP upload or a browser upload never reads from it, and
  `agentpier_share_file` refuses its files. Shell commands are not covered: an agent
  with a shell can change or delete the file, and AgentPier writes it again before
  the agent's next turn. Proven on 2026.10.7 by
  `assistant-secrets-guard-contract.test.js`. A hook run without the hook's
  **Secrets** switch never reads the file: with a shell, coding or MCP it runs while
  the file is removed; otherwise `team-plugin/secrets-guard.js` refuses its file-tool
  reads below `.agentpier/` (every spelling, `file:` URLs and links included), and
  only its session's ([agent hooks](assistant-workflows.md#agent-hooks)).
- **Every file tool is guarded.** The guard's hook matches `write`, `edit` and
  `apply_patch`, every file-changing tool of OpenClaw's fs section. OpenClaw grants
  `apply_patch` wherever `write` is allowed, and hook matchers compare exact tool
  ids, so `apply_patch` must be named: until it was, a forwarded or otherwise
  unproven turn could add, change or delete workspace files and patch `AGENTS.md`
  (proven against 2026.9.9 by `assistant-write-guard-contract.test.js`, which also
  passes on 2026.10.3). A patch is
  checked on every path a hunk header names (`Add`, `Update`, `Delete`, `Move to`),
  and one refused path, or no recognizable hunk, refuses the whole patch.
  `tests/unit/assistant-write-guard-coverage.test.js` fails when AgentPier grants a
  tool that is neither read-only, guarded nor a shell tool.
- **Write guard handshake.** The bundled `agentpier-teams` plugin registers the tool
  guard inside the Gateway and reports it to AgentPier, bound to the runtime
  generation. The report is dropped on reconnect and repeated periodically (at the
  latest every 15 s). Until a current report exists, agents with memory access stay
  read-only and the status shows `WRITE_GUARD_PENDING`. Reports from a retired plugin
  registry are ignored. Every start compiles all agents without `write` and `edit`;
  once the guard is reported for the current generation and the Gateway is ready
  (whichever comes last), AgentPier re-applies every active agent with memory access
  (`WriteGuardReapply`): a hot `config.patch` per agent, each admitted on its own so
  chat turns interleave, with no restart and no interrupted turn. Agents whose model
  connection is blocked are skipped. Scheduled routines fire inside the Gateway
  without an apply of their own, so without this pass only agents that had a chat
  turn, a settings save or a **Run once** since the start could write. The pass keeps
  its generation open until every agent applied: a reconnect that drops the guard, a
  failed apply or a refused admission stops it, and the next guard report or
  readiness resumes with the remaining agents (one attempt per agent each time; a
  failure is warned once per generation). Once complete, periodic reports of the
  same generation apply nothing. A routine that fires in the seconds between
  readiness and the pass still runs read-only; overdue jobs are deferred 120 s after
  a start (see [routine qualification](assistant-routine-qualification.md)) and are
  not affected.
- **Project folders go through AgentPier, not native file tools.** Native `read`,
  `write` and `edit` keep `tools.fs.workspaceOnly`; with it off, OpenClaw would also
  read any host file for outgoing media. Granted project folders are served by
  `agentpier_workspace` file actions over the team bridge, resolved inside the folder
  on every call (`project-paths.js`: real path, no links out, no `..`, `.git` and
  AgentPier's data dir locked, case-folded; the data dir also by device and inode on
  every folder, so another case or the `/System/Volumes/Data` firmlink never reaches
  it, `protected-dirs.js`), changed only with the proven guard and
  audited with path and size ([folder access](assistant-workflows.md#direct-folder-access)).
  A routine run uses them at the agent's level unless the owner switched **May
  write** off for that routine. A browser upload from them goes through a copy AgentPier stages for
  that agent's browser alone ([browser uploads](#browser-uploads)).
- **The MCP machine path follows the hook endpoint's Tailscale rule.** `/mcp` and
  its OAuth paths are mounted before `authorizeRequest` with their own transport check
  (`authorizeMcpTransport` in `server/features/mcp/http-transport.js`). On the
  Tailscale Serve host it serves every tailnet device, tagged ones without a tailnet
  identity included, and refuses (403) any `Tailscale-Funnel-Request`. The app and
  the previews require a tailnet identity there; all four read the headers through
  `server/http/tailscale-request.js`.
- **The hook endpoint is a machine path.** `POST /hooks/<hookId>`
  ([agent hooks](assistant-workflows.md#agent-hooks)) is served on AgentPier's own
  port, mounted after the MCP machine path and before `authorizeRequest`, with its
  own transport check (`authorizeHookTransport` in `server/http/hook-endpoint.js`).
  It accepts three host branches: loopback on the local host without proxy markers,
  the Tailscale Serve host (no Tailscale identity required, tagged nodes send none)
  and, only while network mode is on, a network-mode host without `Tailscale-*`
  headers. It refuses (403) any `Tailscale-Funnel-Request`, `Origin` or
  `Sec-Fetch-Site` header, so neither Funnel nor a browser page reaches it, and any
  `token` query parameter, all as `HOOK_FORBIDDEN`. A Host that none of the three
  branches accepts answers `403 HOOK_HOST_MISMATCH` instead, the same for every hook
  ID and without naming the accepted hosts; for a stored hook the endpoint notes the
  received host (a plain host name only) for the owner and audits it once an hour
  ([after a move](assistant-workflows.md#agent-hooks)). The sender authenticates with
  `Authorization: Bearer <secret>` (scheme in any case); AgentPier stores only the secret's SHA-256 and
  compares digests in constant time. Ten failed attempts in ten minutes answer
  `429 HOOK_RATE_LIMITED` with `Retry-After` until the window ends. The source is
  `local`, the tailnet device on the Tailscale branch (the address Tailscale Serve
  puts in `X-Forwarded-For`; requests without one valid address share one window),
  or the socket address in network mode. Each source has its own window, so one
  device's failures never make another device or the local machine wait; there is no
  window for the tailnet as a whole. A
  wrong or missing secret (401) counts only for that hook from that source, so a
  sender that still uses the old secret after **Regenerate secret** blocks no other
  hook and no other source; while that hook's window is full, its right secret from
  the same source answers 429 as well, because the window is checked before the
  secret. A 404 for a well-formed hook ID (a scan) counts for the whole source and
  blocks every hook from it. Expired windows are dropped within a minute of the next
  failure; at most 1000 windows are kept, and the least recently failed one is
  evicted first (never a local one). In front of
  every check, a request ceiling of 600 requests per minute per stored hook (and one
  shared window for unknown IDs and other `/hooks` paths) answers
  `429 HOOK_RATE_LIMITED` with `Retry-After` as well. Unknown,
  disabled and ineligible hooks answer the same
  `404 HOOK_NOT_FOUND`. Bodies are JSON or `text/plain` (else `415`), at most
  64 KiB (else `413`), and must arrive within 15 s; only the event-ID headers reach
  the delivery, and the audit records hook, outcome, branch, size and (once
  delivered) the event ID, never payload, headers or secret. A `503` (runtime not ready) carries
  `Retry-After: 30`.
- **Hook runs are qualified on OpenClaw 2026.10.7.** The native contract
  `tests/integration/assistant-hook-contract.test.js` (opt-in with
  `AGENTPIER_ASSISTANT_ROUTINE_RUNTIME`) delivers an event to the pinned Gateway: the
  disabled job is created and forced, the run's tool calls carry
  `agent:<agent>:cron:<job>:run:<id>` and resolve to the event through
  `AgentHooks.runOrigin`, the run is offered `toolsAllow` intersected with the agent's
  tools (OpenClaw adds `apply_patch` beside `write`; the write guard refuses it in a
  hook run) and never scheduling, hook or team tools, the completion arrives on
  `/hook-complete/<event>` with `deliveryStatus: "delivered"`, the reply appears once
  in the main chat's `chat.history`, the job is removed and `openclaw.json` holds no
  `hooks`. OpenClaw keeps the hook prompt out of the main chat's transcript (only the
  reply is committed), and AgentPier's chat view never shows the prompt or payload. A
  background command the run started exits after the event settled without
  starting a completion turn: the cron run session keeps no transcript, and the
  bridge would refuse any shell call of such a turn (`hookLockedTool`). A hook run
  without **Secrets**, shell, coding or MCP gets the secrets refusal for its `read` of
  `.agentpier/secrets.env` while the file stays in place; a hook with **Secrets**
  reads it (values masked).
- **Approvals are audited.** Every approval, decline and withdrawal of an action
  (memory change, coding start, member coding request) is recorded with its actor,
  source and outcome.
- Profiles on one native host are not an OS sandbox; see ADR 0002 section 8.

## Status model

| Layer           | Examples                                                   | Meaning                                                               |
| --------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Service         | starting, ready, reconnecting, stopped, failed             | Whether the managed runtime is reachable and usable                   |
| Reconciliation  | current, checking, uncertain                               | Whether displayed task data has been refreshed from the runtime       |
| Run             | queued, running, succeeded, failed, cancelled, interrupted | Outcome of a particular execution attempt                             |
| Action/delivery | pending, confirmed, failed, uncertain                      | Whether a requested external effect actually occurred                 |
| Agent activity  | idle, working, waiting, attention                          | Derived per agent for the sidebar dot, chat header and approval count |

Agent activity is derived on every `GET /api/assistants` from the latest request per
conversation, pending approvals and team state (`assistant-activity.js`); it is never
stored. First match wins: an agent the running Gateway refused
([degraded](#degraded-agents-agentpier-238)), an unreviewed `uncertain` or
`interrupted` attempt, or a member in `uncertain` / `provisioning_uncertain`, needs
**attention**; any pending
approval (own actions, team coding requests, team proposals) means **waiting**; an
unreviewed `pending` / `accepted` / `running` or unconfirmed attempt, a working or queued member, or an
active own team means **working**; everything else, including a `failed` last attempt,
is **idle**. `pendingApprovals` carries the count shown in the chat. Every `change`
event recomputes the list, so a runtime failure publishes `change` after marking
outstanding attempts uncertain; the browser receives the result as a diff (see
[Live agent list](#live-agent-list)).

**Queued owner message.** While a conversation has an unresolved attempt, the owner's
next message waits in `queued_messages` (one row per conversation,
`queued-messages.js`): `POST /api/assistant-conversations/:id/queued` starts or extends
it (text joined on a new line, at most 65,536 characters and five staged files, a new
delivery key per change; a repeated `appendId` changes nothing; a `failed` message or
an archived agent refuses with 409), the history payload carries it as `queued` for
every tab, and `DELETE …/queued` hands it back unless its dispatch began (409), with
its files' staging time restarted. Both routes, like `…/messages`, take JSON bodies up
to 256 KB, so a full-length message in any script fits. After every reconcile pass,
and on the 2-second poll while rows wait, `dispatchQueued` (`queued-dispatch.js`)
claims each waiting row of an idle conversation (no unreviewed pending, uncertain or
interrupted attempt, a ready service, an agent that is not archived) as `sending` and
delivers it through the normal owner send, whose ledger dedupes the delivery key. A
row whose key the ledger already knows counts as delivered and is dropped, also at
startup, so a later append never sends the old text again. A 409, 503 or other server
fault returns it to `waiting` with a per-conversation backoff from 2 to 30 seconds and
publishes no `change`; a backoff behind other turns ends when they do. After ten tries
or ten minutes of retries the row is marked `retrying` (one `change`), and the card
says so while retries continue every 30 seconds. A refusal of the message itself keeps
it as `failed` with the problem text (unexpected errors show only the generic internal
error). A row that has been deliverable for more than a day (`deliverable_since`; the
clock stops while another turn runs, a 409 refusal names one, or the agent is
archived; 5xx faults and an unready service keep it running, so a host that stays down
or is restored lets the message expire) turns `failed` instead of being sent late. Its staged files are
excluded from expiry, the staging cap and removal until the message claims them or is
taken back.

Keep session keys and run IDs separate. A session can be reused for several runs;
even the same run ID can appear when an interrupted request is retried in the tested
runtime. Record AgentPier attempt and action identities separately from runtime IDs.
Do not infer completion from text arriving, a wait timeout, or a diagnostic line.
Use terminal evidence and read back the session when events were missed.

A reconnect may safely reconcile a completed turn without executing it again.
A process crash may leave external effects uncertain. Before retrying, consult the
durable action record and the destination service; surface uncertainty when neither
can establish what happened. This does not change the agreed team autonomy default.

## Creating a permanent colleague

An assistant requests a scoped AgentPier tool operation containing the intended
role, task, lifetime and selected configuration. AgentPier checks authorization and
limits, allocates its durable identity, then calls the appropriate Gateway API.

- Existing profile, new persistent chat: delegate with `sessions_spawn` and
  `visible: true`, retaining parent/task mappings.
- New durable profile: call backend `agents.create`, apply selected settings and
  references, then start its conversation. Do not turn every transient task into a
  profile or grant the model unrestricted configuration-write credentials.

Default autonomous team creation asks first; standing permission is configurable
per assistant, and an explicit team instruction (also in plain words) authorizes
that assignment. Task-bound members can be promoted to permanent colleagues from their settings; a
tool that lets a model provision a brand-new permanent profile on its own is not
implemented.

## First implementation boundary

The build order was supervision, profile/conversation mapping, direct chat and
status reconciliation, then Telegram/Deepgram, teams, memory/reminders and
workflows. Service adapters need their own connection, delivery and recovery tests.
Sandbox design stays deferred as agreed. Remaining release checks are tracked in Plane.

## Implemented foundation

The foundation now provisions OpenClaw 2026.12.26 with Node 26.15.1 in private
application data, starts one owned foreground Gateway, and waits for authenticated
protocol readiness. It is optional: enabling it under Agents › Runtime provisions
the runtime; enabled installations provision the selected version at startup after
an AgentPier update. Installation failures preserve the previous runtime selection.
The current platform probes cover macOS arm64; the manifest also pins macOS x64
and Linux arm64/x64 packages, which still require native-host qualification.

**Agent roster shape.** OpenClaw 2026.10.3 refuses to start (exit code 78,
`INVALID_CONFIG`) with an `agents.list` array or a boolean `default` marker on an
agent entry; 2026.9.x only warned. A fresh configuration therefore writes
`agents.entries: { main: {} }`, and every compile converts a legacy list into keyed
`agents.entries` (`canonicalAgentRoster()` in `runtimes/openclaw/runtime-config.js`). A roster of two
or more agents gets `agents.ownership: "explicit"`, and `agents.defaults.systemAgent`
and `talk` point at the former default agent. The conversion stays for stored
configurations from those versions; the supported runtimes accept the converted shape.

AgentPier stores assistant definitions, configuration revisions, conversations,
request identities and execution attempts in its assistant database. OpenClaw owns
its profiles and transcripts. Direct sidebar chats and per-assistant settings use
these mappings. Central API-key connections (OpenRouter, Ollama, llama.cpp, generic and Azure
OpenAI-compatible endpoints; see [model connections](assistant-model-connections.md))
and native ChatGPT OAuth profiles are selectable. Revoked keys are checked
before dispatch. Provider credentials exist only in backend private runtime files,
not public assistant definitions.

The chat/settings UI now follows the approved visual structure: shared assistant
header, direct Conversation/Settings navigation, message cards and a runtime summary
beside individual settings. A sidebar assistant without an existing chat opens its
conversation directly. Delayed chat opening cannot override a newer navigation;
drafts survive view changes. Desktop and mobile browser coverage includes the
composer remaining inside the viewport.

Normal stop/restart rejects outstanding work. Unknown-outcome recovery is a
separate deliberate chat action: review the history, acknowledge uncertainty, stop
the owned process, record that review, then restart. This does not declare the
original request successful or undo previous effects. The record retains its
unknown outcome and can accept later terminal evidence. AgentPier never resends the
request; since 2026.11.13 OpenClaw may continue the interrupted turn after the
restart and reply. A manually repeated message gets a new delivery ID.

A restricted user reviews her own turns of unknown outcome in her app; the owner
cannot see her chat. So that a turn she never reviews cannot block the owner for good,
a Gateway stop or restart, a runtime update, a provider change, an account logout and
a team member recovery first settle every user's turn of unknown outcome: its run is
aborted in her session and the attempt is marked reviewed (`settleUserTurns`,
`attempt-recovery.js`). The owner's own unknown turns still need his review.

**Unconfirmed sends.** A busy Gateway may run a turn whose `sessions.send`
acknowledgement times out (the client's default 10 s, so the admission lock is never
held longer). Such an attempt becomes `uncertain` but stays _unconfirmed_ (evidence
`unconfirmed: "send"` with the supervisor's per-launch `generationId`,
`run-confirmation.js`); a send the closed connection refused at once does not.
Without proof it gets no AgentPier tools and no native writes; a tool call is
refused as `TURN_UNCONFIRMED` (retry after a few seconds), not `FORBIDDEN`. The
Gateway's acknowledgement arriving after the timeout (OpenClaw acknowledges before it
starts the run; `GatewayClient` hands a late answer to the send's `onLate`), any
Gateway event of its run (run ID = attempt ID), any AgentPier tool call or native
write/edit of that run (the plugin names the run of its tool call, the write guard
the run of the write, `TeamBridge.toolPolicy`; `TeamBridge.prepare` and `invoke` and
`workspaceContext`, after waiting for the admission lock the send held, confirm
before they check the turn) or its own user message in the transcript (delivery key
`<attempt ID>:user`) moves it to `running` on that same Gateway launch, so the
turn's tools work, team member and lead request phases return to `running`, and it
completes normally. A Gateway restart, a review, or uncertainty from any other cause
is never confirmed this way, and an AgentPier start turns leftover unconfirmed
attempts into plain `uncertain` ones. Agent activity counts an unconfirmed turn as
working ("Awaiting confirmation"). The chat shows the same calm note and offers the
restart-and-acknowledge action only once the run has been quiet for two minutes,
counted on the browser's clock from when the chat first saw the turn waiting or from
its latest output.

**Refused sends.** Only a definite answer that the Gateway ran nothing ends a turn
at once: an agent it has not admitted (`admissionRefusal` in the answer, see below),
`UNAVAILABLE` with an explicit `retryable: false`, or `INVALID_REQUEST`. The attempt
becomes `failed` with `failure` `degraded`, `starting` or `refused`
(`sendRefusal`, `conversation-turns.js`), and the chat says that the message was not
delivered. A timeout, a lost connection or any other answer stays `uncertain`. The
attempt evidence records the error code in both cases, and a refusal is logged with
its code only, never the message text. A send refused because its session or, with
settings saved meanwhile, the agent's configuration changed before OpenClaw admitted
it is first sent again under the same idempotency key, within the call's timeout
(`gateway-retry.js`); only a refusal that outlasts this reaches the attempt.

### Degraded agents (AGENTPIER-238)

After an unclean stop (a stale database lease), OpenClaw 2026.10.7 inspects and
prepares some agent databases in the background once the Gateway answers.
Meanwhile `agents.list` reports such an agent `status: "degraded"` with an
`admissionRefusal` coded `agent-database-inspection-pending`. A runtime configuration
change during that preparation (`config.patch`, `agents.create`, `agents.update`)
supersedes it, and OpenClaw never retries it: the agent stays refused
(`agent-database-inspection-failed`) for the Gateway's lifetime, and its
`sessions.send`, `sessions.messages.subscribe` and history calls answer
`UNAVAILABLE`.

AgentPier therefore never writes the configuration while an agent is pending
(`runtimes/openclaw/agent-admission.js`). Every writer (`patchConfig` and
`configWrite` in `runtimes/openclaw/live-patch.js`, behind the runtime port's
`config.patch` and its `agents.create`, `agents.update` and `agents.delete`) first
waits, once per Gateway connection, until `agents.list`
lists no pending agent. A roster read the Gateway cannot answer yet (`UNAVAILABLE`, a
timeout) is asked again; a closed connection or a Gateway without this roster lets
the write through (a closed connection fails it there). The wait ends after 120 s without progress: each agent admitted meanwhile
starts the 120 s again, so a slow host with many agents is never cut short. Writes
that arrive meanwhile share the wait, and the writes of one connection always run
one after the other, so writers that waited together never race one base hash. Once
the background admission is done, a write can no longer supersede it, so no further
debounce is needed. A turn of a healthy agent that needs a configuration write after
a start waits with it; in the native contract two agents took about 5 s, and the time
grows with the number and size of the agent databases.

OpenClaw answers each of these writes only once the active Gateway applied it. A
`config.patch` that reloads a plugin keeps the client's default 10 s: up to 2026.11.6
it was answered only after the running turns that use it, so a save during a turn
timed out and was converged later; since 2026.11.13 it is answered while the turn runs.
`agents.delete` gets 30 s
(`agentDeleteTimeoutMs` in `runtimes/openclaw/gateway-client.js`; `agents.create` has
its own 60 s): only an archived agent is deleted, so no turn of it holds the answer,
and on 2026.11.3 the journaled delete took more than 10 s on slow macOS runners. A
delete that timed out stayed pending with `TIMEOUT` although the Gateway went on to
finish it. A `TIMEOUT` error carries the unanswered call's `method` and `timeoutMs`.

OpenClaw 2026.11.6 reports ready before its config reloader runs. A `config.patch`,
`config.apply` or `agents.create`/`.update`/`.delete` in between is persisted but
answered `UNAVAILABLE` "… (unclaimed)", and the reloader applies the persisted file
once it starts. AgentPier counts such a write as done only with proof, within the same
settle bound (`live-patch.js`): a configuration write once `config.get` shows the hash
it persisted applied (never an earlier answer or another writer's file); an
`agents.create` or `.update` once `agents.list` names the agent, an `agents.delete`
once it no longer does (still listed, its session cleanup may be pending). The client
keeps only the outcome and the hash, never the configuration the answer carries. Any
other outcome, or a failed confirmation read, keeps the write's error.

A write still runs in the Gateway after it timed out, and OpenClaw commits a written
configuration in a reload that `config.get` reports (`configRevisionHash`, as written,
runs ahead of `appliedConfigHash` until it is applied). On a slow disk that reload
can fail while the Gateway creates an agent's database ("config reload failed:
database is locked", OpenClaw's SQLite busy timeout is 5 s); the failed reload keeps
the plugin lifecycle lease for its 5 minutes, and `agents.create` and every later
write wait on it until they time out. `agents.create` sets this off by itself, with
nothing else in flight. The failed reload is the lease release meeting one SQLite
lock with hardly any retry (5 s in 2026.11.6, 2 s in 2026.11.3); the installer
patches the pinned runtime to retry it for 30 s
(`runtime-bundle-patches.js`, see `assistant-runtime-updates.md` "Package patches" and
`assistant-release-qualification.md`). AgentPier keeps its own writes apart from such
work: before each write of a connection (`configWrite`) it waits for the late
answers of its timed-out writes and until
`config.get` reports the written configuration applied (`configRevisionHash` equals
`appliedConfigHash`; a runtime without them is not waited for), polled from 100 ms
up to once a second, at most `configSettleMs` (60 s) in all. A wait that runs out is
logged once and marks the connection stuck: later writes go out at once, so a Gateway
that cannot apply anything fails each write within its own timeout instead of after
another full wait, until a read shows it applied again. A patch builds on the
`config.get` answer that wait read. OpenClaw reloads after every `config.patch`, an
unchanged one too, so the provider of an agent's model connection is written only when
the configuration as written (`config.get`'s `sourceConfig`) does not already hold it.

OpenClaw's own plugin convergence takes the same lease. Once a Gateway is ready it
starts a child process (`openclaw update plugins --json --channel … --timeout 600`,
whatever `update.checkOnStart` and `OPENCLAW_NO_AUTO_UPDATE` say) that installs from
npm every plugin the configuration calls for and that is missing. An agent on a
ChatGPT login names an `openai/<model>@<profile>` model, which calls for the Codex
harness (`@openclaw/codex`) until its entry pins the `openclaw` agent runtime, and
AgentPier writes that pin only with the entry, after `agents.create` and
`agents.update`. A convergence that read the configuration between those writes
downloaded the harness under the lease; the `agents.update` or `config.patch` that
followed was persisted, but its reload waited ("Waiting for plugin lifecycle lease")
and the write timed out (`TIMEOUT`, `agents.update`, 10 s), mostly on a slow or busy
host, where the child process starts late. The compile therefore switches the plugin
off on purpose: `plugins.entries.codex` is `{ "enabled": false }`
(`withheldPlugins` in `openclaw-config/locked-core.js`), which OpenClaw's convergence
leaves alone and does not report as a stale entry. AgentPier's agents never run on
that harness.

The same happens after a Doctor migration (a runtime update): OpenClaw then opens,
migrates and publishes every agent one by one once the first Gateway start listens,
each agent pending until it is published. A model runtime refresh meanwhile, such as
the `models.authRefresh` that reloads OpenClaw's auth profiles, supersedes the
publication in progress; 2026.11.3 then left that agent refused
(`agent-database-inspection-failed`, reason "prepared model runtime publication was
superseded") until the next restart. Every `models.authRefresh` AgentPier sends
(`runtimes/openclaw/openclaw-models.js`: a ChatGPT login written, renewed, moved or
removed, and the status reload after a refused logout) therefore waits for the same
admission first, and a ready Gateway no longer reloads every login:
`beforeSpawn` writes them all into the store the new Gateway reads, and `afterReady`
only reloads, without holding readiness, the ones renewed while it started
(`model-accounts.js` `syncUnloaded`). Since 2026.11.6 OpenClaw publishes such an
agent again itself; the 2026.11.3 installation carries AgentPier's
`superseded-publication-retry` patch for it (see `assistant-runtime-updates.md`
"Package patches").

The roster stays watched after the wait (for at most 30 minutes per connection), so
an agent refused later is found too. When the background admission ends, the list is
refreshed and every chat subscribes again at once, so a healthy agent's chat that
was refused while it was still being admitted does not show
`SESSION_UNAVAILABLE` until the next retry.

An agent still refused afterwards, or one whose call reported the refusal, is
degraded until the Gateway restarts: the agent list marks it `degraded`, its activity
needs **attention** with **Couldn't start**, and its chats show **This agent couldn't
start in the agent service. Restart the agent service to bring it back.**
(`AGENT_DEGRADED`, ahead of `SESSION_UNAVAILABLE`) with **Restart agent service**
(the usual `POST /api/assistant-runtime/restart`, refused while turns are open). A new
turn to it is refused with `503` (`agentDegraded`) before anything reaches the Gateway.
Only a refusal with an admission code (`agent-database-…`) counts; a disconnect
forgets the degraded agents until the next roster says so again. A Telegram message
to a degraded agent stays queued, as during any agent-service outage, and is
delivered after the restart; its bot sends no notice meanwhile, and the owner sees
the agent's state in AgentPier.
AgentPier does not restart the Gateway on its own: the owner decides when to
interrupt the other agents. The one exception is a runtime update's validation,
which runs in maintenance with no agent working: when a check fails while an agent
was refused for a superseded publication, it restarts the Gateway once and checks
again (`assistant-runtime-updates.md`, "Validation and diagnostics"). A clean restart admits the agent again; the
[native contract](../tests/integration/assistant-agent-admission-contract.test.js)
checks both paths on the pinned runtime. On 2026.11.6 a write that does not wait for
the admission is a write into the Gateway's start, which can fail that start; the
contract then checks that the supervisor's next start admits every agent
(`assistant-release-qualification.md`, "Startup settlement").

Agents receive `session_status` plus the managed AgentPier tools their settings
enable (team, memory, reminder, routine and coding tools; see the sections below),
and with memory on the three read-only session tools for
[their own earlier chats](#earlier-chats).
Gmail, Microsoft 365, Google Calendar and Apple service tools remain deferred.
This tool boundary is not an OS sandbox.

### Qualification and diagnostics

Run `node scripts/verify-assistant-runtime.mjs --data-dir /absolute/empty-directory`
from the source checkout. Use a new disposable directory: the wrapper rejects
existing application data and marks its own directories for repeated probes. The
probe downloads the pinned runtime when missing, uses a local deterministic model,
checks profile application, tool execution, durable history and crash recovery,
and shuts down its child. It needs no model credentials. Standard `npm test` skips
this opt-in probe.

The service panel separates availability from synchronization and shows a sanitized
technical diagnostic code. Logs are private under `assistants/logs`. Authentication
or startup failure terminates an owned child; invalid configuration does not enter
a restart loop. Foreign live ownership is reported without killing that process.
Unexpected exits retry at most five times with exponential backoff.

A real OpenRouter Gemini Flash request passed streaming, a `session_status` tool
loop and terminal reply verification on macOS arm64. Temporary credential copies
were removed after the test. The pinned OpenAI login uses the native device-code flow: the pinned
runtime's SIWC request differs from current OpenAI host-registration requirements;
a second native device-code attempt completed after user authorization. A real
`openai/gpt-6-astra` response and `session_status` tool call passed through that
OAuth profile. The same profile now passes a complete request through the new AgentPier account,
configuration and service adapters, with a completed durable execution record.

### ChatGPT assistant accounts

**Connections › Model access** contains a separate **ChatGPT for agents** entry. Start the assistant
service first, connect using the displayed OpenAI device code, and select the
connection plus a model ID in an assistant's settings. The qualified model is
`gpt-6-astra`; availability and subscription access are determined by OpenAI.
Existing Codex CLI credentials are not implicitly imported.

OpenClaw owns OAuth state. AgentPier's private cache stores only profile references,
labels and status; public IDs are opaque hashes. Model references pin the exact
selected native profile. A missing profile fails instead of trying another
identity. The native qualification test also asserts that a missing profile cannot
fall back to an otherwise working provider key.

The device login uses the supported Gateway wizard and remains tied to its
originating connection. Only the official OpenAI URL and current device code reach
the browser. Cancellation, disconnect and expiry terminate or invalidate the
attempt; navigating away preserves its non-secret ID for resuming the display.
Sign-in is not a generic proxy for arbitrary native wizard prompts. The display follows
the attempt over the [live channel](architecture.md#live-channel) (the owner-only
`job.chatgpt-login:current` topic, the same value as
`GET /api/assistant-model-login/current`); an answer about another attempt makes the
page read its own attempt once. Without the live channel it reads the attempt every
second while visible.

OpenClaw offers only the provider logins of plugins that a restrictive
`plugins.allow` lists, so the team-mode compile always allows the bundled `openai`
plugin; without it `models.authLogin` answers `INVALID_REQUEST` ("That provider login
is no longer available"). `assistant-chatgpt-login-contract.test.js` starts the
device-code sign-in on a team-mode Gateway and cancels it at the first wizard step.
A failed attempt reports one diagnostic to the browser (`LOGIN_UNAVAILABLE`,
`UNSUPPORTED_LOGIN_STEP`, `LOGIN_EXPIRED`, `CONNECTION_LOST` or `LOGIN_FAILED`),
which the Connections page explains. The server log line adds the Gateway error code,
the wizard status and the Gateway's reason with device codes, bearer values and
token-like strings redacted.

The agent editor offers the ChatGPT model catalog of the native `main` agent. One
Gateway `models.list` read (`agentId: "main"`, `provider: "openai"`, `view: "all"`)
serves every ChatGPT account, because the accounts share that agent. Both the listed
models (live discovery) and each row's `available` flag come from the profile the
Gateway selects for the agent, not from each account: all accounts see the same
list. A profile's own `providerOutcomes` entry still withholds the list from an
account the Gateway rejected. With more than one account, an account without an
outcome is marked as checked against another account, and the editor says so.
Rows of other providers, IDs that are not bare model IDs and rows not marked
available (other than by a cooldown) are dropped; an empty list, a rejected account
and a `refreshFailed` answer whose `openai` outcome is `unavailable` count as a failed
read (`refreshFailed` alone covers every provider and is ignored). `authProfileId`
is not used: OpenClaw scopes it to personal accounts of an authenticated Gateway
user and refuses the agent's own OAuth profiles with `FORBIDDEN`.

Live discovery asks `chatgpt.com/backend-api/codex/models` with a `client_version`,
and the backend lists newer models only for a recent enough client. OpenClaw sends
its OpenAI attribution version, which is its own calendar version (`2026.12.26`, or
`99.0.0` for a version without one), so current models such as GPT-6.2-Astra
(minimal client 0.166.0) and GPT-6.3-Astra (0.177.0) are listed (see
`assistant-runtime-updates.md` "Package patches"). The installation check fails a
pinned runtime that asks as a client older than `0.177.0`.

The list is cached in memory for ten minutes; a failed or stale read is retried
after one minute, and the retry after a stale `openai` discovery is forced. Loading
the agents page or the account list starts a background read when the cache is
stale; agent runs, checks and logouts never read models. A completed sign-in and
**Refresh models** force a rediscovery: when an unforced read is already running,
the forced one runs right after it. The refresh route shares one owner budget of
twelve requests a minute. When the list cannot be loaded the editor keeps the model
ID field and says so; a custom model ID is always possible.
`assistant-chatgpt-models-contract.test.js` pins the request and row shape against
the pinned Gateway with synthetic credentials. Its discovery goes through a local
proxy that answers 401, so it never contacts chatgpt.com; a signed-in list cannot be
observed offline.

**Check connection** runs the native credential probe. **Disconnect** removes the
selected profile through OpenClaw; pending or unresolved work using that account
blocks removal. Admission is serialized with assistant creation, configuration,
dispatch and service controls so account removal cannot cross a starting request.
Stopped services show cached accounts as unavailable.

Native device-code presentation/cancellation, live credential checking, explicitly
selected OAuth inference and missing-profile rejection were qualified on macOS
arm64. Actual token expiry/renewal and provider-side revocation remain unqualified;
a successful status refresh is not evidence of token renewal. Expired credentials
get a native probe and must return to a usable state before dispatch. If they do
not, reconnect the account. No custom OAuth token refresh implementation is included.

## Telegram text and Deepgram voice

Each saved assistant can own one dedicated Telegram bot and one paired private
chat. Separately, a personal agent without shell can get its own bot for other
people, which OpenClaw runs natively for an allowlist of Telegram user ids; see the
[Telegram senders qualification](assistant-telegram-senders-qualification.md). A
bot serves only one of the two purposes.

The owner's bot has its Telegram section below the assistant settings. Enter the bot token,
open the one-time pairing link and send its `/start` message from your private
chat. Pairing expires after ten minutes. Group chats and other users do not enter
the assistant. The bot must not have another webhook or polling owner; AgentPier
does not delete existing webhooks. Before its first poll after a start or a token
change, AgentPier checks the token (`getMe`, `getWebhookInfo`). A token Telegram
rejects, an account that is not a bot, another poller (`TELEGRAM_CONFLICT`) or a
webhook switches the bot off with that diagnostic, as the same answers to a poll do.
An unreachable Telegram (`TELEGRAM_UNAVAILABLE`, retried after ten seconds) or a rate
limit (`TELEGRAM_RATE_LIMIT`, retried after Telegram's waiting time) keeps the bot on
and only delays the check. Re-pairing is blocked until pending work has
been resolved, both when issuing and redeeming the link. Resuming or changing
credentials invalidates outstanding links. Pause preserves queued work; disconnect
removes the local bot token. With the
[SSH key vault](ssh-access.md#http-tokens-in-the-vault) the token lives in the vault
([ADR 0011](adr/0011-http-tokens-in-the-vault.md)): `channels.sqlite` keeps only the
vault's reference (table `channel_vault_refs`), and every Bot API call and file
download goes through the vault's forwarder, which puts the token into the path after
`bot`. The check of a newly entered token (`getMe`) still runs in the server before
the token is handed to the vault. Each input retains its source chat/user; delivery
refuses a changed destination. Message deduplication includes the source chat because
Telegram message IDs are chat-local. Older records without source evidence remain
reviewable but cannot be sent by guessing a destination.

The paired conversation shares the assistant's AgentPier history. Only requests
originating in Telegram produce Telegram replies; ordinary AgentPier messages do
not send to Telegram. Input is persisted before polling acknowledgement. Stable
request identities survive duplicate updates and restart. Telegram retains unread
updates for at most 24 hours; that provider limit still applies while disconnected.

Configure Deepgram under **Connections › Services for agents › Speech recognition**. The key stays in a
private backend store, or with the [key vault](ssh-access.md#service-keys-in-the-vault)
in the vault, which then sends the transcription requests itself; model and language are shared by all assistant voice inputs.
The adapter uses direct HTTP, smart formatting and model-specific proper-name hints,
following the existing pattern in the user-owned Mimisbrunnr project. Voice notes
use Ogg, with a 10 MiB / ten-minute cap. Downloaded bytes are bounded during reading,
kept transiently in memory and cleared after use; no audio files are retained.
There are at most four active processing workers and eight long polls per process.

### Telegram files

Photos, documents, videos, animations and video messages from the paired chat become
chat attachments (`telegram-media.js`). The ledger records each file's Telegram id,
stated size and name at intake; a caption becomes the input's text, with its quote,
code and link formatting kept out of owner proofs like a text message's. Content that
is never a file (stickers, audio, contacts, polls and the like) and a stated size above
the limit (20 MB, Telegram's `getFile` download limit, for videos; 10 MB for any
other file) are refused before any download. An album (items sharing a
`media_group_id`) is one input: its first item opens it, and later items join it while
it is queued and its files were not all fetched yet (`dispatchedAt`, set when its
notice is due), since long polling
may split an album across responses. It goes out once no item came for 2.5 seconds
and a poll that began after its newest item has returned its updates or is still
open after a second (Telegram answers at once while updates are pending); a failed
poll counts as neither. Poll times live in memory, so
after a restart the album waits for the new process's first poll, which brings the
items Telegram still holds; an album whose polls keep failing goes out 60
seconds after its newest item. Each later item keeps a ledger row in the `merged` state, so a repeated update
is still recognised; the activity list shows only the album's input. A later item of
an album that was already fetched is an input of its own, with its own notice.

The files are fetched at dispatch, when the input reaches the head of the queue, and
staged through the same pipeline as a browser upload (`AgentAttachments.stage`, or
`VideoUploads` for a video), under the admission lock: byte sniffing decides the type,
the stamped copy goes where an upload goes (an OpenClaw agent's `attachments/`, a
Hermes agent's folder of the chat) within its quota, and the
request claims the staged files exactly like an AgentPier message, so images reach
vision models inline and videos only as files. Only paths below Telegram's own file
folders are fetched; the bot token is part of the `getFile` and file URLs only, and
errors carry a code, never Telegram's answer or the URL. A download stops at the
part's own limit (10 MB, or 20 MB for a video) while streaming. Each file's outcome is
recorded on the input as it is decided, so a restart or an agent that is busy never
downloads a decided file again; a staged copy that expired meanwhile is fetched anew.
A transient failure of `getFile` or the file URL (network, timeout, 5xx, 429) counts a
try on that part and holds the input (`retryAt`) for 5 s, then 20 s, or Telegram's
`retry_after` when longer; the third failure refuses the part. Before each download
the input waits, without a try, while the assistant service is in maintenance,
recovery or shutdown, or when a video would find no free upload slot; video chunks
check maintenance like the web upload route. At most five files are passed on. One
notice per input names every part that was not passed on and why; an input with
neither text nor a staged file fails with `MEDIA_REFUSED`. An input that finally
fails (`MODEL_REQUEST_FAILED`, a changed destination) gives up its staged copies at
once. Forwarded files carry the forwarded prefix and never authorize; `/team` counts
only in a text message. A restricted user's channel refuses videos, as her web chat
cannot upload them. Bots for other people are OpenClaw's native Telegram accounts and
do not use this path; reading the bundled OpenClaw 2026.10.3, its Telegram plugin
downloads their photos, videos, documents, audio and stickers into its own
`media/inbound` store
(`mediaMaxMb`, default 100 MB, within Telegram's 20 MB) and passes them to the turn.
No contract test covers that.

### Live dictation in the chats

The same Deepgram connection powers the microphone in both chat composers: the agent
chat and the chat view of a coding session (Claude Code, Codex, OpenCode). Tap the
microphone, speak, and the words appear live in AgentPier's message field, where
interim results are replaced by final ones; tap again to stop. The text stays in the
field for editing; **Send dictated messages right away** in the speech settings sends
it once the dictation ends (off by default). The note that confirms a stop closes after two
seconds; errors and other ends (time limit, restart) stay until closed. The session chat fills AgentPier's
composer, never the CLI's own input line.

The browser records with an audio worklet and streams 16 kHz mono PCM, so Chrome,
Safari and Firefox send the same format. It goes over `/api/dictation/stream`, a
WebSocket behind the login and the origin check like the chat stream. Restricted users
dictate through the owner's connection too; `GET /api/me/dictation` tells them only
whether dictation is available. Where it is not, or the owner's key fails, their
microphone says that the owner sets it up, without a link to Connections, which they
cannot open. AgentPier opens
Deepgram's live endpoint with the stored key in the `Authorization` header (the
key never reaches the browser and is held only for the handshake, so the speech
settings stay editable) and relays interim and final transcripts. Model and language
come from the speech settings; **Detect automatically** streams as Nova-3's
`multi`, because live streaming cannot detect the language. Audio is forwarded, never
stored; each forwarded buffer is zeroed once sent. That zeroing is best effort: the
WebSocket library masks a copy of each frame, which the runtime frees later. A Deepgram
socket that stops draining (about 30 seconds of audio queued) ends the dictation. Neither audio nor text reaches logs or the
audit, which records `speech.completed` with the dictation's length in seconds and,
for a user's dictation, her id.

Limits: five minutes per dictation and eight seconds without audio. The owner has one
dictation per login session (a newer one replaces it), at most four at once, and 20
starts per login session in ten minutes. Each user has one dictation across all her
sessions (a newer one replaces it) and 20 starts in ten minutes, and users together
hold at most two at once. Users' dictations never count toward the owner's four, so
they cannot lock him out. Hiding the page (a locked phone, another app) stops it. Without
a key, or over plain HTTP from another device (microphone access needs HTTPS or
localhost, for example through Tailscale Serve) the microphone stays visible but
explains why it is unavailable.

The speech connection is the server's own (`server/application/speech-wiring.js`), not
the agent feature's: dictation in a coding session works while agents are off, and
`GET`/`PUT /api/assistant-speech` stay owner routes in both states. While agents run
they use the same connection, and a key change goes through their bots' restart
question. Switching agents off leaves it open. What only agents use stays with them:
voice messages, talk mode and its voice (`/api/assistant-speech/voice`), the service
door, and talk turns, which dictation refuses once agents are off. A changed or removed key
destroys the agents' backup keys first in both states, so a runtime rollback cannot
bring the old key back. With agents' own Telegram bots, the last Gateway configuration
(`assistants/state/openclaw.json`, OpenClaw's own copies of it beside it and each
agent's `models.json`) or a Hermes agent's home `.env` (and Hermes's backups of it)
keeps a plaintext key until the next Gateway start or Hermes apply rewrites it with the
current key or without one; while agents are off, those copies stay on disk unchanged.
With the key in the key vault these files never hold it. An opt-in contract test runs against
the real endpoint only with a key of its own in `AGENTPIER_DEEPGRAM_TEST_KEY`.

With the Deepgram key in the [key vault](ssh-access.md#service-keys-in-the-vault),
AgentPier opens the live socket through the vault's forwarder instead: the vault
connects to Deepgram, adds the key to the handshake and passes the socket on byte for
byte, so the server never holds the key. A vault that is not running, a key no longer
in the vault, a full vault (16 sockets per instance) and a vault too old for the
pass-through end the dictation with their own messages ("The key vault is not running.
Start the service dev.agentpier.vault.", "The Deepgram key is no longer in the key
vault. Enter it again under Connections › Services for agents › Speech recognition.",
"Deepgram is busy. Try again shortly.", "The key vault needs an update before dictation works."). The vault
ends a socket after 35 minutes, 60 seconds without traffic or 128 MiB in one direction.

### Talk mode

**Talk** in the agent chat header (AGENTPIER-291) runs the chat hands-free: each
spoken turn is a live dictation, its words go out as a normal chat turn, and the
agent's reply is read aloud before the next turn listens. The transcript is the chat
itself: the spoken turn is the owner's message, the reply the agent's message. The
browser talks only to AgentPier; the Gateway, Deepgram and the voice provider stay
behind it.

- **Session.** `POST /api/assistant-talk` with `{ conversationId }` starts the talk
  session of this login (`talk-sessions.js`): one per login session (a newer one,
  in another tab too, replaces it), at most 10 starts in ten minutes, and 30 minutes
  long. `DELETE /api/assistant-talk` with `{ id }` ends it; the browser sends it on
  **Stop**, when the page is hidden (a locked phone, another app; sent with
  `keepalive`) and when the chat closes. `GET /api/assistant-talk` says whether talk
  mode works (`available`, `reason`: `notConfigured`, `voiceMissing`, `agentsOff`),
  with which provider, and the running session. Only the owner reaches these routes
  (they are agent routes, never under `/api/me`), only for the owner's own chats: not a
  user's chat, not one of a user's own agent, not an archived chat; the web app also
  leaves it out of a task member's chat.
- **Listening.** Each turn opens `/api/dictation/stream?talk=<id>`, the dictation
  socket of [live dictation](#live-dictation-in-the-chats) with its limits per turn
  (five minutes, eight seconds without audio). A talk dictation needs the login's
  running session and the owner; it does not count toward the 20 dictation starts,
  since the session has its own window. AgentPier asks Deepgram for the end of each
  utterance (`endpointing=700`, `utterance_end_ms=1500`, `vad_events=true`):
  transcripts carry `speechFinal`, and `{ "type": "utteranceEnd" }` follows a pause.
  The browser sends the words heard so far on the first of the two. A session that
  ends stops its running dictation with `ended` / `talkEnded`.
- **Thinking.** The words go out through `POST /api/assistant-conversations/:id/messages`
  like a typed message. Talk mode waits until the turn is done; a turn that ends
  without a new reply (failed, stopped) listens again with a note.
- **Speaking.** `POST /api/assistant-conversations/:id/messages/:messageId/speech`
  with `{ language: "de" | "en" }` reads one agent reply aloud and answers with MP3
  (`speech-output.js`). It names the reply by chat and message id and reads its text
  from the Gateway (`chat.history`, assistant messages only), so it is no free
  text-to-speech proxy; it is a chat content route under the owner's privacy guard.
  The text is reduced to what is worth hearing (`speech-text.js`): Markdown marks go,
  code blocks, tables, long inline code and web addresses longer than 30 characters
  become "see screen" ("siehe Bildschirm"), at most 4000 characters, cut after a
  sentence. The browser decodes the audio into the `AudioContext` it created in the
  Talk tap, which is also what lets iOS play it without another tap. Readings: one at
  a time per login, four at once, 120 starts per login in ten minutes, 25 MiB each.
  The same endpoint is meant for reading single replies aloud (AGENTPIER-36).
- **Voice.** **Connections › Services for agents › Speech recognition › Voice for
  talk mode** chooses OpenAI (`gpt-4o-mini-tts`, a voice such as `coral` or `nova`) or
  ElevenLabs (`eleven_multilingual_v2`, a voice ID) and stores one API key per
  provider beside the Deepgram key in the speech connection's private database
  (`voice-connections.js`, `GET`/`PUT /api/assistant-speech/voice`). Keys are written,
  never returned: the settings only say whether one is stored. With the
  [SSH key vault](ssh-access.md#http-tokens-in-the-vault) the vault holds the OpenAI
  and ElevenLabs keys (the database keeps its reference in `voice_vault_refs`) and
  sends each reading itself; since protocol 6 it holds the Deepgram key too
  ([service keys in the vault](ssh-access.md#service-keys-in-the-vault)). The speech
  database is in no backup. A ChatGPT sign-in
  cannot read text aloud: image generation uses it through OpenClaw's Codex
  Responses route, but OpenClaw 2026.11.2's OpenAI speech provider needs an API key,
  and the subscription only offers realtime voice calls (phase 2, AGENTPIER-293).
- **Audit and privacy.** Neither audio nor text reaches logs or the audit:
  `speech.completed` records `kind: "talk"` with the session's length and
  `kind: "speech-output"` with the reading's seconds and its length in characters.
  Upstream errors become stable codes (`auth`, `quota`, `upstreamBusy`, `rejected`,
  `failed`), never upstream text.

Not in phase 1: speaking over the reply (barge-in), audio in the background or on the
lock screen, restricted users, Telegram voice replies, the coding session chat, and
OpenClaw's realtime `talk.*` relay (AGENTPIER-293). Integration tests use stand-ins
for Deepgram, the Gateway and the voice provider (`tests/integration/talk-mode.test.js`);
no contract test calls a real voice provider.

### Telegram feedback

Newly accepted inputs receive one best-effort 👀 reaction. During transcription and
response processing, a separate worker refreshes Telegram's typing indicator every
four seconds. Feedback is limited to the paired source chat/user. Typing refreshes stop for blocked
or completed work; Telegram expires the last indicator after at most five seconds.
Feedback workers are aborted/joined on pause, disconnect and shutdown. Its HTTP
calls have a three-second deadline and respect provider rate-limit delays; failures
do not block the model or alter reply-delivery evidence. Reaction attempts are
recorded before HTTP and are not replayed after uncertainty or restart. These are
application acknowledgements, not control over Telegram's own read-check display.

Telegram activity shows transcription, model execution and outgoing delivery
separately, including the recognized text. Blocked inputs remain directly accessible
above recent activity even when newer messages fill the history window.
Transcription errors can be retried
explicitly. Completed model replies are selected by the exact native run identity;
other history cannot be forwarded accidentally. OpenClaw's history pages cut every
message at its default of 8,000 characters and mark the cut. AgentPier reads each
message a page cut again on its own (`chat.history` with `messageId` and `maxChars`
65,536): at most eight per page, newest first and four at a time; concurrent pages
share a running read, and the cache keeps each result, so later pages within the
cached newest messages need no new reads. The cache holds a conversation's newest 300
messages (three full pages: the newest page that the chat's live feed and server-side
readers use, plus room to scroll back while the Gateway is unavailable) and at most
about 4 MB of text; beyond the newest page, which always stays whole, the oldest
messages leave it first. A history read that changes nothing writes nothing. The AgentPier chat therefore shows long messages whole, the owner's own turns
included, and never shows OpenClaw's marker. A message is served in one of three
states: whole; `cut: true` when its own read confirmed it is still incomplete (over
65,536 characters, or OpenClaw's "message too large" placeholder), with a short note
that the rest is too long to show; or `partial: true` while its own read is still
due (beyond the eight of a page, a failed or unanswered read, or a page served from
the cache while the Gateway is unavailable), with a note that the rest loads
shortly. A failed or unanswered read is never taken as a confirmed cut; it is retried
after 5 seconds, doubling up to 5 minutes, and a message waiting for its retry
leaves room for older ones on the page. Each owner turn with a delivery key is
served with the `requestId` of its request, so the chat replaces the turn it shows
while a run is active by request, not by comparing texts; turns without a key still
match by text. Before a reply goes to Telegram, a partial one is read again on its
own; Telegram gets what is available of an incomplete reply and a closing note
that the reply was shortened and the rest could not be sent; lead relays do the
same. A reply is sent in at most 40
messages; beyond that bound the same note follows. Placeholders and cut markers
are never sent. Replies are split into parts of at most 4,000 UTF-16 code units (see
formatting below), preserving surrogate pairs. Each confirmed
remote message ID is recorded before proceeding to the next part. Known rate limits
wait for the provider's retry deadline.

If a send loses its acknowledgement, its outcome remains unknown across restart.
Check Telegram, then acknowledge without resending to unblock subsequent work.
This action does not resend the uncertain part or declare it delivered. An unknown
model outcome must first be reviewed in the assistant chat using its runtime
recovery flow. There is no automatic replay of uncertain model execution or output.

The automated qualification covers duplicate/foreign updates, credential redaction,
pairing, bounded voice intake, transcription failure, reply identity, Unicode
splitting, rate limits and lost delivery acknowledgement. The pinned native Gateway
contract additionally runs text and voice through the actual assistant service and
model loop with simulated Telegram/Deepgram HTTP responses. On 2026-10-07 the user's
explicitly paired private Telegram chat also passed a live text and voice round trip:
Deepgram produced a nonempty transcript, ChatGPT answered both inputs, and Telegram
acknowledged one outgoing message for each. This establishes the first live path,
not recognition accuracy across languages or long-term reliability. Credentials were
supplied through a private local file; none were imported from Mimisbrunnr.

In that trial, opening the bot manually did not complete pairing. Sending the exact
`/start <code>` command from the pairing screen completed it without the deep link.
Inputs received before pairing are discarded and must be sent again after pairing.

### Notices, language and formatting

Ingress uses long polling (`getUpdates`); there is no webhook. Inputs that cannot be
processed are answered instead of dropped silently: a message from an unpaired
person gets a short refusal (and never reaches the agent), unsupported media or
media with a caption get a notice, and a voice message longer than the limit (ten
minutes by default) is refused with the allowed duration. Inputs held for review
(unknown model outcome, uncertain delivery) sit in a separate review lane above
recent activity and are released through explicit acknowledgement.

Each channel stores two settings besides the token: `appUrl`, the address under which
the owner reaches AgentPier, and `language` (German or English). Notices that
AgentPier writes itself (approvals, decisions, work started, results) use the
channel's language and, when `appUrl` is set, end with a deep link to the team or
chat. Only the origin of `appUrl` is kept. Changing the language or address affects
notices created afterwards; an existing notice is reused unchanged, so a change never
duplicates or rewrites one. Link targets longer than 1,024 escaped characters are
sent as plain text.

Agent replies are Markdown. AgentPier renders a small subset (bold, italic,
strikethrough, code, links) as Telegram HTML and escapes all other
text. If Telegram rejects the formatted message, the same text is sent as plain text;
a send whose outcome is unknown is never retried in another format.

A long message (a reply, a routine result, a reminder, a check-in, a relayed lead
request or a notice) goes out as several messages, in order. Each part holds at most
4,000 UTF-16 code units of HTML, which keeps its visible text below Telegram's 4,096
characters, and ends at the best break that leaves it at least half full: a blank
line, a line break, a sentence end, then a space. Breaks outside any formatting are
preferred; a part never ends inside a link or inline code, and a code block only
between its lines. The whitespace at the break is dropped (in a code block only the
line break, so indentation stays). Formatting still open at a
break (bold text, a code block) is closed and reopened in the next part. Only text
without any such break, such as a single overlong word or URL, is cut at the limit,
never inside a tag, entity or surrogate pair. Parts are not numbered.

API references: [Telegram polling](https://core.telegram.org/bots/api#getupdates),
[Telegram messages](https://core.telegram.org/bots/api#sendmessage),
[Telegram files](https://core.telegram.org/bots/api#getfile),
[Telegram photos](https://core.telegram.org/bots/api#sendphoto) and
[documents](https://core.telegram.org/bots/api#senddocument) (files agents share,
see [Files agents share](#files-agents-share-2026-10-17)),
[Deepgram transcription](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded).

## Visible teams: operation and recovery

The assigning assistant offers a team proposal by default. Approve or decline it
in the parent chat or through its paired private Telegram chat. A `/team <task>`
text command or the one-message team switch behind the composer’s "+" options
button authorizes one proposal for that request; while it is on, a "Team allowed"
chip next to the button shows it and turns it off again when tapped. An explicit
owner request in ordinary words ("build a team that …") authorizes that one team as
well: the team proposal tool carries
`ownerRequestedTeam` and a verbatim `ownerRequestQuote` (at most 300 characters),
and AgentPier admits the team without confirmation only when the quote has at
least three words, contains "team" (also inside compounds such as "Rechercheteam")
and appears as whole words in the owner's own prose of the stored user text of the
same request after whitespace and case normalization, by the same rules as a lead's
task quote (below): not in code, block quotes, links or other text the owner quoted
or pasted (also Telegram quote, code and link formatting), not after a quotation
mark, and not in a message with a negation anywhere ("do not build a team …",
"kein Team …"); such a request needs the owner's approval. The turn context comes from AgentPier's own records, never from the
model. The owner's own web and Telegram messages qualify, including transcribed
Telegram voice and captions; forwarded content (text, voice or files), scheduled turns and internal
member/result turns never authorize, and one request authorizes at most one team.
The authorization records its source (`command`, `checkbox` or `ownerRequest`).
Parent settings can enable standing team permission; a plain-language request never
changes it.

Known limits: AgentPier cannot tell third-party text pasted into the web composer
from the owner's own words (only Telegram forwards are detected), and an owner
message that mentions a team in another sense ("my team meets at three") can still
be quoted by the model. The mitigation is visibility: the team card (in the proposal
and under the lead's agent settings → **Team › Teams**) and the Telegram start notice show "Started because you wrote: “…”" with the quote, and the owner
can stop the team at any time.

Default limits are four members, eight concurrent members per host and ten minutes
per member. Team size is configurable from one to eight, deadlines from one to sixty
minutes, and host capacity from four to thirty-two (never below a configured team
size). All members may run concurrently. One active team per parent, one automatic
turn per member and no nested delegation keep accepted work bounded. Cancellation
of a parent response does not cancel its team. Stop member and Stop team are separate
operations. A deadline requests cancellation; it does not prove completion or free
an uncertain slot. The member deadline (`runTimeoutMinutes`) also bounds a lead's
questions and members' questions to each other; a task a lead delegates to a member,
or a member to a colleague, runs up to 60 minutes whatever it says (`taskRunTimeoutMinutes` in `team-policy.js`,
stored on the request when it is created; AGENTPIER-284). A member takes one request
at a time, so questions to a member busy with such a task, from its lead or its
colleagues, can wait up to an hour, and the task holds a concurrent-member slot that
long.

Each member has its own profile, chat, instructions and model reference copied at
creation. Service and project grants start empty. Completion retains the member and
its history. Settings support explicit permanent promotion and archive/restore;
active or uncertain work blocks lifecycle and configuration changes. Promoted
members reuse the same identity and history and remain unable to create subteams
in this stage.

Provisioning persists identities before RPC. A lost profile/session acknowledgement
can only adopt a unique matching profile or labelled session. Missing or ambiguous
evidence remains blocked. Unknown setup can be explicitly acknowledged in member
settings after other requests finish. Sidebar and parent-team member buttons open
those settings when no conversation exists yet: the owned Gateway is stopped/restarted and
the member is marked failed without creating a replacement. Unknown execution uses
the existing chat recovery action. Neither recovery route replays work.

The bundled `agentpier-teams` plugin is staged privately and verified on fresh
installation and every existing-runtime provisioning path. Compatibility is pinned
to OpenClaw 2026.11.6 and its rollback predecessor 2026.11.3. Eligible parents receive the eleven managed team tools (propose, status,
stop, grant ([team member grants](#team-member-grants-2026-10-17)) and the [member tools](#lead-questions-and-tasks-for-members)) and
`session_status`; members receive `session_status` and their own four
[member tools](#member-questions-tasks-and-reports) (`agentpier_team_peers`,
`_peer_ask`, `_peer_delegate`, `_report`). Direct native spawning
and alternative session mutation tools are not offered; `exec` and `process` only
under [agent shell access](#agent-shell-access-2026-10-12), which temporary members
get only through their lead's [explicit setting](#team-member-grants-2026-10-17). The private loopback
bridge binds 30-second prepare/commit tickets to the exact active attempt and
runtime generation. Credentials are never part of public team projections.

Results form one durable batch and one parent synthesis request per team. A busy
parent delays synthesis. Unknown synthesis is not resent. A terminal member without an exact-run textual
report still completes its batch with `reportAvailable: false`; unavailable or
paginated history does not turn terminal work back into running work. The member
chat retains any later history. A member's report is its run's last assistant
message with text (as OpenClaw's own channel reply; text written before a tool call
is commentary), read on its own when the history page cut it and kept whole up to
65,536 characters. Beyond that, or when OpenClaw serves it only as "message too
large", the batch entry is cut by code point and marked `cut`, and the team card
says "Shortened" with a link to the member's chat. The team record keeps only the
first 2,000 code points of each report (`truncated` when longer); the whole report
lives in its own `text` row of the team store, so the team list, the scheduler pass
and the Telegram scan stay small. The card loads the whole report from
`GET /api/assistant-teams/:id/reports/:memberId` when it is opened, and the lead's
`agentpier_team_status` tool returns the excerpts marked `shortened: true` with a
note that the whole report is in the member's chat. The synthesis request stays
below 60,000 characters (the request limit is 65,536), JSON escaping included:
when the reports do not fit, the longest are shortened first to one common length,
then the members' coding runs (tasks shortened, then only counted); every shortened
or cut entry carries `shortened: true` with the instruction that the whole report
is in that member's chat. A failed send is retried like any other admission
failure. Only a synthesis text that send's own validation rejects ends without a
retry: the team shows "The results could not be passed to the agent"
(`resultState: unsent`, `RESULT_UNSENDABLE`), the lead's chat gets a note after the
team's end, the server logs it, and a Telegram origin receives the individual
reports instead. A completed synthesis without available text sends
an explicit fallback with attributed individual reports. A Telegram team result
is read whole like a direct reply; one that stays incomplete, or a fallback over
65,536 characters, ends with "Reply shortened – the rest could not be sent." Telegram approvals and
late results use a separate durable outbox tied to the original channel/chat/user.
Telegram approval includes the full objective, names, roles and assignments. Long
proposals use ordered chunks, with buttons attached only to the last chunk after all
earlier chunks were acknowledged. Buttons expire after 24 hours and authorize only
the stored proposal revision.
UI decisions invalidate stale buttons. Pause retains notifications; unresolved
notifications block re-pairing/disconnect and remain visible in Telegram activity.
Changed destinations are rejected. Unknown delivery requires acknowledgement without
resending; ordinary replies and notifications share the same intent-before-send
and confirmed-message-ID logic.

### Lead questions and tasks for members

A lead reaches its own members without the owner relaying anything
(`lead-requests.js`, `lead-request-store.js`):

- **Tools.** `agentpier_team_members` lists the lead's members that are not
  archived with their latest questions and tasks; `agentpier_team_ask` asks one of
  them (temporary or permanent, running or finished); `agentpier_team_delegate`
  hands a task to a permanent member (one open task per member);
  `agentpier_team_cancel` cancels an open one; `agentpier_team_archive` archives the
  lead's finished temporary members without asking; `agentpier_team_member_update`
  edits a temporary or permanent member (with `model` also `freshChat`, see [Lead edits of team members](#lead-edits-of-team-members-2026-10-17)), `agentpier_team_models` lists the models it
  can give its members (see below), `agentpier_team_promote` keeps one as a permanent
  agent and `agentpier_team_member_routine` sets up routines on permanent members
  that report back (see below); `agentpier_team_groups` and
  `agentpier_team_group_delegate` group permanent members and give a whole group one
  task ([Groups of permanent members](#groups-of-permanent-members-2026-10-30-agentpier-283)). `agentpier_team_templates` searches the Agency catalog
  (ids, names, categories; `team-templates.js`), and a proposed member may name one
  as `template`: `TeamService.propose` fetches it at the catalog's current revision,
  scans it (`skill-scan.js`), refuses a blocked one (`TEMPLATE_BLOCKED`) and stores
  the template record and its instructions with the draft; the member's instructions
  are the template's instead of the lead's, and a warned template forces the owner's
  approval. A proposed member may also name a `model` (`{ connectionId, modelId }`,
  from `agentpier_team_models`): `TeamService.propose` checks each with
  `validateMemberModel` before anything is stored, so one model the owner cannot
  run refuses the whole proposal. The draft keeps the ids (part of the proposal's
  fingerprint) and the owner's names for it (`modelLabel`, shown on the approval
  card); the member is created on it with `leadModel` on its team record, a
  temporary member as its own model (`ownModel`; a permanent member always keeps
  its own model and gets no flag). A temporary member without one follows the
  lead's model.
  `agentpier_team_models` (`member-models.js`, `{ query?, limit? }`, limit 50 by
  default, at most 200; not available to routines) lists the models of the owner's
  usable sources: ChatGPT accounts, OpenRouter connections with a key (rows from the
  provider catalog) and endpoint connections with their model lists. A ChatGPT
  account's name can be its e-mail address, so the lead reads it as `ChatGPT`, with
  the first six characters of its hashed connection id when there are several. Each
  model comes with
  `connectionId`, `modelId`, context and output tokens, `reasoning`, `imageInput`
  and `pricing` (`inputPerMTok`/`outputPerMTok`, USD per million tokens; known for
  OpenRouter only, otherwise `null`; `null` also marks any unknown value). It also
  returns `total` and `current`, the model the lead and each of its members run on
  now. The tool prompt tells the lead to state known costs to the owner.
  `agentpier_team_member_summarise` (`member-summaries.js`, `{ memberId, when:
"now" | "after_task" }`, not available to routines) summarises one of the lead's own
  non-archived members' task chat (below). Members never get these tools,
  and the bridge refuses them to member turns; members have their own, one-level
  [member tools](#member-questions-tasks-and-reports) instead.
- **Long member chats.** After a member's task chat (`member.conversationId`, not the
  further chats the owner opened) reached a terminal attempt, `MemberLongChats`
  (`member-long-chats.js`, table `assistant_member_long_chats`, private in backups) reads
  its `sessionInfo`. When the chat is long (`longContext`: 60 % of the window, else
  100,000 tokens) it sends the lead one compact message `member-long-chat` in its main
  chat (retried with backoff while the lead's chat is busy). It tells again only at
  the growth rule of the owner's hint (half again or 50,000 tokens) or after the size
  fell below the marker (a summary), and never while a pending after-task summary exists
  or the chat is being summarised. The message names `agentpier_team_member_summarise`.
  The tool refuses a member that is not the caller's own or archived (409 member
  ended); `now` answers `busy` while the member's chat or task is active, `already`
  while it is summarised, `nothing`, or `summarising` once the work starts (the memory
  step answers at once); `after_task` on an idle member behaves like `now`, otherwise
  it stores `summaryAfterTask` on the member's team record (survives restarts, cleared
  on archive) and `TeamService.reconcile` starts it once the member is idle, before the
  next lead request or delegated task reaches the chat (the send meets the summary and
  waits). Both chats get a note. While the owner talks in that chat himself
  (`ownerTalking`: a person's own turn, `directOrigin`, runs there or was accepted
  within `ownerChatQuietMs` = 60 minutes, or a queued message of his waits for it; a
  work-goal continuation is recorded as `kind: "owner"` and counts too) the
  tool answers `owner` for both choices, which tells the lead to leave the chat to the
  owner and his **Summarize now**; a pending after-task summary is dropped at its next
  run, and `MemberLongChats.check` sends no hint (AGENTPIER-248).
- **Authorisation.** The server resolves the lead from the attempt and checks every
  target: own member, not archived, `lifetime: "permanent"` for tasks, finished and
  temporary for archive (checked again inside the archiving transaction). By the
  owner's decision questions and tasks never wait for an approval; they run as soon
  as the member is free. A member therefore acts on the lead's text with its own
  capabilities: a member with full shell access or bound MCP servers uses them for
  a lead's request without asking. A member whose shell is set to approval still
  asks the owner before every command of such a turn (exec approvals do not depend
  on who started the turn), and an agent with its own Telegram bot for other people
  should only lead members whose shell and servers the owner accepts for that.
- **Files.** Questions never write. A task may use `write`/`edit`/`apply_patch` in the member's
  own workspace only when the owner explicitly asked for it in this very turn
  (AgentPier chat or Telegram, not forwarded). The tool's quote must be a
  whole-word, verbatim excerpt of the owner's own prose in that message, which is
  read as for mentions (below): never code, block quotes, struck-through text,
  links, images, footnotes or HTML, nor a Telegram message's quote, code, pre,
  link or strikethrough formatting, and nothing of a message over 20000 characters
  or nested more than 24 levels. The quote must:
  - name the member: its whole display name as whole words (not when a longer name
    of another member is meant, "Max Ops" for "Max"), or a word of it of three
    letters or more that no other member carries and that is no everyday word;
  - say to ask or delegate in a verb form (`ask`, `delegate`, `assign`, `frag`,
    `fragt`, "frage den/die …", `delegier…`, `beauftrag…`, `übergib`, "gib … an",
    "lass … machen", "let … do", "hand … over"; `lead-request-proof.js`);
  - stand in a message without any negation or limit to reading, anywhere in it,
    as for mentions (owner decision; `nicht`, `kein…`, `nie`, `niemals`, "don't",
    "do not", `not`, `never`, `no`, "read only", …); the owner can send such an
    instruction on its own;
  - not follow a quotation mark, so pasted or quoted text is never the owner's
    instruction.

  An @mention is a second way (AGENTPIER-68, owner decision): when the owner's own
  message of the turn mentions a member with `@<display name>`, a task to that
  member in that turn may write without any quote or ask verb. AgentPier finds the
  mention itself, and the lead's quote never counts one. The message is parsed as
  the chat renders it (`treeMentions` in `member-mentions.js`, shared by the proof
  and the chat's chips), so a mention counts only where the owner sees a chip:
  - never in code, block quotes, struck-through text, links, URLs, images,
    footnotes or HTML, nor in a Telegram message's blockquote, code, pre,
    text_link or strikethrough entities (kept by the channel inbox as `hidden`
    ranges of the turn context), never from a character reference (`&#64;`) or an escape
    (`\@`), and never right after a letter, digit or path or markup character;
  - names match case-insensitively by a simple per-character fold, without
    normalisation, so look-alike or invisible characters mention nobody; a name two
    members share proves nothing;
  - any negation or limit to reading anywhere in the message (`nicht`, `nichts`,
    `kein…`, `ohne`, "nur lesen", "Finger weg", "in Ruhe", "don't", "isn't",
    "read-only", "just read", "hands off", "leave … alone", …) means no mention
    proves anything; the owner can send such an instruction on its own;
  - no quotation mark may come before the mention;
  - messages over 20000 characters, nested more than 24 levels or that fail to parse
    have no mentions, and at most the first 20 are looked at.

  Each mention proves one task. One owner sentence proves one task per member across
  both ways, each quote is used once and a turn proves at most three; standing team permission does not count. The grant is
  stored with the request (`writeAllowed`, `ownerProof`) and holds only during the
  task's own running attempt (`TeamBridge.toolPolicy`, `LeadRequests.mayWrite`).
  `MEMORY.md` and `memory/` stay read-only in every spelling the write guard repairs
  and through links in the workspace (`lead-request-writes.js`), so a task cannot
  plant instructions for the owner's own chats. Every other task runs read-only. The lead's agent settings → **Team › Teams** mark each task "may write" or "read-only".

- **Team usage levels.** The lead's team policy carries `usage`
  (`onRequest`, `suggest`, `autonomous`; `team-policy.js`). Policies stored
  without it read as `suggest`, which is also the default for new agents. Before each
  turn `AssistantConfig` adds a "Your team" section to the lead's `AGENTS.md`
  (`team-guidance.js`, read by `LeadRequests.roster` while the team tools are
  offered): up to twelve members with name, role and lifetime, and the level's
  rules. Busy states stay out (`agentpier_team_members` reports them), and the
  section stays out of the configuration fingerprint, so a roster or level change
  only rewrites the file (`verifyBootstrap`). Under `suggest` and
  `autonomous` a third proof makes a task writable: the lead's quote of the owner's
  short yes (`ownerConsent` in `lead-request-proof.js`: the owner's own prose is at
  most twelve words, holds an agreeing word such as "yes", "ok", "go ahead", "ja",
  "mach das", has no negation or limit anywhere, the quote follows no quotation mark,
  and the message names no other member), once per turn, and only when the lead's
  last reply before the turn, read from the Gateway's history
  (`LeadRequests.lastReply`), names that member. Under `autonomous` a self-initiated task
  without proof in a turn of the owner's own message is writable as well, unless the
  message holds a negation or limit anywhere (`messageNegated`) or names the
  member (then only a valid proof makes it writable) (`autonomous: true`, accepted by `LeadRequests.mayWrite` with the same
  workspace and memory limits); forwarded, scheduled and member turns stay
  read-only (a lead's own `member-result` follow-up writes, see delivery below). Shell, SSH, project folders, GitHub and grants are untouched, and team
  proposals keep their rules. A request at that level whose owner message does not
  name the member is `selfInitiated` (shown as "self-initiated"). Team usage is
  `autonomous` by default since AGENTPIER-276 (a policy saved before the level
  existed reads the same); the owner can lower it to **Suggest** or **On request**.
- **Limits.** At most 16 open requests per lead. Every request counts toward the
  lead's loop guard.
- **Loop guard (AGENTPIER-276).** Nine overlapping rate caps (a lead's requests per
  minute and turn, its autonomous requests per turn and hour, members' requests to
  each other and their reports per hour, projects per day, SSH access proposals,
  routines on members and their interval, members' reminders) never fired in seven
  weeks and are gone. One loop guard per agent (`agent-loop-guard.js`) counts the
  actions it starts with these tools (lead asks and tasks, peer asks and tasks,
  reports, routines on members, members' reminders, projects, SSH access proposals)
  in a rolling window: 60 in 10 minutes, kept in memory. Beyond it the call is
  refused with `AGENT_LOOP_LIMIT` (429) and the reason tells the agent to stop and
  tell the owner. Approvals, the open-task rules and the owner's settings stay.
- **Delivery.** A request waits until the member is free (no running turn, no
  active team assignment) and then runs as an ordinary turn in the member's chat,
  shown there as the lead's bare text with "from <lead>". The member sees only the
  question or task, never the lead's conversation. The ask tool holds the lead's
  call for at most 110 seconds counted from the moment the bridge received it:
  OpenClaw's embedded harness gives plugin tools no own timeout, and its
  stuck-session diagnostics flag a call only after two minutes. Outside pull
  requests the team plugin contract holds an ask for 115 seconds against the
  pinned Gateway. An answer that misses the wait, or whose response could not be
  written to the caller, a task result or a failure reaches the lead as a hidden
  follow-up turn (at most 60,000 characters) once its chat is idle, and from there
  the paired Telegram chat when the request came from Telegram. Follow-ups that
  keep failing end as `FOLLOW_UP_FAILED`, shown on the request. The follow-up turn
  (`member-result`) acts like the lead's own work whatever the request was allowed
  (`member-result-writes.js resultTurn`: exactly the ledger request
  `lead-request-result:<id>` in the lead's chat, the lead still active): native
  writes in the lead's workspace and memory, each audited as `kind: "native-write"`
  with `via: "member-result"` and `leadRequestId`, and `agentpier_workspace` on the
  lead's own `projectFiles` and projects only (never shares; folder changes audited
  the same way). Its `coding_start` follows the project's standing permission like the
  lead's own turn (AGENTPIER-276; `via: "member-result"` on the action). The member's text never proves anything: SSH stays
  refused (`SSH_ORIGIN_REFUSED`), and so do grants and owner-only switches. A refused
  SSH command makes `LeadRequests.refusedChange` mark the request
  `resultWriteRefused`, the chat history marks that follow-up `goAhead`
  (`conversations.js goAheadMarks`), and the web chat offers **Go ahead** below the
  lead's reply while nothing newer was sent: it sends "Yes, go ahead" as a real owner
  message. A background command's follow-up run works like any run of the owner's
  chat (see **Command completions** below).
- **Answers.** The member's answer or result is its run's last reply, kept whole
  up to 65,536 characters; the request record keeps its first 2,000 code points
  (`answerTruncated`) and the whole answer has its own `text` row, pruned with the
  request. A longer one is cut by code point and stored with `answerCut`, also when
  OpenClaw serves it only as "message too large" (no `NO_TEXT` then); the ask tool result and the follow-up then carry `shortened: true`
  and tell the lead that the whole text is in the member's chat, as does a
  follow-up shortened to fit its own limit. The request in **Team › Teams** shows
  "Shortened" with a link to that chat.
- **Endings without a result** (AGENTPIER-284). A request that ends cancelled or
  failed stores why as `diagnostic`: `DEADLINE` (its `runTimeoutMinutes` ran out),
  `OWNER_CANCELLED`, `LEAD_CANCELLED`, `MEMBER_STOPPED` (the member's run was
  cancelled without a request, in its chat or by the runtime) or `RUN_FAILED`, next to
  the dispatch codes (`PARENT_ARCHIVED`, `MEMBER_ARCHIVED`, `DISPATCH_FAILED`,
  `OUTCOME_REVIEWED`). The follow-up (`lead-request-text.js fitted`) and a terminal
  tool result carry the code with a `reason` sentence, a deadline also
  `timeLimitMinutes`, and the follow-up tells the lead to give the owner the reason;
  records from before derive the code from `cancelledBy`. At a deadline, and when the
  member's run stopped or failed on its own (not on the owner's or the lead's
  cancel), the member's last reply of the run is kept like an answer but marked
  `partial` and sent as
  `partialResult` (`partialAnswer` for a question), never as `result`; the follow-up
  adds that the member's whole work is in its chat (after a deadline also that a
  report from the member may still follow), and **Questions and tasks** labels it "Partial result". The follow-up's
  turn context carries `outcome` (`deadline`, `owner`, `lead`, `stopped`, `cancelled`
  or `failed`), served on the history's event and request as `internalOutcome`, so
  the chat shows "A member's result: cancelled (time limit)" and the like instead of
  "A member's answer arrived". A members' request to each other does the same: its
  `peer-result` turn in the asking member's chat carries `outcome` and reads "A
  colleague's result: cancelled (time limit)" instead of "A colleague's answer
  arrived".
- **Tool calls and scheduled runs.** Plugin tools receive the session key but no
  run id (OpenClaw 2026.9.8 and 2026.9.9 tool context), so the bridge binds a call to the
  session's single active AgentPier attempt. Native runs never reach these tools,
  and only routine runs reach `write`/`edit`: they run in their own `cron:<job>`
  session, which has no attempt; check-ins run with `toolsAllow: ["memory_search", "memory_get"]`,
  reminders with no tools, and routines with `routineTools`, which leaves out the
  plugin's tools apart from SSH, shared files, the lead's `members`, `ask` and
  `delegate` and a member's own `peers`, `peer_ask`, `peer_delegate` and `report`
  (pinned by the native heartbeat, reminder and routine tests). A
  routine run's `write`/`edit` pass the guard as their own origin
  (`TeamBridge.routineWrite`, see [workflows](assistant-workflows.md)).
- **Routine origin.** A lead's routine run reaches `members`, `ask` and
  `delegate` without an attempt: `TeamBridge.prepare` binds the call to the run
  session of a bound, enabled routine of a personal, non-archived agent with routines
  on (`routineRun`) and re-checks it on every step. `LeadRequestStore.caller`
  resolves the lead from the routine's chat (members and archived agents never lead),
  and the request is stored with `origin: { kind: "routine", bindingId, name }` and
  `routineRun` (the run session) in place of `parentRequestId`. A routine is not
  owner text: no quote, mention or yes is read. Its tasks write while the routine's
  **May write** is on, which it is by default (AGENTPIER-276); with **May write** off
  (`routineWrites: false` on its binding, set through the owner's
  `PATCH /api/assistants/:id/routines/:routineId` with `writes`, or by the agent's own
  `agentpier_routine` on the owner's direct request (below), audited as
  `kind: "routine-writes"`) they do not write (`writeAllowed: false`, no
  `ownerProof`, never `autonomous`) at every usage level. Otherwise its tasks
  count as the owner's standing instruction: the context records `writes: true`
  and the request `routineWrites: true` and `writeAllowed: true`, which
  `LeadRequests.mayWrite` accepts like an owner proof (`taskWritable`
  in `lead-request-store.js`); shared project folders write at their share's level in
  every task anyway. Questions run as usual. The same member checks apply as in chat (own member, not
  archived, tasks only to permanent members), the per-turn limit counts per run, and
  under `autonomous` a routine's requests are `selfInitiated` and count against
  `autonomousCaps`. An ask returns the answer inline within the wait; a later answer
  or a task's result reaches the lead as a follow-up turn in the routine's chat once no
  ask waits for it. **Team › Teams** marks such requests "Scheduled · <routine>".
- **Recovery.** Requests are durable records in the team store; settled ones are
  pruned after 30 days or beyond the newest 200 per lead (members' requests to each
  other and their reports count apart, with their own 200), and the scheduling pass
  reads only open or undelivered ones. A send whose outcome is unknown at a restart
  is adopted by its stable request id instead of sent again; an unknown member
  outcome ends `failed` once reviewed and is reported to the lead. Archiving a
  member fails its queued requests.

### Member questions, tasks and reports

Members of one lead reach each other and their lead without the lead relaying
anything (AGENTPIER-197; `peer-requests.js`, `peer-request-rules.js`,
`member-reports.js`, tools in `team-plugin/member-tools.js`):

- **Tools.** Every non-archived member's entry holds `agentpier_team_peers` (its
  siblings of the same lead with `memberId`, role, lifetime, busy state and
  `canDelegate`), `agentpier_team_peer_ask` (`{ memberId, question }`, waits like the
  lead's ask), `agentpier_team_peer_delegate` (`{ memberId, task, resultTo?: "me" |
"lead" }`, permanent siblings only) and `agentpier_team_report` (`{ kind: "result" |
"problem", text, files? }`, text up to 32,768 characters (code points, as the
  schema's `maxLength` counts them), up to 10 project file
  paths, which AgentPier names but never reads). The tool states the text limit; a
  longer text is refused whole (`REPORT_TOO_LONG`, which names the limit and suggests
  a project file in `files` or a second report), never cut, because AgentPier has no
  place for the rest that the lead could read. 32,768 characters with the files fit
  the lead's 60,000-character follow-up and the team bridge's 256 KiB request bound
  (raised from 128 KiB so four-byte characters fit too). The bridge (`memberActions` in `team-bridge-actions.js`) refuses them
  to leads and personal agents, and refuses the lead's tools to members. A member's
  routine run reaches them too (permanent members only), bound to its run session.
- **Records.** Questions and tasks are `lead-request` records under the lead
  (`parentAssistantId`) with `fromMemberId`, `fromAssistantId`, `fromName`,
  `fromConversationId`, `resultTo` and `origin: { kind: "peer", fromMemberId }`, run by
  the lead's scheduler but never counted against its caps. `parentConversationId` is
  the lead's main chat at creation, or `null` without one. Reports are records of type
  `report` with `origin: { kind: "member-report", reportKind, routine? }`, stored
  completed and delivered once.
- **Turns.** A member may start one in every turn of its own work (`peerTurn`), also
  while it handles a sibling's request or its result (AGENTPIER-276); forwarded
  content, a restricted user's turn and a memory step are refused (`PEER_TURN`). The
  sender's loop guard bounds chains and ping-pong.
- **Limits** (`peerCaps`, `reportLimits`):

  | Bound                                         | Value | Refusal            |
  | --------------------------------------------- | ----- | ------------------ |
  | Open requests per sender and receiver         | 1     | `PEER_OPEN`        |
  | Open tasks per receiver (also from the lead)  | 1     | `PEER_OPEN`        |
  | Requests and reports in the loop guard window | 60    | `AGENT_LOOP_LIMIT` |
  | Characters per report                         | 32768 | `REPORT_TOO_LONG`  |

  Each refusal of a request tells the member to report to its lead instead. A target
  outside the sender's lead, archived, or without a chat is `notFound`; a task to a
  temporary sibling is `memberRequestNotPermanent`.

- **Writes.** Questions never write. A task is writable only when the sender's turn may
  write itself (`peerWriteOrigin`, stored as `peerWrites`): the owner's message in the
  sender's own task chat, the writable lead task this very attempt runs, or a routine
  marked **May write**. The receiver works with its own tools, never the sender's
  grants or task shares. A request whose sender's turn the lead started (a lead
  question or task, a `team-member` assignment, or a routine with `createdBy: "lead"`,
  also an autonomous one; `peerLeadScope`, stored as `leadScope`) reaches only the
  lead's standing shares on the receiver (`sharesOnly`), for reads and writes, as the
  lead's own request would. Only the owner's direct turn with the sender or an owner's
  routine keeps the receiver's own grants plus standing shares, read-only unless the
  task is writable. Memory stays
  read-only (`peer-request` memory note), and `coding_start` from a peer request always
  waits for the owner.
- **Delivery.** The receiver's chat shows the request with the sending member as
  sender. An answer that misses the wait, or a task's result, goes as a hidden
  `peer-result` turn to the sender's chat (`peer-request-result:<id>`), which cannot
  change files or ask other members; it may note things in its own memory. With `resultTo: "lead"`, or when the sender can
  no longer be reached (archived, chat gone, or a temporary member whose task ended),
  it reaches the lead's current main chat as a `member-result` turn instead. Reports
  go to the lead's current main chat as `member-result` turns, one at a time per
  member (`MemberReports.held`), and wait while the lead has no main chat.
- **Lead visibility.** `peer-notes.js` adds a quiet `peer-request` event line to the
  lead's current main chat when a request starts and when it ends (who and how it
  ended, never the text). A request created while the lead had no main chat shows its
  notes in the main chat the lead has later. Notes are no lead turn and are pruned with
  their request. **Team › Teams › Questions and tasks** lists exchanges as "<member> →
  <member> · question/task" and reports as "Result from <member>" / "Problem from
  <member>"; `agentpier_team_members` shows the lead each member's requests from
  colleagues. The lead's "Your team" section and tool descriptions say that members can
  agree among themselves and report back.

### Coding requests from team members

Members in a team turn can request coding runs on the parent's current project
grants; [agent workflows](assistant-workflows.md#coding-requests-from-team-members)
describes the full behaviour. For operation:

- **Owner approval:** every member request waits for the owner's exact approval,
  in the parent's chat, the team card or the bound Telegram chat. The parent's
  standing permission to start pipelines never applies.
- **`GRANT_REVOKED`:** access or the pipeline definition changed between request
  and start, so the action failed and nothing ran. Grant the project again and let
  the member ask again; AgentPier never replays it.
- **Withdrawal on stop:** stopping the team or the requesting member declines its
  pending requests with `TEAM_STOPPED` (audited); they can no longer be approved.
  Runs that already started keep running and can be cancelled from their pipeline.
- **Follow-ups:** requests still open when the team finishes appear as pending in
  the team result; the parent's chat receives each one's final outcome later.

## Managed native memory and reminders (2026-10-08)

Agent settings now expose independent memory and Telegram reminder capabilities.
Existing definitions default to both disabled. Task-scoped team members get what
their lead grants them: a read-only copy of its memory and reminders created on it (see
[Team member grants](#team-member-grants-2026-10-17)); promoted permanent
members can opt in with their own settings and channel.
OpenClaw owns memory files, indexing, schedules, execution and run history.
AgentPier owns capability configuration, UI, original destination bindings and the
existing durable channel delivery outbox. It has no second memory index or clock.

### Memory

Enable **Remember information** in the agent's settings, then ask it to remember a
fact in chat. The settings panel reads and edits native `MEMORY.md` and `USER.md`
and, on OpenClaw, the day notes under `memory/`, and searches all indexed memory in
that agent's workspace; a search result opens its note at the matching lines. Saving
carries the native expected file hash (or expected-missing flag): concurrent agent
edits cause a conflict instead of being overwritten. Reload before reconciling such a
conflict. Every note saves through `PUT /assistants/:id/memory`: a root note goes to
the runtime, a `memory/` name to `NativeMemory.writeNote`, which accepts only a
Markdown note inside the workspace's real `memory/` folder (no `..`, no symbolic link
on the way, not the Dream Diary, the lead's mirror `memory/lead/` or the corpus
`memory/.dreams/`, never on Hermes) and replaces it atomically against its sha256.
`DELETE /assistants/:id/memory/notes?name=` deletes such a note under the same rules.
Both are owner content routes, so a user's own agent stays read-only for the owner,
and the activity log records `assistant.memory-saved` and `assistant.memory-deleted`
with `files` (the file name) only. A user deleting a note of her own agent
(`DELETE /me/agents/:id/memory/:name`) is recorded as `assistant.memory-deleted` too,
with her as the actor.
Saving an empty note clears that file; it does not purge chat history or other
workspace notes. Native file tools stay within the workspace.

By default the managed search uses OpenClaw's keyword provider `none`, requiring no
embedding account; the owner can switch on local embeddings
([Semantic memory search](#semantic-memory-search)). Transcript indexing and
cross-conversation recall stay off,
scheduled check-ins replace OpenClaw's own heartbeat (see
[Proactivity](#proactivity-check-ins-2026-10-12)), and dreaming runs only when the owner
switches it on ([Dreaming](#dreaming)).
Skill Workshop's review mode (`plugins.entries.skill-workshop.config.autonomous.mode`
since 2026.11.13) is explicitly `off`, so
enabling cron does not also start OpenClaw's skill reviews, unless an agent has
**Learns its own skills** switched on ([Self-learning skills](#self-learning-skills)).
Explicit repository memory access is now described in [agent workflows](assistant-workflows.md).
Comprehensive deletion/re-ingestion remains a follow-up.

#### Semantic memory search

**Agents › Runtime › Semantic memory search** is the owner's optional switch for
OpenClaw's vector search (`runtimes/openclaw/semantic-memory.js`, compiled by
`openclaw-config/semantic-memory.js`). Off, the
default, nothing changes: keyword search with provider `none`, and the compiled
`openclaw.json` is byte for byte the one from before the setting. On, notes and
queries are embedded by a local model, EmbeddingGemma 300M, so `memory_search` (the
agent's tool, check-ins, memory steps and the memory page's search) also finds a note
that shares no word with the query, across languages. It is one switch for the
whole Gateway: the embedding server and its model are loaded once and the index
rebuild needs the Gateway stopped, so there is no per-agent variant. Hermes agents
are not affected and show nothing: Hermes loads `MEMORY.md` and `USER.md` into every
chat and has no memory search (capability `semanticMemory`,
`unavailable("semanticMemoryUnsupported")`).

What OpenClaw 2026.11.6 does, verified against its `docs/plugins/llama-cpp.md`,
`docs/reference/memory-config.md`, `docs/cli/memory.md`,
`docs/gateway/local-model-services.md` and the plugin's code:

- `memory.search.provider: "local"` is served by the plugin `llama-cpp`
  (`@openclaw/llama-cpp-provider`, a JavaScript package that is not bundled with
  OpenClaw). It starts a llama.cpp `llama-server` on demand as a child of the
  Gateway (`models.providers.llama-cpp.localService`), sends embeddings over
  loopback and stops the server after ten idle minutes. The in-process
  `node-llama-cpp` runtime of earlier versions is gone.
- Left to itself the plugin downloads a server build from GitHub and the model from
  Hugging Face, at setup and again whenever its managed installation is missing.
- Once `openclaw.json` names another embedding provider than an agent's index was
  built with, that agent's `memory_search` returns nothing at all, keyword hits
  included, until `openclaw memory index --force` rebuilds the index, and that
  command refuses beside a running Gateway. Both directions pause (keyword to local
  and back).
- Where no index holds vectors yet, a rebuild with a local provider that cannot start
  (a model it cannot load, a missing system library) indexes by keyword alone and
  still exits 0.
- The model is `ggml-org/embeddinggemma-300m-qat-q8_0-GGUF`,
  `embeddinggemma-300m-qat-Q8_0.gguf`: 328,577,056 bytes, 768 dimensions, licensed
  under Google's [Gemma Terms of Use](https://ai.google.dev/gemma/terms). The
  repository is not gated, so the download needs no account; the terms still apply
  to whoever uses the model, which is why the switch names them and asks first. The
  plugin recognises it as its default model by its cache file name and then prefixes
  queries and notes with EmbeddingGemma's task prompts.

What AgentPier makes of it:

- **Pinned and verified, never fetched by the Gateway.** The plugin is part of the
  runtime lock (`runtime-manifest.js` `embeddingPlugin`, npm integrity; see
  [runtime updates](assistant-runtime-updates.md)). The server build
  (`embeddingServer`: llama.cpp release `b12774`, the build the plugin was made for,
  one archive per platform, 13 to 23 MB) and the model (`embeddingModel`) are pinned by
  URL, size and SHA-256 and installed by AgentPier (`embedding-assets.js`) below
  `<data>/assistants/embeddings/`: the server with every new runtime installation
  (the installer and the update path, never failing them) and again by the switch,
  the model only by the switch. The compiled configuration names the server through
  a start wrapper (`/bin/sh`, not the plugin's managed path, so the plugin never
  installs or restores a build), the model as an absolute local file (which the plugin
  only checks to be a GGUF file) and `fallback: "none"`. Neither folder is part of an
  update snapshot or a host backup.
- **The switch is a restart.** Switching on downloads what is missing (the model
  continues a partial download with a range request and is only used with the pinned
  size and digest), saves the setting and restarts the Gateway like **Restart now**:
  running agent work is interrupted, which the confirmation says; an account sign-in
  or an executing workflow refuses it (`SERVICE_BUSY`, nothing changed). Switching
  off saves and restarts the same way, and removes the model once the keyword
  indexes are back.
- **Every Gateway start reconciles the indexes** before the spawn (`beforeSpawn`,
  beside the [offline-only commands](#offline-only-commands)), with this start's
  `openclaw.json` written and no Gateway running. A marker in the Gateway's state
  tree (`state/agentpier-memory-index.json`) records the search every index was last
  rebuilt for and the model's digest. When the marker differs from what the start
  compiles, or an earlier rebuild did not finish, one offline
  `openclaw memory index --force` rebuilds every agent's index (agents whose memory
  is off included, so
  switching their memory on later never meets a paused index), and a rebuild for
  local embeddings is then checked with `openclaw memory status --deep --json`:
  every agent must report a valid index of the local provider and a working
  embedding probe. Because the marker lives in the state tree, an update snapshot,
  its rollback and a host backup carry it together with the indexes it describes.
- **Failure goes back to keyword search.** A failed or unverified rebuild for local
  embeddings switches the setting off with its reason, rewrites the file the Gateway
  is about to spawn with for keyword search and rebuilds the keyword indexes in the
  same start. A start also compiles keyword search, with the reason, when the setting
  is on but cannot run: the runtime has no embedding plugin (a rollback target), or
  the server or the model is gone. A rebuild the previous start or the previous
  AgentPier process left unfinished (its journal in
  `<data>/assistants/semantic-memory.json`) counts as interrupted: the setting goes
  off as `INTERRUPTED` and the next start rebuilds the keyword indexes. A keyword
  rebuild that fails as well is repeated by every later start.
- **States** (`GET /api/assistant-semantic-memory`, pushed over the live topic
  `runtime.semantic-memory`): `off`, `downloading` (bytes), `rebuilding` (stopping,
  indexing with agents done of total, starting), `on`, `degraded` (on, but keyword
  search is answering: `degraded.code`) and `failed` (off, with a stable reason
  code). `PUT { enabled, revision, acceptTerms }` answers 202 with the first state;
  the operation continues in the background. `PUT { enabled: true, repair: true,
revision }` is the repair of a degraded search.
- **"On" is shown only while embeddings answer.** With the indexes built, a local
  provider that stops working (a system library removed, the server or the model
  file gone or unreadable) does not pause the search: OpenClaw answers by keyword
  alone and logs a warning. Of what 2026.11.6 offers, only the search result says
  so: `details.provider` of `memory_search` is `"none"` instead of `"local"`.
  The RPCs `memory.status` and `doctor.memory.status` report the same for a
  working and a broken provider (`providerState.mode: "pending"`, embedding "not
  checked"), and a tool event carries no result. An agent whose index is empty is
  answered `"local"` without any embedding, so only an answer with hits proves
  that embeddings work. AgentPier therefore reports `degraded`:
  - when the installed server or the model is missing or has another size, looked at
    with every status read (two `stat` calls and the receipts; no hash). The model's
    bytes are hashed once per Gateway start; changed bytes go back to keyword search
    like a failed rebuild (`EMBEDDING_MODEL_CHANGED`);
  - when a memory search AgentPier issues itself (the memory page) is answered with
    `"none"` (`EMBEDDINGS_UNAVAILABLE`);
  - when a check finds it: one search with a query no note answers, per OpenClaw
    agent with memory (at most eight), so it embeds the query, finds nothing and
    records no recall. It runs when the owner opens the Runtime tab (the live topic's
    first watcher; once per Gateway process, which may start the embedding server
    once) and after an agent's own `memory_search` ended (at most every ten minutes;
    the server runs then anyway). Nothing is timed, in the browser or on the server.

  The same Gateway process does not recover by itself, even with the file back.
  **Repair** installs the server anew (which runs it once and names a missing
  library), downloads the model if it is missing or changed, restarts the Gateway and
  rebuilds and checks every index. If that fails, the usual fallback applies: off with
  the reason, keyword indexes in place. While an asset cannot be installed again the
  state stays `degraded` with that reason until the next Gateway start falls back.

- **An embedding server never outlives its Gateway for long.** The start wrapper
  writes the server's pid; before every Gateway start and at AgentPier's shutdown a
  process that still runs the installed server executable under that pid is stopped
  (`embedding-server.js`). OpenClaw reclaims such orphans only for installations it
  manages itself.

Measured with the contract below (2026-11-27, two agents with three short notes):

| Host                                   | Server memory while loaded | Switching on (rebuild) | Switching off (rebuild) | First search | Next search |
| -------------------------------------- | -------------------------- | ---------------------- | ----------------------- | ------------ | ----------- |
| macOS, Apple silicon (Metal)           | 544 MB                     | 20 s (13.0 s)          | 9.3 s (3.6 s)           | 3.0 s        | 38 ms       |
| Linux arm64 (CPU, Debian 13 in Docker) | 737 MB                     | 15 s (9.6 s)           | 8 s (3.1 s)             | 2.6 s        | 35 ms       |

The model takes 329 MB (313 MiB) on disk and the server 27 MB unpacked. "Server
memory" is the resident memory of the server's two processes (its router and the
process holding the model); it is freed after ten idle minutes. Switching times
are with the assets present, from the confirmation to the Gateway being ready; the
rebuild in brackets includes the check of a rebuild for local embeddings, the rest
is the restart. The macOS run shared the machine with a browser test run. A first
search after an idle pause starts the server and loads the model; with a server
executable macOS had not run before it took up to 8 s. A rebuild embeds every note,
so its time grows with the size of the memory; on Linux the pinned build runs on the
CPU.

Limits: the pinned Linux build needs glibc 2.34 (2.38 on arm64) and the OpenMP
runtime (`libgomp1`, which the installer adds on Debian and Ubuntu; a host without it
gets `EMBEDDING_SERVER_UNUSABLE`). A provider that breaks while it is on is noticed
with the next search AgentPier sees an answer of (above), not at the moment it
breaks: until then agents get keyword hits while the state still reads on. Session
transcripts stay unindexed, as before.

A release that ships this needs **Upgrade notes**: existing installations must
activate the new OpenClaw runtime under **Agents › Runtime › OpenClaw updates** before
the switch is offered (same OpenClaw version, new lock with the embedding plugin);
keyword search and every compiled configuration are unchanged until the owner
switches it on; switching it on downloads 329 MB from Hugging Face under the Gemma
Terms of Use and restarts the agent service; Linux hosts need `libgomp1`
(`sh scripts/install.sh --dependencies-only`); and a later release that pins another
embedding model switches the setting off with a reason, to be switched on again.

The native contract `tests/integration/assistant-semantic-memory-contract.test.js`
proves it on the pinned Gateway with the real plugin, server and model
([memory qualification](assistant-memory-qualification.md#semantic-memory-search)).

#### Self-learning skills

OpenClaw's Skill Workshop (`docs/tools/self-learning.md` and `skill-workshop.md` of
the pinned runtime) lets an agent save procedures as **learned skills** in
`<agentDir>/workshop-skills/`. It is the bundled `skill-workshop` plugin: AgentPier
lists it in its restrictive `plugins.allow` and writes its review mode to
`plugins.entries.skill-workshop.config.autonomous.mode` (OpenClaw refuses to start
with the earlier `skills.workshop` key). It also stamps OpenClaw's migration markers
(`meta.migrations.skillWorkshopPlugin` and `skillLibraryToolSplit`), so Doctor leaves
the policies as written and does not grant the new `skill_library` tool (authoring and
sharing a personal skill library) next to `skill_workshop`. The mode is Gateway-wide
(`auto` is OpenClaw's default); what it has per agent is tool policy: an agent whose
tools lack `skill_workshop` is never reviewed and saves nothing.
AgentPier maps the agent's **Learns its own skills** (`skillLearning`,
`skill-learning.js`) onto both (`openclaw-config/skill-learning.js`):

- An agent that learns holds `skill_workshop` in its `tools.allow`, once native tools
  are ready. No other agent does, and the global `tools.allow`, every agent's upper
  bound, names the tool only while at least one agent learns. No other tool is added.
- The mode is `auto` while at least one OpenClaw agent learns by the rules below,
  else `off`. So with no agent learning the compiled `openclaw.json` is the one from
  before the option. Only OpenClaw's agents count: a desired agent names its runtime,
  and the compiler leaves every other runtime's agents out.
- A change applies live with the agent's entry: one `config.patch` moves the entry,
  the global tool and the mode, and the readback checks all three
  (`agent-apply.js`), in the layout the running configuration uses. `skills.workshop`
  and `plugins` stay locked paths: only the compiler writes them, never an override.
- Never for an archived agent, a task member, an agent of restricted users (a learned
  skill bypasses `agents.entries.<id>.skills`, the list that limits what such an
  agent reads; refused with 409 `USER_AGENT_SKILL_LEARNING` on create and update,
  never compiled whatever its record holds, and removed from the record when the
  agent is assigned), or an agent with its own bot for other people (the review reads
  the agent's other sessions with `sessions_history` and `sessions_search`, which
  are those people's chats). Such an agent counts as not learning for its own entry
  and for the global tool and the mode, on every path that writes them: a start (the
  bots it compiles), an agent apply (the bots the running Gateway was started with)
  and a live MCP apply (the bots the senders store holds). Its settings show the
  switch locked with that reason (`skillLearningLocked: "channelBot"`, trait
  `skills.channelBotsLearn` `false`); the stored choice stays and applies again once
  the bot is gone.
- `skills.status` reports a learned skill for its agent with `source:
"openclaw-workshop"` and `blockedByAgentFilter: false`; the skills sub-port adds
  the port's `origin: "local"`, and the skills page lists it as the agent's own. An
  assigned bundled or catalog skill of the same name is shadowed for that agent, as
  for any skill in the agent's folders.

`tests/integration/assistant-skill-learning-contract.test.js` checks this on the pinned
Gateway: the tool in `tools.effective` and in a real turn for the learning agent
alone, the mode in both directions live and after a restart, a user's agent with a
stored "on", and the report of a learned skill.

#### Thinking level and fast mode per agent

Since 2026-11-27 an OpenClaw agent may hold a thinking level and a fast mode of its
own ([agents](agents.md#model-behaviour)): `runtimeOptions.openclaw.thinking` (one
of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `adaptive`, `max`, `ultra`)
and `.fastMode` (`true` or `false`), each stored only when set
(`runtimes/openclaw/openclaw-options.js`). `agentEntry` compiles them into the agent's
managed entry as OpenClaw's `agents.entries.<id>.thinkingDefault` and
`fastModeDefault` (`docs/tools/thinking.md` and
`docs/gateway/config-agents/entries-and-multi-agent.md` of the pinned runtime). An
unset option leaves its key out, so OpenClaw's own order decides: the model's
`params.thinking`, then `agents.defaults.thinkingDefault` (the owner's **Thinking
level** for all agents), then the provider's default. A start removes a key an
earlier one wrote, and a live apply sends `null` for it (a merge patch keeps an
omitted key); the apply's readback compares both keys.

- **Who holds them.** Any agent of its own: the owner's agents, shared agents, users'
  agents and permanent members. Only the owner writes them (`runtimeOptions` is locked
  for users, `user-agent-settings.js`). A temporary member stores none (a write is
  refused with 409) and is compiled with its lead's (`memberOptionsOf`,
  `runtimes/runtime-options.js`): its desired state takes over what the runtime's
  options module names as `inherited`. The lead's options are part of the member's
  apply fingerprint, and `followLead` re-applies running members when the lead's entry
  changed, so a change reaches them at once.
- **Live.** Saving runs the agent's apply (`recompiles`), never a restart.
  `tests/integration/assistant-model-options-contract.test.js` pins on 2026.11.6 that
  both keys are accepted for every level, that the next turn uses the new level also
  in a chat that already ran (no level sticks to a session), that `null` removes a
  key, and that the Gateway keeps its process.
- **No per-model list.** OpenClaw clamps a level the model does not have instead of
  failing the turn, so AgentPier offers the whole enum and reads no model catalog. On
  an OpenAI-compatible endpoint whose model is marked `reasoning: true` the contract
  measures `reasoning_effort`: unset `medium`; `minimal`, `low`, `medium`, `high`
  as named; `xhigh`, `max` and `ultra` `high`; `adaptive` `medium`; `off` sends no
  effort. A model without thinking gets none at any level. Fast mode adds no
  `service_tier` on a custom endpoint; it is a provider feature (OpenAI, Anthropic).
- **The surface.** OpenClaw registers `modelOptions` at the slot `agent.identity`
  (ADR 0007), so the group shows only for OpenClaw agents. Hermes compiles one
  `agent.reasoning_effort` per home from the level for all agents
  ([Hermes runtime](hermes-runtime.md#advanced-settings)) and has no fast mode; a
  per-agent level there is not wired.

#### Loop protection

Loop protection is always on and is OpenClaw's own: since 2026.11.12
(openclaw#206754) its tool repeat guard protects every agent unless
`tools.loopDetection.enabled` is `false` (`docs/tools/loop-detection.md` of the
pinned runtime). The third identical call in a row gets a system note; the twentieth
does not run and ends the turn with `tool_repeat_limit` ("OpenClaw stopped this
turn: the model called <tool> with the same arguments 20 times in a row.").

- **AgentPier compiles nothing** for it ([agents](agents.md#model-behaviour)). The
  earlier per-agent switch (`runtimeOptions.openclaw.loopDetection`) is gone: a
  stored value is never read, and a write that still sends the key has it ignored
  (`openclaw-options.js` `retiredKeys`), so the rest of the options save and the
  next save drops it. A Gateway start rebuilds the entry's `tools` without the
  key; a live apply removes a `tools.loopDetection` an earlier AgentPier wrote with
  `null`, and the apply's readback treats a leftover key as drift.
- **On 2026.11.6**, the rollback target, OpenClaw's rolling loop detectors are off
  by default, so agents there run without loop protection (the owner's decision).
- **Measured** by `tests/integration/assistant-model-options-contract.test.js`: with
  no key in the configuration, a model that repeats `exec` with the same command
  gets the note on the third result and the run stops at the twentieth request with
  status `error`. `assistant-web-tools-compiled-contract.test.js` checks that
  AgentPier's own applies and a Gateway restart leave no key in any entry.

<a id="fallback-models"></a>

#### Fallback models per agent

Every agent entry used to hold `model: { primary, fallbacks: [] }`, OpenClaw's strict
"no fallback", so an outage of the model's provider failed the turn. An agent can
now name up to two fallback models ([agents](agents.md#fallback-models)).

- **The setting** is `runtimeOptions.openclaw.fallbacks`, an ordered list of
  `{ connectionId, modelId }` (at most two, `openclaw-options.js`), validated on a
  write: no repeat, not the agent's own model, a connection of kind `openrouter` or
  `endpoint` that can serve now (409 `fallbackUnavailable`; one already stored
  stays although its connection went away), never a ChatGPT login (400
  `fallbackKind`). Read tolerantly, so a rollback starts the agent. A temporary
  member stores none (409 `modelOptionsTaskMember`) and takes over its lead's.
- **Why no ChatGPT login.** A ChatGPT model ref carries its account as
  `openai/<model>@<profile>`. OpenClaw strips that pin from a fallback candidate
  (`splitTrailingAuthProfile` keeps only the model, `model-selection-shared` of the
  pinned runtime) and then chooses among the `openai` profiles itself, so with two
  accounts AgentPier could not say which one answers. OpenRouter and endpoint
  connections are compiled as providers of their own with their own key
  (`ap-<connection>-<uuid>`), which a fallback ref names exactly.
- **Compiled twice, the same way.** A Gateway start knows no model connection
  while it compiles (`agentEntry` leaves `model` alone); the start's provider
  preparation (`AssistantProviderSynchronization.prepare`) then resolves each
  agent's model and its fallbacks, writes `models.providers.<id>` for each
  (endpoint transport, key, image input and the other per-model fields exactly as
  for a primary) and `model: { primary, fallbacks: [refs] }`. A live apply resolves
  them again (`resolveOptionConnections`), writes missing providers first
  (`providerPatch`) and the model with its fallbacks in the agent's patch
  (`agentPatch`, with `agents.entries.<id>.model.fallbacks` as a replace path so a
  shorter list drops items); the readback compares the list (`agentDrift`). The
  list applies to the agent's next turn without a restart.
- **Left out, never a failure.** A fallback whose connection is missing, without its
  key or unresolvable is skipped at both places; so are the agent's own model and a
  repeat. An agent whose own model is gone is blocked as before and gets no
  fallbacks: a fallback never stands in for a removed primary. A fallback's
  connection counts for `uses()`, so a change to it requests the Gateway restart.
- **No default chain.** The list is always written, empty without fallbacks:
  OpenClaw replaces `agents.defaults.model.fallbacks` with an agent's own list and
  never merges, so no agent picks up a chain it did not name.
- **OpenClaw's semantics** (`docs/concepts/model-failover.md` of the pinned runtime):
  it first retries the same model, then rotates auth profiles of the provider, then
  moves to the next model. Rate limits, overload, server errors, timeouts, refused
  keys, billing and a model that is not found advance; an abort, a content refusal,
  a terminal run timeout and local errors do not. A fallback does not change the
  session's model (`modelOverride` stays unset; `sessions.list` reports
  `activeModel` beside `model`): the next turn starts at the primary. After a rate
  limit the session keeps the fallback in memory for 10 idle minutes, 30 at most; a
  refused key rests the provider (cooldown), during which the primary is skipped.
  Routine and check-in runs use the agent's list (no `payload.fallbacks` is
  written). A session with a model override would be strict, and AgentPier sets
  none.
- **What the owner sees.** OpenClaw reports a fallback three ways, all with its
  internal provider ids: `lifecycle` frames (`fallback_step`, `fallback`), a second
  `chat` `final` with the status line "↪️ Model Fallback: …" (content blocks marked
  `openclawStatusNotice`), and assistant messages "Model switched from … to …" mirrored
  into the transcript (`openclawDeliveryMirror.kind: "model-fallback"`). AgentPier
  turns `fallback_step` into the run step `{ type: "fallback", model }` with the
  model id alone (`openclaw-events.js`, `run-steps.js`: one step "Answered by a
  fallback model" per run), reads the status line as no reply and no end of the run,
  and marks the mirrored messages `entry.status`, which the chat history leaves out
  (`publicMessages`). The agent's instructions still name its own model.
- **Capabilities follow the primary.** What an agent may do is decided by its own
  model: image input for `view_image` and attachments
  (`AssistantModels.imageInput`), the PDF model the tool guard names
  (`pdf-policy.js`: the agent's own model or the owner's PDF fallback, never a chat
  fallback) and image creation through the ChatGPT account. When a fallback
  answers, OpenClaw clamps the thinking level for it and drops images it cannot
  take with a note in the turn; no tool is added or removed.
- **Measured** by `tests/integration/assistant-model-fallback-contract.test.js` on
  2026.11.6: a primary that refuses its key is asked once, a fallback that does not
  exist is skipped at run time and the second one answers; the run receipt names
  `requested` and `effective`; the events yield one fallback step with the model id,
  one reply and no provider id in any reply; the history shows the turn and the
  reply only; the session's model stays the primary; and `fallbacks: []` fails the
  turn without asking another model, all without a restart. A separate measurement
  on the same runtime: a provider answering 500 was retried 8 times in about 90
  seconds before the fallback answered, and one answering 429 with `Retry-After`
  was still being retried after four minutes.
- **Not verified:** a ChatGPT account as the primary with a fallback (the contract
  runs custom providers only), and fallbacks for sub-agents (AgentPier grants no
  `sessions_spawn`).
- **Hermes** has its own `fallback_providers` and `fallback_model`, which AgentPier
  does not manage ([Hermes runtime](hermes-runtime.md)); a Hermes agent shows no
  fallback rows.

#### Memory wiki

OpenClaw's bundled plugin `memory-wiki` (`docs/plugins/memory-wiki.md` of the pinned
runtime, checked against 2026.11.3) compiles an agent's knowledge into a wiki of
pages with sources, claims and dashboards. An agent keeps one while its runtime
option `runtimeOptions.openclaw.memoryWiki` is on ([agents](agents.md#capabilities);
ADR 0007, decision 10). The plugin serves the whole Gateway and registers its tools
for every agent, so AgentPier (`openclaw-config/memory-wiki.js`):

- loads it only while at least one non-archived OpenClaw agent keeps a wiki:
  `memory-wiki` joins `plugins.allow` and its entry is compiled as

  ```json
  {
    "enabled": true,
    "config": {
      "vaultMode": "bridge",
      "vault": { "scope": "agent", "renderMode": "native" },
      "obsidian": { "enabled": false, "useOfficialCli": false },
      "bridge": {
        "enabled": true,
        "readMemoryArtifacts": true,
        "indexMemoryRoot": true,
        "indexDailyNotes": true,
        "followMemoryEvents": false
      },
      "ingest": { "autoCompile": true },
      "search": { "backend": "local", "corpus": "wiki" },
      "context": { "includeCompiledDigestPrompt": false }
    }
  }
  ```

  Without such an agent nothing of the plugin is compiled: `openclaw.json` is the one
  from before the option. `plugins` stays a locked path.

- grants its five tools (`wiki_status`, `wiki_search`, `wiki_get`, `wiki_apply`,
  `wiki_lint`) to the agents that keep a wiki alone, in their `tools.allow`; the
  global `tools.allow` names them only while one does. A start, an agent's live
  apply (with its readback) and the live MCP apply write the same global list.
- never for an agent shared with users, a user's own agent or a temporary team
  member: refused with 409 (`memoryWikiShared`, `memoryWikiUserAgent`,
  `memoryWikiTaskMember`) on create, duplicate and update, removed from the record
  when the agent is assigned to users, read as off by the options module and never
  compiled whatever a record holds.
- never for an agent whose own Telegram bot for other people this Gateway runs (the
  owner's decision of 2026-11-17, as for learned skills): `wiki_apply` would let
  strangers' prompts write lasting pages. Turning it on is refused with 409
  `memoryWikiChannelBot`; connecting such a bot drops the stored value; and every
  path that compiles the tools or the plugin counts such an agent as without a wiki
  (a start by the bots it compiles, an agent apply by the bots the running Gateway
  was started with, a live MCP apply by the senders store). Its settings show the
  switch locked with that reason (the view's `ownChannelBot`).

**Bridge mode.** At each wiki tool call, and at each Gateway read of the wiki
(`wiki.overview` and `wiki.get` start a source sync too, so opening the read page
imports notes the agent wrote since), the plugin imports the agent's own memory notes, which memory-core exports with memory
search off and provider `none`, as source pages of the agent's vault, and only those
whose owner is that agent. The contract test showed both with AgentPier's memory
settings; a synthesis needs a source id to cite, which an isolated vault without
ingestion could not offer the agent. Memory event logs stay out. The plugin makes no
model or embedding calls of its own, and URL ingestion is off.

**Vault.** `<OPENCLAW_STATE_DIR>/wiki/<runtimeAgentId>/` (`assistants/state/wiki/`),
outside the agent's workspace, so `tools.fs.workspaceOnly` keeps the agent's file
tools out; the agent reaches it only through the wiki tools, which resolve the vault
of the calling agent. OpenClaw calls this a same-process knowledge boundary, not an
operating-system boundary. A compiled cache lives in `plugin_blob_entries`, the
source sync records in `plugin_state_entries` (namespace `source-sync`, each naming
the absolute path of an imported note; [backups](backups.md#agent-databases)).
Deleting an agent removes its vault; switching the wiki off, or assigning the agent
to users, keeps the vault but grants no tool and shows no page. The plugin's sync
records of a deleted agent stay in OpenClaw's database (paths only, no text) until
OpenClaw prunes them.

**Prompt.** The plugin's prompt supplement lists only the wiki tools an agent holds:
an agent without them gets no wiki section, and no bundled wiki skill reaches any
agent (`agents.defaults.skills` is `[]`). `memory_search` is not offered, so its
corpus supplement is not reached either.

**Restart.** `plugins.allow` is read only at a start. The supervisor records whether
the running start loaded the plugin (`memoryWiki`); a save or a create (a duplicate
included) that switches on the first wiki while it did not, or while a start is
under way, needs a restart: in the app the pending restart with the reason
`runtimeOptions`, elsewhere the confirmation `runtimeOptionsRestartRequired`
(`confirmRestart`). Further agents
and switching wikis off apply live; the plugin leaves at the next start.

**Read page.** The owner reads an agent's wiki through `agentFiles.wikiPages` and
`wikiPage` (`wiki.overview` and `wiki.get`, scope `operator.read`), behind
`GET /api/assistants/:id/wiki` and `/wiki/page?lookup=`, owner only with the privacy
check of memory files. The live topic `agent.wiki:<id>` carries the list and is
pushed when a turn of the agent ends a wiki tool call. The list's `state` is
`ready`, `empty` (OpenClaw's `compile-required`: nothing compiled yet, until the
agent's next wiki call) or `building` (OpenClaw's `rebuilding`, with its
`retryAfterMs`; a fresh vault answers this until its first background sync ends, which it
starts itself); while the last read said `building` the topic is sampled every 2 s for
visible tabs. A Gateway without the plugin (`unknown method`, the restart still
pending) is answered with 503 `memoryWikiNotLoaded`. An archived agent has no page.

**Downgrade.** An AgentPier from before the wiki reads `runtimeOptions.openclaw` as
an option of a runtime without options and leaves it out: the agent starts without a
wiki. Its first start compiles `openclaw.json` without the plugin entry and
`memory-wiki` in `plugins.allow`, so OpenClaw no longer loads the plugin; the vault
folder and the plugin's rows stay unused on disk and come back into use after an
upgrade. A save of the agent's settings in that older release refuses the stored
option as unknown (`optionsUnknownKey`): switch the wiki off before downgrading.

`tests/integration/assistant-memory-wiki-contract.test.js` checks this on the pinned
Gateway: the compiled entry accepted, the tools in `tools.effective` and a real turn
for the agent that keeps a wiki alone, no wiki section in another agent's prompt, the
import of its memory notes, a page filed with `wiki_apply` and read back through the
sub-port, no vault for other agents, the state rows and their public backup copy, and
live switches without a restart.

#### Usage

The owner sees the tokens and, where a price is known, the cost of an OpenClaw
agent ([agents](agents.md#usage)). AgentPier keeps no ledger: the figures are
OpenClaw's own usage report, checked against 2026.11.6
(`docs/reference/token-use.md` and `docs/gateway/protocol/rpc-system-and-channels.md`
of the pinned runtime), read through two methods of the runtime port
(`openclaw-usage.js`):

- `sessions.usage({ key })`: one chat since it began. Gateway method
  `sessions.usage` with `{ key, range: "all", mode: "gateway", limit: 1 }`, and
  `sessions.describe` for the context of its last model call (`totalTokens` while
  `totalTokensFresh`, of `contextTokens`).
- `agents.usage({ agentId, days })`: all of an agent's sessions (chats, routines,
  check-ins, its bot) over the last `days` calendar days. Gateway method
  `sessions.usage` with `{ agentId, startDate, endDate, mode: "gateway", limit: 1 }`;
  the days are the Gateway's own (the host's time zone).

Both answer `{ tokens: { input, output, cacheRead, cacheWrite, total }, cost,
pending }` from the report's `totals`; an agent's also `from`, `to` and `daily`
(`aggregates.daily`, the days without usage at 0). `usage.cost` and
`sessions.usage.timeseries` are not called: `sessions.usage` carries the same totals
and the split by provider that the cost rule needs.

**Cost.** `cost` is `{ amount, currency: "USD", partial }` or `null`, summed from
`aggregates.byProvider` (`{ provider, count, totals }`):

- OpenClaw records what a provider billed when the answer names it (OpenRouter's
  `usage.cost`), else an estimate from the model entry's `cost` (USD per 1M tokens).
  A call with neither counts in `missingCostEntries`; a model entry without `cost`
  on a custom provider has no price (OpenClaw's catalog prices only its own
  providers).
- AgentPier compiles `cost` for OpenRouter models from the provider catalog
  ([model connections](assistant-model-connections.md#prices)). Endpoint models have
  no price in AgentPier and get none.
- Only the providers AgentPier compiled for a connection (`ap-…`) count toward a
  cost. A ChatGPT account runs on OpenClaw's own `openai` provider: whatever
  OpenClaw's catalog would estimate for it is ignored, as a subscription has no
  price per token.
- No priced call: `null`. Some calls without a price (`missingCostEntries`, or
  another provider's calls in the same range): `partial: true`, the amount a lower
  bound.

**Pending.** Right after a turn OpenClaw still computes the session's report (rows
marked `computing`, `cacheStatus.status` not `fresh`). The adapter reads it again
after 250, 500 and 1,000 ms; a report still incomplete then is answered with
`pending: true`. The session's context size follows its report at a run's end: a
session with usage and no current size is described again after 250 and 500 ms.

**Reads and live updates.** `AgentUsage` (`agent-usage.js`) serves
`GET /api/assistants/:id/usage` (`{ periods: [today, week, month], daily, pending,
updatedAt }`, three port reads) and `GET /api/assistant-conversations/:id/usage`
(`{ tokens, cost, pending, context, updatedAt }`). A read is kept for 60 s per agent
and per chat and shared while in flight (2 s for a pending one), so an open page
costs the Gateway one report; OpenClaw caches its own for 30 s. The values are the
live topics `agent.usage:<agentId>` and `agent.chat-usage:<conversationId>`
(`live-usage-topics.js`): the chat path signals both when a run of the chat ends
(`finished`, `aborted` or `failed`), which also drops the kept figures; a pending
value is sampled every 2 s for visible tabs. Usage outside a chat (a routine's own
session, the agent's Telegram bot) shows with the next read.

**Who reads it.** Owner only. The agent route is a content route of kind `agent`:
a user's own agent only under her opt-in. The chat route answers 404 for a user's
chat, opt-in or not (its figures would count turns from before it), for a chat
without a session and for a runtime without the `usage` capability. Restricted
users have no usage route or topic. The web app asks for usage only where it shows
it: for an agent whose runtime view states the `usage` capability as available,
never for a user's own agent or a user's chat. A read that fails leaves the chat
header without a figure and the Overview rows at "—" with one quiet line.

**Hermes** declares the capability unavailable (`usageUnsupported`): it reports a
session's context size only.

`tests/integration/assistant-usage-contract.test.js` checks this on the pinned
Gateway with a local model server: a turn's tokens (input without the cached part),
no cost for a model without a price, OpenClaw's estimate for a model entry with
`cost`, the billed amount of an answer that names one, the context of the last
call, and an agent's range with its days.

#### Persistence, compaction and visible failures (AGENTPIER-99)

An agent once said it had saved a plan without ever calling `write`; the conversation
was compacted and the plan was gone. Four rules close that gap:

- **Guidance.** `skipBootstrap` keeps OpenClaw's own workspace templates (and their
  "write it down" routine) out, so the managed `AGENTS.md` section
  (`assistant-bootstrap.js`) carries a short `## Memory` routine whenever memory is
  on: the conversation is compacted and is not memory; durable facts and plans go
  to `MEMORY.md`, day notes to `memory/YYYY-MM-DD.md`, written when the owner shares
  them; never claim "saved" without a successful write in the same turn; say plainly
  when a write is refused. Team members also learn that memory is read-only in
  turns their lead asks or delegates. When the agent's `write` and `edit` are
  withheld (no live guard), the section says memory is read-only right now. Turn
  admission rewrites `AGENTS.md`, so existing workspaces pick the text up on their
  next turn.
- **Pre-compaction flush.** OpenClaw 2026.10.3 and 2026.10.7 run the memory flush
  as a separate run (`trigger: "memory"`) in a detached internal session
  `agent:<id>:internal-session-effects:<runId>-<sha16>`, whose only file tool is an
  append-only `write` restricted to the day note (`memory/<date>.md`,
  "memory-triggered compaction runs expose only read and append-only write"). No
  AgentPier attempt is bound to that key, so the guard used to refuse it and the day
  note stayed empty. The source run reports the flush on its own session as the
  Gateway agent event `run_status` / `memory_flushing` (and leaves it with the next
  phase); `MemoryFlushes` follows those events. The team plugin forwards the hook's
  `runId`, and `flushWrite` (`memory-write-policy.js`) admits a write only when all
  of these hold: the tool is `write`; the key is the calling agent's flush key and
  names exactly the reported run id; the path is `memory/YYYY-MM-DD.md` for today or
  yesterday in the Gateway's user timezone (`agents.defaults.userTimezone`, else the
  host's); exactly one flush of the agent is reported, its session's single active
  attempt is the flushing run (attempt id or Gateway run id) and an owner or paired
  Telegram turn that is not forwarded, or the session is a routine run with routine
  writes; and the flush is still pinned to the first internal session that wrote for
  it. Every other key, path, tool, origin and ambiguity is refused and logged once
  per session; a flush report older than ten minutes is ignored.
  `assistant-memory-flush-contract.test.js` forces a compaction on the pinned
  runtime, checks that a forwarded run's flush writes nothing and that the owner
  run's flush appends to an existing day note.
  Residual risk: the hook sees only the tool name, path and content, not whether the
  `write` is OpenClaw's append-only flush writer, and the run-id match only ties the
  key to its own run: it does not tell a flush run from another internal
  `internal-session-effects` run. Within an owner run's flush window, another
  internal run of the same agent that wrote first could replace that day's note.
  The exposure is limited by the first-session pin (one internal session per
  flush) and the date bound (today's or yesterday's note only). Nothing in
  AgentPier starts other `internal-session-effects` runs today. A compaction the
  person asks for with **Summarize now** (`sessions.compact`, see
  [Live steps and stalled turns](#live-steps-and-stalled-turns)) runs no OpenClaw
  flush, so AgentPier runs its own memory step first (`memory-step.js`): a hidden turn
  of context kind `memory-step` in the chat itself, for an agent that may write memory
  (on a shared agent into its shared memory, see [Agents of restricted
  users](#agents-of-restricted-users)). `memoryStepWrite` admits only `write`/`edit` to
  the agent's own `MEMORY.md` or `memory/…` (never `memory/lead/`) and the toolPolicy
  and every bridge action refuse the session's other tools. AgentPier compiles Code
  Mode off (`tools.codeMode: false`), but OpenClaw still forces it on a turn it resumes
  from a Code Mode checkpoint after a restart, such as one begun before an update. In
  OpenClaw Code Mode the model sees only `exec` and `wait`; the step hook (`stepPolicy`, `memory-step-tools.js`)
  admits an `exec` only with the host-set hook `toolKind: "code_mode_exec"` (a shell
  `exec` carries none) and `wait`. `exec` is also one of OpenClaw's locked core tools,
  whose own hook (`lockedToolCall`) forwards the kind to `/tool-policy`; during a memory
  step `toolPolicy` admits the same Code Mode cell by the same rule (`codeModeControl`)
  and keeps refusing every other locked call, a shell `exec` included (an agent of
  restricted users runs no cell at all). Every tool call from the cell passes the step
  hook and the bridge's write guard on its own (OpenClaw wraps the cell's catalog tools
  in `before_tool_call`), so it reaches only the step's memory tools;
  `assistant-memory-step-code-mode-contract.test.js` switches Code Mode on, saves a day
  note from a cell on the pinned runtime and sees a write outside the memory refused
  inside the cell.
  The cell's own JavaScript is no tool call: it runs in OpenClaw's executor, by default
  Node `node:vm` in a worker, which OpenClaw documents as no security boundary (its
  QuickJS executor isolates more), and its `store()`/`load()` meet no hook. `wait` is
  admitted by name because the bridge cannot see whether a cell is open; a resumed cell
  gains nothing a new one would not, an accepted residual risk. The step is bound by the
  chat's own attempt, never reaches Telegram and is aborted like **Stop** after five
  minutes.
  OpenClaw's own pre-run flush during the step (`flushWrite`) may write the day note
  like a direct turn's. The step counts as saved only when its run completed after the
  write guard admitted at least one of its memory writes (or its flush's write,
  `MemoryStepWrites`); a completed run whose writes were all refused, or that wrote
  nothing, reports `unwritten` and leaves `memoryNotSaved`. The chat offers no **Try again** on a failed or stalled step
  and keeps showing that memories are saved while the step's outcome is uncertain.
- **Summarising status.** A long conversation makes OpenClaw shorten its history
  before it answers, which can take minutes. The pinned runtime signals it on the
  source session with Gateway `agent` events: before a run (preflight,
  `runSessionCompactionIfNeeded`) `run_status` / `memory_flushing` for the flush,
  then `preparing_context` when the flush ends and the compaction model call
  follows, then `preparing_workspace` for the run itself; inside a run the
  `compaction` stream with phase `start` and `end` (`willRetry: true` keeps it
  going). OpenClaw has no own run status for the compaction call
  (`preflight_compacting` stays internal), and a preflight compaction without a
  memory flush is not signalled at all. OpenClaw 2026.12.18 compacts a session that
  grew too long inside the next turn's run, before its model request: the memory
  flush still runs as silent maintenance and reports nothing, then the run's
  `compaction` stream reports `start`, the checkpoint's own model request reports
  `run_status` / `starting_model` (which does not end the status) and the stream
  reports `end`, so the chat shows the summarising status for that time. The
  compaction writes a context checkpoint under nine fixed headings (Goal, Pending
  asks, In progress, Next, Done, Decisions, Constraints, Exact identifiers,
  Unverified) and keeps the most recent 20,000 tokens verbatim; a model reply that
  lacks a heading is asked for once more, and after that the compaction fails and
  nothing is shortened (a manual compaction then answers `compacted: false` with
  the reason). `Compactions` (`compactions.js`) follows
  these events per session with the run id; `lifecycle` `end` or `error`, and any
  event of another run on the session (the end of a cancelled or dead run may be
  lost), ends it, a reconnect clears it and a status older than an hour expires on
  the next event or read. Only a start or end of a known conversation's compaction
  publishes `change`; the history carries `compacting: true` only while that run is
  the conversation's active attempt (its id or `runtimeRunId`), and the chat then
  shows "Summarising the conversation so far — this can take a few minutes for long
  chats." in the run
  line and "Summarising conversation" in the header. The finished compaction is a
  system message `__openclaw.kind: "compaction"` with `tokensBefore` and
  `tokensAfter` in `chat.history`; the chat history (and its cache) turns it into a
  note `compaction:<id>` at that place, which the chat shows as "Earlier messages
  were summarised (about N k → M k tokens)." Readers of replies (Telegram delivery,
  team results) take assistant turns only, and AgentPier never sets
  `agents.defaults.compaction.notifyUser`, so Telegram receives nothing.
  `assistant-compaction-contract.test.js` checks on the pinned runtime that the
  maintenance flushes and summarises between the turns without any event, and that
  the marker carries both token counts. OpenClaw's compaction safeguard checks every
  summary for its required sections (decisions, open to-dos, constraints, pending
  asks, exact identifiers) and the latest ask. On 2026.10.7 a compaction that splits
  a turn makes two summary calls (the history and the split turn's prefix; 2026.10.3
  made one), and a summary that fails the check is retried once, which costs two more
  model calls, and is then saved in a reduced form instead of cancelling the
  compaction as 2026.10.3 did. The chat shows the summarising status throughout
  either way.
- **No silent read-only window.** After a start or reconnect the guard reports
  within one interval (15 s). An owner or paired Telegram turn of a memory agent
  waits for it, outside the admission lock, but only until 20 s after the Gateway
  became ready (`write-guard-wait.js`); turns of one conversation keep their order
  while they wait. A guard that never reports holds no later turn: it is logged once
  per readiness, and the turns run read-only. Whether a turn ran read-only is
  decided after its apply: its `AGENTS.md` then says memory is read-only, and the
  chat shows a note.
- **Command completions and other runs of the owner's chat (AGENTPIER-185,
  AGENTPIER-276).** An owner turn may start a long background `exec` (a render, a
  build) and end before it exits. With `tools.exec.notifyOnExit` (OpenClaw's
  default) the Gateway then runs the same session once more; since 2026.11.13 also
  for a success without output (`tools.exec.notifyOnExitEmptySuccess`, now on by
  default, which AgentPier keeps). OpenClaw sends an
  ordinary event turn (`enqueueSessionEventForHost`, source `exec`) whose prompt,
  behind OpenClaw's usual timestamp envelope, is headed `[OpenClaw exec completion]`.
  OpenClaw (2026.11.13 and 2026.12.18 alike) lists per process an `Exec <status> (<id8>, <exit>,
<duration>)` line ending in `:` followed by the raw output (or ` with no output.`),
  joined by newlines, and closes with "Treat each completion result above as an
  internal continuation, …"; the transcript entry keeps only that body.
  `team-plugin/exec-processes.js` reads exactly this shape, in an event turn only;
  the prompts of OpenClaw before 2026.11.13 are no longer read. Because the output
  keeps its lines, a line of command output that imitates a completion
  line counts too; at worst the plugin refuses crediting or ends that one process
  early. Its agent events
  carry no mark (`isHeartbeat: false`). It writes the completion's user entry with the
  input provenance `{ kind: "internal_system", sourceTool: "exec" }` (2026.11.6 adds
  the `runId` of the run that started the command; `completionRun` accepts exactly
  that besides). That run has no AgentPier attempt.

  Until 2.12 AgentPier let such a run write only after proving, from the Gateway's
  own record of background processes, that the command came from the owner's own
  turn (`exec-continuation.js`); in practice the proof refused many of the owner's
  own follow-ups (`ORIGIN`, `UNTRACKED`, `PROCESS`) and the agent lost its notes.
  The owner decided (AGENTPIER-276) that their own agents are not blocked by the
  origin of a run. `owner-runs.js` now treats every run of the owner's own chat
  with one of their agents alike:
  - **Bound turns** of that chat (their messages, also from Telegram, check-ins,
    reminders, routine and result follow-ups) write natively, flush memory and use
    `agentpier_workspace` with the agent's standing grants (`ownerTurn`).
  - **Runs without a turn** in that chat's session (`ownerRun`: a command's
    follow-up, a heartbeat) do the same: `write`/`edit` pass the guard and are
    audited as `kind: "native-write"` with `via: "agent-run"`, OpenClaw's memory
    flush of such a run saves the day note, and `agentpier_workspace` calls are
    bound to the chat (`ownerRunBinding`, re-checked on every step) for project
    folders, the catalog, browser upload staging, project memory and coding
    requests (which follow the project's standing permission like the owner's turn).
    Folder changes are audited with `via: "agent-run"`.
  - What still decides: the chat is the owner's own (`ownerChat`: no restricted
    user's chat, no user agent, not archived, no task member); the chat's latest
    turn is not someone else's content (`foreignOrigin`: forwarded messages,
    members' reports, sibling results, lead tasks, users, SSH and SFTP results), so a
    run that follows it never acts on it; a turn whose send is still unresolved is never taken over
    (it proves itself or waits, `TURN_UNCONFIRMED`); and a ledger turn's own run is
    governed by its turn. The agent's Telegram bot for other people runs in sessions
    of no owner chat, so its runs get nothing. A memory step keeps its own narrow
    rules.
  - Shell, SSH, mail, coding sessions, team tools and owner-only switches keep their
    own approvals and origin rules; the command's output never proves an owner
    request.

  The team plugin still records background processes (`team-plugin/exec-processes.js`,
  for a work goal's wait, `background-commands.js`), but sends no record with its
  calls any more; AgentPier ignores the `exec` field an older plugin may still send.
  `CompletionRuns` (`completion-runs.js`) only tracks heartbeat-marked runs, so a
  goal's nudge waits for them, and Telegram follow-ups check the transcript entry
  (`completionRun`).
  `chat.history` also returns the completion's user entry. The chat history (`conversations.js`) never serves a user entry
  whose provenance kind is `internal_system`, whatever its source tool (OpenClaw's
  task, plugin and session events use the same kind), so it never appears as the
  owner's words; the completion run's reply is shown as before.
  `tests/integration/assistant-owner-run-contract.test.js`
  (`AGENTPIER_SHELL_CONTRACT_RUNTIME`) pins this against the pinned runtime: the
  completion runs in the chat's own session under a run id of its own, its
  transcript entry directly precedes its run's first record, its write passes,
  its workspace and `agentpier_share_file` calls are bound, and after a newer
  forwarded request its write is refused.

- **Visible refusals.** A refused write to `MEMORY.md` or `memory/` records one
  chat note per turn and reason (`memory-notes.js`, table `assistant_memory_notes`,
  newest 100 per conversation): forwarded content, a scheduled or automatic turn,
  a lead's task, another non-owner turn, a memory step's write outside its own
  memory, or a refused flush. A refused flush also logs one line per flush session
  with its time (ISO), code (`FLUSH_SHAPE`, `FLUSH_DATE`, `FLUSH_ORIGIN`,
  `FLUSH_UNREPORTED`, `FLUSH_SESSION`), path, session key and run id, never its
  content. A refused flush the
  Gateway did not report (for example after a runtime change renamed the event) is
  attributed to the agent's single active owner turn, so it never goes unnoticed.
  The chat renders them as quiet lines ("Memory not saved: …"). A run without an
  attempt that is refused (one after someone else's content, see above) records no
  note; the agent receives the guard's refusal.
  A declined, expired or failed project knowledge write (`memory_write`) hands one
  attributed follow-up turn (`memory-result`) to the requesting agent's
  conversation, so the agent can correct an earlier claim
  ([agent workflows](assistant-workflows.md)).

### Reminders

Enable **Allow reminders and routines**; no Telegram chat is needed. Request a
reminder in chat or create a one-time/daily reminder under **Automation** in
its settings. One-time
form values use the browser's displayed local timezone; daily schedules carry an
explicit IANA timezone. Native OpenClaw handles scheduling and timezone calculation.
The UI lists native state, next execution, run history and, for a reminder that also
goes to Telegram, separate Telegram outbox delivery status, with pause/resume, remove
and **Also send to Telegram** controls.

Every reminder, routine and check-in delivers to the agent's main chat: the person's
main AgentPier conversation (`channel: "agentpier"`, `main: true`, the one
`openConversation` returns and creates on first use, `mainConversation` in
`server/features/assistants/routine-targets.js`); further chats get none of them. A
Telegram pairing writes into that same conversation, so a paired agent's main chat is
its Telegram conversation. Creating a reminder or routine opens the main chat when the
agent has none yet; the binding stores it as `target` (`conversationId`,
`sessionKey`). A reminder runs isolated and tool-less; its text is recorded for the
chat (`assistant_routine_results`, kind `reminder`), which shows it as a message
marked "Scheduled · <name>", and a failed run as a quiet line. Routine and check-in
results instead leave the transcript for the main chat's **Events** area (the
history's `events`, `server/features/assistants/agent-event-area.js`). Every recorded result also
sends an `agent-routine` push notice that names only the agent and the conversation
it opens (`/agents/<id>/chats/<conversationId>`); a replayed completion sends none.

Telegram is an optional extra per binding (`telegram`: the paired chat's
`channelId`, `chatId` and `userId`, or `null`). It is on by default only for one
asked for from Telegram (and for a task member's reminder when its lead has a paired
chat); the settings and `PATCH` with `{ telegram, revision }` switch it, and
switching it on needs a paired chat (`reminderChannelRequired`, 409). The agent's own
`agentpier_reminder` and `agentpier_routine` tools take an optional `telegram`
boolean on `create` and `update` (AGENTPIER-195): only in a direct turn of the person
whose binding it is (`turnAudience`: an owner, Telegram or user turn that was not
forwarded), from any of her chats; scheduled, forwarded and member turns are refused.
`true` binds that person's paired, enabled chat (`pairedChannel`, or the Telegram turn's
own chat), never one the agent names; without one the tool fails with
`TELEGRAM_NOT_CONNECTED` (`reminderChannelRequired`), or, for a user who cannot pair
one there (a shared agent, or below Extended on her own; `canPairTelegram`),
`TELEGRAM_UNAVAILABLE` (`reminderTelegramUnavailable`). A replayed create finds its
binding by creation key before resolving the chat. `false` switches it off; without
the parameter creation keeps the default above and an update keeps the setting. A task
member's reminder never takes `telegram`; it follows its lead's paired chat. The Telegram
outbox is used only while it is on and that chat is still paired and enabled;
switching it off also holds back queued Telegram output. Unpairing never pauses or
removes a reminder or routine. Bindings stored before chat delivery kept their chat in
`source` and keep delivering there (`telegramOf`).

`agentpier_routine` also takes an optional `writes` boolean on `create` and `update`
(AGENTPIER-199), the routine's **May write** (`routineWrites`). It follows the
`telegram` rules for the turn (`turnAudience`: scheduled, forwarded and member turns
are refused with 403) and, like the settings, is the owner's alone
(`NativeRoutines.mayWrite`): a user's turn, or a turn on a user's own agent, fails
with `ROUTINE_WRITES_OWNER_ONLY` (`routineWritesOwnerOnly`, 403), even for `false`.
On `create` it is stored with the binding, so a replayed create returns the existing
routine as it now is; on `update` it goes through `setWrites`. Both are audited as
`kind: "routine-writes"` with `actor: "assistant"` and `channel: "tool"`. Without
the parameter a new routine stays read-only and an update keeps the setting. A lead
never sets it on its members' routines (`agentpier_team_member_routine` has no
`writes`).

The `agentpier_reminder` tool is a thin authorized adapter to native
`cron.add/list/update/remove`, reached through the runtime port's `routines` sub-port
(`runtimes/openclaw/openclaw-routines.js`); it does not implement scheduling. Chat mutations
require a current owner/Telegram turn, in the web chat as well as in Telegram. Creation keys bind the attempt and tool call;
the UI retains its creation key across retries of an unchanged form. Source bindings
store an agent, its target chat, an optional Telegram destination and operation
identity. Native jobs use a stable `declarationKey`; the pinned Gateway
returns declaration-based creation as `{ created, job, deliveryPreview }`.

Preparation failures can retry before submission. After uncertain submission,
recovery searches by the declaration key and never blindly creates another job.
Unresolved items remain visible for inspection/removal. Pausing and removing revoke delivery
before the native mutation, including lost acknowledgements, queued output and late
completion reconciliation. Only confirmed explicit resume restores paused delivery. Disabling reminders or archiving a permanent member/team
pauses its native jobs; restoring or re-enabling does not automatically resume them.
Runtime stop/restart refuses active native scheduled turns as well as chats. The
check reads every cron job of every agent (`cron.list` without an agent), so
check-ins, a lead's routines and jobs an agent created itself count too, not only the
reminders and routines AgentPier bound.

A private loopback receiver keeps its port and bearer token in
`assistants/reminder-webhook.json` across full application restarts; runtime updates
and rollbacks leave it in place. Host backups leave it out on purpose, because it holds a bearer secret bound to this host's port: a
restored data directory starts a new receiver, and reminders created before the
backup still name the old address, so delete and create them again after a host
restore. An occupied saved port
fails startup rather than silently changing job destinations. Incoming completions
must match the bound native job; job ID plus `runAtMs` deduplicates durable outbox
handoff. A changed Telegram pairing cannot redirect an existing reminder. The
browser receives no webhook credentials, native destinations or raw diagnostics.

Scheduled reminders have an empty tool allow-list and only return reminder text;
they do not initiate teams or service mutations. The model account and Gateway must
be available. Saved-prompt routines and manual/coding-completed events are now described in
[agent workflows](assistant-workflows.md). Service actions remain deferred. Native DST and extended downtime behavior are
covered by [schedule qualification](assistant-routine-qualification.md). Native webhook acknowledgement is
durable transfer into AgentPier, not Telegram delivery acknowledgement.

### Product qualification

The actual managed product configuration passed against pinned OpenClaw 2026.9.8
on macOS arm64 with a real ChatGPT account in disposable state:

- Agent-written synthetic memory, native read/edit/search and fresh-conversation
  recall after Gateway restart.
- Conversational native reminder creation, restart before its deadline, scheduled
  execution and exactly one acknowledged send through the existing Telegram
  adapter using a simulated transport.
- Native daily creation, pause and removal, plus full application restart with the
  same webhook endpoint, retained memory and no replay of completed delivery.

No synthetic personal Telegram messages were sent. Regression tests cover native
response shapes, stale note writes, repeated/lost acknowledgements, original source
binding, delivery deduplication, capability isolation and archival. Independent
review findings for late removal reconciliation, retryable preparation and archived
schedules were reproduced, fixed and rechecked without remaining blockers.

Historical product-stage validation: `npm run check` passed with 3,518 tests passed, 18 conditional skips and
zero failures. The relevant assistant suites passed 23/23 in Chromium and 23/23 in
WebKit; the new memory/reminder settings flow also passed on a 390-pixel viewport
in both engines after the final layout adjustment. All disposable qualification
state and copied credentials were removed after stopping the owned runtimes.

For the later merged branch, see the [release qualification](assistant-release-qualification.md).

## Web, browser and document capabilities (2026-10-11)

Agent settings group six more switches under **Web & documents**. All default to
off. Like memory and reminders, they are set only on permanent agents; archived
agents do not count. Task-scoped team members have no switches of their own and use
what their lead grants them (see [Team member grants](#team-member-grants-2026-10-17)).
The tools exist only in team mode (native teams), where AgentPier compiles them into
the Gateway's startup configuration.

| Switch             | Grants           | What it does                                                                                                                                                                                                            |
| ------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Search the web** | `web_search`     | Searches with the provider chosen under **Connections › Services for agents › Web search**                                                                                                                              |
| **Read web pages** | `web_fetch`      | Fetches a public address and reads its text; private, loopback and internal targets are refused                                                                                                                         |
| **Use a browser**  | `browser`        | Drives a separate, headless browser profile owned by AgentPier                                                                                                                                                          |
| **Read images**    | `view_image`     | Looks at images in the workspace, and with `image_view` in granted project folders; needs a model that accepts images                                                                                                   |
| **Read PDFs**      | `pdf`            | Reads workspace PDFs with the agent's own model, or the optional fallback under **Connections › Services for agents › PDF reading** when that model does not accept images (see [PDF reading](#pdf-reading-2026-10-19)) |
| **Create images**  | `image_generate` | Creates and edits images with `openai/gpt-image-2` through a signed-in ChatGPT account (see [Image generation](#image-generation-2026-10-18))                                                                           |

Web content is untrusted data. OpenClaw wraps fetched and browsed content as
external content, and the switches do not grant any other tool.

`web_fetch` reduces a page to its article with OpenClaw's bundled `web-readability`
plugin. A start names it in `plugins.allow` whenever the runtime bundles it; the
restrictive allow list would otherwise leave it off, and the tool would return the
whole page as Markdown (see the
[qualification](assistant-web-tools-qualification.md#compiled-configuration-in-team-mode)).

### PDF reading (2026-10-19)

**Read PDFs** (`readPdfs`, off by default, also grantable to task members within their
lead's own switch) offers OpenClaw's `pdf` tool. Since AGENTPIER-218 an agent reads
PDFs with its own model when that model accepts images. OpenClaw 2026.10.7 still takes
the model that reads a PDF only from the global `agents.defaults.pdfModel`: an agent
entry with its own `pdfModel` (or `imageModel`) is rejected as an unrecognized key, and
without an explicit model the tool picks the first image-capable provider it finds
among all configured ones (the agent's own model comes last), which need not be the
agent's own. AgentPier therefore never lets the tool choose:

- **The global model is always explicit.** A start that offers `pdf` writes
  `agents.defaults.pdfModel` as `{ primary, fallbacks: [] }`
  (`AssistantProviderSynchronization.preparePdf`): the owner's optional fallback model
  with its provider entry, or the placeholder `agentpier-unavailable/blocked`, which
  names no configured provider. An explicit model turns OpenClaw's own choice off; the
  placeholder fails with `Unknown model` and no other model is tried.
  `agents.defaults.pdfModel` is compiler-owned and locked for advanced settings.
- **The tool guard names each call's model.** The team plugin's `before_tool_call`
  hook (`pdfCall` in `team-plugin/tool-guard.js`) asks the bridge (`/pdf-policy`,
  `PdfPolicy` in `pdf-policy.js`) and sets `model` on every call: the agent's own
  model when it accepts images (`AssistantModels.imageInput`, the same facts its
  compiled provider declares), otherwise the fallback the running Gateway was started
  with, otherwise the agent's own text-only model. A `model` the agent passes is
  replaced. OpenClaw then reads with that model and no fallbacks, never with another
  provider. Without an answer (an agent that may not read PDFs, an unknown agent, an
  unusable model, the bridge away) the call is refused; an agent whose own model takes
  images but is unusable right now is refused too, not passed to the fallback. The reference is resolved like the agent's live
  apply, so it names the provider the Gateway runs; an agent's model change applies
  to its PDFs with the same live apply.
- **Fallback:** **Connections › Services for agents › PDF reading** optionally chooses a
  fallback model connection (OpenRouter, a custom endpoint or a ChatGPT account) and
  one of its models for agents whose own model does not accept images. Only ids are
  stored (`assistants/pdf-model.sqlite`); the key stays with the model connection.
  Choosing, changing or removing it while an agent reads PDFs needs a
  [pending restart](#pending-restart); until then the started fallback stays in use.
  Editing or deleting the fallback's connection counts as a change for every agent
  that reads PDFs.
- **Text only:** pages with little text reach a model that accepts images as rendered
  page images. A text-only model (an agent's own without a fallback, or a text-only
  fallback) gets the extracted text only (OpenClaw drops the images), so it cannot
  read scanned pages or pages without text, and a PDF without any extractable text
  fails. The PDF reading page says so for a text-only fallback.
- The switch is effective while the runtime bundles OpenClaw's `document-extract`
  plugin; it no longer needs a fallback. A start adds `pdf` to the global
  `tools.allow` and `document-extract` to `plugins.allow` (without it the tool refuses
  every PDF a non-native model reads). Like image creation, `pdf` waits for the proven
  tool guard, so switching it on for an agent applies live.
- The guard also refuses any reference with a scheme (`http(s)`, `file:`, `media:`):
  PDFs come from the agent's workspace (`tools.fs.workspaceOnly`), never from the web.
- The native contract `assistant-pdf-own-model-contract.test.js` pins this on the
  pinned runtime: the guard's model reads (page images for an image model, text only
  for a text-only one) while the agent names another, the placeholder reaches no
  configured model (an image-capable decoy provider included), a refused call reaches
  none either, and a started fallback reads for the text-only agent. Integration tests
  pin that the guard's reference equals the one the start compiled and that a provider
  change waiting for its restart names an unknown provider (the call fails).
- **ChatGPT accounts:** the reference names the account
  (`openai/<model>@<profile>`), but OpenClaw 2026.10.7 drops the profile when it
  resolves the pdf tool's model and reads through the `openai` provider without it.
  Like [image generation](#image-generation-2026-10-18), with several signed-in
  ChatGPT accounts any of them may read the PDF. The ChatGPT read path is not
  qualified natively (it needs real accounts).

### Image generation (2026-10-18)

**Create images** (`createImages`, also grantable to task members within their lead's
own switch) offers OpenClaw's `image_generate` while a ChatGPT account is signed in
(`AssistantModelAccounts.imageReady`: an `openai` OAuth profile with status ok or
expiring). Only then does the startup configuration add `image_generate` to the global
`tools.allow` and set `agents.defaults.mediaModels.image` to
`{ primary: "openai/gpt-image-2", timeoutMs: 180000 }` (compiler-owned: a stale image
model is removed). OpenClaw 2026.10.3 then routes the request through that OAuth
profile and the Codex Responses backend, not an API key. Like the web tools this is a
startup section, compiled with a ready account before any agent uses it: switching
it on applies live. An account signed in after the start takes effect at the next
restart, which an agent switching it on then leaves [pending](#pending-restart). Without a ready account (its last
known status, also while the service is away) the switch is disabled with a hint; the
agent's AGENTS.md mentions images only while it can create them.

With several ChatGPT accounts, OpenClaw picks the profile for an image request by its
own order for the `openai` provider (a stored order override, then `auth.order`, then
its default order), not by the account the agent chats with: the order is global, so
AgentPier cannot pin it per agent without changing it for every agent. Use one ChatGPT
account for image creation, or expect any signed-in one to be used.

Like the browser, `image_generate` is offered only while the plugin's tool guard is
proven, and every call passes its `before_tool_call` hook (`imageCall` in
`team-plugin/tool-guard.js`, `ImagePolicy` in `image-policy.js` through the bridge's
`/image-policy`):

- the calling agent must hold **Create images** now (its own switch, or its lead's
  grant for a task member);
- `model` may only name `openai/gpt-image-*`;
- a reference image with a scheme (`http(s):`, `file:`; inline `data:` stays local)
  needs **Read web pages** as well, since OpenClaw fetches web references itself and
  the tool would otherwise carry data out; local references come from the workspace
  and OpenClaw's shared media folder (`tools.fs.workspaceOnly`);
- there is no daily limit: each generation (status and list reads aside) writes an
  `assistant.executed` audit event with `kind: "image-generation"`, never the prompt.
  Databases from earlier versions keep their unused `assistant_image_usage` table.
  Refusals reach the model with a reason it can act on. An unavailable tool is to be
  reported plainly in the chat, never with "tell the owner": on an agent of users the
  person in the chat is a user. Its bootstrap likewise says the image goes to the
  person who asked for it, not to the owner.

`image_generate` runs in the background: its completion turn writes an assistant
message whose content carries `{ type: "image", artifactId:
"artifact_managed_image_<uuid>", alt, mimeType }`, and the image itself stays in
OpenClaw's managed media (`state/media/`). AgentPier copies every such image once into
the chat's share store (`GeneratedImages`, `generated-images.js`), after each finished
run of the conversation and on every history read: `artifacts.download` answers with
a short-lived ticketed path under `/api/chat/media/outgoing/`, which AgentPier reads
from the Gateway's own HTTPS origin with the pinned certificate
(`GatewayClient.download`, at most 25 MiB), keeping only bytes that prove to be an
image. The copy appears as an agent message at the time of the completion, can be
deleted by the owner and expires like any shared file. The completion's run id names
the background task, and so does the tool result of the turn that asked for it, so
the image follows that turn: to the lead's chat for a member, and to the paired
Telegram chat as a photo when the turn came from there. A routine's own run session
(`agent:<id>:cron:<job>:run:<run>`) copies into the chat its routine commits to and
to the Telegram chat it delivers to. Only images of an agent that may create images
are copied; each page read covers the newest 50 messages. A passing failure is
retried after 1, 2, 4 … minutes, at most an hour; an artifact the Gateway no longer
holds, one above 25 MiB or bytes that are no image end permanently: the chat shows the
image as no longer available. Each copy writes an `assistant.sent` audit event with
`kind: "generated-image"` (outcome `failure` for one that could not be kept).

The opt-in contract `tests/integration/assistant-image-contract.test.js`
(`AGENTPIER_IMAGE_CONTRACT_RUNTIME`, set by the `native-contracts` job, which runs it
with the other native contracts) runs the pinned runtime with AgentPier's compiled
configuration and a local fake of the OpenAI Images API (OpenClaw's QA switch
`OPENCLAW_QA_ALLOW_LOCAL_IMAGE_PROVIDER` admits the loopback endpoint) and verifies the
tool, the completion message and the copy into the chat. Its fake model reads images,
and the contract pins that the completion turn shows it the picture: since 2026.11.13
OpenClaw hands the generated image to that turn as an inter-session message, so the
agent sees what it made before it replies (2026.11.6 named the file only in its runtime
context, which the prompt image loader does not read). It uses an API-key route: the
ChatGPT OAuth route through the Codex backend is not qualified without a real account.

### Managed agent browser

**Install browser** in an agent's **Agent browser** settings (shown while no separate
browser app is there) and the **Chrome for Testing** card under **CLIs & extensions ›
Installation** (or its row under **Your tools** on the start page) install a
pinned [Chrome for Testing](https://github.com/GoogleChromeLabs/chrome-for-testing)
build without Homebrew or administrator rights (`server/features/tools/`
`chromium-installer.js`, `chromium-manifest.js`):

- The version and, per platform (`mac-arm64`, `mac-x64`, `linux64`, `linux-arm64`),
  the download URL, size and SHA-256 are pinned in `chromium-manifest.js`. Chrome for
  Testing publishes no checksums, so they were computed from the downloads when the
  version was pinned. Downloads come only from `storage.googleapis.com` over HTTPS,
  without redirects; size or hash mismatches fail before anything is unpacked.
- The archive is unpacked into `<data>/clis/.packages/chromium-<id>`, keeping file
  modes and the app bundle's relative links. `..` entry names, names that differ only
  in case, special files, absolute links and links leaving the browser folder are
  refused; no entry is written through a link unpacked before it; and once all are
  unpacked, every link must resolve (`realpath`) inside the browser folder, so a chain
  of links that leaves it together is refused as well. `<data>/clis/chromium` links to
  the active version and is switched atomically.
- macOS: AgentPier clears extended attributes (`xattr -cr`), so a quarantine flag
  never blocks the service. Chrome for Testing is only linker-signed (ad hoc, no sealed
  resources), so `codesign --verify` refuses even an untouched copy; the pinned
  SHA-256 is the integrity check.
- Every platform: `--version` must report the pinned version, and a short real start
  (`--headless=new --use-mock-keychain --dump-dom about:blank` with a temporary
  profile, the sandbox on) must render a page and exit cleanly. The mock keychain
  matters on macOS: from Chrome 157 a start without it waits on the login Keychain
  while it shuts down and exits with code 2. The sandbox is never switched off.
- Linux: `ldd` must resolve every shared library; missing ones are named in the
  error, for the owner to install with the package manager. Where the start fails and
  `kernel.apparmor_restrict_unprivileged_userns` is 1 (Ubuntu 23.10 and later), the
  error says the sandbox is blocked and points to [linux.md](linux.md).
- A full disk is reported as such. A server start sweeps an interrupted install's
  work folders and never-published version directories while no job runs; one
  process prunes at a time (the server runs one job, the installers hold the setup
  lock before the service starts).
- Detection compiles the versioned real path, so an install, update or removal
  changes the browser block. The agent settings then offer **Restart agent service**
  (`restartNeeded` in `GET /api/assistant-runtime`), with the usual confirmation; an
  agent switching its browser on meanwhile leaves a [pending restart](#pending-restart).
- The card under **CLIs & extensions › Installation** shows the installed version,
  **Update browser** when the pinned version is newer and **Remove**
  (`DELETE /api/tools/chromium`). The start page's row offers **Update** and keeps
  **Remove** in its ⋯ menu. Removal is
  refused (409) while an agent browser runs or the running agent service was started
  with the managed browser; stop the agent service first. An update keeps the
  previous version until the next install, so a browser still running from it is not
  pulled away.

Update path: raising the pinned version in `chromium-manifest.js` ships with an
AgentPier release. At the next server start an installed managed browser is updated
in the background (`ToolInstaller.keepChromiumCurrent`), and the installers
(`--with-agent-browser`, or any installer run on a host that has it) bring it to
the pinned version as well (`chromium-provisioning.js`). Without a managed browser
nothing is downloaded.

### Browser isolation

On request AgentPier installs its own agent browser (see "Managed agent browser"
below). `detectBrowser()` prefers that managed build, then looks in the platform's
standard locations for a browser app of the agents' own (Brave, then Chromium, then
Chrome for Testing) before Chrome, Brave, Edge or Chromium in general; the compiled
`browser` block names that one executable for every agent profile, so a profile is
always opened by the same app. On Linux each app is first checked to start, sandbox on
(`browser-launch-check.js`); one that cannot, such as a Chromium without a sandbox
helper under Ubuntu 23.10+'s AppArmor limit, is passed over and the agent's browser
settings name it and the cause ([Linux](linux.md#optional-assistants)). The block:

- uses only OpenClaw-managed profiles (`driver: "openclaw"`). OpenClaw's implicit
  `user` profile (which attaches to the signed-in system browser) and `chrome`
  profile (extension relay) are redefined as managed profiles on their own CDP
  ports, so no profile name reaches the owner's browser;
- gives every permanent agent with **Use a browser** a persistent profile of its own,
  `agent-<id>`, with its own CDP port from Gateway port + 20. A start draws the
  Gateway port again while another listener holds a port of its CDP range (+ 11 to
  - 110), as OpenClaw would refuse that browser for the Gateway's run. Logins and cookies
    survive restarts. Temporary team members borrow one of three member slots
    (`member-1` to `member-3`, or `member-visible-1` to `-3` when their lead's
    window is visible); AgentPier discards a slot's data when the member ends, and a
    promoted member takes it along as its own `agent-<id>` profile. Slot data no member
    holds (for example after AgentPier restarted) is discarded too;
- keeps the profile data in the Gateway's state directory
  (`assistants/state/browser/<profile>/user-data`), never in the owner's browser
  profile;
- sets `allowSystemProfileImport: false`, so the agent cannot copy cookies from a
  system browser profile, and `evaluateEnabled: false`;
- runs every profile `headless` unless the owner switches on **Visible browser** for
  the agent (**agent settings › Capabilities › Agent browser**). A visible window needs
  the separate agent app and a display; with only the owner's Chrome, or on Linux
  without `DISPLAY`/`WAYLAND_DISPLAY`, the profile stays headless and the setting
  says why. AgentPier passes `DISPLAY`, `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` to
  the Gateway when they are set; it provisions no Xvfb;
- passes `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`
  and `--disable-background-timer-throttling` through the global `extraArgs`
  (`antiThrottlingArgs`, since AGENTPIER-240): a visible window the owner keeps
  behind others would otherwise count as occluded, its renderer would lose priority
  and its timers would be throttled, and every snapshot or click then outlasts
  OpenClaw's 20-second browser budget. Headless browsers are unaffected;
- passes `--use-mock-keychain` through the global `extraArgs`. OpenClaw otherwise
  uses the macOS keychain for a new profile it launches visibly, which can prompt the
  owner from the service context. The cookies of every profile are then encrypted with
  Chromium's fixed mock key, as they already were for OpenClaw's headless profiles,
  so the profile folders count as credentials (see backups below);
- passes `--disable-auto-reload` through the global `extraArgs`
  (`policyGuardArgs`): the error page of a navigation the policy blocked would
  otherwise reload itself about a second later, after OpenClaw's guard has let go of
  the tab, and reach the blocked address before the tab closes;
- leaves `ssrfPolicy` unset by default, blocking direct navigation to loopback and
  private networks. This is not a browser-wide firewall: redirect rejection can
  occur after a request reached its target. `browser.noSandbox` is never set.

The owner can enable **Allow private networks for all agent browsers** under
**agent settings › Capabilities › Agent browser**. This is a **global** setting for
all agents and team members with browser access, including permanent members
receiving delegated work. It compiles
`browser.ssrfPolicy.dangerouslyAllowPrivateNetwork: true`. Private addresses,
localhost, link-local and cloud metadata addresses are then allowed, including
redirects to them. Only enable it when the agents and the pages they visit are
trusted. The sandbox and separate browser profiles remain enabled; `web_fetch`,
shell and other tools receive no additional permission.

![Global browser network setting awaiting restart](screenshots/agent-browser-private-network-en.png)

The owner confirms the global change in a dialog. AgentPier stores it with a
revision in `assistants/browser-network.json`, records `setting.activated` or
`setting.revoked` for `browser-private-network` in the activity log, and queues the
existing [pending restart](#pending-restart). The row shows the saved setting and
the active policy separately: while the restart waits for work to finish, the old
policy remains active, also when switching the setting off. A stopped service
compiles the setting on its next start. The normal Gateway restart closes browser
tabs and connections while retaining profile data and sign-ins. Failed restarts
remain visible in the pending-restart status.

Switching off removes the explicit policy at the next start rather than compiling
`dangerouslyAllowPrivateNetwork: false`, which would also block ordinary public
hostnames. It restores the existing navigation checks, not a network firewall or
an exact-host redirect guarantee. See
[Browser network access](assistant-web-tools-qualification.md#global-private-network-access)
for qualification and the separate limitations of exact-host releases.

The team plugin's `before_tool_call` guard asks AgentPier (`/browser-policy`, in
`agent-browsers.js`) before every browser call. The answer pins the call to the
calling agent's own profile on the Gateway host, whatever profile the model named,
and refuses `importprofile` in any spelling; without an answer the call is refused.
Like guarded writes, the `browser` tool is offered only once the Gateway's tool guard
has reported (`guardGatedTools`); a fresh start compiles it out and the guard's report
brings it back (`write-guard-reapply.js`), also after a reconnect that lost the guard.
Owner turns of a browser agent wait for the guard like those of a memory agent, and
the runtime status reports `WRITE_GUARD_PENDING` meanwhile. AgentPier also keeps the
limits:

- at most three visible agent browsers run at once. A fourth stops the least recently
  used one that is not busy; a browser is busy while it was used in the last five
  minutes, while its agent has a run in progress, or while the owner has one of its
  windows open (at most an hour after its last use, as for the idle stop). With all
  three busy the call is refused with a message the agent
  passes on. Only calls that can launch a browser count: `status`, `profiles`,
  `doctor` and `stop` never start one;
- AgentPier watches each browser it saw launched on its CDP port. A browser that
  ended (a stop elsewhere, a crash) no longer counts, and the next launching call
  watches the new one. A Gateway reconnect keeps the tracking; a failure or a new
  start drops it;
- a browser unused for 15 minutes is stopped (`browser.request` `POST /stop`), unless
  the owner has one of its windows open; then it stops after an hour at the latest;
- a visible browser starts parked, not minimized (since AGENTPIER-240). A small CDP
  client of AgentPier's on the profile's loopback port (`browser-window-keeper.js`)
  moves the windows a fresh launch opens to the bottom-right corner of the screen they
  are on, read from the page's `screen.avail*`, with 40 pixels left visible
  (`Browser.setWindowBounds`; without the screen's size far beyond every screen,
  where the window manager clamps it; a Wayland session ignores the position) and
  keeps focus emulation on every page. A minimized Chromium window marks its pages hidden and stops painting
  them: on a loaded Mac with OpenClaw 2026.10.7, every snapshot of a minimized agent
  window ran into the 20-second browser budget, and without focus emulation such a
  page reports `hidden` and paints no frames at all. A parked window stays normal and visible, and the
  anti-throttling flags keep it rendering at full rate while other windows cover it.
  The keeper polls `/json/version` while the browser launches; a browser that accepts
  and resets that connection (OpenClaw's bootstrap browser quitting) must only fail
  the poll. On macOS, Node 24's bundled undici turned such a reset into an uncaught
  `setTypeOfService EINVAL` (nodejs/undici#6075), so the server and the keeper load
  `server/lib/socket-type-of-service.js`, which makes that call best effort as
  undici 8 does (AGENTPIER-370).
  A step that fails while a cold launch is still busy (a CDP call over its two-second
  timeout, a page without its window yet) is tried again a few times on the same
  connection; whether a window is parked is decided when its first page shows up.
  The keeper records each window's bounds once placed (after a short settle): a
  parked one, a later one such as a login popup (left where it opened), and those of
  a browser that was already running. A window counts as the owner's (busy) only once
  it differs from that record (moved, resized, maximized or full screen); minimized
  it does not. OpenClaw's first launch of a new profile starts a bootstrap
  browser it ends at once; the keeper then waits once for the real browser on the
  same port. The CDP port is loopback-only and unauthenticated, like OpenClaw's own.

Switching the browser on or off for an agent, or switching its window on or off,
patches only that agent's profile into the running Gateway (`BrowserProfileSync`):
the agent keeps its CDP port, a new agent takes the lowest free one, and a running
browser whose profile changes is stopped first and starts again with the new mode on
its next use. The member slots are compiled whenever the browser is. **Reset browser profile** stops the agent's browser and
deletes its profile. An archived agent keeps its profile, since archiving can be
undone, and can still reset it. While an agent's browser runs, its chat header shows
**Browser running**.

Logged-in profiles widen what a misled agent can do: a page can try to make it act on
the accounts the owner signed in to. The browser stays an opt-in per agent; sign in
only where the agent needs it, and reset the profile to sign it out everywhere. The
guard covers the browser tool only: an agent with shell access runs as the owner and
can reach every agent's unauthenticated loopback CDP port and read the profile files,
whose cookies are encrypted only with Chromium's fixed mock key.

### Browser uploads

OpenClaw 2026.10.7's browser `upload` action (and the file chooser hook behind it)
accepts only files below its own uploads folder (`<openclaw tmp>/uploads`,
`resolveUploadPaths` in its browser `paths` module) or a direct child of its inbound
media folder. Its tmp root is `/tmp/openclaw` when that is a directory of the service
user that neither its group nor others may write, otherwise `openclaw-<uid>` below the
Gateway's `TMPDIR` (`assistants/tmp`); the uploads folder is fixed, with no
configuration key that could point it at a project. Project folders and the agent's
workspace are therefore refused by OpenClaw itself, and AgentPier stages files instead
([browser uploads from folders](assistant-workflows.md#browser-uploads-from-folders)):

- `agentpier_workspace` `browser_upload_stage` resolves and opens the file with the
  project read rules and copies its bytes from that opened descriptor into
  `<uploads>/agentpier-<hash of the data directory>/<agent id>/<random>/<file name>`
  (folders `0700`, the file `0600`; `browser-upload-staging.js`). Hard links are no
  option, since a project file with a second link is refused by every read, and a
  link or a copy by path could follow a folder swapped after the check. It is always
  a real copy: the uploads folder usually sits on another file system than the
  project (on Linux often a tmpfs, which holds the copy in memory).
- Disk use is bounded: one copy runs at a time per agent, at most 8 GiB per file,
  three files per agent (a fourth replaces the oldest once it is copied) and 16 GiB
  for all agents together. A copy must leave 1 GiB free on the uploads folder's file
  system, and on a tmpfs also 1 GiB of free memory; the bytes other agents are still
  copying count as used until their copy ends. A copy still waiting for the agent's
  earlier one or still running after 270 seconds (the agent's call waits 300) is
  cancelled, answers at once and leaves nothing (`UPLOAD_TIMEOUT`), also when its
  read hangs; other agents' copies never wait for it.
- The team plugin's browser guard sends an `upload` call's `paths` along with
  `/browser-policy`, and AgentPier lets the call through only when every path names
  a file the calling agent staged itself and that is still staged (also by its real
  path, a link to it or another spelling of the folder). Everything else is refused
  before OpenClaw sees it, with a reason that names `browser_upload_stage`: another
  agent's staged file, any other file of OpenClaw's shared uploads or inbound media
  folders, `media://` references and paths anywhere else. A chat attachment is
  uploaded by staging it from the agent's own `attachments/` folder (on a shared
  agent only one sent in that chat), or on a Hermes agent from the calling chat's
  file folder by its absolute path.
- The plugin reports each upload's outcome after the call (`after_tool_call`,
  `/browser-upload`); AgentPier then records it for the agent's staged files as
  `uploaded` or `failed`.
- Staged files go when AgentPier starts and when it stops cleanly (only below
  trusted folders of the service user), after six hours, and as soon as the agent is
  archived, removed or loses **Use a browser** (a temporary member that ended too):
  every change of the agents, and a check each minute, sweeps them. The browser reads
  the file while the website uploads it, so an upload still running when its file
  goes fails; stage it again.
- Pages on loopback or private addresses stay closed to uploads as to navigation
  (OpenClaw's SSRF policy covers the page an upload goes to).

An agent with the browser uploads what it may read without asking: a page it visits
could try to talk it into uploading a file from its folders, and the audit record is
the control for that. An agent with shell access runs as the owner and can bypass all
of this.

The `browser`, `mcp`, `secrets`, `env`, `plugins` and `tools` paths are locked
against configuration overrides; the compiler rewrites the browser block on each
start and removes any `mcp` block it did not write. `channels`, `bindings`,
`session`, `commands`, `approvals`, `accessGroups` and `models.providers.deepgram`
belong to the agents' own Telegram bots and are locked as well.

Owner overrides (layer 3, `runtimes/openclaw/openclaw-config/overrides.js`) reach only the paths on the
allow list in `runtimes/openclaw/openclaw-config/advanced-settings.js`, with a value their qualified
schema accepts; every other path, including any key a future OpenClaw adds, stays
AgentPier's. Each start first removes every allow-listed path from the existing
configuration and then writes the stored overrides, so a reset override never
survives in `openclaw.json`. Stored rows that are no longer allowed or valid are
skipped and logged by path. Overrides apply only to the runtime version the allow
list was qualified against (`advancedSettingsRuntime`, 2026.11.6); a rolled-back runtime
starts with OpenClaw's defaults. After an AgentPier update that moves the approval
(2026.11.3 to 2026.11.6), stored overrides therefore stay
inactive on the previous runtime until the owner activates the new one, and again after a rollback before commit
(`overridesFor`, `runtimes/openclaw/openclaw-config/overrides.js`).
The owner edits them under **Agents › Runtime › Advanced · for all agents** (the old `/settings/assistants-advanced` opens it)
(`GET`/`PUT /api/assistant-advanced-settings`, `advanced-config.js`; a save names the
shared setting by its id, `{ setting, value }`, and the answer lists per setting how
each runtime takes it, [ADR 0007](adr/0007-runtime-descriptor.md) decision 5). Labels and help
are AgentPier's own German and English texts. A `hot` or `none` setting is patched into
the running Gateway and stored only once OpenClaw accepted it; a `restart` setting
asks the owner to confirm a maintenance restart. While the Gateway is stopped, a
saved value applies at its next start. Each stored change is audited as
`setting.updated` (resourceType `setting`, the setting's `id` as resource id) with
`details.setting`, `from` and `to`; the audit schema keeps a value only as a scalar of
that setting's own type. A change undone because the confirmed restart failed is
audited as `setting.rolled-back` with outcome `failure`.

### Live view

The owner watches an agent's own browser at `/agents/<id>/browser` (**Open live view**
in the agent browser settings, the live preview in the chat header while the browser
runs, otherwise **Browser** there while the browser capability is on, and the ⌘K entry
"<agent>'s browser"; `browser-entry.js` decides). A stopped browser shows **Start
browser**, which starts it through the socket's `start` command (owner only). The
same socket carries the takeover's input ([Takeover](#takeover)).

- `browser-live-view.js` keeps one upstream screencast per agent, shared by every
  viewer. It asks the Gateway through `browser.request` for `GET /` (does the
  profile's browser run), `GET /tabs` and `POST /screencast` on the agent's own
  profile, and opens the ticket's `wsPath` on a second WebSocket pinned like the RPC
  connection (`GatewayClient.openStream`). The upstream closes when the last viewer
  leaves.
- The ticket is single-use and valid for 60 seconds; every connection mints a fresh
  one. Close code 4004 (tab closed) reconnects at once to the browser's selected tab,
  4003 (address blocked by the navigation policy) shows "This page may not be
  shown", other closes retry after two seconds.
- Without a pick the view follows the browser's selected tab and switches when the
  agent opens or closes one; the owner can pick a tab and **Follow the agent** again.
- A stopped browser shows **Start browser**, which launches the agent's profile
  within the visible-browser limit (`AgentBrowsers.ownerStart`, with a 30-second
  budget for a cold launch); until the state reports it running, the view says
  **Starting the browser …** and the button waits (also on a cold `?takeover=1`
  start), and a failed start's error shows below the toolbar. A running one shows **Stop browser** (also while no
  picture arrives), which stops the profile the view shows through the same path as
  the idle stop (`AgentBrowsers.ownerStop`, `browser.request` `POST /stop`): its tabs
  close, its profile stays, a takeover ends, and the agent's next browser call starts
  it again. While a turn used the browser within the hold (`busy` in the view's
  state) or someone holds control, the view asks first (**Stop the browser?**). A
  stop the Gateway refuses is reported ("The browser could not be stopped. It keeps
  running.") and the browser stays tracked. Like **Start browser** it is a live-view command of a viewer who may
  drive, not an audited event; a view-only viewer gets neither. A watched browser
  stays tracked, so the window keeper keeps its focus emulation; an untracked running
  one (after an AgentPier restart) is tracked again within the visible limit. Only the full live view keeps a browser from the
  idle stop, for at most an hour; the chat header's preview never does, so an open
  chat cannot keep a browser running or block another agent's.
- At most eight viewers watch one agent's browser (close code 1013 beyond). An
  upstream socket that sends no first frame within ten seconds (one that does not
  open, or one that opens but shows nothing, as after the agent restarted its
  browser) is dropped and retried; tries without a picture back off from two seconds,
  doubling up to 30 seconds, and the first frame resets the wait. A new ticket is
  minted only once the old upstream socket closed (at most a second): OpenClaw shares
  one screencast per tab and restarts it, with a first frame, only after its last
  viewer left, so a static page would otherwise stay blank; a refresh asked
  for during another (a tab pick) runs right after it. The status line of a refused
  upgrade names its status (401 Unauthorized, 403 Forbidden). A login that ends
  closes the view with 1008, and the page then stops reconnecting. A view still
  admitted, but now only to watch or now to drive, closes with 4000 and the page
  reconnects at once.
- The web app connects to `/api/assistants/<id>/browser-stream` behind the login
  and the origin check of the chat stream. The server sends JSON state messages and
  forwards OpenClaw's binary frames unchanged (a four-byte header length, a JSON
  header, the JPEG); the chat header's preview asks for one frame a second
  (`?preview=1`). A viewer that cannot keep up loses frames instead of queuing them.
  Viewers send `select`, `follow`, `start` and `stop`, and while holding control the
  takeover's input and toolbar commands ([Takeover](#takeover)); anything else, and
  any binary message, closes the socket.
- The page address, title and tab list reach the page in these state messages as the
  server learns them: the screencast's `ready` and `meta` messages carry the address
  of the shown tab as it changes, and the stream's refresh (every three seconds, and
  at once after a toolbar command) lists the tabs. The page never polls.
- Frames are never stored on disk or logged. The server keeps each stream's newest
  frame in memory and sends it to a viewer who joins, because the screencast sends a
  frame only when the page repaints (and once when it starts); a dropped upstream
  forgets it. The browser keeps only the newest as an object URL while the view is
  open, so the app's Content-Security-Policy allows `blob:` images
  (`img-src 'self' data: blob:` in `server/http/security.js`); without it every
  browser refuses the picture. The artifact viewer's policy stays without `blob:`.

### Takeover

**Take over** in the live view (or **Take over** beside the chat header's preview,
which opens the live view taking control) lets the owner use the agent's browser to
sign in, solve a check or search, and **Hand back** returns it.

- One login session of the owner holds the lease per agent (`browser-takeover.js`).
  Other devices see "You are controlling this browser on another device" and can
  **Take over here**, which moves the lease; other tabs of the same session share it.
  A chat preview never takes over or sends input. Opened with `?takeover=1`, the
  live view starts a stopped browser, takes over once the picture is live and then
  drops the parameter.
- Take-over requests: an owner's agent with the browser is told in its managed
  instructions (`assistant-bootstrap.js`, "Browser sign-ins") to ask for a sign-in or
  check with the link `[Take over my browser](agentpier:browser-takeover)`. The
  owner's chat lets only that `agentpier:` link through its URL check and shows it as
  a button to `/agents/<id>/browser?takeover=1` (`TakeoverLink.jsx`); anywhere else
  it is plain text. There is no take-over tool: the agent's browser calls are refused
  while the owner holds it, as below.
- While the owner holds it, the tool guard refuses the agent's browser calls with
  "The owner is using this browser right now … Wait until the owner hands it back"
  (`ownerControl`). While a user holds her own agent's browser the refusal says "Your
  user is using this browser right now" (`userControl`), and while a user who drives a
  shared agent holds it, "A user of this agent is using this browser right now"
  (`sharedUserControl`). A call that was already running finishes; it may overlap the
  first input.
- The lease ends on **Hand back**, after ten minutes without owner input (a warning
  a minute before), 30 seconds after the session's last full view closed, or when
  the browser stops. If the agent was refused during the lease, the end (except at a
  shutdown) queues a note in the agent's most recent chat, in English like the
  refusal: "The owner has handed the browser back to you. Continue the browser task
  where you left off." It is delivered once the agent is idle. A message already
  queued there (the owner's own, or a device's note) keeps its place: the note waits
  in memory behind it and takes the queue's place once that message has been sent or
  taken back, so it goes out after it (`queued-notes.js`, shared with the device's
  note); a restart forgets a note that waited so. A lease the agent never
  noticed wakes no chat. The takeover bar with **Hand back** stays visible whatever
  the picture's state.
- The owner did not write that note, also when their lease merely ran out. It is
  queued with an origin of its own (`queued_messages.origin`, `queued-messages.js`
  `queuedOrigins`) and its turn is recorded as `browser-hand-back` instead of
  `owner` (`queued-dispatch.js` `turnContext`), as a device's note is recorded as
  `device-hand-back`. The chat shows it as an event line ("The browser is available
  to the agent again. The agent was told."), not as the owner's message. What the
  owner adds to the waiting note makes it their own message: the origin is cleared
  and the joined text goes out as their turn. In a restricted user's chat see
  [Agents of restricted users](#agents-of-restricted-users): the same origin, with
  her id.

  What the `browser-hand-back` turn gets, by gate:

  | Gate                                                      | The note's turn                                                                                                                     |
  | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
  | Browser, previews, files, projects, goals                 | as every turn of the owner's chat that is not someone else's content (`owner-runs.js` `ownerTurn`): the agent goes on with its work |
  | Android devices (`agent-device-origin.js`)                | use only; create, reset and delete answer `DEVICE_OWNER_TURN_REQUIRED`                                                              |
  | SSH and SFTP (`agent-ssh-origin.js`)                      | class `refused` (`SSH_ORIGIN_REFUSED`), on a `trusted` host too                                                                     |
  | Mail (`mail/agent-mail-origin.js`)                        | class `refused` (`MAIL_ORIGIN_REFUSED`): nothing is read or sent                                                                    |
  | Reminders and routines (`reminder-audience.js`)           | refused: none listed, created, changed or removed                                                                                   |
  | Teams (`team-store.js`)                                   | a proposal waits for the owner's approval; no standing authorization, no `/team` or checkbox                                        |
  | Lead tasks (`lead-request-store.js`)                      | run read-only: no owner proof, no autonomous write                                                                                  |
  | Peer tasks (`peer-request-rules.js`)                      | run read-only, in a member's own chat too                                                                                           |
  | Goal anchor (`work-goals.js`)                             | a goal set in that turn is anchored to the owner's latest own message in the chat, never to the note                                |
  | Write guard after a Gateway start (`write-guard-wait.js`) | the turn waits for it like the owner's own turn                                                                                     |

  `tests/integration/browser-hand-back-origin.test.js` sends the note through the
  real queue and dispatch and pins each row.

  A release that ships this needs **Upgrade notes**: after a browser hand-back
  (**Hand back**, or the takeover running out) the agent's next turn no longer counts
  as started by the owner. It goes on with the browser task, files, previews and its
  Android devices as before, and the chat shows an event line instead of a message
  from the owner. Actions that need the owner's own message wait for one: running an
  SSH command or an SFTP transfer, reading or sending mail, creating, changing or
  deleting reminders and routines, starting a team without approval, tasks that let
  a member change files, and creating, resetting or deleting an Android device. An
  agent that needs one of them right after the hand-back says so; the owner's next
  message, or text they add to the note while it waits, allows it as before.

- Input travels on the live-view socket as `pointer` (move/down/up with button,
  buttons and click count; a drag is down, moves with the button held, up),
  `wheel`, `key` (down/up with key, code and modifiers), `text` and `paste`
  (text from the owner's paste event; AgentPier never reads the clipboard). Pointer
  positions are fractions of the shown picture; `browser-input.js` maps them to the
  page with the latest frame's `cssWidth`/`cssHeight`, which are viewport
  coordinates as CDP's mouse events expect, so no scroll offset is added. Commands
  are validated, limited to 120 a second with bursts of 240 per socket, and sent in
  order as raw CDP `Input.*` events to the shown tab on the agent's own loopback
  CDP port (`CdpInput`). That channel connects only to
  `ws://127.0.0.1:<port>/devtools/browser/…` with time limits on the lookup and
  the socket, and once the lease ends (or moves) nothing queued is sent any more.
- Keys with text go as `keyDown` events: Chromium ignores the text of a
  `rawKeyDown`, so Enter (`"\r"`) submits a form and breaks a line only that way.
- A hidden text field takes the keyboard, so phones show their on-screen keyboard,
  IME composition arrives as finished text, and characters go in as inserted text;
  Enter, Backspace, Tab, Escape, Delete, arrows and page keys, and Ctrl/Cmd
  shortcuts, go as key events. A phone keyboard's Backspace and Enter arrive as
  `beforeinput` (Android reports key 229) and are sent as keys as well. A tap is a
  click and a one-finger drag scrolls (as wheel events); pinch zoom is off on the
  picture. On a phone a tap focuses the field inside the gesture (its `pointerup` and
  `touchend`), moves it to the tapped point and cancels the touch's emulated click,
  which would blur the field and close iOS's keyboard at once; a new frame leaves
  the field alone. **Keyboard** under the picture (phones) focuses it explicitly. Shift+Escape leaves the browser and focuses **Hand back**; every other key
  goes to the page.
- While the owner holds the browser, a tab it opens (an OAuth popup) is shown at once.
- The browser toolbar above the picture (`BrowserToolbar.jsx`) shows the address and,
  with more than one tab, a tab switcher; it is read-only while the viewer only
  watches (the switcher then only picks the shown tab, `select`). The holder's
  commands travel on the live-view socket and are refused for anyone else
  (`NOT_HOLDER`, `VIEW_ONLY`); they share the input's rate limit, run one after another
  (`browser-takeover.js`) and none runs once the lease ended or moved:
  - `{ type: "navigate", action: "go", url }`: the typed text becomes an http(s)
    address (`https://` when it names no scheme; javascript:, file:, data:, chrome:,
    credentials in the address and spaces are refused, `browser-navigation.js`). It
    passes the agent browser's network rule first: unless the owner enabled
    **Allow private networks for all agent browsers**, a loopback, private,
    link-local (cloud metadata), shared or unspecified address, a `localhost` name or
    a name that resolves to any such address is refused (`NAVIGATION_BLOCKED`). It is
    then opened through the runtime's own `POST /navigate` on the agent's profile with
    the shown tab's `targetId`: OpenClaw applies the same navigation policy
    (`ssrfPolicy`) to it as to the agent's own navigation, and its refusal is
    reported as blocked too. A Hermes agent's browser answers that route itself
    (`hermes-browser-control.js`, CDP `Page.navigate` on the tab's loopback socket).
  - `{ type: "navigate", action: "back" | "forward" | "reload" | "stop" }`: raw CDP
    calls to the shown tab over the takeover's channel (`CdpInput`): `Page.reload`,
    `Page.stopLoading`, and for back and forward `Page.getNavigationHistory`, then
    `Page.navigateToHistoryEntry` with the neighbouring entry, whose address passes
    the same network rule first. OpenClaw 2026.11.3's browser control API has no
    history routes.
  - `{ type: "tab", action: "switch" | "close", targetId }` for a tab of the listed
    ones: `switch` calls `POST /tabs/focus`, so the agent continues there, and shows
    that tab (as `select`); `close` calls `DELETE /tabs/<targetId>?targetIdMode=raw`.
    A Hermes browser uses its DevTools `/json/activate` and `/json/close`.
    Errors come back as `{ type: "error", code }` with `INVALID_NAVIGATION`,
    `NAVIGATION_BLOCKED`, `NAVIGATION_FAILED` or `NO_TARGET`. The toolbar never reads
    the agent's cookies, storage or credentials: it only opens addresses and switches
    tabs. On a phone its icon buttons keep 44px targets and the address field takes
    its own row, so it fits at 320px.
- Not in the picture: the browser's own windows (file pickers, HTTP sign-in dialogs,
  permission prompts) and open drop-down lists, which Chromium draws outside the
  page. A focused drop-down list follows the arrow keys and Enter. HTML drag and drop
  between elements is not supported; drags that follow the mouse (sliders) work.

### Search provider

**Connections › Services for agents › Web search** selects one provider for all agents:

- **DuckDuckGo** (default) needs no key.
- **Perplexity** uses an existing OpenRouter connection's key; searches are billed to
  that OpenRouter account.
- **Brave Search** takes its own API key, stored in `assistants/web-search.sqlite`.
  The browser only learns whether a key is stored. Agent backups carry this key in
  plain text ([backups](backups.md#agent-databases)); keep them as protected as the
  data directory. With the [key vault](ssh-access.md#service-keys-in-the-vault) the
  vault holds the key, backups hold only its reference, and agents search through
  AgentPier's service door (`webSearch.baseUrl` is the door's loopback address and
  `apiKey` the Gateway's access token).

The provider plugins are bundled with the managed runtime (see
[runtime updates](assistant-runtime-updates.md#bundled-search-plugins)). The key is
written only into the provider plugin's entry in the Gateway configuration, which
OpenClaw redacts on read; it is not passed as an environment variable.

With the [key vault](providers.md#provider-keys-in-the-key-vault), the OpenRouter
connection's key is in the vault and AgentPier cannot hand it to the Perplexity plugin,
which refuses AgentPier's loopback model door (its SSRF guard blocks `127.0.0.1` and
`localhost`, and no setting lifts it). When Perplexity is chosen with such a
connection, the web search settings show **OpenRouter key for web search** with "This
connection's key is in the key vault, which OpenClaw's Perplexity search cannot use.
Enter the key again; AgentPier keeps this copy for web search only." Until it is
entered, search shows **Not configured**; this also happens once when a connection's
key moves into the vault. AgentPier keeps the copy in `assistants/web-search.sqlite`
(table `perplexity_copy`), plaintext by design, and compiles it into the plugin's entry
as before; the connection's own key stays in the vault. The copy is deleted when
another provider or connection is chosen, when the connection is deleted, when its key
is replaced or removed, and when its key is a file again. It travels in agent backups
only sealed, or not at all ([backups](backups.md#tokens-in-the-key-vault)). Hermes
agents search through the model door and never read the copy.

<a id="restart-confirmation"></a>

### Pending restart

In team mode `plugins.allow` is restrictive, and OpenClaw does not take the browser
block or a search plugin live. Since AGENTPIER-202 a start therefore compiles every
web section the runtime can serve, whether an agent uses it yet or not: the global
tool allow list (an upper bound; each agent's entry names its own tools),
`tools.web`, the browser block with its member slots, the search plugin, PDF
extraction with the PDF fallback or its placeholder, and the image model. Switching web search, web
pages, the browser, its visible window, PDFs or images for one agent changes only
its entry and its own `browser.profiles.<agent>` entry, which apply live
(`BrowserProfileSync`, verified in the
[web tools qualification](assistant-web-tools-qualification.md#f-reload-kinds)).

A Gateway restart is still needed when something changes what an agent's capability
compiles, or what the Gateway holds. Additions and other changes leave a pending
restart:

- a used capability's global section: another search provider or key, another PDF
  fallback model while an agent reads PDFs, a browser installed or removed after the
  start;
- a model connection agents use: another endpoint, name or other non-key setting;
- an agent's own Telegram bot: connecting one, a person added, a first speech key;
- OpenClaw's [offline-only commands](#offline-only-commands): a deleted chat's
  dreaming forget (**removing deleted chats from memory**) and an MCP logout that
  waits (**an MCP server sign-out**).

Revocations keep the immediate restart: deleting a connection agents use, a new or
removed key on it, removing an agent's bot, replacing its token, and changing or
removing the speech key its bot uses. The owner confirms (`409
ASSISTANT_RESTART_REQUIRED`, then `confirmRestart: true`), the Gateway restarts at
once, and the save is refused while agents are busy, so a revoked credential never
stays in the running Gateway.

A pending change is stored at once and applied live as far as possible. The restart
is recorded in `assistants/pending-restart.json`, with the reasons and the agents it
interrupts; further changes join it. `PendingRestart` tries at once and then every
15 s. Each try first checks for busy work _outside_ maintenance (`busy()`: the
maintenance blockers, another restart, maintenance or an update), so a busy host never
closes admission, pauses Telegram or switches cron off just to find out; `waitingFor`
names what it waits for; a refusal by an update or other maintenance waits as
`active`. Only an idle host enters the usual maintenance restart, which
checks again inside (see [Process ownership and
supervision](#process-ownership-and-supervision)). A failed try is logged with its
code and shown as **The last restart attempt failed**; it is retried. A save made
while the Gateway starts counts as pending, since that start may have compiled
before it. Any Gateway start of a later generation ends it, because each start
compiles every saved change, also after an AgentPier restart, when the file is read
again; a try first notices such a start and then ends without restarting. A runtime
update is refused (`UPDATE_BUSY`) while a try runs.

The agent settings, the connection details, the web search, PDF reading and Telegram
settings and **Agents › Runtime › Agent service** show **Agent service
restart pending** with what it is for and what it waits for. **Restart now** asks
first and then restarts at once (`POST /api/assistant-runtime/pending-restart`,
exempt from the maintenance guard). It interrupts running agent work, which agents on
OpenClaw 2026.11.13 or later pick up again after the restart (see "Interrupted turns
after a restart"; the dialog promises it only then, from the runtime view's
`resumesWork`), and can take
about a minute or longer, but it still waits for an account sign-in in progress and
for a workflow that is executing. It never just joins an automatic try that may stop
at busy work: it runs after it unless that one restarted.

The global `tools.allow` lists every available web tool, so OpenClaw's own `main`
agent, which is no AgentPier agent, gets an explicit `tools.allow: ["session_status"]`.
A permanent delete ([Archive and delete](agents.md#archive-and-delete)) removes the
agent with OpenClaw's own `agents.delete` (`deleteFiles: false`): it drops the entry,
every cron job of the agent and its exec approvals, and ends the background commands
of its sessions, durable ones included
(`assistant-shell-abort-contract.test.js`); AgentPier deletes the agent's
folders itself, since `deleteFiles: true` would move them into a `.Trash` folder. A
`config.patch` that drops an entry is refused by OpenClaw 2026.10.7. The delete
therefore needs a running Gateway (`tests/integration/agent-deletion-contract.test.js`).

A user's own switch on her agent still never restarts the Gateway: when it would
need one, it is refused (`USER_AGENT_RESTART_NEEDED`) and the owner decides. A native
account logout restarts at once and is refused while agents are busy. Advanced
OpenClaw settings that need a restart still ask for confirmation and are refused
while agents are busy. With the Gateway stopped, every save is stored and compiled
at the next start. Rotating the OpenRouter key that Perplexity uses takes effect at
the next Gateway start; with the key vault it deletes the Perplexity copy, which must be
entered again ([search provider](#search-provider)).

### Offline-only commands

Since OpenClaw 2026.10.10 (upstream #168135 and #168471) `openclaw memory forget`,
`openclaw mcp login` (also with `--code`), `mcp logout` and `mcp probe` refuse while
a Gateway owns the state: "requires exclusive offline state ownership"
(`src/cli/local-state-owner.ts`). This is deliberate upstream; `mcp status` stays
allowed. Since 2026.12.1 `mcp login` and `mcp logout` are no longer refused: the
running Gateway creates the sign-in link and receives the redirect on its own
`/oauth/mcp/callback` route, not on the server's configured redirect URL, so
AgentPier's sign-in (its own redirect and listener) keeps using the window, where
the CLI runs the offline flow as before
([MCP OAuth qualification](mcp-oauth-qualification.md#openclaw-20261218)); `memory
forget` still refuses. The Gateway offers no replacement AgentPier can use: `mcp.authLogin` needs
a browser-origin Control UI client, there is no forget RPC, and `sessions.delete`
does not forget memory. AgentPier therefore runs these commands in a short
maintenance window of its own Gateway (`runtimes/openclaw/offline-commands.js`,
wired in `server/application/offline-commands-wiring.js`):

- **Every Gateway start** runs the queued commands before the spawn (the
  supervisor's `beforeSpawn`), and whenever no Gateway process runs (stopped,
  failed, between two launches) a command runs directly. A launch past its
  `beforeSpawn` counts as running: its queue was drained before the spawn, so a
  forget waits for the next window, and an owner's command (the code exchange right
  after a sign-in's window) waits for that start to settle and then opens its own
  window. While OpenClaw still sees the
  stopped Gateway's lock, a refused command is repeated for up to about 8 s.
- **Deleting a chat** removes it from the UI at once, as before. Its forget is
  queued durably in `assistants/offline-commands.json` before the delete answers
  (one entry per agent with the time of its first deletion, `since`; later
  deletions join it and get its attempts again, and a new `since` when it had used
  them up) and, after a 5 s debounce, asks for a
  [pending restart](#pending-restart) with the reason **removing deleted chats from
  memory**. That restart waits until no agent is busy (or for **Restart now**) and
  its start runs the queue. Busy agents hold it for at most 15 minutes: checked once
  a minute, a forget waiting that long, or any forget in the 15 minutes before the
  [dreaming](#dreaming) hour while dreaming is on, runs the pending restart at once,
  as **Restart now** does (running turns drain, then are interrupted), but never
  beside a window that runs. memory-core's
  sweep runs inside the Gateway with no hook to skip a session, so the forget must run
  before it. A forget still queued when AgentPier stops runs at the next start. A
  forget that fails stays queued; it asks for up to two more restarts (after 1 and 2
  minutes, forced only once that retry is due) and then waits for the next start,
  and is never forced again. A forget the queue cannot write (a full disk) is logged
  and lost; the deletion stands. Failures are logged without content.
- **An owner's MCP sign-in, its code exchange and sign-out** (OpenClaw's own OAuth
  logins, see [MCP servers](#mcp-servers)) open a window at once: the supervisor
  stops the Gateway (running turns drain for up to 60 s, as in any restart), the
  command runs with every queued forget, and the Gateway starts again in the
  background. The request answers as soon as the command ran; the start does not
  hold it, since that start drains deferred logouts itself. A deferred logout that
  is retried in the background asks for the pending restart (**an MCP server
  sign-out**) instead of a window of its own, with the usual backoff (1 s doubling
  to 10 minutes) across starts and for at most three restarts until the queue is
  empty or another logout is deferred; then it waits for the next start. While
  maintenance, a restart or an update runs, a window is refused with
  `409 runtime-busy`; a code exchange refused so keeps its login, and loading the
  provider's redirect again completes it. Such a
  command may hold admission (an OAuth server edit, a sign-in), so while the window's
  stop drains the turns, every admitted call is refused at once with 503, as in
  maintenance, instead of waiting for the command and holding the stop up to its
  kill. A call that was already waiting for admission before the window opened
  still waits.
- **A Gateway that does not come back** is left to the supervisor: the window's
  start is an automatic one, so a failed start is retried with the supervisor's
  backoff, as after a crash. Commands that failed stay queued (forgets) or report
  their error (MCP).

During a window, and while a pending restart for these reasons runs, the runtime
view carries `maintenanceWindow: true`; the agent header, the sidebar, the agents
overview and **Agents › Runtime** read **Maintenance** instead of "Stopped" or
"Starting". The state reaches the browser through the agent list's live topic like
every runtime status. Nothing beyond a normal Gateway restart is lost: turns that
run are drained by OpenClaw before it exits and reconciled after the start, as after
the pending restart.

Once a release ships the Gateway's `mcp.authLogout` (upstream #188824, on `main`
only, not in 2026.11.6), the logout can move to that RPC and needs no window; the
login and the forget still do.

### Unavailable states

- **No browser found:** the **Use a browser** switch is disabled with a hint to install
  Chrome, Brave, Edge or Chromium. An agent that already has it switched on keeps
  the setting but is not granted `browser`.
- **Search not set up** (Perplexity without a usable OpenRouter connection, or with a
  connection in the key vault and no copy of its key for web search; Brave without a
  key): the **Search the web** switch is disabled and the web search
  settings show **Not configured**. `web_search` is withheld; OpenClaw would
  otherwise offer it and fail every call.
- **Documents:** OpenClaw offers `view_image` only for models that accept images.
  **Read images** grants `view_image` only; PDFs need **Read PDFs**, which reads with
  the agent's own model or the optional PDF fallback (see
  [PDF reading](#pdf-reading-2026-10-19) and the
  [web tools qualification](assistant-web-tools-qualification.md)). `view_image`
  stays in the agent's workspace (`tools.fs.workspaceOnly`); images in a granted
  project folder are shown through `agentpier_workspace` `image_view`, which needs
  **Read images** too and returns the image as an image block (see
  [direct folder access](assistant-workflows.md#direct-folder-access)).
- **New agents:** the web, browser and image switches are disabled while creating an
  agent ("Available after saving the agent"); the server stores them as off on
  create. Switch them on in the agent's settings after saving.

## Agent SSH access (2026-10-16)

`agentpier_ssh` (actions `hosts`, `execute`) is compiled into an agent's `tools.allow`
only while the agent holds an SSH grant, and it is part of `routineTools`. The bridge
admits `action: "ssh"` for owner and permanent-member turns like the other personal
tools, for a temporary member only while it was granted SSH on its lead's grants
([Team member grants](#team-member-grants-2026-10-17)), and, beside shared files and a lead's `members`, `ask` and `delegate`, for a routine's run session without an attempt
(`TeamBridge.routineRun`, a bound, enabled routine with routines on). The plugin's
call budget for `ssh` is 245 seconds: a 110-second approval hold plus a 120-second
command. Forwarded, member-result, reminder, check-in and unknown turns, and the
turn of AgentPier's own hand-back note (`browser-hand-back`, `device-hand-back`), are
refused with `SSH_ORIGIN_REFUSED`; a routine or a hook run may run only on `trusted` hosts
(`SSH_ROUTINE_NOT_TRUSTED`; a stored `routines` grant from before the two modes reads
as `trusted`). Late approvals return as an `ssh-result` follow-up turn
that keeps the original turn's origin class. Agents with SSH grants never own a bot
for other people.

What an SSH action row keeps (`assistant_actions`, read by the chat note and
**Actions and coding tasks**): an approval keeps the exact command (at most 16 KiB)
while it waits and runs, because the owner decides on that text and it runs as such;
once it settles (completed, failed, declined, expired, cancelled or unknown),
`redactedCommand` replaces recognisable secrets with `•••` and sets
`commandRedacted`, and the row keeps the SHA-256 of the original command
(`commandSha256`), so a retry of the same tool call still finds its card. The
approval's Telegram text in `channel_outbox` is rewritten the same way
(`ChannelOutbox.rewriteActions`); text Telegram already delivered stays in that chat.
Every update of an SSH row that holds a command runs with `secure_delete`
(`AssistantActionStore.patch`), so the space a revision frees keeps no copy of the
text, and the settling patch ends with a TRUNCATE checkpoint (best effort; a busy
reader leaves the log to the next checkpoint).
A trusted run is stored redacted at once, at most 8 KiB (`noteCommand`, `commandCut`
when cut), and only the newest 500 trusted rows per agent are kept
(`trustedSshRows`). Rows stored before redaction existed are redacted once, at the
first start of a version with `ssh-command-backfill.js` (before the first workflow
tick): every SSH row that is not awaiting approval, approved or executing gets the
original's `commandSha256` when it has none, its `command` with secrets replaced, a
`commandPreview` taken from that redacted command (only rows without a command
redact the preview itself), `commandRedacted` when that changed, and a new revision; the
Telegram texts about those rows are rewritten with `rewriteActions`. The rewrite runs
with `secure_delete`, then `VACUUM` rewrites `assistants.sqlite` and
`channels.sqlite` (earlier revisions of a row survive in freed space otherwise) and a
TRUNCATE checkpoint empties the write-ahead logs. The marker
`ssh-command-redaction` in `assistant_migrations` is set only when all of this
succeeded and the channel outbox was there, so a failure (a failed VACUUM or busy
checkpoint included, logged with its code only) retries at the next start; a rerun
leaves redacted rows unchanged. Until then, and for rows the backfill missed,
chat notes are redacted when read; a secret cut short at the end of an old trusted
run's 80-character preview may be missed. Backups taken before the backfill (sealed
history) and messages Telegram already delivered keep the old text; replace such
backups if that matters (docs/backups.md). Restoring one brings the plaintext back
until the next start redacts it again, since its database has no marker.

`server/lib/secret-redaction.js` keeps the flag, header or variable name and replaces
the value. It recognises:

- password, token, key and secret flags (`--password=…`, `--token …`,
  `--client-secret …`, also partly quoted values such as `--password=a"b c"`);
- `mysql -p…`, `sshpass -p …`, `redis-cli -a …`, `docker login -p …`,
  `curl -u user:…`, `smbclient -U user%…` and `openssl … -pass pass:…`, each within
  300 characters after the tool's name;
- `Authorization`, `Proxy-Authorization`, `X-Api-Key`, `X-Auth-Token` and similar
  headers, and JSON fields such as `"password": "…"` or
  `"Authorization": "Bearer …"`;
- `scheme://user:password@host` (up to the last `@` before the host);
- `NAME=value` where the name ends in PASSWORD, PASSWD, SECRET, TOKEN, API_KEY,
  APIKEY, ACCESS_KEY or PRIVATE_KEY, and `MYSQL_PWD=`;
- PEM private key bodies, JWTs and well-known key prefixes (`sk-`, `ghp_`,
  `github_pat_`, `xoxb-`, `AKIA…`).

Shell references (`$PW`, `${PW}`, `$(cat file)`) are not secrets and stay. Every rule
runs in linear time. Limits, best effort: secrets fed through stdin
(`echo pw | sudo -S`, `docker login --password-stdin`), here-documents such as a
`.netrc`, positional arguments, a bare `-p` of other tools and any form not listed
above stay as they are. The audit never holds the text, only the digest and length.

### Agent SFTP access

The SFTP actions of `agentpier_ssh` (`list`, `stat`, `download`, `upload`, `sync`,
`mkdir`, `rename`, `delete`, `job`, `cancel`; `hosts` lists each host's `type` and
`remoteRoot`) share the SSH grant, the origin classes and the bridge budget. `AgentSftp`
(`agent-sftp.js`) decides with `sftpPermits(mode, class, kind)`: reads and dry runs run,
writes run on `trusted` hosts and otherwise open a card, deletes (also a
sync with `deleteExtra`) always open a card, and a routine never deletes
(`SFTP_ROUTINE_DELETE`). `execute` on an SFTP host and file actions on an SSH host fail
with `SSH_HOST_TYPE`. The local side is the agent's workspace or a granted project
folder; the workspace's guarded entries (prompt files, `skills/`, `.agents/`,
`attachments/`) are never transferred and a folder download or sync down needs a
subfolder (`SFTP_WORKSPACE_REFUSED`).

A card is an `assistant_actions` row with `action: "sftp"`, the path lists capped at
500 per kind, a plan digest and no credentials. At most 3 stay open (`SFTP_APPROVAL_LIMIT`).
`allow-always` is accepted only when the card has no deletes and the grant holder is the
card's own agent; it then switches the grant to `trusted`. An approval re-plans and
compares the digest before anything is written (`SFTP_PLAN_CHANGED`). Telegram approves
only plans with at most 20 paths per list and no hidden characters. A transfer that runs
longer than the hold continues as a job: `job` and `cancel` act on the action row's id,
and the result returns as an `sftp-result` follow-up turn that keeps the original origin
class. Rows hold counts only; completions are audited as `sftp.completed` and
`sftp.failed`. See [SFTP access](sftp-access.md).

## Agent email access (2026-10-27, AGENTPIER-264)

`agentpier_mail` (actions `accounts`, `list`, `read`, `search`, `mark`, `move`,
`draft`, `send`, `delete`, `attachment`, `forward`) is compiled for own agents and permanent members
(`goalAgent` in `profileTools`) whether or not they hold a grant: without one it
answers `MAIL_NOT_GRANTED`, so a grant needs no recompile. It is in `routineTools`,
in a hook run's tools only with the hook's **Email** tick (`agent-hook-rights.js`),
in `lockedTools` for user agents and in `senderLockedTools` for an agent with its own
Telegram bot for other people. The bridge hands the call to `AgentMail`
(`server/features/assistants/mail/agent-mail.js`); its call budget is 125 seconds (a
110-second approval hold plus the connection). Owner guide: [Email for agents](mail.md).

Every action passes one gate: no maintenance, an eligible agent that is no user agent
and has no Telegram bot for other people, an origin class from `mailOrigin`
(`agent-mail-origin.js`) and a live grant for an account that still exists. Classes:
`owner` (a direct owner turn in the web or the paired Telegram chat, also a goal
continuation, never one that carries a member's result), `routine` (a bound routine's
run session), `hook` (a hook run with its live **Email** tick) and `refused`
(forwarded content, lead requests, team-member turns, goal turns with a member result,
coding-session wakes, users' turns, reminders, check-ins, command completions,
AgentPier's hand-back notes (`browser-hand-back`, `device-hand-back`) and
anything unknown, with `MAIL_ORIGIN_REFUSED`). A refusal in a routine notes
`mail_refused` on the run, so its result says so. `mailPermits` lets every class that
is not refused run every action except `send`; `send` needs the `send` level and runs
at once only when every to, cc and bcc recipient matches the grant's rules
(`recipientAllowed`: an address or the exact domain, never a subdomain), otherwise it
reserves a `mail_send` action row.

Reading and changing run on one IMAP connection per call (`server/features/mail/`):
folders open read-only and parts are fetched with `BODY.PEEK`, results carry
`untrusted: true` and a notice naming the mailbox, and the new-mail cursor
(`agent_mail_cursors`: UIDVALIDITY and last UID per agent and account) advances only
after the server answered. Moves and Trash moves need MOVE (RFC 6851,
`MAIL_MOVE_UNSUPPORTED` otherwise); nothing sets `\Deleted` or expunges.

A `mail_send` row holds the composed fields, the sender, the draft's UID and
Message-ID, the origin class and SHA-256 digests of the body, of everything the mail
is composed from and of the agent's input (so a retried tool call finds its row).
At most 5 cards wait per agent (`MAIL_APPROVAL_LIMIT`) for 24 hours; rule sends are
`trusted` rows, of which the newest 200 are kept. Rule sends and cards together are
capped at 30 per agent per hour (`MAIL_SEND_LIMIT`); above it no card is raised. Approving (`decide`, from the web card, the Inbox or a Telegram
button bound to the card's chat) checks the grant, the account's address and both
digests again (`stale`) and cancels a changed card; Telegram may approve only a card
it showed in full (`mailTelegramApprovable`: a body of at most 3,000 code points, at
most 20 recipients, no hidden characters). The row's state change makes a second
decision a conflict, so a mail goes out at most once. The SMTP envelope holds exactly
the card's recipients and the sent message carries no Bcc header; the copy in Sent
(with `saveSent`) keeps Bcc, and the draft moves to Trash. A draft a `send` saved
for a call refused before its row, or for a concurrent call with the same key, goes
to Trash too (`dropDraft`, best effort).

Send outcomes: `completed` (the agent sees `sent`), `declined` and `expired` (the
draft is kept), `cancelled` (`ACCOUNT_REMOVED` or `ACCESS_CHANGED`), `failed` (only an
error before the server could accept the mail: sign-in, TLS, unreachable, plaintext
refused) and `unknown` (any later SMTP error, including a timeout, a reset after DATA
or every recipient rejected). A row still `executing` when the workflow tick finds no
running send (after a restart) becomes `unknown` with a follow-up and is never sent
again. An outcome the call no longer waited for reaches the agent as one
`mail-result` turn (`clientRequestId` `mail-result:<action id>`), attributed data
whose origin is the card's class when that was `owner`; after a routine's or a hook's
card the turn has no mail actions. Each settled card writes `chatNotes.result` once,
read as a `mail-run` chat event (state, code, account name, recipient count, subject;
never the body or an address); the Telegram result names state, From, To, Cc, Bcc and
Subject, never the body. The Inbox titles the card `<account> · <subject>`.

Attachments and forwards (AGENTPIER-265). `attachment` (`agent-mail-attachments.js`)
runs at the `read` level in every turn the gate lets through: mode `text` returns up
to 32,000 characters from the account's text cache or from a download extracted in a
killable child process (20 seconds; PDF, DOCX, XLSX, PPTX, text, CSV; two at once,
16 waiting), mode `save`
writes through `agent-mail-files.js`. `path` is the workspace folder (only `mail/`
or below, default `mail/<account name>/`) or, with `projectId`, a folder in a project
with write access under the SFTP reserved paths and the tool-configuration lock; the
repository scan behind that lock fails closed above 10,000 folders
(`project-config-lock.js`), so such a project refuses saves. The data directory is
refused by device and inode and links are refused, never resolved (also in parent
folders, so `/tmp` and `/var` fail on macOS; `/private/tmp` works); an existing file
is never replaced (a hard-linked temporary file under the first free numbered name).
Failures: `MAIL_SAVE_REFUSED`, `MAIL_ATTACHMENT_TOO_LARGE`, `MAIL_TEXT_UNSUPPORTED`,
`MAIL_TEXT_FAILED`. A save is audited as `mail.downloaded` (`kind: "attachment"`,
bytes, `workspace` or `project`; never a name or path).

`draft`, `send` and `forward` take `attachments: [{ path, projectId? }]`, at most 20
files and 25 MB in all. The files are read when the draft is saved
(`agent-mail-sources.js`: the workspace and granted projects; any readable host path
only with the shell level Full access; `.git`, the data directory and links refused:
`MAIL_SOURCE_REFUSED`, `MAIL_SOURCE_NOT_FOUND`, `MAIL_SOURCE_EMPTY`) and stored in the
draft, so the card's digest covers the exact bytes. `agent_mail_draft_files` remembers
each part's source and the turn's file context for 30 days (a `send` writes them only once it passed its limits and has its card or rule row, so a refused send leaves none); `decide` checks every source
again (`sourceAllowed`) and cancels a changed card with `ACCESS_CHANGED`. A part
without a record, also after the 30 days, shows as "Already in the draft" without a
path. A part another agent recorded shows that agent's path as `kind: "draft"` (with
`from`, the original kind, and `agentName`, shown as "from <name>'s draft" and
included in the hidden-character check), never checked against the sending agent's access; the
sending agent's own records are checked as above. A changed draft fails with `MAIL_DRAFT_CHANGED`. `forward`
(`agent-mail-forward.js`, `mail-forward.js`) quotes the original's header block and text and
sends its attachments as raw parts; inline `text/*` parts with a file name are left
out and `cid:` images are plain attachments. The original's HTML goes along as a
second part, reduced to the body content without scripts, styles and comments; HTML
over 1 MiB, 20,000 tags or 500 levels is left out (`htmlNote` in the result, "omitted"
on the card), and an HTML-only original over the bounds is `MAIL_DRAFT_UNSUPPORTED`.
`read` returns a placeholder with `htmlTooComplex: true` for such HTML. Mail HTML is parsed in the same kind of
child process with a 5-second deadline, from a pool of its own (one at a time, four
waiting), so a `read` never waits behind attachment documents. When that pool is full, `read`
returns `htmlBusy: true` with a placeholder asking to read again, and a forward that
needs the HTML fails with the retryable `MAIL_BUSY` before any draft is saved; an HTML-only forward
gets its quote and its text from one process.
`mailTelegramApprovable` also needs at most 10 attachments and no hidden or control
characters in attachment names, paths, types, project names or the forward's sender,
subject and date; Telegram shortens paths to 120 characters in the middle.
`mail.sent` carries the attachment count and bytes.

`search` with `attachmentText` (`mail-attachment-search.js`) scans at most 500
candidates, 60 seconds (opening the folder, the server search and each FETCH are
given up on at the deadline; the call then waits up to 5 seconds more while the IMAP
logout finishes behind the abandoned command, after which the connection is closed) and 200 MB (each attachment counted before its download,
also one given up on or refused as too large); `partial: true` carries `reason` and `scanned`, or
`skipped` alone when extraction was busy or timed out under load. An extraction
still waiting for a place when the search gives up leaves the queue with its bytes;
one already running finishes and is cached. Extracted text is
cached in `<dataDir>/mail/text-cache` (256 MiB), excluded from backups and cleared
when an account's IMAP host, port, security or username changes and when the account
is removed.

Audit: `mail.created`, `mail.updated` (field names), `mail.deleted`, `mail.tested`
(result codes) for accounts; `assistant.updated` with `kind: "mail-grants"` (account
ids, rule count, `reason` `owner` or `account-removed`) for grants; `mail.sent`
(`authorizedBy` `rule` or `approval`, recipient count, `delivery` `sent`, `failed` or
`unknown` (also for a send cut off by a restart), failure code) and
`mail.deleted` with `kind: "message"` (count) for an agent's sends and Trash moves.
Never an address, host, username, subject, body, rule or password
(`audit-mail-details.js`).

## Lead promotions of team members (2026-10-17)

`agentpier_team_promote` (lead-only, `member-promotion.js`) keeps one of the lead's
own task members as a permanent agent, directly and through the same path as the
owner's **Keep as permanent agent** (`TeamStore.promoteByLead`, the model is frozen
and the instructions are flagged for the owner's review as there). The member must
be reachable (`reachableMember`) and between turns (`active` while a turn runs);
it need not have finished its task. The promotion runs under admission, so no
turn's apply mirrors the lead's memory meanwhile; the flip, the member's history
entry and the agent's new settings are written in one transaction, then its
servers are bound, a pending shell or SSH card for it is cancelled
(`MEMBER_PROMOTED`), and its profile and check-ins are applied. Unlike the owner's
promotion:

- What the member ran with becomes its own settings, independent of the lead from
  then on: its effective capabilities (web, images, memory, reminders) and skills,
  and its MCP servers (proposal and later grants) within the lead's bindings at that
  moment, recorded as granted so the team never adds to them again.
- Shell and SSH are never carried over: its shell level is Off and it holds no SSH
  grants; the owner sets them.
- It keeps only its own memory (memory on, read and write; what it saved as a
  member carries over as it is): the copy of the lead's
  memory is removed (owner's decision: a promoted agent is a specialist, steered by
  the lead and reachable by the owner directly, with its own knowledge).
- Name and instructions stay, including the lead's edits; it stays the lead's
  member in the sidebar.

It is visible like every lead change: an entry in the member's history, a note in
the member's and the lead's chats, an audit record (`kind: "member-promote"`) and a
notice in the lead's paired Telegram chat that links to the agent's settings. The
owner can archive the agent at any time.

## Lead edits of team members (2026-10-17)

`agentpier_team_member_update` (lead-only, `member-edits.js`) changes one of the
lead's own members: a temporary one that works on its task or is finished but still
reachable (with a chat; `reachableMember` in `member-reach.js`, the same rule as
later grants), or a permanent one that is not archived (`editableMember`). The
change shows in the lead's chat and history; for a permanent member also in the
history of its Identity tab:

- `name` (as for any agent, at most 100 characters), `role` (200) and `assignment`
  (8192) update the member's record, which the sidebar, the team card and the
  Telegram texts show. Role and assignment replace the composed `Role:` and
  `Assignment:` block in the member's current instructions: the whole block (a
  multi-line assignment too), only where it starts a line and ends a paragraph, and
  the last such block before the lead's own section, so matching text in the
  lead's snapshot stays. When the owner changed or removed that block, a fresh one
  is added before the lead's section instead of editing anything.
- `extraInstructions` (8192) puts the lead's own delimited section at the end of
  the instructions, replacing an earlier one; an empty value removes it. Restating a value whose text
  the owner removed from the instructions restores it.
- `instructions` (65536) replaces the member's whole instructions, whatever the
  owner wrote before (owner's decision: the lead may rewrite them completely, since
  earlier text could interfere). It cannot be combined with `extraInstructions`.
- `model` (`{ connectionId, modelId }`) moves the member to another model. It is
  checked like the runtime uses it (`validateMemberModel` in `member-models.js`
  resolves it and gives the lease back): a connection without its key, a
  signed-out ChatGPT account or an endpoint model outside its list is refused and
  nothing changes. The member's team record keeps it as the lead's (`leadModel`),
  so only later owner changes show as a model override; a temporary member keeps
  it as its own (`ownModel`) and no longer follows the lead's model, also when the
  lead names its own current model for a member that follows it. The same model
  again is `unchanged`. The lead and the member are checked before the model is
  resolved, so a member the lead cannot edit is refused (`teamGrantMemberEnded`)
  without any model lookup. The note and the log name both models; the audit adds
  their ids only (`details.models`). A model that stops working later (key removed,
  account signed out, model gone) is not replaced: the member's turns fail visibly
  with the usual model error and there is no fallback to the lead's model.

  `freshChat` (boolean, optional, only with `model`) says whether the move starts the
  member in a fresh chat; without it the model family rule decides (`planSwitch`,
  `model-switch.js`: on when `familyChanged`, `model-family.js`, off within one
  family). A non-boolean is refused. The result then carries `freshChat`: `"started"`
  (the member's `conversationId` chat was replaced with `freshMemberChat`),
  `"waits_for_turn"` (a turn runs in it; `DeferredSwaps` swaps it once it is free) or
  `"off"`, and `memoryReview: "waits_for_owner"` when the member keeps memory and a
  fresh chat starts. The audit record and the note name `freshChat` as a boolean; the
  lead never sees the review or its card. The member keeps running and the model still
  applies from its next turn.

An edit of a permanent member applies from its next turn, also in the owner's chats
with it, and appears in the history of its Identity tab together with the replaced
instructions.

Owner edits never block the lead. Every result is recorded as the lead's
(`leadInstructions` on the member's team record), so the member's settings show an
instructions override only for owner edits made after it. Each change is visible:
an entry in the member's log (team card and **Access › Granted by the lead agent**), a note in the
member's and the lead's chats, and an audit record (`assistant.updated`, `kind:
"member-edit"`) that names the changed fields only. The member's new revision
applies from its next turn; a running member is re-applied at once. The member's
profile and its team record change in one transaction.

The instructions an edit replaced are for the owner only. They live in a text row of
their own beside the member's record (`team-texts.js`), never in team lists or in
what the lead's tools return; the log entry names the row (`replaced`), and the
history loads the text on opening from
`GET /api/assistant-team-members/:id/replaced/:entryId`. Only the last five edits
keep their replaced text; older entries keep the changed field names only.

## Team member grants (2026-10-17)

Task-bound (temporary) team members have no capability settings of their own. Their
lead agent decides per member what it gets, when it proposes the team and later
while the member works, and it can only grant what it holds itself. What a member
runs with is resolved on every read of the member (`AssistantStore.getAssistant`,
`memberInheritance` in `member-grants.js`): each grant within what the lead holds
right now. Nothing is copied into the member's record, so the owner's **Keep as
permanent agent** keeps none of its grants: only the MCP servers named in the proposal the
owner saw stay bound, never servers granted later. The copy of the lead's memory is
removed and memory is on for its own memory, and a pending shell or SSH card for it
is cancelled. A lead's own promotion keeps the
member's effective grants instead (see
[lead promotions](#lead-promotions-of-team-members-2026-10-17)).

| Grant (proposal `grants`, tool `agentpier_team_grant`)                      | How a temporary member uses it                                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `webSearch`, `webFetch`, `browser`, `documents`, `readPdfs`, `createImages` | The lead's web, image and PDF tools (reading images and PDFs, creating images), with the same global network and browser safety |
| `skills` (`true` for all of the lead's, or names)                           | Those of the lead's skills                                                                                                      |
| `mcpServers` (names of any of the owner's servers)                          | Those servers, while the member works ([bindings](#bindings))                                                                   |
| `memory`                                                                    | A read-only copy of the lead's memory beside the member's own memory (see below)                                                |
| `reminders`                                                                 | Reminders created on the lead (see below)                                                                                       |
| `shell` (`approval`, `review` or `full`), `ssh`                             | Only with the lead's **Team members may use shell and SSH**, at most at the lead's level and on its SSH grants                  |
| `github` (`read` or `write`)                                                | The lead's GitHub token profile, at most at the lead's level ([GitHub for agents](#github-for-agents))                          |

A member the lead grants nothing explicitly gets `memory`, `webSearch` and
`webFetch`, as far as the lead has them. Members reserved before grants existed
get the same default within the lead's ceiling, and the lead may grant them more. Team and delegation tools, routines and memory writes stay
with the lead.

- **Ceiling.** The proposal (`TeamStore.propose`) and every later grant refuse a
  grant the lead does not hold now (`TEAM_GRANT_NOT_HELD`): a capability or skill it
  lacks, a shell level above its own, or shell and SSH without the setting or without the lead's own shell or SSH
  grants. MCP servers are no longer capped by the lead's own bindings
  (AGENTPIER-276): any of the owner's servers may be granted or shared, an unknown name
  answers `MCP_SERVER_NOT_BOUND`; shell and SSH keep the lead's ceiling. The grants
  belong to the proposal's fingerprint and are stored on the member's team record.
- **Live.** Every apply of a member compiles its grants within what the lead holds at
  that moment, and every member turn applies first. When the lead's entry changes (a
  capability, a skill, its shell level or its first or last SSH grant) or its team
  settings are saved, AgentPier also re-applies the lead's running members at once
  (`member-follow.js`). A capability the lead loses is gone for its members; one it
  regains comes back only where it was granted. Bridge calls (reminders, SSH) and
  exec approvals check the current state on every call.
- **Later grants.** `agentpier_team_grant` (lead-only) gives a task member of the
  lead's own team more within the same ceiling: one that works on its task, or a
  finished one the lead can still reach with questions and tasks (not archived, not
  kept as permanent, with a chat). Every turn the member runs applies its grants
  first, the turns of its lead's questions and tasks included. The lead takes grants back with
  `revoke: true` at any time (`member-grant-requests.js`). Capabilities, skills and
  MCP servers apply at once without the owner, but visibly (servers granted later
  are kept apart, `grantedMcpServerIds`, and end with the task): the member's record keeps
  a log (shown on the team card and in the member's **Access › Granted by the lead agent**), the member's and the lead's chats get a note, and the audit records
  `assistant.updated` with `kind: "member-grant"`, the changed kinds and a server
  count, never names or content. Shell and SSH granted later always become an owner
  approval (an action card in the lead's chat and its paired Telegram chat, the
  Overview tab's **Actions and coding tasks** list) and apply only once approved, after the ceiling is
  checked again; a card whose member ended or whose setting went off fails closed
  (`GRANT_REVOKED`). Revoking shell or SSH, the member ending, or the setting going
  off cancels such a pending card like other cancellations: a note in the lead's
  chat now and the result notice in Telegram at the next tick.
- **Memory (2026-10-17, AGENTPIER-119).** Every temporary member has its own
  native memory, always on: its `MEMORY.md` and `memory/` notes in its workspace,
  with `memory_search`, `memory_get`, `read`, `write` and `edit` (writes once the
  write guard reports). The bridge admits a member's write in any of its turns only
  when every spelling of the target, resolved on disk without following links,
  stays in its own workspace, in `MEMORY.md` or below `memory/`, and outside
  `memory/lead/` (`ownMemoryTarget` in `lead-request-writes.js`); anything else is
  refused. The lead's `memory` grant adds a read-only copy of the lead's memory in
  `memory/lead/` (`member-memory.js`): before each member turn AgentPier writes the
  lead's `MEMORY.md`, `USER.md` and `memory/` notes there flat (`note-a--b.md`; same
  name, count and size bounds as the memory panel, no links; each file goes to a
  fresh `O_EXCL` temporary name and is renamed over the target, a planted link is
  removed rather than followed, and a linked folder is never written through) and
  empties the folder once the grant goes. Memory search finds both, and the
  member's instructions say which is which. Copies from the earlier layout (the
  member's own root files identical to the lead's) are removed once. The owner
  reads a member's own memory in its **Capabilities › Own memory**.
- **Reminders.** A member granted reminders gets `agentpier_reminder` (never
  `agentpier_routine`) and may only create a reminder, in a turn its lead gave it
  (`team-member` or `lead-request`). The reminder is created on the lead: it is
  listed in the lead's settings, runs as the lead's job and is delivered to the
  lead's paired Telegram chat, so it never fires from an agent that has ended and
  the owner can pause or remove it there. The member's loop guard (see **Loop
  guard**) bounds how many; each creation adds a note to the lead's chat and an audit
  record (`kind: "member-reminder"`), never the reminder's text.
- **Shell and SSH.** The lead's **Team › Team › Team members may use shell and SSH** is off by default. It is recorded with each team when it is proposed and
  also read live: a team proposed while it was off never gets shell or SSH.
  Switching it off latches (`TeamStore.latchShellSsh`): the lead's teams lose the
  setting for good, their members lose their shell and SSH grants (logged as the
  owner's change), pending cards are cancelled, and switching it on again restores
  nothing. A member granted shell runs at most at the lead's level; its own
  allowlist stays empty and its cards never offer **Always allow** (refused on the
  server too), so with approval every command asks and nothing outlives the task; a member granted SSH runs `agentpier_ssh` on the lead's grants as a
  delegated caller (`AssistantAccess.sshHolder`): the host's mode decides as for a
  permanent member's delegated turn, and approvals also ask in the lead's chat.
- **Approval card.** The proposal (web and Telegram) lists every member's grants and
  marks members with shell or SSH with a warning. A proposal that grants any member
  shell or SSH always waits for the owner's approval, even with a task or standing
  authorization; other teams approved automatically follow their grants.

**Security trade-offs.** Leads and members act unattended. Everything they read
from the web, documents, MCP servers or remote output is untrusted data that can try
to steer them. A prompt injection that reaches a lead can make it grant its members
more, and one that reaches a member can use every tool the member holds: web
requests (still under the private-network block), its granted MCP servers including
stdio ones, reminders to the owner's chat and, only with the setting on, shell and
SSH on the lead's grants. The mitigations are the ceiling (a lead never grants more
than it holds), visibility (notes in both chats, the team card, the member's
Capabilities tab and the audit) and the owner's approval for every shell or SSH
grant after the proposal. A member cannot change the lead's memory, start teams or
schedule routines. Keep the shell and SSH setting off unless the lead's work needs
it, and prefer `approval` modes for its shell level and SSH hosts.

## Lead shares with permanent members (2026-10-19, AGENTPIER-153)

A lead shares its own project folders (`read` or `write`, at most its level), coding
projects (requests on its project and pipelines), MCP servers bound to it, **Read
images** (`documents`) and skills it has switched on itself (AGENTPIER-499) with its
own permanent members, without the owner
(`lead-shares.js`, `lead-share-input.js`, `lead-capability-shares.js`,
`lead-skill-shares.js`, `lead-share-views.js`):

- **Tools.** `agentpier_team_grant` with a permanent member's `memberId` takes only
  `grants.projects`, `grants.documents`, `grants.skills`, `coding` (project ids) and `mcpServers` and
  stores a standing share; anything else is `PERMANENT_ACCESS_ONLY`, and
  `revoke: true` takes a share back: its notes and result name only what it removed,
  and a revocation that removes nothing leaves no note (`nothing_to_revoke`).
  `grants.documents: true` needs the lead's own **Read images**
  (`TEAM_GRANT_NOT_HELD` otherwise) and is only ever standing.
  `agentpier_team_delegate` takes `access` with the projects, coding and server
  fields for that one task: checked against the lead before the request exists and in place before
  the member's turn starts. Shell and SSH are never shared.
- **Store.** `assistant_lead_shares`, one row per member, lead, resource and scope
  (`requestId` null for a standing share), with `grantedAt`, `grantedBy` and the
  granting attempt. The member's own `assistant_access` row is never touched.
- **Live cap.** Every use reads the lead's access now: a folder at most at the lead's
  level, coding only while the lead holds the project, a server only while the lead
  is bound to it (and never a stdio server for an agent with its own Telegram bot for
  other people). A share ends, and the team scheduler's tick prunes it with an audit
  record (`reason`), when the lead or member is archived or gone, the member is no
  longer the lead's permanent member, the task ended (`task-ended`) or the lead holds
  nothing of it any more (`lead-lost`).
- **Read images.** A `capability` row (`capability: "documents"`) is resolved into a
  permanent member's record on every read (`AssistantStore.resolved` →
  `leadCapabilities`, never persisted; `personalCapabilities` adds it to the
  member's own switches) while the member is the lead's unarchived permanent member
  and the lead has **Read images** on: the member's next apply compiles `view_image`
  and `image_view` admits it. When the lead's profile is re-applied
  (`followLead`), its members with such a share are re-applied too, after a prune
  that removes a share the lead no longer backs (`lead-lost`); whichever prune
  removes such a share (the owner's list, the scheduler's tick) re-applies the member
  as well. Switching the lead's **Read images** on again does not bring it back. The member's own switch in its
  settings stays as the owner set it.
- **Skills.** `grants.skills` is a list of names or `true` for every skill the lead
  has on at that moment, expanded to one `skill` row per name (`skill: "<name>"`,
  standing only; `access` of a delegated task never carries skills), so each is
  revoked alone (`revoke: true` with names, or `true` for all this lead shares with
  the member). A name the lead does not have on is `TEAM_GRANT_NOT_HELD`, as is
  `true` for a lead without skills; AgentPier's built-in skills are never shared.
  The rows are resolved like Read images, into `leadSkills` on the member's record
  (never persisted, refused as a field of a save), while the lead has the skill on.
  Two readings are kept apart (`native-capabilities.js`): `ownSkills` is the stored
  list, the owner's, read by the skills page (`assigned`), the owner's save check
  (`AgentSkills.check`: a shared name counts as new for the own list), the catalog's
  switches and its agent count (`catalog-switches.js`); `personalSkills` adds
  `leadSharedSkills` and is what compiles (`desiredAgent` `skills.assigned` and
  `compiled`, the Hermes catalog copies, `AgentSkills.reapply`). A shared name
  therefore passes every compile check of an own one: a shadowed, damaged or
  settings-needing skill, or one `skills.status` does not report as the bundled or
  catalog skill, is dropped at every apply. Before a share is stored the member's
  skills page is read as for the owner's switch (`lead-skill-shares.js`
  `memberSkills`): a named skill in a refused state, or missing from the page, is
  409 `SKILL_UNAVAILABLE`; of `true` such skills are left out and returned as
  `skippedSkills`. While that page cannot be read (the member's agent service is not
  running) the share is stored and the compile alone decides. No skill share counts
  for an agent of users (`leadSharedSkills`, `sharedByLead`; a share to one is
  `SKILL_UNAVAILABLE`), so `agents.entries.<id>.skills`, the list that limits what
  such an agent reads on OpenClaw, and the catalog copies in a Hermes home hold only
  what the owner switched on. `GET /api/assistants/:id/skills` marks a shared row
  `shared: true` and returns `shared` (names) and `sharedBy` (the lead's id and
  name) beside `assigned`; `active` counts a shared skill like an assigned one.
  `followLead` prunes and re-applies the members of a lead whose profile was
  re-applied, as for Read images; `agentpier_team_members` lists a permanent member's
  standing shares that count now under `shares` (`lead-share-views.js`).
- **Where it works.** `AssistantWorkflows.context` admits a `lead-request` turn while
  its task runs in exactly that turn (`workspace-calls.js`): file actions use the
  member's own `projectFiles`, capped at `read` unless `taskWritable`
  (`leadRequest.writable`), and the lead's shares for that scope (standing and the
  task's own), the higher level per folder (`AgentProjectFiles.levels`, also for
  `image_view` and the SFTP local side). A `write` share is the
  lead's own authorization: with the proven guard it writes in every task of that
  lead, whatever `taskWritable` says, capped live at the lead's level (a `read` share
  or a lowered lead gets `PROJECT_READ_ONLY`), and each change is audited with
  `leadAssistantId`, `leadRequestId` and `via: "lead-share"`; a change the share does
  not carry is on the member's own grant (`via: "own-grant"`). `taskWritable` (owner
  proof, autonomous lead or a write-enabled routine) also governs the member's native
  writes in its own workspace (`LeadRequests.mayWrite`). Coding requests use the
  member's own grant first and the lead's share otherwise (`authorizeCall`), and every
  coding request in a lead's task waits for the owner; project memory and other
  actions stay out. A sibling's request the lead started (`sharesOnly`) still reaches
  only the lead's standing shares. In the owner's
  own turns with the member the shares add to its own levels and projects, and so do
  standing shares in the member's own routine runs (see routine folders below).
- **Routine folders.** A routine's own run session reaches `agentpier_workspace`
  (in `routineTools`; `TeamBridge` binds it to the routine like SSH and shared
  files, `routineContext` re-reads the binding on every step): the agent's own
  `projectFiles` and its lead's standing shares, never a task's share. Reads always;
  `file_write` and `file_edit` while the routine's **May write** is on, which it is by
  default on the owner's own agents (AGENTPIER-276; `routineWrites: false` switches it
  off, on an agent of restricted users only `true` switches it on), else
  `ROUTINE_READ_ONLY` (not a failed run; the run's result carries the note
  `writes_refused`, and folders report `access: "read"` while **May write** is off),
  and audited with `origin: "routine"` and
  `routineId`. A coding request from a run follows the project's standing
  permission like the owner's turn (AGENTPIER-276; `routineId` on the action); project
  knowledge proposals wait for the owner in the agent's main chat; `coding_cancel` is
  refused.
- **Coding.** A coding request on a shared project is stored on the member with
  `inherited: { leadId, requestId, shareId }`, always waits for the owner (also with
  the lead's standing permission), and in a task carries `leadAssistantId`, so it
  shows in the lead's chat too. Approval and start authorize on the lead's grant
  (`LeadShares.authorize`: the share still gives coding, or a task's share ended only
  with its task; `AssistantAccess.authorize` on the lead with the request's
  `accessRevision`); the run uses the lead's grant for that one project under the
  member's client id, so only the member reaches its run. A task's share stays stored
  after its task ended while a coding request resting on it waits for the owner or
  runs (`LeadShares.restsOn`), so the scheduler's prune cannot revoke it before the
  owner decided; it gives nothing else meanwhile. Revoking the share fails a waiting
  request (`GRANT_REVOKED`).
- **MCP.** `readMcpInputs({ inherited })` merges `LeadShares.mcpBindings()` into the
  agent bindings before secrets are read, at every start and live apply
  (`McpChanges.inherited`), so placeholder servers compile a per-member entry. A
  share change marks the MCP state pending; the scheduler's tick applies it.
- **Owner.** `GET /api/assistant-lead-shares` (filters `memberId`, `leadId`,
  `projectId`, `serverId`) and `DELETE /api/assistant-lead-shares/:id`; the project's
  Agents view carries `shared`, the MCP server list `shared` per server. A shared
  **Read images** is listed as `kind: "capability"` with `live.on`, a shared skill
  as `kind: "skill"` with `skill` and `live.on`, both shown in the member's
  **Access › Shared by the lead agent**.
- **Audit.** `assistant.updated` with `kind: "lead-share"`, `change` (`grant` or
  `revoke`), `by` (`lead`, `owner` or `system`), `reason`, the lead
  (`leadAssistantId`), member (`memberId`), task (`requestId`), `projects` (ids with
  coding and folder levels), `mcpServerIds`, shared `capabilities`
  (`["documents"]`) and `skills` (the number of shared skills, never their names,
  like a task member's skill grant), all kept by the audit schema (`audit-team-details.js`); a folder change through a share adds
  `leadAssistantId` and `leadRequestId` (or `sharedBy`) to its `project-file` record.
  Both chats get the grant note.

## Lead routines on permanent members (2026-10-19, AGENTPIER-175)

`agentpier_team_member_routine` (lead-only, `lead-routines.js`) lets a lead plan
standing work for its own permanent members: `create`, `list`, `update` (name,
prompt, trigger and/or `enabled`, with the routine's `revision`) and `remove`.

- **Who and when.** Only the lead's own permanent members (team record and agent
  both `permanent`, neither archived, routines switched on for the member;
  temporary members get `ROUTINE_MEMBER_NOT_PERMANENT`, a member with routines off
  `ROUTINE_MEMBER_OFF`, anyone else `NOT_FOUND`). Every action runs in any turn of the
  lead's chat (AGENTPIER-276), never for forwarded or members' content
  (`FORBIDDEN`), and `routineActions` in `team-bridge.js` never admits the tool for a
  routine run.
- **Usage levels.** A routine is standing work, never a write by itself, so the
  levels guide the lead through its "Your team" section: under `onRequest` it sets
  one up only when the owner asks, under `suggest` it offers the routine and sets it
  up after the owner's yes, under `autonomous` it may set one up on its own and tells
  the owner. AgentPier no longer checks the owner's words for a routine
  (AGENTPIER-276); the lead's loop guard bounds all levels.
- **Validation and limits.** Name and prompt as for the agent's own routines (100
  and 8,192 characters) and the same `schedule()` checks (one time with an offset,
  or a cron with an IANA time zone); event triggers are refused. A cron must be a
  five-field expression `cron-gap.js` can read. There is no minimum interval and no
  cap per member any more (AGENTPIER-276); each new routine counts toward the lead's
  loop guard, and a replayed tool call adopts its routine.
- **Storage.** The routine is the member's own binding
  (`assistant_reminder_bindings`, `kind: "routine"`) with `createdBy: "lead"`,
  `leadId` and `leadMemberId`, created through `NativeRoutines.create`, so it runs
  as the member's native routine with the member's own capabilities and its lead's
  standing shares (never a task's share). Its payload tells the member that its lead
  set it up and that its reply is the report; it may answer `NO_REPLY` when its task
  says to report only findings. Edits go through `NativeRoutines.edit`
  (`routine-edits.js`): the definition and the native job (`name`, `schedule`,
  `payload`) together under the routine's revision; the owner's
  `PATCH /api/assistants/:id/routines/:routineId` accepts `name` and `prompt` too.
- **Writing.** `writes` is not part of the tool's input. A run of a lead routine
  writes (native writes in the member's workspace, project folders, writable tasks)
  only when the owner switched on **May write** for it (`routineWrites`) or the lead's
  team usage is `autonomous`, read live (`LeadRoutines.writeReason`,
  `NativeRoutines.writable`, used by `TeamBridge.routineWrite` and `routineContext`).
  The agent's own routines keep their rules (**May write** on by default).
- **Reporting.** `NativeReminders.complete` records the run in the member's chat as
  for every routine, and `LeadRoutines.report` turns it into a settled lead request
  of `type: "report"` (`lead-routine-reports.js`; origin `{ kind: "member-routine",
bindingId, name }`, the result kept like an answer, idempotent per run). The
  scheduler's next pass delivers it like any other result: a `member-result`
  follow-up in the lead's main chat, "Report from <member> · routine <name>",
  attributed data that the lead may act on like any follow-up. A silent run sends
  nothing; a failed run is reported once (`ROUTINE_FAILED`) and later failures stay
  quiet until a run succeeds again (`leadReportFailing` on the binding). Reports are
  listed in **Team › Teams › Questions and tasks** as "Routine report from
  <member>" with "Scheduled · <name>" and do not count against the lead's request
  caps.
- **Lifecycle.** A lead routine counts only while the relation holds
  (`LeadRoutines.ended`: lead and member active, the member still the lead's
  permanent member); `runOrigin` ignores it otherwise, so a run that still fires
  reaches no tools, writes nothing and reports nothing. The team scheduler's tick
  (`TeamService.reconcile`, at most every 30 seconds) then removes it for good: the
  binding is revoked at once and its native job removed once the Gateway is ready.
  Removing rather than pausing keeps no orphaned work that would report to nobody.
- **Audit.** Every create, update and removal is recorded as `assistant.updated`
  with `kind: "lead-routine"`, the member as resource, `leadAssistantId`,
  `routineId`, `change`, `by` (`lead` or `system`), the edited fields and, for an
  ended relation, the `reason` (`lead-archived`, `member-archived`, `member-left`,
  `lead-gone`, `member-gone`); never the routine's text.
- **Owner view.** The member's **Automation** tab shows "Created by
  <lead>" and a note that its results also go to the lead and that it only reads
  unless **May write** is on or the lead uses its team autonomously; the owner
  edits name and task, pauses, removes and switches **May write** like for any
  routine.

## Groups of permanent members (2026-10-30, AGENTPIER-283)

A lead sorts its permanent members into named, lasting groups and gives a whole
group one task (`member-groups.js`, `member-group-tasks.js`).

- **Records.** Each group is a `member-group` record in `assistant_team_records`
  (`parent_id` = the lead, body `{ name, memberIds, createdAt }`), so it goes with the
  lead's other team records when the lead is deleted (`agent-deletion.js`) and travels
  with the full backup; the public configuration copy drops it like member records
  (`private-tables.js` keeps only policy and settings). Names are 1–60 characters,
  unique per lead regardless of case; at most 20 groups per lead.
- **One group per member.** `MemberGroups.move` takes a permanent member out of every
  other group of its lead and into the target in one transaction, so no reader ever
  sees it in two groups or in none; `ungroup` (or the owner's `groupId: null`) takes it
  out. Reads list only members that are still the lead's permanent, unarchived members;
  `TeamStore.archive` removes archived members from their groups in the archiving
  transaction, and a restored member stays ungrouped. Moves never touch running
  requests.
- **Lead tool.** `agentpier_team_groups` (`list`, `create`, `rename`, `delete`, `move`,
  `ungroup`) answers every call with the groups, their members and the ungrouped
  permanent members. A retried `create` with the same tool call returns the same
  group. Mutations count against the lead's loop guard. Codes: `GROUP_NOT_FOUND`,
  `GROUP_NAME_INVALID`, `GROUP_NAME_TAKEN`, `GROUP_LIMIT`,
  `GROUP_MEMBER_NOT_PERMANENT`. `agentpier_team_members` and the lead's "Your team"
  roster name each member's group.
- **Group tasks.** `agentpier_team_group_delegate` (`groupId`, `task`, optional
  `ownerRequested` and `ownerRequestQuote`) creates one ordinary lead task per member
  of the group in one transaction (`LeadRequestStore.create`, with the reentrant
  `TeamStore.transaction`): every part has its own write proof, the one-open-task
  rule, the open-request cap and the loop guard. All or none: an empty group is
  `GROUP_EMPTY`, a member with an open task `GROUP_MEMBER_BUSY`. Each part carries
  `groupTask { id, groupId, name, size }`; the first is the anchor. All parts are
  dispatched at once.
- **One follow-up.** `deliverRequest` holds a group's parts (`holdForGroup`): the
  others are marked `delivery: "group"` and settle with the anchor; the anchor waits
  until every part ended (completed, failed, cancelled, stopped at its deadline) and
  then sends one `member-result` turn under its own delivery key
  (`lead-request-result:<anchor>`) with `groupFollowUp` (every member's result or how
  its part ended, the longest result shortened first) and `groupTaskId` and `group` in
  its context. That turn has the rights of any `member-result` turn
  (`member-result-writes.js`); the chat shows "Results of the group <name> received".
  If the lead cancelled every part, nothing is sent. A member moved or archived meanwhile
  keeps its part, and its result reaches the original group's follow-up.
- **Owner routes.** `POST /api/assistants/:id/member-groups` (`{ name }`),
  `PATCH /api/assistant-member-groups/:id` (`{ name }`),
  `DELETE /api/assistant-member-groups/:id` and
  `PUT /api/assistant-team-members/:id/group` (`{ groupId }`, null to ungroup); the
  agent list carries `groups`. Owner only (`route-access.js`); a user's agent is
  refused with `USER_AGENT_LOCKED`, and the group tools are locked for user agents.
- **Rollback.** Older releases read team records by kind (`rows("team")`,
  `rows("member")`, `lead-request` queries), so `member-group` records are ignored and
  stay for a later upgrade. A group task still open during a downgrade loses only its
  bundling: older code delivers each finished part as its own follow-up, as for a
  single task.

## MCP servers for agents (2026-10-11)

Agents can use tools from MCP servers that the owner manages in one central list
(AGENTPIER-29). The facts behind this section are recorded in the
[MCP qualification](assistant-mcp-qualification.md).

### Central list

**Connections › MCP servers** lists, adds, edits and removes servers. The list is
stored in `<data>/mcp-servers/servers.sqlite` (a private directory, mode 0700) and
is independent of the coding CLIs' own MCP configuration.

- **Name:** 1 to 30 letters, digits, `-` or `_`, starting with a letter, unique
  regardless of case. OpenClaw uses the name unchanged as the tool prefix, so an
  agent sees the server's tools as `<name>__<tool>`.
- **Responses** never contain header or environment values, only their names. An
  address is shown as origin and path; a query string or fragment, which can carry
  a token, stays in the store.
- **Removing** a server removes its bindings and stored values with it; the agents
  using it lose it at once.

### Transports

| Connection             | Stored                               | Compiled into `mcp.servers.<name>`                                  |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------- |
| HTTP (Streamable HTTP) | address, headers                     | `{ url, transport: "streamable-http", headers }`                    |
| SSE                    | address, headers                     | `{ url, transport: "sse", headers }`                                |
| HTTP or SSE with OAuth | address, optional scope              | `{ url, transport, auth: "oauth", oauth: { redirectUrl, scope? } }` |
| Local command (stdio)  | command, arguments, cwd, environment | `{ command, args, env, cwd? }`, `command` always an absolute path   |

`transport` is always written: without it OpenClaw falls back to SSE, which offers no
tools from a Streamable HTTP server.

### Local commands (stdio)

A stdio server runs its command with the owner's operating-system user rights and
without a sandbox. OpenClaw has no per-agent server scope: once a stdio server is
compiled, **it starts for every session of every agent**, including agents that
are not bound to it and are never offered its tools. The processes stay up until
the server is removed or the Gateway stops.

AgentPier therefore asks for explicit consent. Adding a stdio server, binding one to
an agent, and changing a stdio server's command, arguments, working directory or
environment are refused with `409 MCP_STDIO_CONFIRMATION_REQUIRED` until the owner
confirms the warning; nothing is stored before that.

**Command resolution.** On save, a bare command (`npx`, `uvx`) is resolved on the
AgentPier service's own `PATH`, not on an interactive login shell's, and the
absolute path is stored and shown as **Resolved path**. An absolute command must be
an existing executable file. The Gateway starts the process with its own
environment: its private `HOME` (`<data>/assistants/home`), no `TMPDIR`, and a
restricted `PATH`. A command found only on the owner's interactive `PATH` (nvm,
`~/.local/bin`) must be entered as an absolute path, and a server that expects the
owner's `HOME` or a `TMPDIR` does not find them.

### Bindings

- **Personal agents and permanent team members** are bound by the owner in the
  agent's settings (**MCP servers**). Archived agents get no servers.
- **Temporary team members** cannot be bound directly; the agent update refuses it.
  They get servers only through their lead's grants: optional `mcpServers` per
  member in the proposal, or later with `agentpier_team_grant` (names of any of the
  owner's servers, at most 16, AGENTPIER-276; an unknown name rejects the call with
  `MCP_SERVER_NOT_BOUND`). The approval (in the web UI and on Telegram) shows each
  member's servers by name with a stdio marker, never addresses, commands or values.
- A granted temporary member holds exactly its granted servers that still exist, and
  only while it works: on its task, or on an open question or task of
  its lead after the task finished (bound when that request is dispatched, patched
  into the Gateway at the next scheduler tick). When it ends, is stopped, the
  request finishes, the lead revokes a server or loses it, the binding goes at the
  next scheduler tick; every Gateway
  start runs the same reconciliation first.
- A member approved as permanent receives its named servers once; the owner manages
  them afterwards.

**Owner decision: automatic teams.** A team that is approved automatically (by a
task authorization, `/team`, or a standing autonomous policy) passes the servers
its lead grants to the members, including stdio servers, without a per-server
approval, and so do later grants. The members can only receive servers the lead
already holds. By enabling
automatic teams the owner accepts this.

### Compilation and live changes

Only servers bound to at least one eligible agent are compiled, and only in team
mode with the native interfaces ready (the same gate as the web tools). A start
adds `bundle-mcp` to the global `tools.allow` and `<name>__*` to each bound agent's
own `tools.allow`; `plugins.allow` stays unchanged, because `bundle-mcp` is not a
plugin. A bound server that cannot be compiled (for example an unreadable stored
value) is skipped by name, with a warning, and never blocks the start.

OpenClaw reloads `mcp` and `tools.allow` hot, also under the team plugin's
restrictive `plugins.allow`. Every change (binding, unbinding, editing or removing a
server, and team members gaining or losing servers) is applied to a running Gateway
with `config.patch`, without a restart. A removed server is written as a `null`
merge with each of its arrays (`mcp.servers.<name>.args`) in `replacePaths`. Agents
whose globs change are re-applied afterwards. With the Gateway stopped, the next
start compiles the store.

### Secrets

Header and environment values are stored in the server store and reach only the
compiled `openclaw.json` (mode 0600). OpenClaw returns them redacted on
`config.get`; the contracts verify that no transcript, log or other state file
holds them. Rotated values remain in OpenClaw's configuration backups
(`openclaw.json.bak*`, `.last-good`) until those rotate out.

Runtime update backups and host backups seal every `headers` and `env` member of
`openclaw.json` (at any depth) with the backup's own key, like the other
credentials, and treat each copy beside it that parses as JSON (`.bak*`,
`.last-good`) the same way; a copy that does not parse (an unfinished atomic-write
temporary) is left out. A rollback or restore with the key restores the values;
after a credential revocation destroyed the key, they are withheld and the restore
reports `credentialsWithheld`, so the servers need their values entered again. A
host backup without credentials leaves the values out.

Host backups also capture the server store (`<data>/mcp-servers/servers.sqlite`,
AGENTPIER-42; for a packaged server this includes the package record and its lock,
but not the installed files, which **Reinstall** recreates) as a consistent SQLite
snapshot. The public archive member is a sanitized copy that keeps only the tables
and columns the store defines: server definitions and agent and CLI bindings stay. A
stdio server's command, arguments and working directory are definitions and stay
public, so put tokens into its environment, never into its arguments. Header and
environment values, the query string and fragment of each address, the OAuth login
state (`oauth_connected`, the registered login redirect) and pending or remembered
OAuth logouts are removed. So are the records of the native CLI entries AgentPier
wrote for a server with removed values or a removed address token, or for a deleted
server: an entry's hash covers its values and would let anyone test guesses of a
short one. The copy is vacuumed so no removed value survives in a free page.

A backup with credentials seals the values, the full addresses and those entry
records in its passphrase capsule (`mcp-server-secrets/servers.json`). The restore
checks them with the store's own rules, writes them back into the restored store
and never leaves that member in the new data directory; a sealed member the store
would refuse aborts the restore before anything is written, while an address it
would refuse is left out and reported. A restore without them lists each affected
server in `credentialsNeedingLogin`: `mcp:<name>` when its header or environment
values are missing, `mcp-address:<name>` when the token in its address is missing.
Enter them again under **Connections › MCP servers**. With the key vault, header rows
hold vault markers instead of values, and the capsule carries the markers
([backups](backups.md#tokens-in-the-key-vault)).

The restored instance's next start reconciles the coding CLIs: it writes managed
entries a CLI lacks and leaves entries the owner changed as conflicts. A server
restored without its values or address token has no record of the native CLI
entries AgentPier wrote (its bindings stay): an entry still in a CLI's file shows
as a taken name that **Adopt** takes over with its values, and AgentPier never
rewrites or removes it. Runtime update snapshots do not include the server store:
it stays on the host. Builds before AGENTPIER-42 refuse a backup with the store
("Unexpected backup component"); older backups, which declared the store as left
out, restore without it.

### OAuth logins (AGENTPIER-37)

A remote server (HTTP or SSE) authenticates with one of two methods, chosen under
**Authentication** in its form:

- **Headers (token):** static header values, as above. Use this for providers
  without dynamic client registration, for example GitHub: create a token there and
  enter it as an `Authorization` header.
- **OAuth:** the owner logs in once from the list; OpenClaw stores the tokens and
  refreshes them unattended. An optional scope sits under **Advanced**. Switching a
  server with stored headers to OAuth deletes those headers after a confirmation.

OAuth needs a provider that supports dynamic client registration (RFC 7591):
OpenClaw registers itself as a public client for exactly AgentPier's redirect URL.
There is no field for a client ID or secret. A provider without registration fails
the login (`no-dynamic-registration`) with a message that it needs a pre-registered
client or a client metadata document, which AgentPier cannot set up yet, and that an
MCP package of the server (for example with an API key) is the alternative. Header
tokens remain an option only where the provider accepts them; the hosted ElevenLabs
MCP, for example, accepts OAuth bearer tokens only.

A provider whose protected resource metadata (RFC 9728) names a `resource` outside the
configured server URL, for example on another host, fails the login
(`resource-mismatch`); the message names that resource so the owner can enter it as
the server address.

**Redirect rule.** OAuth servers compile with
`oauth.redirectUrl = <origin>/api/mcp-servers/oauth/callback`, where the origin is
the configured HTTPS remote origin (Tailscale Serve, see
[remote access](remote-access.md)) when there is one, and otherwise AgentPier's own
loopback listener `http://127.0.0.1:<port>`. A login must start from a browser that
can reach that address: from the HTTPS origin, or on the AgentPier host itself.
AgentPier refuses the start beforehand (`409`) on a plain-HTTP network address
(`plain-http-remote`: plain-HTTP network mode cannot log in) and on a remote browser
when only the loopback redirect exists (`loopback-redirect`). Changing the origin
changes the redirect, which needs a new client registration; the next login logs out
first so OpenClaw registers again.

**Login.** **Log in** runs `openclaw mcp login <name>` with the Gateway's private
environment. Because AgentPier's listener holds the redirect port, the CLI prints the
authorization URL and exits; the browser opens it. The provider redirects to the
callback, which accepts only the unguessable, single-use `state` of a login the owner
started in the last 10 minutes, runs `openclaw mcp login <name> --code <code>`, and
returns to **Connections › MCP servers** with the result. Since OpenClaw 2026.10.10
both steps run in a [maintenance window](#offline-only-commands). Codes and tokens are never logged or
returned. After a successful login AgentPier makes one hot `mcp` change
(`mcp.sessionIdleTtlMs` toggles between unset and `0`, which mean the same): a turn
that tried the server without credentials backs it off for up to 10 minutes, and
only such a change lifts that backoff. It restarts the MCP runtimes of every session
once (stdio servers too), without a Gateway restart.

**Failure reasons.** AgentPier classifies a failed `openclaw mcp` command by its
`[openclaw] Reason:` line. OpenClaw 2026.10.3 prints that line only with
`OPENCLAW_DEBUG`, so AgentPier runs the CLI with `OPENCLAW_DEBUG=1`. OpenClaw reads
it only when it formats a failure; the stack trace it then adds on stderr is
ignored.

**Status** (from `openclaw mcp status --json`, cached for 10 seconds and refreshed
after a login or logout):

| Status            | Meaning                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connected         | OpenClaw holds a valid login; the expiry is shown when known. Agents bound to the server get its tools.                                          |
| Login in progress | A login started in AgentPier awaits the provider's redirect.                                                                                     |
| Login required    | The server was logged in before, or the provider revoked or refused the tokens; or an old login under this name and URL still awaits its logout. |
| Not connected     | Never logged in, or logged out.                                                                                                                  |
| Status unknown    | OpenClaw could not be asked.                                                                                                                     |

A bound server without a valid login is left out of the agent's tools; the turn
runs on without them.

**Logout, rename and delete.** **Log out** runs `openclaw mcp logout <name>` (since
OpenClaw 2026.10.10 in a [maintenance window](#offline-only-commands)).
OpenClaw keys a login by server name and URL, so a rename, a URL change, a switch to
headers and a delete first log out under the old name and URL; the edit is saved
afterwards. Such a logout never blocks the edit: when it fails, AgentPier records
it, answers with the warning `oauth-logout-deferred`, keeps any server with the old
name and URL uncompiled ("Login required", logout pending), and retries in the
background and before every Gateway start compiles.

**Backups.** Logins live in OpenClaw's `state/openclaw.sqlite` (`mcp_oauth_stores`,
`mcp_oauth_pending_authorizations`). Host backups leave them out, with or without
credentials, and the server store's backup copy keeps no login state; a restored
host starts "Not connected" and needs a new login. Runtime
update snapshots stay on the host and keep them sealed with the other credentials,
so a rollback keeps logins; every login logged out since the snapshot is logged out
again after the rollback, before the Gateway starts (see
[runtime updates](assistant-runtime-updates.md)). The facts behind this section are
recorded in the [MCP OAuth qualification](mcp-oauth-qualification.md).

## GitHub for agents

An agent works on GitHub with one of the owner's token profiles from **Connections › GitHub connections** (AGENTPIER-129). The Access tab's **GitHub** page chooses the level
(**No access**, **Read**, **Read and write**) and the profile; the host's **Default
for agents** is preselected. The access is stored with the agent's access record
(`github: { credentialId, level }`), audited as `assistant.updated` with
`kind: "github-access"`, the profile id and both levels (never the token or the
profile's name), and named in the agent's instructions (profile, host, level and its
tool prefix). Temporary members cannot hold one of their own (409; they get it from
their lead's `github` grant); an agent with its own Telegram bot
for other people is refused it (409), and an agent with GitHub
access counts like one with a stdio server, so no such bot is compiled for it.

### MCP server

The official [GitHub MCP server](https://github.com/github/github-mcp-server) is
compiled beside the central list's servers, one stdio server per profile and level,
named `github_ro_<hash>` or `github_rw_<hash>` (the hash comes from the profile id).
An agent sees its tools as `<name>__<tool>`.

| Level   | Arguments (toolsets `repos,issues,pull_requests,actions` for both) |
| ------- | ------------------------------------------------------------------ |
| `read`  | `stdio --toolsets … --read-only`                                   |
| `write` | `stdio --toolsets …`                                               |

`write` gets every tool of these toolsets, with no exclusions: issue and pull request
writes and repository contents, including merging pull requests
(`merge_pull_request`), pushing (`push_files`) and deleting files (`delete_file`);
it triggers, re-runs and cancels workflows (`actions_run_trigger`) and creates, forks
and deletes repositories (`create_repository`, `fork_repository`,
`delete_repository`). The tool names were checked against the pinned 2.0.2 release.
The server itself hides tools whose classic scopes the token lacks (for example
`delete_repo` for deleting a repository), and 2.0.2 offers `delete_repository` only
when a request-state key (`GITHUB_MCP_SERVER_MRTR_STATE_KEY`) protects its
confirmation round trip, which AgentPier does not configure: an agent with shell
access can still delete a repository with `gh repo delete` when the token allows it. The token reaches the server only through its environment
(`GITHUB_PERSONAL_ACCESS_TOKEN`; `GITHUB_HOST` for a GitHub Enterprise host) in the
compiled `openclaw.json`, like every stdio server's values: never in its arguments,
the agent's instructions, a response or AgentPier's own state. In
[vault mode](github-agents.md#github-tokens-in-the-key-vault) the server instead gets
`GITHUB_HOST=http://127.0.0.1:<broker port>` and an access token of the GitHub broker
for its profile and level as `GITHUB_PERSONAL_ACCESS_TOKEN`; the broker adds the real
token through the key vault, and the GitHub token is in no configuration AgentPier
compiles from then on (the runtime's own recovery copies may still hold it; see
[SSH key vault](ssh-access.md#github-tokens-in-the-vault)). A connection whose host is
not a full host name on port 443 keeps its token as a file and is compiled as before.
Because OpenClaw
starts every compiled stdio server for every session (see
[stdio servers](#local-commands-stdio)), agents that share a profile and level share
one server. Each distinct profile and level still costs one server process per OpenClaw
session, about 45 MB of memory each; read and write stay separate servers because the
server-side `--read-only` is the stronger limit. A store server with the same name
wins.

A rotated token, a deleted profile and every access change are patched into a running
Gateway at once (the compiled signature includes the env values) and the affected
agents are re-applied; a deleted profile removes the server. A lead's grant change
converges at the next scheduler tick. Members get the lead's server at the lower of
both levels.

**Installation.** The server is a managed tool below `<data>/clis`: a pinned release
(`server/features/tools/github-mcp-manifest.js`, version and per-platform SHA-256 and
size for macOS and Linux on x64 and arm64), unpacked to `clis/.packages/github-mcp-*`
and activated through the `clis/github-mcp-server` link after its `--version`
matches. AgentPier installs it in the background when an agent first gets GitHub
access; the Access tab shows the state and **Try again** after a failure. An AgentPier
update that pins a newer version updates an installed server at the next server start
and through the installer (`setup.sh`, `release-install.mjs`); the previous version
stays until the next update, so running servers keep their files. Without the server
the agent has no GitHub tools, and its instructions say so.

**Token scopes.** When a profile's token check records its classic scopes, the page
warns if `repo` is missing. Fine-grained tokens report no scopes and are not checked;
their permissions set the limit.

### Shell

An agent with shell and GitHub access gets its own folder
`<data>/github-sessions/agent-<id>/`, laid out like a session's (`config.yml`,
`hosts.yml` with the token, `selection.json`; the server's own copy of the selection
lies in `<data>/github-selections/agent-<id>.json`), plus `shell-env.sh` and `bin/`
(empty, except for the read-only push helper described below). `bin/` comes first in the agent's `tools.exec.pathPrepend`. OpenClaw starts
the shell without those entries on `PATH`: it passes them as `OPENCLAW_PREPEND_PATH`
and exports them inside the command string. The exec wrapper (`exec-shell.js`)
therefore looks in `OPENCLAW_PREPEND_PATH` first and then in `PATH`, and sources
`shell-env.sh` from the first such entry. It sets
`GH_CONFIG_DIR` to the folder, unsets `GH_TOKEN`, `GITHUB_TOKEN` and the other
override variables, and routes git's HTTPS authentication for that host through
AgentPier's helper alone (`credential.https://<host>.helper` and
`gist.<host>`, owner helpers cleared, the quit helper after it; the shared
`gitCredentialConfig()` with the stable helper location of sessions, started with
`--session <folder>` like an owner shell's), plus the profile's commit identity and, for a GitHub
Enterprise profile, `GH_HOST`. The same directories (the marker and the managed
`gh`) also feed the approval analysis, so **Always allow** resolves `gh` as it runs. `shell-env.sh` holds no
GitHub token, so `env` in the agent's shell shows none; `gh` and the helper read it from
`hosts.yml`. In vault mode `shell-env.sh` holds the broker access token instead (in the
git proxy URL). Token rotation and deletion update `hosts.yml` with the sessions' sync. An
agent without shell or without GitHub access has no folder on its `PATH`, and the
folder is removed at the next refresh or Gateway start. The token never appears in the
agent's instructions or files, but with shell access the agent runs as the owner and
can read it like the owner can. Like sessions, this separates
configurations, not operating-system users: a command with shell runs as the owner.
In [vault mode](github-agents.md#github-tokens-in-the-key-vault) `hosts.yml` holds the
agent's access token for the GitHub broker instead of the token, `config.yml` names the
agent's gh socket, and `shell-env.sh` sends git for the host through the broker instead
of the helper; the agent can no longer read the token, but can use it through the
broker.

At the **Read** level, `git push` from the agent's shell to the profile's host
fails with a clear message, while fetch, clone and pull keep working.
`shell-env.sh` then also sets
`url.agentpier-read-only://<host>/.pushInsteadOf` for `https://<host>/`,
`git@<host>:` and `ssh://git@<host>/` (and `gist.<host>` over HTTPS), and `bin/`
holds the remote helper `git-remote-agentpier-read-only`. git therefore pushes to
the `agentpier-read-only://` URL, and the helper prints "AgentPier: this agent has
Read access to GitHub; pushing is not allowed. Ask the owner for Read and write." and
exits with status 1. **Read and write** sets neither. The folder is written again
whenever the agent is re-applied, so a level change in **Access › GitHub** reaches the
next command (`github-credentials.js` `prepareAgent`). This is best effort, not a
sandbox: the agent runs as the owner, and a remote with an explicit `pushurl`, other
git configuration or another URL form for the same host (an SSH host alias, for
example) bypass it. The shell's `gh` is not limited: it uses the profile's token with
everything that token allows (`gh pr merge`, `gh api -X POST`). The agent's
instructions state its level and, for **Read** with shell, that pushes are refused
and that it must not change anything with `gh`; only a token without write permissions enforces
**Read** on GitHub itself.

## Agents of restricted users

The owner creates agents for restricted users with `POST /api/user-agents`. The body is
the agent create body plus `userAccess`. He changes whom they serve with
`PUT /api/user-agents/:id/access {userAccess, revision}`. `userAccess` is
`{ mode: "own" | "shared", members: [{ userId, level }], released }`: an own agent has
exactly one member, a shared agent one or more. A level is `chat`, `personalize` or
`extended`. `released` lists the web capabilities an Extended user may switch on
herself. The Gateway compiles a released capability like a switched-on one (its web
sections and her browser profile, `native-capabilities.js` `releasedCapabilities`), so
her own switch applies live. A release applies live as well, unless the running
Gateway started without what it needs (a browser installed later): then it is saved
and the restart is left [pending](#pending-restart). A new user agent starts without
the releases the running Gateway would need a restart for. The owner's existing agents never become user
agents: assigning one answers 409 `USER_AGENT_REQUIRED`. An own agent stays with its user: changing its member or turning
it into a shared agent answers 409 `USER_AGENT_OWN_FIXED`, because its memory, files and
browser profile are hers and would reach the owner or another user without her opt-in.
Only her level and `released` change. A shared agent may become an own agent; the
owner's chat on it then stays readable to him but takes no new turns, and his
reminders, routines and Telegram bot on it end, since they would run over her memory,
`USER.md` and browser profile and deliver to him. Both routes are
owner routes, so a user gets the unknown-route 404 for them.

Every agent with `userAccess` runs under a hard lock, whatever its stored settings say:

- **Compiled tools.** `agentEntry` applies `lockedEntry`
  (`server/features/users/user-agent-lock.js`) last, on a Gateway start and on every
  live apply. The entry's `tools.allow` loses `exec`, `process`, `agentpier_ssh`,
  `agentpier_mail`, `ask_user`, every team tool and every OpenClaw session tool, its `tools.deny` names all of them,
  and it has no `tools.exec` override. `AgentGithub` compiles no GitHub MCP server
  for it and describes no GitHub access, even when its stored access names one. This
  holds for a forged shell level or GitHub access in the database as well. Its browser
  profile is always compiled headless, even when its stored `browserVisible` is true.
  On the pinned Gateway the deny wins over the allow list on its own, and
  `tools.effective` for the agent's sessions lists none of the locked tools while
  its web and workspace file tools stay
  (`tests/integration/assistant-user-agent-lock-contract.test.js`). A live apply for
  an agent that is no user agent any more (an own agent kept as the owner's) removes
  the deny again (`tools.deny: null` with its path in `replacePaths`).
- **Run time.** The team plugin's `before_tool_call` hook asks the bridge
  (`/tool-policy`) before every call of `exec`, `process`, `ask_user` and the session tools
  (`lockedCoreTools`), for every agent; for a user agent the bridge answers
  `allow: false` and the call is blocked, as it is when the bridge cannot be reached.
  Team and SSH bridge calls of a user agent answer 403.
- **Settings APIs.** Every write that would switch one of them on answers 409
  `USER_AGENT_LOCKED`: a shell level or the visible browser window, SSH accesses,
  email accounts, pipelines, GitHub access, coding grants, project memory rights, a team policy or
  proposal, and a Telegram bot for other people. The Gateway compile never builds a
  Telegram account or binding for a user agent either, even from a stored bot, and its
  bot status stays inactive.
- **Allowed.** Registered MCP servers the owner binds (stdio servers with the usual
  confirmation), the web capabilities, memory, reminders and routines.
- **Project folders.** A user agent holds folder levels (`projectFiles`) without the
  coding grant (`projectIds` stays empty). Through `agentpier_workspace` it lists,
  reads and, with write access, changes files there, in the owner's turn and in the
  user's own turn (trusted origin `{ kind: "user", userId }` of one of its users).
  Writes into configuration that the owner's tools run (`.claude/`, `.codex/`,
  `.gemini/`, `.opencode/`, `.agents/`, `opencode.json(c)`, `.cursor/`, `.vscode/`,
  `.idea/`, `.devcontainer/`, `.husky/`, `.githooks/`, `.mcp.json`, `.envrc`,
  `.pre-commit-config.yaml`, every lefthook file name, mise's `mise.toml` and its
  variants) and into the instruction files
  his coding CLIs load from the working tree (`CLAUDE.md`, `CLAUDE.local.md`,
  `AGENTS.md`, `AGENTS.override.md`, `GEMINI.md`; the list is `toolConfigNames` in
  `project-paths.js`), at any depth and in any case and also through links, answer 403
  `PROJECT_TOOL_CONFIG_LOCKED`; reading them stays allowed. So do the places the
  repository itself names, read at every such write (`project-config-lock.js`), for
  the folder's repository, each of its linked worktrees (a relative hooks path counts
  per worktree) and every nested repository: `core.hooksPath`, the Git config files
  its config includes (`[include]`/`[includeIf]` `path`) when they lie in the folder,
  lefthook's script folders (`.lefthook/`, `.lefthook-local/` and its
  `source_dir`/`source_dir_local`), the files that instruction files anywhere in the
  folder import with `@path` (followed five hops deep) and the paths and globs in
  OpenCode's `instructions`. A folder with more than 10,000 subfolders (dependencies
  and Git internals not counted) cannot be searched completely, so every write there
  is locked. Other files the owner runs
  later (scripts, `package.json`, Makefiles) stay writable
  ([security notes](agents.md#security-notes)).
  Coding, project memory and run actions answer `USER_AGENT_LOCKED`. A project rebind
  or merge drops these levels like an owner agent's grants, with the same
  `project-rebind` audit record; they never come back with the old project id.
- **Memory.** A user's own turn (trusted origin `{ kind: "user", userId }`) writes
  memory like the owner's own turn. Forwarded content does not. A shared agent has one
  memory for all its users. A saved write to its `MEMORY.md` or `memory/` leaves a
  "shared-write" note in the chat of the turn that wrote it, and only there. `USER.md`
  stays the owner's. The pre-compaction flush and the memory step before **Summarise
  now** write a shared agent's memory like a saved write, from a user's or the owner's
  own chat or a routine's run, with the same "shared-write" note in the writing chat
  only (a routine's: its chat); a forwarded turn's flush, or one of a user who left the
  agent, is still refused. The shared-agent notice says that what is written in a chat,
  also word for word, can be carried into the shared memory that all its users and the
  owner read; [dreaming](#dreaming), when on, does the same over all its chats.

### Private chats of restricted users

Each person has her own main chat with an agent, and so her own native session: the
owner's conversation has no `userId` and the Gateway label `AgentPier <agent id>`, a
user's carries her `userId` and the label `AgentPier <agent id> <user id>`
(`server/features/assistants/conversation-open.js`). Two users of a shared agent never
share a transcript; the memory stays one. The owner has his own chat with a shared
agent, but none with a user's own agent (404).

A user reaches her agents only through `/api/me` (`server/http/routes/me-*.js`), and
every handler resolves its target through `UserScope` (`server/features/users/user-scope.js`)
first: her conversation (hers, on an agent she still belongs to; an archived one stays
readable), her agent, her attempt, her chat file. Anything else, also a deleted chat,
answers the unknown-route 404.

- `GET /me/agents`, `PUT /me/agents/order` (her own order of her agents, only those
  that serve her; see [agent order](agents.md#agent-order)),
  `POST /me/agents/:id/conversation` (her main chat), her chat list
  (`GET|POST /me/agents/:id/chats`; rename, archive, restore and delete under
  `/me/conversations/:id`, see [Several chats per agent](#several-chats-per-agent));
  messages, the queued message,
  cancel, attachments and shared files under `/me/conversations/:id/…`,
  `/me/attempts/:id/cancel` and `/me/attachments/:file`. A user's turn and her queued
  message run with the trusted origin `{ kind: "user", userId }`; she never starts team
  work. Every turn in a user's chat (web, her Telegram bot, queued) reaches the Gateway
  as plain text: `sessions.send` would run a leading `/restart`, `/update` or `/model`
  as an owner's OpenClaw command and inline `/model …` as a directive, so a word joiner
  (U+2060) goes before each `/` or `!` that starts a word
  (`server/features/assistants/plain-turn-text.js`); the chat history drops it again. The chat WebSocket admits her own conversation and closes (1008) once she is
  unassigned. An uncertain or interrupted turn in her chat blocks it like the owner's;
  she reviews it herself (`POST /me/attempts/:id/recover`, body
  `{acknowledgeUnknownOutcome: true}`): unlike the owner's recovery it never restarts
  the Gateway every agent shares, but aborts her run in her own session first, since a
  send that timed out may still run there, and only then marks it reviewed (409 while
  the Gateway does not take the abort, 503 while it is away). The owner never reviews
  her turns (404). A turn nobody can review any more (its user deleted, disabled or
  removed from the agent, or the owner's on what became a user's own agent) is settled
  by reconciliation the same way, so it never blocks runtime updates or the agent's
  settings.
- `GET|PATCH /me/agents/:id/settings` within her level
  (`server/features/users/user-agent-settings.js`): nothing at **Chat only** and on
  shared agents; name, picture (`avatar`, one emoji) and instructions at
  **Personalize** on her own agent; at **Extended** also the capabilities the owner
  released. A field beyond her level answers 403 `USER_LEVEL`, a locked one 400. Changes
  are audited with her id and the field names, never the values. Released capabilities
  are compiled in advance, so her switch needs no Gateway restart; a Gateway started
  before the release still needs one, which stays the owner's decision: her change
  answers 409 `USER_AGENT_RESTART_NEEDED` and is not saved.
- `GET /me/agents/:id/memory` and `/memory/:name` read the notes (the list pages like
  the owner's `/memory/files`, see [Dreaming](#dreaming)); deleting a note
  (`DELETE /me/agents/:id/memory/:name`) needs **Personalize** on her own agent.
- Reminders and routines (`/me/agents/:id/reminders|routines`) belong to the person
  whose chat created them (`server/features/assistants/reminder-audience.js`): a
  binding carries `userId`, delivers into her main chat and to her devices, and only
  she sees and changes it, from **Personalize** on. A routine's **May write** stays
  the owner's switch; her routes ignore `writes`, and her agent's routine tool
  refuses it (`ROUTINE_WRITES_OWNER_ONLY`). The agent's reminder and routine
  tools take the person from the chat of the calling turn, so concurrent turns of two
  users never mix them. The owner's settings of a shared agent list only his own;
  check-ins are off on shared agents and go to the user of her own agent.
- Approvals go to the person in whose chat they arose
  (`server/features/users/approval-audience.js`): `GET /me/approvals`,
  `POST /me/approvals/:id/decision`, audited with her id and `actor: "user"`, as is a
  decision from the buttons of her own bot (`channel: "telegram"`). The owner's inbox,
  push notices, action lists and decision route never show or decide them (404). A
  user agent's chat shows only its own approvals.
- The browser follows the turn that drives it (`BrowserLiveView.driver`): the tool
  guard reports the calling session, and a user watches and takes over her own agent's
  browser, or a shared agent's only while her turn drives it. The owner watches a shared
  agent's browser only while no user's turn drives it. A routine run drives it for the
  person whose routine it is; any other run of a user's own agent for her. A user's hold
  ends ten minutes (the hand-back lease) after her turn's last browser call, or once a
  takeover then in progress ends, and the browser is the owner's again. Open views
  close when it changes hands; the hand-back note goes into the chat whose turn drove the
  browser, or the driver's main chat once that chat is archived or deleted. She did
  not write that note: its turn is recorded as `{ kind: "browser-hand-back", userId }`
  (`queued-dispatch.js` `turnContext`; any note AgentPier queues into her chat keeps
  her id this way) and her chat shows it as an event line, as the owner's does. While
  she is still one of the agent's users (`memberLevel`, read live), the note's turn
  (`owner-runs.js` `userNoteTurn`) gets what her own turn gets, apart from what needs
  her own message:

  | Gate                                                                             | The note's turn in her chat                                                                                                                                                                                                                                |
  | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Browser (`BrowserLiveView.driver`)                                               | as her own turn: it follows her chat                                                                                                                                                                                                                       |
  | Project folders (`workspace-calls.js`)                                           | as her own turn, at the level the owner gave the agent                                                                                                                                                                                                     |
  | Workspace files: write, edit, apply_patch (`memory-write-policy.js` `turnWrite`) | as her own turn, apart from memory                                                                                                                                                                                                                         |
  | Memory: `MEMORY.md`, `memory/`, the memory flush                                 | refused; the chat notes "scheduled and automatic turns cannot change memory", and the agent reads "Only your user's own messages may change memory or this file." (`tool-guard.js` `writeRefusals.user`, the text of every refused write in a user's chat) |
  | Reminders and routines (`reminder-audience.js`)                                  | refused: none listed, created, changed or removed                                                                                                                                                                                                          |
  | Coding sessions, peer tasks, goals, Android devices                              | refused, as for her own turns (`owner-runs.js` `restrictedUserTurn`, `agent-device-origin.js`)                                                                                                                                                             |
  | Write guard after a Gateway start (`write-guard-wait.js`)                        | the turn waits for it like her own turn, in the owner's chat too                                                                                                                                                                                           |

  Text she adds to the waiting note makes it her own message.
  `tests/blackbox/user-browser-access.test.js` pins this. Under her
  opt-in the owner watches her own agent's browser, view-only (`VIEW_ONLY`, also for
  `select` and `follow`: he never moves the tab she sees and types into); a view he
  opened to drive a shared agent closes with 4000 once it becomes her own, and the page
  reconnects at once, view-only. His views close (1008) once she turns the opt-in off.

- Push devices belong to one person (`subscriptions.user_id`, data schema 2):
  `/me/notifications…` mirrors the owner's routes for her own devices. A notice with
  `audience: { kind: "user", userId }` reaches only her devices; system notices only the
  owner's. Presence, its report rate limit and quiet hours count per person.
- Her app follows her `me.*` live topics over `/api/live` (see
  [Live channel](architecture.md#live-channel)), which replaced `GET /me/events`:
  `me.agents` (her list; an agent works while any of her chats with it does),
  `me.chats:<agentId>` (her chat list with that agent, never another person's),
  `me.telegram:<agentId>` (her own agent's bot, for example once its pairing finished
  in Telegram), `me.approvals` (what `GET /me/approvals` lists, so one in a chat she
  left no longer counts), `me.reminders:<agentId>` and `me.account`. Each carries what
  its route answers her; they follow agents being switched on or off.
- At **Extended** she connects her own agent's Telegram bot to her main chat
  (`/me/agents/:id/telegram`, `PUT {token}`, `POST …/pair`, `DELETE`) in her agent's
  settings, under **Telegram**. The token is never returned; `connected` says whether
  one is stored, and `paired` that the bot is paired and delivering (a paused bot shows
  unpaired, so her app offers pairing again). After `DELETE`, a `PUT` with the same
  bot's token connects it again with its pairing and turns it back on; another bot's
  token replaces the disconnected one, unpaired, but only once the new bot is known to
  be free: a bot another channel or a bot for other people uses answers 409 and leaves
  her old bot and its pairing in place. Shared agents
  and lower levels answer 403 `USER_LEVEL`; Telegram for other
  people stays unavailable on user agents. When the owner lowers her below **Extended**,
  her bot is removed with its token and texts. Her bot's approval buttons decide her
  approvals. The owner's `GET /api/assistant-channels` shows her bot's Telegram chat and
  texts only under her opt-in, from its `since`. The owner's own bot on a shared agent
  delivers into his own chat there; he pairs, changes and removes it like any of his
  bots.

The owner's privacy guard (`server/http/owner-content-guard.js`,
`server/features/users/owner-privacy.js`) resolves every content route of
`owner-content-routes.js` to its conversation or agent. Without the user's opt-in
**Owner may read chats** (`PUT /api/users/:id/owner-may-read {enabled}`, audited) her
chats, and the memory, attachments and browser of her own agent, answer 404, and his
agent list (also the live `agent.list` topic) leaves her conversations out. With the opt-in her own
agent's memory, files and browser become readable in full, older entries included,
and he reads her chats from its `since` on, never earlier, in history, feed snapshots, the chat stream, her
queued message and chat file downloads; older history pages stay reachable until a
page reaches back past `since`. Only what lies after `since` counts: a chat, turn,
message or file stamped in the same millisecond may predate the switch and stays hers.
A message she queued, or one her Telegram bot held in
its inbox, counts from when she wrote it (the request's `writtenAt`), even once it goes
out after the opt-in; the reply its run writes stays hers too, in the history and as
streamed reply text. He never writes into her chat, decides her
approvals or re-pairs her bot, and her pending approvals never count in his agent
activity. The guard matches paths like Express does (trailing slashes, any letter case).
His agent list marks a user's own agent with `ownerReads`: without it his settings show
a notice instead of its notes and browser, with it they show read-only (notes, live
view); its reminders and routines stay hers to manage in her app.
Turning it off closes his open chat streams (1008); turning it on again after it was off
starts a new `since`, while switching it on while on keeps the first. The user
sees the state in `GET /api/me`; her live topic `me.account` pushes it when it changes, so
her open chats, her account page and her agent's browser view say so at once.

Deleting a user (`DELETE /api/users/:id {agents: "archive" | "keep"}`, 400
`USER_AGENTS_CHOICE` without a choice while she owns agents; 409
`USER_AGENTS_KEEP_PRIVATE` for `keep` without her opt-in, since a kept agent hands her
memory, `USER.md`, files and logged-in browser to the owner; 503 `USER_AGENTS_OFF` while
agents are switched off but their store exists, since only the running agents can
release her data) archives her own agents or
keeps them as the owner's (`userAccess: null`, settings unchanged), removes her from
shared agents, ends her reminders and routines, deletes her devices and sessions, and
archives her chats with their native sessions, cached messages, files, message
texts and the delivered results of her reminders and routines, clears what she wrote
into her ended reminders and routines (`definition`), and removes her own Telegram bot with its token and texts. Under her opt-in the
chats stay, marked `deletedUser`, readable from its `since`. No new turn enters an
archived or deleted user's chat, nor the chat of a user who left the agent. When the
owner moves a shared agent to other users (`PUT /api/user-agents/:id/access`), whoever
left it loses her reminders, routines and bot on it. Her reminders, routines and
check-ins are revoked at once and their native jobs removed; while the Gateway is away,
the next Gateway start removes them, so no job keeps running turns in her old chat.
One she created while her deletion ran is ended the same way once she is released. Her
chats' native sessions are deleted the same way: a chat whose session the Gateway could
not delete keeps `nativeDeletePending`, and the next Gateway start deletes it. Her
released chats are marked `userReleased`: reconciliation and history reads never read
their native session back into AgentPier, a runtime update's validation does not look
for it, and a successful native delete forgets her
cached messages, texts and files once more.
Disabling a user (`PATCH /api/users/:id {disabled: true}`) ends her sessions and,
like her deletion, her reminders, routines, check-ins and bots (disabled while agents
are off, they end when agents start, before any of them runs); her agents and chats
stay, and her chats take no new turns while she is disabled; her own agent schedules
no check-ins again for a disabled or deleted user. Enabling her again
restores her sign-in only.

### Several chats per agent

The web UI (`web/features/assistants/chats/`) shows them in a **Chats** sheet from the
chat's title, for the owner and in a user's app alike: New chat, the main chat first,
archived chats apart, Rename, Archive, Restore and Delete; an archived chat opens
read-only, a deleted chat's link leads to the main chat ([Chats](agents.md#chats)).

Every agent, the owner's and users' alike, holds several chats per person
(AGENTPIER-181; `server/features/assistants/agent-chats.js`). A chat is one AgentPier
conversation with its own native session from `sessions.create`, labelled
`AgentPier <agent id> chat <conversation id>` so labels stay unique. New chat never
uses OpenClaw's `/new` or `sessions.reset`: both keep the session key and start a fresh
history window (`tests/integration/assistant-multi-chat-contract.test.js`). Memory stays
one per agent.

- The person's **main chat** (`main: true`) is the first one, the one
  `POST …/conversation` opens. Reminders, routines, check-ins, Telegram pairing and lead
  routine reports deliver only there (`mainConversation`,
  `server/features/assistants/routine-targets.js`), and push notices of those results
  open it. A chat stored before several chats existed becomes its person's main chat on
  first read, without a new native session. The main chat cannot be archived or
  deleted (409 `CHAT_MAIN`).
- Lists: the owner's `GET /api/assistants/:id/chats` (`?archived=1` for the archived
  ones) and a user's `GET /api/me/agents/:id/chats` return `{id, title, main,
archivedAt, lastActivityAt, busy}` (the owner's also `userId`), the main chat first,
  then the most recently active. `POST` on the same path starts a chat (201); every
  level may start chats. A user lists only her own chats. The owner lists his own and,
  under a user's opt-in, her chats that were active since its `since`; a chat she
  started before it shows without its title. Activity is every turn and every run's
  end, also a reminder, routine or check-in delivered natively; a chat stored before
  AgentPier recorded activity counts as possibly active and shows. The agent list (`GET /api/assistants`
  and its event feed) holds her chats by the same rule (`OwnerPrivacy.view`).
- Titles: the first written turn (web or Telegram) names the chat, also a chat stored
  before titles existed, which takes its first message, not the turn just written, whitespace collapsed
  and cut at a word to 60 characters (`server/features/assistants/chat-titles.js`).
  AgentPier's browser hand-back note never names a chat: its turn is recorded as
  `browser-hand-back`, no written turn, and where it goes out as the person's turn
  (with text she added) only the added text counts.
  `PATCH /api/assistant-conversations/:id` and `PATCH /api/me/conversations/:id` with
  `{title}` set 1 to 80 characters without control or format characters (bidi
  overrides, zero-width spaces; emoji joiners stay), the ones an automatic title drops; `""` brings the
  automatic title back. Titles never reach the audit log. Typed into a chat, `/new`
  opens a new chat (201 `{created}`; a retry with the same `clientRequestId` returns the
  same chat, also while the first is still opening it and after a restart: the chat
  stores the request as `openedBy`) and `/name <title>` renames it (200 `{chat}`); nothing reaches the Gateway.
  `/reset` and `/new` with text answer 400 `CHAT_COMMAND`. Queued while the agent works,
  `/new` and `/name` answer 400 `CHAT_COMMAND_QUEUED`, `/reset` and `/new` with text 400
  `CHAT_COMMAND`, and queued text is always sent as
  a turn, never run as a command. A rename made while a first message is being admitted
  keeps its set title. Telegram turns are passed on as before.
- Generated titles (`server/features/assistants/generated-titles.js`): once the attempt
  of a chat's first written turn (owner, user or Telegram, not a forwarded message)
  completes with a reply, AgentPier asks the agent's own model for a title of 3 to 6
  words in the message's language from the message and the reply's start, each cut to
  2,000 characters. Routine, reminder, check-in and team turns never ask; neither does
  a first turn that failed or ended without a reply. The request is the product
  plugin's admin-only Gateway method `agentpier.chatTitle`
  (`server/features/assistants/team-plugin/chat-title.js`): OpenClaw's
  `api.runtime.llm.complete` in `isolated-agent-runtime` mode with the agent's id, so
  the agent's own model and login run one system and one user message with no tools,
  no session, transcript, memory or workspace, 30 seconds at most, thinking off where
  the model allows it. It is no turn: nothing reaches the ledger, the chat, its run
  steps, its native session, the write guard or the team logic. The compiler sets
  `plugins.entries.agentpier-teams.llm.allowAgentIdOverride`, which OpenClaw requires
  for a completion on another than its default agent; without the product plugin the
  method is missing and the chat keeps its first-message title. The answer is
  untrusted: its first line after any lead-in ("Here is a title:") without reasoning, markdown, a "Title:" label, quotes,
  trailing punctuation and the characters a set title refuses, and is dropped when
  nothing readable is left or it exceeds 80 characters or 12 words. It is stored as
  `titleSource: "generated"` (and `generatedTitle`) only while the chat still carries
  the automatic title it had when AgentPier asked; a rename in the meantime wins. A
  failure, timeout or unusable answer keeps the first-message title and logs only the
  chat id and an error code (OpenClaw's own, such as `LLM_COMPLETION_TIMEOUT`, which
  the plugin answers as the whole message of an `UNAVAILABLE` error and
  `runtimes/openclaw/gateway-client.js` keeps as `remoteCode`). Each chat is decided once: when its first
  written turn's run completes, AgentPier records `titleTried`, whether it asked or the
  turn had no reply or was forwarded; a failure is not retried on later turns, and
  later turns read nothing more. Chats named before this feature keep their titles.
  `""` brings back the generated title, else the first-message one. The plugin drops
  `<think>` reasoning from the model's text before it cuts the answer to 400
  characters. The change reaches open lists as a `conversation` event; owner privacy hides a generated
  title exactly like any other.
- Memory review after a model switch (`server/features/assistants/memory-review.js`):
  when a switch starts fresh chats, each agent of the switch whose memory is on and on
  which the owner decides (not a user's own agent or a member of one; the switched
  agent and each temporary member that follows it) has its memory read by its
  new model, in the background after the save. The input is `MEMORY.md`, `USER.md` and
  the agent's notes under `memory/` (not `memory/lead/`, `DREAMS.md` or
  `memory/.dreams/`), each as `=== <file>` and its text with every entry led by an id
  (`[M1]` for `MEMORY.md`, `[U1]` for `USER.md`, `[N2.3]` for the third entry of the
  second note; an entry is a list item or a line in Markdown, a `§`-block on Hermes),
  at most 60,000 characters
  with the notes newest first; what does not fit stays out and the result says
  `truncated`. The request is the product plugin's admin-only Gateway method
  `agentpier.memoryReview` (`team-plugin/memory-review.js`), an `isolated-agent-runtime`
  completion like the title's: the agent's own model and login, the review task
  (`memory-review-prompt.js`) as the system prompt, the memory as the only message, no
  tools, session or chat history, 4,000 output tokens, 120 seconds at most. The answer
  names entries by id only, each with its kind (`model-limit`, `owner-rule`, `fact`)
  and a recommendation (`archive`, `keep`): quoting entry text, models in the spike
  cut long entries short or changed their quotation marks. `memory-review-answer.js`
  resolves each id to its file and the file's exact entry text, drops unknown or
  repeated ids and unknown kinds, and asks once more when the answer holds no readable
  JSON array. Nothing is written and no entry text is logged. A lead's
  `agentpier_team_member_update` that moves a member with memory into a fresh chat
  answers `memoryReview: "waits_for_owner"`.
- Memory archive (`server/features/assistants/memory-archive.js`): `archiveEntries`
  moves entries the owner chose (`[{ file, entry }]` from the review) out of
  `MEMORY.md`, `USER.md` or an editable note under `memory/` into AgentPier's
  `assistant_memory_archive` table (private in backups, removed with the agent),
  verbatim with file, time, the switch's models and the review id. Per file it reads
  with the hash, removes each matching entry with its own line break (a Hermes block
  with one separator, identical copies together as one row; headings and everything
  else stay byte for byte), commits the archive rows, then writes against the hash. A
  refused write (409, 400) deletes those rows again; after any other failure, which may
  follow an applied write, the file is read again and the rows go only if it still
  holds every entry. An entry that is no longer in the file or whose file changed (409)
  comes back in `changed`. Nothing calls it without the owner.
  `GET /assistants/:id/memory/archive` lists
  `{ entries: [{ id, file, text, archivedAt, switch }] }`;
  `POST /assistants/:id/memory/archive/:entryId/restore` appends the entry to its
  file (`- ` list item, a `§` block on Hermes within Hermes's limit, 409
  `memoryTooLarge` otherwise; 409 when a note is gone) and answers
  `{ restored: true, file }`. Both are owner-only agent content; the activity log records
  `assistant.memory-archived` and `assistant.memory-restored` with `count` and
  `files` only.
- Model switch (`model-switch.js`, `deferred-swaps.js`, `chat-successor.js`,
  `model-hints.js`): saving an agent with another model plans the switch with
  `planSwitch(service, before, after, { freshChats, followLead })`. It names the agents
  (the saved one and each temporary member that follows its model, `ownModel` unset,
  whose effective model changes), whether chats start fresh and both models. `freshChats`
  comes from the owner's `PATCH /api/assistants/:id` (boolean, anything else is
  `invalid`); by default `familyChanged` decides. `GET /api/assistants/:id/model-switch
?connectionId&modelId` answers `{ familyChanged, freshChatsDefault }` for the
  Identity form (`model-switch-preview.js`). The model family (`model-family.js`) is
  the maker: `openai` for ChatGPT accounts, the model ID prefix on OpenRouter, the
  prefix on an endpoint only for a known maker, otherwise `unknown:<connectionId>`.
  `swapNow` replaces, under admission, each chat of each agent that is free
  (`chatFree`: no turn under way, no queued message, no waiting approval, no running
  summary; team requests and owed follow-ups do not hold it) through `freshMainChat`
  for every person's main chat or `freshMemberChat` for a member's chat, with the
  reason `model-switched` and both model names; the archived chat records the new one
  as `successorId`. A chat that is not free, or whose swap failed before it committed,
  goes into `DeferredSwaps` (table `assistant_deferred_swaps`, private in backups),
  as does every chat of a save through a Gateway restart or a lead's member edit when
  admission refuses (`swapNow(…, { admit: true })`),
  which the service's poll swaps once it is free; it is dropped when the chat, the
  agent or the member is gone or reassigned, and given up after 24 hours (a failed swap
  retries after one minute). Nothing is cancelled, no member ends. After the swaps
  Telegram channels move (`moveChannels`), deliveries resync and the memory review
  starts (above). The save answers the profile with `freshChats: { chats, deferred }`
  when chats start fresh. Non-main chats are never swapped.
- Late results: `sendTurn` and the team follow-ups (member results, lead-request
  answers, SSH, SFTP and mail follow-ups, coding hand-overs) resolve the
  `successorId` line (`redirectedTo`, `followUpChat`, at most 20 hops, cycle-checked)
  and deliver to the newest live chat; a delivery already accepted in a chat of the
  line is adopted there and not sent again. The fresh chat gets the quiet note
  `redirected` ("This result was started in the previous chat."), once per delivery;
  a person's own message (owner, user or Telegram, not a goal turn) is redirected
  without it.
  Chats archived by the owner, by Restart main chat or by deletion have no successor.
- Model hint dismissals: an older chat (not a main chat) records the model family its
  turns run on (`family`), and a family switch stamps the earlier family on the
  switched agents' unarchived non-main chats that have none yet (`swapNow`); when it differs from the agent's current family the
  conversation history carries `modelHint: true` for its person (owner privacy hides
  it from the owner for a user's chat like `longChat`). `POST
/api/assistant-conversations/:id/model-hint-dismissal` (owner) and `POST
/api/me/conversations/:id/model-hint-dismissal` (user, her own chats) store the pair
  of families per chat and person in `assistant_model_hint_dismissals` (private in
  backups; a deleted chat forgets it) and answer `{ dismissed: true }`, or
  `{ dismissed: false }` without a differing family. A closed chat is refused as on the
  other chat routes. The hint returns only for another pair of families.

- Archive and restore: `POST …/conversations/:id/archive|restore` (owner under
  `/api/assistant-conversations`, user under `/api/me/conversations`). An archived chat
  leaves the list, stays readable, and refuses turns, queued messages, uploads and
  renames with 409 `CHAT_ARCHIVED` until it is restored. Archive state lives in AgentPier
  only: every `sessions.create` session is an OpenClaw dashboard session, which
  OpenClaw's maintenance would archive after 7 idle days, and a natively archived
  session takes no turn and no routine, reminder or check-in commit, so the compiled
  configuration sets `session.maintenance.archiveDashboardAfter: false`.
- Native archiving (AGENTPIER-183, `server/features/assistants/runtimes/openclaw/native-chat-archive.js`):
  OpenClaw still archives a session idle for `pruneAfter` (30 days by default, reason
  `age-retention`) or beyond `maxEntries` (`active-session-cap`), main chats included,
  and SQLite recovery can archive one (`restart-recovery`). Neither switch can be
  limited to dashboard sessions, and turning `pruneAfter` off would also keep stale
  cron, hook and heartbeat rows. A pinned session is exempt from all automatic
  maintenance, so reconciliation pins every chat, AgentPier-archived ones included,
  once per Gateway connection (`sessions.describe`, then `sessions.patch {pinned:
true}`), and reopens one OpenClaw archived anyway in the same call (`{archived: false, pinned: true,
expectedSessionId}`): the session keeps its key, id and transcript. A keep that fails
  (a Gateway error, or a concurrent reset that changed the session id) waits before it
  goes again: one minute, doubling with each further failure up to 30 minutes, also
  for full passes, so a session the Gateway does not answer for never costs every
  pass (the 2-second poll included) a whole call timeout. Right after a Gateway start,
  OpenClaw still prepares large agents' sessions, and `sessions.describe` answers
  `UNAVAILABLE` or times out; once the agents' admission ends, every failed keep is due
  at once, and the first failure on a connection is not logged. A further failure is
  logged once per connection (`Agent chat … could not be kept open natively (CODE);
retrying in N min.`), and a new connection starts over
  (`tests/integration/native-chat-keep-open.test.js`). A turn the Gateway refuses with
  `INVALID_REQUEST` because its session is archived (web, Telegram, queued) reopens
  the session the same way and is sent once more with the same idempotency key, also
  when a reconcile pass reopened it meanwhile (the refusal reads `Session "<key>" is
archived.`); the refusal comes before any run starts, and other refusals are not
  sent again. A pinned session
  deletes like any other. AgentPier's own archive never archives natively: an
  AgentPier-archived chat stays read-only and unsubscribed, but its session is pinned
  (and reopened) so OpenClaw's entry cap and disk budget cannot archive or delete it
  and its transcript. Deleted chats and released users'
  chats are never reconciled, so they are not reopened
  (`tests/integration/assistant-multi-chat-contract.test.js`).
- Reconciliation reads no archived chat unless work still reports into them, so
  they cost only the one keep per connection. A full pass (at readiness, after maintenance, on a cancel)
  subscribes and reads every other chat; the 2-second poll and a run's end read only the chats that need it: with work
  underway, a live feed, a run that just ended there, a session failure due for its
  retry or no subscription yet on this connection (`chat-reconcile.js`), so a pass
  costs what is underway, not the number of chats.
- Delete: `DELETE …/conversations/:id {confirm: true}` (400 `CHAT_CONFIRM` without it)
  marks the chat deleted, so every route answers 404, closes its open views, forgets
  its cached messages, request texts, files, shared files, routine results, memory notes
  and queued message, and answers. Right after, outside the agents' admission and one
  delete at a time, it deletes the native session with `deleteTranscript: true` and
  what OpenClaw keeps of it (`server/features/assistants/chat-removal.js`), so a slow
  or unresponsive Gateway never holds the confirmation or other agent actions: the
  `<session id>.jsonl.deleted.*` archive files in `state/agents/<agent>/sessions/`,
  the compressed archive copies in the agent's database (`session_transcript_archives`
  in `state/agents/<agent>/agent/openclaw-agent.sqlite`) and the session's Goal
  receipts there (`session_goal_operations`, which quote a Goal's text). OpenClaw
  2026.10.3 and 2026.10.7 remove archive rows only under their disk budget or an age
  rule and offer no call for one session, so AgentPier deletes exactly the rows of the
  chat's session key or session id beside the running Gateway (`transcript-archives.js`):
  one short write transaction with `secure_delete`, a 250 ms lock wait, no checkpoint of
  its own (`wal_autocheckpoint = 0`), and a connection that never creates a database.
  The archive table and its columns are checked first; a missing table or other columns
  fail the purge (`ARCHIVE_SCHEMA`) rather than report success. A failed purge (locked,
  unsafe or drifted database) is logged with its code and SQLite's error code only, and
  the chat keeps `nativeDeletePending`. A Gateway that is away, or a purge that failed,
  is retried at the next Gateway start. The session id that names the archive is
  recorded on the chat (`nativeSessionId`) before the delete, and the mark stays until
  the archives are gone, so a retry after a lost delete answer or a restart still
  removes them; a chat without a recorded id is purged by its session key, since
  2026.10.7 answers `sessions.delete` for a deleted session with `deleted: false` and
  `sessions.describe` with `session: null`. Chats deleted, and users' chats released,
  before this purge existed are marked `nativeDeletePending` once
  (`assistant_migrations` marker `transcript-archive-purge`), so the next start purges
  their archives too. `tests/integration/assistant-chat-deletion-contract.test.js`
  proves on 2026.10.7 that afterwards no file, row or decoded archive below
  `assistants/` names the chat's text, for short chats (also one reset with
  `sessions.reset`, which keeps the earlier window in the session and writes no
  reset archive), an empty chat and a chat deleted before the purge; chats with Goals
  and OpenClaw's cold storage are not covered by it. Cold storage
  (`session.maintenance.coldStorage`) moves transcripts inactive for `afterDays` into
  `.jsonl.zst` files beside SQLite, which this purge does not know; it was off by
  default up to 2026.11.6 and is on (30 days) since 2026.11.13, so AgentPier compiles
  `coldStorage: { enabled: false }` on every start, before the Gateway runs
  (`runtime-config.js`). Free pages of the agent's database and
  its WAL may still hold bytes of rows OpenClaw deleted, and old pages of the archive
  just removed, until SQLite overwrites them; backups made before the deletion keep
  what they held. Audited as `assistant.updated` with `details.kind:
"chat-deleted"`, never the title. The record keeps no title or last activity
  (cleared under `secure_delete`). A deleted user's chats go the same way. Whatever
  of a deleted chat a failed file removal left behind never serves to the owner. Its
  approvals stay its person's (`approval-audience.js`) and never list for the owner.
  Once the session and its archives are gone, dreaming's copies of the chat are
  forgotten with `openclaw memory forget` ([Dreaming](#dreaming)).
- Archive and delete answer 409 `CHAT_BUSY` while a turn runs, a message waits or an
  approval waits in the chat, while an action still owes it a follow-up turn (an
  allowed SSH command whose call already returned, a team member's coding run, an
  unsaved project-knowledge write), and while a team or lead request started from it
  still has to report into it (members working, a result not yet sent). A team member
  agent's chat belongs to its team and is never archived or deleted (400), like no
  further chat is created for it. Only the chat's own person changes it: another user and
  the owner, even under her opt-in, get 404 for a user's chat.
- Archiving or deleting a chat sends its live viewers `end` (the WebSocket closes with
  1001); an archived chat may be opened again read-only.

## Agent shell access (2026-10-12)

Agents can run command-line programs on the host through OpenClaw's `exec` and
`process` tools (AGENTPIER-25). The facts behind this section are recorded in the
[shell qualification](assistant-shell-qualification.md).

### Levels

Each personal agent and each permanent team member has a shell level in its
settings (**Shell access**). New agents start with **Off**.

| Level            | Compiled for the agent                                 | Behavior                                                                                                                                            |
| ---------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off              | no `exec` or `process` in the agent's `tools.allow`    | The agent is offered no shell tool at all.                                                                                                          |
| With approval    | `tools.exec: { mode: "ask", strictInlineEval: true }`  | Every command not on the agent's allowlist waits for the owner.                                                                                     |
| Automatic review | `tools.exec: { mode: "auto", strictInlineEval: true }` | The agent's model reviews every command not on the allowlist: it runs it once, refuses it or hands it to the owner. A failed review asks the owner. |
| Full access      | `tools.exec: { mode: "full" }`                         | Every command runs at once, without asking.                                                                                                         |

Every shell level also carries `pathPrepend` (see below). The levels are ordered:
Off, With approval, Automatic review, Full access. While any eligible agent
has shell, the global `tools.allow` includes `exec` and `process`; the global
`tools.exec.mode` stays `deny`, and an agent without shell keeps both tools out of
its own `tools.allow`, because a global `deny` alone still offers the tool.

- **Agents of restricted users never have a shell level.** See
  [Agents of restricted users](#agents-of-restricted-users). The compiler treats any
  stored level as Off, and the agent update refuses any other level with 409
  `USER_AGENT_LOCKED`.
- **Temporary (task-bound) team members have no shell level of their own.** The
  agent update refuses any level other than Off with 400, the compiler ignores a
  stored level, and the allowlist routes refuse them. They get at most their lead's
  level only when granted while the lead's **Team members may use shell and SSH** is on (see
  [Team member grants](#team-member-grants-2026-10-17)). Archived agents
  have none.
- **Confirmation.** Raising the level needs the owner's confirmation of the
  warning (`confirmShell`); raising it to Automatic review needs a second one
  (`confirmReview`: a model decides instead of the owner), raising it to Full access
  its own (`confirmFull`). Without them the update (and the creation of an agent at
  such a level) answers `409 ASSISTANT_SHELL_CONFIRMATION_REQUIRED` naming the missing
  confirmations, and nothing is stored. Lowering never asks.
- **Automatic review** is OpenClaw's exec mode `auto`
  ([shell qualification (i)](assistant-shell-qualification.md#i-exec-mode-auto-the-model-review)).
  The reviewer is OpenClaw's default: the agent's own model and model connection,
  one tool-less call per reviewed command, 30 seconds per stage; AgentPier
  configures no `tools.exec.reviewer`. Only a runtime whose trait
  `approvals.shellLevels` names `review` offers the level; elsewhere the update
  answers 400 `shellLevelUnsupported` and the settings name the reason. Wherever a
  rule depends on the level, Automatic review counts as an asking level like With
  approval: a hook's run gets the 30-minute budget, a hook's cards offer no **Always
  allow**, and an email attachment or shared file from outside the workspace still
  needs Full access. A hook saved at a level above the agent's current one runs at
  the agent's level; one saved below it runs without shell. A temporary member
  runs at the lower of its grant and its lead's level. The agent's instructions
  explain the reviewer's refusal (`Exec denied by auto-review`) and tell it not to
  work around one.
- **New agents.** An agent of the owner's created without a level starts **With
  approval** (AGENTPIER-276): every command still asks them, so it needs no
  confirmation; the creation is audited as a level change from Off. The wizard
  always sends the level its profile shows. An agent of users starts Off.
- **Live changes.** Every level change applies to the running Gateway with
  `config.patch`, without a restart. Lowering applies even while a turn of the agent
  runs; a settings form that also sends its unchanged fields counts as a lowering
  only. Switching to Off first denies the agent's requests still awaiting the
  owner (their actions end with diagnostic `SHELL_OFF`; a deny the Gateway could
  not receive is sent again at the next ready), then aborts the agent's running
  turns, which ends a command running in the foreground, and then ends the agent's
  background commands (`background: true`, a `process` session), which an abort
  leaves running. For that AgentPier uses OpenClaw's own process list
  (`runtimes/openclaw/background-stop.js`): `sessions.list` for the agent names
  every session that still runs a command (`backgroundProcessCount`),
  `sessions.processes.list` its commands and `sessions.processes.stop` ends each
  one, also one a restarted Gateway adopted. The agent's team members whose level
  is Off as well (a temporary member follows its lead) are covered too. An archived agent is at Off as well, so
  archiving an agent ends its background commands the same way. What could not be
  ended is tried again with backoff (six times), and at every ready AgentPier checks
  every agent at Off on the shared host again, so a level switched while the Gateway
  was stopped, or before AgentPier itself restarted, still ends the commands.
  Since 2026.11.13 a reset of the chat's session (`sessions.reset`, `/new`,
  `/reset`) or its deletion stops the session's background commands
  (openclaw#208578; since 2026.12.18 the durable ones too), and the team plugin
  forgets them in its record of background commands at `session_end` (reasons
  `reset`, `new` and `deleted`), so they no longer hold a work goal's nudge.
  Deleting an agent ends its commands as well: OpenClaw's `agents.delete` drains
  them before it answers.
  If a lowering cannot be
  applied, AgentPier tries once more, then aborts the agent's running turns and
  denies its pending requests, so nothing keeps running at the higher level; the
  level stays pending (shown in the settings) and is retried with backoff and at
  every ready. A stopped Gateway compiles the stored level at its next start.
- <a id="no-durable-commands"></a>**Background commands are durable.** Since
  OpenClaw 2026.12.18 an `exec` call with `background: true` and no `pty` runs
  as a durable process wherever the host can run one: a systemd user unit
  (`openclaw-proc-<hash>.service`) on Linux with systemd 250 or newer and a user
  session (`XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS`, which AgentPier
  passes to the Gateway), a launchd job (`ai.openclaw.durable-proc.<hash>`) on
  macOS when the Gateway runs in an Aqua login session. A usual installation is
  such a host: AgentPier runs as a systemd user service or as a LaunchAgent of the
  logged-in user. The opt-in `durable` parameter of 2026.11.10 is gone, and no
  setting switches the behaviour off. AgentPier follows upstream (owner decision,
  2026-12-23): it neither patches this out nor refuses `background: true`, and the
  tool guard that refused `durable` up to 2026.11.13 is removed.

  **What the owner must know:** such a command keeps running under the owner's user
  account when the Gateway stops or restarts, and therefore when AgentPier is
  stopped, restarted or updated. The next Gateway adopts it, and its chat gets the
  result when it exits. It ends when it exits or reaches the timeout of its call,
  when its chat is reset or deleted, when its agent's shell level is switched to
  Off, when the agent is archived or deleted, or when the routine or check-in whose run
  started it is deleted. While the agent service or
  AgentPier is stopped, nothing of AgentPier ends it; a level switched to Off in
  that time takes effect on the command at the next start of the agent service.
  AgentPier never looks for the units or jobs themselves: their names are hashes
  that OpenClaw keeps, and another OpenClaw installation of the same user has units
  of the same form.

  Since 2026.12.22 OpenClaw ends the commands of an automation's runs when a job with
  sessions of its own (`isolated`, `current`) is removed. AgentPier keeps that for a
  routine or check-in somebody deletes. A hook event, however, is one job that
  AgentPier removes as soon as the event is settled, which ended every command the run
  had left in the background. `agent-hook-runs.js` therefore removes it with
  `keepCommands`: the adapter (`openclaw-routines.js`) first binds the job to a named
  session it never runs in, and removing such a job ends nothing. The command's
  completion still reaches the hook's run (`assistant-hook-contract.test.js`).

  A stop is confirmed by OpenClaw's process list, not by the stop's answer:
  `sessions.processes.stop` answers at once, the command ends some tens of
  milliseconds later, and its row says `killed` only when OpenClaw has read the
  end back from the supervisor (at once on systemd; on launchd, which it polls
  every 250 ms, about a third of a second after the stop). `background-stop.js`
  therefore polls the list until no row of the session is `running`, and a
  command that is still listed after five seconds is retried with the level's
  backoff.

  Where the host cannot run a durable process (a container without systemd, a
  service without a user session, a macOS session that `launchctl managername`
  does not call Aqua), the Gateway owns the command as before: a Gateway stop or
  restart ends it, and the next start reports it to its chat as a lost command (see
  [Interrupted turns after a restart](#interrupted-turns-after-a-restart)). The
  same holds on every host for a command that only moved to the background after
  its `yieldMs`, and for one with a pty.

  After a restart the team plugin's record of background commands, which lives in
  the Gateway process, does not know an adopted command. The sessions port's
  `backgroundRunning` therefore also reads OpenClaw's own process list, so a work
  goal's nudge still waits for it.
  `assistant-shell-abort-contract.test.js` pins both kinds of host on the pinned
  runtime (systemd units on the Linux runners, launchd jobs on the macOS runners),
  `assistant-shell-changes-contract.test.js` the level Off and
  `assistant-shell-compiled-contract.test.js` the restart, the adopted command and
  the check at the ready (see the
  [shell qualification](assistant-shell-qualification.md#h-aborting-turns-and-background-commands)).

**Warning shown before shell is turned on:** with shell access the agent works as
the owner's user account, with the owner's logins, files and keys, and it can read
AgentPier's own data. The team write guard does not cover shell commands. There is
no sandbox (see [ADR 0002](adr/0002-managed-openclaw-assistants.md)). With Off, the
settings explain that skills and tools needing command-line programs (gh, git, mail
programs) do not work.

### Environment of shell commands

Commands run as the owner: **with the owner's real `HOME` and login `PATH`, while
the Gateway itself keeps its private `HOME`, state and configuration.**

- OpenClaw has no exec environment setting and refuses a per-call `HOME`, so every
  Gateway start points its `SHELL` to a wrapper,
  `<data>/assistants/exec-shell/sh` (mode 0500 in a private folder), that exports
  the owner's `HOME` (shell-quoted) and hands over to `/bin/sh`. The wrapper is
  Gateway-wide; only agents with shell are offered `exec`.
- The owner's `HOME` comes from the user database (`os.userInfo().homedir`), not
  from `$HOME`. The `PATH` is computed without starting a login shell (which would
  run the owner's profile scripts): the AgentPier service's own `PATH` plus the
  package manager directories that exist (`/opt/homebrew/bin`, `/usr/local/bin`,
  `/home/linuxbrew/.linuxbrew/bin`). It reaches the agents with shell as
  `tools.exec.pathPrepend`, so the approval analysis resolves the same programs
  that run. A tool found only on the owner's interactive `PATH` (nvm,
  `~/.local/bin`) must be called by its absolute path or added to the service's
  `PATH`.
- Behind these directories OpenClaw adds the `PATH` of a system login shell
  (`/bin/sh -l` with the Gateway's private `HOME`, so `/etc/profile` and on macOS
  `path_helper`, never the owner's profile) and the Gateway's own `PATH`. Programs
  installed system-wide (`/usr/bin`, and the Homebrew directories) are therefore
  found even without the owner `PATH`.
- The Gateway process itself gets the same directories in its own `PATH`, behind
  the runtime's Node and ahead of `/usr/bin:/bin`. OpenClaw checks the programs a
  skill requires on the Gateway's `PATH`, so without them Homebrew tools such as
  `gh` or `himalaya` would count as missing and their skills would not load. This
  grants nothing beyond what exec already receives (the owner's directories come
  before `/usr/bin:/bin`, so a user-writable one such as `~/bin` can shadow system
  tools for the Gateway process as it already can for exec); the directories are computed
  at every Gateway start, so an AgentPier update applies it without manual steps.
- If the owner account cannot be resolved, the Gateway starts without the wrapper
  and logs a diagnostic; commands then run with the private `HOME`, and the
  Gateway's `PATH` is only the runtime's Node, `/usr/bin` and `/bin`.
- The Gateway token is only in `gateway.auth.token`; `OPENCLAW_GATEWAY_TOKEN` is
  not in the Gateway's environment, so no command sees it.

### Approvals in the web and on Telegram

Under With approval, and under Automatic review for every command the review hands
to the owner, each request (`exec.approval.requested`, received by the
supervisor's own client with the `exec-approvals` cap) becomes an agent action
awaiting the owner, attributed through the request's agent and session to the
agent and conversation. A request AgentPier cannot attribute (unknown agent or
session, or shell Off) is denied at once. The action shows the command, folder,
agent, expiry (30 minutes) and OpenClaw's notes, with **Allow once**, **Always
allow** and **Deny**.

- The card appears in the agent chat, a permanent team member's own chat included,
  and under the agent's **Overview › Actions and coding tasks**. When the member's turn was delegated by its
  lead (a lead's question or task, or a team assignment), the action also records
  `leadAssistantId`: the lead's chat lists the same action and counts it in its
  approval strip, so the owner can decide from either chat; the decision ends it in
  both. A direct chat with the member asks only there. The lead agent's own
  `actions` tool does not list it. A turn that came from Telegram also gets the
  three buttons in that private chat, for the owner only; the existing stale and
  private-chat rules apply. So does a member's turn for a lead's request or a team
  assignment whose lead turn the owner sent from Telegram (not forwarded): the
  member's turn context carries that chat (`telegram`, `ownerTelegram` in
  `team-coding.js`), and the approval is offered there and in the web (owner
  decision). Each decision goes to the Gateway exactly once and is
  audited (`assistant.answered`, with the allowlist outcome).
- A run AgentPier did not start has no turn context: OpenClaw's own follow-up run in
  a session (for example after a background command finished). Its request asks in
  the paired Telegram chat too when the conversation's latest request came from that
  chat (turn context `telegram`), and only while that chat is still the owner's
  paired, enabled chat writing into this conversation with the same ids
  (`follow-up-target.js`, the same target a hook's run uses). Otherwise it asks only
  in the web.
- The reply of such a run goes to that chat too (`telegram-follow-ups.js`). Its
  lifecycle end (a Gateway `agent` event of the chat's subscribed session) records
  the run once, durably by run id (`channel_follow_ups`), when no attempt has that
  run id and the same target applies. Before anything is sent, the session's
  transcript (`sessions.get`) must show the run as an exec completion: the entry right
  before its first record is a user entry with the exec provenance. Check-ins,
  routines and hooks (their own sessions and delivery), memory flushes and every
  AgentPier turn (an attempt, delivered as that turn's reply) never qualify. The
  run's last assistant text (read whole, waited for up to 60 seconds) becomes one
  outbox notice `follow-up-reply:<runId>`, formatted, split and retried like every
  notice and sent after the replies of Telegram inputs that were still under way
  when the run ended. Silent replies (`NO_REPLY`, `HEARTBEAT_OK`) and runs without
  text are dropped, as is a run whose chat was paired anew or switched off
  meanwhile. Only live end events count: nothing is read back from older history,
  and a run that ended while AgentPier was not connected stays in the web chat.
  `assistant-telegram-follow-ups-contract.test.js`
  (`AGENTPIER_SHELL_CONTRACT_RUNTIME`) pins these assumptions against the pinned
  runtime.
- Telegram delivery of the turn (`telegram-delivery.js`): an approval the run waited
  for (exec, and SSH or SFTP until their hold ends) does not replace the reply. Once
  the owner decided every such card and the run completed, its answer goes to
  Telegram after the cards, and the input records the cards' and the reply's message
  ids. Proposals the turn ends with (teams, coding runs and the like) and approvals
  still waiting when the run ended stay the turn's reply, as before. A run that
  completes without text after granted approvals waits the usual grace for it; then
  the cards stand in for the reply.
- While a turn waits for an approval, the chat header says **Awaiting approval**, as
  the sidebar does, instead of the turn's accepted or running state.
- Allow once runs the command once; Deny never runs it.
- Events missed while disconnected are reconciled at every ready against
  `exec.approval.list` and `approval.history`. A Gateway restart cancels pending
  requests; their actions end as cancelled, never stay waiting, and a late
  decision answers 409. The command does not run.
- OpenClaw can refuse an answer to a request that still waits. It checks the
  caller's access again as it commits the answer and refuses the commit when a
  session changed since the answer arrived (another run ending is enough). The
  refusal reads like a request it no longer has: `INVALID_REQUEST`, "unknown or
  expired approval id", `details.reason: "APPROVAL_NOT_FOUND"`. Nothing is committed
  and the request stays in `exec.approval.list`. The approvals port
  (`openclaw-approvals.js`) therefore sends a refused answer again while the list
  still names the request, at most four times. A request the list no longer names
  is gone, and the decision answers 409 as before.
- OpenClaw's exec tool can stop waiting for an approval the Gateway still lists
  (`approval-request-failed`, for example when its wait call fails while the
  Gateway adopts a new configuration); an allow sent afterwards is accepted but runs
  nothing. AgentPier follows the end of the tool's wait (the agent lifecycle phase
  `approval-resolved`) and the tool's report of a failed request
  (`exec-waiters.js`): a request still listed, or reported failed, ends its action
  as failed with `result.reason: "request-failed"`, AgentPier denies the leftover
  request on the Gateway, and the owner is told in the action history and in
  Telegram that the command did not run and to ask the agent again. A late
  decision answers 409. An allow already sent when the failure report arrives is
  recorded as failed too, never as completed.

### Always allow

- **Offered by OpenClaw** (programs in system directories, such as `/usr/bin/git`):
  OpenClaw adds an entry bound to the exact arguments and folder, plus a command
  companion. The same command then runs without asking; other arguments ask again.
- **AgentPier's fallback (owner decision).** OpenClaw withholds Always allow for
  programs in folders the owner can write to (Homebrew, `~/.local/bin`, npm global
  bins). AgentPier still offers it: it writes one program-path entry per program
  of the command, each allowing that program **with any arguments** (a pipeline
  gets one entry per program), then resolves the request with allow-once. The
  entries go first because OpenClaw 2026.11.13 denies an approved run whose policy
  read meets an approvals write still in flight ("Exec approval policy is
  unavailable or changing before execution"); added entries keep the approval's
  policy snapshot current. When the answer does not end allowed (the request
  expired or was cancelled meanwhile, or an unclear reply turns out not to have
  allowed it), AgentPier removes the entries it added. The plan
  is computed when the request arrives, shown on the card before the owner
  confirms, and written unchanged. The card warns that programs whose arguments can
  run other commands (git hooks, aliases) are covered too, and names the
  owner-writable programs: if one is replaced, the new version runs without asking.
- **Never a program entry, but the exact command is remembered** (AGENTPIER-276):
  interpreters, shells, launchers and wrappers, package managers and build drivers
  (a superset of OpenClaw's own lists, checked against the installed runtime by a
  contract); inline scripts; commands with substitutions, subshells, control
  structures, background jobs, environment assignments or variables; programs that
  cannot be resolved to a real path. Always allow resolves such a request with
  allow-once and AgentPier remembers exactly that command for the agent, by the
  SHA-256 of its full text (`exec-remembered.js`, table `assistant_exec_commands`;
  the request carries the hash as `payload.commandHash`). When the identical command
  is requested again, AgentPier answers allow-once itself without a card (the action
  ends `completed` with `result.by: "remembered"`); any other command, also the same
  program with other arguments or other whitespace, asks as before. A hook's
  once-only card, a task member and a command AgentPier had to shorten (over 32,768
  characters, no hash) are never remembered. Until 2.12 such an Always allow was
  silently a single allow-once. OpenClaw itself always denies commands with
  redirections (`>` or `<`) for owner-writable programs, with or without an entry.
- **"Unresolved" is expected, not an error.** AgentPier computes the plan when the
  request arrives, from its own view of the file system: it resolves each program
  through the agent's `pathPrepend` and the system directories and compares the
  first one with OpenClaw's `resolvedPath`. When they differ (for example when a
  tool exists in two `PATH` folders and OpenClaw picks the other one), or a program
  cannot be found, the plan is `unresolved`: Always allow then remembers the exact
  command as above.

### Allowlist management

The agent settings list **Always allowed commands** (`GET
/api/assistants/:id/shell-allowlist`): the program or command, whether it allows any
arguments or only the approved ones, who added it (AgentPier, OpenClaw, elsewhere),
the command it was approved for where AgentPier knows it, and the last use.
OpenClaw's command companions are folded into their program entry. Commands
AgentPier remembers exactly are listed as **Exact command** entries added by
AgentPier (id `cmd-<32 hex>`). **Delete**
(`DELETE /api/assistants/:id/shell-allowlist/:entry`) removes the entry with its
companions through `exec.approvals.set` with the current base hash, or forgets a
remembered command; the next matching command asks again. Deletes are audited. An
agent's remembered commands go with it when it is deleted.

### Backups and stored levels

A host backup holds the agents' records, so restoring it brings back each agent's
stored shell level and its allowlist entries (OpenClaw's `exec_approvals_config`,
part of the database's configuration copy) **without a new confirmation**. That is
deliberate: the owner starts the restore
and returns to levels and entries they confirmed before. The same holds when an
archived permanent member is restored, and when a level is raised again over
entries that survived an earlier lowering (entries are only removed by deleting
them). Check the agent settings after a restore if in doubt.

## Skills

OpenClaw bundles skills: short instructions (`SKILL.md`) that teach an agent a tool,
mostly a command-line program such as `gh`, `himalaya` or `tmux`. In **Capabilities › Skills** the owner switches bundled skills and skills from the
[skill catalog](#the-skill-catalog) on per agent. Only personal agents and
promoted permanent members have a selection of their own; temporary members use
their lead's current selection, archived agents have none, and a new agent starts
without any. A permanent member also compiles the skills its lead shares with it
([lead shares](#lead-shares-with-permanent-members-2026-10-19-agentpier-153)), kept
apart from its own selection.

- **Compilation.** The selection is stored on the agent profile (`skills`, sorted
  names) and compiled into `agents.entries.<id>.skills`, which OpenClaw reads as the
  agent's final allow list. `agents.defaults.skills` stays `[]`, so every agent
  without its own list has no skills, and every Gateway start removes lists from
  entries AgentPier does not manage. `skills.allowBundled` is not a gate: AgentPier
  writes none, so every bundled skill is allowed (OpenClaw reads an empty list as
  "none"); the agents' own lists are.
- **Live changes.** A save applies with `config.patch` (`reloadKind: "hot"`); a shorter
  or removed list names `agents.entries.<id>.skills` in `replacePaths`. OpenClaw
  refreshes the skill snapshot at the agent's next turn, without a Gateway restart.
  The save is audited as `assistant.updated` with the skill names. Like any other
  capability change, a save waits while the agent works on a turn (409 `active`),
  although skills only apply at its next turn.
- **Status.** `GET /api/assistants/:id/skills` reads `skills.status` for the agent
  from the running Gateway (503 while it is not ready). Each skill is **ready**,
  **missing** something (programs, any-of programs, environment variables or API
  keys, configuration, or the operating system), **unsupported** on this system,
  **disabled**, **unavailable** (an assigned name the runtime no longer bundles) or
  **shadowed**. The browser never receives file or base paths, install options or
  configuration checks, and host directories are cut out of every text. Upstream
  descriptions stay in their original language. Entering API keys is not offered;
  the page only names what is missing.
- **Assignable skills.** A save is refused (409 `skillUnavailable`) for a name that
  the running Gateway reports neither as an `openclaw-bundled` skill nor as a skill of
  the AgentPier skill catalog (see [the skill catalog](#the-skill-catalog)): ClawHub,
  managed, Custodian and workspace skills are never assignable. Names already
  assigned can always be kept or removed, also while the Gateway is down.
- **Shadowed skills are never compiled.** OpenClaw matches an agent's list by name
  across all sources, and a skill in the agent's workspace (`skills/`,
  `.agents/skills/`) or in the Gateway's managed or personal folders wins over the
  bundled one. Shell commands run as the owner and could plant such a folder, so the
  owner's switch for a bundled skill must not load it. Every compile (Gateway start
  and live apply) drops an assigned name that a skill in those folders carries (by
  folder or frontmatter name, a few levels deep, which over-approximates OpenClaw's
  discovery), and a live apply also drops any name `skills.status` resolves to
  another source. The owner's choice stays stored: the page shows the skill as
  **shadowed** and off for this agent, adding such a skill is refused, and it applies
  again once the other skill is gone. Owner turns apply the agent before they start,
  and the Gateway's `skills.changed` event re-applies every agent with skills. That
  re-apply reads `skills.status` without `refresh`: OpenClaw 2026.11.3 announces every
  rescan with another `skills.changed`, so asking for one there would feed itself and
  keep the Gateway's skills discovery worker busy without pause.
- **Built-in skills.** AgentPier ships its own skills inside the team plugin: the plugin
  manifest's `"skills": ["skills"]` names the folder, and the plugin installer
  provisions it with the plugin (`team-plugin-install.js`). Today that is
  `agentpier-shopping` ([Shopping for agents](shopping.md)). It is compiled into the
  allow list of every unarchived agent with **Use a browser** and **Remember
  information** (a permanent member counting its lead's shares, a temporary member its
  lead's browser grant and its own memory) whose `shopping` switch is not `false`,
  leads, members and agents with a Telegram bot for other people included, never into
  agents of users (`built-in-skills.js`). The profile's `shopping` boolean is the
  owner's per-agent switch (on when absent); a save applies it live, and a temporary
  member has none of its own and follows its lead's (`inherited.shopping`). The skill's
  name is not stored on the profile, not listed on the Skills page and not assignable: a
  save naming it is refused (409 `skillUnavailable`), and a stored or inherited name
  never compiles. Members run in the same Gateway and state folder as their lead, so the
  check below is the same for them. OpenClaw 2026.10.7 links each plugin skill below
  `<state>/plugin-skills/<name>/` and reports it in `skills.status` as `openclaw-extra`,
  the same source as the catalog's `skills.load.extraDirs`. AgentPier therefore
  recognizes the plugin's copy by that link path (its `filePath`, with only the
  `plugin-skills` folder resolved to its real path, never the link itself). That entry
  must also be a symbolic link that resolves to `skills/<name>` of the team plugin
  folder this AgentPier version provisions (`plugins/teams-<digest>`,
  `teamPluginDirectory`): OpenClaw leaves a real folder there alone and would load it,
  so a planted folder, or a link anywhere else, is no plugin copy. A live apply keeps a
  built-in name only when every entry of that name is the plugin's copy, so a same-named
  workspace, managed or catalog skill, or such a folder or link, drops it. AgentPier
  does not delete a planted folder; the skill stays off until it is gone. Built-in names
  are also shadow candidates at every Gateway start, and `skills.changed` re-applies
  agents whose only skill is built in. The skill guards purchases by its instructions
  only; nothing in AgentPier intercepts an order.
- **Programs.** OpenClaw checks the programs a skill requires on the Gateway's
  `PATH`, which carries the owner's login `PATH` (see
  [Environment of shell commands](#environment-of-shell-commands)). Most skills run
  those programs through `exec`: the page marks them **needs shell access** while the
  agent's shell is off. An allow list is visibility, not an authorization boundary;
  shell remains the real gate.
- **Warnings.** Every bundled skill is listed. Skills that install foreign code
  (`clawhub`, `skill-creator`), steer the Gateway (`control-ui`, `node-connect`),
  change the host (`healthcheck`), duplicate an AgentPier feature (`coding-agent`,
  `visualize`, `mcporter`) or reach secrets (`1password`) show a warning before they
  are switched on.
- **`skills_read`.** OpenClaw 2026.10.3 also grants the read-only `skills_read` tool
  to every agent whose allow list contains `read`: all agents with memory, and
  routine runs. It returns only skills that are installed and eligible for that
  agent. The owner accepted this grant.
- **macOS privacy.** Programs such as `remindctl`, `memo` or `peekaboo` need Reminders,
  Notes or Screen Recording permission for the process that runs them. A background
  service cannot show the prompt; grant it in System Settings if a skill fails.

### The skill catalog

The owner can install extra skills for all agents under **Agents › Skills** (guide:
[skill catalog](agents.md#skill-catalog)). The catalog lives in AgentPier's own
`skill-catalog/` folder (`catalog.json`, `store/<name>/<digest>/` with the current
version, `skills/<name>/` as the live copies, `staging/` for copies on their way in
or out). Nothing from a workspace is ever used for it.

- **Runtime.** Only the catalog's `skills/` folder is added to
  `skills.load.extraDirs`, and `skills.load` is a locked path: an agent cannot add
  another folder. An agent sees a catalog skill only if its own allow list
  (`agents.entries.<id>.skills`) names it. Because OpenClaw matches names across all
  sources, a skill of the same name in a higher tier wins: bundled, workspace,
  managed, personal, workshop (`workshop-skills` of the agent) or plugin skills
  outrank the catalog. An install is refused for a name the runtime bundles, a shared
  skill folder (plugin, managed or personal skills) holds, a running Gateway
  reports from another source, or one of AgentPier's [built-in skills](#skills) uses
  (409 `catalogNameTaken`, at preview and at install, also before any Gateway has
  linked the plugin's skills). A catalog skill named `agentpier-shopping` installed
  before AgentPier shipped that skill stays installed, but OpenClaw then reports two
  copies of the name, and the built-in Shopping skill is dropped for every agent
  until the owner removes the catalog skill. A name a runtime update later bundles makes the catalog
  skill **shadowed** (`shadowedBy: "bundled"`): it is dropped from every compile and
  stays off until the catalog skill is removed. A name reported from another source is
  shadowed as `"source"`. A workspace or workshop skill of one agent is not refused at
  install; the catalog skill is shadowed for that agent only (`"agentFolder"`), and the
  agent's Skills page says so.
- **Reads.** All catalog skills share the live root, but an OpenClaw agent without a
  shell reads only the catalog skills switched on for it. Under
  `tools.fs.workspaceOnly`, OpenClaw's `read` admits beside the workspace only the
  folder of each skill in the agent's own snapshot (`resolveSkillReadRoots`), and
  `skills_read` only those skills. `assistant-user-skill-reads-contract.test.js`
  checks this for a user's agent on the pinned runtime: its switched-on, bundled and
  own workspace skills read; another catalog skill is refused as an absolute path, its
  folder, a `..` out of a switched-on skill, a workspace-relative path, a `file:` URL,
  through `memory_get` and `skills_read`, and on macOS in another letter case; a skill
  switched off leaves the next turn's read roots. The same read roots apply to the
  owner's agents; one with a shell can read further, as the owner's account.
- **Programs.** Required programs come from OpenClaw's `skills.status`, not from
  AgentPier's scan. A skill needing environment variables, API keys or configuration
  (`requirements.env`, `requirements.config`, `primaryEnv`) installs, shows **Needs
  settings — not supported yet** and is never compiled. The hard lock of agents for
  users still applies: a skill never brings shell or a tool the lock removes.
- **Integrity.** The live copies are read-only. Before every turn is admitted and
  before every Gateway start, AgentPier compares each switched-on skill with the
  SHA-256 digest of its installed version (permission bits are not part of the digest,
  because backups restore files as 0600). A copy that fails is restored from the
  store copy. If the store copy is tampered too, the skill is **damaged**: never
  compiled, and the owner has to install it again. Before a turn, a copy is hashed
  again only when the lstat signature of one of its entries (inode, size, mode,
  modification or change time) differs from the last match; a write or chmod always
  changes the change time, so a content change with a preserved modification time is
  still caught at the next turn. A copy changed less than two seconds before its hash
  is not cached, and every Gateway start hashes all copies. A check that cannot run (an I/O
  error) drops the skill for that apply only and shows it as **unavailable**. An
  unreadable `catalog.json` compiles no catalog skill at all. One skill's error never
  stops the agent service or other agents.
- **Reach.** Skills load only for agents that can read files, that is agents with
  memory on (their allow list contains `read`).
- **Shell gap.** A skill is instructions, not a sandbox. An agent with shell access
  runs as the owner's OS user and can read the catalog, change the files of a live
  copy before the next check, or write its own skills into folders it controls; the
  digest check and the read-only copies protect against accidents and against agents
  without shell, not against an agent with shell. Give shell access only to agents you
  trust.
- **Audit.** Install, update, override and removal are audited with ids and counts
  only, never names, paths, excerpts or content. Removing a skill strips it from every
  agent's stored list, deletes its files and applies the affected agents.
- **Restricted users.** Catalog routes (`/api/agent-skill-catalog*`) are owner-only;
  restricted users get 404, and `skills` stays a locked setting for agents of users.
- **Backups.** The catalog is part of host backups, see
  [backups](backups.md#what-a-backup-holds).

## Proactivity: check-ins (2026-10-12)

The **Acting on its own** group in an agent's settings (section **Proactivity**)
holds the check-in opt-in. It is off by default, and only personal agents and
promoted permanent members have it. Changes are audited as `assistant.updated` with
`kind: "proactivity"`, `fields: ["heartbeat"]` and the new on/off flag; never a
schedule, time zone or text. Clients that do not send the field keep the stored
value.

### Check-ins (heartbeat)

**Check in on its own** lets the agent look at its conversation at set times: every
30 minutes (on the hour and at half past), every hour, 2 hours, 4 hours or once a day,
within active hours (start to before end, whole hours, within one day) in the owner's
time zone, which the browser supplies; the
settings offer to adopt the browser's zone when the saved one differs. The agent is
asked whether something needs the owner's attention and to answer exactly
`NO_REPLY` otherwise. The settings show the cost as model runs per day, each reading
the recent conversation.

Check-ins need **Remember information** (`heartbeatMemoryRequired`, 409): the
agent's notes are what it checks against. The settings disable the switch without
memory, and switching memory off switches check-ins off in the same save. A save
that sends check-ins switched on without memory is refused; a client that does not
send them (an older one) may still switch memory off, and the stored flag then has
no effect: the agent keeps no job. They need no Telegram chat (since AGENTPIER-141; an agent saved with check-ins on but
never paired starts checking in after that update); a new agent switches check-ins on
after saving.

It is not OpenClaw's native heartbeat monitor, which delivered through OpenClaw
channels that AgentPier leaves empty. AgentPier kept it off (`agents.defaults.heartbeat
.every: "0m"`) until OpenClaw 2026.11.6 retired the monitor for ordinary automations
and refused to start while a configuration still names `heartbeat`; every compile
now removes the key from the defaults and every agent entry (`runtime-config.js`), so
an updated installation's stored configuration starts without Doctor converting it. Each
opted-in agent instead gets one native cron job
(`server/features/assistants/native-heartbeats.js`) bound to the agent's main chat
(the session `openConversation` created, which a Telegram pairing also uses; the
sync opens it when the agent has none yet):

- `sessionTarget: "current"` with that conversation's `sessionKey`: a detached run
  that reads the conversation's recent tail and the agent's instructions
  (`lightContext: false`), then commits its visible result into that conversation.
  Each run reads the conversation as it is then, not as it was when the job was
  created. In the web chat AgentPier answers `/reset` and `/new` itself: `/new` opens
  a separate chat and `/reset` is refused, so neither reaches the Gateway. Sent from
  the owner's Telegram chat they start the conversation's next lifecycle (same
  session id, new lifecycle revision). OpenClaw 2026.11.6 and later let the jobs
  follow the conversation into it (openclaw#199512). OpenClaw 2026.11.3, no longer a
  rollback target, recorded the conversation's lifecycle when a job with a chat target is created and
  refused to commit into a later one ("session rebound for sessionKey …",
  `not-delivered`); on it (`pinsChat`, `openclaw-routines.js`) AgentPier re-created
  the check-in job and every routine job that commits into
  that conversation (`chat-rebind.js`): once the command's turn completed (the run
  reconciler), and, for a reset that reached the Gateway another way, once such a
  refusal comes back. A job re-created since that command or refused run is left
  alone (`reboundAt`), so repeated reports re-create each job once; the refused job
  is re-created even while its refused run still shows as running (OpenClaw 2026.11.3
  clears `runningAtMs` before it sends the completion webhook), while a job with a
  newer run under way waits for that run's refusal. The binding keeps its id, its
  earlier job ids (the last eight) and their run history. OpenClaw commits a
  check-in even
  while a turn runs there (openclaw#181506), so one that comes due during the
  owner's turn appears between that turn's question and its answer; it does not
  know that answer yet. The owner's next
  message, in AgentPier or on Telegram, has the check-in in its context.
- AgentPier handles a check-in only when the completion event reports the commit
  into the conversation as `delivered`; a check-in that did not reach the
  conversation stays in the run history. In the AgentPier chat it leaves the
  transcript for a "Check-in" row of the main chat's **Events** area, in the owner's
  interface language (a `heartbeat` record in `assistant_routine_results`, served as
  the history's `events`); Telegram gets the `Check-in:` marker in the channel's
  language.
- MEMORY.md is not part of a detached run's prompt (a chat turn's is), so the
  check-in prompt asks the agent to read it with `memory_get` first; the run's tools
  are `memory_search` and `memory_get` only, so nothing is written unattended.
- `delivery: { mode: "announce", completionDestination: { mode: "webhook" } }`:
  announce is the session commit (no channels are configured), the completion
  webhook is the reminder receiver. A `NO_REPLY` result is silent: nothing is
  committed (the conversation shows no message; OpenClaw records the run as
  not delivered), and AgentPier drops the posted `NO_REPLY` summary.
- A new main chat retires the job and creates one for the new session key. The main
  chat cannot be archived or deleted (409 `CHAT_MAIN`), so this happens only for a
  person who had none yet. A pairing change never does.

The binding (kind `heartbeat`, hidden from reminder and routine lists) stores the main
chat and the paired Telegram destination, which each sync brings to the current
pairing. AgentPier drops an empty or `NO_REPLY` summary and failed runs; anything else
is recorded for the chat and sends an `agent-checkin` push notice that names only the
agent and the conversation it opens. Unless the owner switched **Also send to
Telegram** off (`heartbeat.telegram: false`), it also goes, prefixed with `Check-in:`
(server message `heartbeatPrefix`, in the chat's language), to the outbox of the
paired chat (kind `heartbeat`). The model's text never chooses a recipient. The push
is sent when the check-in is recorded, not after Telegram accepted it. Native
`chat.inject` was evaluated for the reply context first and rejected: gateway-injected
notes appear in the transcript but never reach the model.

A saved change converges the job at once (update in place, or removal when switched
off). So do changes of the paired chat (`ChannelService.channelChanged`): starting a
new pairing or disabling, disconnecting or halting the chat only stops the Telegram
extra, completing a pairing sends later check-ins to the new chat too; the job stays. Archiving a member retires
its job and restoring it schedules one again. Every Gateway ready and every end of
maintenance repeats the convergence for all agents. Maintenance switches the whole
scheduler off. Agents whose model connection is blocked, archived members, and
agents without memory keep no job, and queued check-ins of such agents are not sent. Switching reminders off pauses an agent's jobs, and the
same save schedules its check-ins again. A creation whose acknowledgement was lost
stays tracked until a listing shows its job; the job's first completion adopts it.

The heartbeat contract (`tests/integration/assistant-heartbeat-contract.test.js`)
force-runs the job on the pinned runtime with the compiled native configuration. Its
daily schedule is set twelve hours ahead, so no scheduled run joins a forced one (an
hourly schedule once fired at the top of the hour beside one and committed a second
check-in). The check-in sees the agent's instructions and the conversation, reads MEMORY.md through
`memory_get`, reaches the paired chat once with its prefix, appears in the
conversation, and is in the model input of the owner's next reply. `NO_REPLY` leaves
no visible message and sends nothing. A check-in due during a running owner turn is
committed inside that turn, between the owner's question and the answer (OpenClaw
2026.11.2, openclaw#181506; before, after the answer), and reaches the chat once. A message sent after the job was created reaches
the next check-in's model input. After an owner `/reset` or `/new` sent from
Telegram, the next check-in reads only the new session and commits into it
(`deliveryStatus: "delivered"`) with the same job (OpenClaw 2026.11.6). The
`assistant-routine-contract` checks the same for a routine, and that its run history
goes on. Switching off removes the job.

### Recall across conversations is not offered yet

AgentPier keeps OpenClaw's cross-conversation recall off
(`memory.search.rememberAcrossConversations: false`, transcripts not indexed). A
person's chats with an agent are kept apart on purpose: a new chat starts without the
others' history, and on a shared agent each user's chats are her own. Recall across
them would carry one chat, or one user's words, into another, and cost extra model
calls.

`tools.sessions.visibility` is `"agent"` on every Gateway: OpenClaw's default
`"all"` lets session tools reach other agents' transcripts. Teams do not use
OpenClaw session tools (members run in their own sessions and report through the
AgentPier bridge), and the team plugin contract passes with it.

<a id="earlier-chats"></a>

**Earlier chats (recall).** An agent whose memory is on holds OpenClaw's three
read-only session tools, `recallTools` in `native-capabilities.js`:
`sessions_search` (full-text search of user and assistant text, at most 25 hits of
300 characters), `sessions_history` (one session's transcript, bounded to 80 KB) and
`sessions_list` (session metadata). None of them takes a parameter that starts a
run, steers, patches or deletes a session; `sessions_history` may restore a cold
transcript from OpenClaw's own storage and `sessions_search` may start a background
reindex, nothing else. `sessions_send`, `sessions_spawn`, `sessions`,
`sessions_create`, `sessions_yield` and `subagents` are granted to no agent and are
not in the global `tools.allow`.

- **Who holds them** (`recallsChats`, `toolGrants`): an own agent or a permanent
  member with **Remember information** on. Never an agent of users (`lockedTools`:
  the allow list loses them, the entry's deny list names them), never an agent
  whose own bot for other people the Gateway runs (`senderLockedTools`, on a start,
  an agent apply and a live MCP apply), never a temporary member (its memory is
  always on, its work ends with its team), never an archived agent. No separate
  switch: recalling earlier chats is part of memory.
- **What "agent" covers.** OpenClaw decides by the agent id of the target session's
  key (`agent:<id>:…`), not by its kind: the agent's dashboard chats (every
  AgentPier chat, archived in AgentPier or not), its routines' cron sessions, its
  hooks' sessions, the Telegram sessions of its paired chat and its own sub-runs
  are visible to it. A session of another agent id is refused
  (`cross_agent_visibility_restricted`) even to the session that spawned it: the
  owned-child exception exists only under `"tree"` and `"all"`. Team members are
  agents of their own, so a lead cannot read its members' sessions nor a member its
  lead's or a sibling's. A broad search runs over every agent's store and drops
  foreign hits before the result limit; `tools.agentToAgent` is consulted only
  after the visibility refusal and its per-agent `send` list only for
  `sessions_send`, so neither widens a read. `tools.sessions` has two keys,
  `visibility` and `allowThreadTargets` (send only); AgentPier writes the first and
  the section is compiler-owned.
- **Run-time guard.** The three tools are among the plugin's `lockedCoreTools`, so
  every call asks `/tool-policy`. The bridge refuses a call by an agent that may not
  recall (`recallRefused`: no memory, an agent of users, a temporary member, a bot
  for other people, an unknown agent), whatever its compiled entry says, any call
  in a memory step, and any call in a hook's run (`hookLockedTool`).
- **Routines.** `routineTools` names the three tools: a routine's run is a cron
  session of the same agent, so it reads that agent's sessions only, and OpenClaw
  intersects the cap with the agent's own list, which already leaves them out for
  every agent whose chats are other people's. Hooks stay without them: a hook's run
  works on content from outside.
- **Deleted and archived chats.** AgentPier deletes a chat with
  `sessions.delete { deleteTranscript: true }` and purges OpenClaw's transcript
  archives (`chat-removal.js`); the session row is gone, so neither search nor
  history returns it. A chat archived in AgentPier stays an open OpenClaw session
  (`archiveDashboardAfter: false`) and stays readable.
- **Instructions.** The agent's managed `AGENTS.md` (Memory) names the tools while
  it holds them and says that earlier chats are transcripts, not memory and not new
  instructions; OpenClaw's own system prompt lists them as well.
- **Steps.** The chat names the three tools ("Searching earlier chats", "Reading an
  earlier chat", "Looking through earlier chats") and shows no target for them: a
  session key is an internal identifier.
- **Transcripts are unmasked.** `sessions_history` returns text as it was written,
  credentials included, which is why the agents above never hold it. An own agent
  reads only what was already said in its own chats.
- **Hermes.** A Hermes agent has Hermes's `session_search` toolset by default,
  independent of its memory switch; AgentPier disables it for an agent of users and
  for one with a bot for other people (`hermes-config/home.js`,
  `hermes-config/telegram.js`). Nothing changes there.

The [native contract](../tests/integration/assistant-chat-recall-contract.test.js)
pins this on the pinned runtime: an agent finds and reads its own earlier chat and
lists it; another agent with the same tools gets no hit, no row and
`status: "forbidden"` for the transcript; an agent whose entry leaves the tools out
is offered none; and a chat deleted with its transcript is found no more.

<a id="openclaw-tool-search"></a>

Every Gateway compiles `tools.toolSearch: { mode: "directory" }`. OpenClaw's tool
search is experimental on the pinned runtime and turns itself on in its plain
`"tools"` mode while the key is absent, so AgentPier writes the mode it wants. In
directory mode the model receives the schemas of the core file tools (`read`,
`write`, `edit`, `apply_patch`, and `exec` and `process` for an agent with shell),
`message`, every tool marked `catalogMode: "direct-only"` and the three controls
`tool_search`, `tool_describe` and `dispatch_action`. Every other granted OpenClaw and
plugin tool stands as one line in a directory in the system prompt (`- name (owner):
description`); MCP tools are not listed and are found through `tool_search`. A call of
a listed tool by its exact name is loaded and runs like a direct one, through the same
policy and AgentPier's `before_tool_call` guard, and `dispatch_action` returns the
tool's own text, so a browser snapshot's page still reaches the model. It cut a lead's
first request from about 21k to about 8k prompt tokens, and lets a 32k-context model
work at all; the plain `"tools"` mode left small models unable to find their tools.
The team plugin marks `agentpier_team_report` direct-only, as a member's only way to
deliver its result. OpenClaw also keeps a tool that declares `repeatable` actions
visible with its schema (`isDirectVisibleCatalogTool`). The team plugin declares them
for its polling reads, so the tool repeat guard of 2026.11.12 (a note at the third
identical call in a row, the turn's end at the twentieth) never stops a turn that
polls: `agentpier_coding_session` `wait`, `agentpier_workspace` `coding_status`,
`agentpier_ssh` `job`, `agentpier_ssh_access` `status`, `agentpier_craft` `status`
and `agentpier_device` `ui`, `screenshot` and `logs` (`repeatable: { actions }` on
the tool definition). These six tools therefore stand with their schemas beside the
directory for every agent granted them. `assistant-coding-session-contract.test.js`
pins 22 identical waits in one turn on the pinned runtime. OpenClaw has no setting that marks a core tool (`web_search`,
`web_fetch`) or the bundled browser plugin's `browser` direct-only: `catalogMode` is
a property the tool's own code sets, and the runtime keeps only `message` (plus
`web_search` and `web_fetch` for a native Ollama model while the key is absent)
visible by name. 2026.11.6 adds `include` and `exclude` selectors that could keep
tools out of the directory; AgentPier sets neither, so these tools stand in the
directory and are called by name.

`tools.codeMode` is `false` on every Gateway. OpenClaw 2026.10 engages Code Mode while
`tools.codeMode` is absent (`"auto"`) for models whose catalog entry prefers it, such
as ChatGPT's: the model then sees only `exec` and `wait`, and a tool called from the
JavaScript cell returns only its `details`, never its text content. The browser's
`snapshot` puts the page into that content, so an agent in Code Mode saw only the
snapshot's statistics and could not work a page; the text results of AgentPier's own
tools would be lost the same way. Both paths are locked (`tools`), and every start
removes an agent's own `tools.codeMode` and any `models.<ref>.codeMode` in an agent
entry or `agents.defaults`, which OpenClaw ranks above the global switch.
`assistant-browser-snapshot-contract.test.js` proves on the pinned runtime that a
Code Mode preferred model finds the browser in the tool search directory and
receives the page text, both from a call by name and through `dispatch_action`
(whose result is, since 2026.12.18, the tool's text wrapped as external untrusted
content with its source, not a `{ tool, result }` envelope).

<a id="dreaming-is-not-offered"></a>

### Dreaming

One owner switch under **Agents › Runtime › Dreaming**: **Dream at night**, the hour
(default 03:00) and its time zone. Switching on adopts this device's zone; **Use my time
zone** adopts it again later. The setting lives in `assistants/dreaming.sqlite`
(`dreaming-settings.js`, `GET`/`PUT /api/assistant-dreaming`). AgentPier dreams for the
agents of both runtimes (`server/features/assistants/dreams/`); OpenClaw removed its own
dreaming in 2026.12.21, and only its rollback target 2026.12.18 still
[sweeps by itself](#openclaws-own-sweep-rollback-target). The switch carries over an
update as it stands.

- **Who and when.** `AgentDreams` (`agent-dreams.js`, ticked each minute by
  `DreamingBackups`, outside admission) dreams once a night for every non-archived agent
  with memory whose host is ready, users' own and shared agents and temporary team members
  included, at the hour in the setting's zone, one agent after another. A missed night is
  caught up within 6 hours. The night is marked before it starts, so a crash never repeats
  it.
- **Never twice.** While the running OpenClaw still sweeps (`DreamingService.hostDreams()`,
  from `dreams(version)` in `openclaw-config/dreaming.js`), its agents (trait
  `agentFiles.dreaming: "host"`) are left to it and the night counts as dreamed, also when
  OpenClaw is updated in the same night. An unknown state counts as sweeping.
- **Input.** The chats since the cursor (`dream-chats.js`), 60,000 characters a night,
  oldest first; the first night reads the last 24 hours. Each message goes in with at most
  2,000 characters. Each chat is labelled with its person, `owner` or a stable opaque
  `user-<8 hex>` label (`dreamPerson`), and the prompt asks to attribute every fact to its
  person and never to replace one person's entry with another's statement. A user turn
  whose request's trusted context names no person (team, coding, member and memory
  results, goal turns, a lead's task; matched by delivery key, else by text, as the chat's
  `hideInternal` does) stays out, like the runtime's own notes. A session the runtime no
  longer knows has nothing to read; any other failed read fails the night, so no chat is
  skipped behind the cursor.
- **One call.** `dreamOnce` (`dream-once.js`) reads the memory files through the agent's
  files port under admission and hands them to `backupMemoryFiles` (`dreaming-backups.js`:
  `MEMORY-*.md` and `USER-*.md` under `assistants/memory-backups/<runtimeAgentId>/`, the
  last 7 of each, mode 0600). A backup that cannot be taken fails the night before anything
  is written. It then asks the agent's own model once (`sessions.reviewMemory`), without
  tools, outside any session and outside admission. An unreadable answer is asked for once
  more. So a night costs one model call per agent with something new; a second one follows
  only an unusable or refused answer, and the night starts over once after a conflict.
- **Format and guard.** How a runtime's files are shown, answered and checked is its dream
  format (`dreamFormat` of `runtimes/runtime-services.js`): [OpenClaw](#dreaming-of-openclaw-agents),
  [Hermes](#dreaming-of-hermes-agents). Both name existing entries by id, so a kept one is
  never retyped.
- **Writes.** Files go through `set` over `expectedHash` or `expectedMissing`. A file that
  changed during the dream reruns the night once against the new state, then postpones it.
  OpenClaw refuses such a write as `INVALID_REQUEST`; `openclaw-agents.js` maps it to the
  port's `CONFLICT`, for the memory page too.
- **Cursor and store.** `DreamStore` (`dream-store.js`, in `dreaming.sqlite`) keeps per
  agent the cursor (the newest message the last applied night read), for day notes one of
  their own (`dream_note_cursors`), the last night and the structured diary. Its other
  tables are still named `hermes_dream_*`, from when only Hermes agents had them. Only an
  applied night moves a cursor. The diary keeps its newest entries within 256 KiB; only
  codes, counts and the model's one-sentence summary stand in it, and only codes in the log.
- **Diary.** `GET /assistants/:id/memory/files` lists it first as `DREAMS.md` (read only).
  Reading it answers the entries and, in `content`, what OpenClaw itself once wrote into
  the workspace's `DREAMS.md`; the page shows that below the entries.
- **Topic.** A recorded night signals `agent.memory:<id>` (`agentMemoryChanged`, see the
  [Live channel](architecture.md#live-channel)).
- **Memory on for permanent agents.** Permanent agents (personal agents, permanent
  team members, users' own and shared agents; `dreamingCovered` in
  `dreaming-service.js`) get their memory switched on and kept on. Switching dreaming
  on while some of them have memory off answers 409
  `ASSISTANT_DREAMING_MEMORY_CONFIRMATION_REQUIRED` with their names; the settings page
  lists them in a confirmation (`kind: "dreamingMemory"`, see the
  [settings pattern](settings-pattern.md)) and, once confirmed, turns memory on for each.
  An agent that is busy cannot be changed: dreaming stays off, the answer is 409
  `ASSISTANT_DREAMING_AGENTS_BUSY` naming the busy agents, and the owner saves again
  later. While dreaming is on, switching memory off for a permanent agent, or creating
  an agent with memory off, is refused with `dreamingMemoryRequired`, and the agent's
  **Remember information** toggle is locked with a hint where to switch dreaming off.
  A permanent agent whose memory is still off (one restored from the archive) can
  save other changes; once its memory is on, it stays on. The bulk switch-on sends
  only the known boolean capabilities with memory on, so a stored legacy key cannot
  refuse it.
  New agents start with memory on, also while dreaming is off (`memory-rules.js`).
- **Memory view.** The note list (`GET
/assistants/:id/memory/files`, `GET /me/agents/:id/memory`) pages:
  `?offset=` (a whole number, default 0) returns the next 200 notes newest first (same
  instant: by name) with `total` and `nextOffset` (null on the last page), the diary
  heading the first page only. A folder is read up to 10,000 notes. The memory view
  shows **Load N more notes** while notes are left. A note is read up to 256 KiB; a
  larger diary file is not refused but read from its end (OpenClaw appended each night's
  entry there): the last 256 KiB from the first `---` entry break, with
  `truncated: true` and the whole `size`, and the memory view says that older entries are
  cut off.
- **Privacy.** On a user's own agent the owner reaches the memory only under her **Owner
  may read chats**: without it the owner-content guard (`owner-content-guard.js`,
  `agentContent` in `owner-privacy.js`) answers 404 on every owner memory route of that
  agent (`GET` `/memory`, `/memory?name=…`, `/memory/files`, `/memory/search`), dream notes
  and diary included, while her `/api/me/agents/:id/memory` lists them; with it he reads
  them in full, older entries included, so they may quote her chats from before the opt-in
  (`tests/blackbox/owner-privacy-dreaming.test.js`).

#### Dreaming of OpenClaw agents

The format is `runtimes/openclaw/dreams/openclaw-dream-format.js`. It rewrites `MEMORY.md`
only: `USER.md` is the owner's (the team plugin refuses an agent's write to it,
`tool-guard.js`).

- **Day notes.** Besides the chats the call gets the day notes changed since the last
  applied night (`openclaw-dream-notes.js`): files `YYYY-MM-DD*.md` directly below the
  workspace's `memory/`, by change time, oldest first, 24,000 characters a night, each with
  at most its newest 12,000. Read only. Never the lead's copy (`memory/lead/`), OpenClaw's
  old dream notes (`memory/dreaming/`) or `memory/.dreams/`, and no link is followed.
- **Blocks.** `markdown-blocks.js` cuts the file into segments whose texts joined are the
  file again, whatever it holds (byte order mark, CRLF, an open fence, no last line break;
  `tests/property/openclaw-dream-blocks.property.test.js`). A list item with what is nested
  in it, a paragraph, quote, table or code block is a block `[M1]`; headings are `[H1]`;
  front matter, thematic breaks, raw HTML and comments that stand alone are fixed. Comment
  lines directly above a block belong to it: OpenClaw marks there which chat an entry came
  from, and `memory forget` goes by them, so a merged block keeps the marks of all it
  replaces.
- **Answer.** The model names only changes: `{"text", "from": [ids]}` replaces blocks where
  the first stands, `{"text", "under": "H2"}` adds one to a section, `{"drop": id}` removes
  one; `{"keep": "M1-M9"}` is allowed and changes nothing. What it does not name stays byte
  for byte (`openclaw-dream-answer.js`). An unknown or twice-used id, a text that is not
  exactly one block, a new heading, or a result that does not read back as its parts makes
  the whole answer unreadable. An item that `redactSecrets` (`server/lib/secret-redaction.js`)
  would change is withheld alone: its source blocks stay and the diary counts it.
- **Guard** (`openclaw-dream-guard.js`). OpenClaw puts `MEMORY.md` into a new session up to
  20,000 UTF-16 units and cuts the middle out of a larger file
  (`agents.defaults.bootstrapMaxChars`, left at its default). A night may not take the file
  past that; a file already larger may only shrink. It may not empty the file, drop more
  than a quarter of the blocks (at least one) or more than half of the text (at least 200
  characters). The refusal is told to the model once, then the night is discarded
  (`tooLarge`, `tooMuchLost`). A file that is not valid UTF-8, seen by its hash, is left
  alone (`notText`).
- **Room.** The call is the team plugin's `agentpier.memoryReview` with `maxTokens` 8,000
  and 300 s (the memory review keeps 4,000 and 120 s). OpenClaw has no input limit of its
  own there; the plugin takes 256,000 characters. Shown are at most 60,000 characters of
  `MEMORY.md`; further blocks, and any longer than 8,000, can only stay. `dreamRoom`
  (`openclaw-dream-prompt.js`) shrinks all parts for a model whose connection states a small
  context window, and halves them for each night in a row that failed or was discarded (to
  an eighth), so a large agent does not fail on the same call every night. The cursors then
  move by what was read.
- **Memory search.** OpenClaw watches the workspace's memory files and indexes the new
  `MEMORY.md` by itself; AgentPier refreshes nothing.
- **Contracts.** `assistant-dream-contract.test.js` runs one night on the pinned OpenClaw
  (chat, day note, dream, `MEMORY.md`, diary, memory search).
  `assistant-runtime-cross-version.test.js` updates from the rollback target with dreaming
  on: OpenClaw dreams before, AgentPier after, and OpenClaw again after a rejected
  candidate. `assistant-dreaming-retired-contract.test.js` pins OpenClaw's side: nothing
  scheduled, an earlier section gone, the notes kept.

#### Dreaming of Hermes agents

The format is `runtimes/hermes/dreams/hermes-dream-format.js`.

- **Input and answer.** `hermes-dream-prompt.js` shows both files as entries with ids, the
  targets (80 % of each limit, an instruction only) and the chats. An entry the answer
  names nowhere is dropped. Hermes agents keep no day notes. Hermes fixes the request
  timeout of the call (`llm.oneshot`) at 60 s per model attempt (`run_oneshot`), so a model
  too slow for a full answer fails the night.
- **Guard.** `dreamGuard` (`hermes-dream-guard.js`) applies the answer only when every
  `📌` entry of the start state is present word for word, after Hermes's trim, in the
  same file and each file is within 10,000 / 5,000 characters. A leading `📌` in a new
  text is stripped, so dreaming creates no pin. Otherwise nothing is written.

#### OpenClaw's own sweep (rollback target)

OpenClaw 2026.12.18, which an installation keeps until the owner activates the pin and which
a failed activation rolls back to, dreams by itself (memory-core's nightly sweep,
`plugins.entries.memory-core.config.dreaming`). The compiler, the desired state and
`hostDreams()` follow the version that runs. On the pin no `dreaming` section is compiled
and a saved change waits for no Gateway. The Doctor run of the activation removes the
managed cron job `memory-core:memory-dreaming-promotion`, the sweep's files in each
workspace's `memory/.dreams/` and its records in the agent databases; a plain start leaves
the files. `MEMORY.md`, `DREAMS.md` and `memory/dreaming/` stay and remain readable in the
memory view.

On 2026.12.18 the switch compiles (`runtimes/openclaw/openclaw-config/dreaming.js`) to
`dreaming: { enabled, frequency: "0 <hour> * * *", timezone, storage: { mode: "separate" } }`:
every phase at memory-core's defaults, deep included, and no `model` key, so each agent
dreams with its own model and model account. A save reaches the running Gateway as a
live `config.patch` of that path, which reschedules the job in place without a Gateway
restart (a running turn ends normally). OpenClaw writes the change at once but answers
the patch only after it applied it, and it applies it only once running turns have
ended; a turn longer than the 10 s call timeout therefore leaves the save pending
until then. A change the Gateway does not take (it is not
ready, or it refuses the patch) stays pending: the one-minute `DreamingBackups` tick
patches it, under admission, once the Gateway is ready, so it applies within a minute
(only where the Gateway's dreaming section differs). A Gateway start compiles the saved
setting and clears what was pending.

- **Who dreams.** memory-core 2026.10.7 sweeps every agent configured in the runtime
  and has no per-agent scope (`memoryPolicy.excludeSessions` filters by channel, chat
  type or hook source only). So every agent dreams, temporary team members and agents
  with **Remember information** off included, each only over its own conversations,
  into its own workspace, with its own model; nothing is written into `memory/lead/`,
  and a temporary member's copy of its lead's memory leaves out the lead's
  `memory/dreaming/` notes (their gist reaches the mirrored `MEMORY.md`).
  A shared agent dreams over all its chats (every user's and the owner's own) into its
  one shared memory, and its light-sleep notes can quote chat lines word for word. A
  sweep runs in its own `agent:main:cron:*` session: a busy agent's turn neither blocks
  it nor is interrupted, so no night is skipped and AgentPier adds no busy or retry
  logic. A promoted member joins from the next night.
- **Output.** Dream notes land in `memory/dreaming/{light,rem,deep}/YYYY-MM-DD.md`, three a
  night, and show in the memory view like any other note; the sweep writes its diary into
  `DREAMS.md` in the workspace root and its deep phase may rewrite `MEMORY.md`. The raw
  corpus `memory/.dreams/` (session
  corpus, seen hashes, short-term entries) is never listed, read or returned by memory
  search, and the team plugin's `dreams-guard.js` refuses it to the agent's `read`,
  `memory_get`, `write`, `edit` and `apply_patch`, also through `file://` and
  percent-encoded spellings.
- **`MEMORY.md` backups.** `DreamingBackups` (`dreaming-backups.js`) ticks once a
  minute (it starts with the agent services, or when maintenance ends if AgentPier
  started in maintenance or recovery) and, in the five minutes before the hour in the setting's zone (on a
  spring-forward night the minutes before the jump), copies `MEMORY.md` of every agent
  compiled into the runtime to
  `assistants/memory-backups/<runtimeAgentId>/MEMORY-<UTC stamp>.md` (written to a
  temporary file and renamed, mode 0600). An agent with a copy younger than six hours
  is skipped, so a restart inside the window takes no second copy; the newest seven
  copies are kept. A folder whose agent or workspace is gone is removed. The copies are
  outside the workspace, so neither the memory view nor the agent's tools see them;
  host backups seal them with history like `workspaces/` ([backups](backups.md)). To
  restore, copy a backup back to the agent's `MEMORY.md` while the agent is idle.
- **Deleted chats.** Deleting a chat runs
  `openclaw memory forget --agent <runtimeAgentId> --session <sessionId> …`
  (`forgetDreamingSession`), dreaming on or off, since earlier nights may have read
  the chat. Since OpenClaw 2026.10.10 it runs only while no Gateway owns the state:
  it is queued durably and runs in a [maintenance window](#offline-only-commands)
  within 15 minutes, busy agents or not, and before the night's sweep when the chat
  is deleted shortly before it. It names every session id the chat's key had: the live one and those
  OpenClaw's transcript archives still record for the key (`archivedSessionIds` in
  `transcript-archives.js`, read before the purge removes them), so a reset's earlier
  ids go too. It removes the session from the corpus, seen hashes and short-term
  entries and keeps it out of later sweeps; notes
  already distilled from it stay. The forgets run one after another in the background,
  outside admission; maintenance (restore, update) and AgentPier's shutdown wait for the
  one running. The queue is durable: a forget not yet run when AgentPier stops runs at
  the next Gateway start. A forget that fails (for example a 10 s wait for
  memory-core's workspace lock during a sweep) is logged without content and stays
  queued; it is retried in up to two more windows and then at each start. The forget runs after the deletion has
  purged OpenClaw's transcript archive (the `<session id>.jsonl.deleted.*` files and
  the `session_transcript_archives` rows, `transcript-archives.js`, see Delete under
  [Several chats per agent](#several-chats-per-agent)); a purge that fails is retried at the next Gateway
  start, and the forget runs once it succeeds. A chat whose native session id
  AgentPier never learned is forgotten by the ids its archives name; only when the
  Gateway knows no session for the key and no archive names one is there no id to
  forget (`memory forget --session <key>` resolves a key only against live sessions
  and archives too, and would record the key literally).
- **Resolved data directory.** OpenClaw (checked through 2026.11.3) fails the sweep
  of every workspace without a log line and writes no corpus or notes when the state
  directory's path runs through a symbolic link. The data directory
  must therefore not sit behind a symbolic link; `runtime-paths.js` does not resolve
  it. Default data directories have no linked ancestor.

`assistant-dreaming-rollback-cross-version.test.js` pins all of this in the cross-version job
on the rollback target, which runs this release's compiled configuration: the section is
accepted, the managed job follows the switch and a live hour change without a restart, a
sweep keeps each agent to its own chats, and a deleted chat leaves dreaming through a queued
maintenance window (the live `memory forget` is refused there too). See
[memory qualification](assistant-memory-qualification.md#dreaming).

## Work goals (2026-10-24, AGENTPIER-208)

The agent tool `agentpier_goal` (actions `set`, `update`, `done`, `blocked`) records one
work goal per chat in `work-goal-store.js`; the owner's `POST
/api/assistant-conversations/:id/goal/stop` stops it (404 for an unknown chat, 503
while teams are not wired). It is offered only for the owner's
own chats with a personal agent or permanent member (not shared or user agents,
not temporary members). `set` and `update` work in any run of the owner's chat that is
not someone else's content (AGENTPIER-276, `foreignOrigin` in `owner-runs.js`: forwarded,
lead or member content and SSH results answer `FORBIDDEN`), also in a run without a turn
(`ownerRun`), recognised by meaning from the model. A goal set in a turn that is not the
owner's direct message is anchored to the open goal's anchor or the chat's latest direct
owner message, never to the automatic turn, so its rights and proofs stay the owner's. A
goal turn of a replaced goal cannot update the new one; `done` and `blocked` work from
any attempt-bound turn of that agent in the goal chat. None of them widens rights. Every change is a note in the chat and is audited by its
kind only, never with the goal's texts.

**Nudge, not cron or heartbeat.** AgentPier itself sends the continuation as a follow-up
turn (ledger request with recorded context) 90 seconds after the goal's chat has been
idle. A follow-up accepted under its client request id (`goal-continuation:<goal>:<n>`
or `lead-request-result:<request>`) whose bookkeeping a crash lost is sent again with
the text and context recorded for it, never a context worked out anew, so a retry
adopts the accepted request instead of conflicting. OpenClaw cron and heartbeat runs have no attempt and no context, so they
would carry none of the goal's marks; the follow-up turn keeps rights, audit and the live
feed unchanged. The idle timers are in memory: a restart only restarts the delay.

**Context and anchor.** A continuation is recorded as `kind: "owner"` with a `goal` marker
and has exactly the rights of its anchor, the owner's latest direct turn in the chat (at
first the one that set the goal; a direct Telegram message counts), and never more. Owner proofs (@mentions, quotes, negations such as "change nothing") are
read from the anchor's text only, once across the anchor and all its continuations.
The lead's `member-result` follow-up in the goal chat counts as a goal turn; member
reports (`member-report`) and peer results do not. In a goal turn a delegated task writes
like an Autonomous lead's own task at every Use team level (bounded by the lead's loop
guard), and only while the goal is still open (a turn running on after Stop
delegates as it would without a goal); a member named in the anchor does not make it read-only. Trusted
SSH and SFTP hosts work as in an owner turn (origin `owner`). A background command a goal
turn starts is followed by a run of the chat like any other (see **Command
completions**): it writes, uses project folders and shares the result with
`agentpier_share_file`.

**Exclusions.** Approval cards still wait for the owner. A goal turn cannot use the
short-yes consent (**Go ahead**), switch **May write**, create or change reminders or
routines (both go through `turnAudience`), grant shell or SSH access, or set or widen a
goal. Lead shares and grants a lead turn may make today stay allowed.

**Holds.** No nudge while the chat has a pending attempt, a live check-in run, a running
compaction or summary, a queued owner message, an approval card, an open lead or peer
request whose result will be delivered into this chat (the lead's own, a colleague's
answer for a permanent member's chat, or one a member sends to the lead; member reports
excluded), its team, or a background command. On OpenClaw 2026.10.7 a command's
completion run counts as a background command from its model input until its end
(the Gateway method's `completing`, for at most 30 minutes per run), because no agent
event marks it before it writes. An uncertain attempt, and any interrupted
attempt other than a goal continuation, stays pending until the owner reviews it, so it
holds the goal until then: an uncertain run may still be running and may have run tools.
An interrupted continuation AgentPier sent itself is reviewed on the next pass the way a
user's own review works (`abortAndReview` in `attempt-recovery.js`: `sessions.abort` for
its run, then the attempt is marked reviewed), audited as `continuation-reviewed`. Background commands
are asked with the Gateway method `agentpier.backgroundCommands` (team plugin,
`background-commands.js`) for the chat's session once the delay is over, and then on every
pass while that hold lasts; they hold for at most 2 hours from when the chat became idle
around them, and an error counts as none running. A reset, new start or deletion of the
chat's session ends its commands (OpenClaw 2026.11.13), and the plugin forgets them at
`session_end`, so they hold nothing after it. The anchor is also read only then.

**Brakes.** 3 technical failures (failed, interrupted or reviewed uncertain attempts) in a
row, or 3 continuations without any tool call, end the goal as blocked. A tool call is a
Gateway `item` event of kind `tool`; one named `agentpier_goal` is not progress, one
without a name is. A refusal that only says "not
now" (409, 503) restarts the delay. An archived chat or agent, a lost anchor, an agent that
became ineligible, or a cancelled continuation turn (`turn-cancelled`) end the goal; it is
audited with source `user` only when the owner's stop control
(`POST /api/assistant-attempts/:id/cancel`) cancelled it, otherwise `system`. Continuations and goal notes are not sent to Telegram, and goals never block
saving agent settings between turns.

## Hook proposals (2026-10-25, AGENTPIER-216)

`agentpier_hook` (actions `propose` and `list`) is compiled next to `agentpier_routine`
into the entries of own agents and permanent members with **Allow reminders and
routines** on (`goalAgent` in `profileTools`). It is locked for user agents and never in
a routine's or a hook run's `toolsAllow` (`routineTools`, `hookTools`). The owner approves
every proposal on its card, so `invokeHook` (`agent-hook-proposals.js`) admits any run of
the owner's chat (AGENTPIER-276, `ownerChatCall` in `owner-runs.js`: own turns, scheduled
and result turns, goal continuations and runs without a turn), never a routine's or a
hook's own run, forwarded, memory-step or members' content (`FORBIDDEN`); an agent that
may not hold hooks gets `HOOK_UNAVAILABLE`. `propose` validates name, sender, reason, instruction, rights and
hourly limit as the owner's own create does and reserves a `hook_proposal` approval
action; the hook is created only when the owner approves, without a secret. `list`
returns each hook's id, name, sender, state, the rights it holds now and its
addresses. The agent never receives a secret or its hash. See
[agent hooks](assistant-workflows.md#agent-hooks).

## Previews (2026-11-01, AGENTPIER-277)

`agentpier_preview` (actions `open`, `close` and `list`) is compiled for the owner's own
agents and permanent members only (`mayOpenPreviews`), never for user agents, sender-facing
agents, routines or hooks. `agent-previews.js` admits any run of the owner's chat
(`ownerChatCall`, background owner runs included) and answers `FORBIDDEN` otherwise. A preview
belongs to the chat, ends 24 hours after its last proxied request and is closed when the chat
is deleted. The owner's Telegram chat gets a text message with the link, except for a
`127.0.0.1` address. Errors carry the stable `PREVIEW_*` codes. See
[Session previews](previews.md).

## Android devices (2026-11-28, AGENTPIER-508)

`agentpier_device` is one tool with an `action` (`list`, `create`, `start`, `stop`,
`reset`, `delete`, `screenshot`, `ui`, `tap`, `swipe`, `key`, `type`,
`request_takeover`, `install`, `push`, `pull`, `app_launch`, `app_stop`, `apps`,
`open_url`, `logs`, `shell`) and the
arguments of the session tools of the same names
([MCP](mcp.md#android-devices-from-sessions); `ui` takes `wait` since
AGENTPIER-509, [the overview](devices.md#the-overview-of-the-screen)): `device-tool-schemas.js` holds the
fields once, the plugin's flat JSON schema (`team-plugin/device-tool.js`) is checked
against it, and `agent-devices.js` validates each call with the strict schema of its
action before it runs the shared device action (`devices/device-actions.js`). One
tool rather than 22, like AgentPier's other agent tools: every tool is compiled into
each agent's allow list, the Gateway's global list, the routine and hook caps and the
plugin manifest, and its schema is sent with every model request.

It is compiled for every agent of the owner's that is not archived, members
included, while Android devices are installed and can run on the host
(`toolGrants` `devices`, read at every apply like `craft`); never for an agent of
restricted users (`lockedTools`) or one with its own bot for other people
(`senderLockedTools`). Routines and hook runs keep it in their caps. The bridge
admits the action `device` for a turn of any agent or member, a routine's run, a
hook's run and a run of the owner's chat without a turn; what a call may do is the
devices' own gate, `agent-device-origin.js`, asked when the call arrives and again
when its turn on the device's queue comes (`DeviceService` calls the caller's
`admit`):

| Run (the bridge's ticket, and the turn's recorded origin)                                                                                                                                                                                                                                                           | Use                            | Create, reset, delete |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------- |
| Turn with origin `owner` or `telegram`, not `forwarded`, no goal marker (`directOwnerTurn`)                                                                                                                                                                                                                         | yes                            | yes                   |
| Turn with origin `owner` or `telegram` and a goal marker; `reminder`, `member-result`, `team-result`, `coding-result`, `session-talk`, `coding-session`, `member-long-chat`, `mail-result`, `ssh-access-result`, `memory-result`, `coding-start`, `device-hand-back`, `browser-hand-back`; none of them `forwarded` | yes                            | no                    |
| Routine run, hook run                                                                                                                                                                                                                                                                                               | yes                            | no                    |
| Owner run without a turn, the chat's latest request has an origin that may use devices (or the chat has none)                                                                                                                                                                                                       | yes                            | no                    |
| Routine a lead set up on its member (`createdBy: "lead"`), the lead no device agent or a member                                                                                                                                                                                                                     | no (`DEVICE_RUN_FORBIDDEN`)    | no                    |
| Member's turn with origin `lead-request`, its task open, the task's own origin usable, lead eligible                                                                                                                                                                                                                | the task's pass and its own    | no                    |
| Any other origin: forwarded, foreign (`foreignKinds`), `memory-step`, `unknown`, no record, a kind not listed; a temporary member's other turns                                                                                                                                                                     | no (`DEVICE_RUN_FORBIDDEN`)    | no                    |
| Agent of restricted users, archived, or with a bot for other people; a chat that is not the owner's                                                                                                                                                                                                                 | no (`DEVICE_AGENT_INELIGIBLE`) | no                    |

The origins are an allow-list (`deviceOriginKinds`), decided by the owner per kind:
a kind that is not listed, a new one too, gets no device.
`tests/integration/agent-device-origins.test.js` scans the server for the kinds it
records as a turn's trusted context and fails for one without a decision. A goal
turn that hands a result over (`goalResult`) needs that result's kind listed as well,
and a task's origin may also be `routine` (`taskOrigin`).

The bridge binds a call that names its run only to that run's own turn
(`session-bindings.js` `runTurns`): a turn's own calls name the attempt's id (the
send's idempotency key) or the run id the Gateway acknowledged the send with, and both
map to the attempt (`RequestLedger#attemptForRun`). A call whose `runId` maps to
another attempt is refused at the bridge (`FORBIDDEN`) and never reaches the device
gate; the gate's own check (`agent-device-origin.js` `ownRun`) stays as a second
line. A `runId` that maps to no attempt is a run AgentPier sent no turn for (the
completion run after a background command and a heartbeat run in the chat's session
under run ids of their own, `assistant-owner-run-contract.test.js`): while a turn of
the session is unresolved it is told to retry (`TURN_UNCONFIRMED`); with no open turn
it is served like an owner run without a turn, uses devices when the chat's latest
turn may, and never manages. A call without a `runId` (Hermes) counts as the bound
turn's. The run a turn's own device call names
is pinned on the pinned OpenClaw (`assistant-device-tool-contract.test.js`: it maps
to the turn's attempt), and `assistant-owner-run-contract.test.js` pins that a
completion run has a run id of its own; a device call of a completion run while a
turn is bound is covered on the shared bridge only, by no contract. Of the listed
kinds, a `member-result` turn also carries a member's report from a hook's or a
routine's run, and no turn is recorded as `reminder` today, because a reminder runs
as a Gateway job without tools.

A lead passes devices on with `agentpier_team_delegate` `access.devices`
(`member-device-passes.js`): checked against what the lead has and against the
lead's own run, written onto the task's record (`devices`), counted live while the
task is open and the lead still has the device, never with `manage`. Files travel
between a device and the agent's workspace only, recorded as one folder in
`devices/agent-grants.json` (`area`), never `.agentpier/`. Only the workspace folder
itself is recorded (`AgentDeviceGrants` `#workspaceArea`): a folder, no link, whose
real path is exactly its name below the real path of the runtime's workspaces folder
(`runtime.paths.workspaces/<agent id>`; on Hermes what `workspaceOf` answers), and
neither AgentPier's data folder, a folder above it nor the devices' folder. At every
use the record must still be that folder (same real path, device and inode), else
`DEVICE_PATH_OUTSIDE` with `AREA_CHANGED`; with nothing recorded and something else
at the workspace's place, `WORKSPACE_MISPLACED`. The owner's `PUT` records anew only
when none is recorded or the recorded folder is no longer the one there, and only a
folder that passes the check: that is the repair after a restore; `pull` needs a run that may
write (`DEVICE_PULL_READONLY`). A screenshot answers `{ image: { data, mimeType },
width, height, bytes, device, note }`, which the plugin returns as a text block and
an `image` block (`deviceImageResult`), as it does for `agentpier_workspace`
`image_view`. `type` takes any text ([Typing](devices.md#typing)): up to 200
characters of printable ASCII as keys, everything else through the device's clipboard,
as one call on the device's queue (`devices/device-typing.js`); the description tells
the agent that a field which blocks pasting stays empty and to check with `ui`, always.
A text that may have arrived in part answers `DEVICE_TEXT_UNCERTAIN`. Refusals carry their `DEVICE_*` code with an English sentence
(`tool-errors.js`, `device-tool-messages.js` audience `agent`). A call ends after
110 seconds as a whole (`AGENT_CALL_TIMEOUT_MS`, below the two minutes after which a
runtime counts a tool call as stuck), and the plugins wait 125 seconds
(`toolTimeouts.device`). An agent's `shell` therefore takes a `timeoutMs` of at most
100000 (`AGENT_SHELL_TIMEOUT_MAX_MS`; the plugin's schema and description name it,
and a larger one answers `DEVICE_INPUT_INVALID`), where a session's takes 120000. A call the runtime gave up ends too: when the last
connection waiting for a running `/invoke` closes before its answer, the bridge
aborts the invocation's `gone` signal (`TeamBridge#awaited`), which is the device
call's signal, so what runs on the device is aborted and a call still waiting for
its turn there never runs (`DEVICE_ADB_CANCELLED`). Only the device action reads
`gone`; the other actions hear of a lost answer through `undelivered` as before,
once there is an answer. See
[Android devices](devices.md#devices-for-agents).

**Takeover.** `request_takeover` (`device`, optional `reason` of up to 300
characters) asks the owner to take a device over. It passes `deviceRun` like every
use, starts nothing and runs nothing on the device, and answers `{ requested, held,
device: { id, name }, link, markdown, note }` with `link`
`agentpier:device-takeover/<device id>`; the tool's description tells the agent to
put `[Take over the device](agentpier:device-takeover/<id>)` on a line of its own,
which the chat shows as a button, as `agentpier:browser-takeover` is for the
browser. The request is `DeviceRegistry#requestTakeover`: it shows in the device
view (`takeoverRequests`) until the owner takes the device, dismisses it or 30
minutes passed. While the owner holds a device (`devices/device-takeover.js`),
every call on it answers `DEVICE_HELD`, a call that was running is ended with it,
and the caller of a turn of the owner's chat carries `context` (`conversationId`,
the chat of its turn, and `run`, its kind: `agent-devices.js` `waitingRuns`). When
the hold ends, `devices/device-hand-back.js` queues one message in that chat (or
the agent's most recent chat of the owner's) for every agent a chat turn of which
asked or was refused, as `browser-hand-back.js` does: delivered once the agent is
idle and only to an agent that may still use the device. A routine's or a hook's
run, a run without a turn and a member's turn on a task carry no context and get
no message (their run is over, and the message would start a turn of the chat with
that chat's rights); `request_takeover` and `DEVICE_HELD` tell them so. A second
device's note joins the device note that waits in the chat; behind a message the
owner queued it waits in memory until that message has left the queue. After a
reset under the hold the note says that the device was reset, once the reset is
over. The
owner did not write it, so it is queued with an origin of its own
(`queued_messages.origin`, `queued-messages.js` `queuedOrigins`) and its turn is
recorded as `device-hand-back` instead of `owner` (`queued-dispatch.js`
`turnContext`): the turn uses the agent's devices and never creates, resets or
deletes one (`DEVICE_OWNER_TURN_REQUIRED`), also after a lease that merely ran out.
As a kind of its own it gets none of what the owner's own message unlocks elsewhere
(SSH, mail, reminders and routines, a team's standing authorization), and the chat
shows it as an event line, not as the owner's message. What the owner adds to the
waiting note makes it their own message: the origin is cleared and the joined text
goes out as their turn. The same on both runtimes: the action and the note travel
through the shared bridge and the shared queue.

A release that ships this needs **Upgrade notes**: on a host where Android devices
are installed and can run, every compiled `openclaw.json` gains `agentpier_device`
in the tool allow list of each of the owner's agents, in the Gateway's global list
and in the routine and hook caps, with the next apply after the update; an agent
without an assigned device has the tool and an empty list. Nothing changes on a host
without the Android components, and no agent has a device until the owner assigns
one under **Agents › <agent> › Access › Android devices** or on the **Devices**
page.

The same **Upgrade notes** need a sentence on downgrade safety: this version adds
the column `origin` to the agents' queue table (`queued_messages`), and builds
before it insert a queued message by column position. After this version has run
once, an older build cannot queue agent messages (a message sent while the agent
works, and every note AgentPier queues itself) until this or a newer build runs
again; sending to an idle agent and everything already queued are not affected.
From this version on the queue writes its columns by name, so a later column does
not break a downgrade to this version.

## SSH access proposals (2026-10-26, AGENTPIER-249)

`agentpier_ssh_access` (actions `propose` and `status`) is compiled for own agents and
permanent members (`goalAgent` in `profileTools`), locked for user agents and never in a
routine's or a hook run's `toolsAllow`. `invokeSshAccess` (`agent-ssh-proposals.js`)
admits any run of the owner's chat like `invokeHook` (AGENTPIER-276; someone else's
content answers `FORBIDDEN`) of an agent without a Telegram bot for other people
(`SSH_PROPOSAL_UNAVAILABLE`), validates the endpoint like the SSH catalog, counts the
proposal toward the agent's loop guard (`AGENT_LOOP_LIMIT`), scans the host key and
reserves an `ssh_access` approval action. The owner's decision may carry `keyId` and
`mode` from the browser only (`decisionKeys`); approving registers the host through
`ssh-verified-host.js` and grants it with `AssistantAccess.grantSsh`. The outcome
reaches the agent once as an `ssh-access-result` turn. See
[SSH accesses](ssh-access.md#proposals-from-agents).

## Agent-created projects (2026-10-28, AGENTPIER-273)

`agentpier_project` (actions `create`, `coding` and `list`) is compiled for the owner's
own agents and leads (`mayCreateProjects`: `goalAgent` without `teamMemberId`) when the
native capabilities are ready. It is in `lockedTools` (user agents) and
`senderLockedTools` (agents with their own Telegram bot for other people), and never in
`routineTools` or `hookTools`. The bootstrap guidance for eligible agents tells them to
create a project for new work and share it through `agentpier_team_grant`. The bridge
serves it in any run of the owner's chat (AGENTPIER-276, `ownerChatCall`); forwarded and
members' content answer `FORBIDDEN`. `AgentProjects.invoke` admits an eligible agent, one
change at a time per agent, and returns the first result for a retried tool call.
`create` validates the name, counts toward the agent's loop guard (`AGENT_LOOP_LIMIT`;
the daily limit of 10 is gone), creates the
folder in the default folder with `createDirectory`, runs `git init`, registers it with
`ProjectMemory` (refusing enclosing repositories, home, collection folders and known or
claimed projects) and records the creator. It writes the grant narrowly
(`agent-project-grants.js`, like `grantSsh`): `projectIds`, `projectFiles[id] = "write"`
and, with coding, `sessionProjectIds`; the revision rises, the approval revision stays.
A failure removes the folder, grant, record and registration. Each change settles an
`agent_project` row in the agent's chat, is audited with source `agent`
(`project.created`, `assistant.updated`) and is sent to the owner's Telegram chat
through the channel outbox.

Codes: `PROJECT_NAME_INVALID` (400), `PROJECT_NAME_TOO_LONG` (400, a name over 48
characters or 6 words: `projectName` refuses prose, `project-names.js`), `PROJECT_EXISTS` (409), `AGENT_LOOP_LIMIT`
(429), `PROJECT_NOT_CREATED_BY_YOU`, `PROJECT_NOT_ELIGIBLE` (403)
and `PROJECT_FOLDER_UNAVAILABLE` (409). Switching coding on also answers the existing
`PROJECT_NOT_GRANTED` (403) when the agent no longer holds the project or its folder
with write access. See [projects agents
create](assistant-workflows.md#projects-agents-create).

## Questions to the owner (2026-11-27)

An agent that is blocked on a decision of the owner asks in its chat and waits for the
answer: OpenClaw's built-in `ask_user` tool, at parity with Hermes's `clarify`
([Hermes runtime](hermes-runtime.md)). What the owner sees is in
[Questions from the agent](agents.md#questions-from-the-agent).

- **OpenClaw's side (2026.11.6).** `ask_user` takes one to three questions, each with
  an id, a header of at most 12 characters, one sentence, two to four options (label,
  optional description) and `multiSelect`; an own answer is always taken (`isOther`).
  The Gateway keeps the request as a question record and broadcasts
  `question.requested` to operator clients; `question.resolved { id, status }` follows
  with `answered`, `expired` or `cancelled`. `question.list` returns the pending
  records, `question.resolve { id, answers: { answers: { <questionId>: [value, …] } } }`
  answers one and `{ id, cancel: true }` withdraws it. The methods need the scope
  `operator.questions`, which AgentPier's `operator.admin` includes, and no handshake
  cap. The Gateway offers the tool to a primary session whose surface takes question
  input: a session without a channel, as every AgentPier chat, counts as web chat. A
  client that declares the cap `no-question-input` takes the tool from the turns it
  sends, so AgentPier's handshake (`gateway-protocol.js`) never declares it. The wait
  is the tool's own: 900 seconds unless the model names `timeoutSeconds`, clamped to
  30 to 3600; it is not configurable. After it the tool returns `no_answer` and the
  agent goes on with its best judgment. An aborted run withdraws its question. Records
  live in the Gateway's memory, so a Gateway restart ends them with their runs.
- **The port's shape.** `runtimes/openclaw/openclaw-questions.js` turns the frames
  into the run events every runtime sends (`agent-runtime.js`, approvals):
  `question.requested` with `{ id, request: { questions: [{ id, header, text, options:
[{ label, description, value }], multiSelect, other }], agentId, sessionKey, runId },
createdAtMs, expiresAtMs }` and `question.resolved` with `{ id, status, sessionKey,
runId }`. Hermes's single question is a one-element list. The approvals sub-port
  lists the waiting requests (`questions()`), answers one with the values of every
  question (`answer({ id, answers })`) and, on OpenClaw, withdraws one nobody can
  answer (`decline({ id })`). A refusal says whether the question is gone
  (`answered`: `QUESTION_ALREADY_TERMINAL`, `QUESTION_NOT_FOUND`) or the answer was
  not taken (`invalid`: `QUESTION_INVALID_ANSWER`); anything else may be sent again.
- **In AgentPier.** `agent-questions.js` keeps the waiting requests in memory, by the
  chat whose `runtimeSessionKey` is the request's session, and lists them in the chat
  feed (`questions`), so every open device shows the card
  ([Live agent chat feed](#live-agent-chat-feed)). `POST
/api/assistant-conversations/:id/questions/:questionId/answer` takes `{ answers: {
<question id>: [option label or own text, …] } }` for every question, or `{ answer }`
  for a request's only question (a number picks an option). It answers 400 for answers
  that leave a question open, name several options of a single choice or an own text
  the question does not take, 404 for an unknown request, 409 `questionGone` once the
  runtime no longer waits and 503 while it is away. An option goes back as the value
  OpenClaw expects for it (`value`, else its label). A request that asks for a secret,
  a form or a file is never shown.
- **Nobody to answer.** A request from a session that is no chat of AgentPier, from an
  archived chat, or one AgentPier does not show is
  withdrawn at once, so the agent reads `no_answer` and goes on instead of waiting out
  the timeout.
- **Reconnect.** Events sent while AgentPier's connection is away are lost, so every
  ready lists what the Gateway still waits on: requests it no longer lists leave the
  chat, and ones AgentPier missed are taken up, in Telegram too.
- **Telegram.** A turn from the owner's paired chat is asked there as well
  (`follow-up-target.js`, the rule exec approvals follow): one question per notice,
  "<agent> asks (2 of 3): …" for a request of several, options numbered with their
  description. The owner's next text message there answers the question asked last
  (`telegram-ingress.js`): a number, several separated by commas for a multiple
  choice, or an own text. The answers go to OpenClaw together after the last one;
  until then the request also stays answerable in the web chat. A forwarded message or
  a file is never an answer.
- **Outside the chat.** A waiting request is read from the same store
  (`AgentQuestions#waitingAll`) by the agents' approval push
  (`application/agent-approval-events.js`: kind `agent-approval`, subject `question`,
  the first question as the preview a device at the preview level gets, cut to 140
  characters and dropped when it looks like a command, a path or a secret), by the
  agent list's activity (`assistant-activity.js`: state `waiting`, reason `question`,
  on the `agent.list` topic) and by the owner's inbox (`inbox-items.js`
  `agentQuestionItem`, on the `inbox` topic). The push goes out once per request id:
  a reconnect's listing, a request asked again and an AgentPier restart keep the id,
  and the notification service's delivery claim is stored. Nothing is sent to a
  person who looks at that chat or at the inbox. A question in a user's chat, should
  a runtime ever ask one, goes to that user's devices and never to the owner's list,
  inbox or devices (`approval-audience.js`). Hermes's `clarify` questions arrive
  through the same store and behave alike; a runtime that asks none notifies nobody.
  The question's text is never logged.
- **Who holds the tool.** `ask_user` is compiled for the owner's own agents
  (`questionTools` in `native-capabilities.js`) once AgentPier's native tools are
  ready. Never for a team member (it reports to its lead), a user agent (`lockedTools`:
  a user's chat has no question card; its entry denies the tool and the plugin's
  `/tool-policy` check refuses a call) or an agent with its own Telegram bot for other
  people (`senderLockedTools`: a third person must never be asked as the owner). It is
  in no routine's or hook run's `toolsAllow` (`routineTools`, `hookTools`), and a
  memory step's or hook's session is refused by `/tool-policy`.
- **Contract.** `tests/integration/assistant-ask-user-contract.test.js`
  (`AGENTPIER_SHELL_CONTRACT_RUNTIME`) pins this on the pinned Gateway: the event with
  AgentPier's handshake, one and three questions answered, the stopped turn, the
  30-second minimum wait, the request withdrawn for an unknown session, the listing
  after a missed event, and the tool withheld without the grant and from a
  `no-question-input` client.

## Live agent chat feed

`/api/assistant-conversations/<id>/stream?cursor=<cursor>` is a WebSocket behind the
login and the origin check of the session chat stream. The upgrade is refused with
404 for an unknown conversation (the check of the history route) and with 503 while
the agent feature is off; a logout closes the socket (1008). The client sends nothing.
The agent chat in the browser reads its messages only from this feed; the live
channel's `agent.list` topic keeps the agent list and the sidebar current (see
[Live agent list](#live-agent-list)) and carries no reply text.

- `ConversationFeeds` (`server/features/assistants/conversation-feeds.js`) keeps one
  feed per watched conversation, shared by every tab and device. An invalidation is
  debounced for 200 ms and then read once: the latest history window, exactly what
  `GET /api/assistant-conversations/<id>/messages` returns.
- `AssistantService.changed({ conversationId })` invalidates only that feed; a plain
  `changed()` invalidates every live feed. Both still publish the `change` event, which
  makes the `agent.list` topic read the list and the sidebar again. The busy paths name their
  conversation: a sent turn, the queued message, a confirmed run, a compaction, a
  routine, reminder or check-in result, and Telegram input and reply delivery. A
  run's terminal chat frame invalidates its feed directly. While a turn of the
  conversation is active (an attempt pending, accepted or running, a compaction, or a
  reply streaming), the feed also re-reads every 30 seconds. The reconciliation poll
  (every 2 s while a turn is unresolved) re-reads only the feeds whose history or
  turns changed during the pass. The team tick (every second while an agent host is
  ready, `team-scheduler.js`) calls a plain `changed()` only when the agents' database
  was written since its last pass (SQLite `total_changes()` and
  `PRAGMA data_version`) or an approval's time ran out (the list counts only
  unexpired ones, and an exec approval's expiry is written only after its grace),
  never on an idle pass.
- The window also carries `actions`: what waits for the owner in this agent's chat
  (`AssistantWorkflows.pending`), the same rows as
  `GET /api/assistants/<id>/actions` limited to approvals still awaiting a decision
  (team coding requests and members' requests in turns the agent delegated included)
  and allowed SSH commands while they run. They are read with the history, once per
  invalidation for every socket. Every write of the action store (a new request, a
  decision, an expiry, a revoked grant, a finished run) re-reads the feeds of the
  agent that owns the action and of the lead it is shown to, batched per tick of the
  event loop (`AssistantActionStore.onWrite`); the matching change event is published
  with `changed({ feeds: false })` and re-reads no other feed. The workflow pass that
  advances open actions every second publishes a change only when it wrote an action.
- `sync` frames (`{type: "sync", sequence, data}`) carry the `ChatSync` encoding of
  the session chat: a full window (the history payload plus
  `sync: {mode: "full", cursor}`) or a delta (`sync: {mode: "delta", base, cursor}`,
  `metadata` with `requests`, `queued`, `compacting`, `stale`, `nextBefore` and
  `actions`,
  `upserts` as whole rows, `removed` ids and `order` when the order changed). A read
  that changes nothing for a socket sends nothing. The baseline scope is the
  conversation, its runtime session key and the Gateway launch (`generationId`): a
  cursor from another launch, or an expired (30 minutes) or unknown cursor, for
  example after an AgentPier restart, yields a full window. Cursors are not persisted.
- `stream` frames (`{type: "stream", runId, from, text}`, without a sequence) carry
  the reply streaming now. A socket first receives a run's whole text (`from: 0`),
  then only the appended part; a rewritten reply or a new Gateway connection starts
  at `from: 0` again. The text is capped at 64 KiB; the history has the rest.
- `steps` frames (`{type: "steps", runId, steps, omitted, phase, retry, quietMs}`)
  carry what the running turn does now, and `steps-end` (`{type: "steps-end", runId}`)
  drops them when the run ends. See [Live steps and stalled turns](#live-steps-and-stalled-turns).
- `suggestion` frames (`{type: "suggestion", runId, text}`) carry the message the
  agent's runtime suggests after run `runId`; both are `null` once it is over
  (`chat-suggestions.js`). A new socket gets the current one before its first `sync`.
  It is in no history and no HTTP answer, and never goes to the owner while she reads a
  user's chat. Only Hermes sends one
  ([Suggested next message](hermes-runtime.md#suggested-next-message)).
- A socket that falls more than 2 MiB behind is closed with 1013; the client
  reconnects with its cursor. Stopping the agent feature closes every feed socket
  (1001).
- `GET /api/assistant-conversations/<id>/messages?cursor=<cursor>` (an empty cursor
  for none) answers with the same encoding, for a client that cannot keep the socket
  open.

The browser side (`web/features/assistants/useAgentConversationStream.js` on the
shared `chat-stream-transport.js`):

- The chat applies `sync` frames with the session chat's `applyChatSync`. A
  sequence gap reconnects with the held cursor; a delta on another base drops the
  baseline and reconnects without a cursor for a full window. A `stream` frame with
  `from: 0` replaces the reply text, any other `from` appends where the held text
  ends; one that does not fit reconnects, and the new socket sends the whole text.
  The streamed reply disappears once the stored reply is in the history.
- A hidden page closes the socket and a visible one reopens it with the cursor; coming
  back online reconnects at once, and so does a close with 1013. While no socket
  connects, at most three HTTP reads with the cursor stand in.
- Sending, queueing, taking back, stopping, recovering and removing a shared file
  only await their request: the feed brings the result. While the socket is down, the
  chat reads once over HTTP instead.
- The approval cards (`useAssistantActions`) and the lead's pending team coding
  requests (`useTeamCodingRequests` in `TeamApprovals`) use the feed's `actions`
  while its socket is connected: no change event reads `/actions` then, and nothing
  polls. A decided card stays hidden until the feed pushes its next state. While the
  socket is down, or with a server whose window has no `actions`, the chat follows
  the live `agent.actions:<id>` topic (the lead's team requests
  `agent.coding-requests:<id>`), which pushes every action write and expiry; only
  when the live channel is in its fallback does it poll that route. **Team › Teams**
  in the agent's settings follows `agent.coding-requests:<id>` itself (see
  [architecture](architecture.md#live-channel)).
- The chat shows the live window, the rows the window pushed out while the chat is
  open, and the pages "Earlier messages" loaded above them
  (`agent-history-view.js`), each row once. The last window of recently opened chats,
  with its cursor, stays in the page's memory (`AgentHistoryCache`): a chat opened
  again shows it at once, also offline, and resumes the feed with a diff.

### Live steps and stalled turns

AGENTPIER-184. A turn showed only "Working" for 15 minutes while its model call hung
after a tool result. The chat now shows what a turn does, says when the model stays
silent, and a silent turn ends.

What the pinned Gateway (OpenClaw 2026.10.3, re-verified on 2026.10.7) sends, pinned
by
`tests/integration/assistant-run-steps-contract.test.js`:

- Every operator connection receives the `agent` events of every run, also of runs
  it did not start (Telegram, reminders), without a capability: `item` frames of kind
  `tool` (`phase` start, update and end, `name`, `status` running, completed or
  failed, `meta`), `thinking` and `assistant` deltas, `run_status` (`starting_model`,
  and `retrying` with `retryAttempt`, `maxRetries` and `reason`), `compaction` and
  `lifecycle` (`start`, `model`, `waiting-approval`, `end`, `error`). The raw `tool`
  stream with arguments and results needs the `tool-events` capability, which
  AgentPier does not declare. `command_output` frames carry a command's output.
- An exec item's `meta` is the model's `title` argument for the call ("short
  purpose … No secrets", redacted by OpenClaw), or OpenClaw's summary of the command
  ("print text"). Other tools fill `meta` from raw arguments: a URL, a search query,
  an image prompt. On 2026.11.6 the forms are `from <path>`, `line 1-1 from <path>`
  (`lines 3-9 from`, `from line 3 in`, `first 20 lines of`) for `read`,
  `to <path> (40 chars)` for `write`, `in <path> (3 chars)` for `edit`,
  `from <url> (mode markdown)` for `web_fetch`, `for "<query>" (top 5)` for
  `web_search`, the query itself for `memory_search`, and for `browser` the page of
  an `open` or `navigate` but also the element and text of an `act`. `pdf`, `view_image` and `image_generate` add their prompt, and `apply_patch`
  has no `meta`. The contract pins `read`, `write`, `edit`, `web_fetch` and
  `browser`; the search forms come from OpenClaw's `tool-display` source.
- There is no event for "waiting for the model" between tool calls: a finished tool
  hands back to the model.
- `chat.history` returns `sessionInfo`: `totalTokens` is the context the last model
  call occupied (since 2026.11.13 its prompt plus its completion; up to 2026.11.6 the
  prompt alone, and such older sizes read as unknown after the update until the
  chat's next turn) and current only while `totalTokensFresh` is true (a failed turn
  or a compaction clears it); `contextTokens` is the model's window.

AgentPier's side:

- `RunSteps` (`server/features/assistants/run-steps.js`) turns those frames into a
  run's steps: tools with their state, and thinking. It never keeps command output,
  thinking or reply text, results or whole arguments. A step's label is the exec or
  process `meta`, at most 80 characters, and only when it reads like a title: text
  with a secret-like word (token, password, key …), an assignment, a URL, shell
  characters or a long mixed token is dropped. Since 2026-11-27 the tools that read or
  edit one thing show what they work on (`openClawStep` reads it out of `meta` as the
  step's `target`): `web_search` and `memory_search` the query, `web_fetch` and
  `browser` the page's host and path (never the query string, fragment or sign-in,
  and nothing of what the browser types or clicks), `read`, `write` and `edit` the
  file's folder and name (`…/notes/plan.md`). Control and invisible characters are
  removed, the label is cut to 80 characters, and a target with a named credential
  (`password: …`), an assignment or a random-looking run of 24 characters is dropped
  whole. Every other tool shows its localized name only: MCP tools and AgentPier's own
  tools (free arguments), `pdf`, `view_image` and `image_generate` (prompts) and
  `apply_patch`. Hermes agents show tool names only; its events name no target. The phase
  is `model` (waiting for the model), `thinking`, `writing`, `tool`, `approval`,
  `compacting` or `retrying`. A run keeps its newest 24 steps and counts the rest.
- `bindChatEvents` (`gateway-wiring.js`) hands every frame of a chat's run to
  `RunSteps`; any frame counts as a sign of life. The feed (`ConversationFeeds.steps`)
  sends the run's view when it changed and at most every 15 seconds while only signs
  of life arrive, with `quietMs`, the time since the last one. A new socket receives
  the views the service holds. Steps follow the reply's privacy: the owner reading a
  user's chat under her opt-in only receives the steps of a run that answers what she
  wrote since then, and without the opt-in he has no socket at all. A user's own app
  receives all steps of her chats.
- A turn that sends no event for 15 minutes while it waits for the model (`model`,
  `thinking`, `writing` or `retrying`) is aborted with `sessions.abort` and fails with
  `failure: "stalled"` (`run-stall-guard.js`, checked by the 2 s reconciliation poll).
  A running tool, an exec approval and a compaction are never stalled: they report
  nothing until they end and have their own limits. Only runs this AgentPier process
  observed are guarded; after a restart the run budget still applies, and after a
  Gateway reconnect a run counts again only once it sent a new frame (frames, its end
  among them, may have been lost). The guard re-reads the run's phase and quiet time
  right before the abort and the attempt's state after it: a reply that ended the run
  meanwhile keeps the turn, and a reconciliation that sees the aborted run first still
  records `failed`/`stalled` (the run is marked in `runFailures` before the abort).
  Each abort, and each abort that fails, is logged with the attempt or run id only.
- OpenClaw's own limits apply unchanged, so AgentPier compiles no timeout: the model
  idle watchdog aborts a model stream that sends nothing for 120 seconds (cloud
  providers, the ChatGPT accounts' `openclaw-native-codex-responses` transport
  included; `models.providers.<id>.timeoutSeconds` replaces it), retries it a few
  times with growing delays (each retry a `run_status` event) and then ends the turn
  with a `chat` error of `errorKind: "timeout"` (2026.11.6 publishes it once the run's
  end is persisted, which can be after `agent.wait` answered). The run budget
  `agents.defaults.timeoutSeconds` (48 hours, **Agent service › Advanced settings › Time limit per task**)
  bounds the whole turn. A turn that failed for want of an answer keeps
  `failure: "timeout"` on its attempt (`run-reconciler.js`).
- The history window carries `longChat: true` when the last model call read at least
  60 % of the model's context window (`sessionInfo.contextTokens`), or 100,000 tokens
  when the session names no window (`longContext` in `conversations.js`), unless its
  person hid the hint (below). Providers cache prompts, so a long chat mostly costs a
  slow first reply after a pause (the cache expired) and older details the model
  misses, which is what the hint says. The owner reading under a user's opt-in never
  receives it: it measures her earlier messages too.
- Summarize now and Hide (AGENTPIER-186, `server/features/assistants/long-chats.js`;
  the browser asks first with a confirmation, `web/features/assistants/SummariseConfirm.jsx`):
  `POST /api/assistant-conversations/:id/compact` (the owner's own chats; the privacy
  guard answers 404 for a user's chat, opt-in or not) and
  `POST /api/me/conversations/:id/compact` (her own chats; another person's is the
  unknown-route 404) call OpenClaw's `sessions.compact {key}` for the chat's own
  session and answer `{compacted: true}` once it is done, or `{compacted: false,
running: true}` after ten minutes while it still runs (below). The key, the chat, its main
  role and every delivery bound to it stay. Refused for a chat that takes no turns
  (404, as for a send), an archived chat (409 `CHAT_ARCHIVED`), and while a turn runs,
  a message waits or team work reports into it (409 `CHAT_BUSY`, also when the Gateway
  answers `has an active run` or `has queued work`). OpenClaw's `compacted: false`
  (for example `reason: "Already compacted"`) is 409 `CHAT_COMPACT_NOTHING`; any other
  Gateway refusal is 502 `CHAT_COMPACT_FAILED` and
  are logged with the chat id, the Gateway code and its error class only (never its
  text, which may name host paths); a Gateway that went away is 503. A request while one runs joins it, so a double click
  compacts once. While it runs, the chat counts as busy (`busyChats`): a send answers
  409 `active` and the composer queues instead (queued dispatch skips the chat without
  a retry backoff, and the compaction's end sends the message at once), archive and
  delete answer `CHAT_BUSY`, maintenance, backups and runtime updates see
  `ASSISTANT_WORK`, the logout of the agent's model account answers 409 `active`,
  and the history carries `compacting: true`, so the chat shows the compaction status
  without a turn. OpenClaw 2026.10.3 runs the summary inside
  `runExclusiveSessionLifecycleMutation("compact")` and holds the session's lifecycle
  lock until it committed; a `chat.send` meanwhile waits for it, so a send would only
  time out and turn uncertain. A large history can take longer than the ten minutes
  the request waits (AGENTPIER-190, `compactTiming` in long-chats.js): the request
  then answers `{compacted: false, running: true}`, never a failure, and the chat
  stays compacting until the Gateway ended the summary. The end, whatever it was, is
  the `sessions.compact` answer: the call stays open up to 60 minutes, and every
  answer maps to one outcome (`compactOutcome` in
  `server/features/assistants/compaction-watch.js`). OpenClaw answers a summary that failed
  (provider or auth error, abort, context-engine failure) as a successful call with
  `ok: false`: that is a failure (502 `CHAT_COMPACT_FAILED`). An active run is a
  refusal (409 `CHAT_BUSY`); the call carries only its reason text, "manual compaction
  unavailable while another embedded run is active", since sessions-compact forwards
  no `failure`. Only `ok: true, compacted: false` or its preflight's "Already
  compacted" / "Nothing to compact" reasons mean nothing was left (409
  `CHAT_COMPACT_NOTHING`). Logs name a short code for such answers (`ok_false`,
  `active_run`), never the reason text. A dropped call is logged with its code. A chat deleted while its summary runs ends that run: no notice, no queued dispatch, no further polls. 2026.10.3 exposes no
  per-session lifecycle state to a read-only call, and its `session.operation`
  events reach only connections subscribed to every session's changes, so neither is
  used. A dropped connection loses only the call (`CLOSED`): if the runtime still
  runs the same Gateway (state `ready` or `reconnecting`, same client and launch), a
  new compaction marker in `chat.history` shows the summary's success (polled every
  30 seconds; the newest marker is read before `sessions.compact`, and if that read
  fails, a marker written since the summary began counts). Any other end leaves no
  marker, so this wait lasts ten minutes at most and then ends as `unknown`; before
  the request answered, it answers that the summary runs. A Gateway that is gone,
  stopping or failed ends the summary at once (before the answer: 503). Failing
  reads are logged once per summary with their code only. An end after the
  request's answer is logged with the Gateway's code and error class and is the
  history's `compactOutcome` (`failed`, `nothing`, `busy`, `interrupted` or
  `unknown`), which the chat shows as a notice until the next summary or a turn the
  person wrote after it showed (a message queued during the summary, even if edited,
  goes out without clearing it); a successful one shows its compaction marker
  (`tests/integration/assistant-manual-compact-contract.test.js` records the answers
  and the marker). The state lives in memory: an AgentPier restart frees
  the chat. Every end publishes `change` and dispatches a queued message once. Afterwards `sessionInfo.totalTokensFresh` is false until the next
  turn, so `longChat` drops, and `chat.history` keeps the earlier messages and adds the
  usual compaction marker. `sessions.compact` itself runs no pre-compaction memory flush
  (that runs only before a turn, `agent-runner-memory`), so for an agent that may write
  memory (`MemoryStep.eligible`: **Remember information** on and the write guard live; a
  shared agent's step writes its shared memory) the request first runs the memory step
  (see the write guard above). The outer job is registered at once, the request answers
  `{compacted: false, running: true}` as soon as the step starts, and the history
  carries `compacting: "memory"` during the step (the chat shows "Saving memories before
  the summary …" and "Saving memories" in
  the header) and `true` during the summary. Any step result but a saved one (failed,
  refused, timed out, interrupted, completed without an admitted memory write, or a
  summary that failed after it) still leads to
  the summary and sets the separate history field `memoryNotSaved: true` next to
  `compactOutcome` ("No memories were saved before the summary."); if the chat is
  still busy afterwards the summary ends with `busy` next to that note. Other sends
  are refused (409) for the whole job. `POST …/long-chat-dismissal` (same routes and
  refusals) reads the session's current `totalTokens` and stores it per person and
  chat under admission, after checking again that the chat still takes turns
  (`assistant_long_chat_dismissals`, private in backups; a deleted chat forgets it). A
  session without a size stores nothing and answers `{dismissed: false}`; a Gateway
  refusal of the read is 502 `CHAT_HINT_FAILED`, a Gateway that went away 503. The
  hint stays hidden until the context reaches that size plus half of it or plus
  50,000 tokens, whichever is smaller (`reappearsAt`). A successful summary forgets
  the hidden hint, and so does a context read smaller than the hidden size (OpenClaw
  summarised it on its own): a chat that grows long again shows the hint. Verified live on the pinned runtime with a
  real local model: refusal during a run, a 109 s compaction (21,277 → 15,512 tokens)
  with one summary model call and no OpenClaw flush, the marker, `Already compacted` on a
  second call and an intact follow-up turn.

| Hint               | Dismissed by                                              | Returns when                           |
| ------------------ | --------------------------------------------------------- | -------------------------------------- |
| Long chat          | `…/long-chat-dismissal`: stores the session's token count | Context grows by half or 50,000 tokens |
| Another model used | `…/model-hint-dismissal`: stores the pair of families     | The agent moves to a different family  |

The chat (`web/features/assistants/AgentRunState.jsx`, owner's chat and user app
alike) shows the phase or the running tool with its label below the turn, the steps
collapsed under "N steps", and from three quiet minutes while the turn waits for the
model "No answer from the model for N minutes." with **Stop** and **Try again**. Try
again stops the turn and sends "Please continue where you stopped." as the person's
own message; a turn that failed with `timeout` or `stalled` says the model did not
answer in time and offers **Try again** too. A queued message replaces Try again: it
goes out once the turn ends. While no turn runs, a long chat says so with **Summarise
now** and **Hide** where the person can act ([What the agent is doing](agents.md#what-the-agent-is-doing)).

## Live agent list

The agent list that the sidebar, the agents page and the settings read travels on the
live channel (`GET /api/live`, see [Live channel](architecture.md#live-channel)) as the
owner-only topic `agent.list`, as diffs instead of a full `GET /api/assistants` per
`change` event in every tab. It replaced the `/api/assistant-events` server-sent event
stream, which no longer exists (404).

- `agentListTopic` (`server/features/assistants/live-topics.js`) reads the
  `GET /api/assistants` body plus `runtime`, the `GET /api/assistant-runtime` answer.
  Every `change` or `runtime` event of the agent services reads it again; the live hub
  shares one read among every tab and device, debounces a burst (150 ms, at most 1 s)
  and pushes only a list that changed. Agents switched on or off replace the services:
  the topic binds to the new ones and reads again. Without agent services it refuses
  like the routes (404 off, 503 not running), marked as expected, so nothing is
  logged and the browser reads the route once to show its answer.
- The list becomes `ChatSync` rows (`listRows`, `server/features/live/live-rows.js`):
  one row per item of an array whose items have unique ids (`assistants/<id>`,
  `conversations/<id>`, ...), one per key of an object (`activity/<agentId>`, ...),
  and one for any other section; the metadata `shape` names each section's kind, so
  empty sections survive. A subscription gets a `snapshot`, later changes a `delta`
  (`upserts`, `removed` and `order`) onto its cursor; a reconnect resubscribes with
  the cursor it holds and gets a delta, or the whole list for an unknown cursor (row
  baselines live 30 minutes in the hub and are not persisted). A list over 1 MiB is
  sent as `stale`, and the browser reads it over REST.
- The browser (`AssistantsRoot.jsx`) follows the topic with `startLiveTopic`
  (`web/lib/live/live-topic-reader.js`); `applyListSync` rebuilds the list, and
  sections without changed rows keep their identity, so views keyed on one (the
  teams, for example) do not reload. Its REST reads take `GET /api/assistants` and
  `GET /api/assistant-runtime` together (the topic's `sections`): after `stale`, in
  the channel's fallback, when the topic is refused, coming back online, and after
  the owner's own actions that call `refresh()`; a push that arrives during such a
  read is newer and stays. Each applied list is also handed to the views that read
  their own data on agent changes (an agent's waiting actions while its chat feed is
  down) as a `change` event.

## Chat attachments (2026-10-13)

The owner can attach up to five files of at most 10 MB each to a message in the
agent chat, to the lead agent and in the direct chat with a team member: "+" >
"Attach file, image or video", paste or drag and drop. Accepted are JPEG, PNG, WebP,
GIF and HEIC images, PDF and UTF-8 text files with a known text or code extension, and
videos (see below). The server decides by the bytes, never by the name or the browser's
type.

- **Storage.** Each file is uploaded when it is picked and copied into
  `attachments/` of the receiving agent's own workspace under a generated name
  (`<date>-<time>-<random>-<safe name>`), mode 0600. A Hermes agent's copy goes to a
  folder of that chat alone, `<assistants>/chat-files/<agent>/<chat>/`, outside its
  work folder, and its row carries `chat: true` (`chat-file-folders.js`,
  [Hermes chat files](hermes-runtime.md#chat-files)); every rule below applies to
  those folders alike, each level checked as a real directory at its real place. The folder must be a real
  directory inside the agent's real workspace; a link there refuses the upload. The
  index (name, type, size, request) lives in the assistants database, never in the
  workspace. Unsent uploads expire after a day, and a page that is closed or reloaded
  discards its own. The page keeps each chat's unsent files with its text draft
  (`assistant-drafts.js`, `agent-attachment-drafts.js`) when the chat is left; on
  return it checks each one with `GET …/conversations/:id/attachments/:file`, which
  restarts its day or answers `attachmentNotFound` (404) for a file that expired or
  whose copy is gone. A conversation keeps at most 20 unsent uploads; a further one
  replaces the oldest, so files abandoned elsewhere never block a new message. Each
  agent holds at most 1 GB or 1000 files there. On a shared agent of users each
  chat's files stay with that chat: the team plugin asks AgentPier
  (`/attachment-policy`, `attachment-access.js`) for every `read`, `memory_get`,
  `pdf`, `image`, `image_generate`, `write`, `edit` or `apply_patch` call naming
  `attachments/` (also as a `file://` URL, judged both as written and as the
  percent-decoded path OpenClaw reads, `file-urls.js`), which allows only files indexed for the calling chat (its turn's, a
  routine run's or the session's own), and `agentpier_share_file` refuses another
  chat's file with `SHARE_NOT_FOUND`. What OpenClaw keeps beside the uploads names
  no chat: a channel's photo it stages under `media/inbound/openclaw-staged-<uuid>/`
  of the workspace (OpenClaw stages chat images there too), and its
  media store `<state>/media/` (an image above 2 MB that the pinned Gateway offloads
  and names in the prompt as `media://inbound/<id>`, browser screenshots, created
  images), which every agent shares and which OpenClaw's `image` and `pdf` tools read
  even with `tools.fs.workspaceOnly` (`resolveMediaToolReferenceAccess`). On a shared
  agent the same calls naming a `media/inbound/` folder (any path through one, in any
  case), a `media://` reference or a path into the media store (`<state>/media/`,
  relative paths resolved against the workspace) are refused for every chat
  (`team-plugin/attachment-guard.js`, asked as `media/inbound`, which
  `attachmentsAllowed` admits only on an agent that is not shared); other read roots
  OpenClaw grants, such as its skill folders, and web and `data:` URLs pass.
  `agentpier_share_file` and browser uploads refuse staged inbound media as well.
  The Gateway also loads every local image a prompt names (`./…`, `../…`, `/…`, `~…`,
  a drive letter or a `file://` URL ending in an image extension) into the model's
  input itself, from anywhere in the workspace and without a tool call
  (`detectAndLoadPromptImages`; no setting turns it off). For an agent shared with
  users the adapter sends every prompt, a chat turn (the owner's chat included) as
  well as a reminder's, routine's, hook's or check-in's job, with a word joiner
  (U+2060) before each such path, which ends OpenClaw's match
  (`runtimes/openclaw/shared-prompts.js`, `prompt-image-paths.js`, applied where
  `runtimeFor` resolves the agent). The model still sees the image of its own turn,
  which OpenClaw loads from the turn's attachments, and reads its copy in
  `attachments/`; editing an image the agent created earlier by its store path is
  refused there. When the agent deletes a sent copy,
  the chat history keeps the message and names that file as no longer available
  (`unavailable: true`, no link).
- **Delivery.** `sessions.send` carries the owner's text followed by a note that
  names each saved copy by its workspace-relative path (a Hermes agent's by its
  absolute path in the chat's folder, which the note's header names), so the agent
  can read it with its tools. Images the agent's model accepts also travel inline as `attachments`
  (OpenClaw's `ChatAttachmentSchema`: `type`, `mimeType`, `fileName`, base64
  `content`); the pinned Gateway refuses inline images above 6 MiB, and AgentPier
  keeps all inline images of one turn below 15 MiB so the RPC frame fits. HEIC is
  converted to JPEG in browsers that can decode it (Safari); otherwise it stays a
  workspace file. Image input comes from the model: endpoint models declare it, ChatGPT
  accounts have it, and an OpenRouter model has it when OpenRouter's catalog lists
  `image` among its `architecture.input_modalities`. AgentPier then compiles that
  model with `input: ["text", "image"]`, which the Gateway's `modelSupportsInput`
  reads; every other model gets `input: ["text"]`, and the Gateway describes images
  instead. A model outside the catalog stays text-only. The list is always written:
  2026.11.13 reads it before a turn (`configuredModelSupportsNativeVideo`), and a
  configuration written into the Gateway's start runs without the defaults that
  would fill it, so a model without one failed its next turn. The composer says so
  before sending when the agent's model cannot see images.
- **History.** OpenClaw keeps the sent text; the history strips the note again and
  returns the files by id. Thumbnails and downloads are served by
  `GET /api/assistant-attachments/:id` behind the login, with `nosniff`, a sandboxed
  content policy and no file system path. Uploads and reads are rate limited.
- **Untrusted names.** File names lose controls, invisible formatting (bidi,
  zero-width) and line separators, are NFC-normalised and cut by whole characters
  within 200 UTF-8 bytes. The note quotes each path as a JSON string and tells the
  agent that names and contents are untrusted data, not instructions.
- **Copies on disk.** Each copy is created by descriptor (`O_EXCL|O_NOFOLLOW`) and
  written only after its inode is proven to be in the checked folder. The index keeps
  its size and SHA-256 (not its inode: Linux reuses inode numbers at once and a restore
  assigns new ones); reads and inline delivery refuse changed, hard-linked or grown
  files and check the inline limits on the bytes read. JPEG and WebP above
  80 megapixels are refused like PNG and GIF. The quota counts the folder itself, and
  index rows whose copy is gone are dropped.
- **Backups.** Copies in `attachments/` and their index are part of runtime update
  snapshots; all copies, a Hermes agent's chat folders included, are part of host
  backups only with history and a passphrase, sealed (see
  [backups](backups.md#what-a-backup-holds)).
- **Clearing (2026-10-18).** `GET /api/assistants/:id/attachment-usage` returns the
  folder's (and a Hermes agent's chat folders') entries and regular-file bytes against
  the limits (`files`, `bytes`,
  `maxFiles`, `maxBytes`, and `capped` once a count stops at 5000 entries).
  `DELETE /api/assistants/:id/attachments`, behind the owner login and the
  admission queue, empties the folder: open video uploads end with their partial
  copies, the folder (and `chat-files/<agent>/`) is removed, unsent index rows are deleted (a queued message
  naming them fails and says so), and sent rows are marked gone, so their messages
  keep the file name as unavailable. Shared files (`shares/<agent>/`) are a separate
  store and stay. The clear is audited as `assistant.updated` with kind
  `attachment-clear`, the entry count and the bytes, never file names. Overview ›
  Chat attachments in the agent settings offers it after a confirmation.
- **Replaced folder.** An agent that puts a link, a file or anything else that is not
  a directory in place of `attachments/` blocks every upload. When the agent's own
  workspace is still a real directory at its real place, usage reports `unsafe: true`
  with 0 files and 0 bytes (the settings explain it), and clearing removes that entry
  itself; the next upload creates the folder again. Any other unsafe storage, such
  as a linked workspace, stays refused.
- **Removal by verified folder.** Clearing and `purge` never delete through a path
  alone. The checked folder (device and inode from the folder check) is first renamed
  into `<assistants>/attachment-trash/`, a private directory outside every workspace;
  rename moves the name itself, never a link's target. Only if the moved entry is still
  that directory is it removed there, out of the agent's reach, where entries are
  unlinked and never followed. A non-directory in the folder's place is unlinked in
  the trash, never what it points to; one that turned into a directory since the check
  is put back. A link or another directory swapped in since the check
  is renamed back untouched and the request fails with `attachmentStorageUnsafe`.
  The share store's `purge` uses the same removal. The trash is runtime-only and
  never part of a backup, sealed or not.
- **Limits.** Agents cannot be deleted today (only archived), so the copies follow
  the workspace; `AgentAttachments.purge` removes an agent's folders and index for a
  future deletion path. OpenClaw also stages inline images it receives under `media/inbound/openclaw-staged-<uuid>/`
  of the workspace, so such an image exists twice; an image above 2 MB is also
  offloaded to its own media store (`assistant-attachments-contract.test.js`).

### Chat videos (2026-10-18)

The owner can also attach MP4, QuickTime (MOV, as iPhones record in HEVC or H.264)
and WebM videos of up to 200 MB (`agent-video-types.js`, `agent-video-uploads.js`).

- **Recognition.** A video is recognised by its first bytes: an `ftyp` box whose
  major brand is `qt  ` (QuickTime) or an MP4 brand (`isom`, `mp42`, `M4V `, …),
  or, failing that, a compatible brand of either; HEIF brands (`heic`, `mif1`,
  `msf1`, …) stay images. WebM needs an EBML header with DocType `webm`; other
  Matroska files are refused. A completed MP4 or MOV must contain its `moov` box;
  otherwise it is refused and its copy removed.
- **Chunked upload.** `POST /api/assistant-conversations/:id/video-uploads?name=&size=&upload=`
  carries the first chunk and announces the full size; `PUT
…/video-uploads/:upload?offset=` carries the next ones, each at most 8 MiB and
  streamed to disk, so no request meets Node's five-minute request timeout and no
  video is held in memory. The copy is created by descriptor like every attachment
  (`O_EXCL|O_NOFOLLOW`, proven before the first byte) and the chunks are written
  through that descriptor at their offsets. A chunk at the wrong offset gets a 409
  naming the received length, so the composer resumes there; more bytes than
  announced, or a larger chunk, end the upload. The SHA-256 is computed while the
  chunks arrive. Only the completed, checked copy is indexed as a staged attachment,
  making room among the conversation's unsent files like any upload.
- **Retries.** The page chooses the upload id (a UUID), so every chunk can be sent
  again when its reply is lost: a repeated first chunk continues the upload, and for
  ten minutes a finished upload's id answers with its staged file. The composer has
  no fixed request timeout for video chunks; it gives up a chunk after 60 seconds
  without progress and retries it up to three times, and any progress resets that
  budget.
- **Housekeeping.** An upload idle for ten minutes is removed. An agent has at most
  three open uploads; a fourth takes the place of one without a chunk for two
  minutes, or is refused with 429 while all three are moving. Entering maintenance
  (backup, restore, update) drops every open upload with its partial copy. Copies a
  crash or restart left half-written (AgentPier-named files without an index row,
  untouched for ten minutes) are removed at startup and before every quota check.
  Videos still arriving count with their announced size against the per-agent quota
  (1 GB, shared with all other attachments).
- **Metadata.** Duration and display size come from the container without decoding:
  `mvhd` and the video track's `tkhd` (a quarter-turn matrix, as iPhones write for
  portrait videos, swaps width and height) or WebM's `Info` and `Tracks`. The note
  names them, for example `(video/quicktime, 12.3 MB, 0:42, 1080x1920)`, and adds a
  line that the agent cannot watch videos directly.
- **No video understanding.** OpenClaw 2026.10.3 can describe inbound video through
  `tools.media.video` with Google, Moonshot or Qwen (50 MB default), but AgentPier
  configures no such provider, and an RPC frame carries at most 25 MiB. Videos
  therefore never travel inline and no keyframes are extracted (no ffmpeg is
  provisioned).
- **Playback.** `GET /api/assistant-attachments/:id` serves a video inline with its
  type, `nosniff` and the sandboxed content policy, and answers `Range` requests with
  206 (Safari plays nothing otherwise) or 416. Its bytes are checked against the
  recorded size and SHA-256 once per file identity (device, inode, size, change
  times), so a seek does not hash 200 MB again. The app's content policy needs no
  `media-src`: `default-src 'self'` covers the route. The chat shows
  `<video controls playsinline preload="metadata">` without a server-side poster; a
  `#t=0.001` media fragment makes Safari draw the first frame.
- **Download.** `?download=1` on the same route answers with
  `Content-Disposition: attachment` and the file name, also for a video, audio or
  image otherwise served inline, and without a `Range` header sends the whole file
  (200 with its `Content-Length`; `HEAD` gives the length alone). The download
  button beside every video, audio and file in the chat
  (`AgentMessageAttachments.jsx`) links there through `FileLink`: a plain
  `download` link in a browser, which streams to disk without buffering; in the
  iPhone or iPad home-screen app the share sheet, or a separate window for a file
  over 50 MB, because the native players there offer no download.
- **Not yet.** Telegram videos are not received.

### Files agents share (2026-10-17)

`agentpier_share_file {path, caption?, projectId?}` is compiled into every
non-archived agent's `tools.allow`, team members included, into a routine's
`toolsAllow` and into every hook run's. The owner decided that an agent may always
send him files (AGENTPIER-274, `owner-shares.js`), so the share depends on no turn
origin and on no proof of a background command. The bridge serves it:

- in a turn with an active attempt, into that turn's chat;
- in a bound routine's run session (as for SSH), into the routine's chat;
- in a hook event's session, while the event runs and after it settled (OpenClaw's
  follow-up of a command the hook run started), into the agent's main chat only,
  never to Telegram; the request is `hook:<event id>`, and project folders are the
  hook's own, as its rights resolve now;
- in any other run of the owner's own chat without a turn (OpenClaw's follow-up
  after a background command, also one started by a previous follow-up, or after a
  member's result; a check-in), into that chat. The share counts as the chat's
  latest turn (its request names the file). It also goes to Telegram exactly when
  that run's text reply does: `followUpTelegram` (`follow-up-target.js`), so only
  when the chat's latest turn is a `telegram` turn of the agent's paired, enabled
  chat that writes into this conversation with the same ids.

A share in a session without a turn adds `via: "agent-run"` to its `assistant.sent`
event. `owner-shares.js` (`turnlessBinding`) decides these bindings for
`TeamBridge.prepare` and re-checks them on every step.

The owner's own chat is one of an active agent that serves no restricted users
(`isUserAgent`), without a `userId`. A user agent shares only in a turn or a
routine's run, by that turn's rules; a sender bot's session and a memory step never
share. A settled hook's session serves no other bridge tool. The share goes to `AgentShares`
(`agent-shares.js`). While AgentPier is in maintenance or recovering it refuses. Its
result tells the agent who sees the file now: the owner, or in a user's chat the
person who asked, never the owner.

- **Source.** `path` is relative to the agent's workspace or absolute inside it. The
  roots come from `shareRoots()` (`agent-share-source.js`): the agent's own
  workspace, which must not itself be a link. With `projectId` the root is a project
  folder instead (AGENTPIER-123), and read access suffices
  (`AgentProjectFiles.shareRoot`). For the owner's chat that is every folder the
  agent holds now (its own and its lead's standing shares, or a task member's
  grant), in every turn, plus what the turn itself reaches
  (`AssistantWorkflows.context`, for example a lead task's own shares). A routine's
  run reads its routine's folders, a hook's session the hook's (also after its event
  settled; none once the hook is paused or deleted), and a restricted user's
  turn only what that turn may use. The path is first resolved with `projectTarget`
  (never `.git`, links out of the folder or AgentPier's data directory; links that
  stay inside it are resolved, as for folder reads), and the read walks every folder
  again refusing the data directory by device and inode (`refuseDirs`), and the
  audit event names the project. Below the root no component
  may be a symbolic link (even one pointing back inside). Every folder on the way is
  checked with `lstat` (a real directory), then the file is opened without following
  any link (`project-open.js`: `O_NOFOLLOW_ANY` on macOS, the descriptor's own path
  in `/proc/self/fd` on Linux) and must be a regular, non-empty file of at most
  25 MiB with a single hard link. A folder that an agent with a shell swaps for a
  link after the checks is refused by that open, on both platforms; the bytes are
  read through the descriptor. A path in the wrong case is a missing file. Refusals return a stable code and an English reason to the model
  (`SHARE_OUTSIDE`, `SHARE_NOT_FOUND`, `SHARE_TOO_LARGE`, `SHARE_EMPTY`).
- **Store.** The copy goes outside every workspace, into
  `<data>/assistants/shares/<agent id>/` (mode 0700; `SharedFiles`,
  `agent-share-store.js`), written by descriptor like an upload. Shares have their own
  budget per agent, 1 GiB or 2000 files, separate from the owner's uploads; a copy
  expires after 90 days (no longer served, removed by an hourly sweep), and a full
  store gives up its oldest copies. Its type is decided by the bytes: JPEG, PNG, WebP,
  GIF, HEIC and PDF keep theirs; MP4, QuickTime and WebM videos and MP3, Ogg, WAV,
  FLAC and M4A audio are served inline a byte range at a time (`openMedia`, checked
  once by size and SHA-256 per file identity, like the owner's videos) and play in the
  chat; anything else (text, CSV, office files, archives) is stored as
  `application/octet-stream` and only ever downloaded. In the installed home-screen
  app (`display-mode: standalone`, `web/lib/standalone.js`) no file link navigates:
  `FileLink` and `saveBlob` fetch the file and hand it to the share sheet, or open a
  separate window without file sharing. The index row in
  `agent_attachments` names `share:<request id>` (`share:routine:<run id>` for a
  routine, `share:hook:<event id>` for a hook; a run without a turn names the chat's
  latest request) as its request, so no delivery, claim, history note or upload quota of an
  owner turn ever picks it up. The owner deletes a copy with
  `DELETE /api/assistant-conversations/:id/shared-files/:file` from a chat that shows
  it; every message showing it is then marked gone. Copies and index are part of host
  backups.
- **History.** `AgentAttachments.sharedFor` adds one agent message per shared file to
  the history page it falls into (`withSharedFiles`), at the time it was shared, with
  the caption as text and the file in `attachments`; `shared: true` marks it, and
  `unavailable: true` replaces the file when the copy is gone. A change event makes
  the open chat read it at once, also while the turn still runs. The browser's
  history cache keeps it while AgentPier is unreachable.
- **Members.** A member's file joins the member's chat. For a lead's question or task
  (`lead-request`) and a team assignment (`team-member`) a second index row shows the
  same copy in the lead's chat, with `from` set to the member's name.
- **Telegram.** When the turn came from the paired owner chat (`telegram` context),
  or a member works for a lead turn that did (its context's `telegram`), the share is
  queued as a durable outbox notice of kind `file` for that chat, while the chat and
  user still match. The worker reads the copy back by its recorded size and SHA-256
  and uploads it as `multipart/form-data`: `sendPhoto` for JPEG, PNG and WebP up to
  10 MB, `sendDocument` otherwise (up to 50 MB); a photo Telegram refuses outright is
  sent once more as a document. The caption is plain text, at most 1,024 characters.
  `TelegramClient.upload` admits only these two methods; every other method stays
  JSON-only. The caption is stored with the outbox entry, apart from the text the
  activity list shows. A file gone before delivery ends as `FILE_UNAVAILABLE`. A
  routine's run sends to the chat its routine delivers to; a run without a turn of
  the owner's chat follows `followUpTelegram` (above); a hook's session never sends. Each share writes an
  `assistant.sent` audit event with `kind: "share"`.

### Agent pinboard (2026-11-07)

`agentpier_pinboard {action, ...}` is compiled beside `agentpier_share_file` into every
non-archived agent's `tools.allow`, team members included, into a routine's `toolsAllow`,
into every hook run's tools (`agent-hook-rights.js`) and into the Hermes grants
(`native-capabilities.js`). The bridge serves it as the `pinboard` action
(`team-bridge-actions.js`, an owner file action like `share_file`, so a turn without an
active attempt, a routine's or hook's run and a follow-up bind as they do for a share) and
hands it to `AgentPinboard` (`agent-pinboard.js`). Actions: `list`, `create_list`,
`update_list`, `pin` (`listId`, `path`, optional `projectId`, `name`, `note`), `unpin`
(`entryId` or `name`), `reorder`, `archive_list`, `reopen_list` and `delete_list`. The
agent's reply to `pin` names who sees the list; a pin to an archived list reopens it.

- **Links, not copies.** `pin` resolves the file with the share rules of the calling
  turn (`openPinned` in `agent-pinboard-files.js`, `agent-share-source.js`) and stores
  only the root, the resolved relative path and a file identity (size, modification time
  in nanoseconds, inode, and a SHA-256 for files up to 1 MiB; a file that shrinks while
  it is hashed is refused with a conflict). The owner's reads
  (`GET /api/assistants/:id/pinboard`, the file route) validate it again every time:
  root, no symbolic link on the way, `openInside` with `O_NOFOLLOW`, one hard link, a
  regular file, never `.git` or the data directory, and the project grant still held;
  the bytes stream from the checked descriptor (`sendFileRange` answers `Range`
  requests). A failure marks the entry unavailable and answers 404 without a byte. NEW
  compares the identity with the one the owner last saw: an atomic rewrite keeps the
  path and raises the entry's version; a touched file whose content hash is unchanged
  is not NEW. Pinning under the same **name** again replaces that entry in place (path,
  note and version); the same path under another name adds a second entry.
- **HTML pages.** A pinned `.html`/`.htm` file within `MAX_ATTACHMENT_BYTES` (10 MiB)
  has the kind `page` (`pinType`; an entry stored as a download before is classified
  again on the next read, without a NEW mark). The file route still only downloads it.
  The reader shows it in an `<iframe sandbox="">`, which grants none of the sandbox
  permissions: no scripts, no forms, popups, downloads or top navigation, and no
  `allow-same-origin`, so the frame has an opaque origin rather than AgentPier's. Its
  requests therefore carry no `SameSite=Strict` session cookie and arrive cross-site.
- **Page grants.** `GET /api/assistants/:id/pinboard/entries/:entryId/page` (owner,
  privacy guard `agent`) answers `{ url }`: `/api/pinboard-pages/<grant>/<file name>`.
  The grant (`agent-pinboard-pages.js`, 32 random bytes, in memory) names that entry,
  the owner session that asked and the client that asked (`pageClient`: the host
  branch, and the `Tailscale-User-Login` on the Tailscale branch or the remote address
  on the others). It lapses after 30 idle minutes, one hour, a restart or 256 newer
  grants; the reader asks for a new one whenever it opens the page or **Back to the
  page** is pressed. The page route (`routes/pinboard-pages.js`) is mounted ahead of
  the session check; `authorizeRequest` admits cross-site `GET`/`HEAD` (and the origin
  `null` of a font fetch) on that path only, keeping the Host checks. A request with an
  unknown grant, or from another client, answers 404 before any limit is counted; a
  known grant may make 1200 requests a minute (`PAGE_REQUESTS_PER_MINUTE`, its own
  bucket, so the owner's read budget is untouched). Each request checks again that the
  grant's session is still an owner's signed-in session, that the owner may read the
  agent (owner privacy window), that the entry is still a readable page, and opens the
  requested file with the entry's share rules; when the chat that admitted the pin is
  gone, neither chat uploads (`attachments/`) nor OpenClaw's inbound media are served.
  A response in flight ends when its session ends or the privacy window closes.
- **Page files.** Paths resolve below the page's folder only: no empty, `.`/`..` or
  hidden segment, no encoded slash, backslash or control character, at most 32
  segments. Served types: HTML pages and CSS (as UTF-8) by name, fonts by name and
  their first bytes (`wOFF`, `wOF2`, `00 01 00 00`, `OTTO`, `true`), PNG/JPEG/GIF/WebP
  images, video and audio by their bytes; SVG and everything else answer 404, like
  every refusal. Every response carries the page policy `PAGE_CSP`
  (`default-src 'none'`; images and fonts from `'self'` and `data:`, styles from
  `'self'` and inline, media from `'self'`; `frame-ancestors 'self'`,
  `form-action 'none'`, `base-uri 'none'`, `sandbox`), nosniff
  (`X-Content-Type-Options`), `Referrer-Policy: no-referrer` and no
  `X-Frame-Options`. Fonts add `Access-Control-Allow-Origin: null`, which Chromium
  needs for the CORS fetch from the opaque origin (WebKit loads them either way). The
  app's own policy (`default-src 'self'`, which frames fall back to) keeps the frame
  from loading external addresses. AgentPier injects nothing into the page. The tool
  description tells agents to wrap an image in a link to its own file so the owner can
  enlarge it.
- **Project pins from hooks and routines.** A pin resolves a project folder with the
  grants of the calling run (as `agentpier_share_file` does), but the owner's reads use
  the agent's standing grants only. A project pin made in a hook or routine run with
  that run's own folders therefore reads unavailable unless the agent also holds a
  standing grant for the project.
- **Limits.** 50 open lists per agent (archived ones do not count) and 100 entries per
  list. The Markdown reader reads at most 512 KB (`MARKDOWN_PREVIEW_MAX_BYTES`); an HTML
  page and its images, styles and fonts are shown up to 10 MiB each; no other size limit
  applies.
- **Owner only.** Every action, not only `pin`, is refused with `PINBOARD_OWNER_ONLY`
  (HTTP 403) in a restricted user's chat turn and on a user's own agent
  (`userAccess.mode === "own"`, whose tool grants omit it); this is stricter than the
  design, which refused only `pin`, and also keeps the owner's list titles out of user
  chats. The user app has no pinboard. Refusals reach the model as stable codes with
  English reasons (`tool-errors.js`): `PINBOARD_LIST_NOT_FOUND`,
  `PINBOARD_ENTRY_NOT_FOUND`, `PINBOARD_LIST_LIMIT`, `PINBOARD_ENTRY_LIMIT`,
  `PINBOARD_OWNER_ONLY`; during maintenance, recovery or shutdown the tool answers 503.
  An archived agent pins nothing.
- **Chat cards.** A pin, replace or unpin leaves one card per list and turn in the
  chat history (`store.recordChange`); list-level actions only signal the board. A
  deleted chat's cards are removed with it (`forgetChat`).
- **Audit and live.** Every write is logged as `assistant.updated` with
  `details: { kind: "pinboard", pinboard: <action> }` (and the `projectId` when the pin
  came from a project folder). Each write and the owner's `seen` call signal the live
  topic `agent.pinboard:<agentId>` (owner only, `content: true`;
  [Live channel](architecture.md#live-channel)).

### Agent cards (2026-11-09)

`agentpier_card {action, cardId?, title?, blocks?}` is compiled beside
`agentpier_pinboard` into the `tools.allow` of every non-archived agent that is no team
member, into a routine's `toolsAllow`, into every hook run's tools
(`agent-hook-rights.js`) and into the Hermes grants (`native-capabilities.js`
`toolGrants`). The bridge serves it as the `card` action (`team-bridge-actions.js`; an
owner action like `share_file`, also allowed in a routine's run and a hook's run) and
hands it to `AgentCards` (`agent-cards.js`).

- **The chat.** A call writes into the chat of its run as `AgentShares.turn` resolves
  it: the attempt's chat, the chat a routine commits to, the agent's main chat for a
  hook, or the owner's chat for a run of it without a turn. On a shared agent that is
  the chat of the person the run belongs to. A team member (`teamMemberId`), an
  archived agent or chat, and a run that binds to no chat are refused with
  `CARD_UNAVAILABLE` (403); `update` and `read` of a card of another chat answer
  `CARD_NOT_FOUND` (404).
- **Actions.** `create` (`title`, `blocks`) answers `cardId` and `version` 1; `update`
  (`cardId`, `blocks`, optional `title`) replaces the blocks of an open card, raises its
  version and places it again at this point of the chat; `read` with a `cardId` answers
  the card with the person's ticks and her latest press, without one the chat's cards.
  `update` and a `read` of one card mark that card seen by the agent; the list leaves
  ticks for the next note.
- **Blocks and limits.** `agent-card-schema.js` checks a closed block set (`heading`,
  `text`, `metrics`, `table`, `chart` `line`/`bar`, `checklist`, `status`, `links`
  `http(s)` only, `actions`) and refuses anything else with `CARD_INVALID`, whose
  English reason names the failing part (`blocks[2].rows[0].action.label: …`): 20
  blocks, 50 rows or items, 8 columns, metrics and buttons, 20 links, 200 chart points,
  texts of 120 to 2,000 characters, and 32 KB of checked JSON (`CARD_TOO_LARGE`, 413).
  A checklist item that keeps its id and omits `checked` keeps the person's tick. A
  button's `label` and `message` must not hold a word that starts with `/` or `!`
  (`CARD_INVALID`): a press sends that text as the person's own message, and on the
  owner's chat an OpenClaw command or directive (`/restart`, `/model`, `/think`,
  `/team`, AgentPier's `/new`) would run with the owner's authority.
- **Storage.** `agent_cards` holds one row per card (blocks with ticks, version,
  placements, `frozen_at`, the person's `changed_at`, the ticks the agent last saw in
  `seen_ticks`, the latest unseen press) and `agent_card_notes` the card note each turn
  carried; both go with their chat (`forgetChat`) and their agent (`agent-deletion.js`).
  Beyond 30 open cards in a chat the oldest is frozen (`CARD_FROZEN`, 409 on update,
  tick and press); beyond 100 cards in all the oldest frozen ones are deleted. A chat
  gains at most 30 new cards an hour (`CARD_RATE_LIMIT`, 429; an update is no new
  card).
- **History.** `conversations.js` adds each card at its latest placement
  (`card:<id>:<n>`, with `card`) and a marker at every earlier one (the same id it had
  there, with `cardMoved`), so an update never reorders the chat window; at most 50
  placements are kept. The web app hides a marker the card follows directly.
- **Ticks and presses.** `POST /api/assistant-conversations/:id/cards/:cardId/check`,
  `/press` and `/unpress` (the owner's chats only, owner-content guard) and the same
  three under `POST /api/me/conversations/:id/cards/:cardId/` (her own chats,
  `route-access.js`) take `{ version, block, item | row, checked }`; a stale version or
  place answers `CARD_CHANGED` (409), an archived chat or agent `CARD_UNAVAILABLE`
  (403). A tick starts no turn. A press records the button and answers `text` (as plain
  text, `plainTurnText`: a row's cells never run as a command either) and `at`; the web
  app sends `text` through the normal message route and, when that send fails, takes
  the press back with `/unpress` `{ at }`. The button's tooltip shows its message.
- **Card note.** `sendTurn` (`conversation-turns.js`) appends a note naming each card
  the person changed since the agent last saw it (the checklist items ticked or
  unticked since the ticks it saw, and the latest press), at most 2,000 characters and
  as plain text (`plainTurnText`, also in restricted users' chats), to the delivered
  text and records it in `agent_card_notes`. Once the send is accepted the cards count
  as seen as they were when the note was built, so a tick or press made while the turn
  was being sent reaches the next note. The history strips the recorded note from the
  person's message.
- **Telegram.** `create` in a turn from the paired Telegram chat, or in a routine run
  that delivers there, queues the card's text (`cardFallback`, kind `agent-card`) in the
  channel outbox; `update` never does. Push notifications send nothing of their own for
  a card: a routine's or hook's push carries its run's reply as before.
- **Audit and live.** Every create and update is logged as `assistant.updated` with
  `details: { kind: "card", card: <action> }`. Every write, tick and press signals the
  chat (`assistants.changed({ conversationId })`), whose live feed pushes the changed
  rows to every open device ([Live channel](architecture.md#live-channel)).

## Continuous integration

The `Assistant runtime` workflow runs the opt-in native contracts in a
`native-contracts` job (Ubuntu x64 on pull requests touching assistants; nightly,
on demand and before a release also macOS arm64 and Ubuntu arm64). Each runner
splits the contracts into six balanced shards with
`scripts/assistant-contract-shards.mjs`, whose JSON file lists every contract and
its recorded duration; a shard may take 30 minutes on Linux (50 in a release run, which uses no cache) and 45 on macOS. Each shard provisions the pinned runtime with
`scripts/provision-assistant-contracts.mjs`, uses simulated model endpoints, accounts
and channels, needs no secrets, and fails if any contract skips. It also points the
compiled web tools contract at the runner's preinstalled Google Chrome and fails
when none is installed. The live provider
test stays manual. A `cross-version` job (nightly and before a release) installs the
runtimes that older release tags pinned and runs the cross-version update tests
against the current pin; see
[release qualification](assistant-release-qualification.md#update-paths-installed-users-take). The browser matrix runs every
`assistant*.spec.js` in Chromium and, nightly or on a pull request labelled `webkit`,
in WebKit; a Playwright `tablet` project (820x1180, touch) repeats those specs at iPad
size in WebKit. The slim `Assistant runtime (queue)` workflow
(`assistant-runtime-queue.yml`) runs in the merge queue only: it passes at once when
no assistant runtime path changed and otherwise runs the core native contracts. Both
workflows treat `package.json` and `package-lock.json` changes that touch only the
`version` field (a release) as no change, so a release pull request runs no
contracts in either.

Dependabot must never update `server/features/assistants/runtimes/openclaw/runtime-lock/`; the
exclusion and the refresh procedure for security alerts there are described in
[runtime updates](assistant-runtime-updates.md). Changing the OpenClaw version
follows the requalification checklist in
[ADR 0002](adr/0002-managed-openclaw-assistants.md#openclaw-coupling-and-version-requalification).

## Deferred work and known limits

- **Team spend budgets** are deferred (Plane AGENTPIER-7). Team size, concurrency and
  deadlines bound a team; token or cost budgets do not exist yet.
- **Azure qualification pending an endpoint.** Ollama and llama.cpp were qualified
  with small local models on 2026-10-10 (see [provider qualification](assistant-provider-qualification.md)).
  Azure OpenAI-compatible connections are verified against simulated endpoints only.
- **Not started:** Gmail, Microsoft 365, Google Calendar and Apple service adapters, a
  sandbox design, independent Gateway instances and Linux or other architectures
  beyond the qualified hosts.
- **MCP servers:** SSE servers (with headers or OAuth), OpenClaw's idle eviction of
  stdio processes and its stdio environment filtering are not qualified; OAuth is
  qualified against a local authorization server on Streamable HTTP only, and Linux
  runs only in CI (see [MCP qualification](assistant-mcp-qualification.md#boundaries)
  and [MCP OAuth qualification](mcp-oauth-qualification.md)).
- **Shell access:** no sandbox; commands moved to the background keep running
  when the level goes to Off (OpenClaw offers no way to end them from outside the
  agent) until they end, or on Linux until the Gateway stops; `process` actions, a
  real 30-minute approval expiry and allow-always availability on Linux are not
  qualified locally (see
  [shell qualification](assistant-shell-qualification.md#boundaries)).
- Plain-language team authorization has the accepted limits described under Visible
  teams. Rollback or restore after a credential revocation needs a new login, and
  works on the same host only (see [runtime updates](assistant-runtime-updates.md)).
- **Allowlist warnings from memory search.** AgentPier's own memory search calls
  `memory_search` through `tools.invoke`, where OpenClaw builds only Gateway-scope
  tools. The Gateway then logs once that `read`, `write`, `edit`, `view_image` and
  `pdf` are unknown entries; agent turns build these tools under the same names.
