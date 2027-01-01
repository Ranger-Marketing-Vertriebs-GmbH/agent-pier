# AgentPier

**Your coding CLIs and personal agents, on your own machine.**

Self-hosted workspace for coding CLIs (Codex, Claude Code, OpenCode) and persistent
personal agents. Native terminals and chat on desktop and phone, reviewed pipelines,
and agents that work as a team.

[Deutsch](README.de.md) · [Docs index](docs/README.md) ·
[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE)

![A split view with a Claude Code terminal, a Codex session chat and an agent chat side by side](docs/screenshots/split-view-desktop.png)

<img src="docs/screenshots/agentpier-agent-chat-phone.png" alt="An agent chat on a phone" width="260">

## What you get

- **Start page:** what runs and what needs you at a glance: questions, approvals and
  host problems first, sessions with their state, CPU and RAM, agents, the latest
  pipeline runs, a live system status and your tools, with filters and search for long
  lists ([start page](docs/system-status.md#start-page)).
- **Plan limits:** how much of its plan each Claude Code and Codex account has used, when
  it resets and whether it lasts until then ([plan limits](docs/system-status.md#plan-limits)).
- **Native CLI sessions:** real tmux-backed terminals with each CLI's own login,
  models and prompts, plus a chat view that shows replies while they are written,
  [stops an answer](docs/chat-observability.md#stopping-the-answer-itself) on a click,
  completes the CLI's own slash commands, skills and plugin commands, recovers on the
  phone and takes dictation, and a Changes tab to review the working tree and send
  comments to the agent ([changes guide](docs/diff-review.md),
  [slash commands](docs/native-chat-delivery.md#slash-command-completion),
  [live updates](docs/native-chat-delivery.md#live-chat-updates),
  [reload and resume](docs/session-reload.md), [mobile delivery](docs/mobile-delivery.md),
  [dictation](docs/assistant-gateway.md#live-dictation-in-the-chats)).
- **Control Room** sits below Inbox and shows Autopilot orders across projects. Open a new order to discuss its brief in a regular coding session. Invoking Composer for a specific brief in an existing Git project session also adds the order here and keeps the same chat. Follow the live batch plan, answer questions in that session, and open linked pipeline runs. Each order has separate implementation and merge permissions, both off by default. See [Autopilot orders](docs/autopilot-orders.md).
- **Inbox:** every CLI question and approval, pipeline gate and agent request that
  waits on you, with live counts, answered in place or in one list; Claude Code
  approvals offer Always allow per account and show plans before you approve them
  ([inbox](docs/inbox.md#claude-code-approvals-and-plans)). CLI approvals can be
  remembered for a session or project, and read-only commands such as `git status`
  never ask ([remembered approvals](docs/inbox.md#remembered-and-default-approvals)).
- **Quick open:** ⌘K (macOS) or Ctrl+K, or the search button on a phone, finds
  sessions by name, project, CLI or account, projects, agents and their chats, pipeline
  runs and definitions, inbox items, every page and setting, and actions such as **New
  session**, **Start run** and **Open inbox**; typos still match, recent results come
  first, and a restricted user finds only their own agents
  ([UI guide](docs/ui-guide.md#sidebar-menu-and-search),
  [screenshot](docs/screenshots/search-desktop.png)).
- **Split views:** show up to six sessions and agent chats side by side in a window wider
  than 1150 px; create a view with **+** in the sidebar group **Views** or by dragging a
  second item onto a session or an agent chat, split, replace, move and resize panes by
  drag and drop, and keep views saved on the host ([views](docs/views.md),
  [screenshot](docs/screenshots/split-view-desktop.png)).
- **Pipelines with review:** reusable profiles, isolated Git worktrees, parallel
  reviewers whose verdicts are joined, bounded review loops, checks, a risk gate for sensitive paths, a token budget per run, a run queue per project with a concurrency limit, schedules that start a pipeline at a time of day, and human approval,
  line comments on a run's changes that go back with the gate's feedback, and a
  finished run sent back to a chosen stage with them,
  plus a built-in software factory from spec to pull request
  ([pipelines](docs/pipelines.md#software-factory)). The sidebar’s **Active pipelines** group lists runs awaiting your decision first.
- **Delete a project:** the owner deletes a project and its folder from disk after a check that blocks on running sessions, runs and processes and warns about unsaved Git work, or removes a project whose folder is gone from AgentPier ([projects page](docs/memory.md#deleting-a-project)).
- **Tickets:** a project's **Tickets** tab lists open GitHub issues and Plane work items,
  starts one as a session or a pipeline run, marks it "In progress" and shows it on the
  session or run, or starts several as a sequence that AgentPier works through one at a
  time, watching each pull request until it is merged, asking for fixes and, when
  allowed, merging it. Label rules add every ticket with a label to that sequence on
  their own ([ticket sources](docs/ticket-sources.md)).
- **Agents and teams:** persistent agents organized into [lasting groups](docs/agents.md#agent-groups), with team members staying under their lead; leads ask and delegate to their
  members on request, by suggestion or on their own and share their project folders,
  coding projects and MCP servers with them or set up routines on them that report
  back, named groups of permanent members that take one task in parallel and whose
  results the lead sums up once, members that agree among themselves and report to
  their lead, Agency agents
  as templates for
  agents and members, work goals that keep an agent going until the job is done, a thinking level, fast mode and fallback models per agent ([model behaviour](docs/agents.md#model-behaviour)), optional nightly dreaming that tidies each Hermes agent's memory, an optional memory wiki an OpenClaw agent keeps from its notes and you read ([memory wiki](docs/agents.md#capabilities)), an optional semantic memory search that lets OpenClaw agents find notes by meaning with a local embedding model, nothing leaving the computer ([semantic memory search](docs/agents.md#semantic-memory-search)), the tokens and, where the model has a price, the cost each OpenClaw agent and chat used ([usage](docs/agents.md#usage)), hooks that let monitoring and other systems wake an agent, with @-mentions, Telegram, skills (bundled ones plus an owner-managed skill catalog with a scan before every install, and skills an agent learns itself where you switch that on), routines, check-ins, files in both
  directions, a pinboard where the agent keeps lists of files for you to read, watch and review ([pinboard](docs/agents.md#pinboard)), interactive cards such as a meal plan to tick off or a status board ([agent cards](docs/agents.md#agent-cards)), images created through ChatGPT, hands-free talk mode that sends what you say and reads the reply aloud ([talk mode](docs/assistant-gateway.md#talk-mode)), PDFs read with the agent's own model (or an optional fallback), read or read-and-write access to project folders and GitHub through your
  token profiles, new projects they create themselves, and coding sessions they start and steer themselves in their own worktrees, escalating questions to you and deleting their stopped sessions ([agents](docs/agents.md), [coding sessions](docs/assistant-workflows.md#coding-sessions)).
- **Users:** add family members who sign in with their own password and chat
  privately with their own or shared agents, locked away from shell, coding and the
  rest of your workspace; you read their chats only when you switch it on
  ([users](docs/users.md)).
- **Central MCP servers:** add a server once and bind it to agents and to your coding
  CLIs, with OAuth sign-in from AgentPier and per-agent folders for local servers;
  the reverse-engineering server REA installs with one click, including Ghidra, a JDK
  and Frida ([MCP](docs/mcp.md), [managed REA](docs/mcp.md#managed-rea)); Craft Anything,
  a second analysis tool in restricted mode, installs the same way
  ([managed Craft Anything](docs/mcp.md#managed-craft-anything)); a session gets either
  only when you switch it on under **New session › Extensions**
  ([granted per session](docs/mcp.md#rea-and-craft-anything-per-session)); the **Craft Anything** page
  then lets it rebuild an app or website, also from screenshots, as a new
  project, with questions in your inbox, also started by your sessions and agents
  ([Craft Anything](docs/craft.md)).
- **SSH and SFTP:** SSH and SFTP hosts with a pinned host key (SFTP with a password
  or a key) that coding CLIs and agents use, with approvals for changes and deletes,
  whole-folder transfers, syncs and live activity rows; coding sessions reach their
  hosts only with plain `ssh <alias>`, `scp`, `sftp`, `rsync`, `git` and tunnels through
  their own SSH agent, which keeps the key in AgentPier, and so do agents with shell
  access for their trusted hosts; agents can propose a new SSH access that you confirm
  after checking its host key ([SSH](docs/ssh-access.md),
  [plain SSH](docs/ssh-access.md#plain-ssh-from-coding-sessions),
  [plain SSH for agents](docs/ssh-access.md#plain-ssh-from-agents),
  [SFTP](docs/sftp-access.md)).
- **Previews:** coding sessions and agents open their dev server or SSH tunnel as a link
  in your browser through AgentPier, with its own port from a configurable range, reachable
  locally, over Tailscale and in network mode, for the signed-in owner only
  ([previews](docs/previews.md)).
- **Android devices:** emulated Android phones on the host (Google's Android Emulator,
  macOS on Apple silicon and Linux x64 with KVM), installed with one click and created,
  started, reset and deleted under **Devices** in the menu, within
  limits you set. Coding sessions you assign a device to (in **New session** or under
  **Android devices** in the session) and agents you assign one to (on the
  **Devices** page or in the agent's settings under **Access › Android devices**) look at it, operate it, install and
  start apps, open URLs and read logs through their AgentPier tools; a lead agent can
  pass a device on to a team member for a task. You watch a device live, one click
  from the agent's chat or the session, and take it over to tap, swipe and type
  yourself, also when an agent or a session asks you to. Real Android phones work the
  same way: plug one into a Mac or Linux computer, pair that computer under **Devices ›
  Computers** with one command, and add the phone for agents and sessions to use. A
  paired Mac with Xcode also offers its iOS Simulators: add the ones it has, or let
  AgentPier create its own there. With your paid Apple developer account in Xcode, it
  offers the iPhones connected to it by cable as well, for use only
  ([Android devices](docs/devices.md), [phones on other computers](docs/devices.md#phones-on-other-computers),
  [iOS Simulators on a Mac](docs/devices.md#ios-simulators-on-a-mac),
  [iPhones on a Mac](docs/devices.md#iphones-on-a-mac)).
- **Browsers for coding sessions:** named browsers under **Browsers** in the menu, each
  with its own persistent profile, that coding sessions drive through their AgentPier
  tools: open pages, read them as numbered elements, click, drag, type and upload files
  from the working folder. Assign a browser to a project (every session you start there
  may use it) or to one session; one session uses a browser at a time. You watch it
  live and take it over to sign in yourself, and the session is told when you hand it
  back. AgentPier talks to the browser over a pipe only, so no other process can
  connect to it ([browsers](docs/browsers.md)).
- **Secrets:** named secrets, such as API tokens, that you grant to agents and coding
  sessions as a file, never as an environment variable ([secrets](docs/secrets.md)).
- **Email for agents:** IMAP/SMTP mailboxes (Gmail with an app password, or any other)
  that agents check for new mail, read, search (also inside PDF and Office
  attachments), sort and draft in, and whose attachments they save, attach and forward;
  a guided Gmail setup walks you through the app password; a mail goes out only after
  your approval in the chat, the Inbox or Telegram, or to recipients you allowed
  ([email](docs/mail.md)).
- **Shopping for agents:** agents with **Use a browser** and **Remember
  information**, team members and agents with their own Telegram bot included, find
  deals and electronics parts on Amazon and AliExpress, build carts for a project and
  buy with the shop accounts you signed in to, only after your yes in your own chat or
  a standing order you gave there. A switch per agent turns it off; agents of users
  never shop. The guard is the agent's instructions, not AgentPier
  ([shopping](docs/shopping.md)).
- **Connections:** model access (provider connections for OpenRouter, Z.ai, Azure OpenAI,
  local models with Ollama or llama.cpp and any compatible endpoint, and ChatGPT for agents),
  services for agents, MCP servers, SSH/SFTP accesses, email accounts, secrets and
  GitHub connections in one place, created once and granted where they are used, each with **Used by**
  ([providers](docs/providers.md)), plus ticket sources (Plane) for a project's **Tickets** tab. Native CLI accounts, skills, plugins and subagents
  are under **CLIs and extensions** ([shared CLI extensions](docs/shared-cli-extensions.md)).
- **Files and knowledge:** a file explorer that also plays audio and video, private artifacts, shared project memory
  and AgentBus between sessions ([files](docs/file-explorer.md),
  [artifacts](docs/artifacts.md), [memory](docs/memory.md),
  [AgentBus](docs/agentbus-integration.md)).
- **Sessions and agents talk:** a coding session may ask and tell your agents, and
  agents may write to granted sessions, within budgets you control
  ([guide](docs/session-agent-talk.md)).
- **Mods:** a coding session started with **Write and submit AgentPier mods** writes a
  small mod for AgentPier, such as reminders that wake a session or a page of quick
  notes with a button next to the chat input; it runs only after you approve it on the
  **Mods** page, as its own process with the permissions you saw, and its web part in
  your browser ([mods](docs/mods.md)).
- **Phone-first:** install as an app, push notifications, and delivery and upload
  recovery ([notifications](docs/notifications.md), [mobile recovery](docs/mobile-recovery.md)).
- **Operations:** backups, updates with Stable and Preview channels, an activity log,
  and a system status with disk, CPU and RAM on the start page, AgentPier's own share,
  a low-disk warning and cleanups for old update backups, transcripts and agent
  dependencies ([backups](docs/backups.md),
  [release channels](docs/release-channels.md), [system status](docs/system-status.md)).

## Requirements

- macOS 14 or later (Apple Silicon or Intel), or Linux on x64 or arm64. Intel Macs are supported, but the full native agent qualification covers Apple Silicon and Linux only.
- Node.js `^24.22.1 || >=26.12.1` (24.22.1+ or 26.12.1+; Node 22, 23 and 25 are not supported; bundled in release packages), Git, tmux and OpenSSH 8.9 or newer.
- Optional: Tailscale for remote access, and a Chromium-based browser for the agents'
  browser tool (Brave or Chromium for visible agent browser windows; AgentPier can
  install a managed Chrome for Testing for them with one click).
  Private network access for all agent browsers is an explicit owner opt-in; see
  [browser isolation](docs/assistant-gateway.md#browser-isolation).
- At least one coding CLI or model provider. Provider accounts and their costs are
  your own.

## Install

New here? Watch the whole setup, from an empty Mac to a coding agent on your phone, step
by step: [video walkthrough](https://www.youtube.com/watch?v=SxCumVc7Xhg) (9 minutes).

**macOS or Linux (Debian, Ubuntu), install script.** Installs prerequisites and the
login service; on Linux a systemd user service that starts at boot without a login:

```sh
curl -fsSL https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/latest/download/install-agentpier.sh | sh
```

**macOS, Homebrew:**

```sh
brew install ranger-marketing-vertriebs-gmbh/tap/agentpier-installer && agentpier-install
```

Both open AgentPier at **http://127.0.0.1:4380**; if that port is taken, the installer asks for a free one or takes `--port`. Options:
[installation guide](docs/installation.md#one-command-installation-on-macos), for
Linux [one-command installation on Linux](docs/installation.md#one-command-installation-on-linux).
Other Linux distributions install a release package with
`sh scripts/install.sh --archive <package> --service` from a checkout; see the
[Linux guide](docs/linux.md) and the
[exact commands](docs/operations.md#installer-and-exact-commands). Afterwards
`agentpier --help` lists the server commands, such as `agentpier tailscale`; where
your login shell lacks `~/.local/bin` (zsh on macOS), the installer adds it to
your shell profile unless you pass `--no-path-change`
([commands](docs/installation.md#commands-of-a-one-command-installation)).

**From source (macOS or Linux):**

```sh
git clone https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier.git
cd agent-pier
npm ci
npm run build
npm start
```

## First steps

1. Open **http://127.0.0.1:4380** and create the workspace user. Later visits need the
   [login](docs/login.md). Finish this before you share access. If you turn on network
   mode first, the form also asks for a one-time setup code: `agentpier setup-code`
   (`npm run setup-code` in a source checkout) prints it on the AgentPier computer ([installation](docs/installation.md#first-setup-in-network-mode-the-setup-code)).
2. Open the sidebar **Menu** (group **Set up**): sign in to a coding CLI under
   **CLIs and extensions › Accounts**, or add a provider connection under
   **Connections › Model access**. Missing CLIs can be installed from the overview or
   under **CLIs and extensions › Installation**. **Search** (⌘K or Ctrl+K) finds every
   session, project, run, page, agent and action, also by its old name.
3. Choose **+** in the sidebar's **Sessions** group (on a phone, **+ › Session** in the
   header), pick a CLI, an account and a project folder, and start. Next time the
   dialog preselects the CLI, account and folder you last started with. Without such a
   choice it prefers an account AgentPier manages over the **Local** account, which
   uses this computer's own CLI login and settings. The native terminal
   handles CLI logins and menus; the chat shows the saved conversation. While an
   account's sign-in session is still open, no other session of that account starts:
   the dialog names the sign-in session and offers **Stop the sign-in session**.
4. Optional: open **Agents** from the **Menu**, choose **Enable agents** and create one
   with **New agent** ([agents guide](docs/agents.md)).

Choose German or English under **Settings › General › Language**.
Stopping the web server leaves CLI sessions running; stop a session in the interface
to end its CLI process.

## Update

Installed versions update under **Settings → Operations → Updates**, on the
**Stable** or **Preview** channel ([release channels](docs/release-channels.md)). A
failed start returns to the previous version. Coding CLIs update from the overview
([CLI updates](docs/cli-updates.md)); a CLI AgentPier installed cannot start sessions
below its minimum version until it is updated, and a running session on an older CLI
says so in its chat, with the way to update it. OpenCode must be version 2.7.0 or
later; OpenCode 1 is not started, and AgentPier copies its data before OpenCode 2
first uses it ([moving from OpenCode 1](docs/cli-updates.md#opencode-2)). A source
checkout updates with `git pull`,
`npm ci` and `npm run build` ([updating](docs/installation.md#6-updating)).

> **Upgrading from 1.x**
>
> - There is no rollback to 1.x after the update, and backups made by 2.0 cannot be
>   restored on 1.x. Take a backup before updating if you might go back.
> - Sign in again once to OAuth MCP servers used from managed Codex accounts.
> - Lead agents now ask and instruct their members without an approval prompt.
> - Settings moved: shared credentials are under **Connections**, CLI accounts and
>   extensions under **CLIs and extensions**, the agent service under **Agents ›
>   Runtime**, the rest in the Settings tabs; old links still work.
> - Backups copy CLI profiles by allowlist, include histories (AgentPier's sessions,
>   chats and AgentBus messages, and CLI histories) only encrypted with a passphrase,
>   and restored hook scripts need `chmod +x` again.
>
> Details: [Upgrading from 1.x](docs/installation.md#upgrading-from-1x).

## Guides

The [docs index](docs/README.md) lists every guide.

| Area    | Guides                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use     | [Inbox](docs/inbox.md) · [Views](docs/views.md) · [Providers](docs/providers.md) · [Pipelines](docs/pipelines.md) · [Tickets](docs/ticket-sources.md) · [Files](docs/file-explorer.md) · [Artifacts](docs/artifacts.md) · [Previews](docs/previews.md) · [Browsers](docs/browsers.md) · [MCP](docs/mcp.md) · [SSH](docs/ssh-access.md) · [SFTP](docs/sftp-access.md) · [Email](docs/mail.md) · [Shopping](docs/shopping.md) · [Secrets](docs/secrets.md) · [Notifications](docs/notifications.md) |
| Agents  | [Agents](docs/agents.md) · [Users](docs/users.md) · [Workflows](docs/assistant-workflows.md) · [Model connections](docs/assistant-model-connections.md) · [Runtime updates](docs/assistant-runtime-updates.md)                                                                                                                                                                                                                                                                                    |
| Operate | [macOS](docs/installation.md) · [Linux](docs/linux.md) · [Remote access](docs/remote-access.md) · [Backups](docs/backups.md) · [Operations](docs/operations.md) · [System status](docs/system-status.md) · [Sandbox](docs/sandbox.md)                                                                                                                                                                                                                                                             |
| Develop | [Architecture](docs/architecture.md) · [UI guide](docs/ui-guide.md) · [Settings pattern](docs/settings-pattern.md) · [Testing](docs/testing.md) · [Frontend](web/README.md) · [Contributing](CONTRIBUTING.md)                                                                                                                                                                                                                                                                                     |

## Data and security boundaries

AgentPier is a trusted personal workspace, not an isolation boundary between users.
Its data lives in `.data/` for a source checkout and in
`~/Library/Application Support/AgentPier` for a macOS installation
(`~/.local/share/agentpier` on Linux). The data holds
credentials, profiles, session metadata and conversations with private file
permissions, but is not encrypted at rest. On macOS that includes the login of a
Claude Code account with a separate profile: it is a file in the account folder, not a
keychain item, so sandboxed sessions can use it
([details](docs/sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). The login protects the web workspace;
[remote access](docs/remote-access.md) explains Tailscale Serve and the network mode.
Over Tailscale, the pages answer only devices signed in to your tailnet; the MCP
endpoint, agent hooks and device bridges also serve tagged devices. Tailscale Funnel is refused
everywhere.
[Users](docs/users.md) you add reach only their own app and their agents' chats, never
your workspace, files or settings; the operating-system user and its data stay yours.

Coding CLIs and agents run as your operating-system user. The optional
[nono sandbox](docs/sandbox.md) confines CLI sessions only, not agents. An agent with
shell access works with your logins, files and keys; local MCP servers run commands
on the host; an agent's own Telegram bot answers the people you allow; and a lead
agent's questions and tasks run on its members without approval. See
[SECURITY.md](SECURITY.md). Managed SSH private keys, SFTP passwords, the passwords of
agents' email accounts, the tokens of GitHub connections, the API keys of provider connections, an account's own OpenRouter
or Z.ai key, the API tokens of Plane
connections, Telegram channels and talk mode's voice, the agents' bot tokens,
Deepgram key and Brave Search key, and the header values and OAuth logins of remote
MCP servers are files they can read, unless
you set up the optional [SSH key vault](docs/ssh-access.md#ssh-key-vault): a service
under its own system user that holds them, only signs with the keys, signs in to SFTP
and mail servers itself and sends the requests that need a token itself (sessions and agents
use GitHub and their model providers, and agents their bots, speech recognition and
Brave search, through a broker in AgentPier, and the coding CLIs and agents reach such
MCP servers through AgentPier's MCP proxy; the vault renews such OAuth logins itself),
so sessions and agents cannot read a key, password or token the vault holds. The
ChatGPT login for agents stays a file. The keys of CLI accounts
that use the CLI vendor's own API (Anthropic, OpenAI) stay files. From vault protocol 10 the vault answers only callers that present AgentPier's access key, which sandboxed sessions cannot read unless their working directory or sandbox profile covers the data directory; any unsandboxed process of your user can read that key
and can still use every key, stored SFTP or email password and token through the vault,
whatever was granted to it.

## Development

```sh
npm ci
npm run check
npx playwright install chromium webkit
npm run test:e2e
AGENTPIER_TEST_BROWSER=webkit npm run test:e2e
```

For frontend development, run `AGENTPIER_DEV=1 npm start` for the backend and
`npm run dev` in a second terminal. Vite serves on port 5173 and proxies `/api` and
`/auth` to the backend on 4380; `AGENTPIER_DEV=1` lets the backend accept that dev
origin. In a pipeline stage with a leased port block, both follow `AGENTPIER_PORT`
(see [Ports and browser sessions](docs/pipelines.md#ports-and-browser-sessions)).

Bug reports, documentation improvements and focused pull requests are welcome.
Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [testing guide](docs/testing.md)
and the [frontend architecture](web/README.md). Report vulnerabilities privately
using [SECURITY.md](SECURITY.md).

## License

AgentPier is licensed under [Apache-2.0](LICENSE). Bundled AgentBus retains its
[MIT license](vendor/agentbus/LICENSE). Dependencies and provider marks retain
their respective notices and rights; see [third-party notices](THIRD_PARTY_NOTICES.md).
