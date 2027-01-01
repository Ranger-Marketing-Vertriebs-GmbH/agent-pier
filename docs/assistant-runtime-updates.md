# Managed assistant runtime updates

The installer prepares the OpenClaw and Node versions shipped in AgentPier's runtime
manifest (`--with-assistants`, or a rerun with assistants enabled). After an
AgentPier update, an enabled installation stages that candidate in the background
at startup, under the installation lock, without changing `assistants/runtime.json`
and without delaying the start. A first installation selects its initial runtime;
subsequent starts use the existing selection. No upstream updater
or arbitrary version input is exposed.

The update journal, maintenance, snapshot, blockers and retention are AgentPier's own
(`server/features/assistants/runtime-update*.js`, `runtime-retention.js`). They reach
OpenClaw only through the host sub-port of the
[agent runtime port](adr/0006-assistant-runtime-port.md): installing, the shipped
version, the Doctor migration and its cleanup are in the OpenClaw adapter
(`runtimes/openclaw/`: `runtime-manifest.js`, `runtime-install.js`,
`runtime-provisioning.js`, `runtime-doctor.js`, `openclaw-lifecycle.js`).

**Agents › Runtime › OpenClaw updates** shows the current and target versions (the old address `/settings/assistants` opens this tab). Preparing the update
does not interrupt work. Activation enters maintenance, checks assistant/channel/
scheduled work, stops the owned Gateway, and creates a private snapshot before
switching the selection. Authenticated readiness and read-only reconciliation must
succeed before admission resumes. Active and uncertain work must be resolved first:
**Activate update** never cancels or resends anything. **Pause agents and update**
resolves it for you after a confirmation ([below](#pause-agents-and-update)).

An activation refused before the Gateway stops keeps the old version running and
leaves maintenance again: the scheduler is restored and channel work resumes. The
status names the reason:

- `UPDATE_BLOCKED` always lists its blockers. The status keeps the codes
  (`blockers`): `ASSISTANT_WORK` (an agent chat still works or awaits review),
  `TEAM_WORK`, `CHANNEL_WORK` (a Telegram input or notice still open; acknowledge it
  in the agent's **Channels › Telegram activity**), `ACCOUNT_LOGIN`, `WORKFLOW_WORK`
  and `SCHEDULED_WORK`. It also names each blocking item
  (`blockerItems`), and the panel lists them under **Open work**: what it is, its
  agent, since when it waits, and a link to where it is resolved (the chat, the
  agent's **Channels › Telegram activity** or **Automation**, the lead's chat for a
  team task, **Connections › Model access** for a sign-in).
- `UPDATE_CONFIG_BUSY`: the Gateway refused the configuration write that pauses the
  scheduler. OpenClaw admits 30 `config.patch` a minute per connection and refuses
  the rest with the wait it asks for (`retryAfterMs`). Every live configuration
  write (`runtimes/openclaw/live-patch.js`) waits that long and sends the patch once more, within one
  minute in all; a wait beyond that fails at once instead of repeating the patch.
  Try again a minute later.
- `UPDATE_PREPARE_FAILED`: another failure before the stop.

An activation that fails after the stop and rolls back cleanly (`UPDATE_ROLLED_BACK`,
also after a failed migration, `UPDATE_MIGRATION_FAILED`) answers HTTP 409 with the
key `updateRolledBack`: the previous version and its data are back, the update ends
`rolled_back` with its diagnostic and failed step, and the owner can activate again.
Only a rollback that needs recovery answers 503.

An update that committed but could not let the agents work again
(`UPDATE_RESUME_REQUIRED`: the Gateway crashed right at the commit, so the scheduler
could not be restored) answers 503 with the key `updateRecoveryPending` and stays
`committed`, in maintenance. The supervisor restarts the Gateway by itself; once it
reports ready, the journal finishes the update the way startup recovery does
(`RuntimeUpdates.followResume`: `recover()`, which keeps the current state and never
restores the snapshot), at most three times per failed resume. The same holds for a
rollback that committed and could not resume. Until then, and whenever an update
needs recovery while nothing runs, every refused change of the agent routes (a chat
message, for example) answers 409 with `updateRecoveryPending` instead of "a request
is still running": it names the unfinished update and **Agents › Runtime › OpenClaw
updates › Continue recovery** (`maintenanceGate` in
`server/http/routes/assistant-runtime-updates.js`). While an update or a recovery is
running, the refusal stays `active`.

### Blocker items

`server/features/assistants/runtime-update-blockers.js` reads every item without
changing anything. Each has `id`, `code`, `kind`, `agent` (`{ id, name }` or null),
`since`, `link`, `resolution` and `revision`; it carries no message, command or
routine text. `revision` is a digest of everything the resolution depends on (the
state of a turn, an input or an action, a team's members), so it changes whenever
the item does.

| `kind`           | Code             | What it is                                              | `resolution`               |
| ---------------- | ---------------- | ------------------------------------------------------- | -------------------------- |
| `chat_turn`      | `ASSISTANT_WORK` | a running turn, or one of unknown outcome not reviewed  | `stop`, `review`           |
| `chat_summary`   | `ASSISTANT_WORK` | a long chat's summary running in the Gateway            | `wait`                     |
| `team_task`      | `TEAM_WORK`      | a team approved, queued or running, or a member busy    | `cancel`                   |
| `channel_input`  | `CHANNEL_WORK`   | a Telegram input not yet delivered or reviewed          | `close`                    |
| `channel_notice` | `CHANNEL_WORK`   | a Telegram notice not yet delivered or reviewed         | `close`                    |
| `login`          | `ACCOUNT_LOGIN`  | a model account sign-in in progress                     | `none`                     |
| `workflow`       | `WORKFLOW_WORK`  | an agent action approved, executing, running or unknown | `cancel`, `review`, `wait` |
| `routine_run`    | `SCHEDULED_WORK` | a cron run (reminder, routine, check-in) running now    | `wait`                     |

`GET /api/assistant-runtime/updates/blockers` returns `{ items }` for the
confirmation, read only (users' unknown turns are not settled by it).

### Pause agents and update

Successfully started coding CLI sessions do not block a runtime update. Their
`session_start` action keeps the state `running` as the launch receipt, even after
the CLI ends; it is not work executing in the agent runtime. The update leaves
these actions and sessions untouched. A pending notification of the start resumes
after maintenance. Starts that are still approved, executing or of unknown outcome
remain blockers with their usual cancel, wait or review resolution.

**Pause agents and update** (German **Agenten anhalten und aktualisieren**) sits
beside **Activate update** and works whether or not the last activation was blocked.
It opens a confirmation that reads the current items and says for each what will
happen. Confirming sends `POST /api/assistant-runtime/updates/activate` with
`{ "resolveBlockers": true, "items": [{ "id", "revision" }] }`, exactly the items the
dialog showed. The server then:

1. enters maintenance: admission closes, cron is switched off and channel workers
   stop, so no new turn, routine run, delivery or action can start until the update
   ends;
2. reads the items again. If any is not among the confirmed ones with the same
   revision (new, or changed since the dialog opened), or a sign-in is in progress,
   it touches nothing, leaves maintenance and refuses with `UPDATE_BLOCKED` and the
   current items;
3. resolves each confirmed item through the path the owner would use by hand:
   - a team task is stopped like the owner's team stop (`TeamService.stop`: pending
     member requests withdrawn, queued members cancelled, running ones aborted); once
     its members' turns ended the team records its end, and its report reaches the
     lead after the update;
   - a running chat turn is aborted in its Gateway session like the stop control and
     recorded as `cancelled` (reconciliation does not run in maintenance); a turn of
     unknown outcome is aborted and marked reviewed, as a user's own review does;
   - a Telegram input the review action accepts is closed through it (**Acknowledge
     without resending**); any other open input or notice (queued, waiting for
     transcription, a reply waiting to be sent) is closed as reviewed with
     `RUNTIME_UPDATE_CLOSED`, which **Telegram activity** explains. An input whose
     turn is still unresolved stays open. Nothing is sent to Telegram or handed to
     the agent again;
   - an agent action approved but not started is cancelled, a coding run through its
     pipeline's cancel, and an unknown outcome is reviewed, as the owner's
     **Reviewed** decision does. Their follow-ups to the agent run after the update;
   - a routine run, a chat summary or a command, transfer or email executing right
     now cannot be stopped from AgentPier: the update waits up to two minutes for it
     to end while nothing new starts;
4. reads the blockers again. What remains (a failed abort, a run still going) is
   reported as `UPDATE_BLOCKED` with exactly those items, and maintenance is left;
   what was resolved stays resolved;
5. otherwise runs the usual activation: Gateway stop, snapshot, Doctor, validation
   and, on failure, rollback.

A sign-in in progress is never cancelled for an update, although its own cancel
exists: it is the owner's interactive device-code flow, possibly being completed in
another tab at that moment, and cancelling it would throw away a code the owner may be
entering. The dialog lists it with the hint to finish or cancel it under
**Connections › Model access**, keeps its confirm button disabled, and the server
refuses it as above. Once a refused activation names a sign-in, the button itself is
disabled with the same hint.

Every forced resolution is audited on the agent (`assistant.cancelled` for a stopped
turn, team task or action, `assistant.updated` for a reviewed or closed one) with
`kind: "runtime-update"`, `via: "runtime-update"`, `item` (the kind above), `result`
(`cancelled`, `reviewed` or `closed`) and the item's id as `entryId`; one that failed
is audited with outcome `failure`.

Leaving maintenance re-applies every agent only when the Gateway restarted meanwhile
(its launch generation changed). A refused activation therefore costs two
`config.patch` (pause and restore), not a recompile of every agent that would spend
the Gateway's write budget for the next attempt.

When the candidate has a different OpenClaw version, activation runs OpenClaw's own
migration between the snapshot and the candidate's first start, in phase `migrating`
(shown as "Migrating data"): the candidate's `openclaw doctor --fix --non-interactive`,
in the stopped runtime's environment, with `OPENCLAW_SERVICE_REPAIR_POLICY=external`
so it never repairs a system service. OpenClaw 2026.10.7 needs it: its Gateway
refuses an agent database below schema 25 until Doctor migrates it. Its output goes
to `logs/gateway-console.log`; only the exit code counts. It takes about 16 seconds
for one agent, is bounded to ten minutes and runs in its own process group, whose
identity (pid, start time, executable, boot) is recorded in the update journal
before it is awaited. Any other end than exit 0 (an error, a signal, the timeout, an
unreadable identity) fails the activation with `UPDATE_MIGRATION_FAILED` and
restores the snapshot like any failed activation. After every run AgentPier removes
what Doctor keeps for its own manual recovery, because it holds private data and
credentials in plain form: the `*.pre-startup-migration-*.bak` copy of each
migrated database with its `-wal`, `-shm` and `-journal` files, and the
`state.update-captures/` folder beside `state/`. A rollback removes them as well.
For Doctor's run AgentPier takes every plain `models.providers.*.apiKey` out of
`openclaw.json` and puts the keys back afterwards, on success and on failure.
2026.10.7's Doctor would otherwise copy each key into OpenClaw's auth profile store
(`config_machine_state`, `authProfiles.store`), where it outranks `openclaw.json`: the
model would first receive a key the owner had since rotated, and a removed key would
stay in OpenClaw's state and its backups. A crash in between restores the snapshot,
keys included.
Startup recovery of an activation that crashed in `migrating` first stops a Doctor
that outlived AgentPier, but only a group it can attribute to the recorded one (the
same boot, every member started after it, one running the runtime's own Node). A
group it cannot attribute while it still exists keeps the update in
`recovery_required`, retried at the next start, instead of restoring under a
running migration. A same-version runtime change (a new Node or lock) runs no
migration.

#### Routine inference accounts

An agent-turn cron job (an AgentPier routine, a reminder run or a job an agent
scheduled itself) may carry a recorded inference account (`inferenceBinding`), which
its runs use instead of its agent's account.

OpenClaw 2026.12.18 records none for a new job and selects the account of a job
without one as a chat turn does, so such a job follows its agent. A job that a
2026.11.13 installation created keeps the account it recorded through the update,
and a change of the job's model removes it.

OpenClaw 2026.11.13, the rollback target, runs a job on a stored account (an
AgentPier-held ChatGPT login) only with that account recorded; otherwise each run
fails at once with "Automation has no recorded inference account". It records the
account when a job is created and on a `cron.update` that selects `model@profile`.
Configured provider keys need no recorded account.

AgentPier therefore:

- writes its access-only profiles with an empty `refresh`
  ([model connections](assistant-model-connections.md)), before every Gateway start;
- once the Gateway is ready, and after an agent's model or account changes, adopts
  the agent's account for every agent-turn job of the agent that records another one,
  and on the rollback target also for one that records none
  (`openclaw-routine-accounts.js`): one `cron.update` selecting
  `<model>@<profile>`, then one giving the job its own model choice back, so it keeps
  following the agent's model. It reads the recorded accounts read-only from
  OpenClaw's cron store, so the repair is idempotent;
- reports a job OpenClaw refuses (signed-out or expired login, another provider) in
  the server log, and the routine's failed runs show the account cause in its
  details until the account is usable again.

The native contract `assistant-routine-account-contract.test.js` pins this on the
pinned runtime: a job stored without an account is refused, runs after the repair,
and a routine created by AgentPier records the account itself. The fixture-provider
routine contracts could not see it, since a configured key needs no account.

### Validation and diagnostics

After the candidate's first start, validation (`runtime-update-validation.js`,
also run by a rollback's start) first waits until the Gateway admitted the agents it
prepares in the background: after a Doctor migration OpenClaw 2026.11.3 opens,
migrates and publishes each agent one by one once it listens, and the roster reports
an agent `agent-database-inspection-pending` until then. The wait is the one
configuration writes use (`runtimes/openclaw/agent-admission.js`): it ends once no
agent is pending, or after 2 minutes without one being admitted; the checks then
run and fail on the agents still pending. The checks, each named in a failure:

- `host`: the Gateway is connected;
- `routines`: its scheduler is paused while maintenance holds it;
- `roster` and `roster:<runtimeAgentId>`: the roster lists every OpenClaw agent
  with an effective revision, and none of them carries an admission refusal;
- `session:<conversationId>`: every chat's native session can be described;
- `blockers`: no work blocks the update.

OpenClaw 2026.11.3 refuses an agent for the Gateway's lifetime when a concurrent
model runtime refresh superseded its publication (refusal
`agent-database-inspection-failed`, reason "prepared model runtime publication was
superseded"); a restart publishes it again. When a check fails while the roster
names such an agent, validation restarts the Gateway once (stop, start, wait for
admission) and runs the checks again; a second failure stands. AgentPier no longer
causes that refresh itself (`assistant-gateway.md`, "ChatGPT assistant accounts"),
and the `superseded-publication-retry` patch below retries the publication inside
OpenClaw.

When an activation fails after the Gateway stop, the journal records where before
the rollback starts: `diagnosticStep` (`stop`, `snapshot`, `migrate`, `start`,
`validate` or `verify`, the snapshot check after validation), `diagnosticCheck`
(the validation check above) and `diagnosticErrorCode` (the most specific stable
code: an admission refusal's code, the Gateway's error code such as `UNAVAILABLE`,
or AgentPier's problem key). Only names matching fixed patterns are kept, never a
message, a path or a secret, and the server log names the same three. The status
reports them while the update rolls back, is restored or needs recovery, and the
update panel shows them under the diagnostic as "Failed step: Check
(session:c1 · agent-database-inspection-failed)". Staging again clears them.

The snapshot covers Gateway home, state and workspaces, plus all AgentPier SQLite
ledgers under the assistant root. The workspace root is shared with Hermes agents
(`<data>/assistants/workspaces/<id>`): the snapshot leaves their folders out, and a
rollback removes and restores only the OpenClaw agents' folders, so a Hermes agent
keeps what it wrote meanwhile (`runtime-update-scope.js`). Gateway home/state files that start with the SQLite header are copied with
`VACUUM INTO`, so each copy is self-contained; every other file, including any
database in a workspace, is copied byte for byte. Metadata records the previous and candidate runtimes,
schema-sensitive ledger digests, each ledger table's highest row at the fence and
snapshot integrity. Files use mode 0600 (owner execute bits are kept) and directories 0700. The snapshot runs on asynchronous file I/O and does not block other requests.
Files are copied with `COPYFILE_FICLONE`: a copy-on-write clone only where the
platform supports it through Node (Linux btrfs or XFS reflinks); everywhere else,
macOS included, each file is copied in full. Every file is flushed to disk, which
costs a few milliseconds per file (measured on APFS: about 5 ms); a snapshot of
many small files therefore remains bound by their number rather than their size.

Installed dependencies are not part of the snapshot: every `node_modules` folder
below `workspaces/`, at any depth, is left out with everything inside it and listed
under `omittedDependencies` in the snapshot manifest. A Remotion project's
dependencies, for example, can be several GB in hundreds of thousands of files.
A rollback keeps the live ones: before it replaces the workspaces it moves each
listed folder by rename into `backups/<id>/dependencies/`, and after the restore
moves it back to the same place. A folder that cannot be moved (another file
system, a missing parent after the restore) is deleted with the rest of the live
tree, logged, and missing afterwards; the agent then installs the dependencies
again (for example with `npm install`). A rollback repeated after a crash returns
what an earlier attempt had moved aside. A symbolic link named `node_modules` is a link, not a folder, and is copied
as one. `node_modules` folders below Gateway home and state are copied as before.
While the snapshot runs, the update status shows its progress in bytes against the
estimate of the free-space check ("Creating backup: 2.1 GB of 6 GB"); the estimate
leaves out the same folders.

Real workspaces contain links. Symbolic links are copied as links and never followed.
A relative link that stays inside its tree is part of the integrity digest; absolute
or escaping links are copied too, but excluded from the digest and listed in the
snapshot manifest. Hard-linked files are copied as independent files. Sockets and
FIFOs are skipped and listed. A file owned by another user or an unreadable entry
fails the snapshot; the update status names its relative path (`SNAPSHOT_FAILED`).

Credentials are sealed in the backup with AES-256-GCM: OpenClaw's auth stores
(`auth-profiles.json`, `auth-state.json`, `auth.json`, `oauth.json` and
`state/credentials/`), its credential tables (`auth_profile_store`,
`auth_profile_state`, `secret_store_entries`, `config_machine_state`, MCP OAuth
stores, device and worker credential tables), the secret members of `openclaw.json` and of each copy beside
it that parses as JSON, such as `.bak*` and `.last-good` (Gateway, cron and plugin
tokens, provider API keys, headers and MCP server environments; a copy that does not
parse is left out) and the Telegram bot tokens in
`channels.sqlite`. Each backup has its own key under `assistants/backup-keys/`
(0600), never inside the backup. Logging out of a model account, changing a provider
connection, or rotating or disconnecting a Telegram bot destroys every backup key
before the change, once the change has been admitted (a change refused for active
work or a running update keeps the keys). Keys are unlinked after a best-effort
overwrite; the guarantee rests on unlinking and on keeping keys out of backups, not
on the overwrite reaching the storage medium. Update backups written before sealing
existed (snapshot format 1) hold these credentials in plain text; the same
revocation deletes them entirely. A later rollback restores history and state but leaves the
affected credentials absent; the status asks the owner to sign in again. MCP OAuth
logins are the exception: a logout keeps the keys, because host backups never hold
them. AgentPier remembers each cleared MCP login (name, URL, time; at most 500), and a
rollback queues every one cleared since the snapshot as a deferred logout before the
Gateway starts again, so a server with that name and URL stays uncompiled until the
logout went through. With the
[SSH key vault](ssh-access.md#http-tokens-in-the-vault), moving a Telegram channel's bot
token, or the bot token of an agent's own bot, into the vault destroys every backup key
as well, the same effect as a token rotation. The move therefore waits while an update
still needs recovery: these tokens stay plaintext, and the backup keys intact, until
the recovery is done.
With agents switched off, AgentPier reads the update state from disk for this
(`update.json` and `runtime-maintenance.json`); a state file that exists but cannot be
read counts as pending. Deepgram
keys live outside the restore boundary. The per-start Gateway TLS key is not part of
any snapshot; it is generated again on each start. Central accounts and coding
sessions are outside this restore boundary. Backups must not be attached to
diagnostic reports.

Host backups (Settings → Operations → Backups) include `assistants/` except `logs/`, `runtimes/`,
`npm-cache/`, `tmp/`, `backups/`, `tls/`, `backup-keys/`, `state.update-captures/`
(Doctor's plain pre-repair capture, should one survive a crash), the Gateway ownership
record, the reminder webhook secret and the host-bound runtime state (`runtime.json`,
`candidate.json`, `update.json`, `runtime-maintenance.json`), and, as in update
snapshots, every `node_modules` folder below `workspaces/`. A host backup is refused
with 409 while a runtime update or provider change is running; update or maintenance
state left behind without one (a crash, a failed recovery, a dormant install) skips
the agent data with a declared omission instead. The agents' private content
(workspaces with attachments, `shares/`, OpenClaw's transcripts, session index,
media and memory index, every file below `state/` outside a configuration
allowlist, and the private rows of the agent databases, whose public copies keep
only configuration tables) is archived only in backups with history and a
passphrase, sealed; see
[backups](backups.md#what-a-backup-holds). Live databases are copied
consistently first. MCP OAuth logins (`mcp_oauth_stores`,
`mcp_oauth_pending_authorizations`) are always left out, like the MCP servers they
belong to; a restore drops them from older backups too. Absolute paths below `assistants/` in `openclaw.json` (and its
`.bak*` and `.last-good` copies, sealed like it) and in
OpenClaw's legacy session index (`state/agents/*/sessions/sessions.json`) are stored
relative to that folder and point at the restored location after a restore; a path
that would leave it rejects the archive. The Gateway's default workspace is set from
the current installation on every start, whatever the configuration says, and a data
directory started from another folder than the one these files name (restored
elsewhere, moved or copied) has every path below the recorded `assistants/` folder
rewritten to its own on each start, together with the runtime selections
([backups](backups.md#moving-a-data-directory)).
Workspaces that exceed the backup budget are left out as a declared omission. When
the remaining agent data alone exceeds it, the whole `assistants` component is left
out with the declared omission "Agent data too large" instead of failing the host
backup. An `openclaw.json` or session index that is not valid JSON is left out with
the declared omission "Unreadable agent runtime files", so the archive stays
restorable; a restore still rejects such files, or escaping paths, in a crafted
archive.
Credentials use the same sealing: with credentials and the feature on, they are sealed
under the backup's own key in `assistants/backup-keys/`, which every logout or
revocation above destroys and which deleting the host backup also removes. Otherwise
they are left out and no key or work folder is created under `assistants/`. A restore
can unseal them only on this host while the key exists; otherwise the restore report
lists `assistants` under credentials needing a login. The Deepgram speech connection
(`speech/`) is not part of host backups. The opt-in switch (`assistant-feature.json`
in the data directory) is not restored either: a restored data directory with stored
agents comes back enabled through the same migration as an upgrade, and installs its
runtime again on first start.

Activation checks free space first: it needs twice the estimated snapshot size and
is refused with `INSUFFICIENT_SPACE` before maintenance or any copy. Retention keeps
the two newest successful backups and the backup of an unresolved recovery, and
removes all others with their keys. The owner can also delete a backup by hand under
**System status › Storage › Free up space › Update backups**, which lists each
backup with its date, size and update; it is removed with its key the same way, and is
refused while an update phase, a pending rollback or an unresolved recovery may still
need a backup ([system status](system-status.md#free-up-space)). After an update completes or rolls back, it also
deletes installed runtimes that neither the selection, the candidate nor an unresolved
rollback target uses. Startup removes all abandoned snapshot work files and, under the installation
lock, installation stages older than one hour; a successful installation clears
the npm download cache.

Before admission resumes, failure can restore the previous Gateway state and runtime
together. AgentPier ledgers must still match their snapshot; an extra recorded effect
or schema change leaves the service stopped instead of erasing that evidence. The
restore path does not replace live database handles. Once the journal records a
commit, recovery preserves current state even if the process crashes while admission
is resuming. The same rule applies after a successful rollback. A damaged journal or
snapshot requires recovery; it does not silently start the candidate.

A rollback starts the restored runtime again only when its Gateway was not stopped
before the activation, and only when this AgentPier can start that version at all:
the pin or one of its `rollbackTargets` (host `startable`). A previous runtime it
cannot start, such as the 2026.10.9 an installation updated from v2.19.0 still
selects, gets its data and selection back but stays stopped, as it was before the
attempt; the update ends `rolled_back` with its diagnostic and the staged pin, and
the owner can activate it again. A Gateway that had already failed before the
activation and fails to start again after the restore is left stopped the same way
instead of requiring recovery; one that was running and fails to start does require
it. When a rollback left the Gateway stopped this way, the next activation starts
the pin after it commits, as the first one would have, unless the owner stopped the
agents under **Agents › Runtime** since: their switch (`assistants/settings.json`)
decides. The wish survives an attempt refused before the stop (blockers, a busy
configuration). While the Gateway is stopped, its status (`GET
/api/assistant-runtime`) names the version the update selected last (host
`selected`), never a candidate that was rolled back. `recover()` finishes a
rollback that an earlier build left in `recovery_required` on such a runtime the
same way: it restores the snapshot again and ends `rolled_back`.

The application maintenance adapter must gate all mutations, pause and join channel,
team, login and reconciliation workers, and await native webhook handlers after the
Gateway stops. Startup invokes update recovery before starting those workers. The
maintenance adapter also disables native cron before candidate validation and
restores its prior enabled state only after commit. A private maintenance marker
survives process loss during provider changes; recovery refreshes the current
model configuration and resumes current state without restoring an old backup.
Overlapping credential changes and runtime updates are rejected. History reads
serve the cache during maintenance and fence late writes across a maintenance
cycle.

From the snapshot until the post-start check, the ledger connections are fenced:
request, reminder, team and channel writers are refused. Only work inside the
update's validation scope may write, and rows it inserts are recorded. The check
excludes exactly those rows; any other inserted, changed or deleted row still forbids
rollback.

Staging an identical runtime records no candidate, and the status reports
`updateAvailable: false`. Installation takes a cross-process lock
(`runtimes/.install.lock`, created with `O_EXCL`, naming the holder's pid and start
time); a second process gets `RUNTIME_BUSY`, and a lock whose holder is gone is
reclaimed. A failed staging keeps the active selection and reports
`UPDATE_STAGE_FAILED` with its cause (`diagnosticCause`): the failure's stable code
(`ENOSPC`, `ECONNRESET`, `DOWNLOAD_IDLE_TIMEOUT`, …) and, for a refused download, the
upstream HTTP status. The update panel and the Hermes state row show it as
"Cause: ECONNRESET" or "Cause: HTTP 429", and the server log names both; the
failure's message, which may hold paths or URLs, is never reported. A selection whose runtime directory is missing is reset and reinstalled
on the next start (`RUNTIME_REINSTALLED`). A selection without a dependency lock is
refused (`RUNTIME_LOCK_MISSING`); staging and activating the qualified runtime
replaces it. The managed team plugin accepts the manifest's runtime and its declared
`rollbackTargets` only.

## Verification

Run the installer, activation, lifecycle and HTTP regression tests:

```sh
node --test tests/unit/assistant-runtime-install.test.js \
  tests/unit/openclaw-runtime-lifecycle.test.js \
  tests/unit/runtime-update-validation.test.js \
  tests/integration/assistant-runtime-activation.test.js \
  tests/integration/assistant-runtime-update.test.js \
  tests/integration/assistant-runtime-unstartable-previous.test.js \
  tests/integration/assistant-runtime-lifecycle.test.js \
  tests/blackbox/assistant-runtime-update-routes.test.js
```

The opt-in native test reuses only an installed runtime's immutable executables.
It creates and removes its own temporary mutable state, needs no model credentials,
and verifies staging, same-version activation, authenticated roster access, restart,
and an overdue cron job remaining unexecuted until commit. The cron test activates a
patch-only change (same OpenClaw version, so no Doctor migration); the other one runs
Doctor. A test that runs out of time names the update phase and step it stalled in:

```sh
AGENTPIER_ASSISTANT_UPDATE_RUNTIME=/absolute/path/to/installed-runtime \
  node --test tests/integration/assistant-runtime-update-native.test.js
```

The [cross-version qualification](assistant-release-qualification.md) covers the
update from the rollback target to the pin, activation and rollback after failed
validation. Other version pairs and native hosts remain unqualified.

AgentPier supports only the OpenClaw version it pins; its one rollback target is the
directly previous pin (`rollbackTargets`, 2026.11.13 for 2026.12.18). The team plugin
refuses every other version, so an installation still on an older runtime starts no
agents until the owner activates the staged pin in the update panel. That update runs
every Doctor migration between the two versions in one pass. When it fails, the
rollback restores the older runtime's data without starting it, and the owner can
activate the pin again (see the rollback paragraph above; AgentPier before this fix
left such an update in `recovery_required`, which `recover()` now ends).

The update to OpenClaw 2026.12.18 is one-way: its Doctor migrates the state database
from schema 40 to 42 and each agent database from 42 to 48, and 2026.11.13 refuses the
migrated data. Before commit the snapshot restores the previous runtime and its data;
after commit the update panel offers only the pinned 2026.12.18, and an AgentPier
release that pins 2026.11.13 refuses 2026.12.18 through its team plugin.

Skill Workshop ("Learns its own skills") is the bundled `skill-workshop` plugin, and
OpenClaw refuses to start while a configuration names `skills.workshop`. The compiler
(`openclaw-config/skill-learning.js`) writes the review mode to
`plugins.entries.skill-workshop.config.autonomous.mode`, adds `skill-workshop` to its
restrictive `plugins.allow` and stamps OpenClaw's migration markers
(`meta.migrations.skillWorkshopPlugin`, `skillLibraryToolSplit`), so Doctor treats the
policies as written for the plugin and does not add the `skill_library` tool
(personal skill library authoring) beside `skill_workshop`.

An installation that still selects a runtime older than the rollback target is
updated in one pass, and its stored configuration may hold keys the pinned OpenClaw
refuses. The activation therefore prepares the file right before the candidate's
Doctor reads it (`prepareConfigForVersion`, `runtime-doctor.js`): it moves a stored
`skills.workshop` (2026.11.6 and older) into the plugin's entry and removes
`agents.defaults.heartbeat` and any agent's `heartbeat` (the monitor OpenClaw retired
in 2026.11.6), which every start removes too. A Doctor that finds the file invalid
("Config unavailable; using environment and default agent directory settings") runs
its first repairs on default directories instead of the compiled agents
(AGENTPIER-487).

The migration also leaves no agent with the models its ChatGPT account's discovery
found (such as GPT-6.2-Astra), and OpenClaw (since 2026.11.6) does not run that discovery for a turn:
after the update every turn of such an agent failed in milliseconds ("No
route-compatible authentication source is configured for openai", or "Unknown
model"). See [ChatGPT logins held by AgentPier](assistant-model-connections.md#chatgpt-logins-held-by-agentpier)
for the discovery AgentPier now starts per agent.

## Locked dependency installation

The runtime manifest (`server/features/assistants/runtimes/openclaw/runtime-manifest.js`)
pins OpenClaw, Node and the npm bundled with that Node archive.
`runtime-lock/package.json` and `runtime-lock/package-lock.json`, beside it in the
OpenClaw adapter, ship with AgentPier.
Their combined SHA-256 (package bytes, a NUL separator, then lock bytes) is pinned in
the manifest. The graph fixes registry tarball versions and SHA-512 integrities,
including platform-specific optional packages. Bundled dependencies are covered by
their containing package archive's integrity. They are not listed in the lock:
`npm install --package-lock-only` does not record the children of a bundled
dependency, so Dependabot cannot report advisories for them. In OpenClaw 2026.12.18
those are npm's own bundle, `chrome-devtools-mcp`, `playwright-core`,
`@homebridge/ciao` and `acorn`; `@openclaw/proxyline` and `undici` are ordinary dependencies and
appear in the lock.

When OpenClaw pins a transitive package exactly at a version with a published
advisory, the manifest's `dependencyOverrides` names the fixed version (exact
versions only). For 2026.12.18 these are:

- `parse5` 8.1.1 (pinned at 8.0.1; denial of service through low-surrogate pairing,
  GHSA-wp8c-jm64-5g84).
- `ws` 8.23.4 (pinned at 8.23.0; four denials of service through crafted frames and
  compressed messages).
- `minimatch` 11.0.33 (pinned at 10.2.6; `escape()` missed a leading `#` or `!`,
  fixed in 11.0.8). Version 11 has no `makeRe`, which OpenClaw does not call.
- `domutils` 4.1.2 (3.2.2 came in through `linkedom` and its `htmlparser2` 10; denial
  of service through deeply nested documents, fixed in 4.1.0).

OpenClaw 2026.12.26 still ships the old versions of the last three. The lock refresh writes them as npm
`overrides` into `runtime-lock/package.json`. The lock check refuses a package.json
whose overrides differ from the manifest and a graph in which any locked copy of an
overridden package has another version. The receipt records the overrides; a runtime
installed before they existed has none and still starts. Remove an entry once the
pinned OpenClaw ships the fixed version itself.

### Package patches

A few exact edits of the installed OpenClaw package carry fixes upstream has not
shipped yet (`runtimes/openclaw/runtime-bundle-patches.js`, one list per pinned
version: file, the text it must contain exactly once, its replacement). The installer
applies them after `npm ci` and before the version check; a file that is missing or
holds the expected text not exactly once (and not its replacement exactly once, the
already applied state) refuses the installation with `RUNTIME_PATCH_MISMATCH`.
OpenClaw's own content inventory (`dist/postinstall-content-inventory.json`) records
the patched file's digest and size. The patch identity (a short digest of the list)
is part of the installation directory (`…-lock<digest>-patch<id>`), the receipt and
the runtime record (`bundlePatch`): an installation made before a patch existed is no
longer the shipped runtime, so after an AgentPier update the patched runtime is
staged beside it and the owner activates it through the usual update flow (same
OpenClaw version, so no Doctor migration). Until then the unpatched runtime keeps
running as installed. Starting a patched installation verifies its patches again.

2026.12.18 carries this patch (the package ships minified, so it matches text without
whitespace):

- `lease-release-retry`: the lease release (`releaseOpenClawStateLeaseBestEffort` in
  `dist/openclaw-state-lease-storage-*.mjs`) retries a release that met a SQLite lock
  for 30 s instead of the 5 s busy timeout (`OPENCLAW_SQLITE_BUSY_TIMEOUT_MS`), so a
  plugin lifecycle lease release that meets one lock is retried instead of leaving
  the lease held for 5 minutes (see `assistant-release-qualification.md`, "Lease
  release patch"). Only the release's own window changes: the shared
  `LEASE_CONTENTION_RETRY_TIMEOUT_MS`, which the agent execution also reads, stays as
  shipped. The function is byte for byte the one of 2026.11.13; only the file's
  content hash in its name changed.

OpenClaw takes up interrupted work as upstream ships it; AgentPier does not patch
that out (owner decision since 2026.11.13). After a graceful restart or a crash the start
sends each session that was working "The Gateway restarted while you were working.
Resume your work: …" (`resumeMarkedSessions` in `dist/session-restart-resume-*.mjs`,
which also continues the user messages queued behind it), it adopts every durable
background command that outlived the previous Gateway (since 2026.12.18 every
`exec` with `background: true` and no pty on a host with systemd user units or an
Aqua launchd session; `assistant-gateway.md`, "Background commands are durable"),
and it reports every
ordinary background command the previous Gateway lost with an exec completion notice
that starts a turn in its chat (`settleLostOrdinaryProcess` in
`dist/bash-process-durable-*.mjs`, upstream `docs/gateway/background-process.md` "Lost
background commands"). The notice is written only for a command whose exit always
wakes its chat, silent success included; AgentPier leaves
`tools.exec.notifyOnExitEmptySuccess` at upstream's default (on). How AgentPier adopts
a resumed run into its interrupted turn, so the chat, Telegram and every waiter get its
result, is in `assistant-gateway.md`, "Interrupted turns after a restart";
`assistant-restart-resume-contract.test.js`, `assistant-restart-waiters-contract.test.js`
and `assistant-restart-background-contract.test.js` check them against a running
Gateway.

The 2026.11.13 installation, the rollback target, keeps the patch it was installed
with (`ab2e89dad20d`, the lease release window). An installation is never patched
again, and starting a runtime whose version has no list skips the check of its
patches.

Upstream fixed what earlier patches did, so the pin has none of them:

- `hydrated-tools-*` (2026.11.6): with tool search in directory mode, a directory
  tool the model called by name is not declared in the next request, and 2026.11.6's
  Chat Completions transport replayed its call and result as assistant text
  ("[tool call id=…]", openclaw#202415). Upstream's fix (#202436, 2026.11.9) tells the
  request builder which directory tools are callable in the run
  (`PROVIDER_DEFERRED_TOOL_NAMES`), so their history stays native tool calls while
  the tool list stays unchanged.
- `codex-catalog-client-version` and `-setup` (2026.11.3): ChatGPT-account model
  discovery sends `client_version` to `chatgpt.com/backend-api/codex/models`, and the
  backend lists newer models such as GPT-6.2-Astra only for a recent enough client
  (see `assistant-gateway.md`, "ChatGPT assistant accounts"). 2026.11.6 shipped
  `OPENAI_CODEX_CLIENT_VERSION = "0.169.0"`; since 2026.11.13 OpenClaw sends its
  OpenAI attribution version, its own calendar version (2026.12.18) or `99.0.0`.
- `superseded-publication-retry` (2026.11.3): after a Doctor migration the first
  Gateway start publishes every agent one by one, and a concurrent model runtime
  refresh (a secrets snapshot activation from `models.authRefresh`, for example) makes
  a publication throw `PreparedModelRuntimePublicationSupersededError`. Since
  2026.11.6 the Gateway's `publishAgent` turns that refusal (any plugin lifecycle
  failure) into `AgentDatabaseStartupSupersededError`, which its startup loop retries
  (a retry policy bounds the retries).

Remove an entry, and with it its part of the patch identity, once the pinned OpenClaw
fixes the problem itself.

Patches are keyed by OpenClaw version, so a pin bump drops them unless they are
carried forward. Three guards read the installed package itself, independent of the
patch list, in the runtime patch contract (`assistant-runtime-patch-contract.test.js`)
and `scripts/verify-assistant-installation.mjs`; all three pass on 2026.12.18
unchanged apart from the retry loop's pattern, and accept a formatted and a minified
package:

- The Codex client version: both fail when any `OPENAI_CODEX_CLIENT_VERSION`, literal
  `client_version=` or attribution fallback in `dist` is older than 0.177.0 (the
  minimal client of GPT-6.3-Astra), when an
  attribution-based version has no attribution rule beside it, or when none is found
  at all (`tests/helpers/codex-client-version-floor.js`).
- The superseded publication retry: both fail when no plugin lifecycle failure check
  counts `PreparedModelRuntimePublicationSupersededError`, when `publishAgent` no
  longer converts such a failure into `AgentDatabaseStartupSupersededError`, or when no
  startup publication retry is found (`tests/helpers/superseded-publication-guard.js`).
  A pin that loses the conversion needs the retry patched again.
- The deferred tool-search tools: both fail when the embedded runner no longer hands
  the callable directory tools to the provider (`getDeferredToolEntries`,
  `PROVIDER_DEFERRED_TOOL_NAMES`) or `@openclaw/ai`'s Chat Completions builder no
  longer counts them as declared (`tests/helpers/deferred-tools-guard.js`). A pin that
  loses either half needs the next turn patched again.

Before any download, the installer verifies the lock digest and metadata. It then
checks Node and OpenClaw archive integrity and executes the private, pinned npm with
`ci --ignore-scripts --include=optional`. User/global npm configuration and inherited
credentials do not participate. Missing or inconsistent lock data fails installation;
there is no fallback to unconstrained dependency resolution or lifecycle scripts.

A lock fingerprint is part of the installation directory and receipt. A changed
lock can therefore stage a new candidate even when OpenClaw's version is unchanged.
Staging does not overwrite the current selection. A legacy selection without a lock
digest is not started; the update panel offers staging and activating the locked
runtime through the backup, validation and rollback flow. Starting/reusing a locked
installation checks its lock metadata again. This detects changed lock files; it does not claim immutable or
cryptographically attested installed filesystem contents.

## Bundled search plugins

The runtime also contains the official OpenClaw web search plugins
`@openclaw/duckduckgo-plugin`, `@openclaw/perplexity-plugin` and
`@openclaw/brave-plugin`, each at the OpenClaw version (2026.12.18). They are exact root
dependencies in `runtime-lock/package.json`. The manifest pins each one's
package name, version, plugin id and npm SHA-512 integrity (`searchPlugins`), and
the lock check refuses a graph whose plugin entry differs from the pin or does not
come from the npm registry. `npm ci --ignore-scripts` installs them with the rest
of the graph; they have no dependencies of their own and only a peer dependency on
`openclaw`. Nothing is downloaded at Gateway start.

After `npm ci`, the installer checks each plugin directory
(`app/node_modules/@openclaw/<id>-plugin`): its `package.json` must name the pinned
package and version, and its `openclaw.plugin.json` the pinned id. The receipt
records the pins. The runtime descriptor (`install()`, `ensureAssistantRuntime()`
and `selectedAssistantRuntime()`) exposes them as
`searchPlugins: { duckduckgo: { id, directory }, perplexity: …, brave: … }`.
For a selected runtime, the pins come from its receipt: a runtime installed before
the plugins were bundled, such as one from an earlier lock, reports
`searchPlugins: {}`. A Gateway loads a plugin only when its
configuration names the directory in `plugins.load.paths` and the id in
`plugins.allow`; AgentPier compiles both only for the provider chosen in the web
search settings, and only while an agent uses web search. A plugin directory that
no longer matches its pin (name, version, id, or a symbolic link) fails the
selected runtime's installation check, so the Gateway does not start even when no
agent uses web search.

## Embedding plugin and semantic memory search

The lock also holds OpenClaw's llama.cpp provider plugin
(`@openclaw/llama-cpp-provider`, `runtimeManifest.embeddingPlugin`), checked and
recorded in the receipt like a search plugin and exposed as
`embeddingPlugin: { id, directory }`. A runtime installed before it was bundled, and
a rollback target, reports none: the owner's
[semantic memory search](assistant-gateway.md#semantic-memory-search) is then not
offered (`RUNTIME_UPDATE_REQUIRED`) until the current runtime is activated. A Gateway
loads the plugin only while that setting is on.

With a new runtime the installer also installs the pinned llama.cpp server
(`runtimeManifest.embeddingServer`) below `<data>/assistants/embeddings/`, outside
the runtime directory, the update snapshot and host backups. This never fails the
runtime installation (a host without a pinned build, a failed download or a missing
system library only logs a stable code); switching the setting on installs it again
or names the reason. The embedding model is downloaded only by that switch.

Updates and rollbacks keep memory search working without an update step of their
own, because every Gateway start reconciles the indexes before it spawns:

- The marker that says which search the indexes were built for lives in the
  Gateway's state tree, so a snapshot and its rollback carry it with the indexes.
- A start on a runtime without the plugin (a rollback to the previous version)
  compiles keyword search, switches the setting off with its reason and, if the
  restored indexes were built for local embeddings, rebuilds them for keyword search
  with that runtime's own `openclaw memory index --force`.
- A start whose indexes are older than the setting (a snapshot from before it was
  switched on) rebuilds them for local embeddings, and falls back to keyword search
  if that fails.
- An OpenClaw index-format change of an update is OpenClaw's own: the first search
  rebuilds the index with the configured provider.

The setting itself (`<data>/assistants/semantic-memory.json`) is no ledger and not
part of a snapshot. An activation in progress refuses the switch (`SERVICE_BUSY`).

Existing installations receive the plugins through the normal update path. The
plugins change the lock digest, so an AgentPier update stages a new candidate
installation next to the selected runtime even when the OpenClaw version stays the same.
Activation then switches to it through the backup, validation and rollback flow
described above.

## Fresh native qualification

Run `node scripts/verify-assistant-installation.mjs`. It invokes the shipped installer
in a new private temporary directory, verifies exact Node/npm/OpenClaw versions and
lock receipt and the bundled search plugins, checks authenticated Gateway access, creates a synthetic agent/session,
and verifies history after restart. A second stage must reuse the installation
without downloading/executing an installer or changing the selected runtime/running
Gateway. All owned processes and temporary state are removed; no model credentials
or inference requests are needed.

The `Assistant runtime` CI workflow exercises native Linux x64/ARM64 and macOS
x64/ARM64 runners. A local macOS ARM64 run passed; consult the workflow for the other
host results. This fresh-install smoke test does not replace adjacent-version
activation/rollback tests or qualification of every optional upstream feature.

The same workflow's `native-contracts` job (Ubuntu x64 on pull requests that touch
assistants, assistant channels or `tests/**/assistant*`; nightly, on demand and
before a release also macOS arm64 and Ubuntu arm64) provisions the pinned runtime with `scripts/provision-assistant-contracts.mjs`. That
script runs the installer's `--with-assistants` step against a temporary data
directory. The job caches only `assistants/runtimes`, keyed by OS, architecture,
version, Node version and `dependencyLockSha256`. It then runs every deterministic
native contract with the `AGENTPIER_ASSISTANT_*` variables set. Model endpoints,
accounts and channels are simulated, and no secrets are used. The job fails if any
contract skips. The live provider test stays manual because it needs real
credentials. The cross-version tests need a predecessor runtime, which the current
installer cannot install: the workflow's `cross-version` job (nightly and before a
release) checks out the release tags whose pins are still `rollbackTargets` and
installs each predecessor with that tag's own provisioning script (see
[release qualification](assistant-release-qualification.md#update-paths-installed-users-take)). Native contracts locate OpenClaw internals by their exported symbol
names (`tests/helpers/openclaw-dist-exports.js`), not by hashed chunk file names. A
rebuilt package therefore keeps working, and a missing symbol fails with a message
that names the OpenClaw version.

## Refreshing the reviewed graph

Only maintainers regenerate the lock, as a source change that receives review and
qualification. Product installation never regenerates it. Use an already verified
managed runtime with the manifest's exact Node/npm versions:

```sh
node scripts/refresh-assistant-runtime-lock.mjs \
  --runtime /absolute/path/to/verified-managed-runtime \
  --output /absolute/path/to/review-lock-output
```

The script uses fresh temporary state, verifies the upstream archive, resolves the
new graph with pinned npm and prints its digest. The root dependencies are
OpenClaw's archive plus the manifest's `searchPlugins` pins. With `--keep-graph`
as the last argument, npm starts from the shipped lock and only adds what is
missing, for example after adding a pinned plugin. The qualified transitive graph
then stays unchanged; without the flag, the whole graph is resolved again.
**Do not use `--keep-graph` for a security alert or an OpenClaw version change:**
it keeps every already locked transitive version, including the vulnerable or
outdated one the refresh is meant to replace. Those refreshes always resolve the
whole graph. If OpenClaw pins the vulnerable package exactly, a refresh alone keeps
it: first add the fixed version to the manifest's `dependencyOverrides` (see
[Locked dependency installation](#locked-dependency-installation)). Copy both reviewed JSON files to
`server/features/assistants/runtimes/openclaw/runtime-lock/`, update `dependencyLockSha256` in the
manifest, and run unit checks plus the four native CI installations. A deliberate
refresh may select newer transitive versions and change npm's bundled-package
metadata; the committed lock, not rerunning the resolver, defines an installation.
When changing Node/OpenClaw, also update their checksums, npm version, plugin
compatibility and qualified activation/rollback pairs. Never change private live
runtime files to make qualification pass.

Dependabot never updates `server/features/assistants/runtimes/openclaw/runtime-lock/`. The root npm
entry excludes that path, and a dedicated entry for the directory ignores every
dependency, which also stops security-update pull requests. If Dependabot edited that
lock, the lock would no longer match the pinned digest, and every installation would
fail. Dependabot security alerts for that directory still appear, and they must be
resolved with `scripts/refresh-assistant-runtime-lock.mjs` as described above, never
by editing the lock by hand. That
refresh is one reviewed change: it updates both lock files and the manifest digest,
and the `Assistant runtime` workflow must pass with it. `.gitattributes` marks the
lock as generated, so reviews show it collapsed.

## Hermes Agent runtime

Hermes Agent is the second agent runtime of the
[agent runtime port](adr/0006-assistant-runtime-port.md) (decision 4); agents choose it when they are created
([Choose the runtime](agents.md#choose-the-runtime)). This section covers its
installation and updates. The owner opts in with **Offer Hermes Agent** under
**Agents › Runtime › Hermes Agent**, `--with-hermes` or
`PUT /api/assistant-runtime/hermes {"enabled": true}`; the opt-in is `hermes.enabled` in `<data>/assistants/settings.json`, beside the
runtime switch. Enabling starts the installation in the background and then the Hermes agents;
while it runs, the install state's `installStep` (`{ step, index, of }`: `download`,
`python`, `packages`, `check`, `tools`, from `hermes-install.js` `HERMES_INSTALL_STEPS`)
names the step, which the **State** row shows as "step 3 of 5, installing the Python
packages (about 790 MB)", sampled every 3 s by the `runtimes` live topic;
disabling stops their process sets and keeps the installation for the next opt-in.
When this AgentPier pins a newer release than the installed one, the group shows
**Update** (`POST /api/assistant-runtime/hermes/update`): the new release is installed
beside the selected one and activated through the update journal below; every Hermes
agent's set stops, the snapshot is taken, the sets start on the new release, and a set
that does not get ready on it rolls the installation and the agents' homes back
([validation](#hermes-update-validation)). OpenClaw agents keep running. Work of Hermes agents blocks the update as OpenClaw's work blocks its own
(`runtimeBlockerItems` in `runtime-update-blockers.js`): a turn or chat summary running
in a Hermes agent's chat (`ASSISTANT_WORK`) and a routine run under way on its scheduler
(`SCHEDULED_WORK`); OpenClaw's work does not block it. A refused update reports
`UPDATE_BLOCKED` with the items (`blockerItems` in `GET /api/assistant-runtime/hermes`),
listed under the group, each opening where it is resolved, beside **Pause agents and
update**: it reads the items again (`GET /api/assistant-runtime/hermes/update/blockers`)
and sends `{ "resolveBlockers": true, "items": [...] }` to the update, which resolves
exactly those items as [for OpenClaw](#pause-agents-and-update) (turns stopped through
their Hermes session, unknown outcomes reviewed, routine runs waited for).

**The pin.** `server/features/assistants/runtimes/hermes/hermes-manifest.json` names a
release tag of `NousResearch/hermes-agent` and the commit it names (release `v1.0.8`,
commit `a6a70598`, since 2026-12-23), the SHA-256 of its source archive and of the
`pyproject.toml` and `uv.lock` inside it, the extras (`messaging`, for the messaging
gateway, `mcp`, for the agents' MCP servers, and `ddgs`, for DuckDuckGo web search), the CPython version, a uv version
with the SHA-256 of its release archive per platform (macOS and Linux, x64 and arm64),
and the pypdfium2 release with one wheel and its SHA-256 per platform (`pdfium`), which
AgentPier's pdf tool reads PDF pages with ([Hermes runtime](hermes-runtime.md#pdfs)). The archive
is the commit's, so a moved
tag cannot change what is installed. The archive does not carry the release's own
version (`pyproject.toml` says `1.0.6` at the `v1.0.8` tag, and `0.0.0` before
`v1.0.0`); the version AgentPier shows is the tag without its `v`
(`1.0.8`), or the first 12 characters of the commit for a pin of a bare commit, and
`hermes --version` reports the upstream release date it carries (still `2026.9.24`).

**Installation** (`runtimes/hermes/hermes-install.js`, under its own installation lock
in `<data>/assistants/hermes/runtimes/`): download uv and the source archive (each
retried up to three times after 1, 2 and 4 seconds on a network failure, a stalled
transfer, a server error, or a 408, 425 or 429 without a quota hint) and check
both hashes, unpack them, check the hashes of `pyproject.toml` and `uv.lock`, install
the pinned CPython with `uv python install --no-bin` and build the environment with
`uv sync --frozen --no-dev --extra ddgs --extra messaging --extra mcp`. uv verifies every wheel against the hashes
in `uv.lock` and the CPython download against the checksums built into the pinned uv
release. uv runs with `UV_NO_CONFIG`, a private `HOME` and `TMPDIR`,
`UV_PYTHON_PREFERENCE=only-managed` and its cache, CPython and tool folders inside
AgentPier's folder; the only inherited variables are the proxy settings. No Python of
the host, no `~/.hermes`, `~/.local/bin` or global uv configuration is used. An identity
check runs the installed Python once (release date, CPython version and whether the
gateway discovery, gateway client and `websockets` modules the RPC bridge needs, the
MCP SDK and browser-harness, the engine of Hermes's `browser_exec`, import) and
`hermes --version`, with a scratch `HERMES_HOME`. Then the pinned pypdfium2 wheel of the platform, checked
against its SHA-256, goes into the environment with the installation's own uv (`uv pip
install --no-deps --no-index --no-cache`, it has no dependencies), and its import is
checked; `tools/pdfium.json` records it (`hermes-pdfium.js`). A `receipt.json` written last marks the installation
complete; a folder without one is a crashed attempt and is replaced. The uv cache is
removed afterwards. The installation needs about 790 MB (source 450 MB, environment
235 MB with pypdfium2, CPython 76 MB, uv 27 MB on macOS arm64; `v0.23.5` took 625 MB).
An installation from
before the pdf tool gets its pypdfium2 in place at the next server start
(`hermesStagingDue`); running agents pick it up at their next pdf call. Nothing else
is added: Hermes's browser runs on browser-harness from the locked
environment, in the short engine folder AgentPier names
(`hermes-rollback-browser-contract.test.js` runs it on the previous pin).

**Updates.** At server start, and so after an AgentPier update, an enabled Hermes is
installed when nothing is selected yet, or the newly pinned commit is staged beside
the selected one as `<data>/assistants/hermes/candidate.json`. An installation of the
same release without an extra the pin added (the `mcp` or `ddgs` extra) counts as outdated too:
its folder name carries the extras, and **Agents › Runtime › Hermes Agent** offers
**Update**; `assistants/hermes/runtime.json`
does not change and the start does not wait. The installer and a rerun with Hermes
enabled do the same. Activation and rollback use the same update journal as OpenClaw
(`runtime-updates.js`), with Hermes's own journal, selection and snapshot under
`<data>/assistants/hermes/` (`runtimes/hermes/hermes-lifecycle.js`,
`createHermesUpdates`): the snapshot holds every Hermes agent's `HOME`, `HERMES_HOME`
and work folder (its folder of the shared workspace root, and no OpenClaw agent's;
a rollback leaves those as they are). Each home's `.env`, `auth.json` and Hermes's
own `.env` backups are sealed with the snapshot's key, as in a host backup, and a
restore unseals them. Hermes has no downgrade path and migrates its own `config.yaml` when
it starts, so there is no migration step; a failed validation restores the snapshot
and the previous selection.

<a id="hermes-update-validation"></a>**Validation.** The new release counts only once
the agents that ran before the update run on it (`hermesUpdateHost` and
`hermesUpdateMaintenance` in `runtimes/hermes/wiring.js`). Before the stop the host
notes every set that was ready. Its start then waits until each of them is ready
again, which is the readiness the runtime defines: the RPC bridge reported the
gateway and the JSON-RPC client connected over it. The wait follows the supervisor's
own restarts, so a first start that dies and a second one that stays up is a valid
update. It ends as failed when a set gave up (`failed`, after five starts in a row
that never got ready), when a set was stopped although it was started, or after 3
minutes (`readyWaitMs`): one whole start of the supervisor, which gives a gateway 2
minutes to get ready, and a restart after it. Processes that die at once fail much
earlier, after the supervisor's five starts (about 15 seconds of pauses). The
journal's validation step then checks that those sets are still ready. A failure
records `diagnosticStep` (`start` or `validate`), `diagnosticCheck`
(`roster:<runtimeAgentId>`, the agent whose set was not ready) and
`diagnosticErrorCode` (the set's diagnostic: `HERMES_START_FAILED`,
`HERMES_START_TIMEOUT`, `HERMES_EXITED`, `HERMES_PREPARE_FAILED`, …) in Hermes's
journal and the server log, the snapshot and the previous selection are restored, the
previous release starts again, and the group shows "The new version did not start.
The previous version and the agents' data were restored; you can update again."
(`UPDATE_ROLLED_BACK`). The previous installation is removed by retention only after
an update that completed, so it is still there for every rollback.

Agents that did not run before the update never decide it: an archived agent is not
started, and a set that had failed, was still starting or had been stopped is started
on the new release as before but not waited for. With no Hermes agent, or none
running, the update commits as soon as the selection is switched. The rollback starts
the previous release through the same wait; a set that does not get ready there
either is logged and left to its supervisor, and the update still ends `rolled_back`
(Hermes has no recovery action the owner could run). The regression tests are
`tests/integration/hermes-update-validation.test.js` (the journal over the fake
installation's real processes).

AgentPier supports only the release it pins; the one
rollback target is the previous pin (now `v0.23.5`), and the homes it
compiles run on both: the RPC bridge and the team plugin read and write Hermes's store
through `persistence_assembly`, the bridge mints its tickets with
`hermes_cli.gateway_runtime_attach.mint_ticket`, and AgentPier's plugins import
Hermes's modules by the names `v0.23.5` has, which `v1.0.8` keeps importable after
its source moved (`hermes_agent/compat/moves.py`, for example `tools.approval_detection`
for `approval.detection.patterns`). An installation on an older release than the
previous pin is not supported: update it through the AgentPier releases in between.
`v1.0.8` raises `config.yaml` from schema version 54 to 60 and migrates a home at its
first start (the steps that can touch a home AgentPier compiled: 57 removes a
`delegation.max_iterations` of 250, 60 resets `lsp.enabled` and
`lsp.install_strategy` to off and manual; AgentPier writes neither key). A rollback
restores each home from the snapshot taken before the update, so `v0.23.5` reads its
own schema 54 again; a home `v1.0.8` migrated is never handed to `v0.23.5`.
A native contract (`tests/integration/hermes-update-contract.test.js`)
updates an agent from the previous release to the pinned one this way, a rollback first
and then a commit, and finds the agent's set ready the moment each of them returns. Runtime retention keeps the installations a selection,
candidate or backup names. The owner's advanced settings apply to the Hermes version they were
approved for ([Hermes runtime](hermes-runtime.md#advanced-settings)): each start writes
them for the installation it runs, so an activated or rolled-back version they are not
approved for starts with Hermes's defaults and keeps the values stored.

**Processes.** Each Hermes agent runs as one supervised process set
(`runtimes/hermes/hermes-supervisor.js`, host sub-port in `hermes-host.js`): the
messaging gateway `hermes gateway run --external-supervisor`, which owns the agent's
`HERMES_HOME`, and AgentPier's RPC bridge, which attaches to that gateway and carries
its JSON-RPC over stdin and stdout (ADR 0006, decision 4, "host as built"). Before each
start the Hermes runtime (`runtimes/hermes/hermes-runtime.js`) writes the agent's
compiled home into its `HERMES_HOME` ([Hermes runtime](hermes-runtime.md)); a home that
cannot be written ends the start as `failed` before any process runs. Each start
connects a new JSON-RPC client over the bridge, and the host is ready once that client
is connected; a stop or crash closes it, so a restart is a new connection and views
bound to the old one refuse. Both processes get an environment built from nothing:
`HOME`, `HERMES_HOME`, `TMPDIR` and the XDG folders inside
`<data>/assistants/hermes/{home,state,tmp}/<agent>/`, `PATH` with Hermes's environment,
the folders AgentPier provides and the system folders, UTF-8, proxy settings and the
time zone, and `BH_RUNTIME_DIR` (with `BH_RUNTIME_DIR_SHARED=1`), a private
`/tmp/aph-<12 hex>` folder per agent for the sockets of `browser_exec`'s engine,
which macOS limits to 104 bytes; no AgentPier token or owner credential. Each runs in its own process
group; stopping ends both groups (TERM, then KILL after 10 seconds), then any gateway
that owns the home without being the set's, the control socket folder Hermes leaves in
the temporary directory, and the engine's folder with the daemons whose pid it holds
(each runs in a session of its own and outlives a gateway that was killed). Each folder is marked with its agent's HOME
(`agentpier.json`); when the agents are switched on, before any Hermes agent runs,
AgentPier removes the folders a set left when AgentPier ended without stopping it,
after ending the daemons they list (`hermes-harness-sweep.js`): only this user's
private `aph-` folders (mode 0700) whose marker names an agent of this data directory,
a HOME that no longer exists, or none; another data directory's agent keeps its own.
A crash ends and restarts the set after 1, 2, 4, … up to 30
seconds; after five starts in a row that never got ready the agent's host reports
`failed` until the next start. Logs are
`<data>/assistants/hermes/logs/<agent>/gateway.log` and `rpc-bridge.log`.

**Refreshing the pin** (maintainers only):

```sh
node scripts/refresh-hermes-runtime-lock.mjs --tag <vX.Y.Z> [--uv <version>] [--python <3.14.x>]
```

`--tag` resolves the commit the release tag names with `git ls-remote` (an annotated
tag's peeled commit); `--commit <40-character sha>` pins a bare commit instead, and both
together must agree. The script downloads the archive and each uv release archive,
checks every uv archive against the `.sha256` file uv publishes beside it, refuses a
commit whose `requires-python` excludes Python 3.14, and rewrites `hermes-manifest.json`
with the recorded hashes. It keeps the `pdfium` pin, which is independent of Hermes and
changes by hand (a release that has been out for a while; its wheel hashes from PyPI). Run without arguments, it reproduces the shipped manifest byte
for byte. Review the diff, then run the Hermes contracts. A new Hermes version also
needs a review of the advanced settings mapping in
`runtimes/hermes/hermes-config/advanced.js` (each key and value against the new
`hermes_cli/config_defaults.py` and readers, and whether settings without an
equivalent gained one) before `hermesAdvancedRuntime` moves to it;
`tests/unit/hermes-advanced.test.js` fails until it does, and until then Hermes agents
start with Hermes's defaults.

**Native Hermes contracts.** `node scripts/provision-hermes-contracts.mjs --data-dir
<absolute dir> [--env-file <file>]` installs the pinned Hermes like `--with-hermes` and
prints `AGENTPIER_HERMES_CONTRACT_RUNTIME=<installation>` (its `venv/bin/python` runs
the RPC bridge, `venv/bin/hermes` runs Hermes and its messaging gateway). Every contract
runs Hermes as AgentPier does: through the Hermes runtime, its supervised gateway and
the RPC bridge, never a gateway or `tui_gateway.entry` of its own. Node reads
`--env-file` even after the script name, so the file must exist. The `Hermes contracts`
job of the `Assistant runtime` workflow runs every
`tests/integration/*hermes*-contract.test.js` with that variable set, on Linux x64 in
pull requests and also on macOS arm64 and Linux arm64 otherwise; a skipped contract
fails the job. GitHub rate-limits anonymous downloads on shared runners, so the job first restores
or fetches the archives AgentPier downloads for the pinned and the previous Hermes (uv,
the Hermes source, PDFium; `node scripts/hermes-contract-downloads.mjs
--prefetch <absolute dir>`, which waits out a GitHub rate limit for up to 12 minutes),
saves them under a key of both manifests and the runner
platform before any contract runs, and sets `AGENTPIER_HERMES_DOWNLOAD_CACHE` to that
folder: provisioning and the update contract serve those archives from it, each checked
against its pinned SHA-256, and build both installations as without it (CPython and the
locked packages still come from upstream through uv).
