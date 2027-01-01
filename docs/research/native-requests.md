# Native request bridge capability contract

Research and isolated verification: 2026-09-07. No global installs, model inference, or inspection/control of existing user sessions was performed.

## Architecture and compatibility

Chat requests belong to live native channels, not transcript parsing or terminal text fingerprints. The existing real Terminal remains attached to its original tmux session. Newly launched interactive work sessions receive `nativeRequests: {enabled:true,version:1}`. Login, shell and headless pipeline launches retain their previous behavior. Existing Claude request plugins are migrated as described below; their conversations and native processes remain open.

| CLI                 | Implementation                                                                                                        | Evidence                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Codex 0.153.4       | Dedicated native `codex app-server --stdio`, transparent private WebSocket proxy, and the actual `codex --remote` TUI | Installed `--help`, installed generated TypeScript protocol, actual isolated TUI/app-server smoke with injected native requests |
| Claude Code 2.1.263 | Per-launch plugin containing command hooks for `PermissionRequest` and `PreToolUse` matching `AskUserQuestion`        | Installed version/help, official hook contract, actual helper subprocess and public HTTP tests                                  |
| OpenCode 1.18.29    | Per-launch TUI plugin using its existing live `api.client` and `api.state.session`                                    | Versioned 1.18.9 SDK, upstream TUI specification, actual isolated 1.18.29 server/TUI/plugin smoke with injected native events   |

OpenCode was initially absent. After explicit authorization for isolated CLI installation testing, the existing ToolInstaller installed 1.18.29 into an owned temporary data directory and temporary home. Its actual TUI and native server passed the protocol smoke. The temporary installation was removed afterward. Unsupported plugin APIs keep native Terminal handling; normal request integration does not install or switch versions automatically. `nativeRequests.enabled` records launch integration, not a live inference or CLI-version certification.

## Codex

The installed CLI accepts `--remote ws://host:port` and `--remote-auth-token-env NAME`. It rejects WebSocket URLs containing a path. AgentPier therefore uses an ephemeral loopback port and a random bearer token in the TUI child's environment. Tokens do not appear in argv or public session metadata. Only one authenticated TUI connects to the proxy.

The app-server runs inside an IPC-linked detached process group with a live keeper and a second watchdog in the same group. Native work starts after the watchdog is ready; losing either process terminates the group without signaling a stale group ID. Normal TUI exit, termination, abrupt wrapper death and keeper SIGKILL clean up the exact owned backend group, including TERM-ignoring descendants; unrelated processes remain untouched.

The proxy preserves unrecognized native traffic. It mirrors recognized pending requests to the local broker while forwarding the original request to the real TUI. Either a native TUI answer or Chat answer synchronously claims the native request before a single upstream write. Native `serverRequest/resolved` notifications expire the corresponding Chat occurrence. Request IDs retain their original JSON string/number type.

`item/tool/requestUserInput` preserves the complete ordered question array and answers every native question ID with `{answers: {nativeId: {answers: [value]}}}`. Command/file approvals use their `decision` response. `item/permissions/requestApproval` uses the distinct `{permissions,scope}` response; its permission grant lasts the native turn and is labeled accordingly. Deny grants an empty permission object. Only native-offered ordinary command decisions are mirrored. Policy-amendment objects and specialized MCP elicitation forms remain in the native TUI rather than being flattened into misleading generic choices.

Source: [official app-server documentation](https://developers.openai.com/codex/app-server), plus `codex app-server generate-ts --experimental --out <temporary-directory>` from installed 0.153.4. The generated files used were `ServerRequest.ts`, `ServerNotification.ts`, `v2/ToolRequestUserInput{Params,Question,Response}.ts`, `v2/{CommandExecution,FileChange,Permissions}RequestApproval{Params,Response}.ts`, and `v2/ServerRequestResolvedNotification.ts`.

### Questions Codex does not wait for (0.180.0, 2027-01-01)

With a ChatGPT login Codex's default mode offers the model `request_user_input_async` (only for models whose catalog entry names it in `experimental_supported_tools`; `item/tool/requestUserInput` stays the waiting question of plan mode). Codex answers the call at once with `{"accepted":true}` and goes on or ends its turn. No server request is open, so nothing reports the session as waiting, and the request broker has no part in it.

- **The question** is an `agentMessage` item in `item/started`, `item/completed`, `thread/items/list` and the rollout. Its `id` is the tool call's (`call_…`), its `delivery` is `async`, its `text` names titles and options as Markdown, and `questions` holds the structure: `[{ title, options: string[] | null }]`. There are no descriptions, no headers and no multiple choice. The user may always answer in their own words.
- **The answer** is an ordinary user message, a steer while a turn runs and a new turn otherwise. Codex's terminal and desktop app send this envelope, one entry per answered question, and read it back to settle their own questions:

  ```text
  <send_user_message_question_reply>
  [{"answer":"Blue","question":"Which colour?","questionItemId":"[\"request_user_input_async\",\"call_…\",0]"}]
  </send_user_message_question_reply>
  ```

  `questionItemId` is the JSON of tool name, item id and question index. `question` is the title without line breaks, at most 512 bytes; `$` and `@` in it and in the id are escaped, so that the model's words mention no skill or file. Codex recognizes only a message that is nothing but the envelope.

- **Settled** is a question in Codex's terminal by its answer, by any other message of the user (a `!` command aside), by skipping it there, and at the end of the turn. At the end of the turn the terminal only closes its editor: the question stays on the screen and an answer is still understood.

AgentPier reads the structure from the history (`codex-question-row.js`; a shape it does not know leaves the plain text) and derives the open questions from the transcript alone (`openQuestions` in `clis/codex/question-reply.js`, shared with the browser), so a reload or restart neither loses nor revives one. The chat shows them as a card above the composer instead of their text. Unlike the terminal it keeps the card after the turn, because Codex often ends the turn right after asking. Skipping in the terminal leaves no trace in the history, so that card stays until an answer or the next message. The answer goes through the normal [chat delivery](../native-chat-delivery.md#questions-codex-does-not-wait-for).

Sources: `core/src/tools/handlers/request_user_input_async.rs`, `context-fragments/src/answered_question.rs`, `tui/src/async_question_reply.rs`, `tui/src/bottom_pane/async_questions/` and `tui/src/chatwidget/questions.rs` of [`rust-v0.180.0`](https://github.com/openai/codex/tree/rust-v0.180.0), the rollout of a signed-in session, and `tests/integration/codex-question-native.test.js` against the installed CLI.

## Claude Code

Permission hooks return the documented `hookSpecificOutput` decision with behavior `allow` or `deny`. Question hooks return the matching `PreToolUse` or `PermissionRequest` response with `updatedInput` containing the original questions and answers mapped by question text. A live hook invocation supplies the response channel; AgentPier does not invent a Claude native permission request ID. Empty output hands the operation to the native Terminal flow. `PreToolUse` question hooks run before Claude continues, so no native dialog competes with them. For `PermissionRequest`, Claude Code 2.1.288 shows its own approval dialog while the hook is still waiting, so both dialogs are active at once (see below). [Claude hooks reference](https://code.claude.com/docs/en/hooks#permissionrequest)

### Question delivery and runtime updates (2026-09-13)

A connected, visible Claude Terminal view automatically hands pending question
hooks back to Claude, including a subsequent `PermissionRequest` question hook.
Claude renders its own terminal dialog; AgentPier does not choose an answer or
place an HTML question form over the terminal. Opening Terminal from a pending
Chat question also performs this handoff. Chat continues to render questions held
by a live hook as HTML. A question already released to Claude must be completed
in Terminal; changing back to Chat cannot reclaim that native dialog. Subsequent
questions in Chat use the HTML form again. Hidden or disconnected terminal views
do not take questions away from another client. Ordinary tool approvals are not
automatically approved, and uncertain deliveries are not retried.

`node scripts/probe-claude-questions.mjs --local-mock --terminal` verifies this
handoff through the built browser UI, real HTTP broker, and an isolated Claude TUI.
The local provider emits only synthetic questions. The probe checks that the native
question is visible and no answer was selected; it uses no real credentials or
remote model calls. Verified with Claude Code 2.1.273 on macOS arm64.
See the [mobile Terminal screenshot](../screenshots/claude-native-terminal-question-english.png).

Claude caches plugin hook commands. Older AgentPier launches pinned both Node and
the question adapter to the release that started the session. Updating the web
server therefore left those sessions on outdated question handling. New launches
call a private `request-runtime/claude-hook.sh` dispatcher, atomically refreshed by the
running broker (it lay in `requests/` before, where the broker still writes it for
sessions started earlier). The hook command stays stable across subsequent server releases.

At startup, AgentPier migrates existing owned Claude plugin files and records that
the native process still needs to load the new command. Chat displays a one-time
`/reload-plugins` instruction until an authenticated current hook connects. This
native command reloads plugin hooks without restarting the conversation.
[Claude plugin reload documentation](https://code.claude.com/docs/en/plugins#test-your-plugins-locally)
An old adapter's bare `AskUserQuestion` approval is explicitly identified as a
question requiring Terminal handoff; the broker rejects ineffective allow/deny
answers. The update notice alone does not block normal chat.

A published question remains owned by its live hook and reconnects after a server
restart with the same occurrence ID. Question hooks wait up to 24 hours instead
of silently expiring after ten minutes. Initial connection failure falls back
after ten seconds. Ordinary permission hooks share this lifetime since
2026-10-03 (see below). Unsupported question payloads return to native handling before
opening a channel. Answer acknowledgement follows completion of the hook output
write, with no automatic replay after uncertain delivery.

Chat keeps the question form mounted across revision and delivery-status updates,
preserving selections and free text after a retryable failure. Long option labels
wrap within the mobile question panel. Both German and English browser tests cover
these behaviors, including legacy handoff and migration notices.

The real Claude Code 2.1.270 TUI was verified with a disposable home, private tmux
server, synthetic credentials and a loopback provider that only emits
`AskUserQuestion`. The probe checks repeated questions, multiple selections,
multiline Unicode free text, a restart while a question is pending, and the exact
native `tool_result` in Claude's next provider request:

```sh
node scripts/probe-claude-questions.mjs --local-mock --browser
```

With `--browser`, the second answer is submitted through the actual mobile chat
form, built application and HTTP broker, without mocked browser routes.
An optional `--legacy-hook /absolute/path/to/older/claude-hook.js` additionally
starts with that adapter, migrates its plugin, runs `/reload-plugins`, and verifies
the same conversation receives subsequent answers. AgentPier 1.17.0 to 1.17.10 was
verified with this mode. The probe does not use user credentials or send prompts
to a remote model.

### Skip-permissions sessions (2026-10-15)

A session launched with `--dangerously-skip-permissions` (launch mode `bypass`) runs in
Claude's `bypassPermissions` mode, so ordinary tool calls never reach
`PermissionRequest` and no approval appears in AgentPier. Safety checks that Claude Code
2.1.300 marks as bypass-immune (for example dangerous removals) can still prompt and
then use the same hook. `AskUserQuestion` is unaffected: its `PreToolUse` hook runs in
every permission mode. Claude Code exits at startup when this flag runs as root unless
`IS_SANDBOX=1` or its bubblewrap sandbox is set; AgentPier passes neither, so the
account store rejects the mode as root. Verified against the strings of the installed
2.1.300 binary, without launching it.

### Permission lifetime and terminal handoff (2026-10-03)

Ordinary Claude tool approvals (`PermissionRequest` without `AskUserQuestion`)
used to leave chat silently after 590 seconds, and a server restart dropped them.
Permission hooks now use the same lifetime, ten-second connection window and
reconnection after a restart as question hooks.

Claude Code 2.1.288 shows its own approval dialog in the terminal while the
hook is still waiting. Both dialogs are active, so these rules apply:

- **Deny or Esc in the terminal.** Claude aborts the hook, and the chat request
  disappears.
- **Approval in the terminal.** Claude does not abort the hook. The waiting
  hook watches the transcript that holds the call for the `tool_use` that
  matches its tool name and input. For the main agent that is the session
  transcript (`transcript_path`). See below for subagents. Only a call appended after
  the hook started, or one among the last ten lines when it started, can match.
  An older identical call without a result is an orphan of an interrupted run
  and is ignored. The target is re-evaluated on every read. When that call's
  `tool_result` appears, the hook exits with no output, and chat drops the
  request without a notice. Approving a long-running tool in the terminal
  therefore keeps the chat entry until the tool finishes. A chat decision made
  in that window is ignored by Claude.
- **Subagent calls.** A hook that fires inside a subagent carries `agent_id`
  and `agent_type`, but `transcript_path` still names the session transcript.
  Claude Code writes the subagent's calls to
  `<dirname>/<basename without .jsonl>/subagents/agent-<agent_id>.jsonl`
  instead, beside a `.meta.json` file, and every record there carries the same
  id as `agentId`. Claude's hooks reference shows `agent_id` both bare and
  with the `agent-` prefix; the hook drops one leading `agent-` before it
  builds the file name. The hook watches only that file, and waits for it to
  appear. It does not also watch the session transcript, because an identical
  call of the main agent there would settle the wrong request. The id is joined
  into the path only when it matches `^[A-Za-z0-9_-]{1,64}$`; any other value
  falls back to `transcript_path`. Subagent approvals therefore wait as long
  as main-agent approvals, and a terminal decision withdraws them the same way.
  Until 2026-10-28 the hook watched only the session transcript, so every
  subagent approval left chat after 590 seconds while Claude's dialog kept
  waiting. Verified against the session folders of Claude Code 2.1.285.
  According to the hooks reference, in-process teammates also carry
  `agent_id`. Where their transcript lives is unverified; if the derived file
  never shows their call, the rules for unmatched calls below apply.
- **No matching `tool_use`.** This covers calls whose recorded input differs
  from the hook's, and calls found in no watched transcript, for example after
  a future change of the transcript layout. Since 2026-10-30 such a card keeps
  the full hook lifetime instead of leaving chat after 590 seconds. It closes
  earlier when the transcript shows that Claude decided: a later `tool_result`
  for an open call of the same tool (an approval or a denial in the terminal),
  or a call from a later assistant message, which means Claude moved on
  (`stale`). Since 2026-11-10 "later" is measured from the latest open call of
  the same tool, which stands in for the hook's own call: only a call of another
  tool in another assistant message after it ends the card. Calls of the same
  assistant message do not count, before or after it, because Claude streams
  several calls of one message before it runs them, and the hook may start
  before Claude wrote that message. While the transcript shows no open call of
  the same tool, nothing counts as moved on and the card keeps the hook
  lifetime.
- **A later call while the exact call waits.** A matched card ignores it and
  closes only on its own call's result.

Every request that ends without an answer from chat is audited as
`request.expired` with `details.cause`: `timeout` (the hook lifetime ran out),
`native` (decided in the CLI's own dialog or TUI), `stale` (the CLI moved on),
`socket` (the request channel closed), `discard` (the session stopped) or
`startup` (a Claude startup screen left the terminal). Claude's startup screens
(folder trust, theme, API key and the other first-start dialogs) arrive as
permissions; their audit entries carry `details.startup: true`, so statistics count
them apart from tool permissions. The inbox shows the cause on a card that already
ended.

### Claude trust for the chat attachment folder (2026-11-17)

For interactive launches and reloads, AgentPier passes the session's attachment
folder in `permissions.additionalDirectories` via inline `--settings`. Claude Code
lists it under `/permissions` → **Workspace** and reaches `SessionStart` without
waiting for a second trust decision. The grant lasts for that process. The project
itself still requires workspace trust. Headless pipeline turns skip the grant.

Verified with Claude Code 2.1.340 and 2.1.351 in temporary homes. With `--add-dir`,
even an already trusted project stopped at "Adding a new directory:" before hooks
ran. Earlier AgentPier versions wrote `projects[<real path>].hasTrustDialogAccepted`
in managed profiles to avoid the prompt. Local accounts still stopped at every
new folder. Existing trust entries stay untouched.

For sessions already waiting at the original dialog ("No, exit" and "Yes, add it"),
the chat can still show a startup request (`subject.dialog: "addedFolder"`, with the
path) before and after the native receipt. Recognition is anchored on the dialog's
own rule and heading, requires the session's attachment folder or its real path
(rejoined across wraps), the exact choices and Claude's footer or its hint after a
refused confirmation. Claude takes Enter on "Yes, add it" only right after ↓, so an
answer that finds Yes already selected steps up and down again before Enter. A
dialog for any other folder stays an unknown startup menu before the receipt.

```sh
node --test tests/unit/claude-added-folder.test.js tests/unit/claude-attachment-trust.test.js \
  tests/integration/claude-added-folder-prompt.test.js
AGENTPIER_CLI_HOOK_CONTRACT=1 node --test tests/integration/claude-activity-hooks-contract.test.js
```

### Hooks across AgentPier updates (2026-10-30)

New hook invocations always run the current release through the dispatcher. A hook
that is already waiting when AgentPier updates keeps the code it started with, for
up to the 24-hour lifetime. When such a hook reconnects, the broker's `ready`
message names the current hook file (`hook`). If it differs from the file the hook
runs, the hook hands its request over: it starts the dispatcher with the same hook
payload and passes its occurrence key, channel epoch and deadline in
`AGENTPIER_CLAUDE_HOOK_HANDOVER`. The successor joins the broker under the same
epoch, the broker moves the request to the new socket, and the successor's answer
reaches Claude through the waiting hook's output. The card, its id and its audit
stay the same, and no session restart is needed. Hooks of releases before
2026-10-30 cannot hand over; their requests end with their own rules. A Claude
process that still caches a command from before the dispatcher shows the
`/reload-plugins` hint described above.

### Remembered and default approvals (2026-10-30)

The broker answers a new permission request before it becomes a card when the
default list or a remembered approval covers it (`request-approvals.js`,
`cli-approval-defaults.js`, `shell-command.js`; since 2026-11 the default list also
checks git options against a list per subcommand, keeps `git`, `npm` and `cd` inside
the session's project and judges what the shell can expand a word to:
`git-read-options.js`, `rg-read-options.js`, `approval-place.js`,
`shell-expansion.js`, `secret-names.js`; `search-reach.js` keeps a recursive search
inside the project and away from hidden files, and `risky-forms.js` lists the forms
a remembered program does not cover). It sends the CLI's own "allow once"
answer (`allow` for Claude Code, `accept` for Codex command and file-change approvals,
`once` for OpenCode) over the same channel and audits `request.answered` with the
decision and `auto: true`. A delivery result is handled outside the socket's publish
queue, because the automatic answer waits for it inside that queue. All three CLIs
support it: none of them needs its own remembered rules, because AgentPier answers each
matching call. Codex's `item/permissions/requestApproval` (extra sandbox permissions)
is never remembered or answered automatically. See
[remembered approvals](../inbox.md#remembered-and-default-approvals).

A focused terminal view hands pending tool approvals to Claude in the same way
as questions. The "Answer in terminal" action does the same from chat. A
handoff never approves anything.

When a tool approval leaves chat through a handoff or a timeout, chat shows the
notice "Claude is waiting in the terminal for your approval" ("Claude wartet im
Terminal auf deine Freigabe").
The notice does not block chat. It is cleared by any of these:

- the next native request;
- the next chat message delivered to that session;
- a ten-minute time-to-live.

It can also be dismissed. The "Answer in terminal" action does not show it in the
tab that used it; a focused Terminal tab that took the approval over leaves it in
chat, so chat still says that Claude waits in its own dialog.

Permission subjects name their target:

- A subagent's approval names the agent from `agent_type` (at most 200
  characters): "From the general-purpose agent" ("Vom Agenten
  general-purpose"). The line needs `agent_id`. A session started with
  `--agent` carries `agent_type` alone; its main agent asks without the line.
- `EnterWorktree` shows `EnterWorktree: <tool_input.path>`. Other tools'
  `path` inputs, such as the Glob or Grep search root, are not subjects.
- `Workflow` shows `Workflow: <meta.name>`, with `meta.description` as the
  description. Both come from `tool_input.meta`, or from the top-level string
  properties of the literal `export const meta = { … }` in
  `tool_input.script`. Nested properties and anything after the object are
  ignored. The script is scanned as text and never evaluated.

The behaviour was verified with an isolated probe. The probe used the real
Claude Code 2.1.288 TUI, a private tmux server, a disposable home, synthetic
credentials and a loopback provider that emits one `Bash` call. It checked
that:

- the native dialog is visible while the hook waits;
- the request survives a broker restart;
- terminal deny and terminal approval each withdraw the chat request without a
  notice;
- a handoff leaves the native dialog and the notice.

## OpenCode

The loader requires `default export {id,tui}`; named exports alone are ignored. A regression test and actual native loading verify this boundary. The 1.18 TUI plugin API exposes `api.route.current`, `api.state.session.permission(sessionID)`, `api.state.session.question(sessionID)`, `api.client`, and lifecycle disposal. AgentPier only mirrors requests owned by the currently visible native session and rechecks that native state before delivery. [TUI plugin API specification](https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/opencode/specs/tui-plugins.md)

Permissions call `api.client.permission.reply({requestID,reply})`; questions call `api.client.question.reply({requestID,answers:string[][]})`. Questions do not become a new chat message. Native missing/resolved requests remain non-repeatable. [Versioned 1.18.9 SDK](https://raw.githubusercontent.com/anomalyco/opencode/v1.18.9/packages/sdk/js/src/v2/gen/sdk.gen.ts)

The native `always` decision applies to suggested patterns for the current OpenCode session. The UI labels it as session-scoped and includes those future patterns in request details. [OpenCode permission semantics](https://opencode.ai/docs/permissions/#what-ask-does)

## Shared delivery and privacy contract

- Browser occurrence IDs are HMAC-derived from a per-launch secret, helper epoch and local occurrence key. They are separate from native request IDs and retain identity across a web restart only when the still-running helper confirms the request remains pending.
- The broker requires session/account/tool ownership, live connection and exact expected revision. It validates permission choices and complete question coverage before claiming an answer. Failed or uncertain delivery cannot be retried automatically; native Terminal remains available.
- The native helper also claims before awaiting I/O. Browser double-clicks, two browser clients, delayed requests, resolved native prompts and repeated identical content cannot trigger a second answer.
- Question option values are native labels. This avoids interpreting arbitrary free text such as `o0` as an invented choice identifier. All questions, multi-select flags, descriptions and secret flags remain available to the UI.
- Only occurrence metadata and a small decision enum enter audit/notification events. Native request IDs, launch tokens, commands, prompts and answers are excluded. A bounded private created-event ledger prevents duplicate initial events across helper reconnection and web restart.
- `requests/` is runtime state and must be excluded from restore. Historical snapshots cannot recreate actionable requests. Claude's stable dispatcher resolves the running server's adapter; legacy cached commands and other active release helpers may still reference older immutable releases until their native sessions reload.

## Reproducible verification

`node scripts/smoke-native-requests.mjs /absolute/path/to/codex` launches a temporary home, an inert localhost provider, the actual Codex app-server and actual TUI. It injects synthetic native request frames into the owned transport, checks Chat question delivery, presses Enter in the owned native question UI, rejects a stale Chat answer, and sends a native permission denial. It explicitly blocks any `turn/start`; no inference request is made. The first native run caught the unsupported URL-path form and the corrected bearer transport passed.

`node scripts/smoke-opencode-requests.mjs /absolute/path/to/opencode` uses the real native server, real TUI, and unmodified request plugin. A loopback HTTP/SSE proxy injects synthetic native question/permission events and captures their exact SDK replies. It checks Chat question delivery, permission denial, a real Terminal Enter answer, stale Chat rejection and exactly one reply. Model-turn endpoints are explicitly blocked and all provider credentials/configuration are isolated; no inference occurs. The first contract check caught the required default-export module shape.

Focused unit/integration/blackbox/property/matrix tests cover the real Unix and WebSocket transports, actual Claude helper subprocesses, native OpenCode client calls, complete forms, free-text collisions, exactly-once delivery, native races, disconnection, web restart deduplication, owner authentication, symlinked storage, a competing broker, unknown delivery, and per-launch profile/mode isolation.

## Codex startup hook trust (2026-09-12)

Codex 0.153.4 performs startup hook review locally in its TUI, rather than issuing
an app-server approval request. The owned proxy now observes the TUI's initial
`hooks/list` exchange before thread start/resume and publishes untrusted/modified
hook metadata to the existing request panel in both Chat and Terminal. Buttons and
explanations are localized in German and English; native hook definitions remain
verbatim review evidence. Nothing is trusted automatically.

The request panel retries a read that takes more than five seconds, so a stalled
initial HTTP response cannot stop approval polling. An aborted response cannot
replace a newer request list. This also applies before the first conversation is
bound; the launch dialog opens the same request panel as an existing session.
See the [English mobile startup approval](../screenshots/codex-startup-hook-trust-retry.png).

A Chat decision controls only the recognized native startup menu under the session
lock. It verifies account, private launch identity, hook count and selection before
sending one Enter. Trust succeeds only after observing the native `config/batchWrite`
response for the exact displayed hook hashes, using Codex's own persistent trust
storage. Terminal decisions, thread startup and channel closure retire stale requests.
Unexpected menus, changed launches or unsupported layouts never receive blind Enter.
The currently supported menu includes the clipped warning at 50 columns; arbitrary
custom keymaps and future native layouts are not assumed compatible.

Fresh Chat input never reaches the native startup menu, also before request polling
catches up: the message is held (`pending`, `waiting: "request"`) with its journal
still `reserved`, and is delivered once the menu is answered. The original draft
does not need to be dismissed or retyped.

The startup menu's default, **1. Review hooks**, opens Codex's hooks browser (also
reachable with `/hooks`), where a bare `t` trusts every listed hook and space toggles
one. Codex 0.169.1 starts the thread before that browser, which retired the startup
card, and AgentPier read the browser neither as a blocking screen nor as a dialog, so a
chat message typed into it could trust hooks the owner never looked at
(AGENTPIER-397). `requests/codex-hook-browser.js` now recognizes its list and detail
views (fixtures captured from Codex 0.169.1): while they list hooks to review, chat
input is held and the session shows a `codexHookTrust` card whose trust choice presses
`t` in the list view and whose skip choice closes the browser with Escape; without
hooks to review the browser reads as a dialog that holds input as well.

Reproduce using only disposable profiles, private tmux and the loopback mock provider:

```sh
node scripts/probe-chat-tui.mjs --native --tool codex --local-mock --bound --hook-trust --http --samples 1
```

The probe starts without hook-trust bypass, approves at 50 columns through the real
HTTP endpoint, verifies native persistent trust, holds input before paste and
delivers the original message after the answer without a retry. It also runs the existing busy queue,
multiline, long-payload and recovery checks. No real user credentials or sessions
are used. This requires no new runtime dependency or installer exception.

### Claude workspace trust

Claude Code 2.1.269 displays `Accessing workspace` before running its hooks. During
that initial phase only, the broker checks the owned request/binding launch records
and the complete current native trust menu, including the exact displayed workspace
path (with native line wrapping). Once the matching SessionStart receipt exists,
transcript text cannot create a new startup permission. Chat and Terminal show a
localized folder approval with the full workspace path, or the option to exit.

An explicit answer uses the session lock, rechecks launch identity and native
selection, then sends one Enter. The brief native startup input-settling window is
respected before sending keys. Success requires Claude's recorded workspace trust
or the matching native binding receipt. AgentPier writes no workspace trust, including
for the chat attachment folder
([Claude trust for the chat attachment folder](#claude-trust-for-the-chat-attachment-folder-2026-11-17)).
Ordinary Chat input is held at this menu even before request polling and is
delivered after the answer.

The isolated native probe covers the 50-column menu, real HTTP approval, holding
before paste, and delivery of the original message once the following startup dialog
(the API key confirmation) was answered in the terminal:

```sh
node scripts/probe-chat-tui.mjs --native --tool claude --local-mock --bound --folder-trust --http --samples 1
```
