# Native chat delivery observations

AgentPier distinguishes a durable terminal handoff from an observed native queue and native consumption. Transport receipts and retry guards remain independent from display observations. No observation sends input, retries Enter or changes a delivery's custody status.

Agents that steer a coding session through [`agentpier_coding_session`](assistant-workflows.md#coding-sessions) send through this same delivery path; nothing about delivery changes.

## Slash-command completion

Typing `/` at the start of the chat composer opens the session CLI's commands. Continue
typing to filter: a name that starts with the text comes first, then a plugin command
whose last part does (`/brain` finds `/superpowers:brainstorming`), then any name that
contains it. Each entry shows the command, its argument hint (for example `[env]`), its
source (the plugin's name, **Skill**, **Prompt** or **Project**) and its description.
Use Up/Down to select, and Tab/Enter or a click/tap to insert the command. Completion
adds a trailing space for arguments and never sends input by itself. Escape closes the
suggestions without changing the draft. Paths, multiline text and command arguments do
not activate completion. Unlisted commands can still be typed and sent.

The list combines a maintained catalog of built-ins, following the official
[Codex command reference](https://developers.openai.com/codex/cli/slash-commands),
[Claude Code commands](https://code.claude.com/docs/en/commands) and
[OpenCode TUI commands](https://opencode.ai/docs/tui/), with what the server discovers
for the session's account and project folder:

| CLI         | Discovered                                                                                                                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | Custom commands (`commands/`) and skills (`skills/`) of the profile and of the project's `.claude/` folder, and the commands and skills of plugins enabled in the profile's or project's settings, as `/<plugin>:<name>`. Skills with `user-invocable: false` are left out. |
| Codex       | Custom prompts in `prompts/` of the profile, as `/prompts:<name>`. Codex skills are mentioned with `$`, not slash commands.                                                                                                                                                 |
| OpenCode    | Markdown commands in `command/` or `commands/` of the profile's config folder and of the project's `.opencode/` folder, and the `commands` or `command` entries of `opencode.json(c)`.                                                                                      |

Only the name, the description and the argument hint from a document's frontmatter
leave the server; a command's body, file paths and other settings never do. Symbolic
links inside the profile are followed (shared profiles link to the CLI's home folder),
links inside a project are not. MCP prompts are not listed, because they need a live
connection to each MCP server. The server keeps a session's list until a file or
folder it read changes, and the chat asks again at most every 30 seconds while you
type a command. If discovery fails, the chat offers the built-ins and says **Built-in
commands only: custom commands could not be read.** Availability still depends on the
native CLI version and configuration; native menus opened by commands are handled in
the terminal.

A one-line command is typed into the terminal. For Claude Code (`typedCommandArguments`),
a discovered command or skill whose arguments span several lines is typed up to its
name and the arguments are pasted behind it: Claude collapses a long paste to
`[Pasted text]` and runs a command only when the prompt starts with it as typed text.
Built-ins such as `/clear` are not discovered, so a multi-line message that starts
with one stays pasted text and never runs it.

## Provider failures in history

Codex turn errors, including usage limits and their native reset-time text, appear
in the chat even when the failed turn contains no assistant items. The live rollout
reader retains `task_complete.error` while the native history API catches up; a
stable per-turn ID prevents duplicate error messages after refresh. Legacy rollout
normalization retains the same failures. Claude's structured `system/api_error`
records are also shown, alongside its existing synthetic assistant error messages.
OpenCode keeps a provider's refusal on the reply (`error`), often without any
content, and repeats it on the end of the turn (`idle`), which alone has it when the
turn got no reply; the chat shows it once, after the reply's content, as an alert
("The model provider refused the request") with a link to **Connections › Model
access**. A reply that was stopped (error type `aborted`) is no failure: the
chat notes it as "Stopped" ([stopping the answer](architecture.md#stopping-the-answer)).
Subagent-side errors and unrelated system metadata remain outside the transcript.
Provider messages keep their original language and do not trigger retries.

## Sessions stopped at a usage limit

A native Claude Code or Codex session whose last turn ended at a usage limit shows
**Limit reached** instead of **Ready** in the session list, the dashboard start
lists (warning dot) and the session header. The CLI reports the failure through its
own hook (Claude Code `StopFailure`, Codex `turn/completed` with a usage-limit error);
AgentPier stores `limit: { detail }` on the session's native activity file, where
`detail` is the CLI's own text with the reset time when it gave one. The limit is
cleared by the next report of the CLI (a new prompt); a late, older limit report does
not bring it back. The transcript row of the limit reply is marked as a notice.

While a session is limited, the chat shows a bar above the composer with the CLI's
text and two actions. **Change model** opens the model picker of the session and is
disabled whenever the picker's own trigger is (for example a restart-only model).
**Continue** sends a translated "please continue" prompt as a normal delivery; it
does not touch the composer draft and is disabled in the same situations in which a
send is refused (a running turn, a pending request or model change, attachments that
are uploading or blocked, a hook-blocked message still in the CLI prompt). With the
Claude Code bridge mod active, the hook's limit report still decides until the mod
reports a newer turn. Without a hook report (for example OpenCode or a CLI that
does not report the failure) the session stays **Ready**. Claude Code `billing_error`
replies count as limit notices too.

## Current terminal limit warnings

Chat mirrors recognized Codex usage warnings and Claude Code usage and limit notices in a single
status area above the composer. It reuses the existing read-only terminal observer;
no provider requests, keystrokes or terminal resizing are added. Warnings retain
the native wording and reset time when present. Identical visible warnings are
deduplicated, and the status clears when the native warning disappears, the
observer disconnects, or the conversation/session/account changes.

Recognition is deliberately limited to known native UI: Codex's styled warning
cell (including wrapped lines and its model-switch dialog) and Claude's notifications
below its ruled prompt or on the row directly above it. That upper row is Claude Code's
own: it draws "You've used 95% of your Fable limit · resets …" there right-aligned, cut
with "…" in a narrow pane. AgentPier reads it only when it ends at that right edge,
begins with the notice and does not continue transcript text, so a quoted notice in the
conversation is not reported. The spinner may be directly above it, also with its tip or
task list. Of a notice cut inside the limit's name, only "You've used N% of your …" and
the 5-hour wrap-up notice are recognized.
Claude Code assembles its notices from parts in an order AgentPier does not rely on, so a
row (or a wrapped run of rows) counts when it holds one of them: a share from 1 to
100 on a row that names a limit, "Approaching" or "You're close to your" a limit,
"You've hit your … limit", "… limit reached", "You've reached your … limit" and
"You've used your included … usage for this week". Except after "You've hit your",
a limit is named by usage, session, weekly, 5-hour, monthly spend, usage credit or a
model family AgentPier knows (`KNOWN_FAMILIES`), so context, time or token limits
stay silent and a new family needs an entry there. A share without a limit name is
not reported ("90% used · resets 3pm" alone, a form Claude Code's strings may
produce, is left out because custom status lines show the same; the notice seen in a
live session names its limit). Context usage figures, subagent task rows and slash-command menu
rows with their wrapped descriptions are not reported. The whole
row is shown, including anything else Claude Code or a custom status line drew on
it. A limit notice that Claude Code draws in the transcript or in a dialog that
replaces the prompt is not read here.
Drafts, ordinary transcript text and unknown/clipped formats are not interpreted
as quota data. This is a live mirror of currently visible warnings, not an archive
or an independently calculated account usage meter. Existing provider failures
remain durable chat messages as described above. Fixtures follow Codex 0.157.x
and Claude Code 2.1.x wording; the integration test uses a disposable tmux session.

## Display states

- **Sent to TUI · awaiting CLI confirmation:** bracketed paste and Enter completed, but native acceptance has not been established. After 8 s without a result (counted by the browser from its own handoff time) the notice asks the owner to check the handoff or to edit and resend the message.
- **Accepted by the CLI (receipt status `accepted`):** the CLI's own submit event reported the message as taken, also when it went into the CLI's queue. The message shows the same lasting "✓ Accepted by CLI" badge as the text-based fallback below, beside its native row once one exists and on the outgoing card before that; a local command shows "Command handed over" instead. The server sets this status from the acceptance sources below; the text comparison with native history remains the confirmation only for sessions without such a source. See [Chat delivery confirmation](architecture.md#chat-delivery-confirmation).
- **Command handed over:** a local CLI command (`!…`, `/cost`, `/status`, `/clear`, `/compact` and similar, per CLI) produces no submit event. Its receipt is confirmed from the screen once the prompt box is empty and no dialog or menu is open, and the notice shows "Command handed over" for about 3 s. Then the outgoing card of a slash command leaves the chat, also after a reload: no native row follows it (Codex `/status`), so the card would otherwise stay below every later reply. The card of a `!` command stays without a notice, like an accepted message, until its native row is matched or a later user row supersedes it: Claude Code writes that row together with the output, once the command ended (see below), so a command that runs for a while would otherwise be missing from the chat meanwhile. A command the screen did not confirm keeps its card and asks after 8 s.
- **Blocked by a hook:** a hook of the CLI dropped the message. The receipt is `rejected` with `CHAT_HOOK_BLOCKED` (the text is back in the composer) or `CHAT_HOOK_BLOCKED_DRAFT` (the text may still be in the CLI prompt, which AgentPier left unchanged; empty it in the TUI before sending again).
- **In the CLI queue:** the current native queue region contains one complete matching message in the same launch. Codex's own next-tool-call hint is shown only for Codex.
- **Accepted by CLI:** shown for every message the CLI confirmed as taken: a receipt in status `accepted` (above), or, for sessions without an acceptance source, a fresh, matching native user record. This does not mean the agent finished the requested work.
- **Waiting for the open request / a dialog in the TUI / an earlier message:** the message is held (`pending` with `waiting`) until an AgentPier request is answered or a recognized native question or menu is gone, then delivered automatically. It is never refused for terminal state; see `docs/direct-chat-tui-validation.md` ("Chat never blocks on terminal state"). A held message does not lock the composer: later messages queue behind it on the server (per session, first in, first out, across tabs and devices). While its text has not reached the terminal it offers **Cancel sending**, which returns it for editing; pasted text can only be removed in the TUI ("Open TUI").
- Informational notices on a handoff (sent together with an existing terminal draft, unreadable prompt, a Claude menu closed with Esc, images possibly missing) are shown beneath the status and never block the composer.
- Existing uncertain/rejected states retain their explicit inspection and guarded recovery actions. A rejected message (nothing reached the terminal) returns its text to the composer. Confirmed queue rows do not invite redelivery.
- **Delivery uncertain** never locks the composer: the message leaves it like a handed-off one and keeps its text on its notice ("Restore as draft after checking" puts it back once). **Dismiss** ends the delivery for good when nothing can prove its outcome any more (a restarted CLI, an Enter nobody confirmed): `POST /api/sessions/:id/input/:deliveryId/dismiss` marks the receipt `dismissedAt` (`server/features/chat/chat-delivery-dismiss.js`) without reading or writing the terminal, the status then carries `dismissed: true`, and the notice with its provisional bubble leaves the chat in every tab through the receipt write on `session.deliveries:<id>`. A dismissed receipt refuses redelivery (409) and ignores later acceptance events and hook blocks. A message the CLI did take stays in the chat as its native row. A running or held delivery cannot be dismissed (409); a delivered one is answered unchanged.

The status stays beside the native message when history arrives before consumption. The acceptance often follows the native row: Claude Code reports a prompt (`prompt.accepted`) only after its `UserPromptSubmit` hooks ran, within a few dozen milliseconds of writing the transcript row (recorded with Claude Code 2.1.329, `tests/fixtures/chat-delivery/claude-prompt-reports.json`), and AgentPier's own prompt hooks keep that past the end of the delivery's request. The browser therefore keeps reading an unconfirmed handoff on live changes after its row is matched, until a minute after the ask; before, a row that won this race ended the reading and the badge was missing at random. It also remains visible on the outgoing card before a native row exists. Only one badge is shown per message: the card disappears once its native row is matched.

The badge of an `accepted` receipt survives a reload because the browser keeps the receipt and its matched native row id in its local chat draft (`localStorage`, per browser and session). It is limited by that store: only the last 20 finished handoffs per session are kept, another browser or a cleared site store has none, and a native row outside the loaded history pages carries no badge until it is loaded. While a cached transcript is shown before the live one arrives, no badge is drawn. The text-based "Accepted by CLI" and "In the CLI queue" states need the live native input of the same launch, so they disappear after a relaunch or when the session stops. German and English catalogs carry the same controls and explanations. An accepted message whose own row is not among the loaded rows while a later user row is (the browser was away while that row was on the newest page, so no match was stored) lies further back in the history: it is not shown again as a separate bubble below the newest turn. The same holds when older history pages exist and every loaded row is later than the acceptance: a long turn can fill the newest page with tool rows and no user row at all (Codex rows carry the app-server start time for this). Otherwise one with no later user row stays until its row arrives.

A receipt with `returned: true` is `pending` again after `handed-off`: a stopped answer made Codex give the message back unsent ([stopping the answer](architecture.md#stopping-the-answer)). It keeps its delivery id and goes out ahead of newer messages.

## Evidence and scope

Each new handoff/recovery records a private observation baseline: exact payload hash, server start time, the native queue before writing, launch/pane identity and the known native conversation ID. The launch identity stays stable through Codex's first receipt, but changes with a new native process or session restart. A known conversation ID must still match after a clear/resume.

The queue adapter requires native composer geometry, styling and the current queue region. Claude Code 2.1.335 draws queued prompts at the end of the transcript, directly above the spinner: one `❯ text` row per prompt in gray (wrapped and multi-line prompts continue on indented gray rows), usually followed by a `⎿  Queued · ctrl+x ctrl+s to send now` hint; narrow panes show only the chord (`ctrl+x ctrl+s to send…`), and right after a send the hint can be missing. Entries are usually separated by one blank row and can also follow each other directly; resizes may add several blank rows between the queue and the spinner. The composer shows `Press up to edit queued messages`. A prompt Claude has taken keeps the same `❯` but white text on its message background, so in a colored pane the text color alone tells a queued prompt from a sent one; the adapter reads only the gray rows that end the transcript, below the last sent prompt or reply. The older layouts (a queue region below the spinner, releases below the [minimum](cli-updates.md#minimum-cli-versions)) are no longer read. In panes down to about 24 columns Claude truncates the queued-messages placeholder with `…`. With `NO_COLOR` or `FORCE_COLOR=0` queued and sent prompts look alike: only the prompt directly above the `Queued` hint is confirmed, and only while the footer still shows its empty-prompt hint (`esc to interrupt`), so queues in colorless panes narrower than about 34 columns stay unconfirmed. Claude wraps queued rows after the pane width minus three cells instead of clipping them, also for long unbroken tokens, CJK and emoji; a single row up to that width is confirmed, and a long URL collapsed to `… +N lines` is not. More than one blank row between two entries ends the queue region. Multi-row queue entries remain unconfirmed because wrapping and embedded newlines look alike. It transmits at most 20 text hashes, never raw terminal output. It does not infer queue acceptance from a generic working spinner, elapsed time, an empty composer or an unrelated transcript substring. Identical active texts and entries already present before a send remain ambiguous. Wrapped or collapsed message bodies, unsupported themes and clipped/pasted summaries stay unconfirmed; a wrapped Codex queue heading is supported.

Native history matching is display evidence, not a cryptographic delivery acknowledgement. Matching consumes each native row at most once and checks exact text, launch, conversation, baseline IDs and a timestamp after the send attempt. Claude and OpenCode expose native message timestamps. Codex's native UUIDv7 user-item identifier supplies its creation time where the history item omits an explicit timestamp. Missing timestamps cannot establish consumption. Old rows loaded by pagination must not confirm a new equal-text message. The exact check tolerates only trailing whitespace, which Claude trims from a submitted prompt, and a tab against four spaces (see below); leading whitespace and other differences still count as a mismatch. The one exception is a leading `!` (Claude bash mode and Codex shell commands, see below): whitespace around it is normalized to `! ` on both sides; a command without the `!` still does not match.

Since Claude Code 2.1.288, a bracketed paste longer than about two lines is stored in the transcript as `\n\n<pasted_content id="e8ae">\n` + text + `\n</pasted_content id="e8ae">\n`, with a short hex ID per paste. Chat always delivers through bracketed paste, so the Claude record normalizer (`claude-conversation-record.js`, used by full parses, indexed history pages and the live tail) removes this wrapper from user strings, text blocks and queued-command prompts before display and matching. Like Claude's own reader, the unwrap accepts zero to two newlines around the tags: Claude Code 2.1.335 writes a prompt that was queued during a turn as `<pasted_content id="f8a6">\n` + text + `\n</pasted_content id="f8a6">`, without them. Each block becomes its text, joined to the text around it by one newline. Only an opening tag with a closing tag of the same ID is unwrapped; text that merely mentions the tag stays unchanged. Claude also stores a pasted tab as four spaces, so the matcher compares tabs as four spaces on both sides. The browser matcher applies the same unwrap to rows cached before this handling. Without it, the native row showed the raw tags and the outgoing card stayed on "awaiting CLI confirmation" below the conversation.

A Claude bash-mode message (`! ls`) never reaches Claude as a prompt: Claude consumes the leading `!` as a mode switch and records the command as a user record `<bash-input> ls</bash-input>`, followed by a user record `<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>` with its output. The same record normalizer shows a record that consists of exactly the input tag as `! ls` (inner text trimmed), and turns a record that consists of exactly the output tags into a `Bash` tool row flagged `shellOutput`, with the non-empty `stdout` and `stderr` streams as labelled blocks. The streams share one tool payload (16,384 characters, `tool-text.js`) so the browser never receives a cut JSON head and tail: longer output keeps the newest part of each stream, and the row records the omitted bytes per stream (`shellOmitted`), shown as "Earlier output omitted (size)". Detection parses the tags linearly, since every Claude user record passes through it. The Chat view shows that row expanded beside the command, under the "Shell output" label, instead of folding it into agent activity. Records that merely mention these tags stay unchanged. Both matching modes treat a leading `!` with surrounding whitespace as `! `, so `!ls`, `! ls` and ` !  ls` confirm the same native row; the browser matcher also unwraps `<bash-input>` for rows cached before this handling. Without it, the outgoing card stayed on "awaiting CLI confirmation", the command appeared twice and the output appeared as a user message.

What a `!` message does end to end, recorded with Claude Code 2.1.358 (`node scripts/probe-chat-tui-bang.mjs`, fixture `tests/fixtures/chat-delivery/claude-bash-mode.json`):

- The bracketed paste of `!cmd` or `! cmd` switches Claude to bash mode like typed text, also for a line that wraps over several prompt rows, in 120- and 40-column panes, and when it replaces a bash-mode draft typed in the terminal (a plain message sent to a prompt left in bash mode goes to the model, not to the shell). The receipt is `accepted` (`confirmation: "screen"`) within about 0.8 s, because the prompt box empties at once, also while the command still runs.
- Claude writes nothing to the transcript while the command runs. The `<bash-input>` record (dated with the command start) and the output record are written together when it ends, so the chat row and the "Shell output" row arrive together; until then the outgoing card is the only trace of the command (see **Command handed over** above). The session reads Working meanwhile (`native-terminal`, from `esc to interrupt`). Output the command printed so far is visible only in the terminal.
- A command without output records `(Bash completed with no output)` as its stdout; a failing command records everything it printed, stdout included, under `<bash-stderr>` and no exit status.
- After each command Claude sends the command and its output to the model as a turn of its own, and the reply follows in the chat.
- A message sent while a command runs is queued by Claude like during a turn; a queued `!` command is recorded as `<bash-input>cmd</bash-input>` without the leading space and matches all the same.
- Escape during a running command records nothing and puts the command back into Claude's prompt as a bash-mode draft; the next chat message replaces that draft. The card of such a command leaves with the next user row.
- Ctrl+B moves the command to the background: the output row then holds Claude's note with the task ID and output file, and a `<task-notification>` turn follows when it ends.
- The command gets no terminal on stdin: `read` returns at once, so a command that asks a question gets no answer.

A Codex shell command (`!ls`) is not a prompt either. Codex 0.159.2 strips the `!`, trims the command and runs it through `thread/shellCommand` as a turn of its own; it records no user message. The app-server history item is a `commandExecution` with `source: "userShell"` whose `command` is the shell invocation joined by shlex (`/bin/zsh -lc 'ls -la'`); a paginated rollout stores the same item with `source: "user_shell"` and the argument array, which the live rollout tail keeps. `codex-user-shell.js` recognizes exactly `[shell, "-lc", command]` (a linear parser for shlex's bare, single-quoted and double-quoted chunks) and shows the command as a user row `! ls`, dated by the turn's UUIDv7, followed by its combined output as a `shellOutput` row under "Shell output" with the same 16,384-character cap (one `output` stream; Codex history does not keep stdout and stderr apart). Agent commands and unrecognized shapes stay ordinary command rows. Limits: a command run while another turn is still active belongs to that earlier turn and stays unconfirmed; secrets redacted by Codex make the row differ from the sent text; legacy (non-paginated) rollouts persist no history item for the command, so it can disappear from their history and stay unconfirmed. Unverified: whether the Codex queue observer recognizes a `!cmd` that the TUI queues while a turn runs (its queue entry may not match the sent text), so the "In the CLI queue" state may not appear for it; acceptance after the queued command runs is unaffected. Without this, the outgoing card stayed on "awaiting CLI confirmation" and the command appeared only as a generic command row.

OpenCode keeps a queued prompt in its session's inbox and adds it to the messages only when the model gets it. The history reads the messages alone, so a queued prompt has no row, and a user row is itself the evidence that OpenCode took it.

## Streaming and lifecycle

A shared tmux control client watches output for each subscribed running coding session. It never writes commands to its stdin or injects keys. The `ignore-size` flag keeps it out of terminal sizing. Do not add tmux's `read-only` flag: tmux can select that client for an external `paste-buffer`, causing ordinary Chat delivery to fail with `client is read-only`. The real input probe and synthetic regression exercise this case.

Output hints are coalesced for 200 ms. A bounded current-pane capture derives queue hashes and the current launch identity. Only changed observations are published through the existing Chat WebSocket, shared by all tabs. Queue transitions also invalidate the history cache: SQLite WAL writes do not reliably trigger every expected filesystem notification on every platform. Ordinary output does not cause repeated history reads when the queue is unchanged.

The last subscriber disconnect disposes the control client. Session/account changes, stopped sessions and failed captures clear current observations. Stream disconnects clear the browser's live evidence; reload/reconnect reconstruct it from the current stream without resending. The shared recovery timer re-reads current state without replacing healthy file watchers or the tmux control client. A lost control client is reattached with backoff; no browser polling loop is added.

## Live chat updates

An open session chat reads its native source again on one debounced path (`server/features/chat/chat-streams.js`, 150 ms). Three kinds of triggers feed it, and a burst of them still causes one read:

- **Direct pushes from the CLI.** Claude Code hooks (`native-session-binding.js --record`), and the Codex app-server proxy (`codex-launch.js`) still write `native-sessions/<id>.activity.json` for restarts, and additionally send an `activity` message over the session's native request channel (the Codex proxy, like the server's OpenCode event follower, also sends the two prompt pushes below): the broker's private Unix socket (`/tmp/agentpier-requests-<uid>-<hash>/bridge.sock`, mode 0600). Every connection first authenticates with the per-launch token of `requests/<id>.launch.json`; a push never names a session of its own, it always belongs to the authenticated owner, and only while that session runs on the same profile. A hook process gives up after 1.5 s, so a stopped server never holds the CLI. Sessions without the request bridge (headless pipeline runs) keep the file-based path.
  - `prompt` (Codex proxy and OpenCode event follower): `{kind: "accepted" | "dropped", imageCount, textHash?, reason?}` for a prompt the TUI submitted with `turn/start` or `turn/steer`. `accepted` means the app-server's `item/started` `userMessage` carried the request's `clientUserMessageId`, or, for OpenCode, that the prompt entered the session's inbox (`session.inbox.enqueued`, except ids AgentPier posted itself); `dropped` means a start whose turn completed after a blocking hook without that item (a blocked steer has no reliable sign and reports nothing). `textHash` is the lowercase sha256 hex of the request's text inputs with all whitespace removed; it names the delivery the event belongs to and carries no prompt text. `reason` is at most 500 characters.
  - `prompt-ready` (Codex proxy and OpenCode event follower): the sender watches prompts, so the session's acceptance source is ready. Every reconnect repeats it, so a restarted server learns it again. The `prompt` pushes are lost while the server is disconnected.
- **Targeted file watchers** (`chat-source-watch.js`) on the files the history reader actually used. Known transcripts and database/WAL files are watched directly; on macOS these file watches use kqueue instead of directory-wide FSEvents. The two AgentPier session-metadata directories share one nonrecursive watch each across chats, routing changes by session id. Healthy watchers survive the 30-second recovery read. Only a missing, replaced or failed target is reattached; repeated registration failures back off from one to thirty seconds. Discovery watches are limited to native transcript storage, are armed only after a completed read supplied no source paths, and are removed when the reader supplies paths. A file watch that reports `rename` keeps running unless the file's identity changed, because kqueue also reports in-place writes such as SQLite page updates that way. Claude retains a recursive watch only on the current session's subagent subtree; Codex names its state database/WAL and at most 32 child rollouts that are pending or were written in the last ten minutes, so background child usage still updates an idle parent while finished children cost no watches. A database shared by several Codex chats can still invalidate those chats; an OpenCode chat watches no file (its running server's events and the recovery read cover it); unrelated transcript files no longer do. The last subscriber releases its watches without disturbing other chats.
- **A stat probe** (`chat-source-probe.js`) while the chat has at least one viewer: once a second it checks the reader's source files and repairs missing or failed watches. Besides size and modification time, it checks file identity and change time, so atomic replacement, deletion and recreation are detected even when modification time is preserved. Ordinary writes already covered by a newer read do not trigger another read. A waiting chat without known sources is retried with backoff from one to sixteen seconds, so newly created transcripts do not depend on a directory event without a provider read every second. The readers name their files in the first page as `sources`; the store keeps these paths server-side, scoped to the session's account, tool and project, and clears them on rebinding. Paths never reach the browser. The probe stops with the last viewer.
- **The 30 s recovery re-read** for anything both missed.

### Live reply text

While a CLI generates a reply, its text streams into the session chat as a live assistant bubble ("writing …") below the transcript:

- **Codex**: the app-server proxy forwards `item/agentMessage/delta` notifications; `item/completed` of the agent message (with its whole text, except for a question with choices, which the history brings as a card) or `turn/completed` ends the run. Each run is labelled with its thread; the browser shows only runs of the bound conversation, so sub-agent threads stay out.
- **OpenCode**: the launch wrapper follows the events of the session's private server (`opencode-events.js`). Each text of an assistant message of the followed session is one run (`session.text.started`, `.delta`, `.ended`; a text whose start was not seen shows once it is complete), reasoning and subagent text stay out, and the end of a step or of the session's execution ends the runs. While the model writes a tool call's input (`session.tool.input.started`) the wrapper sends `{type: "preparing", name}` (the tool's name only, never its input, of the newest such call) over the native channel, and `{type: "preparing"}` without a name once every such call was made or failed, text follows or the step ends; a reconnect repeats the current one, and a closed channel clears it. The server turns it into the same `live-status` frame as the Claude bridge mod (`{state: "working", preparing, at}` while it lasts, `null` afterwards), so the chat shows "Preparing edit" and "preparing edit …" alike. The Claude Code bridge mod reports its own over the mod socket. Codex has no such signal yet: its app-server announces a command or MCP call (`item/started`) only once the call is complete, and streams a patch while it is written (`item/fileChange/patchUpdated`) only behind the `apply_patch_streaming_events` feature, which Codex 0.164 lists as under development and off.
- **Claude Code with the bridge mod** (every supported release, version known at launch): the request broker adds a Claude Code mod, `agentpier-bridge`, as its own `--plugin-dir` (`requests/<id>/<id>.claude-bridge`, a copy of `server/features/claude-mod/bridge-mod.js` per launch, because Claude Code writes type declarations into a folder it loads a mod from). The mod runs inside Claude Code and observes, never changes: `turn.start`, `prompt.submit` (see below), `turn.step` (an async generator that forwards every chunk unchanged the moment it arrives), `turn.complete`, `tool.call`, `agent.spawn`, `session.compact` and `session.end`. It sends reports over a second private socket beside the broker's (`/tmp/agentpier-requests-<uid>-<hash>/claude-mod.sock`, mode 0600), because the mod runtime only speaks HTTP (`$.http.fetch` with `socketPath`): `POST /claude-mod/v1/events` with the launch token of `requests/<id>.launch.json` as bearer and the session in `x-agentpier-session`, checked like a native channel's hello (Claude Code launch, session still running on the same profile; 401 for a foreign token, 410 once the session stopped, after which the mod stays quiet). Reports are buffered and sent about every 100 ms, one request at a time; no hook awaits a request, so the TUI never waits for AgentPier. A failed request keeps the turn's start and end, the tools' starts and ends and sends the turn's text again from its beginning; the server can ask for that too (`{resync: true}`) when an offset no longer fits, for example after a restart. The events (`server/features/claude-mod/claude-mod-events.js`, protocol 1):
  - `hello` once the mod loaded (`session.start`, also after a reload of the module) — the handshake that makes the session "mod active";
  - `turn.start` / `turn.complete` (`aborted`, `durationMs`, `usage.input` and `usage.output` when Claude Code reports them) for the main loop;
  - `text` (`turn`, `step`, `block`, `order`, `from`, `text`): the reply's token deltas per text block, appended at `from`; `order` counts the turn's text blocks, so the browser places and replaces them like the MessageDisplay drafts below;
  - `phase: "thinking"` when a thinking block starts. Thinking text never leaves Claude Code; the chat header shows only "Thinking" (cheap and honest about what the turn does, while the reasoning itself stays out of AgentPier, as in the transcript view). Narration is the exception in the transcript: what the model tells the user between tool calls also arrives as a `thinking` block, told apart only by its signature (protobuf field 2 > 1 > 8 reads `narration`, as Claude Code decodes it). The transcript reader shows a narration block's text as an assistant reply (`server/features/chat/claude-narration.js`); live, it is still only "Thinking", and narration rows do not count towards a draft's `order`;
  - `tool.prepare` (`turn`, `step`, `block`, `id`, `name` only) the moment the model begins writing a main-loop tool call (Claude Code's `kind: "tool"` step chunk), while its input still streams, often for half a minute for a long `Agent` call; the input (`kind: "input"` chunks) never leaves Claude Code. A Claude Code without that chunk kind sends none, and a server that does not know the report skips it;
  - `tool.start` / `tool.end` (`id`, `name` only, never the input or result) for the main loop's tool calls;
  - `agent.start` / `agent.end` (`id`, `kind`: the subagent type) when a subagent's or teammate's run starts and ends; its text and tool calls are not part of the session's reply and stay out, as with MessageDisplay;
  - `compact.start` / `compact.end` around a compaction (`/compact` too), not a background precompute;
  - `prompt.accepted` / `prompt.dropped` for a composer prompt (`prompt.submit` awaited with `next(e)`, so it resolves once the prompt entered or was queued, and returns a drop when a hook blocks it): `accepted` carries `images` (the uploaded image file names) and `queued`; `dropped` carries `images` and an optional `reason` (the hook's reason without the prompt text that Claude appends). Only prompts with the `composer` origin are reported; Claude sends no submit event for bash mode or local slash commands. The server dates each report with its own receive time. Any valid report from the mod (and its `hello`) marks the session's acceptance source ready when its body declares the prompt reports (`prompts: true` beside `protocol`); a copy of the mod from before this report, still running in a session launched before an update, sends no such field and keeps the text fallback until the session is relaunched. A `session.end` or a new launch forgets the source;
  - `session.end` when Claude Code exits (a `/clear` is no goodbye).

  The server (`server/features/claude-mod/claude-mod-bridge.js`) keeps this in memory only and never logs streamed text or prompts. Text goes into the same `streamText` reply streams (runs `claude-mod-<turn>-<step>-<block>`, labelled with `turn` and `order`); `turn.complete`, an interrupt (`aborted`) included, ends the turn's runs so the transcript replaces them. A `tool.prepare` ends the turn's runs before the tool block at once: those text blocks are complete, and Claude Code has already written them to the transcript, so the bubble stops saying "writing …" and the transcript takes over; a resend of an ended run (after a failed request) stays out. The chat WebSocket additionally sends `{type: "live-status", status}` frames — `{state: "working" | "idle", phase?: "thinking" | "compacting", preparing?, tool?, tools?, agents?, at}` or `null` — whenever that status changes; the chat header shows Working or Ready at once and what the turn does ("Compacting the conversation", "Preparing Agent", "Running Bash", "Thinking", "1 subagent running", in that order of precedence; MCP tools without their `mcp__` prefix). `preparing` names the tool call the model is writing; it clears when that call starts (or ends, should its start have been lost), with new text or thinking, a compaction, the turn's end or an interrupt. It is named in that status line only (not a waiting dialog or a newer polled state: the newer of the live status and the polled session activity decides); the chat adds no line of its own below the live replies. While a session is mod active, its MessageDisplay batches are ignored and its turns decide Working and Idle (`preferModActivity`; see below), except that a dialog the settings hooks reported afterwards still means waiting and a `Stop` with running background tasks still means working. A new launch or a stopped session forgets the mod's state, so a launch without the mod falls back at once.

  The mod does not load, and AgentPier keeps the fallbacks below, when the Claude Code version is unknown (it is then not installed at all), or when Claude Code refuses hooks modules: `disableAllHooks`, `allowManagedHooksOnly`, `allowManagedModsOnly`, `--safe-mode` or `--bare`, and Anthropic's remote rollout switch. These cases need no detection of their own: without the `hello` handshake nothing changes. Launches without the request broker (headless pipeline runs, a plain `claude`) have no socket in their environment, and the mod stays quiet there. A nono-sandboxed launch gets `--allow-unix-socket` for the mod's socket.

- **Claude Code without the mod** (version known at launch): a separate `agentpier-stream` plugin (`native-sessions/<id>/<id>.claude-stream`, so a release that rejects the event keeps the other hooks) adds an asynchronous `MessageDisplay` command hook. Claude Code calls it once per batch of newly completed lines of an assistant message (`turn_id`, `message_id`, `index`, `final`, `delta`; no thinking, no tool input, nothing for tool-only messages). The hook process sends the batch over the native channel and exits; the server (`server/features/chat/claude-display-drafts.js`) puts batches back in `index` order, because asynchronous hook processes can finish out of order. A turn's drafts hold at most 64 KB together. `Stop` replaces the last draft with its `last_assistant_message` and ends the turn; `StopFailure`, `SessionEnd`, the next `UserPromptSubmit` or a new `turn_id` drop it. A batch that carries `agent_id` (a sub-agent or teammate) is ignored. Because `message_id` is not the transcript's message id, the browser places and replaces Claude drafts by turn and order: a draft gives way once the rows after the last prompt hold as many assistant text messages (narration rows aside) as precede it in its turn. Claude Code reports no hook for an interrupt (Esc) and records it as a user row `[Request interrupted by user]`; that row does not start a turn, so the interrupted draft gives way to the partial reply in the transcript, and the next `UserPromptSubmit` drops it on the server. The same marker ends the session's reported activity, so it stops showing Working. Text is line by line: a long paragraph appears when its line is complete. With hooks disabled (`disableAllHooks`, `allowManagedHooksOnly`) the chat keeps updating from the transcript only.

  _Why a command hook and not an `http` hook:_ the AgentPier server accepts no machine tokens outside its MCP endpoint and requires a browser origin on every write, the sandbox grants sessions the broker socket rather than TCP, and a user's `allowedHttpHookUrls` can block HTTP hooks. The asynchronous command hook reuses the authenticated broker socket, never holds the TUI (Claude Code does not wait for it), and gives up after 1.5 s when the server is down. Its cost is one short Node process per batch.

Codex and OpenCode send the run's text over the same authenticated native channel; after a reconnect they send each run whole again. The server (`server/features/chat/reply-streams.js`) holds at most 64 KB per run and eight runs per session, coalesces token-sized appends for 40 ms, drops runs that end, whose owner disconnects or that stay quiet for two minutes, and stores nothing on disk. The one exception is text Codex gives up for a new message or an interrupt and does not record: the chat [keeps it](architecture.md#answers-codex-cuts-short). `streamText(sessionId, runId, {text, from})` is the provider-neutral entry point. The chat WebSocket sends `stream` frames (`{runId, from, text, thread?, turn?, order?}`: `from: 0` is the whole text so far, which a new socket always gets first; any other `from` appends where that socket's copy ends; no sequence number) and `stream-end` frames. An ended run makes the chat read its transcript again. The browser (`web/features/chat/reply-stream.js`) replaces the bubble as soon as the synced history holds its message: by the same id (Codex items and OpenCode reply texts keep it; OpenCode's history also returns a text that is still being written, so while the stream is further on than that row, the bubble shows and the row does not), by reply order within the current turn, or by a reply of that turn that starts with the streamed text. The two-minute quiet deadline belongs to each run: text arriving for another run must not postpone it. This also expires an abandoned draft while newer replies continue streaming, so it cannot remain stuck on "writing …" indefinitely. An ended run no longer says "writing …"; without a transcript message it fades after five seconds.

## Questions Codex does not wait for

An answer to a card of Codex's question (`request_user_input_async`, [research](research/native-requests.md#questions-codex-does-not-wait-for-01800-2027-01-01)) is a chat message of its own beside the composer's draft, in the envelope Codex itself uses. It differs from other messages in these points:

- **Once.** The first answer uses a `deliveryId` the server derives from the thread and the question (`questionDeliveryId` of the row), the same in every browser: of two answers the receipts let one through. After a rejected or dismissed delivery the next answer gets an ID of its own.
- **The card** leaves as soon as the answer is on its way and returns when the answer is rejected or never reached the server. While the outcome is uncertain it stays away; **Dismiss** on the notice brings it back.
- **The text** holds nothing else: no stop note joins it, and it is never put into the composer. The chat shows the question above the answer. If another browser or the terminal answered first, this browser's own message gives way to the one in the history.

## Claude image messages

Claude image messages are pasted in two steps: first all attached image paths, then, after the prompt shows that many image chips, the remaining text, then one Enter. Claude places chips before the text either way, so chips and text keep their order, and a long text can no longer scroll chips out of a short pane before they are counted. Unlike a single paste, which silently dropped blank lines and path-like lines that were not chips, the text keeps those lines. Quoted absolute image paths count as images, as Claude turns them into chips too. The receipt journal records the extra steps (`images-pasted`, `text-intent`); a question between the two pastes holds the text, and recovery continues with only the text when exactly the chips are visible and submits only when exactly chips plus text are visible, comparing chips independent of their session numbering. If an attached image file was deleted in the meantime, recovery is blocked with its own reason. Details and the validation matrix are in `docs/direct-chat-tui-validation.md`.

A Codex image message keeps the same order: the image paths become `[Image #n]` chips and the rest of the message follows them as text. Paths of attached files that are not images (a text file, a PDF) are no chips, so they stay lines of that text. The chat shows those trailing attachment path lines of a user row (absolute paths in the data directory's `chat-attachments` folder) as file chips with the file name, the full path in the tooltip, and an attached image of a user row is captioned with its file name instead of its path (`web/features/chat/user-attachments.js`). Codex 0.169.1 records the message as one `userMessage` with an `image` block per chip (its data URL under `url`) and one text block whose `text_elements` mark the chips. The chat matches that row to its outgoing card by the image fingerprints of the uploads, in order, and by the text after the chips, compared with the sent message without its image path lines; a file path line has to be there as sent. A message read from the live rollout tail instead of the app-server carries the core field names (`image_url`, `byte_range`, Codex 0.180.0); `codex-live-tail.js` translates them to `url` and `byteRange`, otherwise the row has no image evidence and the outgoing card stays below it, unmatched. Before, the matcher read the data URL only under `image_url`/`imageUrl` and expected every attachment to be an image, so a Codex image message kept its card next to the native row (`tests/fixtures/chat-delivery/codex-user-messages.json`).

Codex refuses the images of one message as a whole when they exceed 32 MiB once base64-encoded (about 24 MB of files) and puts the message back into its own prompt. AgentPier checks that size before anything is typed: a message above it is rejected with `CHAT_IMAGES_TOO_LARGE` and returns to the chat composer, so fewer or smaller images can be sent. Claude and OpenCode have no such check.

## Stop notes

When the owner stops a background task in the chat's **Background tasks** sheet, the server keeps a note for the main agent (`observability.stopNotes`, see [chat observations](chat-observability.md#telling-the-main-agent-about-a-stop)). The chat composer appends the pending note lines to the owner's next message, after a blank line, and sends their ids with it: `POST /api/sessions/:id/input` takes an optional `stopNoteIds`, an array of at most 20 UUIDs (anything else is `invalid`).

- **Which ids count.** The server keeps only the ids of pending notes whose line the text really contains, and none for a text that starts with `/` or `!` (leading whitespace ignored); those messages never carry a note, and the browser adds none to an answer to a question of Codex. The ids it kept are stored on the receipt (`receipt.stopNoteIds`).
- **Receipt hash unchanged.** The receipt hash still covers only `[text, submit]`. The note lines are part of `text`, so the CLI receives exactly the text the browser sent. Text matching, hook-block matching, Claude's prompt-box check and a retry of the same `deliveryId` all keep working as before. `stopNoteIds` is not hashed: a retry names the same notes, and the server filters them against the text again.
- **When notes are consumed.** The server forgets the notes when the receipt is written as `accepted`, or as `handed-off` with `confirmation: "text"` (the sessions without an acceptance source, where no later server event would come), once per receipt (`notesDelivered`). A rejected, failed or cancelled delivery leaves them pending for the next message. If the receipt write itself fails, they stay pending.
- **The browser.** It does not append a note again while an earlier message that carries it is still in the outbox or in its recent deliveries (unless rejected, or taken back into the composer with **Edit message**), and it adds no note that would push the message past 32,000 characters with its attachment lines.
- **Other senders.** The terminal, Telegram, agents, tickets and pipeline turns never carry notes.

## Native spike, 2026-09-12

Disposable profiles, a private tmux socket and a loopback mock provider were used; no real sessions, accounts or provider credentials were used. Tested CLIs: Codex 0.153.4, Claude Code 2.1.269 and OpenCode 1.18.30, with tmux 3.7c on macOS ARM64.

Reproduce a narrow single-message queue/consumption probe:

```sh
node scripts/probe-chat-tui.mjs --native --tool codex --local-mock --bound --http --samples 1 --queue-spike --narrow-queue
```

Replace `codex` with `claude` (OpenCode has `scripts/probe-chat-tui-opencode.mjs`); `--no-color` runs Claude without color. `--narrow-queue` uses 50 columns; `--narrow-queue=24` selects another width. The provider holds the first response for eight seconds. The probe sends a second message via real HTTP, observes the native queue via the real WebSocket, verifies unchanged terminal dimensions, then checks native consumption using the same state function as Chat. It also exercises the existing multiline, long-message, image and guarded recovery cases after restoring the normal terminal width.

Use `--multi-queue` instead of `--narrow-queue` for multiple distinct and duplicate pending messages. The CLIs expose the duplicate queue entries; the application intentionally does not assign one indistinguishable queue entry to an individual delivery. The mock provider chooses the last user marker without deduplicating repeated markers.

Regression fixtures contain only synthetic native frames. Unit/integration coverage includes ambiguous text, old history, scope changes, early OpenCode history, shared WebSocket delivery, normal input with the observer attached, unchanged dimensions and disposal. Mobile browser tests exercise both locales, reload without resending, native-row placement and the queue-to-consumed transition in Chromium and WebKit.

## Known limitations of held messages

- Holds live in the server process. A restart ends them; the receipt then reads uncertain with the reason it waited for, states whether the text was typed, and "Deliver again" holds again if the TUI is still busy. "Dismiss" ends such a delivery instead.
- A menu the user opens in the TUI while a message waits is closed with Escape when it is the rewind selector or model picker (once per message); other menus keep the message waiting.
- Session-level refusals (stopped, reloading, replaced runtime, account switch) still end a message instead of holding it.
- A question that opens in the instant between a paste and a fresh check of the prompt is handled by the held Enter below; a paste that races a dialog drawn before the check can still land in the dialog, as on main.

## Codex and OpenCode prompt guards

Recognized drafts are replaced before sending; native menus and permission dialogs
hold delivery until the user answers or closes them. Visible lost pastes and stuck
submits remain unconfirmed. See [native prompt validation](native-chat-prompt-validation.md)
for the isolated spike, tested CLI versions, terminal sizes and image preparation.

OpenCode's screen is read as of 2.7.0: its permission dialog and question form, a
dialog by the `esc` beside its title, and a queued prompt by the grey bar beside it. Its
acceptance comes from the session's private server, not the screen: the event
`session.inbox.enqueued` of the open conversation is reported over the native channel,
like the Codex proxy's prompt push, and confirms the delivery. Prompts AgentPier sends
over the API itself (AgentBus notices, and chat messages as described below) are left out.

The screen rules were checked against all 32 built-in themes of 2.7.0, on dark
terminals; OpenCode draws 24-bit colours in tmux with or without `COLORTERM`. Two limits
remain:

- A queued prompt is marked as queued only where the theme's border colour is grey (the
  default, `system`, `aura`, `carbonfox`, `cursor`, `vercel`, `vesper`, `zenburn`). Other themes
  colour that bar, and `orng` draws it like a delivered prompt's; there the message reads
  as taken, which the inbox event already says.
- `lucent-orng` draws no edge below the prompt box, so AgentPier cannot read a draft
  there. Messages then take the way
  described under [When the prompt box cannot be read](#when-the-prompt-box-cannot-be-read).

The empty composer of the start screen (after `/new`) shows a placeholder in the theme's
muted colour. It reads as empty in every built-in theme, dark and light, except
`lucent-orng`.

Codex and OpenCode paste each image path individually and await its native chip
before adding the text. A partial image batch is never replayed automatically;
once all images were pasted, recovery can continue with only the missing text.

### When the prompt box cannot be read

The chat never blocks, and a message waits only until OpenCode has drawn its prompt box
(at most 120 s from the start of its pane). A plain message then goes to the open conversation over the session's private server
(`POST /api/session/<id>/prompt`, sent through the launch that owns it) instead of the
terminal. The terminal UI shows it like a typed one, a draft typed there stays, and the
receipt is `accepted` as soon as the server has it. A message sent while a turn runs is
taken as a typed one is (`delivery: "steer"`): with the turn's next model call. Images
are attached under the same `[Image N]` placeholders. Each message has a fixed id that
OpenCode takes once, so asking again after an unclear answer cannot send it twice. The
server's event about that id confirms the message too, when the answer got lost. If it
stays unclear, the message is unconfirmed and nothing is typed. **Deliver again** then asks
the server for the id first, also after a restart of AgentPier or a reload of the session,
and sends the message only if it is missing. It never types one the server may have. When
the server does not have it and it cannot be sent either, the chat says so: its
conversation is not shown to be the open one or OpenCode refused the message (it can then
be restored as a draft), a request waits for an answer, or other messages wait to be
delivered.

The terminal stays the way for what only it can do, at once and unread, at the cursor of
whatever the box holds, with the notice that the prompt could not be read:

- slash commands and `!` lines;
- a conversation the screen does not prove to be the one AgentPier follows. The server
  hears nothing when the user opens a conversation that was already seen (`/sessions`),
  but the terminal's title names the open one (`OC | <title>`). It has to be the followed
  conversation's title, and no other conversation of the account may show the same. One
  without a title yet or two of one name are no proof. AgentPier starts the terminal UI
  with titles on (`OPENCODE_CLI_CONFIG_CONTENT`), whatever **Window title** in OpenCode's
  settings says: turned off while OpenCode runs, the title would stay that of the
  conversation left since;
- the start screen after `/new`: the server does not learn of it, and a message over the
  API would land in the conversation before;
- an agent or model below the prompt box that AgentPier cannot match to the server's,
  for example in a pane too narrow to name the agent.

A dialog AgentPier recognises keeps holding the message.

This is the fallback, not the usual way, because the terminal UI keeps some of its state
to itself. An agent or model picked there (`shift+tab`, `/models`) reaches the server only
with the next typed prompt: after a switch to Plan, a plain API prompt would still run as
Build. AgentPier therefore reads the line below the prompt box and sets that agent, model
and variant first, as the terminal UI does.
