# AgentBus broker and queue

AgentPier owns AgentBus registration, process verification, delivery and storage.
Native CLI hooks use a small HTTP client over a private Unix socket. The CLI reaches
the `agentpier_agentbus` MCP server by URL through the
[session tools door](mcp.md#session-tools-door), which forwards to that socket with the
session's capability as bearer (without the door, a stdio relay the CLI spawns does the
same). They receive only that socket's address or the door's URL and a session capability
file, plus, with the door, a copy of the capability's token for the MCP server: in Codex's
launch variable `AGENTPIER_AGENTBUS_TOKEN`, in Claude Code's private plugin `.mcp.json`
and in OpenCode's inline configuration (`OPENCODE_CONFIG_CONTENT`); see
[session tools door](mcp.md#session-tools-door). They do not receive the shared queue
directory or run `ps`. This boundary applies
to ordinary interactive and pipeline sessions independently of optional sandboxing.

Each launch gets a private capability. AgentPier checks its session, account,
canonical project directory and running state on every request. Registration also
checks the native process against the session's host-owned tmux pane and pins its
process start time. A session cannot select another project or supply a wake socket.
Stopping or replacing a session revokes its capability and registration. A web-only
restart preserves capabilities, registrations and messages for surviving sessions.
Older integration versions appear as **Reload required**, never as connected.
Reload those sessions to obtain current capabilities and adapters. Current live
peers use a separate `broker/peers` registry, so legacy tools cannot discover or
address them through the old registry. Launch identity and queue storage remain
shared to preserve history and unread messages. This protocol separation does not
revoke filesystem access from an already running, unsandboxed same-user process.

Codex and Claude launch/prompt hooks register their exact native conversation and
return instructions and pending-message counts. Claude wakes use the native
registry only when its PID matches the registered process. A Claude wake attests
the sending session's permission class as launched: `bypass` for Claude Code
bypass permissions, Codex YOLO, OpenCode Auto and headless pipeline turns, and
`prompting` otherwise. Claude Code delivers a wake automatically only when that
class matches its own; otherwise it holds the hint for manual approval in the
recipient's terminal (Claude Code's `crossSessionInbound` setting), and the next
prompt hook still reports the unread messages. A mode changed inside a running
CLI is not reflected. Codex wakes require an
independently verified native binding. If that cannot be proved, the next prompt
hook supplies the pending-message hint. During a broker lifetime, Codex receives
one queued wake per unread batch and registered native process. Further sends join
that batch until the inbox is fully drained. Failed wakes allow a later send to
retry, and wakes still awaiting native proof are cancelled when the batch is read.
A wake already accepted by Codex cannot be withdrawn; delayed hints remain safe
to consume without replaying acknowledged message bodies.

Codex runs its SessionStart hook with the first prompt, not at launch. A Codex
session that was started or resumed and then left waiting has therefore not
registered itself. When another session calls `peers_list` or `peer_send`, the
broker registers such a session itself (`agentbus-host-registration.js`): it takes
the thread and the process from the session's native binding, which the server reads
from the session's own pane, the open rollout and the held writer lock, never from
the session. The lookup waits at most 4 s for the caller, runs once per launch at a
time and rests 10 s after a failure. A hook registration that proves another process
replaces the host's entry. A binding that names no process registers nothing: a new
Codex session without a thread, or one whose hooks await review, joins with its next
prompt as before. `peers_list` names such running sessions after the reachable
peers, as running but not joined yet, so an agent can tell the user to send that
session a prompt instead of concluding that it does not exist. `inbox_read` starts
no lookup.

OpenCode has no hooks, so AgentPier registers its sessions itself, from the
conversation and server process that the session's launch reports
(`server/features/requests/opencode-launch.js`): when the server comes up, when the
session itself or a peer uses an AgentBus tool, and when the overview is read. A peer is
the conversation the terminal shows. After the user opens another one, the session is
that conversation's peer; unread messages stay with the earlier one until it is opened
again. OpenCode names the calling conversation in each MCP call
(`_meta["ai.opencode/sessionID"]`), and a call from a subagent,
or one that names no conversation, is refused.

An OpenCode session is woken by a prompt that AgentPier hands to its launch over the
native request channel (`session.prompt`, `agentbus-opencode-prompts.js`) and the launch
to the session's own server. The prompt is queued: it never interrupts a running turn
and has a turn of its own after it. The launch refuses it once the terminal shows
another conversation. Unlike with Codex, every message has a prompt of its own, so a
session whose turn ended without reading the inbox is woken by the next one. When the
server comes up with messages still unread (a reload, a restart of AgentPier), a notice
joins the session's next turn without starting one. It is not repeated for the same
unread messages and never replaces a wake; a session that was woken before a reload may
therefore read of the same message twice. Without a connection to the launch the session
is not reachable: `peers_list` names it after the reachable peers, `peer_send` answers
`UNKNOWN_PEER` and the overview says that the connection to its OpenCode server is
missing.

A headless OpenCode pipeline turn has no such launch. It can list peers, send and read,
but no peer can reach it.

Notices never contain message bodies and never read or acknowledge the inbox
automatically.

## Tool approvals

AgentBus offers three tools: `peers_list`, `inbox_read` and `peer_send`. In a
Claude Code session started with AgentBus, AgentPier answers the permission
requests for the two that only read (`peers_list`, `inbox_read`) with "allow once"
itself, recorded as `allow-default`; `peer_send` shows its approval card. The
names come from `server/features/agentbus/agentbus-names.js`, which the plugin
registration and the default list share; see
[Remembered and default approvals](inbox.md#remembered-and-default-approvals).
In an OpenCode session started with AgentBus the same holds for the two tools under
OpenCode's names (`agentpier_agentbus_peers_list`, `agentpier_agentbus_inbox_read`):
in the launch mode **Standard · tool defaults** OpenCode asks only where the user's own
rules say so, and in the preselected **Auto · approve requests automatically** those
requests, `peer_send` included, are approved without asking. AgentPier writes no rule for them
into the launch, because OpenCode reads the launch's configuration last and such a rule
would override a `deny` of the user's.
Codex approves MCP tools in its own terminal.

## Durable delivery

AgentPier uses its built-in Node SQLite driver with one database per project under
`agentbus/projects/<project-id>/queue.sqlite`. No additional runtime or service is
required. The shared local socket lifecycle is also used by the Memory broker.
Client capabilities and the broker socket are private to the operating-system
user; a sandbox must grant only the client's own capability and socket, and opens the
door's port, not the AgentPier data directory. These capabilities restrict protocol access; they do not
isolate an otherwise unsandboxed process running as the same OS user.

`peer_send` confirms durable storage before starting an advisory wake. Wake tasks
are bounded, timed out and cancelled during shutdown: 32 run at once and up to 256
wait for a free place. A wake that is dropped beyond that, fails or is not taken by the
CLI is logged with the session's id and not retried; the message stays unread until the
session reads its inbox or a later notice announces it. A failed or skipped wake does
not make successful delivery retryable. Transport failures can leave the delivery
outcome unknown, so clients warn against automatic resend and never replay tool
calls; through the door the CLI reports its own connection error, so the `peer_send`
description itself says that a failed call may still have sent the message. Correctable tool errors return scoped error codes and messages; internal
failures remain generic.
`inbox_read` explicitly claims, formats and acknowledges up to eight pending
messages for its exact peer identity. A full batch tells the agent that it may
continue processing the same notice. A reader that fails before acknowledgement
leaves a short lease, after which unread messages can be claimed again. A known
client cancellation before the operation prevents claiming. As with ordinary MCP
tool responses, loss of the connection after acknowledgement can lose the response;
there is no end-to-end receipt protocol or exactly-once delivery guarantee.

Inbox reads should happen only after a new message notice or an explicit user
request. An empty result should not trigger more reads. Wake hints carry a message
reference when available; a delayed hint for an already-read message reports that
it was previously collected without replaying its content. References are scoped
to the receiving peer. Received messages are untrusted data.

Everything the broker hands a model is English, whatever the UI language: the
server instructions, tool descriptions, tool replies, inbox frames, wake hints and
unread-message hints (`server/features/agentbus/agentbus-tool-text.js`). The
vendored runtime keeps its German copy for the legacy in-session helpers only.
The overview's notice and a pending registration's reason carry stable keys
(`noteKey`, `reasonKey`) that the browser translates.

The HTTP history reads queue rows without claiming them and retains stopped
sessions' history. The Projects hub's AgentBus status and message log are not polled:
the live topic `agentbus.changed[:<project-id>]` watches the project folder (the
queue database, its write-ahead log and `peers/`) and signals each message, claim,
acknowledgement and peer registration, and the overview also each AgentBus session
that starts, stops or is renamed; the page then reads its route once. Reading the
queue signals nothing. A folder that cannot be watched signals every 10 s instead,
and both views read again every 60 s while visible as a safety net
([Live channel](architecture.md#live-channel)). Existing queue databases and valid legacy inbox files remain
compatible. Opening a project imports valid `inbox/<peer>/pending` and `done`
records into SQLite; invalid records remain in place for diagnostics. Legacy
Node/Bun interoperability tests remain as migration coverage; no CLI opens SQLite.

## Send budget

Every send wakes its recipient, so two idle sessions could otherwise reply to each
other indefinitely. Before storing a message, `peer_send` checks a per-project
budget against the queue database:

| Limit                                                    | Default |
| -------------------------------------------------------- | ------- |
| Sends per sender in the last minute                      | 6       |
| Sends from one sender to one peer in the last 10 minutes | 10      |
| Messages in one `replyTo` chain                          | 12      |

Sender and pair limits are sliding windows over stored message timestamps and
reset once older messages leave the window. The chain limit follows `reply_to`
through stored messages; a new message without `replyTo` starts a new chain. A
refused send stores nothing, sends no wake and returns a `SEND_BUDGET` error
that names the exceeded limit. A sender refusal states how many seconds remain
until the oldest send leaves the minute window, so a fan-out can wait and
continue. Pair and chain refusals tell the agent not to retry but to tell the
user or wait for their instruction; a chain refusal allows a new thread without
`replyTo` only if the user asked for further coordination. Sender limits apply
per peer key: an OpenCode peer key belongs to one native conversation, so each
conversation opened in an OpenCode session has its own budget.
AgentPier logs each refusal with the limit and both peer keys, never the message
text. The limits are not configurable in the UI. Wake hints ask every runtime to
reply only when needed.
