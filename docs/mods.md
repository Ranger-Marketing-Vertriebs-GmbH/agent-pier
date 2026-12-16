# Mods

Mods add features to AgentPier. You tell a coding session in plain words what you want
("remind me of X at 5 pm", "a page with my quick notes"), the session writes the mod,
and you decide on the **Mods** page whether it may run. A mod can offer its own tools
to your sessions and work in the background: send you notifications, send a prompt to
a session, resume or start a session, and keep its own data. With a **web part** it
also adds to the app in your browser: pages, menu and search entries, buttons in named
places, and its own look.

![The Mods page: the mods grouped by Waiting for you, Active and Off beside a mod's Overview](screenshots/mods-page.png)

The Mods page lists your mods in three groups: **Waiting for you** (a request waits for
your approval), **Active** and **Off**. A mod that failed keeps its **Failed** state in
red in whichever group it is. On a computer the page shows the first mod of the list
when you have not chosen one. A mod's page has the tabs **Overview** (what the mod may
do, its tools, its part in the app and the latest log line), **Settings** (including
**Roll back** and **Delete**) and **Log**; a mod you have not approved yet has only
**Overview**. Changed settings stay while you switch tabs, and the save bar stays in
view until you save or cancel them.

The design is recorded in [ADR 0019](adr/0019-agentpier-mods.md); the technical
overview is in [Architecture](architecture.md#mods). AgentPier shows this guide, and the
guide sessions read when they write a mod, under **Mods › Documentation**
(`/mods/docs`): the **Documentation** button in the header of the Mods page.

![Mods › Documentation with a chapter of the author guide beside the list of guides](screenshots/mods-docs-page.png)

<a id="what-stage-1-can-and-cannot-do"></a>

## What mods can and cannot do

A mod has a **server part**, a Node.js process of its own, and, if it wants, a **web
part** that runs in the owner's AgentPier app in the browser ([The web part](#the-web-part)).

- **UI only through the web part's calls.** A web part adds pages, menu entries,
  search entries and commands, and components in named places (the session header,
  the chat composer's toolbar, the sidebar, Settings); it can change design tokens,
  icons and texts. It can also replace or wrap the chat input ([Replacing the chat
  input](#replacing-the-chat-input)); it cannot replace or restyle AgentPier's own
  pages or components beyond that.
- **Routes only for its own pages.** A mod's routes answer the owner's browser, signed
  in as the owner. They are not public and cannot receive webhooks.
- **Hooks at three points only.** A mod can be told when a session finishes a turn and
  when a pipeline run ends, and can change or suppress some notifications before they
  are sent ([Reacting to events and notifications](#reacting-to-events-and-notifications)).
  It cannot intercept tool calls, messages or what is typed into a CLI, and it cannot
  change what a session does.
- **Your interactive coding sessions only.** Mods are written from, and their tools are
  offered to, owner interactive sessions only, and mods can list, prompt or start only
  these. An owner interactive session is a coding session the owner started: not a shell, a pipeline stage, a sign-in session, a restricted user's session, a session an agent started, a session an Autopilot order holds (also one the owner attached to an order later, for as long as the order holds it) or a work or repair session of an automatic ticket sequence; a session the owner started from a ticket by hand is one.
- **No package installation.** AgentPier runs no `npm install` and no install scripts
  for a mod; a mod uses Node.js built-ins or ships the files it needs.

## Let a session write a mod

1. Choose **Write a mod** in the header of the Mods page (or search for it with ⌘K /
   Ctrl+K). It opens the new-session dialog with the switch **Write and submit
   AgentPier mods** already on, for this session only; every other new session starts
   with it off ([MCP](mcp.md#writing-and-using-mods-from-sessions) lists the tools it
   gets). Without mods, the page asks **What should AgentPier do for you?** and offers
   three ideas: choosing one opens the same dialog, and once the session has started
   the idea waits in its chat input for you to send or change; nothing is sent by
   itself.
2. Ask for what you want. The session reads the mod guide (`mod_guide`: a short start page, then only
   the chapters its kind of mod needs), creates a
   folder in its working directory, checks it and submits it (`mod_install`).
   That folder is only a draft: AgentPier copies it on submission and runs its own
   copy, so a later edit takes effect only after the session submits it again
   (`mod_reload`). The session leaves the draft uncommitted unless you want the
   mod's source in that project.
3. Open **Menu › Set up › Mods** (or `/mods`). The mod shows **Waiting for approval**
   under **Waiting for you**; choose **Review request**, read the dialog and choose
   **Approve and turn on**, **Approve only** or **Reject**. A change to a mod you
   already approved has **Approve** instead: it keeps the mod on or off as it was.
4. **Approve and turn on** switches on **Enabled** right after the approval; after
   **Approve only**, switch it on yourself on the mod's page. If turning it on fails,
   the approval stands and the mod's page shows why. The mod's process starts, and
   **new** sessions with the
   **AgentPier tools** switch on get its tools as `mod__<id>__<tool>`. A session that
   is already running, such as the one that wrote the mod, gets them after you reload
   it with **Reload & resume**; the conversation continues. AgentPier cannot add tools
   to a running session on its own (see [Architecture](architecture.md#mods)), so the
   session asks you to reload it. The mod's page says so under **Tools**: "New
   sessions get these tools; a running session gets them after Reload & resume."

Example prompts:

- "Build an AgentPier mod that reminds me: I tell you a text and a time, and at that
  time you get the text as a prompt."
- "Write an AgentPier mod that sends me a notification every weekday at 9:25 that the
  standup starts in five minutes."
- "Make an AgentPier mod with a tool `note` that keeps short notes per project in its
  storage and lists them again when I ask."
- "Build an AgentPier mod with a page that shows my quick notes, and a button next to
  the chat input to add one."

## Approval and development mode

A new mod always waits for your approval. So does every change that adds a permission
or a tool; the dialog lists what is new and which files changed. A change of code only
also waits, unless you switch on **Development mode** for that mod: "While this is on,
a session that writes mods may publish changes to this mod without a new approval: its
code and the rest of its manifest, such as tool descriptions, input schemas and the
CLIs it applies to. New permissions, new tools and new events it reacts to always need
your approval."
Development mode is off by default; switch it off again when the mod is done.

Any session with **Write and submit AgentPier mods** can submit a new version of an
installed mod, not only the session that wrote it. If a session submits a newer version while you are reading a request, AgentPier does
not approve the old one: the dialog asks you to review the new version.

### What approving means

The dialog starts with what the mod says about itself, under **The mod says:**: the
mod's own description, not a statement by AgentPier. Then come the cost warning of a
mod that may start sessions and, for a change, **What is new**. **What this mod may do**
lists its permissions and the events or notifications it reacts to in one list, the
sensitive ones first and marked **Sensitive** (starting or prompting sessions, and the
notification filter); anything the mod did not have before is marked **New**, and a new
event always needs your approval, also in development mode. Its tools and the changed
files follow, and the dialog ends with AgentPier's standing statements.

![The approval dialog with the events a mod reacts to](screenshots/mods-approval-events.png)

The approval dialog says, in these words:

- "The server part of a mod runs as a program under your user account. It can read
  files and use the network like any program you start."
- "The permissions above only limit what the mod may ask AgentPier to do."
- For a mod with **Resume or start sessions and choose how freely they act**: "This mod may start sessions, and
  sessions cost money. You set the limit per hour."
- For a mod with a web part: "The web part of this mod runs in your browser inside
  AgentPier. It can see and do there whatever you can."

Approve a mod the way you would install a program or a CLI plugin: only when you trust
what it does. Its own process keeps a crash or a hang away from AgentPier, but it is not
a sandbox against code that means harm.

## Permissions

| Permission       | On the Mods page                                        | What the mod may ask AgentPier                                                             |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `tools`          | Offer its own tools to sessions                         | Offer the tools of its manifest to your sessions                                           |
| `notify`         | Send you notifications                                  | Push notifications to your devices (30 per hour)                                           |
| `sessions.read`  | List your sessions                                      | Name, CLI, project and status of your coding sessions                                      |
| `sessions.send`  | Send a prompt to running sessions                       | Type a prompt into a running session and submit it                                         |
| `sessions.start` | Resume or start sessions and choose how freely they act | Deliver a prompt, resuming or starting a session if needed, in a launch mode it may choose |
| `storage`        | Store its own data                                      | A private key-value store and folder                                                       |
| `routes`         | Answer requests from its own pages in AgentPier         | Answer its web part's requests (JSON) through AgentPier                                    |
| `live`           | Push live updates to its own pages                      | Tell its open pages that a live topic of its manifest changed                              |

**Session starts per hour** limits `sessions.start` (default 6, from 1 to 60). A
session a mod starts in place of one that cannot be resumed keeps that session’s
sandbox profile, launch mode, AgentBus setting and AgentPier tools, without the right
to write mods; a new session in a project gets the launch dialog’s defaults.
A mod with this permission can choose the launch mode of a session it starts or
starts in place of another, including the most permissive one the CLI offers (such as
Claude Code’s bypass mode or Codex’s yolo mode). Without one, a new session in a
project uses the launch mode you last selected for that CLI in the launch dialog (on
any browser), and the CLI’s default until you have launched it once. A session that
is running or is resumed keeps its launch mode. When a
start is refused or fails, AgentPier sends you the prompt as a notification instead;
these count against the mod's 30 notifications per hour, and beyond them none is sent.
Under **Settings** you can also narrow which sessions get the mod's tools, and which
sessions the mod is told about, to some CLIs (**Applies to**) and some **Projects**;
these settings do not limit which sessions the mod reaches through `sessions.*`.

A web part needs no permission of its own: a new mod with a web part, and a web part
added to an installed mod ("New: a part that runs in your browser"), always need your
approval. A changed file of the web part is a code change like any other.

A mod with only a web part has no process, so its state on the Mods page is **Active in
the app** while it is enabled (and **Stopped** while it is not), and the **Enabled** switch
says "Loads the mod's part in the app. It has no server part to run." A web part that
failed to load shows **Failed**. `mods_list` reports the same state as `app`; a session
asks for such a mod with `mod_create` and `web: true, server: false`.

## Reacting to events and notifications

A mod may react to three things, listed on its **Overview** under **What this mod may
do**:

- **Learns when a session finishes a turn.** The mod is told which session (its id, CLI, project and
  name). A permission prompt in the middle of a turn is not a finished turn.
- **Learns when a pipeline run ends.** The mod is told the run, its pipeline and whether it
  completed, failed or was cancelled.
- **Reads and changes informational notifications.** The mod may change the text of the
  notification or suppress it.

Only four informational notifications can be changed or suppressed: a session
finished a turn, a message from a session, a completed pipeline run, and an available
update. **Approval requests, questions, warnings and failures always reach you**, as do a
session's end, everything about your agents, AgentPier's own notices about mods and
notifications a mod sends itself. A mod can suppress all four; what it can change in the
text depends on the kind. A changed text of "session finished" and of a session's message
shows only on devices you set to show previews; the title of a session's message also
shows on devices set to show labels. A change to the text of a completed run or an
available update is not shown anywhere, so a mod can only suppress those. The mod reads
the text of the notice (the start of the session's reply or message) to do this, whether
or not a device would get the notice.

A mod is told only about the sessions and projects its own tools are offered for (your
interactive coding sessions that its CLI and project settings allow); never about
pipeline stages, shells or other sessions. A notification that belongs to no session goes by
its project where it has one (a pipeline run's) and otherwise only to mods set to **All
projects**; notifications for restricted users never pass through a mod. A mod that is slow or fails never holds
AgentPier up: a notification filter has one second per mod and three seconds in all, and
the notification is sent unchanged when it does not answer; a filter that did not answer
in time is not asked for a minute. Failures appear in the mod's **Log** as
`hook <point>: …`. When a mod was written for another version of an event than this
AgentPier offers, its page and its approval say "Written for version … of this event; this
AgentPier has version …. The mod needs an update.", and the hook does nothing until the
mod is updated.

## The web part

A web part is a set of plain JavaScript modules in the mod's `web/` folder. Your
AgentPier tab loads them, and they add to the app through the calls of the mod guide:

![A page added by a mod, with a button and a list of notes](screenshots/mods-web-page.png)

- **Pages** at `/m/<mod id>` and `/m/<mod id>/<page>`, with a title in the top bar.
  An address of a mod that is off or offers no such page shows "This page is not
  available" with **Go to mods**.
- **Menu entries** in the sidebar's **Menu**, in the group **Mods**.
- **Search entries** and **commands** in the ⌘K / Ctrl+K search; a search entry shows
  the mod's name beside it. They never appear in the restricted users' search.
- **Components in named areas:** the session header, the chat composer's toolbar, the
  end of the sidebar, and **Settings** (general tab, under the heading **Mods**).
- **The chat input**, replaced or wrapped as a whole (see below).
- **Design tokens, icons and texts:** a mod can change AgentPier's colours and spacing,
  replace the drawing of an icon, and change UI texts per language. When two mods
  change the same one, the mod later in the order wins.
- **Routes and live topics** of its own process: its pages read and change data
  through the mod's routes, and follow its live topics, so they update without a
  reload.

A web part runs only in your app: never in the restricted users' app, on the login
screen or in the artifact viewer. In your tab it runs with **your** rights: it can see
and do in AgentPier whatever you can, which is why the approval dialog says so.
AgentPier serves only the files of the `web/` folder of the approved, enabled version,
never the mod's server code or manifest; the web part cannot load code from elsewhere,
because the app's content security policy stays as it is.

When a mod is disabled, updated or removed, open tabs follow without a reload: its
entries and components disappear (or switch to the new version), and an open page of
the mod shows "This page is not available".

### Replacing the chat input

A web part can **replace** the chat input of a session (the text field, the attachments
and the Send button) or **wrap** it, for example to add a row above it. The draft text
stays in AgentPier, so nothing you typed is lost when the mod's input is shown, fails or
is switched off. A mod that replaces the input should offer what the original has, which
a replacement does not get for free: command completion, dictation, pasting files and
the buttons other mods add to the toolbar. Prefer a mod that wraps the input or adds a
button to the toolbar when it only adds something.

- **Needs an update.** A mod is written for one version of the input's contract. When
  AgentPier offers another one, the original input stays, a line above it says "“<mod>”
  needs an update for the chat input" with a link to the mod's page, and the mod's
  details on the Mods page say the same; ask the session that wrote the mod to
  adapt it.

  ![The line above the chat input when a mod needs an update](screenshots/mods-update-notice.png)

- **Conflict.** When two enabled mods replace the input, the one later in the order
  wins, and the other one's details say that it is not shown. Change the order or
  disable one of them.
- **Crashes.** A replacement that fails while it renders gives way to the original
  input at once, with the text you typed; the failure is shown like any other.
- **Switching off.** Disabling or removing the mod brings the original input back at
  once, in every open tab, without a reload.

### When a web part fails

A failing web part never breaks the app. A module that does not load, an `activate`
that throws or takes longer than 10 seconds, a component that throws while it renders,
a failing command and a text override with an unknown key are caught; the app runs as
without that mod. A crashed page shows "This page crashed" with the mod's name, and a
component in an area simply disappears.

- **You** see the failures on the Mods page, in the mod's details under **In the app**:
  the state **Failed** and each failure with where it happened and its message. This
  list belongs to the browser tab; reloading the tab starts it over.
- **The session that wrote the mod** sees them in the mod's log (`mod_logs`), which
  is also the **Log** on the mod's page: an AgentPier line `web: loaded in the app`
  the first time a tab loaded the current version (once per version while AgentPier
  runs), and `web: <where>: <message>` for a failure.
  These lines need an AgentPier tab open in your browser; ask for one when a session
  waits for them.

### Start without mods in the browser

Add `?mods=off` to the address (for example `http://<host>/?mods=off`) to
turn every web part off in that browser tab. A banner says "Mods are off in this tab."
until you choose **Turn mods on**; the setting stays with the tab until then. The mods'
processes keep running. When the app cannot start, its error screen offers **Reload
without mods**, which does the same. To stop the processes too, use
`AGENTPIER_MODS=off` (see below).

## When a mod misbehaves

- **Disable it:** switch off **Enabled** on its page. The process stops at once and its
  tools disappear from new sessions. The **Log** tab shows the last 200 lines it wrote and what
  AgentPier noticed, each with the local time it was written. AgentPier's own lines
  carry a muted **AgentPier** label that a mod's output cannot produce: AgentPier
  records who wrote each line when it writes it, whatever the text says. They name
  every start and stop of the process and why (enabled, disabled, approved, updated,
  rolled back, server start, server stop), each crash with its exit code and when the
  next try follows, a failed start and dropped lines. The mod's own lines show its text
  as written, without the label.
- **Roll back:** **Roll back** on the **Settings** tab returns to the previous version: the one you approved
  before, or one a session published in development mode.
- **Delete:** **Delete** on the **Settings** tab removes the mod and stops it; **Also delete this mod’s data**
  removes its storage too.
- **Start without mods:** set `AGENTPIER_MODS=off` in AgentPier's environment and
  restart it. No mod process runs and no session gets mod tools (nor the authoring
  tools); the Mods page says that mods are switched off. Remove the setting to bring
  them back.

A crashing mod is restarted with a growing pause; after five failures in a row it
stays **Failed** until you enable it again.

## Where the data lives

Everything is under `<data dir>/mods/`:

- `index.json`: each mod's record (enabled, settings, pending request).
- `installed/<id>/<revision>/`: the approved version and the one before it, for
  rollback.
- `storage/<id>/`: what the mod stored. Disabling and rolling back keep it. While a
  mod runs, AgentPier keeps its `kv.json` in memory and writes every change back to
  the file; editing the file by hand while the mod runs is not supported (the change
  is not seen and the next write replaces it). Stop the mod first.
- `logs/<id>.log`: the mod's log, one line per entry: its time in ISO form (UTC), `A`
  (AgentPier) or `M` (the mod), then the text. Lines of an older file without these
  fields count as the mod's.

AgentPier keeps at most 50 mods, installed or waiting for approval. A session that
submits a new mod beyond them gets `MOD_LIMIT`; a mod that exists can still be
submitted again, and deleting a mod frees its place.

[Backups](backups.md) include mods without their logs; restored mods come back
disabled.

## Examples

Both examples are complete mods written only against the mod guide. To try one, ask a
session with **Write and submit AgentPier mods** to copy the folder into its working
directory and submit it, then approve and enable it.

- **Reminders:** [`docs/mods/examples/reminders/`](mods/examples/reminders/README.md).
  A session sets a reminder, and when it is due the text returns to that session as a
  prompt or reaches you as a notification.
- **Quick notes:** [`docs/mods/examples/quick-notes/`](mods/examples/quick-notes/README.md).
  A web part with a page of notes, a menu entry, a search entry, the command "New quick
  note" and a button in the chat composer's toolbar, backed by routes, a live topic and
  a tool `add_note` for sessions. It also changes one harmless text of the Mods page,
  as a demonstration of text overrides.
