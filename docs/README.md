# AgentPier documentation

Start with the [README](../README.md) for installation and first steps. Guides marked
_(German)_ are not translated yet.

## Use

| Guide                                                      | What it covers                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| [Inbox](inbox.md)                                          | Everything waiting on you, answered in one place                        |
| [Views](views.md)                                          | Sessions and agent chats side by side in split views                    |
| [Android devices](devices.md)                              | Emulated Android phones: installation, devices, limits, what they reach |
| [Browsers for coding sessions](browsers.md)                | Named browsers sessions drive, assignment, takeover and limits          |
| [Providers and accounts](providers.md)                     | Provider connections, native CLI accounts and model catalogs            |
| [Continue with another account](session-account-switch.md) | Moving a session to another account                                     |
| [Reload and resume](session-reload.md)                     | Restarting a session onto the current CLI and release                   |
| [Code changes in chat](chat-code-changes.md)               | Diffs and file changes shown in the chat                                |
| [Mobile delivery](mobile-delivery.md) _(German)_           | Sending messages from the phone and recovering them                     |
| [Mobile recovery](mobile-recovery.md)                      | Connection and upload recovery on phones                                |
| [App and notifications](notifications.md)                  | Installing the app, push notifications and devices                      |
| [File Explorer](file-explorer.md)                          | Browsing, editing, uploading and recovering files                       |
| [Session changes](diff-review.md)                          | Reviewing a session's diff, comments and Send to agent                  |
| [Pipelines](pipelines.md)                                  | Task profiles, review pipelines and runs                                |
| [Project memory](memory.md)                                | Project knowledge for sessions and agents; the Projects page            |
| [AgentBus](agentbus-integration.md) _(German)_             | Messages between sessions in the same project                           |
| [Sessions and agents talking](session-agent-talk.md)       | Grants, header, budget and late answers between sessions and agents     |
| [Artifacts](artifacts.md)                                  | Private pages published from sessions and agents                        |
| [Craft Anything](craft.md)                                 | Craft Anything rebuilds of apps and websites as new projects            |
| [MCP](mcp.md)                                              | AgentPier's MCP access for CLIs and central MCP servers                 |
| [Mods](mods.md)                                            | Server mods that sessions write and you approve; the reminder example   |
| [SSH accesses](ssh-access.md)                              | SSH keys and hosts, the key vault, Used by, last test, bulk actions     |
| [SFTP access](sftp-access.md)                              | SFTP hosts and file transfers for agents and coding CLIs                |
| [Secrets](secrets.md)                                      | Tokens for agents and coding sessions, delivered as files               |
| [GitHub connections](github-agents.md)                     | Tokens for clones and pull requests                                     |
| [Ticket sources](ticket-sources.md)                        | GitHub issues and Plane work items started from a project               |
| [Shared CLI extensions](shared-cli-extensions.md)          | CLI skills, plugins, marketplaces and subagents (Agency)                |
| [Codex context](codex-context.md)                          | Codex context windows and model status                                  |
| [Sandboxed sessions](sandbox.md)                           | The optional nono sandbox for CLI sessions                              |

## Agents

| Guide                                               | What it covers                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| [Agents](agents.md)                                 | User guide: agents page, wizard, settings tabs and teams                 |
| [Users](users.md)                                   | Family members, their agents, levels, lock and privacy                   |
| [Email for agents](mail.md)                         | IMAP/SMTP accounts, attachments, forwarding, grants and approvals        |
| [Shopping for agents](shopping.md)                  | Deals, carts and purchases with the owner's yes, guarded by instructions |
| [Agent workflows](assistant-workflows.md)           | Project access, coding tasks and routines                                |
| [Model connections](assistant-model-connections.md) | Models and ChatGPT accounts for agents                                   |
| [Runtime updates](assistant-runtime-updates.md)     | Updating and rolling back the managed OpenClaw runtime                   |
| [Gateway design](assistant-gateway.md)              | Design and limits of the managed agent service                           |
| [Hermes runtime](hermes-runtime.md)                 | What AgentPier writes into a Hermes agent's home, and its defaults       |

## Operate

| Guide                                              | What it covers                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Installation on macOS](installation.md)           | Installer, service, updates and [upgrading from 1.x](installation.md#upgrading-from-1x)       |
| [Linux](linux.md) _(German)_                       | Installation and service on Linux                                                             |
| [Remote access](remote-access.md) _(German)_       | Tailscale Serve and network mode                                                              |
| [Login](login.md) _(German)_                       | Workspace user, sessions and recovery                                                         |
| [Backups](backups.md)                              | What a backup holds, its format and restoring it                                              |
| [Operations and portability](operations.md)        | Storage, restore, moving hosts, release packages and installer                                |
| [System status](system-status.md)                  | The start page, disk, CPU and RAM, AgentPier's share, cleanups, low-disk and old-tmux notices |
| [Stable and Preview releases](release-channels.md) | Update channels and release candidates                                                        |
| [CLI updates](cli-updates.md)                      | Installing and updating the coding CLIs                                                       |
| [Installer distribution](homebrew-maintenance.md)  | Maintaining the installer release and Homebrew tap                                            |

## Design

| Document                                                    | What it covers                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| [Architecture](architecture.md)                             | Boundaries of the server, web app and features                |
| [UI guide](ui-guide.md)                                     | Design tokens, shared components and UI rules                 |
| [Settings pattern](settings-pattern.md)                     | The shared layout and save model of settings pages            |
| [UI glossary](ui-glossary.md)                               | Interface terms, action verbs and copy rules                  |
| [ADR 0001](adr/0001-optional-per-session-nono-sandbox.md)   | Optional per-session nono sandbox                             |
| [ADR 0002](adr/0002-managed-openclaw-assistants.md)         | Managed OpenClaw agents and visible agent teams               |
| [ADR 0003](adr/0003-agent-ssh-access.md)                    | SSH access for agents                                         |
| [ADR 0004](adr/0004-restricted-users.md)                    | Restricted users                                              |
| [ADR 0005](adr/0005-navigation-information-architecture.md) | Navigation: sidebar, menu, Connections, agent tabs            |
| [ADR 0006](adr/0006-assistant-runtime-port.md)              | Agent runtime port: OpenClaw and Hermes side by side          |
| [ADR 0007](adr/0007-runtime-descriptor.md)                  | Runtime descriptor: traits and runtime-owned UI               |
| [ADR 0008](adr/0008-session-browser-pipe-cdp.md)            | Session browsers speak CDP over a pipe only                   |
| [ADR 0009](adr/0009-ssh-key-vault.md)                       | SSH private keys in a sign-only vault                         |
| [ADR 0010](adr/0010-sftp-passwords-in-the-vault.md)         | SFTP passwords in the vault, used through a relay             |
| [ADR 0011](adr/0011-http-tokens-in-the-vault.md)            | HTTP tokens in the vault, used through a forwarder            |
| [ADR 0012](adr/0012-github-tokens-in-the-vault.md)          | GitHub tokens in the vault, used through a broker             |
| [ADR 0013](adr/0013-model-keys-in-the-vault.md)             | Provider keys in the vault, used through a model door         |
| [ADR 0014](adr/0014-agent-service-keys-in-the-vault.md)     | Agent service keys in the vault, used through a service door  |
| [ADR 0015](adr/0015-mcp-headers-in-the-vault.md)            | MCP header secrets in the vault, used through the MCP proxy   |
| [ADR 0016](adr/0016-oauth-logins-in-the-vault.md)           | MCP OAuth logins in the vault, renewed by the vault           |
| [ADR 0017](adr/0017-mail-passwords-in-the-vault.md)         | Email passwords in the vault, used through a mail login relay |
| [ADR 0018](adr/0018-vault-use-protection.md)                | Sessions leave the vault; it requires the server's access key |
| [ADR 0019](adr/0019-agentpier-mods.md)                      | AgentPier mods: owner-approved code, one process per mod      |
| [Coding CLIs](coding-clis.md)                               | CLI definitions, drivers and how to add a CLI                 |
| [Protocol adapter](protocol-adapter.md)                     | How custom endpoints are adapted to each CLI's protocol       |
| [Startup loading](startup-loading.md)                       | The startup screen shown before the app loads                 |
| [Chat observability](chat-observability.md)                 | Chat context, subagents, shells and stopping tasks            |
| [Native chat delivery](native-chat-delivery.md)             | How chat messages reach the native CLIs                       |
| [AgentBus broker](agentbus.md)                              | Broker and queue behind AgentBus                              |
| [Testing](testing.md)                                       | Test suites and the CI tiers                                  |
| [Design contracts](refactor/design.md)                      | The original architecture and completion contract             |

## Evidence

Qualification and validation logs record how a behavior was verified, with the versions
used at the time. They are not maintained as user guides.

- Agent runtime: [MCP clients](assistant-mcp-qualification.md),
  [memory](assistant-memory-qualification.md),
  [native interface](assistant-native-interface-qualification.md),
  [providers](assistant-provider-qualification.md),
  [releases](assistant-release-qualification.md),
  [routines](assistant-routine-qualification.md),
  [shell](assistant-shell-qualification.md),
  [Telegram bots](assistant-telegram-senders-qualification.md),
  [web tools](assistant-web-tools-qualification.md).
- MCP: [central servers in the CLIs](cli-mcp-qualification.md),
  [OAuth](mcp-oauth-qualification.md).
- Chat and sessions: [Chat model switch](claude-model-switch-validation.md),
  [direct chat TUI](direct-chat-tui-validation.md),
  [chat prompt guards](native-chat-prompt-validation.md),
  [session activity](session-activity-validation.md).
- [Audits](audits/2026-09-12-resolution.md), [research notes and spikes](research/)
  and [implementation reports](refactor/).
