# SSH access for agents

---

Status: agreed; implemented (off until the owner grants a host).

Date: 2026-10-16

---

## Context

Agents can already run shell commands, and an agent with full shell access can use the
owner's `~/.ssh`. The owner wants agents to work on servers they pinned in
**Settings → Access → SSH accesses** (now **Connections › SSH/SFTP accesses**) — with the key, the host-key pin, the grant, the
approval and the audit under AgentPier's control — and to decide per agent and per host
how much supervision applies.

## Decision

- **A bridge tool, not MCP.** `agentpier_ssh` is a tool of the `agentpier-teams`
  plugin. It calls AgentPier's loopback bridge, which knows the caller from the ledger
  attempt. The `agentpier-ssh` MCP server stays session-only, and agents get no key or
  host management.
- **Three modes per granted host.** `approval` asks for every command (Allow once or
  Deny, no "always"); `trusted` runs without a card in owner and paired-Telegram turns
  and in turns the lead delegated or asked; `routines` also runs in the agent's own
  routine runs. Forwarded content, member results, reminders, check-ins and unknown
  turns never reach SSH, and a routine may use only `routines` hosts. (Amended
  2026-10-29: two modes, see below.)
- **Digest-only audit.** `ssh.executed` and `ssh.denied` store the command's SHA-256
  and length, never its text or output. The text stays in the approval, in the
  agent's transcript and (amended 2026-10-23, up to 8 KiB) in a trusted run's action
  row, so its chat note can show the whole command. Settled rows store it with
  recognisable secrets redacted (best effort, `server/lib/secret-redaction.js`).
- **Only permanent agents.** Temporary members never hold grants; grants are never
  inherited from a lead; bots for other people refuse agents with grants. (Amended
  2026-10-17, see below.)

## Consequences

- **Residual prompt-injection risk of trusted modes.** A turn that read web pages,
  documents, MCP output or remote output can run commands on `trusted` hosts without a
  card. The mode picker warns about this; `approval` is the default. A taint-based
  downgrade through the plugin's `before_tool_call` guard is a possible follow-up.
- **Not a sandbox.** This is convenience scoping under one OS user. An agent with full
  shell can still read `<data>/ssh/identities`.
- Removing a host revokes agent grants first; a crash between the two steps leaves an
  inert grant that every read filters out.

## Amendment 2026-10-17: a lead may grant its members SSH by an explicit setting

The owner decided that lead agents grant their temporary team members tools and
access within their own capabilities (AGENTPIER-112). SSH stays excluded by default
and needs an explicit choice:

- Only while the lead's **Work → Team members may use shell and SSH** (now on its **Team** tab; off by
  default) is on may the lead grant a temporary member `ssh`, in the team proposal
  or later. A proposal with such a grant always waits for the owner's approval, and
  a later SSH grant always becomes an owner card (web and Telegram); neither applies
  before the owner approved.
- A member still holds no grant of its own: it runs `agentpier_ssh` on the lead's
  grants, every check (`AssistantAccess.sshHolder`) reads the lead's current grants,
  and the member is a delegated caller, so `approval` hosts ask the owner (also in
  the lead's chat) and `trusted` hosts run without a card.
- The setting is recorded with each team at its proposal and read live: only teams
  proposed while it is on can use it. Switching it off latches: the teams lose it
  for good, their members' SSH grants are removed and pending cards are cancelled;
  the lead revoking the grant or losing its own SSH grants also revokes it for
  running members. The proposal (web and Telegram) marks members granted SSH with a
  warning.
- Consequence: an unattended lead or member that read untrusted content could be
  steered into granting or using SSH on the lead's `trusted` hosts. The ceiling, the
  owner's approval for later grants and the visible grant notes limit this; the
  residual risk above applies to members as well.

## Amendment 2026-10-25: interactive shell hosts

Some network devices close a connection that asks for a remote command and offer only
an interactive console (AGENTPIER-236). An owner-only, per-host switch **Interactive
shell (network devices)** makes `agentpier_ssh` `execute` (and, until 2026-10-30, `ssh_execute`) type the
command into that console line by line after each prompt over `ssh -tt`, answer pager
prompts and log out. Nothing else about agent SSH changes: the modes, approval cards
(the approved text is what is typed: its lines one by one, then `exit` only at a prompt; control characters other than line breaks are refused before a card), the digest-only audit and the stored
command are the same. The result has `interactive: true` and `exitCode: null`, since a
console reports no exit status; the audit row records `interactive: true`. Prompt
detection is a heuristic (see docs/ssh-access.md), so an agent judges success from the
output. The switch is part of the host's connection revision, so changing it cancels
pending approvals for that host.

## Amendment 2026-10-26: agents propose SSH accesses, the owner confirms them

The owner wants an agent to ask for access to a new server itself instead of the owner
setting up the access first (AGENTPIER-249). Agents still get no key or host
management; they may only **propose** an access, like a hook proposal:

- A bridge tool `agentpier_ssh_access` (actions `propose` and `status`) of the
  `agentpier-teams` plugin, compiled for own agents and permanent members, never for
  temporary members or user agents and never in routine or hook runs. Only a direct
  owner turn (web or Telegram, not forwarded, not a goal continuation) may propose;
  agents with a Telegram bot for other people are refused, as for grants. At most two
  proposals wait per agent and five are made per hour, failed scans included.
  (Superseded by AGENTPIER-276: any run of the owner's chat may propose, since the
  card protects it; the limits gave way to the agent's loop guard.)
- Name, host, port, remote user, purpose and an optional project are checked like the
  owner's own host (no value can reach `ssh` or `ssh-keyscan` as an option). AgentPier
  scans the host key and stores it with the proposal as an unverified observation;
  nothing else is written. The owner's card (chat, Inbox, paired Telegram) shows the
  fingerprint and asks him to verify it through a trusted channel.
- Only his approval writes, through the SSH catalog's own paths: a managed key (or a
  key of the proposal's project he picks in the browser), the host pinned to the
  scanned key with the provenance **user verification**, and a grant for the
  proposing agent in mode `approval` (or the mode he picks; Telegram approves the
  defaults). The host key is read again first: a changed key fails the proposal and
  needs a new one. The grant keeps the approval revision, so other pending approvals
  stay valid; a grant that cannot be written removes the new host and key again.
- The public key is shown to the owner and handed to the agent in a follow-up turn
  (`ssh-access-result`, attributed data that never counts as an owner request); the
  owner installs it. There is no password bootstrap and no automatic key install.
  Declined and expired proposals leave nothing behind.
- Audit: `ssh.proposed`, `ssh.accepted`, `ssh.denied`, `ssh.expired`, `ssh.failed` with
  agent and proposal ids, access id, mode or a code; never the purpose, the host key
  or a key.
- Consequence: an agent steered by content it read in the owner's turn can ask for
  access to a host the owner did not mean; the owner's card, his fingerprint check
  and the default `approval` mode are the safeguards. AgentPier scanning a host on an
  agent's request reveals only the host's public key and whether it answers SSH.

## Amendment 2026-10-29: two modes and plain ssh for agents

The owner wants agents to use their servers like coding sessions do, with `ssh`, `scp`,
`sftp`, `rsync`, `git` and tunnels, and routines to update data on trusted hosts
(AGENTPIER-281):

- **Two modes.** SSH and SFTP grants have `approval` (**With approval**) and `trusted`
  (**Trusted**). `trusted` now also runs in the agent's routines and hook runs; stored
  `routines` grants are rewritten to `trusted` at start and read as `trusted` wherever
  they appear. Existing `trusted` grants therefore gain routines and hooks.
- **A per-agent SSH agent for trusted hosts.** An agent whose shell is not off and that
  holds an SSH grant gets its own SSH agent in the AgentPier process, with the signing
  policy of the session agents (docs/ssh-access.md#plain-ssh-from-agents). Only its
  `trusted` hosts (a temporary member: its lead's, while the lead shares SSH) enter it,
  read live for every signature. `approval` hosts are unchanged: they stay behind
  `agentpier_ssh` and its card. Agents of restricted users, shared agents and archived
  agents get none.
- **Always allow for the wrappers.** The agent's own `ssh`, `scp` and `sftp` wrappers
  may be allowlisted although ssh-like programs otherwise count as interpreters. The
  entry accepts any arguments, including options that run local programs and sftp `!`
  commands; the owner accepted that.
- Consequence: the socket cannot tell an owner turn from a routine, a hook or a turn
  steered by content the agent read, so every run with shell reaches every `trusted`
  host by plain ssh. A revoke or a switch to `approval` refuses the next signature at
  once; open connections stay until they close. This remains scoping under one OS
  user, not isolation: an agent with full shell can reach other agents' SSH agents.

## Amendment 2026-10-30: coding sessions reach hosts only natively

The owner decided that coding sessions (Codex, Claude Code, OpenCode) reach SSH hosts
only with plain OpenSSH (`ssh <alias>`, `scp`, `sftp`, `rsync`, `git`, tunnels) through
the per-session SSH agent. The `ssh_execute` MCP tool is removed; the host and key
management tools stay. There is no fallback path:

- OpenSSH 8.9 or newer (the `session-bind@openssh.com` extension the agent requires) is
  a hard installation requirement. The installer and dependency repair check `ssh -V`
  and refuse an older or non-OpenSSH client; activating a newer release refuses as
  well (a rollback does not).
- Interactive-shell devices get no alias. Sessions use the manual helper
  (`<helper> -- <remote command>`), which types into the console; `ssh_list_hosts`
  names the exact command per host. _Amended 2026-12-10 (AGENTPIER-531):_ the helper
  signs in through the session's SSH agent, which signs for the session's
  interactive-shell hosts too; agents' own SSH agents do not.
- SFTP hosts that sign in with a key and have no allowed remote folder get an alias in
  coding sessions, so native `sftp` and `scp` work. Password hosts and folder-restricted
  hosts keep only the `sftp_*` tools, which enforce the folder and keep the password in
  AgentPier. (Later, [ADR 0010](0010-sftp-passwords-in-the-vault.md) gives password
  hosts without a folder an alias in vault mode, through the key vault's SFTP relay.)
- Agents keep `agentpier_ssh` with its approval cards; their own SSH agents are
  unchanged and still serve no SFTP host.
