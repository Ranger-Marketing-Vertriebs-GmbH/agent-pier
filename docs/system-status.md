# System status

## Start page

The start page (**Overview** in the sidebar **Menu**) shows what runs and what needs
you, in a column up to about 1180 px wide:

- **Header:** "Overview · <weekday, date>", a greeting by the time of day and a summary
  such as "5 sessions working · 3 agents working · 2 things need you". Only parts that
  are known and not zero appear. **New agent** (while agents are on) opens the agent
  wizard; **New session** opens the launch dialog and stays disabled while no coding CLI
  is installed.
- **Needs you:** up to three cards, then "n more items" unfolds the rest; while Inbox
  items wait, **Open inbox** beside it leads to the Inbox. The
  [Inbox](inbox.md) items come first, in its order; a card's button (**Answer**,
  **Review**, **Decide**) opens the item in the Inbox, because the Inbox has no quick
  actions. Then the host's own problems: AgentPier unreachable, [low disk
  space](#low-disk-space) (**Free up space** opens **Storage**), a stopped agent service,
  each CLI below its minimum version and each browser update (**Update**), Zugänge with
  problems, and a new AgentPier release. The section is hidden while nothing waits;
  once it has shown on the open page it stays and says "All clear – nothing waits for
  you." when the last item is gone, so the page below does not jump.
  These sources are the ones the sidebar **Menu** shows as hints; the server pushes
  them over the [live channel](architecture.md) while the start page or the menu is
  open, so neither polls them.
- **Sessions** with state, since when, CPU, RAM and an open button, beside the
  **System status** tile (below).
- **Plan limits:** how much of its plan each signed-in Claude Code and Codex account has
  used ([below](#plan-limits)). Without such an account there is no card.
- **Agents** with their team note ("Lead, 2 members", "shared, 3 users"), current
  activity and state, and the agent service's state in the footer (absent while agents
  are off; when agents turn out to be off after the card already showed, it says
  **Agents are off** with **Enable agents** until the next visit), beside **Pipelines** with up to three runs (running, awaiting a decision,
  failed in the last 24 hours), each with a bar per stage, and **All runs**. The card
  waits only for its own run lists: without runs it says so, and when the lists cannot
  be read it says that instead of keeping its placeholders.
- **Your tools:** the heading counts the ready tools and the CLI profiles (once
  known), such as "Your tools · 4 of 5 ready · 3 profiles". One row per CLI and
  utility with its version and one action:
  **Install**, **Update** (when a CLI is below its minimum version, or for nono and a
  Chrome for Testing update), **Start** for CLIs or **Connections** for the GitHub CLI.
  The ⋯ menu holds every other action (**Update CLI**, **Update browser**, **Remove**).
  **CLIs & extensions › Installation** keeps the full grid with every action.
- A footer: your sessions keep running when you close the browser, and how AgentPier is
  reached and by whom: locally, in your tailnet or on the network, and whether only you
  or also other users have access.

Every tile is in place from the first paint. Until its data arrives it shows grey
skeleton bars with a slow shimmer (still with reduced motion) in the shape of its
content: the header's summary line, the Needs you cards, the session, agent, run and
tool rows, the system figures and the plan limits. Their number follows what the page
showed last time in this browser (`web/features/dashboard/start-layout.js` keeps only counts: whether
agents were on, how many items needed you, how many sessions, agents, runs and tools
there were, and how many accounts and lines the plan limits had); a first visit assumes agents on,
no item waiting, three sessions and agents, one run, four tools and no plan limits. The
content then replaces the skeletons in place, so the tiles neither appear one after another nor move. A loading tile carries
`aria-busy="true"` and a single "Loading" label for screen readers. Loading the page
makes no extra requests.

The sessions and agents lists sort what needs you first: sessions as waiting, working,
ready, unknown, then stopped, each most recent first; agents as needs you, working,
ready, offline. Filter chips with counts (**Running**, the default, **Waiting for you**,
**Working**, **Ready**, **Stopped**; for agents **All**, **Needs you**, **Working**,
**Ready**) and a search that matches every word against name, project and tool narrow
them, and the counts follow the search. The cards show 6 sessions and 5 agents;
"Show n more" lets the list scroll inside the card with its header in view, and
changing the filter or the search folds it again. Stopped sessions show only under
**Stopped**.

On a phone the page is one column: **Session** and **Agent** as two large buttons,
Needs you as compact rows, the system status as three small bars, the plan limits, four
sessions and four agents (each card with its search above the chips) with a row that shows all
(the sidebar for sessions, the agents page for agents), and Pipelines and Your tools
as two tiles that lead to their pages.

### System status tile

The **System status** tile shows CPU and RAM with their value and a sparkline of the
last 20 minutes, the disk with free of total, and AgentPier's own CPU and RAM. The
whole tile is one button that opens the details. When the figures cannot be read
before any have arrived, the tile keeps its place and says **System status
unavailable**. The dialog names the computer (cores,
RAM and, when known, the platform), shows **Live · every 5 s**, and has three tabs:

- **Load** (the dialog opens here): cards for CPU with the load average, RAM and disk; a
  **History** chart of CPU, RAM and AgentPier's CPU over the last hour or the last 15
  minutes; and **AgentPier's share** of the computer's CPU and of its used RAM. **Break
  down by process** switches to **Processes**.
- **Processes** (with the number of processes): AgentPier's total CPU, RAM and process
  count, and a table of the [processes that belong to AgentPier](#agentpiers-share).
- **Storage** (with how much can be freed, once known, and a warning dot when the disk
  is low): the drive, the [data directory](#data-directory) by area and
  [Free up space](#free-up-space).

The same dialog opens on **Storage** from **Storage** in **Settings › Operations** (the
row shows the free space). **Agents › Runtime › Storage** offers the cleanup of the
agents' installed dependencies.

On a phone the dialog is a bottom sheet: the three tabs fill the row, the content is one
column, the chart is 150 px high and each process is a card.

### History chart

The chart shows one line per series: **CPU** and **RAM** of the computer and
**AgentPier CPU** (dashed), from 0 to 100 %. Each legend button turns its line on or
off; its sample is drawn like the line, dashed for AgentPier CPU. **15 min** and **1 h** pick the time range; 15 minutes is a slice of the same
history. Hatched stretches are times with nothing measured, because no view was open
(points more than 90 seconds apart); the note that explains the hatching, with a
hatched swatch, appears only while the range shows such a stretch. Move the pointer over the chart, or focus it and
use the arrow keys (Home and End jump, Escape hides it), for a crosshair with the time
and the values. Screen readers get a summary of the current values and a table of the
last points. Until three points exist, a hint explains that the history fills over the
first hour.

## Plan limits

![The Plan limits card with two Claude Code accounts and a Codex account, sample data](screenshots/plan-limits.png)

The **Plan limits** card shows, for every signed-in Claude Code and Codex account, one
bar per limit of its plan: the 5-hour window, the week, a model's own limit (named after
the model) or another window by its length. Limits that would read the same also carry
the CLI's name for them or a number. The same bars are in the account's detail
under **CLIs and extensions › Accounts**; an account name on the card leads there.
Only accounts signed in with their plan appear: accounts with an API key, also one
entered in the CLI itself, or a provider have no plan limits, and neither has OpenCode.
⌘K finds the card as **Overview › Plan limits**, also by "Usage" or "Quota".

- **Next to each bar** stands the used share and when the limit resets. When the plan
  runs out before that at the current pace, it says **lasts until about …** instead. The
  forecast needs a few readings of the current window, so a new account has none at first.
- **Colours:** a bar is green, turns amber from 80 % or when the plan will run out
  before its reset, and red at 100 %. The share and the text beside it say the same.
- **How current it is:** AgentPier asks the CLIs itself, one minute after its start and
  then every 15 minutes, whether or not a browser is open; asking uses up nothing of the
  plan. The card's head says how old the values are. **Refresh now** asks at once.
- **An account whose values may be old** says how old they are: after a failed read
  (**Last read failed**), after an answer AgentPier could not read, after a restart
  until its first read, or when the last read is more than 30 minutes ago. A limit disappears as soon as its reset has passed.
  Without a network, Claude Code repeats its own last answer for up to an hour without
  saying so; AgentPier cannot tell and shows those values as current.
- **An account without values** says why: **Reading …**, **Could not be read**, **Not
  signed in**, **No current values** (every limit has reset since the last read) or
  **The CLI's answer could not be read**, when the CLI answered in a way this AgentPier
  does not know, for example after an update of the CLI. While earlier values still
  count, they stay beside that message with their age.
- **If asking ever used the plan**, because Claude Code took a model turn for its
  answer, AgentPier would stop asking for that account until AgentPier restarts or Claude
  Code is updated, and the server log would say so.

The readings of the last eight days stay on this computer, for the owner only, and are
[not part of backups](backups.md#what-a-backup-holds). How they are read is in
[architecture](architecture.md) (Plan limits topic) and
[coding CLIs](coding-clis.md).

## What the figures mean

| Figure       | Source                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Disk         | `statfs` of the volume that holds the data directory. **Free** is the space an unprivileged process may still write; the rest counts as used.    |
| CPU          | Busy share of all cores between two samples (`os.cpus()` times). The details add the 1, 5 and 15 minute load average.                            |
| RAM on macOS | Used memory as Activity Monitor counts it, from `vm_stat`: app memory (anonymous pages without purgeable ones), wired memory and the compressor. |
| RAM on Linux | Total minus `MemAvailable` (Node's `os.freemem()`).                                                                                              |

On macOS, `os.freemem()` counts only free pages and would show a busy Mac as almost
full, because macOS keeps file cache and inactive pages until they are needed. AgentPier
therefore reads `vm_stat` and counts file cache and free pages as available.

## AgentPier's share

**Processes** lists the processes that belong to AgentPier, each with its whole process
tree, in two groups with a subtotal each: **AgentPier core** and **Sessions · n
running**:

- **AgentPier server:** the server process and its children, such as the protocol
  adapters and MCP servers.
- **Agent gateway:** the managed agent runtime, when agents are enabled.
- **One row per running session:** the coding CLI (Claude Code, Codex, OpenCode) or shell
  started in the session's tmux pane, found through the pane's process ID. Its sub line
  names the tool and the name of the session's folder. **Open** closes the dialog and
  selects the session.

Every row shows its number of processes and bars for CPU and RAM, scaled to the largest
row. **Sort** orders each group by CPU (the default), RAM or name. All agents run inside
the agent gateway; stopped sessions use nothing.

One `ps` call per sample reads every process. CPU is the share of the whole computer
(all cores together) since the previous sample, from the change in each process's CPU
time; on Linux the CPU time comes from `/proc/<pid>/stat` for 10 ms resolution. Memory
is what the processes really occupy: on macOS the physical footprint that Activity
Monitor shows, from one `top -l 1 -stats pid,mem` call; on Linux the proportional set
size (PSS) from `/proc/<pid>/smaps_rollup`, which splits shared pages between the
processes that share them. Where neither can be read, the resident set size (RSS)
stands in; it counts shared pages once per process and is therefore higher.

## Data directory

**Storage** shows the drive that holds the data directory (free of total, and a bar of
AgentPier's data, other data and free space) and the data directory by area. The eight
largest areas show first; **n more** shows the rest. Once the
[cleanup summary](#free-up-space) is known, an area's bar marks in the accent colour the
part that a cleanup can free: update backups in **Backups**, old transcripts in **CLI
profiles** and installed dependencies in **Agent workspaces**.

The data directory is measured in the background, never while a request waits, and the
result is kept for ten minutes; until then the card says so, and while it is measured
again it shows the previous sizes with **Updating sizes …**. The walk never follows symbolic links, stays on the data
directory's file system, counts a hard-linked file once and stops after a million
entries or two minutes; a partial result says so. Sizes are allocated disk blocks, like
`du`.

| Area                        | Folders in the data directory                                     |
| --------------------------- | ----------------------------------------------------------------- |
| CLI profiles                | `profiles`                                                        |
| CLI installations           | `clis`                                                            |
| Toolchains and MCP packages | `toolchains`, `mcp-packages`                                      |
| Agent runtimes              | `assistants/runtimes`                                             |
| Backups                     | `operations/backups`, `operations/restores`, `assistants/backups` |
| Chat attachments            | `chat-attachments`                                                |
| Agent attachments           | `assistants/workspaces/<agent>/attachments`                       |
| Agent shares                | `assistants/shares`                                               |
| Agent workspaces            | the rest of `assistants/workspaces`                               |
| Android devices             | `devices` (the emulator components and every device)              |
| Logs                        | `server.log`, `server-error.log`, `assistants/logs`               |
| Other                       | everything else                                                   |

The response names only these areas, never a path.

## Free up space

Beside the areas (below them on a phone), **Free up space** offers three cleanups with
"Up to … can be deleted". Each card shows what its group can free, how many entries it
holds and what deleting costs. These sizes come from a summary that the server measures
in the background like the data directory, keeps for ten minutes and measures again
after every deletion; while it is measured, the cards say **Updating sizes …**, and
**Measured on open** only when it failed or cannot be read (a failed walk is tried
again after a minute, or at once after a deletion). The
summary counts the update backups that may be deleted now (none while an update runs,
and never the one an unresolved recovery needs), transcripts older than 90 days (the
age the list preselects), and every installed dependency folder (an agent at work
included). A group with nothing to delete says so and keeps **Clean up …** off, so its
list never repeats the same line. Sizes below a kilobyte read "0 B". The list behind
**Clean up …** is measured only when you open it, never
with the five-second refresh, and nothing is deleted without its selection and
confirmation. Every
deletion asks first in a confirmation that names what goes away and how much space it
frees; only the owner can run it, one cleanup at a time, and the **Activity log**
records it as `storage.deleted` with the area, the number of entries removed or skipped
and the bytes freed, never a path, a name or any content. A refused or failed cleanup
is recorded as well, with its area and the refusal's code. The result names how much
was freed and how many entries stayed because they changed meanwhile or were in use.

| Cleanup                          | What it lists                                                                                | What may go                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Update backups**               | Each agent runtime update backup with its date, size and update (`2026.10.3 → 2026.10.7`)    | One backup and its key. Refused while an update, a rollback or a recovery runs or may still need a backup; the backup of an unresolved recovery stays. |
| **Transcripts in CLI profiles**  | Per Claude Code and Codex profile: transcripts last changed more than 30, 90 or 180 days ago | Those transcripts, except every session AgentPier still knows.                                                                                         |
| **Installed agent dependencies** | Per agent: the `node_modules` folders in its workspace and their size                        | Every `node_modules` folder of that workspace while the agent is idle.                                                                                 |

**Update backups.** Deleting one removes the backup and its key the way
[retention](assistant-runtime-updates.md) does. The way back to the agent runtime from
before that update goes away: AgentPier can no longer restore the agents' state and
runtime from before it.

**Transcripts.** AgentPier looks in each managed profile's own CLI folder and in those
of its provider choices (`profiles/<id>/<tool>` and
`profiles/<id>/providers/<provider>/<tool>`):

- Claude Code: `projects/<folder>/<session id>.jsonl`, together with the session's
  folder beside it (subagent transcripts and tool results). The prompt history
  (`history.jsonl`), the project's `memory/` folder, `file-history/`, `todos/`,
  `session-env/` and every other file stay.
- Codex: `sessions/YYYY/MM/DD/rollout-*.jsonl` and `archived_sessions/rollout-*.jsonl`.
  Codex also indexes its threads in its own SQLite databases (`state_*.sqlite`,
  `thread_history_*.sqlite`), whose layout changes with Codex releases; AgentPier never
  writes them, so Codex may still list a deleted thread without its history.
- OpenCode keeps its sessions in its own database and is not offered.
- Local profiles use the CLI's folder in your home folder and are not offered either.

A transcript goes only when it and its session folder were last changed before the
chosen age and no stored AgentPier session, chat binding, native-session record, pipeline run or
AgentBus record names its id. Sessions in the **Sessions** list, running or stopped,
therefore keep theirs and can be resumed; a running session's transcript is also
always newer than the cutoff. The records are read again for each profile and every
few seconds during a deletion. If one of those records cannot be read, nothing is
deleted. Each file is checked again just before it goes. A deleted session can no
longer be resumed, and its history is gone.

**Installed dependencies.** Every folder named `node_modules` in the agent's
workspace (`assistants/workspaces/<agent>`) goes; a link named `node_modules` and
everything outside the workspace stay, and `.git` and `.agentpier` (the agent's secrets)
are never searched. The deletion is refused while the agent has a
turn in flight, a team task, a long-chat summary or an approved action running, and
while any process of your user has its working folder inside the workspace (a
background command, a dev server). Each entry is looked at and removed in its parent
folder as opened, never through a link (`project-open.js`), so a folder swapped for a
link cannot redirect the deletion. Each folder is first renamed in its parent to
`.node_modules-deleting-<random>` in one step, so the agent never finds a half-deleted
`node_modules`, and is then deleted; the checks above run again before each folder,
and a folder found busy stays. A deletion a restart interrupted is finished when
AgentPier starts. Agents that serve restricted [users](users.md) are not listed and
their workspaces are refused like their chats; with agents turned off no workspace is
offered, because whose it is cannot be told. The agent installs its dependencies again when a
project needs them.

Host backups (`operations/backups`) are deleted under **Settings › Operations ›
Backups** instead ([backups](backups.md)).

After a cleanup the data directory and the summary are measured again the next time
the details are open.

## Refresh and cost

The start page and the details follow the owner-only live topics `system.status` and
`system.status.details` (the values of `GET /api/system-status` and
`GET /api/system-status/details`, see the live channel in `architecture.md`). The server
reads each every five seconds while a visible tab watches and pushes the figures; a
hidden tab unsubscribes at once, and while the socket is down the page polls the routes
every five seconds as the channel's fallback. The start page's figures include
each session's CPU and RAM and the last points of the history, so it never reads the
details. The server samples every five seconds and returns to its background pace
30 seconds after the last request. In the background it takes one sample a minute (CPU
and memory of the computer and of AgentPier's processes: one `ps` call, plus `vm_stat`
and `top` on macOS and one tmux listing), so the sparkline covers the whole last hour even when
nobody looked. The data directory and the cleanup summary are walked only while the
details are open. A disk check runs every ten minutes for the warning below, and every
sample stops at shutdown. Points more than 90 seconds apart, such as after a restart,
break the line and are hatched.

## Low disk space

When less than 10 % of the data directory's volume is free, the start page (under
**Needs you**, and the tile's disk bar turns amber) and the **Storage** tab show a warning and AgentPier sends one **Disk space is low** push notification to the devices
that [receive notifications](notifications.md). The warning clears when at least 12 % is
free again; a disk that hovers around the threshold does not notify again, and neither
does a restart during the same low-space episode.

## API

`GET /api/system-status` returns the bars, the warning, each running session's figures
(`sessions`: `id`, `cpuPercent`, `memoryBytes`; no name or folder) and the last 40 points
of the history (`history`, 30-second buckets), and
`GET /api/system-status/details` adds the host platform (`host.platform`, such as
`darwin` or `linux`, or `null`), processes (sessions with their id, name, tool and folder
name), history and data areas. Both require the workspace login like every other `/api`
route.

The cleanups live under `/api/system-status/cleanup` and are owner-only:
`GET update-backups` and `DELETE update-backups/<id>`, `GET transcripts` and
`POST transcripts/<profile>` with `{ "olderThanDays": 30 | 90 | 180 }`, and
`GET dependencies` and `DELETE dependencies/<agent>`. A deletion answers with the
number of entries removed and skipped and the bytes freed. `GET summary` answers at
once with `{ state: "pending" }` (or `"failed"` after a failed walk) or
`{ state: "ready" | "refreshing", computedAt,
groups }`, where `groups` holds `updateBackups` (`bytes`, `count`, `blocked`,
`atLeast`, `oldestAt`), `transcripts` (`bytes`, `count`, `olderThanDays`, `profiles`)
and `dependencies` (`bytes`, `count` of folders, `agents`, `atLeast`); `atLeast` marks a
measurement that stopped at its bound.
