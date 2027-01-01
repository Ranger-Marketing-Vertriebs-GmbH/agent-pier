# Host backups

Settings → Operations → Backups creates a host backup of the data directory and restores one into
a new, separate data directory. The running instance never switches its data
directory. `node scripts/operations.mjs backup|inspect|restore` offers the same
operations on the command line; `backup` without `--with-credentials` (and a
passphrase on stdin) leaves out all histories and private content.

In the dialog, **Include history** can be chosen only together with **Include encrypted
credentials**, because history is backed up only encrypted; a passphrase shorter than
12 characters is explained under its field. **Inspect and restore backup** asks for a
folder per project, but a project left empty stays a historical record (see
[Restore contract](operations.md#restore-contract)). A backup passphrase is checked
against the archive before the confirmation, so a wrong one never costs the upload or
the mapping. A finished restore lists the next steps: stop this instance (or use another
port), start AgentPier with `AGENTPIER_DATA_DIR` set to the new directory, and create
the owner account there, since the owner's sign-in is not part of a backup. ⌘K offers
**Restore backup** and **Create backup**.

## What a backup holds

Not in any backup: [Android devices](devices.md). Neither the downloaded emulator
components nor a device (`devices/` in the data directory) is archived or restored;
after a restore, install the components and create the devices again. The paired
computers (`devices/bridges.json`) are not archived either: pair each computer again
and add its phones, simulators and iPhones. Simulators live on their Mac and iPhones
are your own; a restore touches neither.

Not in any backup either: the key vault's
[access key](ssh-access.md#the-vault-access-key) (`vault-access/` in the data
directory, with or without **Include encrypted credentials**), so a restored data directory has no key. If it is put in place of an enrolled one and starts in vault mode, AgentPier makes a new key, which the vault refuses until the vault's install command is run again; the SSH settings then say that the key vault refuses this installation's access key and show the command.

Not in any backup either: [browsers for coding sessions](browsers.md). Neither the
list of browsers with their assignments nor their profiles (`browsers/` in the data
directory) is archived; after a restore, create the browsers again and sign in anew.

Not in any backup either: the readings behind the [plan
limits](system-status.md#plan-limits) (`plan-limits/history.json` in the data
directory). A restored AgentPier reads the limits anew, and its forecasts start again
once enough readings have come together.

Always, as public (unencrypted) members:

- Saved split views (`views.json`), restored as saved ([Views](views.md)).
- Installed mods: their index (`mods/index.json`), the active and previous revision of
  each mod (`mods/installed/`, including a vendored `node_modules`) and what the mod
  stored (`mods/storage/`). Mod logs (`mods/logs/`) are left out. Restored mods come
  back switched off, with development mode off, no open request and no recorded
  submitting session: a restored mod starts only after you enable it. A pending
  revision is not archived as such, and a mod that has no active revision is dropped.
- Accounts, provider connections, repositories, ticket sources (`ticket-sources.json`:
  Plane connections without their API keys, project links and ticket start records;
  the ticket sequences in `ticket-sequences.json` are runtime state like the pipeline
  run queue and are never archived), label rules (`ticket-rules.json`: the rules with
  their run settings and the tickets they picked up; a restore moves both to the
  mapped project and resets each rule's poll status; it keeps the pickups of tickets
  with a restored start record, which stay skipped, and drops the pickups of queue
  items, since the queue is not archived, so the first pass queues those open tickets
  again; see
  [Label rules](ticket-sources.md#label-rules)), pipeline schedules
  (`pipeline-schedules.json`; a restore moves them to the mapped project, forgets their
  last run and counts from the restored instance's first start, so no time missed before
  starts anything; see [Schedules](pipelines.md#schedules)),
  preferences, the project groups of the
  projects page (`project-groups.json`; a restore with a project mapping moves their
  folder paths along), pipeline definitions and the settings of `config.json`
  (see [Settings in config.json](#settings-in-configjson)).
- Project memory as a consistent SQLite snapshot (without capabilities), the audit
  log, pinned artifacts (with a tombstone for every other record, and no publish
  receipt of an unpinned one), the sanitized MCP server store.
- Restricted users (`users/users.json`): username, display name, whether sign-in is
  allowed, **Owner may read chats** with its start, and creation and password-change
  times. Their password salt and hash are never public, and their sessions are never
  archived. Their chats, uploads and memory notes are agent data and follow the
  agents' rules below; their agents' settings, levels and reminders are agent
  configuration. See [Users](users.md#backups).
- Agent configuration under `assistants/`: `settings.json`, the agents' home
  folder and, of OpenClaw's state folder, only an allowlist: `openclaw.json` and its
  copies (secrets sealed or left out, see below), `plugin-skills/`, `credentials/`
  (sealed or left out like other credentials) and each agent's `agents/<agent>/agent/`
  configuration files. Every other file or folder below `state/`, including what a
  later OpenClaw adds, is private content. The agent skill catalog
  (`skill-catalog/`: `catalog.json`, the stored versions in `store/` and the live
  copies in `skills/`) is configuration too and goes in intact, including a skill's
  own folders named like a cache or `node_modules`, lock and temporary files such
  as `yarn.lock`, and databases byte for byte; its `staging/` folder (copies on
  their way in or out) is never archived. A restore writes every file as 0600; the
  catalog checks each skill against its content digest and re-applies its modes,
  executables included, before an agent uses it. Which catalog skills an agent has
  switched on is part of that agent's settings. Agent databases go in as configuration
  copies (see "Agent databases" below). A restore without private content brings
  back working agents with their settings, channels, team policy, reminders,
  access, schedules and shell approvals, and an empty history. Runtimes, the embedding server and model of semantic memory search (`embeddings/`; the setting itself is kept, and a restored instance without the model goes back to keyword search with the reason), package caches (in any spelling, such
  as Chromium's `Cache`, `Code Cache` and `GPUCache`), update snapshots, TLS
  material, backup keys and the agents' browser profiles are never public members
  (see `docs/assistant-gateway.md`).

An archived agent is backed up like any other. An agent deleted with **Delete
permanently** ([Archive and delete](agents.md#archive-and-delete)) is in no backup
made afterwards, but every backup made before keeps it with its chats, memory and
workspace: restoring such a backup into a new data directory brings it back there.
Delete older backups too when the agent's data must be gone everywhere.

With **Include history** and **Include encrypted credentials** together, the
histories and private content, always encrypted (see "Sealed history"):

- AgentPier's own: session records and terminal captures (`sessions/`), chat
  histories (`chat/`), AgentBus inbox history and earlier imported AgentBus history
  (`imported-history/agentbus/`). Only chat files a restore accepts are captured; a
  temporary file that a crashed writer left in `chat/` or in a credential folder is
  left out.
- Each managed CLI profile's conversation history (table below).
- Pipeline history (`pipeline-runs/runs.sqlite`): task prompts, stage verdicts and
  findings.
- Unpinned artifacts: their generation files, and their records and publish
  receipts as `artifacts/unpinned.json`, which a restore merges back into the
  artifact index in place of the tombstones.
- The agents' private content below `assistants/`: workspaces with the owner's
  chat attachments (`workspaces/<agent>/attachments/`, and a Hermes agent's
  `chat-files/<agent>/<chat>/`, up to 1 GB per agent; the agent's Profile > Chat
  attachments > **Clear attachments** empties them),
  the copies of each agent's memory files taken before dreaming
  (`memory-backups/<runtime agent>/`, the last 7 of each file), files agents shared
  with you (`shares/<agent>/`), OpenClaw's transcripts and
  session index (`state/agents/<agent>/sessions/`), its media (`state/media/`),
  its memory index (`state/memory/`), every other file below `state/` outside the
  allowlist above (such as `config-journal-fingerprint.key` and `migration/`), and
  the full copies of the agent databases. Installed dependencies in the
  workspaces (every `node_modules` folder below `workspaces/`, at any depth) are
  left out, as in runtime update snapshots; after a restore the agent installs
  them again. Restores still accept them from older backups.

#### Agent databases

The owner’s agent groups and root-agent assignments (`agent_groups` and
`agent_group_members` in `assistants.sqlite`) and each person's agent order
(`agent_order`) are configuration. They are kept in both configuration-only and full
backups, independently of task-oriented groups of team members.

Each agent database is split: a public configuration copy keeps the schema and the
rows of its configuration tables; the full copy (credential tables emptied as
before) is sealed as `assistant-history/<path below assistants/>`, and a restore
with the passphrase puts it in place of the configuration copy. Credential rows in
either copy travel only in the sealed sidecar, exactly as without this split.

- AgentPier's `assistants.sqlite` and `channels.sqlite` lose their private rows:
  conversations, requests and attempts, cached messages, attachment and share
  indexes, queued messages, routine results and events, memory notes, hidden
  long-chat hints, action history, team records other than policy and settings (teams, members, groups of members,
  lead requests), and Telegram inbox, outbox
  and unknown senders. `pdf-model.sqlite` holds only configuration. `dreaming.sqlite`
  keeps the dreaming switch, hour and time zone and how far each agent has dreamed; the
  [Dream diary](agents.md#dreaming) is private. In `web-search.sqlite` the table
  `perplexity_copy`, the owner's copy of a provider key for Perplexity web search
  ([tokens in the key vault](#tokens-in-the-key-vault)), is a credential table: its row
  travels only in the sealed sidecar of a backup with credentials, or not at all. The
  Brave Search key in its table `credentials` is the exception to sealed credentials,
  by decision: **an agent backup contains the Brave Search key in plain text**, with or
  without **Include encrypted credentials**. Keep backups as protected as the data
  directory itself. With the [key vault](#tokens-in-the-key-vault) that table holds no
  key and the table `brave_vault_ref` holds the vault's reference instead, unless the
  key stayed a file.
- OpenClaw's databases below `state/` (the global `state/state/openclaw.sqlite`,
  each agent's `agents/<agent>/agent/openclaw-agent.sqlite` and any other) keep the
  rows of an allowlist only: `agent_databases`, `agent_provenance`,
  `auth_profile_state`, `auth_profile_store`, `channel_pairing_allow_entries`,
  `claw_installs`, `claw_mcp_server_refs`, `claw_package_refs`,
  `config_health_entries`, `config_machine_state`, `config_revision_keys`,
  `cron_jobs`, `device_auth_tokens`, `device_bootstrap_tokens`,
  `device_identities`, `device_pairing_paired`, `exec_approvals_config`,
  `gateway_origin_device_tokens`, `mcp_oauth_pending_authorizations`,
  `mcp_oauth_stores` (always emptied), `migration_runs`, `migration_sources`,
  `operator_approvals`, `plugin_binding_approvals`, `plugin_state_entries`,
  `projects`, `schema_meta`, `secret_store_entries`, `user_preferences`,
  `web_push_subscriptions`, `worker_environment_credentials`,
  `worker_environments`, `workspace_setup_state` and `worktree_templates`. Every
  other table, including any a later OpenClaw adds, is emptied: sessions,
  transcripts, conversations, task, flow and subagent runs, delivery queues, audit
  and diagnostic events, memory and full-text indexes. A full-text or vector index
  is emptied through its module; one whose module this host lacks loses the rows of
  its shadow tables. The rows of `plugin_state_entries` that belong to OpenClaw's
  `memory-wiki` plugin leave the public copy as well: they name the absolute paths
  of an agent's imported memory notes ([memory wiki](assistant-gateway.md#memory-wiki)).
  They travel only in the sealed full copy; the wiki rebuilds them. An older
  AgentPier restores such a backup unchanged.
- OpenClaw's credential tables in that allowlist (`auth_profile_store`,
  `auth_profile_state`, `secret_store_entries`, `config_machine_state`, the device
  and worker credential tables) are emptied in every public copy and travel only
  sealed. OpenClaw 2026.10.7 keeps auth profiles, Web Push keys and update recovery
  keys in `config_machine_state`, next to channel and operator identity, webhook
  listener decisions, onboarding and voice preferences and plugin indexes, so the
  whole table is sealed. AgentPier's own provider keys stay in `openclaw.json`; the
  update's Doctor run never sees them. A restore without credentials, or an update
  rollback after a logout, therefore leaves that table empty, and OpenClaw starts
  without those rows. Tested so far: 2026.10.7 started with the table emptied after
  an activation, re-created its operator policy and webhook listener rows itself, and
  kept sessions, chat history, memory and schedules; 2026.10.3 started with the table
  emptied after a rollback and kept the same. Neither test ran a model turn after
  emptying the table (model access comes from `openclaw.json`), and a restore of a
  credential-less host backup onto 2026.10.3 was not run end to end.
- Databases in a private folder (`state/memory/`, transcripts) are private as a
  whole. An agent's memory wiki (`state/wiki/<runtime agent>/`, its pages and
  imported notes) is private content too: sealed with **Include history**, left out
  otherwise, like the agent's memory notes in its work folder. OpenClaw's lock and writer databases (`*-lock.sqlite`,
  `*.generation-writer.sqlite`) and its `state/locks/` and `state/tmp/` folders are
  runtime state and never captured; a restore still accepts them from older backups.

A sealed full copy holds the rows as they were when the backup was taken. Agent SSH
commands stored before AgentPier redacted their secrets are redacted in the live
databases once after the update (docs/assistant-gateway.md#agent-ssh-access-2026-10-16),
but backups taken earlier keep the old text: delete or replace them with a new backup
if they may contain passwords or tokens from SSH commands. A restore of such a backup
brings the text back until the next server start redacts it again.

Histories hold task content and tool output verbatim, and Claude Code's
`file-history/` holds copies of edited files, so they are never archived in plain
text, and neither is private content. Without a passphrase, both are left out: the
backup dialog says so and how to back them up encrypted, and the plan and manifest
list "AgentPier and CLI histories are only backed up in backups with a passphrase,
and then encrypted" and "Agent chats, channel messages, workspaces and attachments,
pipeline history and unpinned artifacts are only backed up in backups with a
passphrase, and then encrypted". Without **Include history**, they list "AgentPier
and CLI histories" and "Agent chats, channel messages, workspaces and attachments,
pipeline history and unpinned artifacts"; the restore report repeats these
omissions. The
manifest's and the backup list's `includeHistory` says whether the backup holds
history, so it is false for a backup without a passphrase; in earlier backups it
recorded the choice, which then also meant public AgentPier history.

Earlier backups archived AgentPier's own histories as public
members whenever history was included, and agent chats, channels, workspaces and
attachments, pipeline history and (with history) unpinned artifacts always;
restore still accepts them, in version 1 and version 2 archives. Their manifests name "CLI conversation histories" and "CLI
histories are only backed up in backups with a passphrase, and then encrypted"
instead.

With **Include encrypted credentials**, sealed in the passphrase capsule (AES-256-GCM,
scrypt-derived key):

- Each managed profile's `secret.json` (API key; with the
  [key vault](#tokens-in-the-key-vault), an account's own OpenRouter or Z.ai key there
  is only the vault's reference) and the allowlisted login and configuration files of
  its CLI (table below).
- Provider connection keys (with the key vault, only the vault's references),
  repository credentials, the API keys of Plane connections
  (`ticket-source-secrets/`; a restore without them lists each Plane connection by
  name as needing its key again, "Plane connection <name> (enter the API key again)";
  with the [key vault](#tokens-in-the-key-vault) a file holds only the vault's
  reference) and MCP server values.
- The restricted users' password salts and hashes (`users/credentials.json`).
- SFTP hosts that sign in with a password, together with their passwords (see "SFTP
  hosts in backups").
- Secrets for agents and sessions (see "Secrets in backups").

The agents' own browser profiles (`assistants/state/browser/agent-<id>/user-data`)
hold their logins and cookies. They are archived only with **Include encrypted
credentials**, sealed like histories (see "Sealed history"), with or without
**Include history**, and never with their caches, crash reports or Chromium's
`Singleton*` links. A database the running browser holds is copied consistently; a
file it keeps locked is left out and the manifest lists "Agent browser files that
were in use". Only profiles of agents that still exist (archived ones included) are
archived; member slots and OpenClaw's default profile never are. Without a
passphrase the plan and manifest list "Agent browser profiles (only in backups with a
passphrase, then encrypted)"; every plan with agents lists "Agent browser caches" as
left out. Backups from before this change archived OpenClaw's default profile
publicly, caches included: a restore brings the profile back, leaves the caches out
and reports their number as `cachesLeftOut`.

### Hermes agents

A Hermes agent's data lies below `assistants/hermes/` ([Hermes runtime](hermes-runtime.md)):
its HERMES_HOME (`state/<runtime agent>/`), its HOME (`home/<runtime agent>/`) and,
for agents without the `ap-<id>` form, a work folder of its own (`workspaces/`).

- Public, so a restore brings back working agents: each home's `config.yaml`,
  `SOUL.md`, `skills/`, `plugins/` (without the team bridge's per-start
  `bridge.json`), its routines (`cron/jobs.json`, AgentPier's part of them in
  `agentpier-routines.json`) and their delivery record (`agentpier-routine-runs.json`).
- Credentials, only sealed with **Include encrypted credentials** and otherwise left
  out like OpenClaw's: each home's `.env` (model and advisor-model, MCP, bot and speech keys) and
  `auth.json`. Without them a restored agent gets its keys back with its next
  configuration apply; until then the restore reports the agents as needing login.
- Private content, sealed with **Include history** and a passphrase: everything
  else of a home (session databases such as `state.db`, the chats' session successors
  in `agentpier-session-successors.json`, memories, routine output, pairing and
  platform state), the agent's HOME and its own work folder.
- The agent's browser profile (`home/<runtime agent>/agentpier-browser/user-data`)
  goes only sealed, like OpenClaw's agent profiles below.
- Never archived: the installations (`runtimes/`), `logs/`, `tmp/`, uv's cache, the
  runtime selection (`runtime.json`, `candidate.json`; a restored instance installs
  the pinned release again), and what a gateway keeps for itself in a home (`logs/`,
  `cache/`, `runtime/`, `state/`, Hermes's own `backups/`, `gateway_state.json`,
  heartbeats, lock files).

## SFTP hosts in backups

SSH hosts, SSH keys and session grants are never part of a backup (see
[SSH accesses](ssh-access.md#scope-and-storage); with the
[SSH key vault](ssh-access.md#ssh-key-vault) the keys are not in the data directory at
all). SFTP hosts that sign in with a
password are the exception, because their password cannot be recreated from a key:

- An ordinary backup and a backup without **Include encrypted credentials** leave them
  out. When such hosts exist, the plan and manifest list "SFTP hosts and passwords
  (only in backups with a passphrase, then encrypted)".
- With **Include encrypted credentials**, the plan lists the component
  `sealed-sftp-hosts`. The hosts and passwords travel only in the passphrase capsule
  as `ssh/sftp-hosts.json`. SFTP hosts that use a key stay omitted, like SSH hosts and
  keys.
- A host whose password could not be read when the backup was taken is left out and
  named in the plan and manifest: `SFTP host "<name>" (its password could not be read)`.
  Only the host's name appears there, never the password.
- With the [SSH key vault](ssh-access.md#ssh-key-vault), a password the vault holds
  cannot be read, so its host is kept in the capsule without its password (and without
  an omission); a password still in a file travels as above, and a password file that
  exists but cannot be read is named as omitted as above. After a restore, the first
  start of the restored data directory asks its vault: when the vault still holds the
  password revision the host names, the host keeps working with it. That is a restore
  onto the same vault instance, which the vault knows by the data directory's path: it
  works only when the restored folder takes the enrolled folder's place before its first
  start. Started anywhere else, the restored folder starts in file mode. When neither a
  file nor the vault holds the revision (another machine, another vault instance, file
  mode, or a password changed after the backup), the host is kept without a password:
  the access list marks it "Password missing", its form asks for the password, and
  **Test connection** and the `sftp_*` tools answer "The saved SFTP password is
  unavailable. Enter the password again in the SSH settings." until it is entered. A vault that does not
  answer at that start decides nothing; the next start asks again. A credential backup
  taken before the move into the vault holds the password itself; restored onto a moved
  instance, its start moves that password into the vault under a fresh revision and
  removes the instance's older record.
  To take vault passwords along to another folder or computer, export them back to
  files first ([backups and moving an installation](ssh-access.md#backups-and-moving-an-installation));
  a credential backup taken after that holds them.
- Known limits: after a restored host asked for its password again, an older vault
  record of that host stays in the vault until a new password is saved. Vault records of
  hosts that are not in the restored data stay in the vault until the vault's `export`,
  which writes them to `ssh/vault-export-orphans/passwords/`; `remove` refuses while
  they remain. Switching back to the old data folder at the enrolled path after the
  restored one has started is not supported.
- A restore keeps the host ids, so agents' stored grants work again, and writes the
  passwords with owner-only permissions. The hosts join the SSH catalog at the first
  start of the restored data directory. A host whose address and user already exist
  there is not added twice. A project the restore did not map leaves the host without
  its project, so only grants apply. The restore report holds
  `sftpHosts: { restored, withoutProject }` (the counts of restored hosts and of those
  that lost their project); the Operations page does not show it. A host whose
  password stayed in the vault is named under `secretsElsewhere.sftpHosts`
  ([what the report says about secrets](#secrets-the-restore-did-not-bring-back)).
- **Older releases cannot restore such a backup.** A credential backup that holds
  password SFTP hosts can only be restored on AgentPier 2.6.0 or newer. AgentPier 2.5.1
  and older reject it with "Unerwarteter Backup-Bestandteil." (in English: "Unexpected
  backup component."), because the capsule member is unknown to them, just as the
  browser profiles keep 2.0 to 2.2 from restoring a backup that holds them (see "Sealed
  history"). Ordinary backups, and credential backups without password SFTP hosts,
  still restore on older releases. A credential backup taken in vault mode that holds a
  password SFTP host without its password (the vault kept it) can only be restored on
  the release that introduced SFTP passwords in the vault, or newer: older releases,
  2.6.0 included, refuse the whole restore with "Unexpected backup component.", because
  they require a password for every password host.

## Tokens in the key vault

With the [SSH key vault](ssh-access.md#http-tokens-in-the-vault), the API keys of Plane
connections, the bot tokens of AgentPier's Telegram channels, the voice keys of talk
mode, the tokens of GitHub connections, the keys of provider connections and
provider accounts, the agents' service keys (the bot tokens of agents' own bots,
the Deepgram key and the Brave Search key) and the header values of remote MCP servers live in the vault, and their stores keep only a reference to the
vault's record. Backups follow each store's existing rules and carry the references, never a
token the vault holds:

- **Plane:** a backup with **Include encrypted credentials** carries the connection's
  secret file in the capsule, which then holds the reference. The restore report lists
  such a connection as needing its key ("Plane connection <name> (enter the API key
  again)") when the restoring AgentPier runs in file mode, or its vault answers and does
  not hold the reference; while its vault holds it, the report does not list it. A vault
  that does not answer during the restore leaves the report silent about it, and the
  command-line `restore` does not check the key vault at all, so it names no lost Plane
  reference.
- **Telegram channels:** the credential tables of `channels.sqlite` travel only sealed,
  as before; the reference table is no secret and stays in the public configuration
  copy.
- **Agents' own bots:** the bot tokens in `native_telegram_credentials` travel only
  sealed, as before; the reference table `native_telegram_vault_refs` stays in the
  public configuration copy.
- **Speech:** the speech database (`speech/`, with the Deepgram and voice keys or
  their references) is in no backup, in either mode.
- **Brave Search key:** a backup taken in vault mode holds the key's reference in
  `assistants/web-search.sqlite` (table `brave_vault_ref`), not the key. A Brave key
  that stayed a file (shorter than 8 characters, or while the vault cannot take it),
  and every backup taken in file mode or before the move, still holds the key in plain
  text ([agent databases](#agent-databases)).
- **GitHub connections:** a backup with **Include encrypted credentials** carries the
  connection's secret file (`repository-secrets/`), which then holds the references of
  its records ([GitHub tokens in the vault](ssh-access.md#github-tokens-in-the-vault)).
  Backups taken before the move still hold the token.
- **Provider keys:** a backup with **Include encrypted credentials** carries the secret
  files of provider connections (`provider-connection-secrets/`) and of accounts with
  their own OpenRouter or Z.ai key (`profiles/<id>/secret.json`), which then hold the
  references of their records
  ([provider keys in the vault](ssh-access.md#provider-keys-in-the-vault)). `credentialsNeedingLogin`
  counts such a connection or account as having its key; `secretsElsewhere` names it
  ([below](#secrets-the-restore-did-not-bring-back)). Backups taken before the move
  still hold the key.
- **MCP headers:** the header rows of `mcp-servers/servers.sqlite` hold a marker in
  place of each value ([MCP headers in the vault](ssh-access.md#mcp-headers-in-the-vault)).
  The public copy leaves the rows out as before; a backup with **Include encrypted
  credentials** seals them in its capsule as they are, so in vault mode it carries the
  markers, never a value. Backups taken in file mode or before the move still hold the
  values sealed, and OpenClaw's `openclaw.json.bak*`, a Hermes agent's `backups/` and
  earlier agent backups may still hold compiled copies; renew such values at the
  provider if that matters.
- **MCP OAuth logins:** `model-logins/mcp-oauth.json`, where AgentPier keeps the OAuth
  logins of MCP servers (in vault mode the registration and a marker naming the vault's
  record, [MCP OAuth logins in the vault](ssh-access.md#mcp-oauth-logins-in-the-vault)),
  is in no backup, in either mode. A restore does not bring these logins back: on an
  installation without the file, sign in to those servers again. While the file is missing, the start keeps the vault's login
  records; once a new login has written the file, the next start in vault mode removes
  the records no marker names.
- **Perplexity copy:** the copy of an OpenRouter key that Perplexity web search keeps
  while that key is in the vault (`assistants/web-search.sqlite`, table
  `perplexity_copy`) travels in agent backups only sealed, or not at all. A restored
  copy can be stale against the key in the vault; enter it again under **Connections ›
  Services for agents › Web search** if search fails.

Restored onto the same vault instance (the restored folder takes the enrolled folder's
place before its first start), a reference whose record the vault still holds keeps
working. Anywhere else (another computer, another vault instance, file mode) the
connection or channel is without a token: its form asks for it (a GitHub connection
shows "Token is no longer in the key vault. Edit the connection and enter the token again.", a provider connection "Key is no longer in the key vault. Edit the connection and enter the key again."), and once the restored instance has started in vault
mode, the vault notice counts it as no longer in the key vault. The restore report
names such a Plane connection when the restoring AgentPier's own vault does not hold
its reference (see Plane above); it cannot know where the restored folder will start,
so a connection whose reference that vault holds is not named, though it works only on
that vault. Every other kind restored as a reference, Telegram channels included, is
named under `secretsElsewhere` ([below](#secrets-the-restore-did-not-bring-back)). A backup taken in file mode brings plaintext tokens;
restored into a vault-mode instance, they move into the vault at its next start. A
provider key's reference restored into an instance in file mode shows "Key is no longer
in the key vault. Edit the connection and enter the key again." (for an account: "…
Edit the account and enter the key again."), counts as no key, is not offered for a
launch, and launches and **Test connection** with it fail with "This provider API key
is no longer available: it is only in a key vault this AgentPier does not use. Enter it
again in AgentPier." until the key is entered again. An agent's bot token, the Deepgram
key or the Brave key whose reference is restored without its record reads as no key:
the bot is not compiled, voice notes and dictation are off and web search shows as not
configured until the key is entered again; the line under the key field says "Bot token
is no longer in the key vault. Enter it again." or "Key is no longer in the key vault.
Enter it again." in vault mode. An MCP server whose markers are restored without their
records shows "Headers are no longer in the key vault. Enter them again."; until every
header is entered again under **Connections › MCP servers**, its requests through
AgentPier's MCP proxy fail with 502 in vault mode, and in file mode AgentPier writes no
entry for it to the CLIs and the agents skip it.

Moving a Telegram bot token into the vault (of a channel or of an agent's own bot) destroys the agent runtime's backup keys,
as rotating the token does. Earlier
[runtime-update snapshots](assistant-runtime-updates.md) lose their credential rollback,
and earlier host backups their sealed agent credentials, because both use the same
backup keys: a rollback or restore from before the
move leaves those credentials absent, and the restore report lists the agents as
needing their login. To take tokens along to another folder or computer, export the
vault first and start AgentPier once, so that it takes the tokens back into their
stores ([status, update, export and removal](ssh-access.md#status-update-export-and-removal)).
A backup with **Include encrypted credentials** taken after that holds the Plane keys,
and the Telegram channel and agents' bot tokens while the agent feature is on (agent
credentials are sealed only then), and an agent backup the Brave key in plain text
again; voice and Deepgram keys are in no backup and must be entered again.

## Secrets in backups

Secrets (see [Secrets](secrets.md)) are credentials, so they follow the same rule as password SFTP hosts:

- An ordinary backup and a backup without **Include encrypted credentials** leave them out. When secrets exist, the plan and manifest list "Secrets (only in backups with a passphrase, then encrypted)".
- With **Include encrypted credentials**, the plan lists the component `sealed-secrets`, shown as "Secrets for agents and sessions (encrypted)". The secrets travel only in the passphrase capsule as `secrets/secrets.json`.
- The delivered files (`.agentpier/secrets.env` in agent workspaces and the session files) are never backed up; AgentPier writes them again after a restore.
- A restore keeps the secret ids, so agents' grants work again. It maps projects; a
  secret whose project the restore did not map becomes global, so only grants apply.
  The secrets join the store when the restored data directory starts for the first
  time: the restore writes them to `secrets/secrets-restore.json`, and the first start
  imports and removes that file. A name that already exists there is skipped, and
  nothing is imported beyond the limit of 200 secrets. The restore report holds
  `secrets: { restored, withoutProject }`. `restored` counts the secrets in the
  backup, including any that the import skips later because their name exists;
  `withoutProject` counts those that became global. The Operations page does not show
  the report field.
- **Older releases cannot restore such a backup.** A credential backup that holds
  secrets can only be restored on AgentPier 2.7.0 or newer. AgentPier 2.6.x and older
  reject it with "Unerwarteter Backup-Bestandteil." (in English: "Unexpected backup
  component."), because the capsule member is unknown to them, just as the browser
  profiles keep 2.0 to 2.2 from restoring a backup that holds them (see "Sealed
  history"). Ordinary backups, and credential backups without secrets, still restore
  on older releases.

## Email accounts in backups

Agents' email accounts (IMAP/SMTP) and their passwords follow the same rule as password
SFTP hosts:

- An ordinary backup and a backup without **Include encrypted credentials** hold
  nothing below `mail/`: neither the accounts nor their passwords. When accounts exist,
  the plan and manifest list "Email accounts and passwords (only in backups with a
  passphrase, then encrypted)".
- With **Include encrypted credentials**, the plan lists the component
  `sealed-mail-accounts`, shown as "Email accounts and their passwords (encrypted)". The
  accounts and passwords travel only in the passphrase capsule as `mail/accounts.json`
  (`{ version: 1, accounts, passwords }`, and `accountsWithoutPassword` when some
  account travels without its password, see below).
- An account whose password could not be read when the backup was taken is left out
  and named in the plan and manifest as
  `Email account "<name>" (its password could not be read)`. Only the account's name
  appears there, never the password or the address.
- With the [SSH key vault](ssh-access.md#email-passwords-in-the-vault), a password
  the vault holds cannot be read, so its account travels without it, in the list
  `accountsWithoutPassword`, without a password revision and without an omission. A
  password that stays a file (security **None**, AgentPier with its own certificate
  authority, an older vault) is read and travels as above, in either mode. An account
  that had no saved password travels in the same list.
- When the account list itself cannot be read, no account is backed up and the plan
  and manifest list "Email accounts (their list could not be read)", with and without
  **Include encrypted credentials**.
- A restore checks every account before it writes anything; an invalid one, or one of
  `accounts` without its password, fails the restore with "Unexpected backup
  component." An account of `accountsWithoutPassword` is restored without a password:
  it cannot be used ("The saved email password is unavailable.") until you enter the
  password in its form, which asks for it; its **Password** row reads "No password is
  saved. Enter it again." with or without the key vault. This holds on the same vault instance too: the
  restored account names no revision, so the vault's old record is not used (it stays
  in the vault until a new password is saved). It keeps
  the account ids, so agents' grants work again, writes the passwords with owner-only
  permissions and leaves the accounts in `mail/mail-restore.json`. The first start of
  the restored data directory adds them to the catalog and removes that file; an id
  that already exists there is skipped and keeps its own fields. Until that import, the
  restored passwords stay pending, so a password never outlives an account that was not
  imported. The last connection test is not restored. The restore report holds
  `mailAccounts: { restored }`; the Operations page does not show it. An account that
  travelled without its password is named under `secretsElsewhere.mailAccounts`
  ([what the report says about secrets](#secrets-the-restore-did-not-bring-back)).
- **Releases before email accounts cannot restore such a backup.** They reject a
  credential backup that holds email accounts with "Unexpected backup component.", because the
  capsule member is unknown to them. Ordinary backups, and credential backups without
  email accounts, still restore on older releases. Releases from 2.10.0 (the first with
  email accounts) up to the one before email passwords moved into the key vault restore
  a backup with `accountsWithoutPassword` but do not know that list: they restore every
  other account and leave those accounts out.

## CLI profile allowlists

A managed profile lives in `<data>/profiles/<account>/`; a provider profile keeps its
CLI folders below `providers/<provider>/`. Only the files named here are captured.
Anything else, including files and folders a CLI adds in a later version, is never
read, so caches, logs and telemetry cannot make a backup grow or fail.

| CLI                                             | Capsule (with credentials)                                                                                                                                                                                                                          | History (sealed; with history and credentials)                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Codex (`codex/`)                                | `auth.json`, `config.toml`, `.credentials.json` (MCP OAuth file store), `AGENTS.md`, `AGENTS.override.md`, `prompts/`, `skills/` (without `.system/`), `agents/`, `commands/`, `rules/`                                                             | `sessions/`, `archived_sessions/`, `history.jsonl`, `session_index.jsonl`, `generated_images/`, `thread_history*.sqlite` snapshot |
| Claude Code (`claude/`)                         | `.claude.json`, `.credentials.json`, `settings.json`, `settings.local.json`, `CLAUDE.md`, `agents/`, `commands/`, `skills/`, `output-styles/`, `hooks/`, `plugins/installed_plugins.json`, `plugins/known_marketplaces.json`, `plugins/config.json` | `projects/`, `todos/`, `file-history/`, `history.jsonl`                                                                           |
| OpenCode (`config/opencode/`, `data/opencode/`) | `opencode.json`, `opencode.jsonc`, `config.json`, `tui.json`, `tui.jsonc`, `AGENTS.md`, `agent(s)/`, `command(s)/`, `mode(s)/`, `skill(s)/`, `tool(s)/`, `plugin(s)/`; `data/opencode/auth.json`, `mcp-auth.json`                                   | `data/opencode/storage/`, `data/opencode/opencode.db` snapshot                                                                    |

Inside allowed folders, `node_modules`, `cache`, `.cache`, `.git`, `log`, `logs`,
`tmp`, `.tmp`, `*.before-sharing*`, SQLite `-wal`/`-shm`/`-journal` files, `.lock`
and `.tmp` files are always skipped. Never captured at all: Codex `log/`,
`logs_*.sqlite`, `state_*.sqlite` (a projection Codex rebuilds from `sessions/`),
`cache/`, `shell_snapshots/`, plugin caches and `.tmp/marketplaces`; Claude Code
`debug/`, `statsig/`, `telemetry/`, `shell-snapshots/`, `plugins/cache/`,
`plugins/marketplaces/`; OpenCode `cache/`, `state/`, `data/opencode/log/` and
`snapshot/`; installed CLIs (`<data>/clis/`), agent runtimes and recovery data.

The [OpenCode 1 data copies](cli-updates.md#opencode-1-data-copies)
(`data/opencode.opencode1-<date>/`) lie outside the captured folders and are not
backed up: they are large, and the owner deletes them when no longer needed. A
restored profile has none.

OpenCode 2 keeps API-key logins in `opencode.db`, the file that also holds its
history, not in `auth.json`. A backup without history leaves that file out, so after
a restore such a login must be entered again.

Plugins installed from a marketplace are recorded, not copied: Claude Code fetches
the marketplace again, and a plugin may need to be installed again after a restore.

Profiles of accounts that `accounts.json` no longer lists are not captured. Links
that sharing created are skipped as before; any other link, hard-linked or foreign
file in a profile is skipped and reported as an omission, never followed. The
capsule is sealed in memory: a profile whose capsule part exceeds 64 MiB, or all
profiles together beyond 160 MiB, fail the backup with the profile's name.

Restored files always get mode 0600, so hook and status-line scripts lose their
executable bit and need `chmod +x` again. `.claude.json` can hold per-project
prompt history of older Claude Code versions; it stays in the encrypted capsule and
is part of a credential backup even without history.

## Archive format

A backup is a `.apbackup` file. Version 2 is a
gzip-compressed POSIX tar that is written and read as a stream:

1. `agentpier-backup.json`, first: `{ format: "agentpier-backup", version: 2,
manifest, members }`. `manifest` holds `schemaVersion` 2, `applicationVersion`,
   `createdAt`, `withCredentials`, `includeHistory`, `consistency`, `omissions`,
   `captures` and the agent sealing record. `members` lists every following entry in
   archive order as `{ path, size, sha256, mode: 0o600, kind }`, `kind` being
   `public`, `credentials` or `sealed`.
2. `credentials.json` when the backup has credentials: the sealed capsule, always the
   first member.
3. Every public member as a regular file entry, and every sealed history file as an
   entry named `sealed/<n>`.

<a id="sealed-cli-history"></a>

### Sealed history

AgentPier's own histories, CLI histories, private content and the agents' browser
profiles are sealed the same way, in one sequence of `sealed/<n>` entries under one
key. A backup with browser profiles has a seal record even without history, so
AgentPier 2.0 to 2.2 cannot restore it.

The seal record (`history-seal.json`) has version 3 since private content is
sealed. Version 1 records (AgentPier 2.0 to 2.2) may only name CLI history paths
and may stand beside public AgentPier history; beside a version 2 or 3 record, a
public `sessions/`, `chat/` or `imported-history/` member fails the restore.
Version 2 records may not name private content, which may stand beside them in
public; beside a version 3 record, a public `pipeline-runs/runs.sqlite`,
`artifacts/unpinned.json`, `assistant-history/` member or agent workspace,
shared file, transcript, media or memory index member fails the restore. A record
version newer than the reader knows is reported as written by a newer AgentPier
version: AgentPier versions that know version 2 say so for a version 3 record. AgentPier 2.0 to 2.2 know only version 1 and report a
backup with a version 2 record as damaged or altered ("An encrypted CLI history in
the backup is damaged or was altered"); it needs a current AgentPier to restore.
Backups without history have no seal record and stay restorable there.

A backup with history draws a random 256-bit key. The capsule holds, as
`history-seal.json`, that key, the backup id and which `sealed/<n>` entry is which
history file; the archive itself shows neither the history's paths nor its content,
only ciphertext sizes (plaintext plus 16 bytes per MiB) and ciphertext hashes.
Database captures of sealed history are listed only as `cli-history-database`, and
AgentPier's own history captures as one `agentpier-histories` entry.

Each file is split into 1 MiB chunks, each encrypted with AES-256-GCM. The nonce is
the entry number and the chunk index; the additional data binds the backup id, the
history file's path, the chunk index and whether it is the last chunk. A changed
byte, a chunk moved, reordered or dropped from the end, an entry restored as
another file, or an entry under another key fails authentication. A restore opens
each chunk only after its tag verified and writes only authenticated plaintext into
the hidden stage; any failure aborts the restore, and nothing reaches the target.
An entry the capsule does not list fails the restore; a listed one missing from the
archive was removed while the backup ran. Inspection opens the capsule with the
passphrase but reads no history.

What the archive still shows of sealed history: how many history files there are
and each file's size to within 16 bytes per MiB. While the backup runs, the
plaintext copies of CLI history databases sit in the owner-only (0700) work folder
as 0600 files; each is removed as soon as it is sealed into the archive, the folder
when the backup ends, and after a crash at the next server start.

Every file a restore writes, whatever kind of member it comes from, is checked by
one guard: its path must be a clean relative path that resolves inside the real
path of the hidden stage, with no link or file on the way. Sealed history paths
from the capsule must also be history paths of the record's version (AgentPier's
session, chat and AgentBus history files, CLI history paths, browser profiles, and
with version 3 the private content paths above), each at most once and never the
path of a public member.

The header is a separate, uncompressed (stored) gzip member. It is written with
placeholder hashes first and rewritten in place once all members are streamed. Its
JSON is padded with spaces to a length reserved up front, with room for members
that are dropped and sizes that change while streaming, so the rewrite never moves
data. A multi-member gzip file is still an ordinary `.tar.gz` for standard tools.

Members an inspection validates (application data, databases, artifacts, agent
configuration) come right after the capsule; sealed history and other agent files
follow.

Entries are ustar regular files with mode 0600. A name longer than 100 bytes or
outside printable ASCII is carried in a PAX `path` record; sizes of 8 GiB and more
use the GNU base-256 field.

### Reading

The reader accepts only what the writer produces and checks the header before it
writes anything:

- Format, version and schema must match; the header has exactly its four fields and
  each member exactly its five. Member paths are relative, without `..`, empty or
  control-character segments, unique, and never both a file and a folder.
- `withCredentials` must match the presence of the capsule.
- A restore checks every path against the public and credential allowlists
  (application files, agent data, the CLI history and capsule allowlists above).
- Entries must arrive in the declared order with the declared names and sizes. Only
  regular files (`0`) and PAX `path` headers (`x`) with mode 0600 are accepted:
  links, devices, folders, prefixes and other PAX records are rejected. Header
  checksums, padding and the end-of-archive marker are verified; trailing data,
  truncation, a missing or extra entry and a SHA-256 mismatch fail the read.
- Files are created with `O_EXCL` and mode 0600 below the staging folder of a new
  target; folders get mode 0700. The capsule is decrypted as soon as it is read, so
  a wrong passphrase fails before any history is extracted.

Version 1 archives (one gzip JSON document with base64 members, at most 256 MiB)
remain readable for inspection and restore. Earlier AgentPier versions reject a
version 2 archive without restoring anything: as "Invalid or oversized AgentPier
archive", or, above 256 MiB, as too large.

## Size, memory and disk space

There is no archive size limit and no per-component limit; agent data and agent
workspaces stream like everything else.

Files are planned (listed and sized) first and opened only when they are archived.
Files up to 1 MiB are read while planning (64 MiB in total), so a file a writer
replaces at that moment is captured whole. A larger file is archived at the size it
has when it is opened, through that open descriptor, so a later rename or deletion
does not matter. A file that is gone by then is left out ("Files removed while the
backup was written"). After reading a file, the backup compares its size and
modification and change times with those at opening. A file that shrank or was
written to meanwhile ("Files that changed while the backup was written") is named
in the manifest's `captures` with `consistency: "changed-during-read"`; if it was
truncated during the read, the rest of its entry is filled with blank lines. A
restore keeps such files only when they are line-based (`.jsonl`, `.screen`), whose
archived prefix stays valid, leaves out any other (images, JSON, workspace files)
and lists those in the restore report. Database copies are private snapshots and
never change. Neither case fails the backup.

Before writing, the backup checks that the backup folder's file system can hold the
uncompressed size of all members plus 64 MiB; restore and inspection check their
target the same way. Database snapshots go to a work folder below
`<data>/operations/`, which is also checked. CLI history databases are copied after
the application snapshot, in a worker thread: copying a 533 MiB database blocked
the server's event loop for 682 ms before and 2 ms now.

Memory does not grow with the size of the files in the archive. Measured additional
RSS: about 80 MiB (backup) and 90 MiB (restore) for a 4 GiB history archive, and
about 80 MiB (backup) and under 50 MiB (restore) for a 416 MiB archive with a
160 MiB agent workspace. What is held
in memory: files up to 1 MiB within the 64 MiB planning budget, rewritten agent
configuration and sealed agent credentials, the member list, and the credential
capsule (up to 160 MiB of plaintext plus its encrypted and base64 copies) while it is
sealed or opened.

Downloads stream the file with its length. The browser uploads an archive in slices
of at most 16 MiB (the server accepts up to 64 MiB), each appended at an exact
offset into `<data>/operations/restores/`: no request comes near Node's request
timeout, and a failed slice is resent from the server's offset; the same upload
resumes from the server's copy, also after a server restart. Free space for the
whole archive, plus what other pending uploads still need, is checked when the
upload starts; an upload without a new slice for 24 hours is removed. A completed
upload is kept as `<id>.apbackup` for inspection and restore: a successful restore
removes it at once, a failed one keeps it for another attempt, and one unused for
24 hours (since its upload or its last inspection or restore) is removed. The
server checks both at its start and with every upload request. When the server no
longer has an upload or archive, the dialog uploads the chosen file again. A one-request upload (`POST /restore/upload`) needs its
`Content-Length` and is cut off beyond it. Only an archive with a valid format
header is kept. An inspection reads up to the last member it validates; a restore
reads and verifies every member.

## Errors

Backup errors name the component they come from, for example
`Profile "Work" (Codex): A file is not a regular, owned file and cannot be backed
up.` or `Sessions: Contains a symbolic link and cannot be backed up.` Insufficient
space reports the required and available size. Two members, public or sealed CLI
history, that differ only in letter case or Unicode normalization (possible in a
backup from Linux) are both restored on a file system that tells them apart. On a
file system that ignores the difference, such as APFS, they cannot both be
restored; the restore stops with a message that says so.

## Settings in config.json

A backup archives the known settings of the data directory's `config.json`;
unknown keys are left out. A restore decides each key on its own and lists the
outcome in the report's `settings` field (`restored`, `fromThisInstance`,
`setAgain`, `sameHost`), which Settings → Operations → Backups shows under
**Settings** after the restore.

| Key                                               | Kind             | After a restore                                        |
| ------------------------------------------------- | ---------------- | ------------------------------------------------------ |
| `pipelines` (timeouts and the stage port range)   | host-independent | as saved                                               |
| `previews` (switch and port range)                | host-independent | as saved                                               |
| `ticketRules` (poll interval)                     | host-independent | as saved                                               |
| `files.limits`                                    | host-independent | as saved                                               |
| `port`                                            | address          | always the value of the instance that runs the restore |
| `remoteUrl` (Tailscale address)                   | host-bound       | see below                                              |
| `ownerLogin` (owner's Tailscale account)          | host-bound       | see below                                              |
| `network` (network mode, bind address, host list) | host-bound       | see below                                              |

Host-bound settings describe how one machine is reached. For each of them the
restore takes, in this order:

1. The value of the instance that runs the restore. The restored data directory
   lives on the same machine, so the address the owner used to start the restore,
   including a tailnet URL and the network mode, keeps working after switching the
   service to it.
2. Otherwise the backup's value, when the backup was made on this same machine.
   Backups record a one-way fingerprint of the machine (a hash of Linux's
   `/etc/machine-id` or the macOS platform UUID) next to these settings; a machine
   that names neither never counts as the same.
3. Otherwise nothing: the report lists the key under **Set again in the restored
   instance**, with a link to **Settings › Remote access**. For Tailscale, run
   `npm run tailscale` (`agentpier tailscale` in a one-command installation) on the
   new machine (see [remote access](remote-access.md)).

The port never comes from the backup: it is the address itself. A value that
AgentPier would refuse at start (an invalid `files.limits` or `network` block, a
malformed `remoteUrl`) is dropped. The archive keeps the host-bound settings under
`backupHost` in `config.json`, which earlier AgentPier versions ignore when they
restore such a backup: they copy the file as it is and start with its
host-independent settings and its port. Older backups hold only the port, so their
restore brings back no settings.

## Restore

Restore writes a brand-new data directory: all members are extracted into a hidden
staging folder beside the target, validated (SQLite integrity and schema versions,
artifacts, agent sealing, project mappings) and renamed into place only when
everything succeeded. CLI histories return to the same profile folders. Claude Code
transcripts of a remapped project move to the folder Claude Code derives from the
new project directory. Preferences come back as saved, except that the default
project folder follows its project mapping (and is dropped when the project is not
mapped) and default accounts the restored profiles cannot serve are cleared. Newer
Claude Code versions shorten long folder names with a
hash suffix; those folders are not moved. Other settings keyed by a project path
keep the old path: `.claude.json` `projects` entries (trust, project MCP servers),
Codex `config.toml` `[projects."<path>"]` and the `cwd` recorded in Codex rollouts.
Snapshot folders, unfinished archives, uploads, inspection folders and restore
stages are claimed by the process working on them (`operations/work/`: target,
process id, start time). Only the server removes such work, once when it starts,
and only when the claiming process is gone (its start time is read with `ps`, or
from `/proc` on Linux) or the claim is older than seven days: running
`scripts/operations.mjs` against the live data directory never disturbs an upload or
restore of the server. A chunked upload with a valid description is never removed
by that sweep: it stays resumable until it expires as above. Claims and the sweep
cover only backup work: `.snapshot-*`
folders in `operations/`, `*.tmp` archives in `operations/backups/`, uploads and
`.inspect-*` folders in `operations/restores/`, and `.agentpier-restore-<uuid>`
stages. A restore stage left by a crash is removed at the next server start. The restore report lists profiles that need a new login: a
profile counts as logged in when its API key or its CLI's login file
(`codex/auth.json`, `claude/.credentials.json`, `data/opencode/auth.json`) was
restored. On macOS, a managed Claude Code account keeps its login in that file since
2.18 ([sandbox.md](sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)), so a
backup with credentials now holds it, sealed like Codex's `auth.json`. Before, the
login sat in the keychain, which no backup reads, and a restored account had to sign
in again. An account that has not been moved yet (its sessions were never all stopped
since the update) is still in the keychain and not in the backup.

### Secrets the restore did not bring back

The restore report (the CLI's JSON, `restore-report.json` in the restored directory and
the summary under **Settings › Operations › Backups**) names, by kind and by name, never
by secret, every login that came back without its secret, in `secretsElsewhere`. It
reads the restored files and SQLite stores read-only:

| Key                   | What is named                                                                          |
| --------------------- | -------------------------------------------------------------------------------------- |
| `mailAccounts`        | email accounts that travelled without their password                                   |
| `sftpHosts`           | password SFTP hosts whose password the backup did not hold (it was in the vault)       |
| `providerConnections` | provider connections whose key file holds only vault references                        |
| `accounts`            | accounts with their own key that is only a vault reference                             |
| `githubConnections`   | GitHub connections whose token file holds only vault references                        |
| `telegramChannels`    | AgentPier's Telegram channels whose bot token is a vault reference (by bot name)       |
| `agentBots`           | agents' own Telegram bots whose token is a vault reference (by bot name)               |
| `braveKey`            | the Brave Search key, when it is a vault reference                                     |
| `mcpHeaders`          | MCP servers whose header values are vault markers                                      |
| `unchecked`           | the kinds above whose store could not be read; the restore itself does not fail for it |

Only kinds with entries appear; without any, the field is left out and the summary shows
no row. The summary shows one row per kind with the names. An email account asks for
its password in any case ("enter the password again"): the restored account names no
revision, so even the same vault's record is not used. For every other kind the restore
cannot know where the restored folder will start, so it does not call the secret lost:
"kept in the key vault of the installation the backup came from; enter again unless
this data directory uses that vault". Restored onto the same vault instance in place of
the enrolled folder, those references keep working
([tokens in the key vault](#tokens-in-the-key-vault)).

`credentialsRestored` still says only whether the encrypted credentials were restored,
and `credentialsNeedingLogin` keeps its entries; a Plane connection keeps its check
against the restoring AgentPier's own vault there. Every report also holds
`secretsNeverInBackup: ["mcpOAuthLogins", "speechKeys"]`, and the summary says so in a
fixed note: MCP OAuth logins and the speech keys (Deepgram and voice) never travel in a
backup, in either mode; sign in to those MCP servers and enter those keys again.

A restore rebuilds `users/users.json` without sessions, so every user signs in again.
With the capsule, users keep their passwords. Without it, they keep their agents and
settings but cannot sign in, and their chats are not in the backup (they come back
only from a backup with a passphrase and history): the restore report lists each as "User <name> (set a new
password)", **Settings › Users** marks them **Needs a new password**, and
**Reset password** on their page lets them sign in again. A user list the server
would refuse fails the restore.

### Moving a data directory

A restored data directory can be started from another folder than the one it was
restored into, and an existing one can be moved or copied: AgentPier points the
absolute paths it recorded into the data directory at the folder it is started from,
on every start, before they are read. This covers the agent workspaces and
every other path below `assistants/` in `openclaw.json` (with its `.bak*` and
`.last-good` copies) and in OpenClaw's session indexes, OpenClaw's runtime
selection, candidate and update journal, and packaged MCP servers (their command and
program, toolchain folder, a PyPI environment's link to its Python and CPython's
sysconfig). A Hermes installation cannot move, since uv's environment holds absolute
paths: one built in another folder is installed again on the next start of a Hermes
agent, as after a restore. Not followed: skills AgentPier installed into its
own CLI profiles keep the old folder in their record, so after a move they show as
read-only in **Extensions**, without their origin, and cannot be updated or removed
there; the shared settings of managed CLI profiles are imported once more. SSH keys, SFTP and email passwords and HTTP tokens in the
[SSH key vault](ssh-access.md#backups-and-moving-an-installation) do not follow either:
the vault knows an instance by the path of its data directory, so a moved or copied
directory starts without usable keys, SFTP and email passwords and HTTP tokens. Export them
before moving, start AgentPier once so that it takes the tokens back in, and set up the
vault again for the new folder. A moved or copied directory takes the vault's [access key](ssh-access.md#the-vault-access-key) (`vault-access/`) along and keeps it; it starts in file mode unless its new path is enrolled. A copy shares the original's key: if both are enrolled, a process that can read either directory can use both vault instances. Delete `vault-access/` in a
copy before its first start to give it its own key, and run the vault's install
command for it.

Provider connections and provider keys must keep exactly one name per file
(`provider-connections.json`, `provider-connection-secrets/` and an account's
`profiles/<id>/secret.json`): AgentPier refuses to read such a file with a second hard
link. A hard-link snapshot of the live data directory (`cp -al`) therefore makes
account and connection keys unreadable; copy the files instead.
