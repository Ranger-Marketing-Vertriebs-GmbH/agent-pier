# AgentPier operations and portability

How AgentPier stores, backs up, restores and moves its data, and how release packages and the installer work. For everyday use see [backups](backups.md), [installation](installation.md) and [Stable and Preview releases](release-channels.md).

In the app, **Settings › Operations** holds **Diagnostics**, **Backups**, **Updates**, the **Activity log**, **Storage** (free space and the cleanups of the [system status](system-status.md#free-up-space)) and **Development › Components**.

## Storage and consistency

Backups are versioned `.apbackup` archives with explicit regular-file members, SHA-256 content checksums, capture metadata and omissions. Version 2 is a streamed tar.gz without an overall size limit (see [backups](backups.md)); version 1 gzip/JSON archives, bounded to 256 MiB and 20,000 members, remain restorable. The encrypted credential capsule stays bounded. They are private data, including task/history content; “credentials excluded” does not mean arbitrary user text is universally redacted.

The application mutation barrier drains application writes and pipeline transitions before synchronous metadata/SQLite capture. Encryption and compression follow after releasing it. Independent native processes continue running. Each SQLite database is a transactional `VACUUM INTO` snapshot; history files are captured prefixes at recorded times. There is no claim of one globally atomic snapshot across independent native writers. SQLite documents this distinction: [VACUUM INTO](https://www.sqlite.org/lang_vacuum.html).

Included application components are accounts, repository metadata, preferences, pipeline definitions, memory revisions (without the derived search index, which AgentPier rebuilds at start), pinned artifacts, agent settings and audit events. Optional history includes cached Chat, saved terminal/event files and AgentBus inbox history, together with CLI histories, pipeline execution history, unpinned artifacts and the agents' chats, channel messages, workspaces and attachments. History is archived only in backups with a passphrase and then sealed (see [sealed history](backups.md#sealed-history)); without a passphrase it is left out and the backup says so. Existing imported AgentBus history is retained by subsequent backups. Older archives with public history remain restorable.

File Explorer Trash, operation journals and transfer bytes are excluded even when
credentials are included. An application backup is not a File Explorer recovery export;
restore needed files from Trash first and transfer project/file content separately. See
the [File Explorer guide](file-explorer.md#storage-and-backups).

The memory snapshot is sanitized before publication: capability rows and their token hashes are removed from the temporary copy and vacuumed. The live database and live capability files remain unchanged. Runtime request channels, native binding hooks, GitHub session credentials, push subscriptions/VAPID data, sockets, process identities, platform binaries, external local CLI profiles, keychains and repository worktrees are excluded.

`withCredentials:true` adds managed profile files and repository credential files inside a scrypt/AES-256-GCM capsule. The fixed parameters are N=32768, r=8, p=1, a 16-byte random salt, a 12-byte random nonce and a 16-byte authentication tag. The envelope header is authenticated; unsupported parameters are rejected before allocating a key derivation. Passphrases have 12–4096 characters and never enter argv, job records, audit or URLs. Node provides the required primitives without another native addon: [Node crypto](https://nodejs.org/docs/latest-v22.x/api/crypto.html). The capsule also holds password SFTP hosts and their passwords as the sealed component `sealed-sftp-hosts` (`ssh/sftp-hosts.json`); without credentials the plan lists "SFTP hosts and passwords (only in backups with a passphrase, then encrypted)" as omitted, and a host whose password cannot be read is named as omitted; with the SSH key vault, a host whose password the vault holds is sealed without it ([SFTP hosts in backups](backups.md#sftp-hosts-in-backups)). SSH hosts and keys stay omitted either way. See [SFTP hosts in backups](backups.md#sftp-hosts-in-backups). Email accounts and their passwords follow the same rule as the sealed component `sealed-mail-accounts` (`mail/accounts.json`); see [Email accounts in backups](backups.md#email-accounts-in-backups).

Managed caches, node_modules, lock files and SQLite WAL sidecars are excluded from the capsule; recognized native SQLite files use SQLite snapshots. Linked files are refused instead of being followed outside a managed profile. Credentials stored in an OS keychain may still require a fresh login. Native configuration is private and may contain user-managed absolute paths; generated provider paths are regenerated at the next supported launch.

## Restore contract

Restore validates the archive, member paths, duplicate/file-directory collisions, checksums, schema metadata, embedded SQLite schema versions and integrity, project mapping, and credential authentication before publishing a destination. It creates a private sibling staging directory, then renames into an absent target. The target parent must already exist and belong to the current user; its permissions are not changed. The current data directory and its descendants are refused.

Memory project identity contains canonical path, Git common directory and device/inode. A project mapping is an object from the old memory project ID to an existing absolute target directory. Restore recomputes identity and updates project/entry/request/tombstone references plus pipeline verification configuration. Mapping collisions are refused; all revisions and provenance are preserved. Unmapped projects remain historical records until deliberately mapped, rather than being silently attached to an unrelated checkout. One exception: when the backup is restored on the same machine and the folder still has the same canonical path and inode, an unmapped project reattaches automatically even though the device number differs (macOS renumbers volumes at boot); the device number alone never separates projects (see [project identity](memory.md#project-identity)). A mapping keeps computing the target folder's own identity.

Imported sessions carry `imported:{originalStatus,restoredAt,historyOnly:true}` and are stopped with native runtime metadata removed. Imported unfinished runs become cancelled, retain original status in `imported`, and lose workspace ownership, active turns, verification jobs, scheduled quota resumes and pending recovery effects. They cannot launch, push, create PRs, read arbitrary worktree files or authorize cleanup. Historical deletion is separate from workspace deletion.

Every audit event must pass `server/features/audit/audit-schema.js`: the action is `resource.verb` from its lists, `resourceType` is one of its resources, and details pass a per-resource allow list. The store rejects any other event, and the caller only logs that failure, so the change never reaches the activity log. `tests/unit/audit-actions-guard.test.js` therefore parses `server/` and checks every statically resolvable action and `resourceType` against the schema; a new value it cannot resolve must be listed there with a reason. The activity log shows an action in words in the UI language ("Backup created", from the resource and verb catalogs in `web/lib/i18n/*/audit-actions.js`, which must name every resource and verb of the schema) with the raw action beside it, and its **Action** filter offers the actions the log holds (`GET /api/audit/actions`). An event has the source `user`, `system`, `mcp` or `agent`; `agent` marks a change an agent made on its own, such as creating a project ([projects agents create](assistant-workflows.md#projects-agents-create)), and the activity log shows it as made by that agent.

Audit import validates records, preserves IDs/timestamps, and writes transactionally into the empty target audit store. AgentBus messages are placed under `imported-history/agentbus`, with no runtime launches or peers. They are accessible read-only through `/api/operations/imported-history/agentbus` and the per-project endpoint; pending-at-backup messages are never delivered again.

The restore report lists account/repository credential IDs needing login, project mappings and omissions. Repository content and uncommitted files need a separate project transfer. Native CLI histories copied inside an encrypted profile are retained as files, but migration does not claim native resume compatibility across changed paths or CLI versions. When the backup held password SFTP hosts, the report also has `sftpHosts: { restored, withoutProject }`. Its `settings` field names the `config.json` settings it `restored` from the backup (pipeline and preview settings and port ranges, the label rule interval, file limits; Tailscale address, owner login and network mode only when the backup comes from this machine), those taken `fromThisInstance` (the port, and any host-bound setting the restoring instance has, so the address the owner used stays reachable, a tailnet URL included) and those to `setAgain` on another machine; see [Settings in config.json](backups.md#settings-in-configjson).

## MacBook to another Mac or Linux host

1. Export an archive; optionally include encrypted managed credentials/configuration.
2. Transfer or clone project repositories separately. Preserve uncommitted work separately; a Git clone alone does not transfer it.
3. Install the target platform release and tools. Inspect the archive, map old project IDs to target directories, then restore into a new data directory.
4. Use the new directory for the target service. Reauthenticate local/Keychain-backed native accounts, reinstall missing CLI binaries, and enable notifications on each target browser again.
5. Configure remote access for the target host separately: the restore report lists the Tailscale address, owner login and network mode under **Set again in the restored instance**. A restore never carries a source Tailscale identity or Serve configuration, and never replaces the remote settings of the instance that runs it.
6. Start new sessions explicitly. Source native sessions keep running; processes and tmux sockets do not migrate between machines.

## Release implementation

Releases are immutable under `installRoot/releases/<version>`. `current` is an atomically replaced relative symlink; `bin/agentpier` is a stable launcher which defaults to the configured external data directory. Service definitions invoke the stable launcher. Linux retains `KillMode=process`; macOS uses the existing AgentPier LaunchAgent label. Neither update nor rollback deliberately stops native sessions.

The real package builder uses a pinned official Node 24.22.1 platform runtime verified against Node's SHASUMS256, installs production dependencies in private staging under that runtime, builds a bounded `.aprelease`, deletes source staging and performs a relocated native/runtime smoke. Copying this development machine's `process.execPath` alone failed because it requires a sibling libnode dylib; the official self-contained runtime resolves that evidenced portability problem.

Each release contains built `dist`, server/vendor/scripts, production modules and `bin/node`. Four platform artifacts are produced: darwin/linux × arm64/x64. GitHub runner labels are documented by [GitHub hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Tagged workflows publish matching version artifacts and `latest.json`; manual dispatch creates downloadable workflow artifacts only.

The release channel must use HTTPS. Bounded HTTPS redirects support GitHub release asset delivery; HTTP downgrade, invalid platform/version, oversized download, checksum mismatch, archive links/traversal and bad layout/runtime fail before activation. SHA-256 verifies integrity against the configured channel. It is not an independently pinned publisher signature; control of the channel controls the release contents.

Activation uses a detached helper with a durable job and heartbeat. It switches the pointer, restarts only the web service, and verifies the application/version plus a changed process instance ID. Failed health restores the previous pointer and restarts it, unless current data became incompatible with that previous version; in that case new data is preserved and recovery is explicit. Supported schema ranges are checked against persisted SQLite user versions; rollback never copies old databases over new writes. Activation and rollback also refuse a release whose `release.json` does not list `agentpier` in `tmuxNames`, and the release list shows it as not rollbackable: such a release, from before 2.5.0, cannot find the `agentpier-<id>` tmux sessions started since the update. This is a manifest check only; running sessions are not probed.

All old releases are retained. Running sessions can invoke absolute old-release hooks/MCP helpers long after the web service updates, so an arbitrary newest-two pruning policy would break them. Release cleanup is deliberately not automatic.

Cleanup (`release-cleanup.js`) deletes only what the owner selects and refuses the active version, an unsafe directory, any version while the activation lock is held, and a version a process still references. A version newer than the active one is deletable only while it has a staging receipt in `<dataDir>/operations/releases`: the Updates page offers **Delete** on its staged card. A newer version without a receipt may be another installation step's target and stays. Deleting first renames the release directory atomically to a hidden `releases/.deleting-<uuid>` sibling, then removes every receipt of that version and finally the renamed directory, so a removal that fails partway never leaves an activatable half-removed release; listings ignore `.deleting-*` and the next cleanup sweeps it. It records `release.deleted` with the version and, for a staged one, its `stagedIds`. A deleted version is no longer available for rollback or activation. Sessions are migrated and orphaned processes stopped only for versions older than the active one.

The job view (backups, restores, updates and release cleanup) follows its job over the [live channel](architecture.md#live-channel) and stops at the first terminal status; a finished backup also updates the settings summary. While **Show sessions** is open for an old release, the server samples its session list every 3 s and pushes it; a release job's status change pushes it at once. Without the live channel the job is read every 1.5 s and the session list every 3 s, only while the tab is visible.

## Installer and exact commands

From a clean source checkout, the installer does not require `npm ci`. It can bootstrap a verified private temporary Node runtime when a suitable Node is absent. Missing `curl`, `tar` and SHA-256 tools are installed before bootstrapping Node. Host tmux/Git installation is enabled by default. On macOS missing Homebrew is installed using its [official installation script](https://docs.brew.sh/Installation), with terminal input preserved for confirmation and sudo authentication. Without a terminal the script uses Homebrew’s `NONINTERACTIVE=1` mode. Downloads must complete successfully over HTTPS before execution, and temporary files are removed on exit. On Linux it supports apt, with interactive sudo authentication in a terminal (or direct apt when run as root). Noninteractive runs require sudo permission without a password. On other distributions, install the missing packages with your package manager first.

```sh
sh scripts/install.sh \
  --archive /absolute/path/agentpier-darwin-arm64.aprelease \
  --install-root "$HOME/.local/share/agentpier-app" \
  --data-dir "$HOME/Library/Application Support/AgentPier" \
  --service
```

`--skip-dependencies` disables host package installation while still checking prerequisites. `--install-dependencies` remains accepted for compatibility. `sh scripts/install.sh --dependencies-only` repairs missing host prerequisites without requiring an archive or changing an existing release/data layout; restart the web service afterwards. It cannot be combined with release or service options. `--service` installs/restarts the user service and records the augmented host PATH. `--port PORT` sets the web port (default 4380) and keeps it in the data directory's `config.json`; a taken port is never replaced automatically: on a terminal the installer offers free ports and asks, without one it fails and names a free port for `--port`. To repair an old service PATH, rerun `node scripts/service.mjs install` from an updated checkout with the original `AGENTPIER_INSTALL_ROOT` and `AGENTPIER_DATA_DIR` environment variables. For Linux choose the matching artifact and a stable data path such as `$HOME/.local/share/agentpier-data`. Never point the data directory inside a release directory. No private username or machine address is built into the installer.

Manual start uses `"$HOME/.local/share/agentpier-app/bin/agentpier"`. Existing source-checkout installation remains `npm ci`, `npm run build`, `npm start`, followed by optional `npm run service:install`. A versioned install is required for activation; the Settings UI reports this accurately while source checkouts can still create backups and run diagnostics.

Build a release on its target OS/architecture:

```sh
npm run build
node scripts/release-package.mjs /absolute/output/agentpier-darwin-arm64.aprelease
```

Versioned installations use the [official GitHub releases](https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases) by default. Set `AGENTPIER_INSTALL_ROOT` and `AGENTPIER_DATA_DIR` before service installation; `AGENTPIER_RELEASE_CHANNEL` optionally overrides the default HTTPS channel. The web service checks the selected channel for a newer version on its own, a few minutes after it starts and then once a day (each run moved by up to 30 minutes); that is the same check as **Check for updates** under **Settings › Operations › Updates**, it refreshes the menu's update hint, the start page and **Settings › Operations › Updates**, and sends the **Update available** [notification](notifications.md) once per version to devices that switched it on (off by default). **Check for updates** itself never notifies: the person who started it sees the result, and a version it found counts as known, so the automatic check does not announce it later either. A failed check (offline, unreachable channel) is retried the next day, logged once per failure streak and never notified. Staging and activation still happen only on explicit request. Downloads use the reviewed release's version tag and checksum. Older versions are not offered as updates; use the separate rollback action to return to a compatible installed version.

```sh
node scripts/operations.mjs doctor --deep
node scripts/operations.mjs backup --with-credentials --passphrase-stdin
node scripts/operations.mjs inspect --archive /absolute/backup.apbackup
node scripts/operations.mjs restore --archive /absolute/backup.apbackup \
  --target /absolute/fresh-data --project-map /absolute/project-map.json \
  --passphrase-stdin
node scripts/operations.mjs release-check
node scripts/operations.mjs release-stage --version 1.1.0
node scripts/operations.mjs release-activate --staged-id STAGED_ID
node scripts/operations.mjs release-rollback --version 1.0.0
```

`doctor` prints the report as JSON and exits nonzero when a check fails. Each check has an `id`, a `status` (`ok`, `warn`, `fail` or `skip`) and an English `summary` as diagnostic evidence. Only checks that warn or fail carry a `remedy` (English text) and a stable `remedyId`; Settings → Operations → Diagnostics shows the translated remedy under “Suggested fix”. A check also carries `summaryId` and `summaryArgs`, from which the page shows its summary in the UI language, and a check of a named thing (an account, a model access, a project) carries its name as `subject`, so the page heads it “Model access: OpenRouter” instead of the id. The **Project** scope checks the projects of the Projects page (the memory projects; the CLI reads them from `memory/memory.sqlite`).

Passphrase-stdin consumes one bounded line; supply it through a password manager or private stdin, not a literal secret in shell history. CLI operation failures exit nonzero. The API schema and UI job semantics are in [operations-contracts.md](refactor/operations-contracts.md).

Initial installation with `--service` waits for the installed version at `/api/health`. If health fails, the installer reports failure and preserves the selected release and data directory for inspection; service registration alone is not reported as a healthy installation.
