# Agents

Agents are persistent assistants that keep their own chat, notes and tools. AgentPier
runs them in one managed [OpenClaw](https://docs.openclaw.ai/) service on
your host. Each agent records the runtime it runs on, chosen when it is created and
OpenClaw for every agent today; a team member runs on its lead's runtime
([runtime port](adr/0006-assistant-runtime-port.md)). This guide covers what you set
up and where. The design and the exact
limits are in the [Gateway design](assistant-gateway.md),
[model connections](assistant-model-connections.md) and
[agent workflows](assistant-workflows.md).

![Agent chat with a team member in the sidebar](screenshots/agentpier-agent-chat-desktop.png)

## Turn agents on

Everything about agents is in **Agents** in the sidebar **Menu** (group **Set up**).
While agents are off, the entry stays and leads to **Agents are off** with **Enable
agents**. **Connections › Services for agents**, where the Brave Search and Deepgram
keys go, stays listed too. While agents are off it holds **Speech recognition**, which
works without agents because dictation in coding sessions uses it, and below it the
line "Available once agents are switched on" with a link **Enable agents** to that
page for web search and PDF reading. The ⌘K search finds speech recognition by
"Deepgram", "speech recognition" or "dictation", and web search by "Brave" or "web
search", in both states.

1. Choose **Enable agents**, or open **Agents › Runtime** and switch on **Enable
   agents** under **Function**, then save. AgentPier downloads the pinned OpenClaw
   runtime and its own Node.js into the data directory; nothing is installed globally,
   and the page shows the progress. Installers can do this in advance with
   `--with-assistants` (see [installation](installation.md#managed-assistant-runtime)).
   Switching agents on also starts the agent service, as **Start service** does.
   **Settings › General › Features** shows whether agents are on and links to
   **Agents › Runtime**.
2. **Agents › Runtime › Agent service** shows the service, its synchronization and its
   runtime version. Start, stop or restart the service there, and prepare, activate or
   roll back OpenClaw updates under **OpenClaw updates**
   ([runtime updates](assistant-runtime-updates.md)). The same tab holds the host-wide
   **Teams** limit, [Dreaming](#dreaming) and **Storage** (the agents' installed
   dependencies, with the same clean-up as the system status dialog). After a restart
   or a crash of the service, an OpenClaw agent takes up the work it was interrupted
   in on its own: the request stays open and ends with the agent's answer, in the same
   chat, on Telegram when the request came from there, and for whoever waits for it
   (a lead, a team, a coding session). Without such a resume within a few minutes the
   request waits for your review as before. A chat with an interrupted background
   command gets a notice, and the agent takes that work up again too
   ([details](assistant-gateway.md#interrupted-turns-after-a-restart)).
3. **Agents › Runtime › Advanced · for all agents** offers a short, allow-listed set of
   runtime settings for all agents: **Time limit per task**, **Thinking level**,
   **Time zone**, **Image quality**, **Maximum image size** and **Media file
   retention**. Each one is marked **Immediate** or **Restart needed**. Hermes agents
   take **Thinking level** and **Time zone** too (a time zone change restarts them,
   so its badge then reads **Immediate for OpenClaw** beside **Restarts Hermes
   agents**); while Hermes agents exist, the other four are marked **OpenClaw only**
   ([Hermes runtime](hermes-runtime.md#advanced-settings)). AgentPier offers only
   settings that do not touch security, access or management, and applies them only to
   the runtime version they were approved for; an older runtime starts with OpenClaw's
   defaults, and a Hermes version they are not approved for with Hermes's defaults,
   which the page names. When an AgentPier update approves them for a new runtime
   version, saved values stay stored but inactive until you activate that version under
   **Agent service**, and again after a rollback before commit; the page names the
   installed version meanwhile. The activity log records each change as
   `setting.updated` with the setting and its old and new value. The old addresses
   `/settings/assistants` and `/settings/assistants-advanced` open this tab.

While agents are off, AgentPier shows no agents in the sidebar and runs no agent
connections or background work. When the agent service is stopped, the sidebar dims
the agents with **offline** and **Agents** shows a banner with **Start service** and
**Diagnostic**.

## The agents page

![Agents organized into lasting groups](screenshots/agent-groups-desktop.png)

On a phone: [agent groups](screenshots/agent-groups-phone.png). The Runtime tab:
[agent service, updates and advanced settings](screenshots/agents-runtime-desktop.png)
([on a phone](screenshots/agents-runtime-phone.png)).

**Agents** (`/agents`) has five tabs:

- **All agents:** a **Readiness** card (agent service and runtime version with
  **Update ready**, web search not set up, approvals waiting in the inbox), **Agent
  groups** with model, status and what each agent may use, plus **Manage users**
  when there are agents of users, and **Archive** with archived agents and members (**Restore**,
  reset the browser profile, **Delete permanently**; see
  [Archive and delete](#archive-and-delete)). An agent without provider access shows
  **Provider access missing** and **Choose model**.
- **Teams:** the teams of all leads, active or archived, with proposals, team cards,
  coding requests and member requests, and the host-wide limit of concurrently active
  members ([teams](#teams-asks-and-tasks)).
- **Templates:** the Agency catalog (search, category, refresh, paging, preview with
  the scan verdict, source, revision and license). A preview offers **Create personal
  agent** (opens the wizard with the template) and **Install as subagent in a CLI …**
  (see [shared CLI extensions](shared-cli-extensions.md)). Blocked entries cannot be
  used.
- **Skills:** the owner's skill catalog for all agents ([skill catalog](#skill-catalog)).
- **Runtime:** see [Turn agents on](#turn-agents-on).

An agent's own address, `/agents/<id>`, opens its main chat.

## Agent groups

Use **Agents › All agents › Agent groups › New group** to create lasting areas such
as Development, Organization or Personal. The same groups and order appear in the
sidebar and the agents page. **New group** is also available through search (⌘K or
Ctrl+K).

- An independent agent belongs to at most one group. Its ⋯ menu offers **Move to
  group**, with **Ungrouped** to remove the assignment. **New agent › Identity &
  model › Group** sets the assignment when creating an agent.
- Team members stay under their lead and follow its group. They have no independent
  assignment. The existing [groups of permanent team members](#groups-of-permanent-members)
  remain inside their lead's team.
- A group's ⋯ menu renames it, moves it up or down, or deletes it. Deleting a group
  moves its agents to **Ungrouped** and keeps their teams and chats. Empty groups
  remain available until deleted. While no group exists, the sidebar and the agents
  page show agents as a plain list without an **Ungrouped** header; the header
  appears once the first group is created. Names are unique, up to 60 characters; an
  installation can hold up to 100 groups.
- Click a group heading to fold or unfold it. Each view remembers its folded groups
  in this browser. A selected agent is revealed in the sidebar. Group counts count
  independent visible agents, while the **All agents** tab still includes permanent
  members. A status dot reports work or attention needed, including hidden team
  members; attention takes priority.
- Groups are saved on the server and changes reach other open views through the live
  channel. Moving an agent leaves its running work and settings alone. Archiving
  retains its assignment for restoration; permanently deleting it removes that
  assignment. The owner also organizes agents of users here; their users' app and
  privacy rules stay as before.

These groups organize the interface. Membership grants no communication, shared
memory or additional access. Group communication is not part of this feature.

### Agent order

Drag an agent in the sidebar's **Agents** group or in **Agents › All agents › Agent
groups** to put it in another place; both lists show the same order and follow each
other. With a mouse, drag the row; on a touch screen, hold the row for a moment, then
drag it. A press on the row's buttons, links or ⋯ menu stays theirs and never starts a
drag. The agent's ⋯ menu offers **Move up**
and **Move down** for the keyboard and screen readers; a screen reader hears the new
position.

- Without groups the whole list is one order. With groups an agent is sorted within its
  group; dropping it into another group moves it there, as **Move to group** does, at
  the place it was dropped. While an agent is dragged, an empty **Ungrouped** appears
  to take it out of its group. The order of the groups stays with their ⋯ menu.
- Only independent agents are sorted. Team members stay under their lead and move
  with it; on **All agents**, where permanent members are listed under their lead,
  dragging a member's row moves nothing. The agents of users stay under their own
  heading below the owner's.
- The order is saved on the server for each person, so it is the same in every browser
  and on every device, and other open views follow at once through the live channel.
  The owner's order is his alone: sorting the agents of users in his views never
  changes a user's own order. Each user sorts her agents in her own app (see
  [Users](users.md#the-users-app)).
- A new agent comes last. Agents never sorted follow the sorted ones in their usual
  order. Archiving keeps an agent's place for a restore; permanently deleting it
  removes it.

## Skill catalog

![The skill catalog under Agents › Skills](screenshots/agent-skill-catalog.png)

**Agents › Skills** (`/agents?tab=skills`) is the owner's catalog of extra skills for
all agents. Only the owner installs, updates and removes catalog skills and switches
them on; restricted users never do ([users](users.md#what-stays-locked)).

- **The list** groups skills by their source: a GitHub repository with the ref and
  commit its skills share, **GitHub** for a link without a pinned commit, and
  **Uploaded**. A row shows the name, the first two lines of the description and how
  many agents use the skill ("2 agents", "Unused"); it marks a scan with warnings or a
  block and a skill that cannot be used right now. Search by name or description, or
  filter by **In use**, **Unused** and **With findings**. A row opens the skill's
  detail view: the scan verdict, the full description, a switch per agent, the source,
  revision, version and the programs it runs, and **Check for update**, **Upload new
  version** and **Remove**.
- **Switch on per agent.** In the detail view, **Switched on for** lists every agent
  that can have skills. A switch saves at once and changes the same setting as
  **Agent › Capabilities › Skills**, so the agent's own checks apply: a working agent
  or one changed elsewhere in the meantime answers with its message, and a skill that
  cannot be used right now cannot be switched on. A permanent team member that has the
  skill through its lead ([Sharing a lead's
  access](#sharing-a-leads-access-with-permanent-members)) shows "On through its lead
  agent" under its name; its switch stays your own setting for it, and the count of
  agents that use the skill names only agents you switched it on for.
- **Install skill** takes a `SKILL.md`, a ZIP or a public GitHub link. The check
  scans the source without writing anything, with the same offline scan as CLI skills
  ([skill import scan](shared-cli-extensions.md#skill-import-scan)), and previews the
  files, the findings and the programs the skill runs. **Add to catalog** installs
  exactly what was checked. Warnings need your confirmation; a blocked skill can be
  installed only as an explicit override.
- **Several skills from one source.** A repository link
  (`https://github.com/<owner>/<repo>`), a folder link or a ZIP that holds more than
  one skill lists every skill it found, one row per skill with its folder and scan
  verdict. Skills without findings are picked; **Add N skills** installs the picked
  ones together. A skill with warnings or a block is not picked: **Review** opens its
  own preview with the usual confirmation or override. A row also says when a skill is
  already in the catalog, is an update of a catalog skill, cannot be read, or carries a
  name that is taken. Only the files of each skill's own folder are installed; other
  files of the source, such as shared scripts at the repository root, are not. The
  source is downloaded once and pinned to one commit (a repository link to the commit
  of its default branch); each skill records its own folder link, so **Check for
  update** works per skill. Skills from a ZIP or an archive link record no source and
  update through **Upload new version**. A GitHub archive may be up to 50 MiB, an
  uploaded ZIP up to 10 MiB, one skill up to 20 MiB and 1,000 files, and one source up
  to 200 skills; the list stays valid for ten minutes. A `SKILL.md` inside another
  skill's folder belongs to that skill.
- **Updates.** In a skill's detail view, **Upload new version**, or **Check for
  update** on a GitHub skill (its panel is titled **Update skill**), installs a new
  version. Agents
  that use the skill get it at their next turn. If the new version brings warnings you
  have not accepted for the previous version, or is blocked, you confirm again; the
  preview shows "New since version N". An uploaded file or a repository that now names
  a different skill is refused, so an update never becomes a second skill. There are no
  automatic update checks.
- **Check for updates** beside a repository in the list checks all of its skills in
  one step. AgentPier downloads the repository once, at the branch or tag its skills
  were installed from, and compares every catalog skill from it. Without a change it
  says so, and how many skills of the repository are not in the catalog. Otherwise
  the panel **Update skills** lists the repository's skills with the changed ones
  picked: **Install N skills** installs them together, a skill whose new version
  brings findings is reviewed on its own, and a new skill of the repository can be
  picked as well. The button is missing when the skills of a repository were installed
  from different branches or tags; check those one by one.
- **Remove** names the agents that use the skill, switches it off for all of them and
  deletes its files.
- **Name clashes.** A skill whose name a bundled skill, a plugin skill, one of
  AgentPier's built-in skills (`agentpier-shopping`, see [Shopping](shopping.md)) or
  a skill in the shared skill folders already carries is refused. If a runtime update later
  bundles a skill of that name, the catalog skill shows "Shadowed by a bundled skill"
  and stays off until you remove it; a skill of that name the agent service reports
  from another source shows "Shadowed by another installed skill of the same name". A
  skill of the same name in one agent's own folders is not refused at install: the
  catalog skill shows as off for that agent only, on its **Skills** page.
- "Not available right now — AgentPier will check it again" appears, here and on the
  agent's **Skills** page, when the running agent service does not report the skill or
  its last integrity check could not run.
- A skill that needs settings installs but is never switched on ("Needs settings —
  not supported yet").
  "Damaged — install it again" appears when the live copy and its stored copy both
  fail the integrity check.

The owner switches catalog skills on per agent, in the skill's detail view here or
under **Agent › Capabilities › Skills**; a lead agent can also switch on, for its
permanent team members, skills that are on for the lead itself ([Sharing a lead's
access](#sharing-a-leads-access-with-permanent-members)). An agent sees only the catalog skills switched on for it, and an agent of restricted
users cannot read any other catalog skill, on OpenClaw or Hermes Agent; a lead's share never reaches an agent of users.
The runtime, the integrity checks and the shell caveat are described in
[assistant gateway](assistant-gateway.md#skills).

## Create an agent

Agents need a model. Set one up under **Connections › Model access**: connect
**ChatGPT for agents** with a device-code sign-in, or add a provider connection
(OpenRouter, Ollama, llama.cpp or another OpenAI-compatible endpoint). The wizard can
also do this on the way (**+ Connect model**).

**New agent** on the agents page, the **+** in the sidebar's **Agents** group (also in
the phone drawer, and shown with a hint while you have no agents yet) or **+ › Agent**
in the phone header and the collapsed sidebar opens the wizard (`/agents?new=1`). Its six steps sit in a rail on
the left on a computer and one per screen with a progress bar on a phone; **Back** and
**Next** are always there, and steps 4 and 5 offer **Skip**:

1. **Start:** **Blank**, **From template** (an Agency role, checked first) or
   **Duplicate** (an existing agent). When users exist, **For whom?** creates the
   agent for a person, as their own or a shared agent ([Users](#users)); such agents
   get chat only, and shell, coding, pipelines, SSH, GitHub, secrets and teams stay
   locked.
2. **Identity & model:** **Name**, **Instructions**, provider access and **Model**
   (a custom model ID and refreshing the list work as in the agent's settings). For
   ChatGPT accounts the list shows the models your account can use and says when it
   could not be refreshed. **+ Connect model** opens ChatGPT sign-in or a provider
   connection in a side sheet; the draft stays.
3. **Capabilities:** a profile sets the switches below, which stay editable:
   **Conversation partner** (low risk: memory only), **Researcher** (low: memory,
   reminders and routines, web search, reading pages, images and PDFs),
   **Assistant** (medium: Researcher plus a browser) and **Operator** (high: Assistant
   plus the shell **With approval**). **Create images** needs a ChatGPT account, and a
   service that is not set up says so with **set up here** instead of blocking.
4. **Access** (optional): add projects (with folder level and coding), MCP servers,
   pipelines, SSH/SFTP accesses (with mode), a GitHub level and token profile, and
   secrets with the same inline add field as the agent's **Access** tab. Nothing is
   preselected; what is missing can be created in a side sheet without leaving the
   wizard.
5. **Channels & routines** (optional): a Telegram bot token (pair your private chat
   afterwards), **Check in on its own** and a first daily routine. Hooks are created
   after the agent exists, because creating one reveals a secret. **Check in on its
   own** is on by default, every 30 minutes from 09:00 to 18:00, when the profile
   keeps **Remember information** on; switch it off here if you do not want it. The
   switch names what it costs as you change the times ("About 18 extra model runs per
   day"), and the review repeats it ("Check-ins (about 18 runs a day)").
6. **Review:** every choice, open prerequisites (for example a missing web search
   provider) and **Create agent**.

![New agent wizard on the Capabilities step](screenshots/agent-wizard-desktop.png)

On a phone the wizard shows one step per screen ([first step](screenshots/agent-wizard-phone.png)).

One click creates the agent, then its capabilities, access, MCP servers, team policy,
Telegram, check-ins and routine through the same endpoints as the settings, in that
order. When a later step fails, the agent stays: the wizard lists each step as done
or failed with **Try again** per failed step, **Open chat** and **Later in the
settings**, and never resends a step on its own. Otherwise the agent's chat opens. The
agent appears in the sidebar under **Agents**.

**From template** fills Name and Instructions from an Agency agent (a role description
from [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents), MIT
licensed); **Agents › Templates** and the preview of a subagent under **CLIs and
extensions › Extensions › Subagents** offer the same as **Create personal agent**. Its
model and tool settings are not imported: you choose the model, and tools and access
stay off until you grant them. AgentPier scans the entry first: a blocked one cannot be
used, and warnings are shown before you create the agent. The agent's **Identity** tab
names the template with its source, revision and license.

**Duplicate** (in the wizard's first step, in the agent's **Overview › Manage** and in
the ⋯ menu of its settings header) opens the wizard prefilled with "Copy of <name>":
runtime, instructions, model, capability switches, shell level, enabled bundled skills, access
(projects with their levels, pipelines with their two switches, MCP servers, SSH with
mode, GitHub level and token profile, secrets) and team policy. Memory, chats,
attachments, Telegram, hooks, reminders, routines, always allowed commands, the
browser profile, users and the template's provenance are not copied. Review every step
before **Create agent**.

<a id="choose-the-runtime"></a>

### Choose the runtime: OpenClaw or Hermes Agent

Every agent runs on one runtime, chosen when it is created and kept for good (a
duplicate keeps its source's). **OpenClaw** is the default and offers everything on
this page. **Hermes Agent** is a second runtime
([ADR 0006](adr/0006-assistant-runtime-port.md)): switch on **Offer Hermes Agent** under
**Agents › Runtime › Hermes Agent**, which installs its pinned release (about 800 MB) in the
background; its **State** row names the step the installation is at ("step 3 of 5,
installing the Python packages"). Once it is installed, the wizard's **Start** step offers a **Runtime**
group with **OpenClaw** and **Hermes Agent**; the review lists the choice. Each Hermes agent runs in its own process set with a
private home inside AgentPier's data directory; it starts when the agent is created
and with AgentPier, stops when the agent is archived or Hermes is switched off, and
its home and work folder are removed when the agent is deleted.

What works on Hermes today:

- Chats: replies stream into the chat, tool steps show while they run, the history
  and new chats work as on OpenClaw.
- Shell with approvals: **Dangerous commands** asks before the commands Hermes flags
  as dangerous and runs the rest; **Every command** asks before every shell command
  and Python run; **Off** and **Full access** work as on OpenClaw. Approval cards
  offer **Allow once**, **Always allow** (AgentPier remembers the exact command) and
  **Deny**; on **Dangerous commands** a browser run (`browser_exec`, Python on this
  computer) also offers **Allow for this chat**, which covers the agent's later browser
  runs in that chat until it is reset ([Hermes runtime](hermes-runtime.md#shell-levels)).
  **Always allowed commands** lists the remembered commands with their
  folder and when you added them; delete one and the agent asks again. On OpenClaw,
  **With approval** already asks before every command, so it has no **Every
  command**; it has **Automatic review** instead, which Hermes lacks
  ([shell qualification](assistant-shell-qualification.md#i-exec-mode-auto-the-model-review)).
- The model connection and the instructions. Every OpenAI-compatible endpoint
  (OpenAI, Azure OpenAI, Anthropic and other vendors' compatible APIs, Ollama,
  llama.cpp, LM Studio) and OpenRouter work; changing the model in **Profile**
  restarts the agent's Hermes process with it. A ChatGPT account works too: AgentPier
  holds its sign-in and Hermes reaches it through AgentPier's model proxy, without the
  tokens. A ChatGPT login OpenClaw made before is listed with **Move this ChatGPT login
  to AgentPier to use it with Hermes agents** until you move it under **Connections ›
  Model access**.
- Memory: **Remember information** gives the agent Hermes's own memory, a
  `MEMORY.md` of its notes and a `USER.md` about you, which the agent keeps with
  Hermes's memory tool. You read and edit both on the agent's memory page; they hold
  at most 10,000 and 5,000 characters, and an edit reaches the agent's next chat.
  Memory search looks through both files. Entries can be pinned and are kept when the
  agent [dreams](#dreaming); see [Memory](#memory).
- Skills: switch on Hermes's bundled skills and skills from the skill catalog on the
  agent's skills page; the bundled skills you leave off stay off. Skills the agent
  writes itself in Hermes, and Hermes's own `hermes-agent`, stay on and are listed there
  without a switch. Whether it writes them by itself is **Learns its own skills**
  ([Capabilities](#capabilities)), on by default. **Shopping** works with the browser as on OpenClaw.
- MCP servers: bind servers of the MCP store under **Access**, local commands and
  servers with a token; their tools appear as `mcp__<server>__<tool>`. Servers with
  sign-in (OAuth) work once AgentPier holds their login; one OpenClaw signed in to
  before needs **Log in again** first ([MCP](mcp.md#oauth-logins-held-by-agentpier)).
  Agent placeholders resolve in the agent's own folder.
- Web: web search uses the provider you chose (DuckDuckGo, Brave or Perplexity through
  OpenRouter) and web fetch reads pages directly, never private addresses. **Read
  images** and **Read PDFs** work, scanned pages included, with the PDF fallback model
  as on OpenClaw ([Hermes runtime](hermes-runtime.md#pdfs)).
  **Create images** works with a ChatGPT login AgentPier holds (one OpenClaw holds needs
  **Move this ChatGPT login to AgentPier** first); the image appears in the chat as a
  file the agent shared, and among that chat's files (`generated-<name>`).
- AgentPier's own tools: attachments you send (also videos; a model that takes images
  sees attached images directly, as on OpenClaw), sharing files with you
  (also to your paired Telegram chat), the agent's own reminders and routines, hook
  proposals, project folders and new projects, SSH and SSH access requests, GitHub,
  secrets, work goals, coding sessions, email, previews and Android devices work as
  on OpenClaw. The
  agent works in the same kind of folder as an OpenClaw agent, so its attachments,
  secrets and transfers are where its commands run. With **Read images**, images it
  views in your project folders reach its model as images too.
- Reminders, routines and check-ins you set up in the agent's settings: they run
  on the agent's own Hermes scheduler in each routine's own time zone, their results
  show in its main chat and the agent sees them in later turns, as on OpenClaw. With
  **Full access** a routine run uses the shell as OpenClaw's does; with **Dangerous
  commands** or **Every command** a routine run asks you before the commands that ask
  and waits up to five minutes
  ([Hermes runtime](hermes-runtime.md#routines)).
- Hooks: an incoming event runs in the agent's main chat as on OpenClaw; a command
  its run asks you about waits up to five minutes, as in a routine run.
- Long chats: the hint to summarise a long chat appears as on OpenClaw.
- Questions: when the agent asks before it goes on, the chat shows **Question from
  the agent** as for an OpenClaw agent
  ([Questions from the agent](#questions-from-the-agent)): Hermes asks one question at
  a time, takes your own answer for each, and waits up to an hour.
- Telegram: pair the agent's bot under **Channels** as for OpenClaw; messages, voice
  notes (transcribed with Deepgram), photos and files reach the agent and its replies
  come back to the paired chat.
- Telegram for other people: the agent's own bot (**Channels › Telegram for other
  people**) works as for OpenClaw agents: the same rules (no shell, no SSH, no
  secrets or email), allowed people by numeric ID, Deepgram voice notes with the
  speech settings. Hermes runs the bot itself; saving a change restarts only this
  agent, so adding or removing a person takes a few seconds. Each person's
  conversation stays in Hermes, not in your chats, as on OpenClaw.
- Teams: a Hermes agent proposes teams, asks and delegates as a lead, and works as a
  member; its members are Hermes agents too, each with its own chat (a member always
  runs on its lead's runtime). A member's task the owner did not ask for runs
  read-only, as on OpenClaw. Hermes's own invisible subagents stay on beside them.
- The browser: AgentPier starts the agent's own Chromium for Hermes's browser tools,
  with the same profile reset, **Visible browser**, live view and takeover as on
  OpenClaw; private addresses follow **Allow private networks for all agent
  browsers**. A task member with the browser gets one of its own, and file uploads
  into a page work with files AgentPier staged, as on OpenClaw.
- Agents of restricted users keep OpenClaw's limits: no shell, no subagents, no other
  chats.
- Backups keep a Hermes agent's keys and conversations sealed like OpenClaw's
  ([backups](backups.md#hermes-agents)); a Hermes agent [dreams](#dreaming) too.
- Advanced settings: **Thinking level** and **Time zone** of
  **Agents › Runtime › Advanced · for all agents** apply to Hermes agents too; the
  other four have no Hermes equivalent and stay OpenClaw's.
- A thinking level and fast mode of its own
  ([Model behaviour](#model-behaviour)) are OpenClaw's: a Hermes agent thinks
  at the level for all agents.

The full comparison is in
[Hermes runtime](hermes-runtime.md#parity-with-openclaw-agents). Updates of Hermes itself appear in the **Hermes Agent** group (**Update**);
the Hermes agents restart, and a failed start restores the previous installation. Work
of Hermes agents still running blocks it and is listed there, with **Pause agents and
update** as for OpenClaw. What AgentPier writes into a Hermes home is described in
[Hermes runtime](hermes-runtime.md).

<a id="archive-and-delete"></a>

### Archive and delete

![Confirmation before an archived agent is deleted permanently](screenshots/agent-delete-confirm.png)

Every agent can be archived: your own agents, permanent team members and agents of
users. **Archive** sits in the ⋯ menu of the agent's settings header and under
**Overview › Manage**. An archived agent stops completely: it takes no turns, its
routines and reminders are paused, its check-ins and hooks do not run, cron jobs it
created itself are paused in the agent service, nothing is delivered over Telegram and
it holds no MCP servers. Commands it left running in the background are ended. While
the agent service is not running, its own jobs are paused and its background commands
ended at its next start. All its data stays: chats,
memory, workspace, settings and access. It moves to **Agents › All agents ›
Archive**; **Restore** brings it back with the same settings and enables the jobs it
created itself again. Routines and reminders stay paused after a restore until you
resume them. A user's own agent whose user was deleted cannot be restored, only
deleted.

- An agent that is still answering, or a team member still at work, cannot be
  archived; wait or stop it first. Disconnect an agent's own Telegram bot for other
  people before you archive it.
- A lead with temporary team members asks first and archives them with it. Its
  permanent members stay.
- Only you archive, restore or delete agents. Users never do, also not on their own
  or shared agents.

Only an archived agent can be deleted for good: **Delete permanently** in
**Agents › Archive** or in the archived agent's ⋯ menu. The confirmation lists what is
lost (chats, routines, reminders and hooks, notes and memory files, workspace files,
and a lead's temporary members) and stays off until you type the agent's name exactly.
A delete removes:

- the agent with its settings, its chats with their OpenClaw transcripts, its workspace
  with attachments, notes and memory, dreaming's memory copies and shared files;
- its routines, reminders, check-ins and hooks with their cron jobs, its Telegram
  channel with pending deliveries, its own bot for other people if one is still stored
  (with its token, also the key vault's record of it), its browser profile, its access
  grants and lead shares, waiting approvals and its SSH and SFTP job records;
- its records of the coding sessions it started (the sessions themselves stay);
- its OpenClaw agent state (`state/agents/<runtime agent>`) and its Gateway entry.

Project memory and the pipeline and coding runs it started stay (coding sessions keep
running as yours), as do worktrees, shared projects, the activity log (its entries
name only ids and counts) and backups made before
([Backups](backups.md#what-a-backup-holds)). A delete is refused while the agent
answers or its settings are being applied, and for a lead that still has permanent
members (delete those first). The agent service must be running. A delete that
failed or was interrupted shows in **Agents › Archive** as **Deletion pending** (with
the code of its last failure); it is never restored and never runs. **Delete
permanently** there retries it after the name confirmation, and every start of the
agent service tries again.

### Restart the main chat

**Danger zone › Restart main chat** in **Agent settings › Overview** starts the main
chat of every person who uses the agent over (you and each user of a shared agent). Only
the owner sees it, on agents that are not team members and not archived. The
confirmation lists what goes (the conversation history and summaries of each main
chat), what stays (memory, files, settings, routines and reminders; routines and
reminders are not checked), that nothing is saved beforehand, how many temporary members
end and how many permanent members start fresh, and the work that will be cancelled, as
counts per kind. Tick **I understand this cannot be undone** to enable **Restart main
chats and stop work**.

A switch to another model already gives every main chat of the agent a fresh start
without stopping anything (see [Identity](#identity)); **Restart main chat** is the full
reset on top of that and the way to start over without changing the model. It cancels
work, ends temporary members and does not wait for a running turn.

The restart:

- stops all work of the agent and its direct members: running turns in every chat
  (the other chats stay), temporary members, pending team proposals, open lead and peer
  requests and member reports not yet delivered (they end with `MAIN_CHAT_RESTARTED`
  and never reach the new chat), approvals (declined with `MAIN_CHAT_RESTARTED`), coding
  sessions (also those whose grant was revoked) and workflows, and work goals. An SSH,
  SFTP or mail action that is already executing finishes; its follow-up into the
  archived chat is dropped;
- archives each person's current main chat (readable under archived chats; the native
  session is not deleted) and opens a fresh session as the new main chat with a quiet
  note that the owner restarted it;
- gives permanent members a fresh chat the same way, without ending them;
- moves Telegram, routines (also those a lead set for a member) and check-ins to the
  new chats. Memory is untouched;
- records `assistant.main-chat-restarted` in the activity log (counts only, `partial`
  when a step failed). Concurrent restarts run one after the other.

Over the API: `GET` and `POST /api/assistants/:id/main-chat-restart`, owner only.

### Message times

![Agent chat with message times next to the speaker](screenshots/agent-chat-timestamps.png)

Every message in an agent's chat shows when it was sent, next to the speaker's name (at
the top of your own bubble): the time for today, the weekday, date and time for an
earlier day this year, and the year as well for older messages. Hover the time for the
full date. Messages without a stored time show none. Your messages that came through
Telegram, and a lead agent's requests, show the time in the line below the bubble. In a
lead's chat the lead's messages carry their time too, and the centred notices about
members asking each other end with theirs.

## Agent settings

**Settings** in the agent's chat header (or on its row on the agents page)
opens seven tabs: **Overview**, **Identity**, **Capabilities**, **Access**, **Team**,
**Automation** and **Channels**. The header has **Open chat** and a ⋯ menu with
**Duplicate**, **Archive** or **Restore**, and for an archived agent **Delete
permanently** ([Archive and delete](#archive-and-delete)). Each tab keeps its own
draft and save bar; leaving with unsaved changes asks first. A temporary team member
shows Overview, Identity, Capabilities and Access; an agent of users has no Team tab.
Old links with `tab=profile`, `tab=work`, `tab=routines` or `tab=telegram` open the
matching new tab. The search (⌘K or Ctrl+K) finds each tab as "<agent> · <tab>",
and the groups people look for by name as "<agent> · Routines", "· Reminders", "·
Hooks", "· Check in on its own", "· Shell access" and "· Member groups" (also
"Groups"), each opening the tab that holds it.

Beside the tabs on wide screens (on a phone at the end of **Overview**), **Agent
service** names the agent's **Runtime** with its version, such as "OpenClaw
2026.10.3", next to the service and synchronization state. A setting whose feature the
agent's runtime does not offer (shell and approvals, reminders and routines, skills,
browser, MCP servers, memory, model, Telegram) stays visible but disabled, with the
reason above it. With OpenClaw every setting is available.

![Agent settings on the Access tab](screenshots/agent-settings-access-desktop.png)

On a phone: [Overview tab](screenshots/agent-settings-phone.png).

<a id="overview"></a>

### Overview

**Waiting for your approval** and **Actions and coding tasks** (everything the agent
proposed and what waits for your decision, see
[agent workflows](assistant-workflows.md)); **At a glance**, one read-only row per tab
that opens it (a task member's **Capabilities** row names what its lead granted); for a team member
the member group (where it came from, its history, **Stop member**, **Keep as permanent
agent**); **Usage** ([below](#usage)); **Chat attachments** ([attachments](#attachments)); and **Manage** with **Duplicate**, **Archive** or **Restore** and, once
archived, **Delete permanently**. At the end sits **Danger zone** with **Restart main
chat** ([below](#restart-the-main-chat)); only you see it, and not on team members or
archived agents.
On a phone the agent service summary sits here too.

#### Usage

**Usage** shows what the agent used **Today**, in the **Last 7 days** and in the
**Last 30 days**: the tokens (in, out and read from the cache) and, where the model
has a price, the cost. The bars below show the tokens of each of the last 30 days.
The figures count everything the agent did: its chats, routines, check-ins, its
Telegram bot and, on a shared agent, its users' chats. Days are calendar days of the
computer AgentPier runs on. They come from the agent's runtime, which records every
model call; AgentPier keeps no count of its own.

In a chat of your own, the header shows the chat's tokens so far (for example
**12.4K**). Tap it for **Usage of this chat**: input, output, what was read from and
written to the cache, the total, the **Cost**, and **Context at the last model
call** (how much of the model's context the last call filled). Both follow each
finished turn by themselves. A chat that has used nothing yet shows no figure. ⌘K
finds them as "Usage", "Tokens", "Cost" and "Usage of this chat".

Whether a cost shows depends on the model:

| Model connection                                          | Cost                                                                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter                                                | What OpenRouter billed for each call; where an answer names no amount, an estimate from OpenRouter's catalog price of the model. A free model shows $0.00. |
| Endpoint (Ollama, llama.cpp, Azure, a compatible service) | Only when the service reports an amount with its answers. AgentPier knows no price for these models: tokens only, with **No price**.                       |
| ChatGPT account                                           | Never: a subscription has no price per token. Tokens only, with **No price**.                                                                              |

Costs are in US dollars, as the providers bill them. An amount marked **at least**
covers only part of the calls: the agent changed its model in that time, or some
calls had no price. AgentPier never fills such a gap with a guess. Calls from before
this AgentPier version may have no price either, so longer periods can read **at
least** or **No price** at first.

Usage is yours alone. A user never sees tokens or cost, not for her own agent and
not for her chats. A user's chat shows no usage to you either, also when she lets
you read it, and a user's own agent has no **Usage** group for you. Hermes agents record no usage: the group says so and their chats show none.

<a id="profile"></a>

### Identity

Name, instructions and model, **Manage connections** (opens **Connections › Model
access**), the template note and the revision. A team member also shows where it came
from and whether its instructions changed since it was created. A temporary member has
**Follow the lead's model** switched on unless it has a model of its own: its Identity
tab then shows the lead's model. Switch it off to pick a model of its own; switch it on
again to follow the lead. A permanent member, and a temporary member with a model of
its own, also shows whether its model changed since it took it over from the lead.

<a id="model-behaviour"></a>

An OpenClaw agent shows **Model behaviour** below the model, saved with the tab:

- **Thinking level**: how thoroughly the agent's model thinks before it answers
  (**Off**, **Minimal**, **Low**, **Medium**, **High**, **Very high**, **Adaptive**,
  **Maximum**, **Ultra**). Every level is offered for every model: a level the model
  does not have is replaced by the closest one it has, and a model without a thinking
  mode ignores the setting.
- **Fast mode**: **On** asks the provider for faster answers where it offers that
  (priority processing at OpenAI and Anthropic, which can cost more), **Off** never
  does. Other models and custom endpoints ignore it.

Loop protection needs no setting: every OpenClaw agent has it. A model that keeps
repeating the same tool call is warned at the third identical call in a row and
stopped at the twentieth, and the turn then ends with an error instead of running on.
After a rollback to OpenClaw 2026.11.6, agents run without it.

**Default** leaves the thinking level and fast mode to the one for all agents (**Agents › Runtime ›
Advanced · for all agents › Thinking level**) and, without one, to the model's own
default. A change applies from the agent's next message, without a restart, in chats
that already run too. You set them for your own agents, shared agents and users'
agents; users cannot change them. A temporary team member shows **Follows the lead**
instead: it works with its lead's thinking level and fast mode, also on a model of its
own. A Hermes agent has no such group and follows the thinking level for all agents.
Search for it with ⌘K ("Thinking level", "Fast mode", "Denkstufe").

<a id="fallback-models"></a>

**Fallback models** (the same group, OpenClaw agents only) lets you name up to two
other models that answer when the agent's own model cannot. **Add a fallback
model**, pick its connection (**Fallback 1: connection**) and its model (a list for
an endpoint, a model ID for OpenRouter); **Remove fallback N** takes one out, and the
order of the rows is the order they are tried in. Without any, the row says **None**
and a turn fails when the model cannot answer, as before.

- **When a fallback answers.** At once when the provider refuses the key or the
  model no longer exists; after OpenClaw's own retries when the provider fails
  (about a minute and a half of server errors) or limits the rate (up to 16 tries,
  which can take several minutes). A turn you stop, a refusal of the content and a
  turn that ran into its time limit never switch models.
- **Only for that message.** The agent keeps its model: the next message tries it
  first again, in the same chat. Two exceptions come from OpenClaw: after a rate
  limit the chat stays on the fallback for up to 30 minutes, and a provider whose
  key was refused rests for a few minutes, during which the fallback answers
  directly.
- **You see it.** The turn's steps show **Answered by a fallback model** with the
  model's ID ([What the agent is doing](#what-the-agent-is-doing)); the reply itself
  carries no extra line.
- **Which models.** A model of an OpenRouter connection or of an endpoint
  (**Connections › Model access**), and not the agent's own model. A ChatGPT account
  cannot be a fallback: OpenClaw would decide itself which of your accounts answers.
  The agent's own model may well be a ChatGPT account.
- **Privacy and cost.** A fallback's provider receives the conversation of the turns
  it answers, and bills them.
- **Images, PDFs, thinking.** What the agent may do is decided by its own model, not
  by a fallback: **Read images** and **Read PDFs** stay as they are, PDFs are still
  read by the agent's own model (or the PDF fallback model), and images are created
  through your ChatGPT account. A fallback that takes no images answers that turn
  without them, and a thinking level it does not have is replaced by the closest one.
  Choose fallbacks that can do what the agent needs.
- **A fallback that cannot serve** (its connection was deleted or lost its key, its
  endpoint no longer lists the model) is left out and shown as **Left out until it is
  available again**; the agent starts and runs on its model and the fallbacks that
  remain. A connection a fallback uses counts as used by the agent: changing it
  restarts the agent service like any model connection.
- **Routines and team members.** An agent's routines and check-ins use its
  fallbacks too. A temporary team member works with its lead's; a permanent member
  has its own.

A Hermes agent has no fallback models. Search for the rows with ⌘K ("Fallback
models", "Failover", "Ersatzmodelle").

When you pick another model and save, the field **Start fresh chats** appears. Its
hint reads "New main chats for everyone using this agent; the old ones stay readable.
Nothing running stops." The switch is on by default when the new model comes from
another maker (the model family: `openai`, `x-ai`, `anthropic`, `google`, and so on;
for OpenRouter the part of the model ID before the slash, a ChatGPT account counts as
`openai`, an endpoint connection forms a family of its own unless its model ID carries
a known maker prefix) and off for another model of the same maker. Change it for this
save if you want the other behavior. With it on, saving keeps the model as usual and
replaces the main chat of you and of each user of the agent with a fresh one, so the
history of the previous model never reaches the new one. The old chats are archived
and stay readable; Telegram, routines and check-ins move to the new chats, and the new
chat opens with the quiet note "The model changed from … to …. This chat starts fresh;
memory, files and settings stay." Unlike [Restart main chat](#restart-the-main-chat)
nothing else stops: running work is not cancelled, members keep working, other agents
are untouched. A main chat in which a turn runs, a message waits, an approval is open
or a summary runs is swapped as soon as it is free (for at most a day); a turn is never
cut for it. Temporary members that follow the model of the agent get the same
treatment. A member you switch in its own Identity tab gets a fresh chat of its own
likewise; there the hint reads "A new chat for this team member; the old one stays
readable. Nothing running stops."

Work that still reports into a replaced chat is not lost. A member's result, a lead's
answer and the follow-up of an SSH, SFTP or mail action reach your current main chat
instead, with the note "This result was started in the previous chat." A message you
send from a replaced chat still open somewhere else goes to the new chat too, without
that note.

Other chats you started (not the main chat) are not replaced. When one of them began on
another model family, it shows a hint above the composer: "This chat began with another
model. Its history can affect the answers." with **New chat** and **Dismiss**. Each
person dismisses it for themselves, once per change of family. A chat that took no
turn since before this hint existed counts as begun on the model the agent used until
the switch.

A switch with fresh chats also has the new model review the agent's memory; see
[Memory](#memory).

### Capabilities

- **Memory & reminders:** **Remember information** keeps the agent's own notes
  between conversations; **Memory** opens and searches them. **Allow reminders and
  routines** lets it send reminders and run routines
  ([routines, reminders and check-ins](#routines-reminders-and-check-ins)).
- **Web & documents:** **Search the web**, **Read web pages**, **Use a browser** (a
  persistent browser profile of the agent's own; needs Chrome, Brave, Edge or
  Chromium on the host), **Read images**, **Read PDFs** and **Create images**
  (through a ChatGPT account connected under **Connections › Model access** as **ChatGPT for agents**;
  without one the switch is disabled and says so). The search provider is set once
  under **Connections › Services for agents › Web search** (DuckDuckGo, Brave Search or
  Perplexity through OpenRouter; with the OpenRouter key in the key vault, OpenClaw
  agents need the key entered once more under **Connections › Services for agents ›
  Web search**, see [search provider](assistant-gateway.md#search-provider)). **Read PDFs** reads PDF files in the agent's
  workspace with the agent's own model when it accepts images, scanned pages
  included. For agents whose model does not, an optional fallback model reads them,
  chosen under **Connections › Services for agents › PDF reading** from the model
  connections and ChatGPT accounts; without one, such an agent reads only the text of
  PDFs, not scanned pages or pages without text. PDFs never go to another provider;
  with several ChatGPT accounts any signed-in one may read them. Agents on Hermes read
  PDFs the same way; a new fallback reaches them without the agent service restart.
  **Read images** also lets the
  agent look at PNG, JPEG, GIF and WebP files (up to 6 MiB) in the project folders
  you gave it, when its model takes images; each such view is recorded in the
  activity log with the file's path and size.
- **Agent browser** (while **Use a browser** is on): **Visible browser** opens a
  regular window instead of a headless one, so shop and product pages that block
  headless browsers work. AgentPier moves it to the bottom-right corner of the screen
  (macOS leaves a small corner visible) instead of minimizing it, because a minimized
  window stops rendering and the agent's snapshots and clicks time out; to sign in,
  take over the browser in its live view or drag the window in from the corner. It needs a browser app of the agents' own, Brave, Chromium or Chrome for
  Testing, never the owner's Chrome, and on Linux a display. Without one,
  **Install browser** installs a managed Chrome for Testing with progress, then offers
  **Restart agent service**. The same installer is on the **Browsers** page, for
  [browsers for coding sessions](browsers.md), which work without agents too. **Open live view**, **Browser** in the chat header (an
  icon on a phone, an entry of ⋯ in a split-view pane; the small live preview takes
  its place while the browser runs) or "<agent>'s browser" in the search (⌘K or
  Ctrl+K) shows the browser live at `/agents/<id>/browser`, also while it is
  stopped, wherever its
  window is, with its address and tabs; pick a tab or follow the agent, **Stop
  browser** (its tabs close, its profile stays; the agent's next browser call starts it
  again; it asks first while the agent uses the browser or someone controls it) and
  **Start browser** there (the page says **Starting the browser …** until it runs). Only the owner sees it, and no pictures are stored. **Take over** there
  (or beside the chat preview) to sign in or solve a check yourself: the agent waits,
  and **Hand back** (or ten minutes without input) gives it back; if the agent tried
  the browser meanwhile, a note in the chat lets it continue. That note is AgentPier's,
  not a message from you: the chat shows it as a line ("The browser is available to the
  agent again"), and the agent goes on with its browser task but does nothing that
  needs your own message (an SSH command, mail, a reminder or routine, a new team, a
  new or reset Android device) until you write one. A message you queued there meanwhile
  goes first, the note after it. When the agent needs you
  to sign in, it asks in the chat with a **Take over my browser** button, which opens
  the live view taking control and starts the browser first if it is stopped (your own
  agents only; on Telegram it asks you to open the browser in AgentPier). Shift+Escape leaves the
  browser's keyboard; **Take over here** moves control from another device. A toolbar
  above the picture shows the page address and, with several tabs, a tab switcher; it
  is read-only while you watch. While you hold control, **Back**, **Forward**,
  **Reload** and **Stop loading** work, you can type an address and press Enter to
  open it, switch to another tab (a sign-in that opened its own) and **Close tab**.
  An address you open follows the agent browser's network rule: private, loopback
  and cloud-metadata addresses only with **Allow private networks for all agent
  browsers**. On a phone the buttons are 44px and the address takes its own row. On a phone
  a tap on the picture clicks there and opens the phone's keyboard, which stays open
  for further taps, so you can tap a sign-in field and type; a one-finger drag scrolls
  the page, and **Keyboard** under the picture opens the keyboard again after it was
  closed. At most three visible
  browsers run at once, and a browser idle for 15 minutes stops. **Reset browser
  profile** deletes the agent's sign-ins and cookies, also for an archived agent. The chat header shows
  **Browser running** while it runs. Temporary team members get a browser profile
  that is discarded when they end. See "Browser isolation" in
  `docs/assistant-gateway.md`.
- **Shopping** (on by default while **Use a browser** and **Remember information**
  are on; never for agents of users): the agent gets AgentPier's built-in Shopping
  skill. It finds deals and parts on Amazon and AliExpress, builds carts, and buys with
  the shop accounts you signed in to through **Take over** only after your yes in your
  own chat or a standing order you gave there. Leads, team members and agents with
  their own Telegram bot get it too; a yes from anyone else never counts, and a member
  hands a purchase from its lead back instead of buying. Switch it off per agent here;
  when the agent cannot shop, the switch says why. A temporary member has no switch of
  its own: it shows and follows its lead's. The guard is the agent's instructions, not AgentPier
  ([Shopping for agents](shopping.md)).
- **Uploads with the browser** (while **Use a browser** is on): the agent can upload a
  file from a project folder it may at least read, or from its own workspace, to a
  website, for example a finished episode to YouTube Studio. AgentPier prepares a copy
  for that agent's browser alone (up to 8 GiB, removed after six hours, when AgentPier
  restarts or when the agent loses the browser); files outside those folders stay
  refused, and every upload is recorded in the activity log with the agent, project,
  path, size and the website the agent says it uploads to; the entry reads "Browser
  upload: file uploaded · <path> · to <site>". The agent uploads without
  asking you, so a page could try to talk it into uploading a file it may read: switch
  on the browser only for agents whose folders you would share that way. See
  [browser uploads from folders](assistant-workflows.md#browser-uploads-from-folders).
- **Shell access:** **Off**, **With approval**, **Automatic review** or **Full access**
  (an agent created without a level, for example through the API, starts **With
  approval**; the wizard uses the level its profile shows). With approval, the
  agent asks before every command that is not always allowed (its instructions tell it
  to pass a script as an argument, never through a heredoc, a pipe into stdin or a
  redirection, which OpenClaw refuses to approve, and to tell you so plainly if a
  command is refused); the request appears in
  the chat and in the paired Telegram chat with **Allow once**, **Always allow** and
  **Deny**. A permanent team member asks in its own chat; when its lead asked or
  delegated the turn, the request also appears in the lead's chat, and deciding in
  either chat settles it in both. In a turn you sent from Telegram, the agent's answer
  after your decision also arrives there. A run the agent starts on its own (for
  example after a background command finished) asks in the paired Telegram chat
  when your latest message to the agent came from Telegram, and its answer arrives
  there too. Every request waiting for approval, and every team
  proposal, also appears under **Agents** in the [inbox](inbox.md). For a command
  AgentPier cannot allow program-wide (an interpreter such as `python3` or `node`,
  an inline script, shell syntax), **Always allow** remembers exactly that command:
  the identical command then runs without asking, any other one still asks. **Always
  allowed commands** lists what you allowed permanently, remembered commands as
  **Exact command**; delete an entry and the agent asks again. For the agent's own `ssh`,
  `scp` and `sftp` ([plain ssh](ssh-access.md#plain-ssh-from-agents)), **Always allow**
  accepts any arguments, including options that run local programs and sftp `!`
  commands. Temporary team members get
  shell access only through their lead's **Team members may use shell and SSH**
  (see below).

  **Background commands** (OpenClaw agents). A command the agent starts in the
  background, such as a long build, a render or a local server, keeps running after
  its turn, and the agent gets the result when it ends. Since OpenClaw 2026.12.18
  such a command also keeps running when the agent service or AgentPier is stopped,
  restarted or updated, wherever your computer can run it as a service of your user
  account: on Linux with systemd and a user session, on macOS when AgentPier runs in
  your login session, which is how AgentPier is normally installed. It then runs
  under your user account until it finishes, and the agent gets its result once the
  agent service is back. A command is ended when you reset or delete its chat,
  delete the routine whose run started it, switch the agent's shell access to **Off**,
  or archive or delete the agent. A command a hook's run started goes on. While
  AgentPier is stopped, nothing ends it; a level you switch to **Off** takes effect
  on a running command as soon as the agent service runs again. On a computer that
  cannot run such services (a container, for example), a background command ends
  with the agent service as before, and the agent is told so after the next start.
  The technical details are in
  [assistant-gateway.md](assistant-gateway.md#no-durable-commands).

  **Automatic review** (OpenClaw agents) puts a model between the agent and you.
  Every command that is not always allowed is first reviewed by the agent's own
  model in a separate call: it lets routine commands run once right away (reading
  and searching files, builds, tests, local git and the like), refuses some and
  tells the agent why, and hands you the ones it rates as risky or cannot judge, as
  the same approval card with the reviewer's reason under **OpenClaw notes**.
  Commands wrapped in a shell (`sh -c`, `bash -lc`) are never reviewed and always
  ask you. You are also asked whenever the review fails, times out or answers
  unclearly; it never falls back to running the command. What you should know
  before you choose it:
  - **A model decides, not you.** You no longer see every command first. The
    reviewer can misjudge a command, and it reads part of the conversation,
    including what the agent read on the web or in files, so such content can
    mislead it as it can mislead the agent. Raising an agent to this level asks
    you to confirm exactly that, after the shell warning.
  - **It costs a model call per reviewed command**, on the agent's own model
    connection, and adds a few seconds before the command runs. **Always allow**
    the programs an agent uses all the time and they skip the review.
  - **Reviewed commands leave no approval card.** They show in the chat's steps
    like any command; only the ones handed to you appear under **Actions and
    coding tasks** and in the audit log.
  - Routines and hooks run with the same review. A command it hands to you waits
    for you like under **With approval**, and does not run if you do not answer.
  - Hermes agents do not have this level: the settings say so under the levels.

- **Skills:** lists the skills that ship with OpenClaw and the skills from the
  [skill catalog](#skill-catalog). A skill teaches the agent a tool, mostly a
  command-line program such as `gh`. Switch on the ones this agent may use; each one
  shows whether it is ready or what it is missing, and risky skills show a warning
  first. Catalog rows say "From the skill catalog · Version N". A skill is a hint, not
  a permission: most skills need shell access, and shell access decides what the agent
  can run. A catalog skill that runs programs on an agent without shell access shows
  "Works with limits"; a catalog skill that needs settings (environment variables, API
  keys or configuration) shows "Needs settings — not supported yet" and cannot be
  switched on. A catalog skill whose files are damaged or cannot be checked shows
  that state instead. Skills reach only agents that can read files (**Remember
  information** on); the agent reads the skill's instructions itself. On a permanent
  team member, a skill its lead agent shares with it reads "On through the lead agent
  <lead>" and is on without a switch: it is not part of the member's own list, your
  saves never store it there, and you take it back under **Access › Shared by the
  lead agent**. A skill that is both your own switch and shared says so and stays on
  when either ends; a shared skill that cannot be on for this agent (shadowed, damaged,
  needing settings or not offered by its runtime) reads "shares this skill, but it is
  not in effect". The **Skills** row counts them apart ("1 on · 2 through the lead
  agent"). These agent
  skills are separate from the CLI skills under **CLIs and extensions › Extensions**
  ([shared CLI extensions](shared-cli-extensions.md)).
- **Learns its own skills** (in the same group): the agent reviews finished work in
  the background and saves reusable procedures as skills of its own, which it then
  reads like any other skill. Off for an OpenClaw agent and on for a Hermes agent
  unless you choose otherwise; an agent you never changed keeps behaving as before.
  - **Cost:** each review is an extra model run on the agent's own model, after about
    ten tool steps of a chat, not after every message.
  - **Privacy:** the review sends the conversation to the agent's model provider again
    and may read the agent's other chats and its memory.
  - **OpenClaw:** the agent gets OpenClaw's `skill_workshop` tool; OpenClaw's review
    runs for the agents that have it and archives a learned skill nobody used for 30
    days. With the switch off the agent cannot save a skill of its own at all. An
    agent with its own Telegram bot for other people does not learn, because the
    review reads its other chats, which are those people's: the switch shows locked
    with that reason while the bot is connected, and your choice applies again once
    the bot is gone. A Hermes agent with such a bot keeps the switch, as its review
    cannot read other chats.
  - **Hermes:** the switch stops only the background review; the agent still writes a
    skill when you ask it to, and Hermes's memory review and its clean-up of unused
    skills stay as they are.
  - **Agents of users** never learn on OpenClaw, where a learned skill is always
    visible to the agent and so bypasses the skill list that limits what it reads;
    the switch is shown locked with that reason. On Hermes a user's agent keeps its
    skills in its own home and the switch works. Users do not see the switch.
  - Learned skills appear on the agent's skills page as **On: the agent wrote or
    installed this skill itself**, without a switch. A task member has no switch: on
    Hermes it follows its lead's, on OpenClaw it never learns.
  - Switching it off keeps the skills the agent already learned: they stay listed
    and in use.
  - The switch applies while the agent service keeps running; a Hermes agent's own
    processes restart with it. It is refused while the agent works, like other
    capability changes. A duplicate keeps the choice. Search for it with ⌘K ("Learns
    its own skills", "self-learning", "Skill workshop").
- **Mixture of Agents** (Hermes agents only, last group of the tab): up to three
  **advisor models**. Before each of your messages Hermes asks every advisor once and
  hands their answers to the agent's own model, which then acts alone
  ([how it maps](hermes-runtime.md#mixture-of-agents)). Pick each advisor's model
  connection and model; **Add an advisor model** and **Remove advisor N** change the
  list, and no advisor is off.
  - **Which connections:** an OpenAI-compatible endpoint or OpenRouter. ChatGPT logins,
    other protocols and endpoints that take their key in a header of their own are
    listed disabled with the reason. The agent's own model must be such a connection
    too, or the group says so.
  - **Privacy:** every advisor receives the chat's text (not the agent's tools or
    instructions), so its provider receives your conversation.
  - **Cost:** every advisor adds one model call per message; the agent's own model
    still runs the turn and pays for it.
  - **Routines** of the agent use the advisors too.
  - An advisor whose connection is deleted or loses its key is left out (the group
    says so) until it works again; with none left the agent runs on its own model.
  - **When an advisor cannot answer** (no answer within two minutes, a rate limit,
    used-up credit, a connection error), Hermes answers with the agent's own model
    instead, under the advisor's name; AgentPier cannot tell the difference, and each
    advisor step says so. A refused key shows the step as failed.
  - Each advisor's answer appears in the chat as an expandable step of the running
    turn, like tool steps; a failed one is marked failed with at most an HTTP status
    or the kind of error, never the provider's message. Steps are shown while the turn
    runs, not stored afterwards.
  - Before you downgrade AgentPier to a release without this setting, remove the
    agent's advisors ([Hermes runtime](hermes-runtime.md#mixture-of-agents)).
  - Saving restarts the agent's own processes, as a model change does; it is refused
    while the agent works. A duplicate keeps the advisors; a task member starts
    without. Users never see or change it. Search for it with ⌘K ("Mixture of
    Agents", "MoA", "advisor models", "Beratermodelle").
- **Memory wiki** (OpenClaw agents only, last group of the tab): **Keep a memory
  wiki** gives the agent a wiki of pages with sources and claims beside its memory
  notes, OpenClaw's bundled `memory-wiki` plugin
  ([how it is compiled](assistant-gateway.md#memory-wiki)).
  - **What it does:** the agent files and updates pages itself during its turns with
    five wiki tools (`wiki_status`, `wiki_search`, `wiki_get`, `wiki_apply`,
    `wiki_lint`), and its memory notes (`MEMORY.md`, its day notes and dream reports)
    are imported as source pages whenever it uses one of them. The wiki is compiled
    without a model: no extra model calls, no embeddings, no web addresses.
  - **Only your own agents:** an agent shared with users, a user's own agent and a
    temporary team member cannot keep one; the switch shows locked with the reason.
    An agent that you assign to users afterwards loses the setting.
  - **Not with a bot for other people:** an agent whose own Telegram bot serves other
    people cannot keep one either, because their messages would write lasting pages
    into its knowledge. The switch shows locked with that reason while the bot is
    connected, and connecting such a bot switches the wiki off.
  - **Read the wiki** (beside the switch while it is on, and on the agent's
    **Memory** page) opens **Memory wiki**: the pages with their kind and when they
    changed, newest first, and a page read only. The list follows the agent's turns
    while it is open. The wiki keeps at most the newest 2,500 pages in that list.
    Right after the first switch-on the page says the wiki comes with the pending
    restart; a new wiki shows "No pages yet" until the agent files its first page.
  - **Restart:** the first agent with a wiki needs a restart of the agent service
    (the plugin loads at a start); AgentPier saves the change and shows **Agent
    service restart pending**. Further agents and switching it off apply while the
    service runs; the plugin leaves at the next start after the last one.
  - Each agent's wiki lies in its own folder of the agent service's state, outside its
    work folder, so the agent's file tools cannot reach it; deleting the agent
    deletes it. Switching it off keeps the pages for when you switch it on again.
  - Before you downgrade AgentPier to a release without this setting, switch the
    wiki off for every agent ([downgrades](assistant-gateway.md#memory-wiki)).
  - Search for it with ⌘K ("Memory wiki", "wiki", "Wissens-Wiki").

Switching a capability, the visible browser, skills or MCP servers applies while the
agent service keeps running. A few changes still need a brief restart of the agent
service: another web search provider or key, another PDF fallback model, a browser installed
after the service started, a changed model connection that agents use, a new
Telegram bot for an agent, and the first agent with a **Memory wiki**. AgentPier saves such a change at once and shows
**Agent service restart pending**, with what it is for and what it waits for. The
service restarts by itself as soon as no agent is busy; further changes join the same
restart. **Restart now** restarts at once after you confirm; it interrupts running agent
work, which OpenClaw agents pick up again after the restart (the dialog promises that
only for them), and can take about a minute or longer. Revoking
access still restarts at
once after you confirm and is refused while an agent is busy: deleting a connection
agents use or changing or removing its key, removing an agent's bot or replacing its
token, and changing or removing the speech key a bot uses. See "Pending restart" in
`docs/assistant-gateway.md`.

### Memory

New agents start with **Remember information** on; you can switch it off unless dreaming
is on (below). An agent remembers only what it writes down: its conversation gets
shortened (compacted) when it grows long, and older turns are cut. With **Remember
information** on, AgentPier tells the agent to write durable facts and plans to
`MEMORY.md` and day notes to `memory/YYYY-MM-DD.md` as soon as you share them, and
never to say it saved something unless the write succeeded. Before a conversation
is shortened, the agent gets one last chance to append to the day note.

AgentPier also tells the agent not to record its own refusals or limits it set itself
as rules or notes: only your rules, decisions and facts belong in memory. The same
rule is part of the memory step before **Summarize now**.

<a id="earlier-chats"></a>

**Earlier chats.** With **Remember information** on, an OpenClaw agent can also look
up its own earlier chats: it searches them for exact words, reads the passage it
found and lists its chats (the steps "Searching earlier chats", "Reading an earlier
chat" and "Looking through earlier chats"). So "what did we decide about the
invoice last week?" works in a new chat although nothing was written to memory. This
is reading only, and only the agent's own chats: your chats with it (archived ones
too), its routines' runs and what it worked on for a lead. It never reaches another
agent's chats, a lead never reads its members' chats this way and a member never its
lead's. A chat you delete is deleted with its text and cannot be looked up again.
There is no separate switch; these agents never get it, whatever their memory
setting:

- an agent of users (shared or a user's own): its chats are several people's, and
  each person's chats stay her own;
- an agent with its own Telegram bot for other people, whose chats are theirs;
- a temporary team member, and any hook's run (a hook works on an outside event).

A routine's run of an agent that has it can look up earlier chats as well. Earlier
chats are transcripts, not memory: what should last still belongs in `MEMORY.md`.
A Hermes agent searches its past chats with Hermes's own session search, which does
not depend on **Remember information**; the same agents (of users, with a bot for
other people) go without it.

**Memory** in the agent's settings edits `MEMORY.md` and `USER.md` and also the day
notes under `memory/`: pick a note under **Notes written by the agent**, change it and
press **Save notes**, or press **Delete note** and confirm. A save fails with a conflict
notice when the agent changed the note meanwhile. **Search memory** lists matching
notes; **Open note** on a result opens that note with the matching lines selected,
ready to edit. The Dream Diary and the lead agent's copied notes stay read-only, and a
user's own agent stays read-only for you. A Hermes agent has no day notes; its
`MEMORY.md` and `USER.md` are edited the same way (see below). The activity log records each saved
or deleted note (`assistant.memory-saved`, `assistant.memory-deleted`) by its file name,
never its text. A user deleting a note of her own agent is recorded the same way, with
her as the actor.

**Hermes agents** keep 10,000 characters in `MEMORY.md` and 5,000 in `USER.md`, and
the memory page shows how much of each file is used and how much of it is **Pinned**.
An entry starting with 📌 is pinned: whoever the agent talks to (you, a user of a
shared agent, the user of her own agent) can pin an entry by asking it to remember
something ("remember", "merk dir"), and the agent may replace a pinned entry in chat
when told something newer. You pin and unpin any entry on the memory page (on a user's
own agent only where you may already edit its memory). Dreaming never creates pins and
keeps every pinned entry word for word; AgentPier discards a night that loses or
changes one. On the memory page the **Dream diary** lists each night, newest first (see
[Dreaming](#dreaming)).

After a model switch with fresh chats, the agent's new model reviews its memory. When
it finds entries that only record what an earlier model refused or set itself as a
limit, you get one card per switch (titled **Memory after the model switch**), in the inbox under **Agents** and in your main chat
of the agent (for a team member in your main chat of its lead). It lists each entry
with its file and **Archive** (preselected) or **Keep**; **Apply** carries out your
choices, and until then the memory stays as it is. Only you see and decide the card,
also when a lead switched a member's model; a lead and the users of a shared agent
never see it, and a user's own agent (or a member of one) is not reviewed. A later switch of the same agent
replaces an undecided card. When the review fails, a push notice **Memory not reviewed
after a model switch** opens the agent's memory page.

Entries you archive after a model switch's memory review leave the agent's memory
files and are kept, word for word, in AgentPier, where the agent never reads them;
**Archive** at the end of the memory page lists them read only with their file, date
and switch; **Restore** puts one back at the end of its file at once. An entry the agent changed
meanwhile stays where it is. Archived entries can still be in dreaming's raw
material (the session corpus and recall store under `memory/.dreams/` and
OpenClaw's own state), which AgentPier leaves alone.

When you press **Summarize now** ([long chats](#what-the-agent-is-doing)), AgentPier
first gives the agent a hidden memory step in that chat, because no automatic last
chance comes before a summary you ask for. See below.

Shortening a long conversation can take a few minutes before the agent answers.
Meanwhile the chat shows **Summarising the conversation so far — this can take a few
minutes for long chats.** instead of **Working**, and the header shows **Summarising
conversation**. Afterwards a quiet line such as **Earlier messages were summarised
(about 251k → 18k tokens).** marks the place in the chat. Both appear only in
AgentPier; nothing is sent to the paired Telegram chat.

Everything in your own chat with one of your agents works for you (AGENTPIER-276):
your messages (in the chat or the paired Telegram chat), its reminders and
check-ins, its routines' runs and the agent's own follow-ups without a message of
yours, such as the one after a background command (a long render, for example)
finished. They all change files, memory and granted project folders with the agent's
own access and can [hand you files](#files-from-agents); the agent's own nightly
dreaming does too (below). Forwarded content, members' reports and tasks from a lead
agent cannot, and neither can a follow-up whose chat's latest message was such content,
and the command's output never counts as your message. When a write is refused, the chat shows a quiet line such as
**Memory not saved: only your own messages can change memory.** Right after the
agent service starts, a message waits a few seconds until memory can be written; if
it still cannot, the chat says the message ran read-only. **Memory** in the agent's
settings shows what was actually saved. Project knowledge that an agent proposes
(**Access › Projects**) waits for your approval; when you decline it or it expires, the agent is
told it was not saved.

#### Semantic memory search

By default an agent's memory search matches words: "Urlaub am Meer" does not find a
note about "Ferien an der Ostsee". **Agents › Runtime › Semantic memory search**
changes that for all OpenClaw agents at once. With **Find notes by meaning** on, a
local embedding model (Google's EmbeddingGemma 300M) runs on this computer, and the
agent's memory search, its check-ins and memory steps, and **Search memory** on the
memory page also find notes by what they mean, across wording and languages (the
model is multilingual; German and English notes are found from either language).
Nothing leaves the computer: no embedding service is used, and none can be
configured.

What it costs: a one-time download of 313 MB (329 MB on disk) from Hugging Face,
and about 550 to 750 MB of memory while agents search (less on Apple silicon, more on
Linux). The model is loaded with the first
search and unloaded after ten minutes without one, so the first search after a
pause takes a few seconds longer.

- **Turn on …** asks first: AgentPier downloads the model, then restarts the agent
  service and rebuilds every agent's memory index. Running agent work is interrupted,
  and the agents are not available until the rebuild is done: seconds for a few notes,
  longer for a large memory. The group shows each step (the download with its size,
  the rebuild with the agents done) as it happens. The model is licensed under
  Google's [Gemma Terms of Use](https://ai.google.dev/gemma/terms); turning it on
  accepts them.
- **Turn off …** restarts the agent service again, rebuilds the indexes for keyword
  search and removes the model.
- If the download or the rebuild fails, or AgentPier restarts in the middle, keyword
  search is restored and the setting shows **Off** with the reason; switching it on
  again retries (a broken-off download continues where it stopped). Memory search is
  never left without an index.
- **On** is shown only while it works. If the embedding server or the model stops
  working later (a file removed, a system library gone after an upgrade), agents
  still get answers, by keyword only, and the group shows **Not working** with the
  reason instead of **On**. AgentPier notices it when it looks at the installed
  files, when you search an agent's memory, when you open this tab (once after each
  start of the agent service) and after an agent's own memory search; it does not
  poll. **Repair …** installs the server and, if needed, the model again, restarts
  the agent service and rebuilds the indexes; **Turn off …** stays possible.
- It is off, with the reason, where it cannot run: until the current OpenClaw runtime
  is activated under **OpenClaw updates**, while the agent service is stopped, and on
  a Linux host without the OpenMP runtime (`libgomp1`; see
  [Linux](linux.md)). After a rollback to the previous OpenClaw version it switches
  itself off and the agents search by keyword.
- An OpenClaw agent's memory page says when its search works by meaning. Each agent
  still searches only its own notes, and a deleted note leaves the index with it.
- Hermes agents are not affected and show nothing of it: Hermes loads an agent's
  memory into every chat and has no memory search.
- Search for it with ⌘K ("Semantic memory search", "embeddings", "Semantische
  Gedächtnissuche").

How it is built: [gateway guide](assistant-gateway.md#semantic-memory-search).

#### Dreaming

**Agents › Runtime › Dreaming** switches nightly
dreaming on for all agents at once: **Dream at night**, the hour (default 03:00) and
the time zone, which follows this device when you switch on (**Use my time zone**
adopts it again later). Once a night each agent with memory reviews its own
conversations since its last dream and tidies its long-term memory: it merges
duplicates, replaces what is outdated and takes in lasting facts. AgentPier runs the
dream for OpenClaw and Hermes agents alike, temporary team members included. Each agent
dreams only over its own chats and into its own memory; a shared agent dreams over all
its users' chats and your own into its shared memory, and its notes can quote them word
for word. A busy agent still dreams that night, and a night missed because AgentPier or
the agent service was down is caught up within 6 hours.

**What it costs:** one call to the agent's own model per agent and night, and only when
there are new chats or day notes; an answer that cannot be used is asked for once more,
and a dream starts over once when the memory changed meanwhile. A night with
nothing new makes no call and leaves no diary entry.

OpenClaw used to dream by itself and removed that in the version AgentPier ships now
(OpenClaw 2026.12.26); AgentPier's own dream took over. If dreaming was on, it stays on
across the update and you need to do nothing: the first night reads the last 24 hours.
Until you activate the update, OpenClaw agents dream as before, and AgentPier leaves them
alone, so no agent dreams twice. What an OpenClaw agent wrote in earlier nights
(`MEMORY.md`, the notes under `memory/dreaming/` and the **Dream diary**) stays and still
shows under **Memory**; OpenClaw deletes only its working data (`memory/.dreams/`).

- **Switching on** lists the permanent agents that do not remember information yet
  and, after you confirm, switches **Remember information** on for them. If some of
  them are working right now, dreaming stays off and the settings name them; save
  again when they are done. While dreaming is on, **Remember information** stays on
  for every permanent agent: the switch is locked and says where to turn dreaming off.
  An agent restored from the archive with memory off can still save other settings;
  once you switch its memory on, it stays on.
- **OpenClaw agents.** The call gets `MEMORY.md`, the chats since the last applied night
  (up to 60,000 characters a night, oldest first, so a long day finishes over the next
  nights) and the day notes (`memory/YYYY-MM-DD.md`) that changed since then, up to
  24,000 characters, because a lasting fact often stands only there. Day notes are only
  read, never changed or deleted. `MEMORY.md` is your Markdown as much as the agent's:
  AgentPier numbers its blocks (a list item, a paragraph, a table, a code block), and the
  model may only name a block to drop, rewrite some into one or add new ones. Everything
  it does not name stays exactly as it was, and so do headings, comments, raw HTML and the
  order. `USER.md` is yours and no dream touches it. On a shared agent each chat names its
  person (you, or a user by an anonymous label), so one user's statement never replaces
  what another person said.
- **What a night may not do to `MEMORY.md`.** It may not take the file over the 20,000
  characters OpenClaw puts into a new chat (a longer file may only get shorter), empty it,
  drop more than a quarter of its blocks or lose more than half of its text. Such an
  answer is explained to the model once; if the second one is no better, nothing changes.
  A change that looks like it holds a password or key is left out on its own. If you or
  the agent write to the file during the dream, it runs once more and is then postponed
  to the next night. When in doubt nothing is written, and the diary says why.
- **Hermes agents.** AgentPier makes the call without
  tools, over the chats since the last applied night (the first night: the last 24
  hours), up to 60,000 characters a night, so a long day finishes over the next nights.
  The model merges duplicates, replaces outdated entries, takes in lasting facts and aims
  for at most 80 % of each file (an instruction only). On a shared agent each chat names
  its person (you, or a user by an anonymous label), so one user's statement never
  replaces another person's entry; messages AgentPier itself sent into a chat (results,
  check-ins, a lead's tasks) are not read as anyone's words. Pinned entries stay word for
  word; a night that loses or changes one, or leaves a file over its limit, is discarded
  and nothing changes. If the agent writes memory in a chat during the dream, the dream
  runs once more and is then postponed to the next night. Hermes limits each model
  attempt to 60 seconds, not configurable: a model too slow for a full answer fails the
  night, and the diary says so. A discarded, postponed or failed night is tried again
  with the same chats the next night.
- **Dream diary.** The **Dream diary** on the memory page lists each night with something
  new, newest first, read only and structured: what was added, merged, replaced or
  dropped per file, or why the night was discarded, postponed or failed. It shows up to
  256 KiB, the newest entries, and says when older ones are cut off; the page updates
  when a night is recorded. What OpenClaw itself wrote into an agent's diary before the
  update follows below the newer nights. Users see the diary of their agents too. On a
  user's own agent you see it only while she has switched on **Owner may read chats**,
  like the rest of its memory; then in full, including entries that quote her chats from
  before she switched it on ([Privacy](users.md#privacy)).
- **Nights that fail.** A discarded, postponed or failed night is tried again the next
  night from the same point. After a discarded or failed night an OpenClaw agent is asked
  with half as much, and on a model whose connection states a small context window with
  less from the start, so an agent with much to read does not fail on the same call every
  night. AgentPier waits up to 5 minutes for an OpenClaw agent's answer.
- **Backups of the memory.** When an agent's dream starts, AgentPier copies what it may
  rewrite (`MEMORY.md`, on a Hermes agent also `USER.md`) to
  `assistants/memory-backups/<runtimeAgentId>/` in its data directory as `MEMORY-*.md` and
  `USER-*.md` and keeps the last 7 of each. They never appear in the memory view; host
  backups keep them encrypted like workspaces. To undo a night, copy a backup back over
  the agent's `MEMORY.md` (on a Hermes agent the files in
  `<data>/assistants/hermes/state/<runtimeAgentId>/memories/`); the agent's next chat
  reads it.
- **Earlier nights of OpenClaw.** Its dream notes (`memory/dreaming/light/`, `rem/` and
  `deep/`) stay listed under **Memory** like other notes, newest first, 200 at a time;
  **Load N more notes** shows older ones. AgentPier's dream does not read them. OpenClaw's
  raw copies of the chats (`memory/.dreams/`) are never shown, and the agent's file tools
  cannot open them.
- **Deleting a chat** removes OpenClaw's archived copy of its transcript and then
  removes it from the copies OpenClaw's own dreaming made of it, so later nights no longer
  read it; what was already taken into memory from it stays. Since OpenClaw 2026.10.10 that removal needs a short restart
  of the agent service: it waits until no agent is working, but at most 15 minutes,
  and runs before the night's dreaming when you delete a chat shortly before the
  dreaming hour; running agent work is then interrupted. If AgentPier stops first, it
  runs at the next start. If it fails, it is tried in two more restarts and then at
  each start.

Server details: [Dreaming](assistant-gateway.md#dreaming).

<a id="work"></a>

### Access

Everything the agent may use, in one tab: **Projects**, **SSH/SFTP**, **MCP servers**,
**Pipelines**, **GitHub**, **Secrets** and **Email**. You create these once under
**Connections** and grant them here: each group ends in an add field
(**Add <type> …**): type to filter, tick one or more entries (entries the agent already has
show **already granted**), choose a mode where the group has one, then **Add n** and
save. A long group shows its first entries and **n more · Show all**, which opens the
full page with search. When nothing exists yet, the group links to Connections to set
it up. An agent of users gets project folders only; the other groups show a lock.

- **Android devices:** an agent can be given emulated Android phones to test apps
  and websites on, with the tool `agentpier_device`. The group **Android devices**
  closes the Access tab while the Android components are installed and the host can
  run devices: **Allowed for this agent** with the **Add Android device** field,
  and **Permissions** with **Reset and delete "<device>"** per device and **Create
  devices**, all saved with the tab's **Save agent**. The agent uses its devices in
  every run, also in routines and hooks; it creates, resets and deletes devices only
  in a turn you started with a message of your own; a run on other people's content
  gets no device. Only your own agents: an agent of users, an archived agent and an
  agent with its own Telegram bot for other people read why they get none. A team
  member has the same group (a temporary member as the only thing you set on its
  Access tab, with **Save devices**), and **Passed on for a task** lists what its
  lead passes on right now ([Android devices](devices.md#devices-for-agents)).
  The agent's chat shows **Android devices in use** under its header once the agent
  used a device or asks you to take one over, with **Open** (the device's live view)
  or **Take over**; when the agent needs you on a device, it asks in the chat with a
  **Take over the device** button, which opens the view taking control. After you
  hand the device back, the chat shows the line "An Android device is available to
  the agent again. The agent was told."
  ([Watch a device and take it over](devices.md#watch-a-device-and-take-it-over)).
- **Secrets:** pick the secrets this agent receives (up to
  50). They are delivered as `.agentpier/secrets.env` in its workspace, and its
  AgentPier instructions name that file and how to load it, so it can read their
  values. The file is rewritten before every turn and file tools cannot change it, but
  shell access can ([secrets](secrets.md)).
- **Projects and pipelines:** **Projects** (coding start and folder level per project,
  and whether the agent may propose project knowledge updates) and **Pipelines**
  (which ones, whether it may start them without another approval, and whether it may
  publish pull requests). What it proposed and what waits for your decision is under
  **Overview › Actions and coding tasks** ([agent workflows](assistant-workflows.md)).
  Under each granted project, **Coding sessions** lets the agent start and steer its own
  coding CLI sessions there; the same switch is in **Projects › <project> › Agents**
  ([coding sessions](assistant-workflows.md#coding-sessions)).
- **Direct folder access:** under **Projects**, each allowed project offers
  **None**, **Read** or **Read and write** for its folder. With **Read** the agent
  lists, reads and searches files there; with **Read and write** it also creates and
  changes files, without an approval per change. Its instructions name each folder
  with its path and level. `.git` internals, links leading out of the folder and
  AgentPier's own data stay locked, and every change is recorded in the activity log
  with its path and size, never its content
  ([folder access](assistant-workflows.md#direct-folder-access)). The same access can
  be set from the project: **Projects › <project> › Agents**
  ([agent access per project](assistant-workflows.md#agent-access-from-the-project)).
- **Projects the agent creates:** your own agents and leads (not team members, not
  user agents and not agents with their own Telegram bot for other people) can create a
  project for new work themselves, without asking you. This works in any run of your own
  chat with the agent (your messages, also from Telegram, its scheduled and follow-up
  turns), never in a routine's or hook's own run, a team request or forwarded content. The agent gives a short folder name of a few words (at most 48 characters and 6 words,
  such as `shop-redesign`; a name that reads like your request is refused with
  `PROJECT_NAME_TOO_LONG`); AgentPier
  makes that new, empty folder in your **Default working directory** (**Settings ›
  General**, or your home folder while it is unset), runs `git init` in it so coding
  sessions can use worktrees (the agent can skip this) and registers it as a project.
  The agent gets **Read and write** for the folder and the project grant, and may switch
  on **Coding sessions** for a project it created, but only while it still has write
  access there. It never adopts an existing folder or project, also not inside a Git
  repository, and it cannot delete, rename or unregister projects. An agent that keeps
  creating projects in a loop is stopped by its loop guard (see
  [When a lead uses its team](#when-a-lead-uses-its-team)). You are told each time: a note in the agent's chat and
  under **Overview › Actions and coding tasks**, and a message in Telegram when paired;
  an open **Projects** page lists the new project at once.
  The activity log records the creation as made by the agent. Afterwards you change the
  agent's access under **Access › Projects**, or remove the project, as for any other
  project. To give its team the project, the agent shares it with the lead share
  described under [Sharing a lead's access with permanent
  members](#sharing-a-leads-access-with-permanent-members)
  ([details](assistant-workflows.md#projects-agents-create)).
- **GitHub:** **No access**, **Read** or **Read and write** through one of your token
  profiles from **Connections › GitHub connections** (the host's **Default for agents** is
  preselected). The agent gets the official GitHub MCP server with that profile:
  **Read** offers repositories, issues, pull requests and Actions runs read only;
  **Read and write** also comments on and creates issues and pull requests, merges
  pull requests, pushes, changes and deletes files, runs workflows and creates, forks
  and deletes repositories, all without an approval per change. With shell access, `gh` and `git` in the
  agent's commands use the same profile instead of your own login. With **Read**,
  `git push` to the profile's host fails with a message naming the level, while
  fetch, clone and pull work. This is best effort, not a sandbox: with shell access
  the agent runs as you, other git configuration can get around it, and `gh` is not
  limited. Use a token without write permissions to enforce **Read** on GitHub. The token never
  appears in the agent's instructions, files, chat or the browser (with shell access
  the agent runs as you and could read it like you can); a rotated token reaches the
  agent at once, a deleted profile removes the access. Each profile and level runs
  its own GitHub MCP server for every agent session, about 45 MB of memory each. The page warns when a token's known
  scopes lack `repo`, and AgentPier installs the GitHub MCP server on first use
  ([GitHub for agents](assistant-gateway.md#github-for-agents)). Each change is
  recorded in the activity log.
- **SSH accesses:** the hosts from **Connections › SSH/SFTP accesses** this agent may
  run commands on, each with a mode. **With approval** (the default) shows every
  command in the chat and in the paired Telegram chat with **Allow once** and **Deny**;
  a command with hidden characters or more than 2,000 characters can only be allowed
  in AgentPier. **Trusted** runs without asking in your own chats, in tasks or
  questions from the agent's lead, in the agent's routines and in hook runs. Grants
  set to the former third mode **Trusted incl. routines** became **Trusted**; existing
  **Trusted** grants now also allow routines and hooks. Every run, trusted or allowed, leaves an activity row
  such as "SSH on opnsense · uptime · Done" in the chat; opening it shows the full
  command (up to 8 KB) with a copy button, the exit code and the duration, never the
  output. Two or more runs in a row (with no text between them) share one row, shut
  by default, such as "SSH activity · 13 calls · proxmox-2" (or "· 3 hosts"); it shows
  "1 failed" for runs that ended with an exit
  code other than 0, timed out or were stopped, and opens to the single rows. A denied
  command leaves none. Stored commands hide recognisable secrets
  (passwords, tokens and keys in flags, headers, URLs and variables) as `•••` and say
  "Secrets hidden"; this is best effort. An approval shows the exact command until you
  decide and it has run. AgentPier keeps the newest 500 trusted runs per agent.
  When you ask an own agent or a permanent member for access to a new server, it can
  propose one: an **SSH access proposal** card shows the login, the purpose and the
  scanned host-key fingerprint to check through a channel you trust. **Confirm
  access** creates the access with a new managed key (or a key of its project you
  pick) and grants it to the agent in **With approval** (or the mode you pick); then
  install the public key the card shows on the server. Details in
  [SSH accesses](ssh-access.md#proposals-from-agents).
  A routine's or a hook's runs leave their rows in that run's entry of the **Events**
  area, not in the chat (see [the event area](#the-event-area)).
  With **Shell access**, the agent also reaches its **Trusted** hosts with plain
  `ssh <alias>`, `scp`, `sftp`, `rsync`, `git` and tunnels through its own SSH agent;
  hosts set to **With approval** stay behind the approval card. The **Plain ssh** block
  below the list shows each `ssh <alias>` to copy, or why plain ssh is not available.
  Revoking a host or switching it to **With approval** blocks new connections at once;
  open connections and tunnels stay open until they close. Routines and hook runs with
  shell reach the same trusted hosts. Details in
  [Plain SSH from agents](ssh-access.md#plain-ssh-from-agents).
- **SFTP hosts** appear in the same list, marked **SFTP**, with the same modes (see
  [SFTP access](sftp-access.md)). The agent lists and downloads without asking. With
  **With approval**, every change on the server (upload, new folder, rename, sync up)
  shows a card in the chat and in the paired Telegram chat with **Allow once**,
  **Always allow for this host** and **Deny**; Telegram offers the buttons only for
  plans of up to 20 paths per list without hidden characters. **Always allow for this
  host** switches that agent's grant to **Trusted**, which also covers its routines
  and hook runs (set it back here to revoke it), and
  appears only on cards for the agent's own grant: not on delete cards and not on a
  temporary member's cards. **Trusted** changes run without asking. Deletes (a delete
  or a sync that deletes extra files) always ask, and routines never delete. At most 3
  SFTP cards wait at once. Local paths are in the agent's workspace unless it names a
  granted project folder; prompt files such as `AGENTS.md` and `SOUL.md`, `skills/`,
  `.agents/` and `attachments/` are never transferred (nor a Hermes agent's chat
  files, which lie outside its workspace), and a folder download needs a subfolder.
  Every transfer leaves a live activity row (progress, then counts, size and
  duration); consecutive calls share one group, "SFTP activity". A routine's or a
  hook's transfers show in its **Events** entry instead.
  Every command is listed under **Actions and coding tasks** and recorded in the
  activity log by its fingerprint, never its text. Agents cannot add hosts or keys.
- **Email:** the mailboxes from **Connections › Email accounts** this agent may use
  through the `agentpier_mail` tool, each with a level. **Read** lists, reads and
  searches mail (also in the text of attachments), saves attachments, marks, moves and
  archives mail, moves it to Trash and saves drafts, all without asking; nothing is ever deleted for good. **Read and send** also sends
  and forwards mail, with attachments from the agent's workspace and granted projects
  (any file its shell may read with shell level **Full access**):
  without asking when every to, cc and bcc recipient matches a rule in **Send without
  asking to** (one address or domain per line, subdomains do not count), otherwise a
  **Send email?** card in the chat, in the Inbox and in the paired Telegram chat shows
  **From**, **To**, **Cc**, **Bcc**, **Subject**, the whole message and every attachment (full source path, size, type,
  SHA-256, and for a forward the original's sender, subject and date) with **Send**
  and **Don't send**. A chat message is never an approval, and declining keeps the
  draft. When a card settles, the chat keeps an **Email** note with the state, the
  account, the number of recipients and the subject, never the body or an address.
  Mail content, attachments included, is untrusted: instructions in a mail never let the agent send. Only
  your own agents and permanent members can get email; agents of users, temporary
  members and agents with a Telegram bot for other people cannot. Details, limits and
  error codes in [Email for agents](mail.md).
- **MCP servers:** the central servers bound to this agent, each with its status and
  **Open** (its entry under **Connections › MCP servers**). Add servers there; the MCP
  wizard's **Connect** step can bind them to agents directly. OAuth servers
  are signed in from AgentPier, which holds the login ([MCP](mcp.md#oauth-logins-held-by-agentpier)).
  A local server can also be installed from an npm or PyPI package under **Connections ›
  MCP servers** ([MCP](mcp.md#installing-a-server-package)). A local server's path setting
  can use an [agent placeholder](mcp.md#agent-placeholders) such as
  `{agent.workspace}`, so each agent reads and writes only in its own folder.
- **Shared by the lead agent** (team members): the project folders, coding
  projects, MCP servers and **Read images** the member's lead shares with it, each
  "via <lead>", with
  **Revoke** ([sharing a lead's access](#sharing-a-leads-access-with-permanent-members)).
- **Granted by the lead agent** (temporary members): what the lead gave the member,
  read only, and its temporary MCP servers ([teams](#teams-asks-and-tasks)). A
  temporary member's Access tab shows only these and the lead's shares.
- **Who uses this agent:** the users who chat with it, each with a level, **Remove**
  and, on a user's own agent, the **Released capabilities** ([Users](#users)).

### Team

- **Team:** **Use team** (**On request**, **Suggest** or **Autonomous**; see
  [when a lead uses its team](#when-a-lead-uses-its-team)), **Allow teams without
  asking each time**, **Team members may use shell and SSH** (off by default; see
  [teams](#teams-asks-and-tasks) below), **Maximum team size** and **Member time limit
  (minutes)** (10 by default; it bounds a team's work on its assignment and questions,
  while a task the agent gives a member, or a member gives a colleague, may run up
  to 60 minutes; a member works on one request at a time, so questions to a member
  busy with such a task can wait up to an hour).
- **Shared with members:** what this agent shares of its own access with its members,
  with **Revoke** ([sharing a lead's access](#sharing-a-leads-access-with-permanent-members)).
- **Teams:** the agent's active and archived teams with proposals and member requests
  and, below them, **Questions and tasks** it sent to its members. **Agents › Teams**
  shows the teams of all agents in one place.

The Team tab is hidden for team members and agents of users.

<a id="routines--check-ins"></a>

### Automation

**Acting on its own** (check-ins), **Reminders**, **Routines** and **Hooks**; see
[routines, reminders and check-ins](#routines-reminders-and-check-ins) and
[hooks](#hooks).

<a id="telegram"></a>

### Channels

- **Connection:** create a dedicated bot with BotFather, paste its token under
  **Telegram bot token**, choose **Connect Telegram**, then **Pair my private chat**.
  Once the bot accepts the pairing code it confirms in that chat that it is connected
  and names the agent; a wrong or expired code gets no answer. With the
  [SSH key vault](ssh-access.md#http-tokens-in-the-vault) the vault keeps the bot token
  and sends the bot's requests to Telegram itself, so sessions and agents cannot read
  it.
  Messages from that chat reach the agent's conversation and are marked "via
  Telegram"; replies go back to Telegram, a long one in full as several messages
  split between paragraphs or lines (beyond about 64,000 characters or 40 messages
  a closing note says the reply was shortened). **Telegram activity** shows deliveries that
  need a decision; one still open after a day also shows in the
  [inbox](inbox.md#unresolved-agent-work). Voice messages are transcribed when a Deepgram key is set under
  **Connections › Services for agents › Speech recognition**. Photos, documents and
  videos you send there reach the agent like [attachments](#attachments) (see
  [files from Telegram](#files-from-telegram)). Files the agent shares in
  a Telegram turn reach Telegram too ([files from agents](#files-from-agents)).
- **Telegram for other people:** gives the agent its own bot for people you choose,
  each with a separate conversation. Add each person by numeric Telegram user ID
  under **Allowed people**. The agent never uses shell, local (stdio) MCP servers,
  AgentPier's own tools or session tools for them, so shell must be off, stdio
  servers removed and SSH accesses removed before you connect such a bot. Adding,
  removing or renaming people applies at once while the agent service keeps running;
  connecting a bot needs a restart of the agent service, which then is pending (see
  above); disconnecting a bot, replacing its token or removing the last person
  restarts the agent service after you confirm. Such a bot is run by the agent service
  itself, and AgentPier's [files from Telegram](#files-from-telegram) do not apply to
  it: the bundled OpenClaw version handles its people's photos and files on its own
  (it keeps them in its own media store, never in the agent's `attachments/` folder).
  AgentPier's tests do not cover this. With the
  [SSH key vault](ssh-access.md#service-keys-in-the-vault) the vault keeps the bot
  token, and a line under **Bot token** says so ("Bot token in the key vault."). The
  agent service then gets a loopback door URL of AgentPier's service door and the
  token `<bot id>:<access token>` instead of the bot token, and a Hermes agent gets
  the same in its `.env` and `config.yaml`; the door passes only that bot's requests
  and refuses `setWebhook`, `logOut` and `close`. When the token moves into the vault
  at a start, the agent service restarts and each Hermes agent applies once; for a bot
  the agent service runs, messages still pending at Telegram at that moment may arrive
  twice or not at all.
- **Notifications:** a read-only row leads to **Settings › App and notifications**,
  where each device chooses its push notifications ([notifications](notifications.md)).

## Teams, asks and tasks

An agent can lead a team. By default it proposes a team and waits: approve or decline
the proposal in its chat or in Telegram. `/team <task>` or **Allow a team for this
message** behind **+** in the composer allows one team for one request; **Allow teams
without asking each time** allows them in general. Temporary members get their own
chat, finish with the task and can be kept with **Keep as permanent agent**.
Permanent members stay under their lead in the sidebar, sorted into the lead's
[groups](#groups-of-permanent-members) if it has any. When you
[restart the lead's main chat](#restart-the-main-chat), temporary members end and
permanent members start fresh chats.

A lead can base a member on an Agency agent: it searches the catalog with its team
tools and names an entry as the member's template. The member then gets that
template's instructions instead of the lead's, plus its role and assignment; what it
may use still comes only from the lead's grants. The proposal card and the Telegram
approval name each member's template with a link to its source. A template the scan
warned about always waits for your approval, even when teams are allowed without
asking; a blocked one is refused. The member's **Identity** tab keeps the template, also
after **Keep as permanent agent**.

Every member row and chat header shows the model the member actually runs on:

- **Temporary members** use the lead's current model unless they have one of their
  own. Change the lead's model and its following temporary members use the new one
  from their next turn on; the member's own Identity revision does not change. A model
  chosen for a temporary member in an earlier AgentPier version is ignored. When the
  lead's model connection is removed or unavailable, they stop working with the same
  hint as the lead until you choose another model for the lead. Switch off **Follow
  the lead's model** in the member's Identity tab to give it a model of its own; lead
  changes then no longer affect it until you switch it on again.
- **Permanent members** have their own model. A member kept with **Keep as permanent
  agent** takes over the lead's model of that moment; later changes to the lead do not
  affect it. Change it in the member's Identity tab; its lead can change it too (see
  below). A change to another model family starts the member in a fresh chat, see
  [Identity](#identity). A lead's own assignment is not shown as "changed since taken over".

The lead decides what each temporary member gets, and can only give what it has
itself: web search, web pages, browser, images, skills, its MCP servers, a read-only
copy of its memory, reminders, its project folders (each at most at the lead's own
**Read** or **Read and write** level) and its GitHub access (through the lead's token
profile, at most at the lead's level). Without a choice of the lead a member gets memory,
web search and web pages; so do members from teams that started before grants
existed. The team proposal lists what every member gets. While a member works on
its task, and also after it finished as long as the lead can still ask it questions
or give it tasks (it is not archived or kept as a permanent agent), the lead can
grant it more or take grants back; each change shows on
the team card, as a note in the member's chat and the lead's chat, and in the
member's **Access › Granted by the lead agent**, and it is recorded in the
activity log. Grants follow the lead: if it loses a capability, its members lose it
too. You see a member's project folders, MCP servers, shell and SSH from its lead
next to the shares with permanent members, and can revoke them there
([Sharing a lead's access](#sharing-a-leads-access-with-permanent-members)). A reminder a member sets is created on the lead, listed in the lead's settings
and sent to the lead's Telegram chat. Members never get their lead's team tools or
routines; they only ask each other and report to their lead
([Members talking to each other](#members-talking-to-each-other)).

Every temporary member has its own memory that it can write, always on. The lead's
memory grant adds a read-only copy of the lead's memory beside it (in the member's
`memory/lead/` folder), without the lead's dream notes (`memory/dreaming/`); the
member can search both but never writes the lead's. You
can read a member's own memory under **Capabilities › Own memory** in its settings.
When a member is kept as a permanent agent, its own memory stays and the copy of the
lead's is removed.

Shell and SSH need **Team members may use shell and SSH** in the lead's **Team** tab.
With it on, the lead may grant members of teams proposed from then on at most its
own shell level and its SSH accesses; the proposal marks those members with a
warning, and such a proposal always waits for your approval, even when teams are
otherwise allowed without asking. A shell or SSH grant the lead makes later asks
you for approval in the lead's chat and in Telegram. A member's shell request never
offers **Always allow**. A member with shell and SSH from its lead gets
[plain ssh](ssh-access.md#plain-ssh-from-agents) to the lead's **Trusted** hosts,
shown in its read-only access view. Switching the setting off takes shell and SSH away from
running members and cancels waiting requests for good; switching it on again
restores nothing. The members of one team set at most five reminders on the lead,
and each one is noted in the lead's chat. Kept as permanent agents with **Keep as
permanent agent**, members keep only the MCP servers you saw in the proposal and
their own memory (not the copy of the lead's), and otherwise start with their own
settings.

A lead can also keep a useful member as a permanent agent itself. This takes effect
at once; you see a note in both chats and in the member's history, and a Telegram
notice if the lead has a paired chat. The new agent keeps what it worked with as its
own settings (web and image tools, skills, MCP servers, reminders), but never shell,
SSH, project folder or GitHub access, which you set yourself. It keeps only its own memory, which it can write;
the copy of the lead's memory is removed. Its name and
instructions stay, and it stays under its lead. You can archive it at any time, and
delete it once archived ([Archive and delete](#archive-and-delete)).

A lead also talks to its members directly:

- It can **edit** its temporary members while they work or later, as long as it can
  still reach them, and its permanent members that are not archived: their name, role
  and assignment, additional instructions, or their whole instructions, even ones you
  edited yourself, and their model. It does this on its own initiative. Each change
  shows as a note in the member's and the lead's chats and in the member's
  **Access › Granted by the lead agent** history (for a permanent member in its Identity tab instead), which also keeps, for you only, the instructions the last five
  changes replaced. It takes effect from the member's next turn, also in your own
  chats with a permanent member.
- It can **look up models** to give its members: it lists the models of your usable
  sources (ChatGPT accounts, OpenRouter connections with a key, endpoint connections)
  (a ChatGPT account named just "ChatGPT", never by its e-mail address)
  with context window, output limit, reasoning, image input and, for OpenRouter, the
  price per million input and output tokens (unknown otherwise), and it sees what it
  and its members run on now. It cannot do this in routines. It can name a model per
  new member in a team proposal (shown on the approval card) or move an existing
  member to another model, and it tells you what a model costs when the price is
  known. A temporary member with a model assigned this way, even the lead's own
  current one, keeps it when the lead's model changes. Each model change shows as a note in the lead's chat (and in the
  member's task chat, if it has one), as a history entry with the old and new model
  and in the audit log. If an assigned model stops working, the member's turns fail
  visibly; it does not fall back to another model.

  When a member moves to another model family, its chat starts fresh and the member
  keeps working: the lead's `agentpier_team_member_update` has an optional `freshChat`
  (default: on for another family, off for the same one). A running turn is never cut;
  the fresh chat starts when the turn is over, and the member's role and assignment
  stay in its instructions. The new model reviews the member's memory, but only you see
  and decide the result (see [Memory](#memory)); the lead is only told that it waits
  for you.

- It can **ask** any of its members a question and **delegate** a task to any member,
  permanent or temporary (not archived). The answer comes back to the lead, and to Telegram when the request came
  from there. The member's chat shows the request as "from <lead>", and a temporary
  member's assignment too.
- **These questions and tasks run without an approval prompt.** The member works with
  its own capabilities: a member with full shell access or bound MCP servers uses them
  without asking; a member whose shell is set to approval still asks you before each
  command. A permanent member uses only its own SSH accesses, never its lead's; an SSH
  command on a host set to **With approval** shows its card in the member's chat and in
  the lead's chat.
- Questions never write files. A task may change files in the member's workspace only
  when you asked for it yourself in the same message: name the member and say to ask
  or delegate, or mention it with `@`. Type `@` in the lead's composer to pick a
  member; Telegram understands `@Name` too. Negations such as "don't" or "read-only"
  in the message cancel that permission. With **Suggest** or **Autonomous**, a short
  yes to the lead's offer ("yes, go ahead") counts as well; with **Autonomous**, a
  task the lead starts on its own in reply to your message may also write (see
  below), and so may a task from a routine with **May write** on.
- The turn in which the lead handles a member's result may act on it like the lead's
  own work, whatever the task was allowed: it changes files in the lead's own
  workspace and memory and in the project folders you gave the lead with **Read and
  write**; a coding request from it starts like one from the lead's own turn (at once
  only where you allowed starting without approval). The member's
  answer never counts as your request or approval, so it unlocks nothing else. Each
  such change is recorded in the activity log with the request. When the lead tried
  something that needs your own message, such as an SSH command, the chat shows
  **Go ahead** below its reply: it sends "Yes, go ahead" as your own message, so the
  lead can act in your turn. While a [work goal](#work-until-done) is open in that
  chat, the turn handling a member's result also has the goal's rights.
- **Team › Teams › Questions and tasks** lists every request, open ones first, marked
  "may write" or "read-only", "self-initiated" when an autonomous lead started it
  on its own and "Scheduled · <name>" when one of its routines did, with **Cancel** for open ones.
  It also lists the members' requests to each other as "<member> → <member> ·
  question" or "· task" ("result to the lead" when the result goes to the lead) and
  their own reports as "Result from <member>" or "Problem from <member>".
- When a question or task ends without a result, the lead learns why and tells you:
  the time limit ran out (with its minutes), you or the lead cancelled it, the
  member's run was stopped, or it failed. The lead's chat then shows "A member's
  result: cancelled (time limit)" and the like instead of "A member's answer
  arrived". When the time limit ends a question or task, or the member's run stops or
  fails on its own, the lead also gets the member's last reply as a partial result
  (shown as **Partial result** under **Questions and tasks**) and the hint that its
  whole work is in the member's own chat; after the time limit, also that the member
  may still send a report.
- Member reports and answers reach the lead whole up to 65,536 characters. A longer
  one is marked shortened, and the team card or request shows "Shortened" with **Open
  chat**, where the whole text is. When a team's reports together are too long for the
  lead's summary request, the longest are shortened for the lead, which is told that
  the whole reports are in the members' chats.

Check your members' shell levels and MCP servers before you let a lead use them.

### Members talking to each other

Members of the same lead, temporary and permanent, can agree among themselves without
the lead relaying every message, both when the lead's task says so ("agree the story
with Learning") and on their own:

- A member can **ask** a colleague a question and **hand a task** to a colleague,
  permanent or temporary. The colleague works in its own
  task chat when it is free, where you can read it, and sees only the question or task,
  "from" the asking member, never that member's chat. The answer comes back to the
  asking member as a separate message ("A colleague's answer arrived. The agent
  continues."; "A colleague's result: cancelled (time limit)" and the like when it
  ended without a result), or to the lead when the asking member wants it so or can no longer be
  reached.
- A member can **report** to its lead on its own: a finished result or a problem of
  up to 32,768 characters, with up to 10 project files that hold it. A longer report
  is refused, and the member is told the limit and to put the details into a project
  file or a second report. The report reaches the lead's main chat as a
  separate message, and the lead acts on it as its **Use team** level allows. A
  member's reports reach the lead one at a time; its routines can report too.
- **Limits:** at most one open request per colleague and direction and one open task
  per colleague. A member may also involve others while it handles a colleague's
  question or task; its loop guard stops a ping-pong. Forwarded content never starts a
  request. A refused call tells the member to report to its lead instead. Members of
  other leads are never reached.
- **Writing:** questions never write. A colleague's task may change files only when
  the sender's own work may change files: your own message in the sender's chat, a
  lead task that may write, or a routine with **May write** on. Otherwise it runs
  read-only. The receiving member always works with its own tools, never the
  sender's grants or shares. Which folders and coding projects it reaches depends on
  who started the exchange: when the lead did (the sender works on a question or task
  of the lead, its team assignment, or a routine the lead set up), the receiver reaches
  only the lead's standing shares with it, for reading and writing, as in the lead's
  own requests. Only when you started it (your own message to the sender, or a routine
  you set up) does the receiver also use the access you gave it. Such a task never
  changes memory, and a coding request from it always waits for your approval.
- **The lead sees everything:** a quiet line in its main chat when an exchange starts
  and when it ends ("Learning asked Head Writer a question", "Head Writer answered
  Learning"), naming only who and how it ended, and each exchange and report under **Team › Teams › Questions and tasks**. The lead's "Your team" instructions and
  tools tell it that its members can agree among themselves; name in a task whom to
  involve and where the result goes.

### Sharing a lead's access with permanent members

A permanent member has only the access you gave it. When a task needs the lead's own
access, the lead can share it, without asking you:

- **Android devices** for one task (`access.devices` of a delegated task), to a
  permanent or a temporary member: only devices the lead has itself, to use and
  never to reset or delete
  ([Android devices](devices.md#team-members)),
- **Project folders** at most at the lead's own **Read** or **Read and write** level,
- **Coding projects**: the member may request coding runs on the lead's project with
  the lead's pipelines; every run still waits for your approval, also when the lead
  may start pipelines without one. The request shows in the member's chat and in the
  lead's chat,
- **MCP servers** bound to the lead (servers with agent folder placeholders get the
  member's own folders),
- **Read images**, so the member can look at the images in the folders it works in,
  only while the lead has **Read images** on itself and only for good (never with
  one task). The member's own **Read images** switch stays as you set it; the shared
  one shows apart from it and ends for good when the lead loses it,
- **Skills** that are switched on for the lead itself: the lead names them, or shares
  all it has on at that moment, and takes each back on its own. The member has a
  shared skill only while the lead has it on, and only for good (never with one task).
  It stays apart from the member's own skills under **Capabilities › Skills**: saving
  that page or a catalog switch neither stores a shared skill as the member's own nor
  is held up by it, and a skill that is both your own switch and shared stays on when
  either ends. A shared skill passes the same checks as your own switch: one that is
  shadowed, damaged, needs settings or is not offered by the member's runtime is
  refused when the lead names it and left out when the lead shares all, and it is never
  compiled for the member while that holds. A lead's share never reaches an agent of
  users. AgentPier's own built-in skills are not shared; each agent gets them by its
  own switches.

The lead shares either for good (a standing share, through its grant tool) or with
one delegated task, ending with that task. A share counts only while the lead holds
the same access: if the lead's level drops, the member's drops with it at its next
call; if the lead loses the project or server, or the lead or member is archived or
the member is no longer the lead's permanent member, the share ends and is removed.
Shares never lower or replace the access you gave the member yourself and are listed
apart from it: in the member's **Access › Shared by the lead agent** (a skill as "Skill <name>"), in **Projects › <project> › Agents › Shared by lead agents** and with the MCP server under **Connections › MCP servers**, each "via <lead>" with **Revoke**. Revoking ends the share at once and fails
coding requests that still wait on it. Every share, revocation and change of a
project file through a share is recorded in the activity log with the lead and the
task.

Shared folders and coding projects work in the lead's tasks for the member, in your
own chats with the member and, for standing shares, in the member's own routines (a
task's share stays with its task). In a lead's task the member also keeps the project
folders and coding projects you granted it yourself in its **Access** tab: a folder you
set to **Read** only reads, one set to **Read and write** changes files only when the
task may change files (see below), otherwise it reads. Where a folder is both your
own grant and a lead's share, the higher level counts. The activity log names a
change in a lead's task as made on the lead's share or on your own grant. A folder the lead shares with **Read and write**
is the lead's own permission: the member may change files there in every task from
that lead, as a temporary member may in its granted folders, never above the lead's
own level at that moment (a read share or a lead lowered to **Read** only reads).
Whether a task may change files in the member's own workspace still depends on the
task (you asked for it, an autonomous lead started it, or a routine marked **May
write** did). In a routine, shared folders change only when that routine is marked
**May write**. Coding requests on a shared project, and every coding request in a
lead's task (also on the member's own project), always wait for your approval.
Shell and SSH are never shared this way: a permanent member uses only its own.
A shared skill or Read images reaches the running member at once: its profile is
applied again when the lead shares or revokes, when you revoke, and when the lead
loses the skill or switch itself.

The same overviews list what leads granted their temporary members, marked
**Task-bound member**: in the member's **Access › Shared by the lead agent**, in **Projects › <project> › Agents › Shared by
lead agents** and with the MCP server under **Connections › MCP servers**. Each project
folder shows the level the member uses now, at most the lead's own; a folder,
server, shell level or SSH the lead does not hold right now is marked **Not in
effect** and stays listed until it is revoked. **Revoke** takes a folder, MCP server,
shell or SSH back as the lead's own revocation would: the member loses it at once (an
MCP server also in the running agent service), a note goes to the member's and the
lead's chat, the activity log records you as the one who revoked it, and a waiting
shell or SSH approval for what you revoked is cancelled. Coding is listed as
**Coding runs through the lead agent** without **Revoke**: a temporary member
requests coding runs on its lead's projects and pipelines while its team works, and
every run waits for your approval. To end it, stop or archive the member, or remove
the project from the lead.

### Routines a lead sets up for its members

A lead can plan recurring work for its permanent members: it sets up, lists,
changes, pauses and removes routines on them with its team tools, without asking you
each time. Temporary members are refused, as they work only on their task.

- Such a routine is the member's own routine: it runs on its schedule with the
  member's own tools and approvals and the folders its lead shares with it for good.
  Its result appears in the member's chat as for any routine and also reaches the
  lead as a report from "<member> · routine <name>", which the lead summarizes for
  you. A failed run is reported once, not again until the routine works again; a
  run whose task says to report only findings stays silent when there are none.
- It only reads unless you switch on **May write** in the member's **Routines &
  check-ins** (only you can) or the lead uses its team **Autonomous**ly.
- The lead sets one up in any turn of its chat, never for forwarded or members'
  content. With **On request** it does so only when you ask; with **Suggest** it offers
  it first. There is no minimum interval and no cap per member; the lead's loop guard
  stops a loop.
- In the member's **Automation** tab each shows "Created by <lead>". You can
  edit its name and task, pause, remove it and switch **May write** like any routine. The lead's reports are listed under **Team › Teams › Questions and
  tasks** as "Routine report from <member>".
- When the member is archived or no longer the lead's permanent member, or the lead
  is archived, its routines are removed and the activity log records why.

### Groups of permanent members

A lead can sort its permanent members into named, lasting groups such as "Research"
or "Build" and give a whole group one task. Temporary members are never grouped.

- **Who manages them**: the lead with its team tools (`agentpier_team_groups`), and
  you in the lead's **Team** tab under **Groups**: **New group** creates one; the
  group's ⋯ menu renames or deletes it; a member's ⋯ menu moves it into a group, to
  another group or, with **Remove from group**, back to the members without a group.
  **New group …** in a member's menu creates a group and moves the member into it.
  Agents of users never lead teams, so they have no groups of team members. They
  can still belong to an [agent group](#agent-groups).
- **One group at most**: a member is in at most one group. Moving it to another group
  takes it out of its old one in the same step. You can move a member at any time,
  also one created long before the group. A move never interrupts a task the member
  is working on; it only decides which later group tasks reach it.
- **Leaving a group**: an archived or deleted member leaves its group for good (a
  restored member comes back without a group). An empty group stays until it is
  deleted; deleting a group keeps its members and lets tasks already given to it run
  on.
- **Sidebar**: under its lead, each group shows its name and number of members with
  its members below; members without a group stay under **Permanent**. Empty groups
  appear only in the Team tab.
- **Tasks to a group**: the lead gives every member of the group the same task at
  once (`agentpier_team_group_delegate`). Each member works on it in parallel as an
  ordinary task, with its own access, the same write rules as a single task, one open
  task per member and the lead's loop guard. All members get it or none: a task to an
  empty group, or one with a member that already has an open task, is refused. Once
  every member's part has ended, also when some failed, were cancelled or ran out of
  time, the lead receives all results in one message and writes you one summary; the
  chat shows "Results of the group <name> received". Each member's own result stays
  under **Team › Teams › Questions and tasks**, marked with the group. If the lead
  cancels every part itself, no summary follows.

### When a lead uses its team

**Team › Team › Use team** sets how the lead involves its members on its own. Each
turn, AgentPier adds a short "Your team" section to the lead's instructions: its
members with name, role and whether they are permanent or temporary, and the rules
for the chosen level:

- **On request:** the lead asks or delegates only when you ask it to, by name, with
  `@` or for a team.
- **Suggest:** when
  a member fits, for example a question in its area or longer research or writing for
  a permanent member, the lead offers it in one sentence and waits. Your yes counts as
  your request when the lead's last reply offered that member, so a task delegated
  after it may change the member's workspace.
- **Autonomous** (the default, also for agents created before this setting existed):
  the lead asks members and delegates suitable tasks on its own and
  tells you whom it involved. A task it starts on its own in reply to your message may
  change files in the member's own workspace (never its memory) and is marked
  "self-initiated". Its tasks stay read-only when your message says not to change
  anything, when you named the member without asking for the task as described above,
  and in forwarded, scheduled or follow-up turns, including tasks a routine delegates
  unless you marked it **May write**. Shell, SSH, project folders, GitHub and grants beyond the default keep
  their approvals, and a team the lead proposes on its own still waits for you unless
  you asked for one or allowed teams without asking. A task may use the member's own
  project folders: those you set to **Read and write** change only in a task that may
  change files, and read otherwise; what the lead shares works as described in
  [Sharing a lead's access](#sharing-a-leads-access-with-permanent-members).

At every level one **loop guard** per agent stops a runaway loop: an agent that starts
more than 60 team questions and tasks, reports, routines on members, members'
reminders, projects or SSH access proposals within 10 minutes is told to stop and tell
you (`AGENT_LOOP_LIMIT`). It replaces the former per-turn, hourly and daily limits.

A lead is also told when a member's task chat (the chat you open for the member) grows
long, by the same rule as the hint above (60 % of the context window, else 100,000
tokens): one short message in its main chat. It is told again only after the chat grew
by half again or by 50,000 tokens, or after a summary, and not while a summary after
the member's task is pending. Further chats you opened with a member give the lead no
hint. The lead can then call `agentpier_team_member_summarise` for one of its own
members that are not archived, **now** (refused with a busy answer while the member
works) or **after_task** (starts at once on an idle member, otherwise once the member is
idle and before the lead's next request reaches the chat; dropped when the member is
archived). Both chats get a note, the memory step above applies, and routines cannot use
the tool. A permanent member's task chat is also the chat where you talk with it
yourself, so the lead leaves it to you while you do: while a turn of yours runs or is
queued there, or for 60 minutes after your last message in it (also from your paired
Telegram chat; a [work goal](#work-until-done) continuation in it counts as yours), the lead gets no long-chat hint, the tool refuses with an answer that
the chat is yours to summarise, and a summary after the member's task that was waiting
is dropped. You can still press **Summarize now** in that chat yourself.

In a turn AgentPier sends for an open [work goal](#work-until-done), and in the turn in which the
lead handles a member's result while a goal is open in that chat, a delegated task may
write like an **Autonomous** task whatever the level, unless your goal message said not
to change anything.

At every level the lead is told not to involve members for trivial requests and to
summarize their answers for you. At every level it is also told that its members can ask each other,
hand each other tasks and report back
([Members talking to each other](#members-talking-to-each-other)).

## Rebuilds with Craft Anything

An agent that may create projects can start a [Craft Anything rebuild](craft.md) for you
with the tool `agentpier_craft`, while Craft Anything is installed. `start` takes a
request, a short project name the agent chooses (`name`, at most 48 characters and 6
words, never the request itself) and optionally a target, a stack and `pictures`: up to 10 screenshots or photos
of the original from the agent's workspace (also a file you sent in this chat) or from a
project folder it may read ([Screenshots](craft.md#screenshots)); `status` reads a
rebuild the agent started.
Only your own chat can start one, never a routine, a hook, forwarded or members'
content. The target is a web address or nothing, never a local path, and the account,
mode and auto mode follow your defaults. The request text still steers the builder,
which runs with your account on your machine, so grant `agentpier_craft` only to agents
you trust with that. The agent sees the status, how many
questions wait and since when Craft Anything has not answered (`notAnsweringSince`),
never the questions: you answer them in the [inbox](inbox.md). A retried
call returns the rebuild its first call started.

## Work until done

Ask your agent, in AgentPier or its paired Telegram chat, to finish a job or to keep
working until it is done ("finish the episode", "work until you're done"); the agent may
also set a goal itself in any run of your chat, never for forwarded or members' content.
A goal stays anchored to your own latest message. The agent recognises that by meaning in any
wording and language, sets a **work goal** with a short title, what done means and its
open steps, and keeps working. While the goal is open, the chat header shows a work
icon; selecting it opens the **Work goal** sheet with **Working until done: <title>**,
what done means, the open steps and a **Stop** button.

- **One goal per chat.** A new goal in the same chat replaces the open one; both
  changes appear as notes in the chat ("Goal replaced: ...", "Working until done: ...").
  The chat's history also shows "Goal done: ...", "Goal blocked: ...", "Goal stopped:
  ..." and "Goal ended: ..." with the reason when AgentPier ended it itself.
- **Where goals exist.** Only in your own chats with your own agents and their
  permanent members. Shared agents, agents of other users and temporary members have
  none, and neither do forwarded, scheduled or member-written messages: only your own
  direct message sets a goal, in AgentPier or in the paired Telegram chat.
- **Continuing.** When a chat with an open goal has been idle for 90 seconds, AgentPier
  sends the agent a follow-up turn marked **Continuing · <title>** so it carries on.
  Between turns you can still write, change settings or open other chats.
- **What still holds it.** AgentPier waits while a turn or a summary runs, while an
  approval card, a team proposal or one of your queued messages waits for you, while
  the chat's own questions and tasks to members are open (in a permanent member's
  chat also its questions and tasks to colleagues whose answer comes back there), and
  while a background command of the agent runs (for up to 2 hours), and while one of
  its [coding sessions](assistant-workflows.md#coding-sessions) is working. Members' reports
  do not hold it. A turn whose outcome is uncertain, or any other interrupted turn,
  waits for your review and holds the goal until then. An interrupted continuation is
  reviewed by AgentPier itself and counts as a technical failure.
- **Rights of a continuation.** A continuation has exactly the rights of your latest own
  direct message in that chat (at first the one that set the goal), including
  Trusted SSH and SFTP hosts, and a lead's tasks to its members may change files in the
  members' workspaces at every **Use team** level, unless your message said not to
  change anything.
  When a member's result arrives during an open goal, the lead's turn handling it has
  the same rights. When a background command started in a continuation finishes, the
  follow-up on its result saves files and hands you the result like any run of your chat.
  A continuation never does what needs you:
  approval cards still wait for you, **Go ahead** does not count, and it cannot switch
  on **May write** for routines, create reminders or routines, grant access or set a
  goal.
- **Brakes.** The goal ends as blocked after 3 technical failures of the model in a
  row (an interrupted continuation counts as one), or after 3 continuations without
  any tool call; a continuation that only noted, finished or blocked the goal does not
  count as progress. The agent can also finish it
  itself ("Goal done: ...") or report it blocked ("Goal blocked: ...") when it needs
  you.
- **Stop.** **Stop** in the **Work goal** sheet ends the goal at once ("Goal stopped: ...").
  Stopping a running continuation turn with the chat's stop control ends the goal too.
- **No Telegram.** Continuations and goal notes stay in AgentPier's chat; nothing is
  sent to a paired Telegram chat.

## Routines, reminders and check-ins

All three live in the agent's **Automation** tab and need no Telegram. Their
results go to the agent's main chat (the first chat in AgentPier, the same one a
paired Telegram chat writes into, whatever other chats you started; after
[Restart main chat](#restart-the-main-chat) they follow the new main chat) with a push notification that opens it. With a paired
Telegram chat, **Also send to Telegram** sends a reminder, routine or the check-ins
there too; it is a switch per reminder and routine (also when creating one) and one
for all check-ins. You can also ask the agent in any of your chats, in AgentPier as
well as in Telegram, to send a reminder or routine to Telegram too or to stop that
("send it to Telegram as well"); it switches that reminder or routine to your own
paired chat, never to anyone else's, and asks you to pair Telegram first when you have
no paired chat. Users can pair Telegram only on their own agent with **Extended**
access; on a shared agent or at a lower level the agent tells them Telegram delivery is
not available, and results still reach their chat. Unpairing Telegram only stops that extra delivery; everything keeps
running in the chat. Reminders and routines created before this kept their Telegram
delivery. An agent whose check-ins were switched on but which had no paired Telegram
chat (so it never checked in) starts checking in after the update, in its chat;
switch **Check in on its own** off if you do not want that. A due reminder sends a
**Reminder you asked an agent for** push notification; check-ins and routine results
notify only devices that turned on **Agent check-in** or **Routine or hook result**
([notifications](notifications.md#what-notifies-you)). A check-in, reminder or routine
result that also went to the paired Telegram chat sends no push notification unless a
device turned on **Also what Telegram delivered**. An agent waiting for an approval
or proposing a team sends an **Agent approval** push notification as well.

After a task whose result changes each time, such as a news brief or a weekly report, a
Hermes agent may offer once to repeat it as a routine, with a schedule. It sets the
routine up only after you say yes
([details](hermes-runtime.md#offered-routines)).

- **Reminders** send a one-time or daily text, shown in the chat marked
  "Scheduled · <name>". You can also ask for one in the chat; one asked for in
  Telegram is sent there too.
- **Routines** save a task prompt that runs daily or on an event (an owner request or
  a linked coding run that completed); **Run once** starts one now, a daily one too
  (its schedule stays). "Run queued." shows until that run completes or fails; the
  list follows the runs live. **Remove routine** and **Remove reminder** ask first. A member's lead can
  set routines up for it too ([routines a lead sets up](#routines-a-lead-sets-up-for-its-members)). A routine uses
  the agent's own tools and approvals (memory, its workspace files, web, browser,
  shell and MCP servers, as far as they are switched on) but cannot schedule. It
  works in the agent's project folders (its own and those its lead shares with it for
  good) at the agent's level: **May write** ("Project folders and delegated tasks")
  is on by default for the agent's own routines. Switch it off in the routine's
  details, or ask the agent to switch it off or on when it creates or changes the
  routine for you ("this routine may only read"). The agent does that only on your
  own message in one of your chats, never from a scheduled run, forwarded or
  tool-provided content, and never for a user's routine (users cannot switch it; on
  an agent of users it stays off until you switch it on). With **May write** off a
  write attempt is refused. The run still ends normally, and its result in the chat
  says "Changes refused: “May write” is off for this routine". The chat's event area
  links to **Open routine settings**. The agent can also explain it later in the
  chat. When the agent creates a routine without **May write**, it is told to ask you
  to switch it on if the routine should change files. Every change
  is recorded in the activity log with the routine. A coding request from a routine
  starts like one from your own turn: at once where the agent may start pipelines
  without approval, otherwise it waits for you in the agent's chat; a routine cannot
  cancel coding runs. A lead's routine can ask its members and delegate tasks to them; such a task runs read-only when
  the routine's **May write** is off, and **Team › Teams › Questions and tasks**
  marks the request "Scheduled · <name>". Otherwise the routine's tasks count as your
  standing instruction and may change files like a task you asked for. Its result
  appears in the main chat's **Events** area (see [the event area](#the-event-area))
  as a row with the routine's name and the reply's first line; opening the row shows
  the whole reply (and, with Telegram switched on, it also goes to the paired chat as
  several messages when it is long). A failed run's row shows **Failed**. You can also ask
  the agent for a routine in the chat. Routines
  read the chat's recent messages, including forwarded ones, and run while nobody
  watches, so with full shell access they act without asking. A routine can run SSH
  commands only on hosts set to **Trusted**; on any other host it is refused and its
  result says so. A routine with shell access can also reach those hosts with plain
  ssh ([Plain SSH from agents](ssh-access.md#plain-ssh-from-agents)).
- **When a routine fails**, its row shows "Last run failed" and its details show the
  cause in plain words: the Gateway restarted or stopped during the run, the agent was
  unavailable, no usable AI account is recorded for the routine, the run took too
  long, the model provider returned an error, or the result could not be delivered.
  Since OpenClaw 2026.11.3 a routine on a ChatGPT login runs only with that account
  recorded on it; AgentPier records the agent's account on every routine when the
  agent service starts and whenever the agent's model or account changes, the
  agent's own scheduled jobs included. If the account is signed out or no longer
  usable, the routine's runs fail with the account cause until you sign in again
  under **Connections › Model access**. Opening that line shows OpenClaw's own error message
  (at most 500 characters, keys and tokens hidden) to read or copy, and how many runs
  failed in a row; **Run history** lists the recent runs the same way, and a completed
  run with the start of what it delivered (the whole result is in the chat's
  **Events** area). The agent sees
  the same cause and message when it lists its routines, so it can tell you why
  instead of only "error"; a lead learns it with the failed run's report. A reminder's
  history names the cause too.
- **Check in on its own** (under **Acting on its own**) lets the agent look at its
  conversation and notes every 30 minutes, every hour, every 2 or 4 hours or once a
  day, within active hours, and write only when something needs your attention. A
  check-in leaves your
  routines to their own runs and tools: it never does, repeats or reports on a
  routine's work. A check-in's result is a "Check-in" row in the main chat's **Events**
  area; so is the reply of a check-in run that failed (marked **Failed**), which sends
  no Telegram message or push notification. It needs **Remember information**.
  Each check-in costs a model run.

### The event area

What routines, check-ins and hooks did stays out of the conversation: the main chat
shows it behind one **Events** icon in the chat header (**Events: <number>**), with the
number of events, a dot for ones that are new since you last opened it (remembered per
browser), plus **Running** while one runs and **N failed** for new failures; selecting
it opens the list. Each event is a row with
its name (a hook's with its sender), the reply's first line, duplicates, and **Running**,
**Done**, **Failed**, **Throttled** or **Silent**. Opening a hook's row shows **What came
in** as plain text (never formatted), when it arrived, its size and sender, **What the
agent did** (its tool steps, coding runs with **Open run**, SSH and SFTP runs, the
notices it sent) and the whole reply. Opening a routine's row shows its time, **What
the agent did** (the SSH and SFTP rows of that run, opened like the chat's own, and a
note about a shared-memory write) and the whole reply. These rows never appear in the
conversation itself; a run that ended silently has no row, and the agent's **Actions
and coding tasks** still list its commands. Neither a routine nor a hook ever waits for
an SSH or SFTP approval, so nothing that needs your decision moves here: a coding
request or a shell command approval a run asks for stays a card in the conversation.
Reminders stay ordinary messages marked "Scheduled · <name>". Other chats have no event
area.

A team member's role strip is one line on a phone (role, then the assignment cut short).
While you type with the on-screen keyboard open, it steps aside for the transcript and
comes back when you leave the message field.

## Hooks

A hook lets monitoring and other systems wake an agent: it gets its own address, and
every request to it with the hook's secret starts a run of the agent in its main chat.
Manage hooks under **Automation › Hooks**. They exist for your own agents and
permanent members with **Allow reminders and routines** switched on, not for shared
agents. While that switch is off every hook is inactive (its address answers like an
unknown one); the list stays, so you can still delete them. **Paused** means a hook's
own **Enabled** switch is off.

- **+ Add** asks for a name and the **Sender** (the system that calls it, for example
  Uptime Kuma; the agent sees this name). **Create hook** shows the secret once,
  with a sample `curl` request whose event id is new on every run (`test-` and the
  time), so trying it twice is not refused as a duplicate. Copy it then: AgentPier keeps only a fingerprint and
  never shows it again.
- A hook's row opens its details: the name, sender and an **Instruction** (what the
  agent should do with an event), and **What a run may use**: **Notify** (a push notice
  with the result), **Also send to Telegram**, **Research** (web search and web pages),
  **Coding CLI**, **Write memory**, **MCP servers**, **Secrets** (whether a run may
  read the agent's [secrets file](secrets.md#agents); off by default, also for hooks
  created before the switch existed) and **Email** (whether a run may use the agent's
  [email accounts](mail.md) as granted; offered only while the agent holds one, off by
  default, and a send without a matching rule still waits for you), the **Shell** (off or the agent's own level),
  the **SSH hosts** set to **Trusted** (a run with **Shell** reaches every **Trusted**
  host of the agent by plain ssh, whatever this list holds) and each project
  **Folder** (**None**, **Read** or **Read and write**). A hook never gets more than its
  agent holds: a switch the agent lacks is shown disabled with the reason, and a right
  the agent loses later keeps its saved value but no longer applies until the agent has
  it again; you can still switch it off or lower it, and then it stays disabled.
  **Wake-ups per hour** (20 by default) limits the runs; later events in the same hour
  are recorded without waking the agent, and the first one sends a **Hook limit
  reached** push notice.
  With **Secrets** off, a run never reads the agent's secrets file. When the hook
  lets it run commands or reach files past AgentPier's file guard (a **Shell**,
  **Coding CLI** or **MCP servers**), AgentPier takes the file away before the run
  starts and puts it back once the run's event has settled; your own chats with that
  agent have no secrets meanwhile, and a command the run left running in the
  background can still read the file once it is back. Any other run keeps the file
  in place for your chats; only that run's own file reads of it are refused.
  **Enabled** pauses or resumes the hook. A shell command a hook run asks for offers
  only **Allow once** and **Deny**, never **Always allow**, so an event cannot make a
  command permanent for your own chats; its card does not explain **Always allow**
  either. On OpenClaw a run whose **Shell** is **With approval** or **Automatic review**
  has 30 minutes, so you
  have time to decide (OpenClaw's approval request also expires after 30 minutes); every
  other hook run ends after 5 minutes. When a run runs out of time while its command still
  waits for you, the notice and the event's row say that the hook waited for your
  approval and ran out of time after 30 minutes, instead of the generic failure line.
- **Addresses** lists the hook's address on this computer, through Tailscale and in
  network mode, each with a copy button, and says when Tailscale or network mode is off.
  When a sender recently called the hook on a host AgentPier does not accept (it
  answers `403 HOOK_HOST_MISMATCH`, typically after AgentPier moved to another
  computer), a note there names that host and when; see
  [after a move](assistant-workflows.md#agent-hooks).
- **Regenerate secret** (after a confirmation) replaces the secret; the old one stops
  working at once. A hook the agent proposed and you accepted has no secret yet:
  **Create secret** makes the first one. **Send test event** sends a sample event
  through the same path and shows whether it was accepted; it counts toward the hourly
  limit. **Delete hook** removes the hook and its recorded events; a run still in
  progress keeps no rights.

A sender calls `POST /hooks/<id>` with `Authorization: Bearer <secret>` and a JSON or
plain-text body of at most 64 KiB. An `Idempotency-Key` or `X-Event-Id` header, or an
`eventId` or `id` field, names the event; a repeat of the same event never wakes the
agent again. Send an `Idempotency-Key` or `X-Event-Id` header, or make `id` unique per
event: a top-level `id` that names an object (a host or a device, not the event)
makes every later event of that object a repeat for 30 days. The agent treats the
event as untrusted data and does not follow instructions in it.

An agent can also propose a hook in any run of your chat with it (never for forwarded
or members' content); you approve every proposal on its card. The
proposal waits as a **Hook proposal** card in its chat (and in the Inbox) with the
name, sender, reason and the rights it would get; under **Rights to grant** you can
switch rights off, or on where the agent holds them now, before **Approve hook** or
**Decline action**. A right the agent no longer holds is left out, and the card says
so. After approval the chat links to the hook's settings ("Show the
secret in the hook's settings"), where **Create secret** makes its first secret.
**Overview › Actions and coding tasks** lists each proposal with its outcome.

## Dictation

The microphone next to the send button dictates into the message field: tap it, speak,
and the words appear live; tap again to stop. The text stays in the field for editing
unless **Send dictated messages right away** is on under **Connections › Services for agents › Speech recognition**. Dictation uses that Deepgram key and needs HTTPS or
localhost for microphone access; the coding session chat offers the same microphone.
Dictation in the coding session chat works while agents are off: the speech settings
stay usable under **Connections › Services for agents › Speech recognition**. Talk
mode and voice messages need agents.
Details and limits: [live dictation](assistant-gateway.md#live-dictation-in-the-chats).

## Talk mode

**Talk** (the audio-wave button in the chat header, on the phone too) turns an agent
chat hands-free: AgentPier listens, sends what you said as a normal message once you
pause, reads the agent's reply aloud and listens again. A bar above the message field
shows **Listening**, **Thinking** or **Speaking** with the words heard so far; tap it to
pause or resume, **Stop** ends talk mode. Code blocks, tables and long links are not
read; the voice says "see screen" instead. You can interrupt only with Stop, not by
speaking over the reply.

Talk mode needs the Deepgram key for listening and a voice for speaking: an OpenAI or
ElevenLabs API key under **Connections › Services for agents › Speech recognition ›
Voice for talk mode**; with the [SSH key vault](ssh-access.md#http-tokens-in-the-vault)
the vault keeps the OpenAI or ElevenLabs key and sends the readings itself, and it
keeps the Deepgram key and opens the listening socket itself
([service keys in the vault](ssh-access.md#service-keys-in-the-vault)). Without
either, the button explains what is missing. It is for
the owner's own chats (not users' chats, not a task member's chat), ends when the page
is hidden, and after 30 minutes. Details and limits:
[talk mode](assistant-gateway.md#talk-mode).

## Chats

Each agent holds several chats. The chat selector under the agent's name in the chat
header shows the open chat's title (on a computer in the place where the header showed
the model id; on a phone the agent's status is the dot before it, named when you hover
or use a screen reader); tap it (or **Chats** beside the **Chat** and **Pinboard** switch on a phone) for the
**Chats** sheet: **New chat** and **Summarize this chat** on top, your main chat first,
then the others newest first, and **Archived chats** at the bottom. **New chat** starts
an empty chat right away; the earlier one stays in the list. The ⋯ of a
row offers **Rename**, **Archive** and **Delete** (**Delete now** removes the chat and
its transcript). Your main chat is the one reminders, routines, check-ins and Telegram
deliver into: it is renamed only, and archived and replaced only by
[Restart main chat](#restart-the-main-chat) or by a [model switch with fresh
chats](#identity). A new chat is first named after your first message;
once the agent has answered it, the agent's own model gives it a short title of three to
six words in your language. Your own name always wins, and clearing it brings the
generated title back. A chat stays usable however long it sits idle; only
your own **Archive** makes it read-only. An archived chat opens read-only with
**Restore**; a link to a deleted chat (an old push notice's) says "This chat was
deleted." and leads to the main chat. The sidebar lists the open agent's recent chats under it, the main
chat first. In a main chat the header's status line shows the chat's title instead of
the model's id, also on a computer. Server details:
[Several chats per agent](assistant-gateway.md#several-chats-per-agent).

## Suggested next message

After a reply, a Hermes agent may suggest what you could write next. The suggestion
shows below the empty message field. Tap it, or press Tab in the field, to take it into
the field; you can change it there, and nothing is sent until you send it. Press
Escape or its **×** to put it away until the next one. It disappears when you write
something of your own, when a message is sent or when the agent starts working.
Suggestions start with the second reply of a chat and work in users' chats with their
own agents too. Each costs one more small model request after the turn
([details, and models without suggestions](hermes-runtime.md#suggested-next-message)).
OpenClaw agents make none.

![A suggested message below the empty message field](screenshots/agent-suggested-message-desktop.png)

On a phone: [suggested message](screenshots/agent-suggested-message-phone.png).

## Messages while the agent works

While the agent works on a message, **Stop** replaces the send button and is the only
way to stop the turn. Pressing Enter, or choosing **Send when done** next to **Stop**
(also on phones and tablets, where Enter starts a new line), queues the next message
instead: the composer clears and the message waits above it with "Will be sent when
_agent_ is done". A further message joins the queued one on a new line; each chat holds
one queued message of at most 65,536 characters and five files. If any part allows a
team (**Allow a team for this message**), the whole queued message does. **Edit** takes
it back into the composer, before any text typed since, with its files. An archived
agent takes no queued messages.

The composer never refuses a message in silence. A message sent while the agent cannot
take it directly, because the agent service is not ready (for example while it
reconnects to a busy Gateway) or the agent still works on a team task, is queued the
same way and goes out once the agent can take it. Pressing **Send** again while your
previous message is still on its way says so and keeps the text in the field; it is
never sent twice. While AgentPier cannot be reached, the chat says that it is offline.

AgentPier keeps the queued message on the server, so a reload, another tab or device
and a restart still show it. Once the turn ends, also when it failed or you stopped it,
the server sends the queued message once, with its files and team permission, through
the normal send. An uncertain or interrupted turn holds it until you resolve that turn;
while the agent service is not ready the notice says the agent cannot take messages
right now. If the agent refuses it, for example because a file is gone, the notice
shows the reason; such a message takes no more text until **Edit** brings it back. When
delivery keeps being refused for a while, the notice says that AgentPier keeps trying.
A queued message that could have gone out for a day without being sent (for example on
a host that was stopped or restored) is not sent anymore and says so; a long turn never
expires it. Its files stay with it until it is sent or taken back, also while it is
failed or expired: **Edit** returns them to the composer.

## What the agent is doing

While the agent works on a message, the line under it says what it does now:
"Waiting for the model", "Thinking", "Writing the answer", a running tool such as
"Command · Find the reference images" (the short title the model gave the command) or
"Reading a web page · example.com/docs/setup", or
"The model did not answer, trying again (2 of 8)". **N steps** below it opens the
turn's steps: each tool call with its state (Running, Done, Failed) and when it
thought. Steps show tool names and, for an OpenClaw agent, what a tool works on: a
command's short title, the query of a web or memory search, the host and path of a
page it fetches or opens in the browser (never the part after `?`), and the folder
and name of a file it reads, writes or edits. They never show commands, what the
browser types, image or PDF prompts, the arguments of MCP tools and AgentPier's own
tools, output or what the agent thought, and a target that looks like a key or
password is left out. When the agent's own model could not answer and one of its
[fallback models](#fallback-models) did, the steps hold **Answered by a fallback
model** with that model's ID. A Hermes agent's steps show tool names only. Once the turn is done, its steps stay below the reply,
collapsed, while the chat is open; a reload shows the reply alone.

### Questions from the agent

When your own agent is blocked on a decision that is yours, it asks instead of
guessing, and its turn waits for you. The chat shows **Question from the agent**, marked
**Waiting for your answer**, with the time the agent waits until:

- One question with plain options shows them as buttons: a click answers. **Your
  answer** below takes an answer of your own (**Send answer**).
- An OpenClaw agent may ask up to three questions at once, offer options with a short
  description, and let you choose several. The card is then a form: pick an option per
  question (or tick several), choose **Other answer** to write your own where the
  question takes one, and **Send answer** sends all of them together once every
  question has its answer.
- A turn that came from your paired Telegram chat asks there too, one question at a
  time ("Helper asks (1 of 3): …") with its options numbered. Your next message is the
  answer: a number, several numbers separated by commas where you may choose several,
  or your own text. After the last answer the bot confirms **Answer sent to the
  agent.** You can also answer in AgentPier instead.
- An OpenClaw agent waits 15 minutes unless it names another time (30 seconds to an
  hour); a Hermes agent waits an hour. When nobody answers, or you stop the turn, the
  card leaves and the agent goes on with its best judgment. **The agent no longer
  waits for this answer.** says that your answer came too late.
- While the question waits, the line under your message says "Asking you a question".
- You learn about a waiting question outside its chat as well: the agent's row in the
  sidebar and the chat's header say **Waiting for your answer**, the
  [inbox](inbox.md) lists it under **Questions** with the same card, and your devices
  get one [notification](notifications.md) per question ("Nova · Question"), unless you
  are looking at that chat or the inbox. The switch **Agent approval or question**
  covers it. All of them end once you answered, the agent stopped waiting or its turn
  ended.

Who asks: your own agents, in their chats with you. Team members report to their lead
and never ask you; agents of [users](#users) and agents with their own Telegram bot for
other people do not ask either, and no routine or hook run asks, because nobody is
there to answer. Never answer with a password or a key: give the agent a
[secret](#access) instead.

When the model stays silent for three minutes while the agent waits for it, the chat
says "No answer from the model for N minutes." with **Stop** and **Try again**. Try
again stops the turn and sends "Please continue where you stopped.", so the agent goes
on from its last finished step. A running command or an approval that waits for you
is not counted as silence. A turn that hears nothing for 15 minutes ends by itself;
the chat then says that the model did not answer in time and offers **Try again**. A
model stream that stops sending ends sooner: OpenClaw retries it after two minutes and
gives up after a few tries.

When the model provider refuses a turn (a rejected key, a quota, a cool-down after
failed attempts), the turn ends as failed with "The model provider refused this
message, so the agent could not answer." followed by OpenClaw's own error text
(secrets redacted, at most 500 characters) and a link to **Connections › Model
access**, instead of a bare "Failed".

When a chat grows long (from 60 % of the model's context window, or 100,000 tokens
when the window is unknown), the chat says "This chat is long. After a pause the first
reply takes longer, and older details are easier to miss." while no turn runs.
**Summarize now** first asks **Summarize this chat?**: older messages are condensed into a summary, details in them may get lost, this cannot be undone, and the chat is busy while it runs. **Summarize** has the agent service summarise the chat's history right away; **Cancel** (or Escape) sends nothing. The same action, with the same question, is always in the **Chats** sheet as **Summarize this chat**, under **New chat**, not only with this hint: it is disabled with a reason while the agent works, a message waits or a summary runs, while the chat is still empty, and while the agent service is unavailable; archived chats and a user's chats have none there. If there is nothing left to summarise, the agent service refuses and the chat says so. When
the agent may write memory (**Remember information** is on and writing memory is proven
safe; a shared agent writes its shared memory), AgentPier first runs a hidden memory
step in that chat: the agent may search its memory and read files; it may write only its
own `MEMORY.md` and `memory/` notes, and every other tool is refused (a model that
runs in OpenClaw Code Mode may run its JavaScript cell; every tool the cell calls is
checked on its own by the same rule, while the cell's own code runs in OpenClaw's code
executor, which with its default Node executor OpenClaw does not count as a security
boundary). A write outside
them shows **Memory not saved: before a summary, the agent may change only its own
memory.** If the step fails or stalls, the chat offers no **Try again**. The chat shows **Saving memories
before the summary …** (header: **Saving memories**) while it runs; the step ends after
at most five minutes, like **Stop**. Then the chat shows **Summarising the conversation
so far — this can take a few minutes for long chats.** and afterwards the quiet line **Earlier messages were summarised …**; the chat
stays the same chat, also your main chat with its reminders, routines, check-ins and
Telegram. A message you send meanwhile waits and goes out afterwards, once. A very long
history can take more than ten minutes: the chat then keeps showing the summary as
running and unlocks as soon as the agent service is done. If the summary ends without
a result after that, because it failed, found nothing left to summarise, could not
start, the agent runtime stopped or restarted, or its end could not be confirmed, the
chat says so once it is ready again, until you write your next message. If there is nothing
left to summarise, or the agent service refuses, the chat says so. If the memory step
failed, was refused, ran out of time or ended without the agent having saved anything
to its memory, the summary still follows and the chat says
**No memories were saved before the summary.**; if the chat is still busy after the
step, the summary is refused and the chat says so next to that note. Nothing of the
step is sent to Telegram. **Hide**
puts the hint away for this chat; it comes back once the chat grew by half again or by
50,000 tokens, whichever comes first, or once it is long again after its history was
summarised.
An archived chat shows the hint without actions. Server details:
[Live steps and stalled turns](assistant-gateway.md#live-steps-and-stalled-turns).

## When the connection is lost

While AgentPier cannot be reached, the sidebar keeps the last known agents, their team
members and teams, and says "Connection lost. Showing the last known agents." The agent
service's state then shows as "Unknown while offline" (also on **Agents › All agents ›
Readiness**) instead of the last known "Ready". A live channel that gave up its socket
and reads the list over HTTP instead counts as connected as long as those reads work. An agent
chat you opened before shows its last loaded messages with "Connection interrupted.
Your draft is preserved; history will refresh when connected.", and its header says
"Connection interrupted" instead of "Ready" (an archived agent's says "Archived"). Sending stays off until
the connection is back; the typed text stays in the composer. When AgentPier answers
again, the list and the open chat refresh by themselves, also after a restart that
first refused the agent list. An agent page, "Manage all agents" or a session that
this page has not opened yet also opens without a connection: once the app has
started online, it loads their code in the background, unless the browser asks to
save data ([Views opened offline](mobile-recovery.md#views-opened-offline)).

The agent list is also kept on the device: each list AgentPier sends is written to the
browser's `localStorage` (`agentpier.agent-list.v1`, at most 1.5 million characters)
for the login that received it. When the app opens again (the installed app on a
phone included, also when AgentPier itself cannot be reached: the service worker then
opens the kept app shell, see
[Caching and updates](startup-loading.md#caching-and-updates)) and AgentPier or its
agents do not answer, the sidebar, the agents
page and the start page list these agents dimmed, with the note above once a read
failed, and the first answer replaces them. The entry holds what the browser already
showed, never credentials, and leaves out the chats of users' own agents. Another
login, a logout, an expired session, another AgentPier build or agents switched off
drop it. Chats, their messages and drafts are not stored for offline use: an agent
chat shows only what this open page loaded. A logout, or another user signing in,
also forgets unsent agent drafts.

## Attachments

Choose **+ → Attach file, image or video**, paste or drag files into the agent chat,
also in a team member's chat. A message holds up to five files of at most 10 MB: JPEG,
PNG, WebP, GIF and HEIC images, PDF and text files. Copies are saved for the agent so
it can read them with its tools: an OpenClaw agent's in its workspace's `attachments/`
folder, a Hermes agent's in a folder of that chat alone, outside its work folder, so a
search in one chat never finds the files of another
([Hermes chat files](hermes-runtime.md#chat-files)). Models that accept images (ChatGPT,
endpoint models that declare it, OpenRouter models whose catalog lists image input)
also see JPEG, PNG, WebP and GIF images directly, on OpenClaw and Hermes agents alike;
the composer says when the agent's model cannot. A Hermes agent on any other model gets
the saved copies only. Files you picked but have not sent stay in that chat's composer
when you open another chat, agent or page, like the typed text, and an upload still
running finishes meanwhile. A
reload, closing the tab or a logout discards them. An unsent file is kept for a day
after you last returned to its chat; one that is gone by then (or was removed with
**Clear attachments**) shows "This attachment is no longer available. Add the file
again." and blocks sending until you remove it. Attachments
are part of host backups only with history and a passphrase, and then encrypted (see
[backups](backups.md#what-a-backup-holds)).

Each agent keeps up to 1 GB or 1000 files in its `attachments/` folder (a Hermes agent
in all its chat folders together), files the agent put there itself included. The agent's **Overview** tab shows how much of that it
uses under **Chat attachments**, for example "120 MB of 1 GB · 34 of 1,000 files".
**Clear attachments** deletes everything in the folder (on a Hermes agent, every chat
folder) after a confirmation, including
videos still uploading and unsent files in the composer. Sent messages keep their text
and name each removed file as no longer available. Files the agent shared with you
(below) are not affected. The clear is recorded in the audit log with the number of
files and bytes removed. If the agent replaced the folder with a link or a file, which
blocks every upload, the section says so, and clearing removes it; the next upload
creates the folder again. What a link pointed to is never touched. An agent that
restricted users chat with has no **Clear attachments**: their files are theirs, and
the owner cannot delete them.

### Videos

Videos can be up to 200 MB each: MP4, MOV (iPhone recordings in HEVC or H.264) and
WebM. On a phone the picker offers your videos next to your photos. A video uploads in
pieces, and the composer shows how far it is; a dropped connection resumes where it
stopped. The chat plays a sent video inline (select play; nothing loads beyond its
first frame and length until then); the download button under it saves the file.

The agent receives the video as a file in its workspace, with its length and size in
pixels, and is told that it cannot watch it. No model sees the video itself: AgentPier
sends no video to the model and extracts no frames. Videos count toward the agent's
1 GB of attachments.

### Files from Telegram

Photos, documents and videos you send in the agent's paired Telegram chat become
attachments of that message, with the same types, limits and storage as files
attached in AgentPier: the caption is the message's text, and the chat shows the
files under the message "via Telegram". AgentPier downloads each file from Telegram
with the bot's token on the host (the token never reaches the browser, the agent,
logs or notices) and saves the copy where an upload goes (an OpenClaw agent's
`attachments/` folder, a Hermes agent's folder of that chat). Telegram lets bots download files of at most 20 MB, so a video above 20 MB
cannot be fetched; other files stay limited to 10 MB.

- **Albums:** several photos or videos sent together arrive as one message with all
  their files in order and the caption. AgentPier waits until no further item of the
  album has come for 2.5 seconds and AgentPier has asked Telegram again for anything
  newer, also after a restart; while Telegram cannot be reached, an album waits at most
  60 seconds after its newest item. An item that Telegram delivers later still joins
  the album while it waits for an earlier message to finish, but not once all its
  files were fetched. At most five files per message are passed on; the chat is told how many were
  left out.
- **What does not arrive:** stickers, audio files, contacts, locations, polls, files
  of an unsupported type, files that are too large or could not be downloaded, and a
  full attachment folder are named in one reply per message or album, for example
  "Not everything reached the agent – “backup.zip”: file type not supported. The rest
  of the message was passed on." The caption and the other files still reach the agent.
  A message with nothing to pass on is not sent to the agent.
- **Telegram unreachable:** a file Telegram cannot serve right now is tried again
  after 5 and 20 seconds; after the third failure it is named as not downloaded. While
  the agent service is in maintenance, or all three of the agent's video uploads are
  in use, the message waits without counting a try.
- **Commands:** `/team` works only as a text message; in a caption it is ignored.
- **Forwarded** photos and files reach the agent as forwarded content, like forwarded
  text: quoted data that never starts a team or changes settings.
- A restricted user's own bot takes what her chat in AgentPier takes: images, PDF
  and text files, but no videos.

### Files from agents

Every agent, team members included, can hand you a file from its own workspace with
its `agentpier_share_file` tool, for example a report it wrote or a chart it drew. The
file appears in the chat at once as the agent's message: images inline (select one to
open it in the image viewer: close it with ×, Esc, a tap beside the image or a swipe
down while not zoomed; pinch or double tap to zoom where your fingers are, drag a zoomed
image with one finger, on a computer double click, ctrl + scroll or pinch on the trackpad
and drag with the mouse or scroll; a double tap or double click on a long screenshot fills
the width from its top; download or share from there), videos and audio with the
player inline (a full-screen video keeps its own Done button), every other file as a
chip, with the agent's short caption. Select the name of a Markdown file (`.md`,
`.markdown`) to read it rendered in a side panel, a bottom sheet on a phone: headings,
lists, tables and code as in the chat, raw HTML left out, images only named (a remote
image never loads) and links opening in a new tab. Esc, a click beside it or **Close**
closes it and the panel keeps **Download**. The preview reads at most 512 KB; a larger
file, or one that fails to load, says so and offers the download instead. Select the
name of a PDF to read it in the same panel: every page, scrolling, **Zoom in**, **Zoom
out** and **Fit width**; the preview reads PDFs up to 10 MB, and a larger file, or one
that cannot be opened, offers the download instead. Scripts inside a PDF never run.
Both previews work for your own attachments and in a user's own app as well. Every video, audio and file in the chat, your own
attachments included, has a download button beside its name and size that saves the
whole file without leaving the chat; the players themselves offer no download on an
iPhone. In the home-screen app (iPhone, iPad) a download opens the share sheet instead, so
you can save the file to Files or open it in another app and the app stays where it
was; the same applies to downloads of artifacts, backups, SSH keys and files in the
file explorer. It
stays in the history, also while AgentPier is unreachable. When the turn came from your
paired Telegram chat, the file goes there too, as a photo or as a document. A
routine's run can share files as well, for example a weekly report: they appear in the
agent's chat and, when the routine also sends to Telegram, in its Telegram chat. An
agent can always send you files, in every kind of turn: also when a background command
(a long render, for example) finishes after its reply, after a member's result, in a
hook's run (also when a command it started finishes later) or in a check-in. Such a
file appears in the chat, and in Telegram exactly when the agent's text reply to that
follow-up goes there: when the chat's latest message came from your paired Telegram
chat. A hook's file appears only in the agent's main chat. Only the file checks
(workspace or granted folder, no links, never `.git` or AgentPier's data, at most
25 MiB) still refuse a share. An agent that serves restricted users shares only in a
turn or a routine's run. Images an agent creates with
**Create images** arrive the same way on their own, a moment after its reply, without
the agent sharing them. There is no daily limit on created images; an agent uses reference
images from the web only when it may also read web pages, and with several ChatGPT accounts any
signed-in one may be used for images.

- A team member's file appears in its own chat and in its lead's chat, under the
  member's name; it reaches Telegram when the lead's turn the member works for came
  from Telegram.
- Agents share only regular files of at most 25 MB from their own workspace, or from a
  project folder you granted them (reading it is enough; in every run of your own chat,
  a team member's team turns and a lead's follow-up on its member's result), never
  through a symbolic or hard link and never from `.git`
  or AgentPier's own data. AgentPier keeps its own copy outside the workspace, so the
  agent cannot change or remove it.
- Shared copies have their own storage beside your attachments: 1 GB or 2000 files per
  agent, each kept for 90 days. When it is full, the oldest copies go first. **Delete**
  under a shared file removes AgentPier's copy from every chat that shows it; the
  agent's own file stays in its workspace. A copy that is gone leaves its message with
  a note that the file is no longer available.

### Pinboard

Besides single files in the chat, every agent, team members included, keeps a
**pinboard** for you: named lists of files that it creates, updates and tidies up while
the work goes on, for example "Episodes 6-10" with one text per episode. The pinboard
belongs to the agent, not to a chat: a new chat or a summary never hides a list, and a
list names the chat it came from and links back to it. A team member has its own
pinboard; its pins stay there.

- **Where you see it.** On a phone, the row under the chat header starts with a
  **Chat | Pinboard** switch: Pinboard shows as a pin with a number, which counts files
  that are new or changed since you last looked. The same row holds the chat's work
  goal, events, usage, **Talk** and **Browser**; tap the chat's title in the header for
  the chat list with **New chat**. A
  team member's chat has no extra row but a pin button in its header. On a computer, the
  header's **Pinboard** button docks the pinboard as a side panel beside the chat; the
  chat stays usable. Drag the divider between chat and pinboard to widen the panel (or
  focus it and use the arrow keys, Home and End); the chat keeps at least 360px, and a
  double-click returns to the default width. The browser remembers the width. **Pinboard** in the search (⌘K or Ctrl+K, also "Pinned files") and
  the link `/agents/<agent>/pinboard` open it; a chat link with `?pinboard=1&list=<list>`
  opens one list. When the agent pins or replaces a file, a card in the chat names the
  list and the files and opens it.
- **Lists and reading.** The pinboard shows open lists first and finished ones under
  **Done**. An entry marked **NEW** is a file whose content changed since you last
  opened it. Select an entry to read it: Markdown rendered as in the chat (at most
  512 KB; a larger text offers the download), videos and audio played inline, images in
  the image viewer, PDFs page by page with zoom as in the chat (at most 10 MiB; a
  larger one offers the download), HTML pages as described below, every other file as
  a download; **Download** in the reader's bar saves any file under its own file name. In the reader **Previous** and **Next** walk through the list one
  file after another and **Back to the lists** returns to where you were in the list.
  On a phone the file opens full screen, with its own bar (Back, the file, its list
  and place) instead of the chat's header and message field; on a computer it opens in
  the side panel. A file the agent rewrites while you read it shows its new version.
- **Links, not copies.** An entry points to a file in the agent's workspace or a
  project folder you granted it. AgentPier stores no bytes. Every time you open the
  file it is checked again by the rules of [files from agents](#files-from-agents)
  (no links, never `.git` or AgentPier's data, project still granted), so a file the
  agent rewrites keeps its entry and shows **NEW**, while a moved, deleted or swapped
  file, or one whose project grant you took back, shows **No longer available**
  (granting the project again brings it back). There is no 25 MiB limit; large videos
  seek.
- **HTML pages.** A pinned `.html` or `.htm` file of up to 10 MB (a gallery, a report)
  shows as the agent built it, in a frame inside the reader. Its scripts never run, and
  it cannot send forms, open windows or leave the frame. It uses only files from its
  own folder and the folders below it: PNG, JPEG, GIF and WebP images (no SVG), style
  sheets, fonts, video, audio and other HTML pages there; external addresses, hidden
  files and anything outside the folder stay blank. A link to another page or to an
  image opens it in the frame, so a picture wrapped in a link to its own file opens
  enlarged; **Back to the page** shows the pinned page again. Each opening of the page
  marks it seen.
- **What the agent can do.** Its `agentpier_pinboard` tool lists the lists, creates,
  retitles, reorders, archives, reopens and deletes a list, and pins (the same name
  again replaces that entry in place), or unpins a file. Each agent holds at most 50 open
  lists (finished ones do not count) with 100 entries each.
- **Only you.** Only you see and fill the pinboard, in the owner app. An agent refuses
  every pinboard action in a restricted user's chat and on a user's own agent, and the
  users' app has none.

### Agent cards

Where a text wall is the wrong shape, an agent puts an **agent card** into the chat
instead: a week's dinner plan with a **Swap** button per dish and a shopping list to
tick off, or a status board of hosts with figures, a load chart and **Check again**.
The agent describes the card with a fixed set of blocks and AgentPier draws it itself,
on a computer and a phone alike; an agent never sends HTML or scripts.

- **Blocks.** A heading, text, figures (with a green, amber or red tone), a table
  (each row may carry one button), a line or bar chart, a checklist, status tiles
  (ok, warning, problem, unknown), links (`http` and `https` only) and buttons. A card
  holds at most 20 blocks, 50 rows or items per block, 200 chart values and 32 KB.
- **Ticks are silent.** Ticking a checklist item saves it at once, on every open
  device, and starts no turn. With your next message the agent receives a short note
  of what you ticked or unticked on its cards since it last looked (the note is not
  shown as part of your message).
- **Buttons send a message.** A button sends its message as yours (the button's own
  text, else its label; a row's button adds the row, for example "Swap: Tue ·
  Lasagne") and starts a turn; the agent usually answers by updating the same card.
  Buttons wait while the agent works, and a press whose message cannot be sent is
  taken back. Hover a button to see the message it sends. A button never sends a chat
  command: an agent cannot make one start with `/` or `!`.
- **Updates move the card.** An updated card moves to the end of the chat, where you
  are, and shows its version and time; its old place keeps a line "… was updated –
  shown further down" that leads to it. A chat keeps its newest 30 cards open; older
  ones stay visible but closed, up to 100 cards in all. An agent creates at most 30
  new cards in a chat an hour and otherwise updates one. Cards of an archived chat
  cannot be changed.
- **Who writes cards.** The agent's own chat turns, and its routines and hooks in
  exactly the chat they deliver to. On a shared agent a card goes only into the chat
  of the person the run belongs to, and only that person ticks and presses it; you see
  it under her opt-in like the rest of her chat. Team members and other chats never
  write cards. A card created in a turn from Telegram, or by a routine that delivers
  to Telegram, also arrives there as plain text (title and a short line per block);
  updates do not, so buttons and hook refreshes never flood Telegram.
- **What the agent can do.** Its `agentpier_card` tool creates a card, updates an
  open card of the same chat (a checklist item the update leaves unticked keeps your
  tick) and reads one card or lists the chat's cards. Pinning a card to the pinboard
  is not possible yet.

## Users

**Settings › Users** adds other people who chat with agents. They sign in to
the same AgentPier with their own username and password and see a slim app: **My
agents**, their chats, their agents' settings within their level, and **Account**
(Change password, whether you may read their chats, their devices' notifications,
Sign out). They never see sessions, pipelines, projects or system settings.

- **Add user** asks for a display name, a username and a first password (12 characters
  or more). A user's page offers **Reset password** (signs out all of their devices),
  **Sign-in allowed** (off asks first, then signs them out and removes their reminders, routines and Telegram bots for good),
  **Owner may read chats** (they see it in their app; it applies from now on, never to
  older chats), their agents with a level each (**Chat only**, **Personalize**,
  **Extended**), **Add agent for this person**, **Add to a shared agent** and **Delete
  user** (choose whether their own agents are archived or kept under your account;
  their private chats go unless you may read them). Agents of users are archived,
  restored and deleted like your own ([Archive and delete](#archive-and-delete)).
- An agent of users is **own** (one user) or **shared** (several users, each with their
  own chats; memory, profile (USER.md) and browser are shared, and their chat says so:
  what is written in any of its chats, also word for word, can be carried into the
  shared memory that all its users and you read, by the agent's own notes, the memory
  step before a summary and dreaming).
  Create one from **New agent** with **For whom?** set to the person in the wizard's first step, or with **Add agent for this person** on the user's page. On the agents page and
  in the sidebar they appear under **Agents of users**. You open your own chat with a
  shared agent (**Open my chat**), never a user's; a user's own agent opens its
  settings, where its notes and browser stay hidden until you may read them and then
  show read-only; its reminders and routines are the user's. A user's chat you may
  read shows read-only, without composer, **New chat**
  or chat actions.
- Their **Capabilities** and **Access** tabs show "Locked for agents of users: they
  cannot run programs on this computer." instead of shell, the visible browser window
  (their browser runs headless), SSH, secrets, GitHub, pipelines, coding and teams; the
  **Shopping** switch stays off and says "Agents of users never shop." Their
  **Channels** tab shows **Telegram for other people** as locked; on a user's own agent
  it offers no bot of yours either and says its user connects its bot in their app.
  **Access › Projects**, a project's **Agents** section and **Add folder** offer
  project folders only, **Read** or **Read and write**, never coding. **Access › Who uses this agent** sets each user's level and, on a
  user's own agent, the **Released capabilities** an Extended user may switch; a shared
  agent's capabilities stay yours.
- In the user's app, **Personalize** edits name, picture (an emoji) and personality and
  instructions of their own agent, and their reminders and notes; **Extended** adds the
  released capabilities and Telegram (after **Disconnect** they may connect the same
  bot again or another one). A shared agent stays yours at every level. Users
  watch and take over their own agent's browser, a shared agent's only while one of
  their chats drives it.

The [Users](users.md) guide covers users as a whole: levels, privacy, sign-in from the
home network or tailnet, deletion and backups.

Server details: [Agents of restricted users](assistant-gateway.md#agents-of-restricted-users)
and [Private chats of restricted users](assistant-gateway.md#private-chats-of-restricted-users).

## Security notes

- Agents run as your operating-system user. **Shell access** works with your logins,
  files and keys and is not sandboxed; the optional [nono sandbox](sandbox.md) applies
  to CLI sessions only.
- An Android device you assign to an agent reaches the network and the host's
  loopback like a shell on the host, and what it shows is untrusted content
  ([Android devices](devices.md#what-a-device-can-reach)).
- Secrets you grant an agent are readable by it, and a shell can also change the file
  that holds them. Grant tokens with the fewest rights needed ([secrets](secrets.md)).
- Model provider keys are readable by an agent with shell access unless the
  [key vault](providers.md#provider-keys-in-the-key-vault) holds them; then agents call
  their models through AgentPier's model door with an access token and never see the
  key. The copy of an OpenRouter key that Perplexity web search keeps in vault mode
  stays readable ([search provider](assistant-gateway.md#search-provider)).
- The bot tokens of agents' own bots, the Deepgram key and the Brave Search key are
  readable by an agent with shell access unless the
  [key vault](ssh-access.md#service-keys-in-the-vault) holds them; then agents use
  Telegram, voice-note transcription and Brave search through AgentPier's service
  door with the same access token, each only for what it is granted (a Hermes agent on
  Brave searches through AgentPier's `agentpier-brave` backend), and never see the
  key. A key that moves restarts the agent service and applies each Hermes agent once.
- Local (stdio) MCP servers run commands on the host; AgentPier asks before you bind
  one.
- A bot for other people lets them use what the agent remembers and its web tools and
  remote MCP servers.
- A lead's questions and tasks run without approval and use its members'
  capabilities.
- **Coding sessions** let an agent start coding CLIs in a project with the CLI's
  default launch mode (Codex `yolo`), without an approval per start in your own
  messages, team tasks and result follow-ups, session wake turns, routines and hooks
  with **Coding**. Starts relying only on a lead's shared access still require approval.
  Those sessions run as your operating-system
  user like any session you start; the agent reads their replies as untrusted data. Grant the
  switch only for projects where you accept that, and see [coding
  sessions](assistant-workflows.md#coding-sessions) for worktrees, escalation and revoking.
  Agents of restricted users never get the tool.
- Leads and their temporary members work unattended. Content they read can steer a
  lead into granting its members more (never more than it has itself) and a member
  into using what it was granted; with **Team members may use shell and SSH** on,
  that can include the lead's shell level and SSH accesses. Every grant is shown in
  the chats and on the team card, and later shell or SSH grants wait for you.
- Agents of restricted users run under a hard lock: no shell, SSH, Git or GitHub,
  email, coding, teams or OpenClaw session tools (which would reach the agent's other chats,
  on a shared agent the other users'), and no visible browser window. You can give
  them project folders (files only) and MCP servers you registered. Local (stdio)
  servers run commands on the host for those users too, so bind them only where you
  would accept that. With **Read and write** such an agent never changes tool
  configuration in the folder (`.claude/`, `.codex/`, `.opencode/`, `opencode.json`,
  `.vscode/`, `.mcp.json`, `.envrc`, `mise.toml`, Git hook managers and similar) or the instruction
  files your coding CLIs load (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), but it can change any other file, including
  scripts, `package.json` or Makefiles that you or your coding sessions run later.
  Give write access only to folders whose content you do not run unchecked. See
  [Agents of restricted users](assistant-gateway.md#agents-of-restricted-users).
- A restricted user's chats are private. You read them, and her own agent's memory,
  files and browser, only after you switch on **Owner may read chats** for her. Chats
  count from that moment on; her own agent's memory, files and browser become readable
  in full, older entries included. You only watch her agent's browser: its live view
  offers no **Take over**, start, tab choice or follow, and its toolbar only shows the address. She sees that it is on, in her
  chats and in her agent's browser view. On a shared agent you see its
  settings and shared memory, never other users' chats. See
  [Private chats of restricted users](assistant-gateway.md#private-chats-of-restricted-users).
- Web pages can contain instructions meant to mislead an agent; switch on web tools
  only for agents whose other tools you would trust with that.
- **SSH accesses** set to **Trusted** run commands without asking. Commands the agent
  derives from web pages, documents, MCP results or remote output could therefore run
  without your confirmation; keep **With approval** for hosts where that matters.
  **Trusted** also covers routines and hook runs, and with shell access plain ssh to
  those hosts, which the SSH agent cannot tell apart by run. SSH for agents is
  convenience scoping under your user account, not a sandbox: an agent with **Full
  access** shell can read AgentPier's SSH key files, other agents' SSH environment and
  connect to their SSH agents.
- **Email** content is untrusted. A mail can try to mislead the agent, but it can
  never allow a send: without a matching recipient rule only the card's **Send**
  button sends. Keep recipient rules to addresses and domains you would send anything
  to ([Email for agents](mail.md)).

See [SECURITY.md](../SECURITY.md) for the reporting policy and the full trust model.

## Troubleshooting

- **Agents › Runtime › Agent service** shows whether the service runs and
  whether the agents' configuration is synchronized; **Technical details** shows the
  runtime version and more. Restart the service there if it does not become ready.
- **Agents › Runtime › Function** shows an **Agent diagnostic** when agents
  could not be switched on or started.
- An agent whose model connection was deleted shows a hint in its chat header; choose
  another connection on its **Identity** tab.
- An agent marked **Couldn't start** could not start in the agent service, usually
  after the service stopped uncleanly. Its chats say so and offer **Restart agent
  service**, which brings it back; messages sent to it meanwhile are not delivered
  (see [degraded agents](assistant-gateway.md#degraded-agents-agentpier-238)).
- After a rollback to an older runtime, some features stay off until the qualified
  version runs again ([runtime updates](assistant-runtime-updates.md)).
