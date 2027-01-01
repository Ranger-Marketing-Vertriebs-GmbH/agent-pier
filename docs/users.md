# Users

AgentPier belongs to one owner. The owner can add **users**, such as family members,
who sign in to the same AgentPier with their own username and password and chat with
agents he sets up for them. A user sees a slim app of her own and never reaches the
owner's sessions, pipelines, projects, files or settings: not in the interface, not
through the API, WebSockets or live topics.

German copy calls them "Benutzer". The terms used below are fixed in the
[UI glossary](ui-glossary.md#users-and-their-agents).

## Add a user

**Settings › Users** lists the users (`/settings/users`, with `?user=<id>` for one user). **Add user** asks for a display name, a
username and a first password of at least 12 characters; hand it over safely. There is
no self-registration. Usernames must differ from the owner's and every other user's,
ignoring case; at sign-in the name counts exactly as it was created.

A user's page offers:

- **Reset password**: sets a new password and signs out all of her devices.
- **Sign-in allowed**: off signs her out at once, ends her reminders, routines,
  check-ins and Telegram bots, and her chats take no new messages. Her agents and chats
  stay. Turning it off asks first and counts what is removed; turning it on does not.
- **Owner may read chats**: see [Privacy](#privacy).
- **Agents**: her own and shared agents with her level each, **Add agent for this
  person** and **Add to a shared agent**.
- **Delete user**: see [Disable and delete](#disable-and-delete).

## The user's app

After signing in, a user sees **My agents** (with a greeting and her agents), the chats
with each agent, her agents' settings within her level, and **Account**: **Change
password**, whether the owner may read her chats, the notifications of her devices and
**Sign out**. The menu holds only **My agents** and **Account**. The user's **Search**
button (and ⌘K or Ctrl+K) finds only their own agents' chats, settings and memory,
these two pages and **Sign out** (which opens **Account**), from the agent list the user's app already reads; nothing of the
owner's is indexed. The user's app makes HTTP
requests only to `/auth` and `/api/me`; an owner address opened in it shows "This page
does not exist here." It also opens four WebSockets outside `/api/me`, each admitted
after the session check by `server/http/socket-access.js`:

- `/api/assistant-conversations/<id>/stream`: the live chat, only for a chat that is
  hers.
- `/api/assistants/<id>/browser-stream`: the agent's browser view, for her own agent,
  and for a shared agent only while her own turn drives its browser. Otherwise her
  **Browser** page says why: the agent has no browser, nobody's turn used it within
  the last ten minutes, or someone else's turn drives it (the owner's own chat
  included) or the owner holds it. When she hands the browser back after taking it
  over (or leaves it for ten minutes) and the agent had tried it meanwhile, her chat
  shows an event line and the agent continues its browser task with her project
  folders and its own files as after her own message; it writes no memory and lists,
  creates or changes no reminder or routine until she writes again ([Agents of restricted users](assistant-gateway.md#agents-of-restricted-users)).
- `/api/dictation/stream`: dictation through the owner's Deepgram connection; not as a
  turn of [talk mode](assistant-gateway.md#talk-mode), which is the owner's alone.
- `/api/live`: the live channel. Over it she subscribes only her own `me.*` topics,
  which push what her `/api/me` routes answer her: her agents (`me.agents`), her
  account (`me.account`), her approvals (`me.approvals`) and, for each of her agents,
  her chat list (`me.chats:<agentId>`), her bot at Extended (`me.telegram:<agentId>`) and her
  reminders (`me.reminders:<agentId>`). Every other topic, and an agent that does not
  serve her, answers like an unknown one; nothing of another user's or the owner's
  passes, also on a shared agent. Taking an agent away from her ends its topics at
  once, and signing her out closes the socket. Without the live channel her app reads
  those routes at intervals while it is visible.

Every other socket is refused like an unknown path (see [Login](login.md)).

**My agents** lists her agents in her own order. She drags an agent to another place
(on a phone: hold it for a moment, then drag), or uses **Move up** and **Move down** in
its ⋯ menu. The order is saved on the server for her alone (`PUT /api/me/agents/order`,
only with agents that serve her) and reaches her other devices through `me.agents`. The
owner's order of the same agents in his sidebar is his own and never changes hers
([agent order](agents.md#agent-order)). Deleting her removes her order.

## Levels

The owner sets a level per user and agent:

| Level       | German          | What the user may do                                                                                                                                                                |
| ----------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat only   | Nur chatten     | Chat, attach files, dictate, read the agent's settings and memory notes; see, pause and delete her own reminders and routines.                                                      |
| Personalize | Personalisieren | Also her own reminders and routines, on her own and on shared agents; on her own agent also name, picture (an emoji), personality and instructions, and deleting the agent's notes. |
| Extended    | Erweitert       | Also, on her own agent: switch the capabilities the owner released for her, and connect the agent's own Telegram bot for herself.                                                   |

On a shared agent, name, picture, personality, instructions and capabilities stay the
owner's at every level.

## Own and shared agents

An agent for users is either:

- an **own agent** (Eigener Agent): it serves one user. Its memory, files, browser
  profile, reminders and routines are hers. It stays with her: the owner can change
  her level and released capabilities, but not give the agent to someone else.
  Releasing a capability applies while the agent service keeps running, or leaves a
  pending restart when the service started without what it needs; her own switch
  never restarts it.
- a **shared agent** (Geteilter Agent): it serves several users. Each user has her own
  private chats with it, but its memory, profile (`USER.md`) and browser are shared
  with everyone who uses it, and its chat says so: what is written in her chat, also
  word for word, can be carried into the shared memory that all its users and the
  owner read. The shared memory takes notes from every chat (the agent's own notes,
  the last notes before a long chat is shortened, the memory step before **Summarise
  now**) and, for a Hermes agent when the owner switches dreaming on, from its nightly dreaming
  over all its chats, whose notes can quote chat lines word for word
  ([Dreaming](agents.md#dreaming)). Files sent in a chat stay with that chat: a turn
  in another person's chat cannot read or share them. Media OpenClaw keeps outside
  the chat's files (a photo from a Telegram chat, a large image, chat images an older
  version kept in `media/inbound/`, browser screenshots and created images in its
  media store) is closed to the file tools of every chat, and a file path typed into
  a chat, a reminder or a routine never loads an image by itself; the agent still
  sees an image in the turn it arrives with. Images a Hermes agent created under an
  older AgentPier move from its work folder into the chat they were shared in. The
  owner keeps a chat of his own with a shared agent (**Open my chat**).

A user's memory view (own and shared agents) shows dreaming's notes like other notes
and the **Dream diary** read-only; she cannot delete it. On her own agent the owner
sees neither, nor any other memory note, unless she switched on **Owner may read
chats** ([Privacy](#privacy)).

When the owner makes a shared agent one user's own agent, the files sent in
everyone else's chats with it are deleted (their messages show them as unavailable),
its browser closes the tabs that are still open, and the owner's reminders, routines
and Telegram bot on it end.

Create one in the new agent wizard with **For whom?** set to the person (first step), or with **Add agent for this person** on the user's page. Their levels and released capabilities are in the agent's settings under **Access › Who uses this agent**.
On the agents page and in the sidebar they appear under **Agents of users** within
their [agent group](agents.md#agent-groups), or **Ungrouped**. The owner
does not chat with a user's own agent.

Each agent holds several chats per person: **New chat** starts one, the ⋯ of a chat
offers **Rename**, **Archive** and **Delete**. The main chat cannot be archived or
deleted by hand (only the owner's [Restart main chat](agents.md#restart-the-main-chat)
replaces it); reminders, routines, check-ins and Telegram deliver into it
([Chats](agents.md#chats)).

Only the owner archives, restores or deletes an agent of users, own or shared, from
its settings (⋯ menu or **Overview › Manage**) or **Agents › Archive**. An archived
agent leaves its users' **My agents** and takes no turns until it is restored; a user
cannot archive, restore or delete an agent herself. **Delete permanently** removes it
with all users' chats on it ([Archive and delete](agents.md#archive-and-delete)).

## What stays locked

Every agent for users runs under a hard lock, whatever its stored settings say. It
never gets:

- shell access (`exec`, `process`) or SSH,
- Git and GitHub, coding grants or pipelines,
- email accounts ([Email for agents](mail.md)): not even the owner can grant them,
- teams (asks, tasks, proposals, membership),
- OpenClaw's session tools (access to its other chats),
- project memory,
- the visible browser window (its browser runs headless),
- a Telegram bot for other people,
- the built-in Shopping skill ([Shopping for agents](shopping.md)),
- on OpenClaw, skills of its own: **Learns its own skills**
  ([Capabilities](agents.md#capabilities)) is locked, because a learned skill is
  always visible to the agent and would bypass the skill list that limits what it
  reads. A Hermes agent keeps its skills in its own home, and the owner's switch works
  for it as for any agent. Users never see or change the switch.

The lock applies where the agent's tools are compiled, again when a tool runs, and at
every settings API. What the owner can still give an agent for users:

- **Project folders**, **Read** or **Read and write**, without coding. Tool
  configuration and instruction files that the owner's coding CLIs load (such as
  `.claude/`, `AGENTS.md`, `.envrc`) stay read-only, and so do the Git hook folders
  the repository uses and the files its instruction files import. Every other file stays writable,
  including scripts, `package.json` or Makefiles that the owner or his coding sessions
  run later: a user agent with **Read and write** can plant a command there that then
  runs as the owner's OS user. Give write access only to folders whose content you do
  not run unchecked.
- **MCP servers** he binds to the agent, local (stdio) servers after the usual
  confirmation.
- Web search, web fetch and the browser, memory, reminders and routines.
- **Skills** from the [skill catalog](agents.md#skill-catalog) and the bundled ones.
  The owner installs catalog skills and switches them on for users' agents, shared
  agents included (**Agent › Capabilities › Skills**). Users never switch skills, at
  any level, and cannot reach the catalog. A skill never brings back a tool the lock
  removed: on an agent for users it cannot run programs even if the skill names them.
- On a Hermes agent, **Mixture of Agents** ([Capabilities](agents.md#capabilities)):
  advisor models that receive the chat's text, the user's included. Users never see
  or change the setting; each advisor's answer appears in the chat as a step of the
  turn.
- Never a **Memory wiki** ([Capabilities](agents.md#capabilities)): only the owner's
  own agents keep one. The switch shows locked on a user's agent and on a shared
  agent, and an agent that is assigned to users loses it.
- Never **Usage** ([Usage](agents.md#usage)): tokens and cost are the owner's to see.
  Her app has no usage figure, not for her own agent or her own chats, and the
  owner's chat usage never covers a user's chat.

Details: [Agents of restricted users](assistant-gateway.md#agents-of-restricted-users).

## Privacy

A user's chats are private. The owner sees none of them, and on her own agent neither
its memory, its files nor its browser, unless he switches on **Owner may read chats**
for her. She sees this switch and its start in her app (**Account › Privacy**), and
every chat says so while it is on.

- Chats and their attachments count from the moment it is switched on, never earlier.
  A message she wrote before then stays hers with everything that answers it, also
  when it arrives later: the reply, files the agent shares for it and images it
  generates. Switching it off and on again starts a new period.
- Her own agent's memory, files and browser become readable in full, older entries
  included, as long as it is on. That includes dreaming's notes and the **Dream
  diary**, which can quote what she wrote in her chats, also before the switch was
  turned on ([Dreaming](agents.md#dreaming)). Switched off, the owner's memory view,
  reads and memory search of her own agent answer as if it had none.
- What the owner may read he only reads: no composer, no chat actions.
- The live steps of a running turn ([What the agent is doing](agents.md#what-the-agent-is-doing))
  follow the same rule: she sees them in her app for all her chats, he only for a turn
  that answers what she wrote since the switch was turned on. The hint that a chat is
  long, with **Summarize now** and **Hide**, is hers alone: he never sees it and cannot
  summarise her chat.

Approvals go to the person in whose chat they arise. Reminders, routines and push
notifications belong to the person who created them and her own devices
([Notifications](notifications.md)). The audit log shows who changed an agent's
settings ("by Anna"), never chat text.

## Reaching AgentPier

Users sign in on the same page as the owner:

- **Home network**: with network mode on (**Settings › Remote access ›
  Network › Network access**), anyone on the network reaches the sign-in. It has no TLS: no push
  notifications, no app installation, no dictation. Use it only in a trusted network.
- **Tailscale**: every member of the owner's tailnet reaches the sign-in through
  Tailscale Serve; AgentPier's own sign-in decides whether they are the owner or a user.
  Requests without a Tailscale identity (Funnel, tagged devices) stay refused, and the
  owner account can still only be created locally or from the owner's own Tailscale
  account (in network mode without Tailscale also with the
  [setup code](login.md#einrichtungscode-im-netzwerkmodus) while no users exist). See [Remote access](remote-access.md).

## Disable and delete

**Sign-in allowed** off signs her out and keeps her account, agents and chats, so
switching it on again lets her back in. Because the rest is lost for good, switching it
off opens a confirmation (**Block sign-in**) that names what goes and counts her
reminders, routines and check-ins and her Telegram bots
(`GET /api/users/:id/disable-impact`, owner only); switching it on applies at once. Nothing runs as her meanwhile: her reminders,
routines and check-ins end and her own Telegram bots are removed with their tokens, for
good. After she is enabled again she sets them up anew.
**Delete user** asks what happens to her own agents: **Archive** or **Keep under my
account**. Keeping them is offered only while **Owner may read chats** is on: a kept
agent becomes yours with her memory, `USER.md`, files and logged-in browser, so
without her opt-in her own agents are archived. Her private chats are deleted with her, unless the owner may read them; her
sessions, devices, reminders, routines and Telegram bots end. Shared agents stay and
simply lose her.

## Backups

[Backups](backups.md) include users like everything else. The public part holds the
user list without password salts, hashes or sessions. The password hashes go only
into the encrypted credentials part, so they come along only with **Include encrypted
credentials**. Her chats are private content and are archived only in backups with a
passphrase and history, encrypted.

A restore never brings back sessions: everyone signs in again. Restored without the
credentials, a user keeps her agents and settings but cannot sign in, and her chats are
not in such a backup: they come back only from a backup with a passphrase and history.
The restore report lists her as "User <name> (set a new password)" and
**Settings › Users** shows her as **Needs a new password** until the owner
uses **Reset password**.

## Updates and rollback

Users need data schema 2. The update migrates once; releases before it refuse the
migrated data, so take a backup with a passphrase before updating
([Release channels](release-channels.md#schema-history)). User accounts and their
sessions live in `users/users.json`, apart from the owner's `login/auth.json`, so an
older release never treats a user as the owner.

## Design

The decisions behind this feature are recorded in
[ADR 0004: Restricted users](adr/0004-restricted-users.md).
