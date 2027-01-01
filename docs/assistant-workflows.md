# Agent workflows

AgentPier reuses existing project memory and coding pipelines. OpenClaw remains
responsible for personal memory, scheduled execution and routine history. This
slice adds explicit project access, action approvals and links between those
existing systems. Gmail, Microsoft 365, Google Calendar, Apple integrations and
sandbox decisions remain deferred.

## Project access and actions

In the agent's settings, **Access › Projects** and **Access › Pipelines**, add
registered projects and pipelines, then save. All agents, including permanent team members,
start with empty project access. In their team turns, team members can only
request coding tasks on their parent's access (see below). Project access
permits searching and reading that project's existing memory.
Personal OpenClaw notes remain independent.

Enable memory change proposals to let an agent suggest exact titles/content.
Every write requires approval, including when coding has standing permission.
Updates carry the expected memory revision; an intervening edit fails instead of
being overwritten. Stored provenance identifies the proposing agent and action.

Coding starts use selected existing pipelines and their configured accounts.
By default each proposal requires approval. Standing permission permits starting
the selected pipelines without another approval. The separate publishing setting
permits a pipeline with a publish node; it does not add publishing to a pipeline.
Saving captures pipeline/profile definitions and their account references. After
changing a pipeline or profile, review the current configuration and save project
and pipeline access again in the granting agent's settings (**Access**); for
shared access, this is the lead. Until then, a coding request returns
`PIPELINE_ACCESS_CHANGED` before creating an approval card or starting a run.
Retrying the same request cannot refresh the owner's grant. Older versions report
only `CONFLICT` for this condition. After saving, ask the agent for a new proposal.
If the settings have no changes to save, remove the affected pipeline and save,
then add it back and save again. A changed access revision invalidates pending
proposals.

Project access never follows a project to another entry. When you merge an older
project entry (**Projects → Merge older entry**) or a folder's `git init` moves its
project to the Git identity, the older project leaves every agent's access, its
proposals that were not started yet fail with "Access or pipeline changed since the
request. Nothing was started.", and each changed agent is audited as
`assistant.updated` (`kind: "project-rebind"`). Proposals for other projects stay
valid; SSH command approvals follow their host's SSH access instead. Grant the
remaining project again if the agent should keep working on it. The merge AgentPier
makes on its own at start-up for older entries of the same folder
([Project identity](memory.md#project-identity)) skips every entry an agent holds, so it never takes
access away; until you merge such an entry, the agent's **Access › Projects** lists
it as "_name_ (older entry)". A `git init` move
made while agents were switched off finishes when the agents are back and the project
is used again. After a merge made while agents were switched off, saving **Access**
cleans up: it drops granted projects that no longer exist and says how many it removed; both
`PUT /api/assistants/:id/work` and `PUT /api/assistants/:id/access` list them in
`removedProjectIds`. A granted pipeline that was deleted later likewise leaves the grant
with the next save, from **Access** or from the project, instead of blocking it; a
pipeline newly selected that does not exist is still refused.

Ask the agent to inspect project knowledge or propose a concrete coding task.
The workspace tool first discovers the granted project/pipeline IDs. Approval
shows the project, pipeline, exact task and optional base branch, or the exact
memory change. Owner decisions are available in the agent's settings (**Overview › Actions and coding
tasks**) and in its chat; Telegram-origin
proposals also have approval buttons bound to the original channel/chat/user.
Approvals expire after 24 hours. After approval of a coding pipeline or session
start, AgentPier automatically sends the requesting agent's chat the launch outcome
and run or session ID. A busy chat retries delivery without starting the work again;
the pending delivery survives a restart. A session wake can steer that session,
while a pipeline wake can read the approved run's status and artifacts. The wake
does not grant permission to start additional work. When a project knowledge change is declined,
expires or fails, AgentPier sends the requesting agent's conversation one attributed
follow-up turn saying it was not saved, so the agent does not keep believing it was
stored. The model cannot grant itself access or accept
human review gates inside pipelines. Forwarded Telegram messages are quoted data
and cannot invoke workspace, reminder or routine tools as owner instructions.

## Direct folder access

Under **Access › Projects**, each allowed project has **Direct folder access**:
**None** (the default), **Read** or **Read and write**. The level belongs to the
project grant: removing the project, or a merge that drops it, removes its level too.
The agent's instructions list every granted folder with its project ID, path and
level, and the workspace tool's `catalog` names them as well.

The agent uses the folder through `agentpier_workspace`: `files_list`, `file_read`
(by line `offset`/`limit`), `files_search` (a literal text), `image_view` with
**Read**, and
`file_write` (a whole file, at most 64 KiB; with `append: true` added to the end, so a
larger file is written in parts) and `file_edit` (an exact text that occurs once, or
`replaceAll`) with **Read and write**. AgentPier performs every operation
itself; OpenClaw's own `read`, `write` and `edit` tools stay confined to the
agent's workspace (`tools.fs.workspaceOnly`), because widening them would also let
outgoing media read any file on the host. With **Read**, `agentpier_share_file` and
its `projectId` hand the owner a file from the folder in the chat, in every turn of
his chat (see [files from agents](agents.md#files-from-agents)), and `agentpier_pinboard`
pins it on the agent's pinboard (see [pinboard](agents.md#pinboard)), where it is read
from the folder again every time it is opened.

`image_view` shows the agent one PNG, JPEG, GIF or WebP file of the folder, up to
6 MiB, as an image the model sees: `file_read` refuses binary files
(`PROJECT_FILE_UNSUITABLE`, whose reason points images to `image_view`), and
OpenClaw's own `view_image` stays in the agent's workspace. The path is resolved like
every read (no `.git`, no links leading out, no hard links, never AgentPier's data);
the type comes from the file's bytes, as for uploaded chat images, and other files are
refused with `PROJECT_IMAGE_UNSUITABLE`. It needs the viewing agent's own **Read
images** (for a task member the lead's grant, for a permanent member its own switch or
its lead's share, see [agents](agents.md#sharing-a-leads-access-with-permanent-members))
(`IMAGES_OFF` otherwise) and a model that takes images (`MODEL_TEXT_ONLY`; a
connection AgentPier cannot judge is left to the runtime, as for chat uploads). Each
view is audited with its path and size, like a change.

- **Who:** the owner's own turns (in AgentPier or the paired Telegram chat), a
  task member's team turns, a lead's tasks for a permanent member (its own folders,
  read-only unless the task may change files, and what the lead shares; a write share
  changes files in every task of that lead, capped at the lead's own level; where
  both apply the higher level counts), a lead's own follow-up on its member's result (its own folders
  only, never shares) and the agent's own routine runs. On the owner's own agents
  every run of their chat counts (AGENTPIER-276): their turns, reminders, check-ins and
  OpenClaw's runs without a turn such as a background command's follow-up, unless
  the chat's latest turn was forwarded or members' content. A routine reads the
  agent's folders and its lead's standing shares and changes files while its **May
  write** is on, which it is by default for the agent's own routines on the owner's
  agents (a routine the member's lead set up writes only when the owner switched it
  on or while the lead uses its team **Autonomous**ly); otherwise
  `ROUTINE_READ_ONLY`. Without **May write** the catalog and every file result report
  `access: "read"`, even where the grant is write, so the agent does not plan a change
  it cannot make.
- **Paths:** relative to the project folder or absolute inside it. Every call
  resolves the real path again: `..`, `~`, URL forms, control characters and
  backslashes are refused, links may point anywhere inside the folder but never out
  of it, and `.git` (in any spelling, also through a link) is never read or written.
  AgentPier's own data directory is refused even when it lies inside a project,
  or when the project is granted at `/`. It is recognised by device and inode on
  every folder from the file system root down, so no other spelling of it reaches
  it: another case on a file system that ignores case, or the macOS firmlink
  `/System/Volumes/Data`, which `realpath` does not resolve. A search skips it the
  same way. If its identity cannot be determined, every call is refused and the
  server logs one line with the code `PROTECTED_ROOT_UNAVAILABLE`. Writes also stay
  out of the installed application (`AGENTPIER_INSTALL_ROOT`, for example
  `~/.local/share/agentpier-app`); reading it is allowed.
  Pipeline run checkouts (`.agentpier-worktrees`) can be read but not changed.
- **Writes:** go to a temporary file beside the target and replace it by rename. A
  link inside the folder is resolved first, so the write lands at its real target;
  only a dangling link is left at the target name, and the rename replaces that link
  instead of creating whatever it points to. Files with a second hard link, FIFOs and
  other special files are refused for reading and writing. Edits and appends change
  only valid UTF-8 files (`PROJECT_FILE_ENCODING` otherwise), so a Latin-1 file is
  never rewritten with replacement characters; reading stays lenient. Changes need
  the running Gateway's proven tool guard (the same condition as native writes) and
  are refused with `PROJECT_WRITE_UNAVAILABLE` before it reports.
- **Folder swaps:** the path checks and the open are separate steps, so a process that
  can already change the folder, such as an agent with shell, could swap a parent
  folder for a link in between. Every file a read, `image_view`, search, edit or
  append opens, and every temporary file a write creates, is therefore opened without
  following any link (`project-open.js`): on macOS the kernel refuses a link in any
  part of the path (`O_NOFOLLOW_ANY`), on Linux the opened descriptor's own path
  (`/proc/self/fd`) must be the checked path. Such a swap ends in
  `PROJECT_FILE_UNSUITABLE`, never in a file outside the folder. Folder listings and
  the folders search walks are read in the folder as opened (`inFolder`): on Linux
  through the opened folder's descriptor (`/proc/self/fd/<fd>`), so a swap never
  lists outside names or sizes; on macOS the folder is opened again before and
  after reading and a changed folder (device and inode) is refused, which narrows
  but does not close the race (a swap that is undone before that check stays
  unseen; contents are never read through it). On Linux without a readable
  `/proc`, listings are refused and search finds nothing, rather than reading
  unchecked (fail closed). Creating missing folders and the final rename of a write
  stay path-based: macOS has no race-free primitive for them; on Linux
  `/proc/self/fd` would work as well but is not used, since a swap there can only
  make the rename fail (it names the temporary file and the target in the same
  folder in one call) or create an empty folder outside, below which the temporary
  file is then refused.
- **Audit:** each change is one `assistant.updated` record (`kind: "project-file"`)
  with the project, the relative path, `fileChange` (`create`, `replace`, `edit` or
  `append`), the size in bytes and, for a member, its member ID; never the content.
  The tool call and its result stay in the agent's chat history.
- **Limits:** 2,000 lines per read. Files up to 1 MiB are read whole; larger ones by
  line range (`totalLines` is then unknown), scanning at most 256 MiB per call.
  Edits work on files up to 1 MiB, appends keep a file at most 16 MiB, and one write
  carries at most 64 KiB (`PROJECT_WRITE_TOO_LARGE`; a call above the bridge's
  128 KiB request limit reads `REQUEST_TOO_LARGE`). Search skips `.git`,
  `node_modules` and run checkouts, follows no links, sniffs the first 8 KiB of every
  file and skips binaries and files over 1 MiB, and stops after 5,000 files, 32 MiB
  read or 200 matches.

### Browser uploads from folders

An agent with **Use a browser** can upload a file from a folder it may at least read,
or from its own workspace, through its own browser, for example a finished episode to
YouTube Studio. OpenClaw's browser takes upload files only from its own uploads folder,
so the agent first calls `agentpier_workspace` with `browser_upload_stage`: `path`,
`projectId` for a project folder (without it the path is in the agent's own
workspace) and optionally `site`, the website's host name as the agent declares it.
AgentPier answers with `uploadPath`, which the agent passes unchanged in the browser
tool's `upload` action (`paths`, with `ref`, `inputRef` or `element`). An upload the
owner asked for needs no further approval.

- **Who and which folders:** the same turns and levels as every read above (the
  agent's own folders, a task member's grant, its lead's shares, routines read-only),
  with the browsing agent's own **Use a browser** (`BROWSER_NOT_GRANTED` otherwise;
  in a team turn the task member's own). A restricted user's agent reaches only the
  folders its own grants allow. Without `projectId` the file comes from the browsing
  agent's own workspace: never its prompt files, `skills/` or `.agents/`, and from
  `attachments/` on a shared agent only a file sent in the turn's own chat. A Hermes
  agent may also name a file of the calling chat's own file folder by its absolute
  path ([Hermes chat files](hermes-runtime.md#chat-files)).
- **Checks:** the path is resolved like every read (no `.git`, no links leading out,
  never AgentPier's data), and the file must be a regular file without a second hard
  link, opened without following any link (`project-open.js`), at most 8 GiB
  (`UPLOAD_TOO_LARGE`). AgentPier copies it from that opened descriptor, one copy at a
  time per agent, within three files per agent and 16 GiB for all agents (copies in
  progress included), leaving 1 GiB free (`UPLOAD_NO_SPACE`); a copy over 270 seconds
  is cancelled (`UPLOAD_TIMEOUT`). See
  [browser uploads](assistant-gateway.md#browser-uploads) for where the copy goes and
  how long it stays.
- **Only the agent's own files:** the browser tool guard lets an `upload` name only
  files the calling agent staged and that are still staged. A project file named
  directly, another agent's file, OpenClaw's shared media and upload folders and any
  other path are refused with a reason that tells the agent to stage the file first.
- **Audit:** one `assistant.updated` record (`kind: "browser-upload"`) when the file
  is staged (`browserUpload: "staged"`, with the turn: its attempt, task member,
  routine or lead task) and one when the browser upload finished
  (`"uploaded"`, or `"failed"` with outcome `failure`, with the attempt, member or
  routine of that call). Each names the agent, the project (or `workspace: true`), the
  relative path, the size and `declaredSite`, the site the agent named, which
  AgentPier does not check against the page; never the content.

A lead passes folder access to its task members with `projects` in its grants
(`{ "<projectId>": "read" | "write" }`), at most at its own level, visibly and without
your approval like its other grants. What a member uses is resolved on every call:
when the lead drops to **Read** or loses the project, the member does too. The
member's **Access › Granted by the lead agent** shows the levels it has now. A member
kept as a permanent agent keeps no folder access its lead granted; grant it yourself
in its **Access** tab.

A lead can also share its folders and coding projects with its permanent members,
standing or for one delegated task, apart from the access you give them; in a task
from the lead those shares count beside the member's own folders and projects. The
member's own folders change only in a task that may change files, a folder the lead
shares with write access in every task of that lead. Coding requests on a shared project always wait for your approval and
run on the lead's grant. You see and revoke each share in the member's **Access ›
Shared by the lead agent** and in the project's Agents section
([sharing a lead's access](agents.md#sharing-a-leads-access-with-permanent-members)).

## Projects agents create

`agentpier_project` lets an agent make a project of its own for new work.
It has three actions:

- `create` (`name`, optional `git`, optional `coding`) returns `projectId`, `name`,
  `path` and `coding`;
- `coding` (`projectId`, `enabled`) switches coding sessions on or off;
- `list` returns the projects this agent created, each with its folder level and
  whether coding sessions are on.

- **Who and when:** the owner's own agents and leads that are not archived. Team
  members, user agents and agents with their own Telegram bot for other people never
  hold the tool. It works in any run of the owner's chat (AGENTPIER-276): their messages,
  scheduled and result turns, goal continuations and runs without a turn. A routine's
  or hook's own run, team requests and forwarded content answer `FORBIDDEN`.
- **Where:** the project is a new folder directly in the owner's default working
  directory (`defaultCwd`, the home folder while unset). The name is a short, plain folder name:
  no `/` or `\`, no control or disguising characters, no leading dot, not `.` or `..`, at
  most 255 bytes (`PROJECT_NAME_INVALID`), and at most 48 characters and 6 words (split
  at spaces, hyphens and underscores) so that a request pasted in as the name is refused
  (`PROJECT_NAME_TOO_LONG`, which asks the agent for a few words such as
  `shop-redesign`). An existing entry of that name is never adopted
  (`PROJECT_EXISTS`). The folder must be registered as a project of its own: if the
  default folder lies inside a Git repository, or the folder resolves to a known
  project, creation fails and nothing is left behind (`PROJECT_FOLDER_UNAVAILABLE`).
- **Git:** `git init` runs by default; `git: false` skips it. A failing `git init` fails
  the call.
- **Grant:** the agent gets the project with **Read and write** for its folder, and
  coding sessions with `coding: true`. Only these fields are written, without
  cancelling the agent's pending approvals. `coding` works only for projects this
  agent created (`PROJECT_NOT_CREATED_BY_YOU`) and, to switch on, only while the agent
  still holds the project with write access; otherwise it answers
  `PROJECT_NOT_GRANTED`. Switching off always works.
- **Limit:** none of its own; each creation counts toward the agent's loop guard
  (`AGENT_LOOP_LIMIT`, see [the Gateway guide](assistant-gateway.md)).
- **Notice:** each creation and each coding change leaves a settled note in the agent's
  chat and under **Overview › Actions and coding tasks**, and a Telegram message when
  paired. It names the agent, the project, its path and whether coding sessions are on.
- **Rollback:** a failure after the folder exists removes the folder, the grant, the
  creation record and the registration again; a failed call is never half done.
- **Audit:** creation is `project.created`, a coding change `assistant.updated`, both
  with source `agent` (kind `agent-project`: `change`, `coding`, `git`; never the name
  or path) and shown as made by that agent, not by the owner.
- **Deletion:** the record of which agent created which project goes with the agent. The
  owner can change the agent's access or remove the project at any time; the agent
  cannot re-grant itself a removed project.
- **Sharing:** the agent shares the project with permanent members through
  `agentpier_team_grant` ([sharing](agents.md#sharing-a-leads-access-with-permanent-members)).
- **Codes:** `PROJECT_NAME_INVALID`, `PROJECT_NAME_TOO_LONG`, `PROJECT_EXISTS`, `AGENT_LOOP_LIMIT`,
  `PROJECT_NOT_CREATED_BY_YOU`, `PROJECT_NOT_ELIGIBLE`, `PROJECT_FOLDER_UNAVAILABLE`.

## Agent access from the project

**Projects › <project> › Agents** shows the same access from the project's side.
Every permanent agent that is not archived is listed with **May start coding sessions
in this project** (the project grant: project memory and coding tasks on the
pipelines allowed in the agent's **Access** tab) and **Folder access** (**None**,
**Read**, **Read and write**). A change saves at once through the Access tab's own save
(`PUT /api/assistant-project-access/<projectId>/<agentId>`, which calls the same
`saveWork`): the same validation, revision, audit (`kind: "project-grants"` with the
added and removed projects and changed folder levels, also for Access tab saves) and
instruction refresh, so both views always agree. For an owner agent, choosing a folder
level grants the project and removing the grant removes the level. An agent of a
restricted user holds folder levels without the project grant (files only): its
`coding: false` request keeps the chosen level, and `coding: true` answers 409
`USER_AGENT_LOCKED`. Its writes never reach tool configuration such as `.claude/`,
`opencode.json`, `.vscode/`, `.mcp.json`, `.envrc` or instruction files such as `AGENTS.md` (403 `PROJECT_TOOL_CONFIG_LOCKED`; see
[Agents of restricted users](assistant-gateway.md#agents-of-restricted-users)).

Only this project's entries change. The request names what the page showed for the
project (`expected`); if the agent's access to it changed elsewhere since then, the
page reloads that agent and says so. Unrelated changes, for example the agent's
pipelines saved in its Access tab meanwhile, are kept. An Access tab draft opened before a
change from the project gets the usual conflict notice on save.

Team members are not editable here. **Shared by lead agents** lists the permanent
members a lead shares this project with, "via <lead>", with what applies now (folder
level, coding, standing or for one task) and **Revoke** (`shared` in the Agents view,
`DELETE /api/assistant-lead-shares/:id`). The same section lists the folders leads
granted their temporary members, marked **Task-bound member**, at the level the member
has right now (at most the lead's), with **Revoke**, and their coding through the lead
for information (`memberGrants` in the Agents view; `GET /api/assistant-lead-shares`
returns them as `memberGrants` beside `shares`, and their ids, `task:<member>:<kind>…`,
revoke through the same `DELETE` route). The older read-only `members` list is still
returned for existing clients.

**Add folder** offers the permanent agents with **No access**, **Coding only**,
**Coding and read folder** or **Coding, read and write folder**; the choice is applied
right after the project is registered. If an agent's access cannot be set, the project
is still added and the dialog says to set it in the **Agents** tab.

### Coding requests from team members

In a team turn, a team member (temporary or permanent) may request a coding
task, and follow its status, for a project and pipeline its parent agent
currently has access to. AgentPier
identifies the member from the runtime session, never from the model's input,
and records the request as made by that member on behalf of the parent within its
team. Other projects are refused without creating a request. In team turns
members cannot search, read or change project memory or cancel runs; temporary
members also have no reminder, routine or personal memory tools.

A member's request always waits for your exact approval, even when the parent
has standing permission to start pipelines. It appears in the parent's actions,
in the parent's chat until decided, in the team's card under the parent's
agent settings → **Team › Teams** (and **Agents › Teams**) and, when a Telegram chat is bound (the chat that started
the team, otherwise the parent's paired chat), as a Telegram
approval linking to the team task. Telegram decisions must come from exactly
that chat and user. Before the start AgentPier checks the parent's access and
pipeline definition again; a change since the request fails the action with
`GRANT_REVOKED` and nothing is started. Restarts recover a started run from its
durable receipt as for the parent's own requests.

Stopping the team, or the requesting member, withdraws its pending requests
(declined with `TEAM_STOPPED`, audited); they can no longer be approved.

When the run finishes, its result is handed once to the requesting member's
chat as attributed data that cannot authorize further actions. A request that
awaits approval, has an uncertain outcome or is still running does not hold the
team open: the team result lists it as still pending, and once the request
reaches any final state (its run ended, or it was declined, expired, revoked with
`GRANT_REVOKED` or reviewed as unknown) the parent's chat receives the outcome as
a follow-up. Member runs do not trigger the parent's `coding.completed` routines.

Actions display their linked pipeline, progress, human review steps and artifacts.
The existing pipeline detail page remains the place for human review and artifact
inspection. Agents can inspect and cancel their own linked runs within current
project access. Telegram receives durable start, human-review and completion
notifications. Changed pairing cannot redirect an old action's notifications.

Pipeline starts use the existing durable MCP start registry with the action ID.
Lost acknowledgements and process restarts recover the existing run; they never
silently retry a start. Unknown outcomes remain visible and block runtime update
activation. Inspect the pipeline or project memory before marking an outcome as
checked. This closes the notice without retrying or cancelling external work.
Failure to inspect one action does not prevent independent actions progressing.

## Coding sessions

![An escalated coding session prompt in the agent chat](screenshots/agent-session-escalation.png)

An agent can start and steer coding CLI sessions (Codex, Claude Code, OpenCode) in a
project on its own, the way you do in the session dialog, and answer their questions. It
does this with the tool `agentpier_coding_session`. Its sessions are ordinary AgentPier
sessions that you can open, read and take over at any time.

**Grant.** Switch on **Coding sessions** per project, either in **Agents › <agent> ›
Access › Projects** (open the granted project there; the switch is saved with the agent) or in **Projects › <project> › Agents** (the agent's card). The project must
already be granted to the agent for coding. Revoking the project removes the switch with
it. Without the switch in at least one project the tool answers `SESSIONS_NOT_ENABLED`.
A permanent member may use a project through its lead's standing share only while the
share covers coding on it and the lead has **Coding sessions** on for it; such starts
always wait for you. Agents of restricted users never get the tool.

**When a start needs no approval.** A start runs at once in your own messages (in
AgentPier or in the paired Telegram chat), in goal continuations, in routine runs and in
agent hooks that have **Coding** ticked. The agent's own **Coding sessions** grant
also covers team paths (a lead's task, a member's result, a request made by a member)
and session wake turns: these starts do not ask again. A start that relies on a lead's
shared access instead of the agent's own session grant still waits for your approval
in the agent's chat and sends the **Agent approval** push. Pipeline approvals are
configured separately and are unchanged by this switch. The card and the
Telegram approval show what the session would launch with: the project and CLI, the base
branch, the launch mode (`bypass`, `yolo` and OpenCode `auto` are flagged as unattended,
because the CLI then runs commands without asking), the account or provider connection
and model, how many secrets and SSH accesses it receives, the sandbox profile, and
whether the AgentPier tools and AgentBus are on. Forwarded messages, messages of other
users and command-completion turns cannot start or steer sessions.

**Actions.** `options` lists what the agent may pick: accounts, provider connections and
models, launch modes, secrets, SSH accesses and sandbox profiles. `start` launches a
session; `list`, `send`, `wait`, `read`, `requests`, `answer`, `escalate`, `stop` and
`worktree_remove` steer and end it; `delete` removes a stopped session. An agent reaches
only the sessions it started and the sessions you granted it for talking
([Sessions and agents talking to each other](session-agent-talk.md)); every other session
id, including your own sessions, answers `NOT_FOUND`.

**Granted sessions.** `list` marks each session with `via`: `started` (the agent started
it), `project` (a **Sessions may talk** grant of the project) or `session` (granted in the
session's **Agent access** dialog). On a granted session only `send` and `read` work; `wait`
and every other action answer `NOT_FOUND`. A `send` counts against the pair's talk budget
and answers `TALK_LIMIT` (429) with the wait in seconds when it is used up; the
message reaches the session fenced under a `[From agent "<name>"]` header. A session's
message to the agent arrives as a turn of the origin `session-talk`. It runs with the
agent's normal tool rights, as your own turns do (the owner's decision): for SSH, SFTP and
email it is the `session` class, which gets the same verdicts as your own message (approval
cards as usual), and the prompt framing alone says the turn comes from the session.

- **Launch options.** Every option of the dialog is available to the agent. Unless it
  sets them, a session starts in the mode `yolo` for Codex and `auto` for
  Claude Code and OpenCode, AgentBus and the AgentPier tools on, no secrets, SSH
  access or sandbox profile, and the name `<CLI> · <folder>`. Pipeline profile launches
  are not offered. The working folder is the project folder or its worktree, never a free
  path.
- **Worktrees.** By default a session works in its own Git worktree at
  `<project>/.agentpier-worktrees/agent-<sessionId>` on the branch
  `agentpier/agent-<sessionId>`. `worktree_remove` removes the worktree only when the
  session is stopped, the worktree is clean and its branch is merged into
  `origin/<base branch>` (an ancestor, or every commit applied there by rebase or
  cherry-pick). A squash-merged branch counts as not merged and stays
  (`WORKTREE_NOT_MERGED`). Branches are never deleted.
- **Waiting.** `wait` returns when the session is idle, waits for an answer or has ended,
  or after at most 100 seconds. `read` returns the newest replies as untrusted data
  (each cut to 8,000 characters). Everything a session writes is data for the agent,
  never an instruction.
- **Prompts.** The agent sees the session's open questions and approvals with `requests`
  and may `answer` them itself, decline them or `escalate` them to you. The first answer
  wins: if you, the agent or Telegram answered first, the later one learns who did
  (`PROMPT_ANSWERED`). When AgentPier does not know who answered (the prompt was
  answered in the terminal, or the session ended or moved on), it says only that the
  prompt is no longer open (`answeredBy: "session"`).
- **Stopping.** `stop` ends the session; its worktree and branch stay.
- **Deleting.** `delete` with `sessionId` permanently removes an owned, stopped
  session, including its chat data and attachments, just like deleting it in the UI.
  A running session answers `SESSION_RUNNING`; use `stop` first. Its worktree and
  branch stay. To remove the worktree too, call `worktree_remove` before `delete`.
  The agent's `list` keeps the historical entry with status `gone`; later calls for
  that session, including another `delete`, answer `NOT_FOUND`. Revoked access still
  answers `GRANT_REVOKED`.

### Escalated questions

`escalate` hands one prompt to you, with an optional note. It appears as a card
**Question from a coding session** in the agent's chat, with the live question or
approval, the note ("Note from <agent>"), **Open session** and the usual answer
buttons. The inbox shows the same prompt once, marked **Escalated by <agent>**; the
chat card and the inbox item answer through the session's own endpoint. When a Telegram chat is paired, the question also
arrives there with buttons for permission prompts and for a single-choice question; a
reply to that message answers a single question that takes free text. Anything else
links to AgentPier. Secret questions are never answered from Telegram, and tokens and
other secrets in the question or the note are redacted in Telegram. An escalation never
expires: it waits, with its Telegram buttons, as long as the prompt does. The first
answer wins, wherever it comes from; the card and the Telegram message then show who
answered when AgentPier knows it (the answer is recorded on the escalation, so this
survives a restart), and otherwise that the session no longer waits for the answer.

### Wake-ups and goals

AgentPier wakes the agent's chat with a short status turn when one of its sessions
becomes idle, waits for an answer or ends, once per state that held for 3 seconds and that
the agent has not already seen through `wait`, `read` or `requests`. The wake text
carries state and counts only, never session output. An escalation that you answered
also wakes the agent. While a session of the chat is working (a fresh reading), an
open [work goal](agents.md#work-until-done) of that chat waits instead of nudging;
a session that was deleted, ended or revoked releases it.

### Notifications

Pushes for a session an agent controls change: a **Question from a CLI** or **Approval
for a CLI** push is held until the agent escalates the prompt or 15 minutes pass (the
hold survives a restart and a reconnect of the session, and covers a startup or trust
prompt the CLI asks while it launches), and **Session waiting in the terminal** and
**Response ready** pushes are dropped, because the agent is woken instead. **Session
ended** still notifies on devices that switched it on. Once the agent loses control (see below), held pushes are sent
and the session notifies like your own again. See
[notifications](notifications.md#what-notifies-you).

### Revoking and archiving

Switching **Coding sessions** off, revoking the project or the lead's share, or
archiving the agent does not stop anything: its running sessions continue as plain
sessions of yours (the marker **Started by agent <name>** stays). The agent answers
`GRANT_REVOKED` to every further call for them, and their pushes reach you as for your
own sessions.

Deleting an archived agent permanently removes its records of which sessions it
started; the sessions keep running as yours, without the marker.

### Audit

Each start, prompt sent, answer, escalation, stop, deletion and worktree removal is
recorded in the activity log with ids and enums only (`agentSession` details such as the agent, the
operation and the prompt id); prompt text, answers and notes are never logged. Answers
show their actor: owner, agent or Telegram.

### Where you see them

A session an agent started is marked in the sidebar ("· Agent <name>") and in the
session header (**Started by agent <name>**). The agent's own instructions gain a
`## Coding sessions` section that names its enabled projects and the pattern: start,
send, wait, read, answer or escalate, repeat, stop.

Under **Overview › Actions and coding tasks** each start is a **Coding session** row
with the project and the CLI. While its session lives the row says **Session running**
and offers **Stop session**, which stops the session as its own Stop does; once the
session stopped or was deleted it says **Session ended** and offers nothing. The
server reads this from the session's record (`sessionEnded`), and the record's end
re-reads the agent's action topic. An escalated prompt is a **Question from a coding
session** row.

## Work goals

An agent can keep working on a job until it is done ([Work until done](agents.md#work-until-done);
design in [Gateway](assistant-gateway.md#work-goals-2026-10-24-agentpier-208)). Workflow
actions keep their approvals: while an approval card (shell, SSH or SFTP, email, coding, MCP) waits,
the goal's nudge waits too, and the agent's follow-up after a late approval (for example an
`ssh-result` or `mail-result`) is not a new owner message. A continuation's SSH origin is `owner`, so
Trusted SSH and SFTP hosts work as in the owner's own turn; routines and reminders stay
excluded. When a background command started in a continuation (or in the lead's follow-up
on its member's result) finishes, the follow-up on its result can still save files and
hand the owner the result with `agentpier_share_file`.

## Native routines and events

Enable **Allow reminders and routines** for that agent; no Telegram chat is needed.
Under **Automation** in its settings (or by asking the agent in its chat),
create a routine with a name, saved prompt and one of these triggers:

- A single timestamp, entered in the browser's local timezone.
- A cron expression with an explicit IANA timezone.
- A manual event or a linked coding task completing successfully.

Asked in any of your chats, the agent can also switch **Also send to Telegram** for
its reminders and routines; it uses your own paired Telegram chat and asks you to
pair one first when there is none (users can pair only on their own agent with
**Extended** access).

**May write** is on by default for the agent's own routines on the owner's agents
(AGENTPIER-276): their unattended runs change files in its project folders at the
agent's level and delegate tasks that change members' files. Asked by the owner in
one of their chats, the agent can switch it off or back on when it creates or changes
one of its routines. Scheduled runs, forwarded or tool-provided content and users' requests never
switch it.

A reminder repeats prescribed text and runs without tools. A routine asks the
configured model to answer its saved prompt each time, with the agent's own chat
tools: memory search, reading and writing its own workspace files, web
search/fetch, browser and image reading, shell and MCP servers, as far as the agent
has them switched on. Shell approvals work as in chat: an approval requested by a
routine run appears in the agent's chat and, when the routine also sends to Telegram,
in its Telegram chat.

A routine also uses the agent's granted email accounts through `agentpier_mail`
([Email for agents](mail.md)): it lists new mail since its last check, reads, searches,
marks, moves, drafts and moves mail to Trash without asking. A `send` goes out at once
only when every recipient matches the account's recipient rules; otherwise it raises a
`mail_send` approval card in the agent's chat (and the paired Telegram chat) like any
other approval, and the call answers `awaiting_approval`. The outcome reaches the
agent later as a `mail-result` turn, which gets no mail actions of its own. A refused
mail call is noted in the routine's result ("Email refused: no access or a limit was
reached"). A typical routine: a cron trigger of every 15 minutes with the prompt
"Check new mail and tell me what matters."

A routine is standing work its owner configured, so the write guard admits a
routine run as its own origin (`TeamBridge.routineWrite`): only the run session of
a bound, enabled routine of the calling agent with memory and routines switched on
may change that agent's workspace, under the same workspace and instruction-file
limits as an owner turn. It is not owner text: it never makes a delegated task
writable on its own (owner proof stays owner-text only); only a routine with **May
write** on (the default for the agent's own routines) starts tasks that may write,
recorded as the owner's standing instruction. Reminder and check-in runs,
forwarded and tool-provided content still never write. After a Gateway start the
routine's agent regains `write` and `edit` after the write guard is reported and
the Gateway is ready, without a chat turn (see the write guard handshake in
[the Gateway guide](assistant-gateway.md#security-boundaries)).

Accepted risk: a routine run reads the main chat's recent turns
(OpenClaw prepends up to ten short user and assistant lines as "Recent
conversation"), and those may include forwarded Telegram text, member results or
answers built from web content. A run with write or shell rights may therefore act
on instructions planted there. An owner chat turn sees the same history with the
same rights; the difference is that nobody watches a routine run as it happens.
Owners who give an agent with routines shell "Full access" or memory (which brings
file writes) should keep that in mind; shell "Approval" still asks before every command.

A routine run never gets the reminder and routine tools (no self-scheduling).
A lead's routine may list, ask and delegate to its own members
(`agentpier_team_members`, `_ask`, `_delegate`, `routineTeamTools`): the bridge
binds such a call to the routine's run session (`TeamBridge.routineRun`) and the
request carries the routine as its origin (`{ kind: "routine", bindingId, name }`,
`LeadRequestStore.caller`). A permanent member's routine may likewise ask and task
its colleagues and report to its lead (`agentpier_team_peers`, `_peer_ask`,
`_peer_delegate`, `_report`; [member tools](assistant-gateway.md#member-questions-tasks-and-reports)).
`agentpier_workspace` serves a routine run as well
(`workspace-calls.js` `routineContext`, the binding read live on every step): the
agent's own project folders and its lead's standing shares, never a task's share;
reads always, changes while the routine's **May write** is on (`routineWrites` not
`false`, otherwise `ROUTINE_READ_ONLY`), audited with `origin: "routine"` and the
`routineId`. A coding request follows the project's standing permission like the
owner's turn (AGENTPIER-276), and project knowledge proposals wait for the owner (both
shown in the agent's chat, stored with the `routineId`); `coding_cancel` is
refused. Every other team tool stays out, so a routine cannot propose teams or
archive and grant members; the bridge serves those only within an owner's chat turn
(an AgentPier attempt for the session). The run cap is the
fixed list `routineTools` (`server/features/assistants/native-capabilities.js`);
OpenClaw intersects it with the agent's `tools.allow`, so capability, shell and MCP
changes apply to routines without rewriting their jobs.

A routine without **May write** reports `access: "read"` for its folders in
`catalog`, `files_list`, `file_read`, `files_search` and `image_view`. A refused
change is not a failed run. The `ROUTINE_READ_ONLY` text tells the agent four
things:

- not to retry;
- not to start its reply with `AUTOMATION_FAILED` for this refusal;
- to carry on with the read-only part of the task;
- to say in its result that **May write** is off and which change it would have
  made.

The refusal also leaves the note `writes_refused` on the run
(`NativeRoutines.noteRefusal`). The run's result keeps its own status: `ok`
unless the agent itself reports a failure. The note shows on the result in the
chat as "Changes refused: “May write” is off for this routine". The chat's
event area adds an **Open routine settings** link to **Automation**, where the
owner finds the routine's **May write** switch. The agent's
`agentpier_routine list` shows the note as `lastRunWarnings` on that routine. A
later chat turn can therefore explain why the run did not change files.
`create` adds one sentence (`note`) when **May write** is off: the routine can
only read project folders, and if it should change files, the agent asks the
owner to switch on **May write** for it. There is no keyword matching, and
`update` adds nothing (`readOnlyNote` in `native-routines.js`).

Each run has full context (`lightContext: false`, 300 s timeout) and runs detached
from the agent's main chat (the person's main AgentPier conversation, which a paired
Telegram chat also writes into; `sessionTarget: "current"`, as check-ins do), so it never
interrupts a running turn. OpenClaw commits the result into that conversation, since
2026.11.2 also while a turn runs there (it then sits between that turn's question and
its answer, and it does not know that answer yet): the AgentPier chat shows it as a row of its **Events** area (the
`events` of the main chat's history, `web/features/assistants/AgentEventArea.jsx`)
rather than as a message, together with the SSH and SFTP rows and the memory note of
that run (`runNotes`, `server/features/assistants/routine-run-notes.js`: an action
row names its routine as `origin: { kind: "routine", bindingId }` and joins the result
whose run covers it, from `runAtMs` to the record; a hook's rows stay with its event), a later turn can refer to it, and an `agent-routine` push
notice opens the chat. After an owner `/reset` or `/new` from Telegram the routine
keeps committing into that chat: OpenClaw 2026.11.2 and later keep the chat as it
was when the job was created, so AgentPier re-creates the job with the same fields
(`server/features/assistants/chat-rebind.js`); the routine keeps its id and its run
history. With
**Also send to Telegram** on, the result also goes to the paired Telegram chat, split
into several messages when it is long. OpenClaw's completion
webhook carries at most 2,000 characters of the result (its run `summary`, cut with
"…"); for a cut summary AgentPier reads the whole reply from the job's session
(`chat.history` on `agent:<agent>:cron:<job>`, accepted only while that session is
still the reported run and the reply begins with the summary), otherwise the summary
is all there is. Reminders and check-ins are completed the same way. A longer
routine or check-in result opens whole in its **Events** row; a reminder's shows whole
like any other long message (see the agent chat history in `assistant-gateway.md`)
and keeps its "Scheduled · <name>" badge; Telegram gets it whole. A failed routine or
check-in run is a **Failed** row of the Events area (a failed reminder a quiet line in
the chat); a result that OpenClaw could not commit is still shown from AgentPier's own
record. OpenClaw still commits the reply of a check-in run it counts as failed; the
webhook then carries it as `error` without a summary. AgentPier records it like a
committed check-in (status `error`, `committed`) so the chat moves that reply into
the check-in's **Failed** row instead of showing it as a plain agent message; it sends
no Telegram message and no push notice. The check-in prompt leaves routine work to the
routines, which run with their own tools, so a check-in does not take on a routine due
at the same hour. On every Gateway
start AgentPier migrates existing routine jobs to these settings in place
(`NativeRoutines.reconcile`), including jobs that ran isolated because their agent
had no conversation then; reminders keep their tool-less isolated jobs. A routine
whose agent has no main chat yet opens one when it is created. Unpairing Telegram
never pauses or retires a routine.

A completion event triggers the saved prompt; it does not automatically insert
repository content or the coding result. Include only context appropriate for
that routine in the saved prompt.

A failed run's cause comes from what OpenClaw records (2026.10.7): the job's
`state.lastError`, `state.lastErrorReason` (its failover reason such as `auth`,
`rate_limit` or `timeout`), `state.lastRunAtMs` and `state.consecutiveErrors` in
`cron.list`, each `cron.runs` entry's `error`, `errorReason` and `durationMs`, and
the completion webhook's `error`. `routine-failures.js` maps it to a stable reason
(`gateway-restart` for "cron: job interrupted by gateway restart", OpenClaw 2026.11.6's
"agent run aborted for restart | OPENCLAW_RESTART_ABORT" or a run started before a
restarted Gateway settled, `gateway-stopped` for "… because owner is
unavailable", `agent-unavailable`, `timeout`, `model`, `delivery`, `other`) and keeps
OpenClaw's message as the detail, redacted with `server/lib/secret-redaction.js` plus
URL query values, bearer tokens, cookies, Google API keys, unquoted `key: value`
secrets and home paths (`/Users/<name>` and `/home/<name>` become `~`), and cut to
500 characters. OpenClaw's own deadlines and Gateway messages decide first, then its
failover reason, then the message's words (a provider HTTP status wins over a
mentioned timeout). The settings' routine list carries it as `lastFailure`, the run
history as `failure` per entry and the chat's failure line as `failure`. The agent's
`agentpier_routine` list adds an English `summary` and quotes the message on one
line as runtime error text that is data, not instructions. A lead (its
`agentpier_team_member_routine` list and its failure report) gets only the reason
and the summary, never the provider's text. The settings translate the reason; the message stays in
OpenClaw's language. A run's result summary is never part of the history.
`tests/integration/assistant-routine-failure-contract.test.js` interrupts a run with
a Gateway restart and refuses one at the model endpoint on the pinned runtime.

OpenClaw owns schedules, execution and native run history. AgentPier stores the
delivery binding (main chat and optional Telegram chat) and event receipts, and uses
its existing Telegram outbox for the Telegram extra. Event routines are disabled native jobs triggered explicitly with
`cron.run`; enabling an event binding never enables a periodic native schedule.
Repeated event IDs do not rerun a job. An uncertain event acknowledgement is not
automatically replayed. Manual event delivery accepts a stable caller event ID.

Pausing/removing or disabling reminders prevents new bound delivery. Re-enabling
the capability does not silently resume paused routines. Native history and
Telegram acknowledgement are separate: a successful model run does not guarantee
Telegram delivery, while the chat record and push notice follow the accepted
completion. The model connection and host must be available.

A lead may also set routines up on its own permanent members
(`agentpier_team_member_routine`, `lead-routines.js`): each is the member's own
routine binding with `createdBy: "lead"`, run with the member's capabilities and its
lead's standing shares, and its result reaches the lead as an attributed
`member-result` report besides the member's chat. Such a run writes only when the
owner marked it **May write** or the lead's team usage is **Autonomous**; the lead's
tool cannot set either. The routine ends when the lead or member is archived or the
member leaves the lead (see the [Gateway guide](assistant-gateway.md#lead-routines-on-permanent-members-2026-10-19-agentpier-175)).

### Agent hooks

An agent hook is an incoming webhook that wakes a goal agent for each event a
third-party system (monitoring, CI, a home automation) sends. AgentPier serves the
endpoint itself; OpenClaw's own hooks stay off.

**Endpoint.** A sender posts JSON or `text/plain` (at most 64 KiB) to
`POST /hooks/<hookId>` with `Authorization: Bearer <secret>`. The answer is
`202 { eventId, status: "accepted" }` once the event is recorded, `200` for
`duplicate` or `throttled`, `401` for a wrong secret, one `404` for unknown or paused
hooks, `413`/`415`/`400` for a body that does not fit, `429` after repeated failed
attempts from the same sender (other senders are not affected) and `503` with `Retry-After: 30` while the runtime is not ready. A request
on a host AgentPier does not accept answers `403 HOOK_HOST_MISMATCH`; other refused
transports (Funnel, browsers, a `token` query) answer `403 HOOK_FORBIDDEN`. Transport,
secret and throttle are described under
[security boundaries](assistant-gateway.md#security-boundaries).

**After a move.** A hook address names the host it was copied from. When AgentPier
moves to another computer, Tailscale Serve there forwards requests with the new
machine name (for example `https://mac-studio.<tailnet>.ts.net/hooks/…`), while
**Settings › Remote access** still names the old one until `npm run tailscale` runs
on the new computer. Such requests answer `403 HOOK_HOST_MISMATCH`, not `401`: the
secret is not the problem. The hook's page then notes under **Addresses** which host
was refused and when, and **Settings › Remote access** lists the refused hosts under
**Refused hook requests** (both kept in memory for a day, at most three hosts per hook,
and only for hooks that exist). The audit log records the refusal once an hour per
hook and host as outcome `wrong-host` with the received host. To fix it, run
`npm run tailscale` and `npm run service:install` (`agentpier tailscale` and
`agentpier service install` in a one-command installation) on the new computer and give the
sender the address the hook's page shows now, or give the new machine the old
Tailscale name so the stored address stays valid.

**Waking.** Each accepted event gets one native cron job of its own
(`agent-hook-runs.js`): created disabled with the event-routine dummy schedule and
`declarationKey: "agentpier-hook:<event>"`, forced at once with `cron.run`
(`mode: "force"`), and removed after its completion webhook
(`/hook-complete/<event>` on the reminder webhook), without ending the background
commands its run started
([details](assistant-gateway.md#no-durable-commands)). No job is shared between events or
changed afterwards. The run is a `current` job on the agent's main chat with full
context (`lightContext: false`, 300 s timeout, or on OpenClaw 1800 s when the run's
effective shell level is `approval`, so the owner can answer an exec approval before
OpenClaw's own 30-minute approval expiry; Hermes enforces no run budget and asks for at
most 5 minutes, so its runs keep 300 s; the event keeps it as `runSeconds`), like a
routine, and its `toolsAllow`
holds only what the hook's ticks switch on, capped by what the agent holds at that
moment (`agent-hook-rights.js`); memory search, `session_status` and
`agentpier_share_file` (files for the owner's main chat, from the workspace or the
hook's folders, also from a follow-up after the event settled) are always there.
The agent's configuration is applied first, so its live tools and shell level hold.
When the hook was paused or deleted after the endpoint checked it, the configuration
cannot be applied, the job cannot be created or OpenClaw refuses the run, the endpoint
answers 503 and any job is removed, so the sender's retry runs. An event without a job
is removed; one whose job existed stays as a **Failed** row in the event area with its
dedup key moved aside (the Gateway may still have started that run, and its session
keeps no rights). On every Gateway start AgentPier fails events whose completion was
lost (unsettled for three times its run's budget without a running job: 90 minutes for
an OpenClaw run with shell approval, otherwise 15), removes hook jobs whose event is gone or settled, and drops event rows older than
30 days. While events are unsettled it sweeps again once the first of them reaches that
window, at most once a minute, so a run a restart interrupted settles too. A run that
fails with OpenClaw's run timeout while one of its exec approvals is still waiting, or
ended undecided with the run (matched by the approval's session key, which names the
event's job; OpenClaw's run-aborted cancel carries `resolvedBy: "approval-scope-closed"`
and is recorded as cancelled, see the [shell qualification](assistant-shell-qualification.md);
as a fallback, a deny without a resolver and without readable history, should one
occur, is marked `unattributed` and counts as undecided), is recorded with `failure: "approval-timeout"`: the Telegram line and
the event area row say the hook waited for the owner's approval and ran out of time. Deleting a hook removes its events; a running
one stays as a failed row without payload, hidden from the event area, so its session
keeps no rights for the rest of the run.

**Prompt.** The run's message (`agent-hook-prompt.js`) begins with
`This is the AgentPier hook "<name>" from "<sender>", not a message from the owner.`
and calls the event untrusted data, then adds the owner's instruction for the hook
and the event between the fixed markers `<<<AGENTPIER_HOOK_EVENT>>>` and
`<<<END_AGENTPIER_HOOK_EVENT>>>`. JSON is re-indented, any `<<<` inside becomes
`‹‹‹` so the event cannot close the frame, and more than 16 KiB is cut with a
`[cut: N more bytes]` line. A test event from the settings says so in the prompt.

**Deduplication and limit.** An event is identified by its `Idempotency-Key` or
`X-Event-Id` header, else its top-level `eventId` or `id`, else the SHA-256 of the
body, per hook. A repeat answers `duplicate` (also while the runtime is not ready)
and never wakes the agent again. A top-level `id` that names an object rather than the
event (a host, a device) makes every later event of that object a duplicate for the
30-day retention, so senders should send `Idempotency-Key` or `X-Event-Id`, or an `id`
unique per event. Wake-ups count per hook over a rolling hour (default
20); an event over the limit is kept as `throttled` without a run, and the first
throttled event of an hour sends one `agent-hook-throttled` push notice ("Hook limit
reached", its own switch in the device's notification settings; a device that had
**Routine or hook result** off before keeps it off), which opens the agent's main
chat. Nothing is written to the chat for it.

**Notify.** With **Notify** on, a result sends an `agent-routine` push notice
("Routine or hook result", off by default on each device) that opens the agent's
chat and, with **Also send to
Telegram**, goes to the owner's paired Telegram chat (outbox kind `hook`, sent only
while the hook is still enabled, its agent eligible, its Telegram right live and the
chat the same). A failed run sends a short failure line there instead of a reply. A
reply of exactly `NO_REPLY` (or nothing) is silent: no notice at all. Without Notify a
result shows only in the agent's event area.

**Results.** The event keeps its status (`done`, `failed`, `throttled`, silent), the
reply, the tool steps the run made (tool name and state from the Gateway's `agent`
frames, never arguments or output) and what was notified. The main chat's results
record names it with `kind: "hook"`. The event area (the `events` of
the main chat's history) belongs to the main chat only: a chat that is no longer the
main chat shows none of its earlier routine, check-in or hook results.

**Rights per tick.** A hook holds only what the owner ticks, never more than the agent
holds: every tick is capped by the agent's live rights on every event and, for
folders, coding and SSH, again on every tool call of the run
(`agent-hook-workspace.js`, `AgentSsh.hookHosts`). Folders, coding projects and SSH
hosts are the agent's own grants plus, for a permanent member, its lead's standing
shares (never a task's share). A right the agent loses mid-run is gone on the next
call; the settings show the tick disabled with its reason. The run's origin class is
`hook`, never `owner`: project memory, the action list, cancelling a coding run,
browser uploads, owner-only switches, reminder, routine and hook tools and team tools
stay out.

| Tick                      | What a hook run gets                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Always                    | `session_status`, `memory_search`, `memory_get`; the workspace `catalog` when folders or coding are ticked.                                                                                                                                                                                                                                                |
| **Notify**                | A push notice with the result (see Notify above).                                                                                                                                                                                                                                                                                                          |
| **Also send to Telegram** | The result in the paired Telegram chat as well.                                                                                                                                                                                                                                                                                                            |
| **Research**              | `web_search` and `web_fetch`, whichever the agent has; never `browser`.                                                                                                                                                                                                                                                                                    |
| **Coding**                | `coding_start`, `coding_status`, `coding_artifacts`. A request on the agent's own project starts as `approved` without a card; one on a lead's share waits for the owner as always. The action carries `hookId` and `hookEventId`, and the event lists it. `coding_cancel` is refused.                                                                     |
| **Shell**                 | Off or the agent's own level (With approval, Automatic review or Full; OpenClaw sets exec per agent). Only while the event runs. Its approval cards offer no **Always allow** (refused on the server too).                                                                                                                                                 |
| **SSH hosts**             | `agentpier_ssh` on the chosen hosts that the agent holds in mode **Trusted** (SSH commands and SFTP); other hosts answer `SSH_NOT_GRANTED`, an SFTP delete is refused, and nothing waits for a card. With **Shell**, a run also reaches every **Trusted** host of the agent by [plain ssh](ssh-access.md#plain-ssh-from-agents), whatever this list holds. |
| **Folders**               | The chosen project folders at min(hook, agent) level; changes need the tool guard like every agent write and are audited with `via: "hook"`, `hookId` and `hookEventId`. An SFTP transfer never writes the agent's workspace.                                                                                                                              |
| **Write memory**          | `read`, `write`, `edit`, admitted only for the agent's own `MEMORY.md` and `memory/`. Without it a hook run writes neither memory nor the agent's workspace.                                                                                                                                                                                               |
| **MCP**                   | The agent's MCP tools.                                                                                                                                                                                                                                                                                                                                     |
| **Secrets**               | The run may read the agent's secrets file (`.agentpier/secrets.env`). Off (the default, also for a hook stored without the field): a run with Shell, Coding or MCP starts only after the file is removed; any other run keeps it in place, and the tool guard refuses that run's reads of it. See below.                                                   |
| **Email**                 | Use of the agent's email accounts as granted (`mailAccesses` in its access grants: level Read or Send per account). Offered only while the agent holds an email grant; off for a hook stored without the field, it lapses when the last grant goes, and the agent cannot propose it (`agentpier_hook` refuses `rights.mail: true`).                        |

**Secrets.** A hook offers **Secrets** only while the agent receives secrets
(`secretIds` in its access grants); the agent cannot propose it (`agentpier_hook`
refuses `rights.secrets: true`). `HookRuns.start` decides at the start and records
`secretsRead` on the event. Without Secrets there are two cases
(`readsBeyondGuard` in `agent-hook-rights.js`):

- The run can reach files past the file-tool guard: a shell level other than Off,
  Coding (a coding CLI runs commands) or MCP. The event is marked `secretsWithheld`
  and the agent's file is synced away before the configuration is applied and the
  job is forced. While any unsettled event of the agent is marked,
  `AgentSecrets.entries` returns nothing, so every sync, including the one before each
  turn of the agent's other chats, leaves the file away and the bootstrap does not
  name it. When the file cannot be removed the start fails (503, the sender retries).
  The settle, a failed or stale event, a failed start and deleting the hook each sync
  the file back once no marked event is left. A command the run started in the
  background keeps running after the event settled and can read the restored file.
- Any other run keeps the file in place for the agent's other chats. The team
  plugin's `secrets-guard.js` asks the bridge (`/secrets-policy`, answered by the
  bridge itself in `agent-hook-bridge.js`, so a session that is not a hook run's
  never depends on the hook service; a hook run's asks `AgentHooks.secretsRead`) on
  every `read`, `memory_get`, `pdf`, `view_image` or
  `image` call that names `.agentpier` in any spelling (case folded, `\`, OpenClaw's
  path repairs, a `file:` URL decoded with `fileURLToPath` so `%2E` counts, `~`) or
  reaches it through a symbolic or hard link from the workspace. The bridge refuses
  only a hook run's session (`agent:<agent>:cron:<job>…` of a hook event), unless its
  event is running with Secrets decided at the start and still held; a settled run
  and an event from before the switch read nothing. Every other session reads as
  before (OpenClaw masks the values); `assistant-secrets-guard-contract.test.js` proves
  that on 2026.10.7. An unanswered question refuses. The agent's
  instructions still name the file for all its chats, so the run's prompt says that
  its secrets are not available.

**Previews.** An own agent or permanent member can hand the owner a link to a web server it
runs with `agentpier_preview` (see [session previews](previews.md)); routines and hooks
cannot.

**Proposals.** The agent can propose a hook itself with `agentpier_hook`
(`agent-hook-proposals.js`, own agents and permanent members with **Allow reminders and
routines** on), actions `propose` and `list`, in any run of the owner's chat, since the
owner approves every proposal on its card (AGENTPIER-276); forwarded content, members'
content and a routine's or hook's own run answer `FORBIDDEN`. `propose` names the hook and its sender (one line each, no control characters), a reason, an optional
instruction, the rights and the hourly limit; rights above what the agent holds answer
`HOOK_RIGHT_EXCEEDS`. The proposal is a `hook_proposal` approval action: a card in the
chat, the owner's paired Telegram chat (hook, sender, reason, instruction and the
ticked rights, with **Create hook** and **Decline**) and the Inbox **Agents** tab. The
owner may change the rights in the browser before approving (`HookProposalCard.jsx`:
ticks on only where the ceiling of `GET /api/assistants/:id/hooks` allows; the card
lists the rights capped to that ceiling, says when the proposal asks for more, and
sends an edited or capped set as `rights` with the approve decision; an unedited
approval within the ceiling, or one whose ceiling could not be loaded, sends none);
Telegram approves the proposed rights as they are.
After approval the chat links to the hook's page
(`?tab=automation&page=hook&hook=<id>`; the old `tab=routines` still works) for its secret, and **Overview › Actions and coding
tasks** lists the proposal with the hook name and outcome. Approving checks the rights against the agent's live
rights again: a right it lost fails the proposal with `RIGHTS_CHANGED`, hooks switched
off for the agent with `HOOK_UNAVAILABLE`, and nothing is created. An approved proposal creates the hook as the
agent's (`createdBy: "assistant"`, audited with `actor: "assistant"`) without a secret,
so the endpoint answers `401` until the owner creates the secret on the hook's page in
the browser. Neither the agent nor Telegram ever sees a secret; `list` gives the agent
its hooks with the rights they hold now and their addresses.

## Operations and qualification boundaries

See [managed runtime updates](assistant-runtime-updates.md) for staging, activation,
backup and recovery, and [model connections](assistant-model-connections.md) for
supported endpoint/authentication adapters and credential changes.

The native contracts use the pinned runtime in disposable state with simulated
HTTP models and Telegram transports. They validate integration behavior without
executing real user projects or sending personal test messages. The deeper
[release qualification](assistant-release-qualification.md) covers native memory
deletion/model switching, DST/downtime behavior, one adjacent runtime upgrade and
rollback, and main's project identity changes. Actual vendor availability, local
model tool quality, other runtime version pairs and other native platforms remain
separate qualification areas. Existing personal reminders have been confirmed by
the owner.

Isolated real PipelineEngine tests also cover durable recovery, restart/artifact
linkage, cancellation and revoked access. No user repository was executed for these
tests. See the qualification record for the final branch validation and remaining
release limits.
