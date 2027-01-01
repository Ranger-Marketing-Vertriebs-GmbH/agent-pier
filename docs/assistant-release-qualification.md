# Assistant release qualification

Qualification on October 8, 2026 targets the managed assistant feature after merging
`origin/main` at `8f52a769`. Tests use disposable synthetic state on macOS arm64.
The existing private Telegram trial was not restarted or modified for this work.
This evidence supports review; it does not itself authorize deployment, release, or
a merge to main. The sections below are dated records of how the evidence developed;
where an earlier section was superseded, it says so and the "Current status" section
prevails.

## Current status (2026-10-09, after the review fixes)

- **Native contracts in CI:** the `Assistant runtime` workflow runs every deterministic
  native contract in its `native-contracts` job on Ubuntu and macOS (nightly and on
  pull requests touching assistants) and fails if any contract skips. The earlier
  "four-target native CI workflow" wording below described the runtime installation
  matrix, not the contract run. Linux contract results therefore come from CI, not from
  local qualification.
- **Browser suites:** the Chromium and WebKit CI failures noted at `21935d4f` were
  diagnosed and fixed (see "Browser fixtures" below). All `assistant*.spec.js` specs
  run in Chromium, WebKit and, at 820x1180 with touch, in the `tablet` project.
- **Review fixes:** the opt-in switch, the TLS-pinned Gateway transport, orphan
  reclaim, sealed and revocable snapshots, host backups, proxy-aware provisioning,
  Telegram hardening, natural-language team authorization, team coding requests and
  the write guard are documented in the
  [operating guide](assistant-gateway.md) and [runtime updates](assistant-runtime-updates.md).
- **Local validation:** `npm run check` passed 4,898 of 4,930 tests with 31 conditional
  skips; the single failure is the environment-dependent Unicode login-shell test in
  `tests/integration/shell.test.js`, which is unrelated to agents. The assistant browser
  specs passed 160 of 160 in Chromium and 160 of 160 in WebKit across the `desktop`
  and `tablet` projects.
- **Still open:** real Azure qualification (needs an endpoint
  from the owner), production deployment, team spend budgets (AGENTPIER-7), and
  Gmail, Microsoft 365, Google Calendar, Apple services and a sandbox. Every update
  path an installed user can take today is qualified locally on macOS arm64 (see
  [update paths installed users take](#update-paths-installed-users-take)); the
  native contracts and cross-version tests on the other architectures run nightly
  and before a release, and their first results are pending (see
  [native architectures](#native-architectures-2026-10-19)). Real Linux hosts
  (systemd, orphan reclaim) remain unqualified, see [Linux](linux.md).

- **Agent shell access (2026-10-12):** before a release, the five shell contracts
  (`assistant-shell-contract`, `assistant-shell-environment-contract`,
  `assistant-shell-changes-contract`, `assistant-shell-compiled-contract`,
  `assistant-shell-auto-review-contract`) must pass
  without skips with `AGENTPIER_SHELL_CONTRACT_RUNTIME`; the `native-contracts` job
  runs them. Locally on macOS arm64 they passed 15 of 15.

- **Recorded end-to-end runs (2026-10-19):** a Telegram voice note through
  transcription to a delivered native reminder, and an owner-approved coding run that
  a lead's permanent member requested, with its result in the lead's chat, passed
  three times each on the pinned runtime; the `native-contracts` job runs both (see
  [Recorded end-to-end runs](#recorded-end-to-end-runs-2026-10-19-agentpier-173)).

## Deeper checks

| Area                  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Boundaries                                                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native memory         | Two pinned Gateway contracts verify deletion/re-index/restart, model-reference switching and agent isolation; a third runs semantic memory search with the real embedding model ([memory qualification](assistant-memory-qualification.md#semantic-memory-search)).                                                                                                                                                                                                                                        | Deterministic HTTP model; no semantic embeddings or erasure of historical transcripts/backups.                                                                                          |
| Native scheduling     | Nine native scheduler cases cover Berlin/New York DST, explicit timezones, 30-day downtime, restart, missed-run policy, backlog spacing and duplicate completion delivery.                                                                                                                                                                                                                                                                                                                                 | Injected clock with real scheduler/SQLite; not an operating-system suspend or crash experiment.                                                                                         |
| Runtime update        | Two native cases verify activation and rollback after injected candidate validation failure for OpenClaw 2026.9.7 → 2026.9.8, 2026.9.8 → 2026.9.9, 2026.9.9 → 2026.10.3, the skip update 2026.9.8 → 2026.10.3, 2026.10.3, 2026.9.9 and 2026.9.8 → 2026.10.7 with OpenClaw's Doctor migration, and 2026.10.7, 2026.10.3, 2026.9.9 and 2026.9.8 → 2026.10.9 (see below; the pairs to 2026.11.2 are not qualified yet); a local throwaway variant covered the Node-only update 26.7.0 → 26.12.1 on 2026.10.3. | Earlier pairs ran on Node 26.7.0; the current runtime is Node 26.12.1. macOS arm64 locally; Linux x64 in the nightly `cross-version` job.                                               |
| Project identity      | Three real Git/ProjectMemory/ProjectRebind cases cover git initialization, automatic rebind and duplicate-project merging.                                                                                                                                                                                                                                                                                                                                                                                 | Synthetic projects; no real user coding task executed.                                                                                                                                  |
| Native interfaces     | Two pinned Gateway contracts verify the locked core, hello features, config schema and lookup, `replacePaths`, stale hashes, pairing list and a denied exec approval.                                                                                                                                                                                                                                                                                                                                      | Deterministic HTTP model; no WhatsApp login, pairing approval or allowed exec.                                                                                                          |
| Web tools and browser | The compiled team-mode startup configuration (team plugin, memory, DuckDuckGo plugin from the runtime descriptor, isolated browser) is accepted; `web_fetch` refuses loopback, the browser uses only `openclaw` profiles in the data dir, temporary members get no capability tool; each bundled search plugin loads.                                                                                                                                                                                      | Deterministic model, no real search; `pdf` granted but not offered on custom providers; Linux Chrome sandbox CI-only, unverified locally.                                               |
| MCP servers           | Hand-patched and AgentPier-compiled Streamable HTTP and stdio servers reach only bound agents (global `bundle-mcp`, agent `<name>__*`) in team mode; bindings, header rotation and removals hot-apply through `McpChanges` without a restart; a lead passes a server to an approved temporary member, which loses it when it ends; header and env values stay redacted and out of logs.                                                                                                                    | Local test servers and deterministic model; SSE and idle eviction unqualified; automatically approved teams covered against a fake Gateway only.                                        |
| MCP OAuth             | OpenClaw's CLI login (printed URL with the redirect port held, `--code`, status shapes, refresh, revocation, logout, orphaned logins) and AgentPier's compiled path: store, compile, `McpOAuthLogins`, the login/logout routes and the callback with `state` check; the agent's next turn uses `<name>__<tool>` after the post-login backoff reset; logout, logout-first rename and a deferred logout drained at the next start.                                                                           | Local mock authorization server with dynamic client registration, Streamable HTTP only; no real provider; SSE with OAuth and a real HTTPS (Tailscale) callback unexercised.             |
| Agent shell access    | Hand-patched and AgentPier-compiled exec levels in team mode: allow-once, OpenClaw's allow-always, AgentPier's program entries for owner-writable programs (any arguments), interpreters allowed once only, deny, full, off, live level changes without a restart, allowlist deletes, permanent versus temporary members, a restart cancelling a pending approval; children see the owner's `HOME` and `PATH`, never the Gateway token.                                                                    | Simulated owner account and deterministic model; Telegram approvals against a fake Gateway; `process`, a real 30-minute expiry and Linux allow-always availability unqualified locally. |
| Provider endpoints    | Explicit opt-in runner for Ollama, llama.cpp and Azure-compatible endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                               | Ollama and llama.cpp passed with small local models (2026-10-10); Azure remains unqualified.                                                                                            |

The detailed records are [memory](assistant-memory-qualification.md),
[schedules](assistant-routine-qualification.md),
[native interfaces](assistant-native-interface-qualification.md),
[web tools](assistant-web-tools-qualification.md),
[MCP servers](assistant-mcp-qualification.md),
[MCP OAuth](mcp-oauth-qualification.md),
[shell access](assistant-shell-qualification.md), and
[providers](assistant-provider-qualification.md). Native memory and update tests
exercise actual Gateway processes with a deterministic HTTP model. Provider
protocol tests against simulated endpoints are not actual vendor qualification.

## Recorded end-to-end runs (2026-10-19, AGENTPIER-173)

Two opt-in native contracts run whole owner journeys on the pinned runtime instead
of one subsystem at a time. Both build the production assistant graph
(`constructAssistantGraph` and `connectAssistantServices` from
`server/application/assistant-graph.js`, as AgentPier wires it) in a disposable data
directory, mount AgentPier's own assistant routes (`assistantRoutes`) on a loopback server and
drive the owner's steps through them (`tests/helpers/assistant-e2e-graph.js`). They
need `AGENTPIER_E2E_CONTRACT_RUNTIME`, which
`scripts/provision-assistant-contracts.mjs` exports with the other contract
variables, skip without it and run in the `native-contracts` CI job.

What is real and what is a double:

| Part               | In the run                                                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway            | The pinned OpenClaw runtime (2026.11.13 since 2026-12-01, Node 26.12.1, lock `65f5dcbfab0c…`) with the installed team plugin, started by AgentPier's `RuntimeSupervisor`; only its runtime selection points at the provisioned installation. |
| AgentPier services | All production services and their wiring: `AssistantService`, `TeamService` with its scheduler and lead requests, `TeamBridge`, `NativeReminders`, `ChannelService`, `AssistantWorkflows`, `LeadShares`, `McpTools`.                         |
| Model              | A scripted OpenAI-compatible loopback endpoint behind a real endpoint provider connection (`ProviderConnections`, preset `custom`); it decides each turn from its text and tool results.                                                     |
| Telegram           | The loopback Bot API of the agents' own bots contract (`tests/helpers/assistant-telegram-fakes.js`), reached through `TelegramClient`'s `apiRoot` test seam.                                                                                 |
| Transcription      | AgentPier's `SpeechService` and `DeepgramTranscriber`; only the request to `api.deepgram.com` is redirected to a loopback `/v1/listen` fake with a fixture key.                                                                              |
| Coding run         | AgentPier's real `PipelineEngine` with a one-stage pipeline; its stage driver launches no coding CLI and no tmux session but writes a passing verdict and an artifact into the run's workspace.                                              |
| Timing             | No clock hooks: the reminder is due 15 seconds after the agent creates it and fires through OpenClaw's own scheduler.                                                                                                                        |

**Voice note to reminder** (`tests/integration/assistant-voice-reminder-e2e-contract.test.js`).
The owner creates an agent with reminders, saves the speech key, connects and pairs
the owner's AgentPier bot (`/start <code>` through the fake Bot API) and sends a
voice note. Observed sequence: Deepgram request with `Token <key>` and the chosen
language → the transcript reaches the agent's turn with `agentpier_reminder` offered
→ the agent creates a one-shot reminder (Telegram delivery on, because it was asked
from Telegram) → its confirmation goes back to the Telegram chat → at its time the
reminder runs as its own native turn without tools → the text reaches the Telegram
chat, the agent's main chat (marked `scheduled: { kind: "reminder" }`) and an
`agent-routine` push notice for that chat.

**Lead, member, coding run** (`tests/integration/assistant-team-coding-e2e-contract.test.js`).
The owner creates a lead and grants it a project and the pipeline
(`PUT /api/assistants/:id/access`). The lead proposes a team, the owner approves it
with `lifetime: "permanent"`, the member reports and the lead's synthesis completes
the team. The owner then asks for a coding task. Observed sequence: the lead calls
`agentpier_team_delegate` with `access: { coding: [project] }` (a task share, shown
as `member-grant` in both chats) → the member's turn calls
`agentpier_workspace` `coding_start` → the request waits for the owner on the
member with `inherited.leadId` and is listed in the lead's actions → nothing runs
before `POST /api/assistant-actions/:id/decision` approves it → the engine runs and
completes the pipeline on the lead's project (two `coding-run` notes in the member's
chat) → the member reads `coding_status` and reports → the task completes and a
`member-result` turn in the lead's chat produces the lead's summary. A second task
ends right after its coding request; the lead reports that the run waits, and the
owner's later approval still starts and completes the run on the ended task's share.

Runs on macOS 26.5.1 arm64 (Node 22.22.2 for the tests) on 2026-10-19, each contract
alone with
`node --test --test-concurrency=1 tests/integration/assistant-<name>-e2e-contract.test.js`
after `node scripts/provision-assistant-contracts.mjs --data-dir <tmp> --env-file <file>`:

| Contract       | Run 1 | Run 2 | Run 3 | Outcome  |
| -------------- | ----- | ----- | ----- | -------- |
| Voice reminder | 69 s  | 43 s  | 40 s  | 3/3 pass |
| Team coding    | 53 s  | 51 s  | 40 s  | 3/3 pass |

The Gateway start takes 11–28 s of each run (other suites ran on the host); the
reminder arrives 17–23 s after its creation, the coding run ends about 2 s after the
approval, and the member's result reaches the lead 3–5 s after the run. Both are
deterministic and well below three minutes, so the `native-contracts` job runs them.

**Bug found and fixed.** The team scheduler prunes ended lead shares on every tick
(`TeamMcpBindings.refresh` → `LeadShares.prune`), so a task's share was deleted about
a second after its task ended. A coding request resting on it was then refused at
the owner's approval (`403 invalid`), although `LeadShares.authorize` is meant to
accept a share that ended only with its task. Any member that ended its task before
the owner decided hit this. The prune now keeps such
a project share while a coding request on it waits for the owner or runs
(`LeadShares.restsOn`); the second task above and a regression case in
`tests/integration/assistant-lead-shares.test.js` cover it.

**Boundaries.** No real model, Telegram, Deepgram or coding CLI is involved; the
coding stage is simulated after the engine starts it. The voice path is the owner's
AgentPier bot (`server/features/assistant-channels/`): reminders need an AgentPier
turn, and the agents' own bots for other people cannot create them
(`team-bridge.js` refuses their turns). Linux results come from the CI job.

## Adjacent runtime update and rollback

The previous runtime was installed in a separate disposable installation from the
official npm package `openclaw@2026.9.7`, using its published SHA-512 integrity:

```text
/8N2LnfTFQPvnZizi8qKSFfnLQaPvSG3Cb4xo1YV7b4JhYiUc43ZNRpXJ01bWghLK0Ezk3HVeo/DGHcIRQwRWA==
```

The candidate remains the manifest-pinned `2026.9.8`, using Node `26.7.0`.
Each case creates its own assistant, native memory, conversation, completed request
receipt and disabled recurring schedule. Successful activation retains all of
these through a subsequent Gateway restart without issuing another model request.
The failure case modifies native memory during candidate validation and throws;
rollback restores both the previous runtime and original memory. Conversation,
schedule and receipt survive restart without replay. This test does not send
Telegram messages or assert behavior for every upstream data/schema migration.

Qualification exposed two installer defects: the team plugin accepted only the
current version, and selecting an existing runtime bypassed bundled-plugin repair.
The plugin now explicitly accepts the qualified predecessor as well as the current
pin; unqualified versions remain rejected. Selection repairs missing plugin files.
Unit regressions passed after reproducing both failures, and the native team bridge
contract passed against the predecessor (two cases).

### OpenClaw 2026.9.8 → 2026.9.9 (2026-10-14)

The security update to 2026.9.9 (MCP SDK 1.31.0, Dependabot alert #23) was qualified
on macOS arm64 against the lock `c197993dfd41…`. Both runtimes were provisioned with
`scripts/provision-assistant-contracts.mjs`: 2026.9.8 from `origin/main`, 2026.9.9 from
the update branch.

- Both cross-version cases above passed 2026.9.8 → 2026.9.9. The MCP OAuth upgrade
  case (`assistant-mcp-oauth-cross-version.test.js`) logs in on 2026.9.8, activates
  2026.9.9 through `RuntimeUpdates`, and refreshes the login twice there: no new client
  registration or authorization, `mcp status --json` stays plain JSON, and the SDK's
  missing-`issuer` warning appears once in the Gateway log (the first refresh stamps
  the tokens). It also passed 2026.9.8 → 2026.9.8 before the bump.
- The team plugin, native write and runtime contracts passed on 2026.9.8, which stays
  a rollback target and keeps the write guard. 2026.9.7 remains a rollback target from
  its earlier qualification; the team plugin is unchanged.
- The application's own services staged 2026.9.9 next to a 2026.9.8 installation that
  `origin/main` provisioned (installer rerun: `staged`), activated it with a snapshot,
  kept the session across a restart and then removed the 2026.9.8 installation.
- `scripts/verify-assistant-installation.mjs` passed. All 28 native contract files of
  the `native-contracts` job passed: 57 tests, 0 skipped.
- Both versions use state database schema 19 and agent database schema 24, so
  2026.9.9 runs no schema migration that 2026.9.8 would refuse. This is read from the
  packages, not exercised: a committed update is not rolled back by AgentPier.

### OpenClaw 2026.9.9 → 2026.10.3 (2026-10-14)

The update to 2026.10.3 was qualified on macOS arm64 against the lock
`5d0ace4d722a…`. It is the first update in this record that migrates OpenClaw's
state database, so it cannot be undone once committed.

**Pins.** `openclaw` 2026.10.3 and the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` 2026.10.3 (peer dependency
`openclaw >=2026.10.3`), Node 26.7.0 (2026.10.3 requires
`>=24.16.0 <25 || >=26.1.0`, as before). The lock was resolved in full with
`scripts/refresh-assistant-runtime-lock.mjs`; a second run reproduced it byte for
byte. `rollbackTargets` is now `["2026.9.9", "2026.9.8"]`: 2026.9.7 is dropped
because the team plugin no longer accepts it. `writeGuardRuntimes` adds 2026.10.3
after the native write and team plugin contracts passed on it.

**Lock changes.** Against the 2026.9.9 lock, `chokidar` and `readdirp` are gone and
19 entries change version: OpenClaw itself, `@openclaw/ai` and the three plugins;
`@openclaw/fs-safe` 0.21.1 → 0.24.2 with its seven platform packages; npm
11.20.0 → 12.1.0; `openai` 7.20 → 7.23; `@anthropic-ai/sdk` 0.127 → 0.128;
`@google/genai` 2.23 → 2.24; `@agentclientprotocol/sdk` 1.4 → 1.5; and `dotenv`
18.0.1 → 18.0.3.

**Correction: bundled packages are not in the lock.** The 2026.9.8 → 2026.9.9
lock refresh removed 146 entries. All of them were bundled packages
(`inBundle`): 143 from npm's own bundle and three that OpenClaw bundles
(`@openclaw/proxyline`, `chrome-devtools-mcp`, `undici`).
`npm install --package-lock-only` does not record the children of bundled
dependencies, and the 2026.10.3 lock leaves them out the same way. Their
integrity is still covered by the SHA-512 of the archive that contains them, but
Dependabot cannot see them, so their advisories need a manual review of the
containing package. Since 2026.10.7, OpenClaw bundles only `chrome-devtools-mcp`;
`@openclaw/proxyline` and `undici` are in the lock (see the 2026.10.7 section).

**Database migration.** 2026.10.3 raises the state database schema from 19 to 20;
the migration adds `cron_run_receipts.delivery_attempt_state`
(`TEXT NOT NULL DEFAULT 'unknown'`). The agent database stays at schema 24. The
versions were read from the `createNewerSqliteSchemaVersionError` literals in both
packages and confirmed by a live probe: 2026.9.9 and 2026.9.8 refuse a schema-20
database. A rollback before the update is committed restores the snapshot taken
before activation; after commit there is no downgrade.

**Adaptations.**

- **Agent roster.** 2026.10.3 refuses an `agents.list` array and boolean `default`
  markers on agent entries with exit code 78 (`INVALID_CONFIG`); 2026.9.x only
  warned. A fresh configuration now writes `agents.entries: { main: {} }`, and
  `canonicalAgentRoster()` in `runtimes/openclaw/runtime-config.js` converts a legacy list at every
  compile: a roster of two or more agents gets `agents.ownership: "explicit"` with
  `agents.defaults.systemAgent` and `talk` on the former default agent. 2026.9.8,
  2026.9.9 and 2026.10.3 accept the result.
- **CLI failure reasons.** 2026.10.3 prints the `[openclaw] Reason:` line of a
  failed CLI command only with `OPENCLAW_DEBUG`. `openclaw-mcp-cli.js` sets
  `OPENCLAW_DEBUG=1`, which OpenClaw reads only when it formats a failure; the
  stack trace it adds on stderr is ignored (see
  [MCP OAuth qualification](mcp-oauth-qualification.md#openclaw-2026103)).
- **Scheduler scope.** OpenClaw's `CronService` now requires `scheduler.scope()`;
  only the schedule qualification test helper needed it.
- **Session creation.** `sessions.create` can answer `UNAVAILABLE` (retryable) after
  waiting about 20 seconds for the model catalog. `createGatewaySession` in
  `server/features/assistants/runtimes/openclaw/session-create.js` retries an answered `UNAVAILABLE`
  that is `retryable` or carries the remote error class
  `SessionMutationFactsUnavailableError` (see below), pausing 500, 1000 and
  2000 ms within the 60-second budget. A team member whose creation still fails
  this way returns to `queued` instead of `provisioning_uncertain`.
  `assistant-session-create.test.js` and `assistant-team-recovery.test.js` cover
  the retry.
- **Session storage refusal.** `sessions.create` can also answer `UNAVAILABLE`
  without `retryable`, from `SessionMutationFactsUnavailableError` ("Session
  access facts are unavailable; retry after session storage is ready."). OpenClaw
  2026.9.9 has the same refusal. It comes before the session entry commits. A retry cannot
  create a second session with the same label. `session-create.js` therefore
  retries it like the catalog answer. `assistant-session-create.test.js` and
  `assistant-team-recovery.test.js` cover the retry. The skills contract hit it
  three times during qualification; about 125 further creates on 2026.10.3 and 38
  on 2026.9.9 did not reproduce it.

**New native tool.** 2026.10.3 grants `skills_read` to every agent whose allow list
contains `read`, which covers all agents with memory and routine runs. It is
read-only and returns only installed skills that are eligible for the agent; the
owner accepted it (see [Skills](assistant-gateway.md#skills)).

**Not applicable.** Sealed immutable install generations (opt-in), the migration of
agents to local Claws (manual), the provider-native compaction default (API-key
routes only) and the webhook listener migration do not affect AgentPier.

**Results.**

- All 31 files of the `native-contracts` job passed on 2026.10.3: 65 tests, 0
  failures, 0 skipped. The same run on 2026.9.9 gave the identical result, so the
  "28 native contract files … 57 tests" in the 2026.9.9 section above is outdated:
  the job has since grown to 31 files.
- `npm run check` had one failure, the known environment-dependent Unicode
  login-shell test in `tests/integration/shell.test.js`.
- `assistant-runtime-cross-version.test.js` 2026.9.9 → 2026.10.3: 3 of 3 cases
  passed (activation, rollback after failed validation, and the legacy agent
  roster). A live check confirmed the database boundary: after a rollback the state
  database stays at `user_version` 19 and 2026.9.9 starts; after commit it is at 20
  and 2026.9.9 refuses to start, first on `meta.lastTouchedVersion`, then on
  schema 20.
- `assistant-mcp-oauth-cross-version.test.js` 2026.9.9 → 2026.10.3 passed, with no
  SDK missing-issuer warning after the update.
- `scripts/verify-assistant-installation.mjs` passed on 2026.10.3.
- The team plugin, native write and runtime contracts passed with the new code on
  the rollback targets 2026.9.9 and 2026.9.8 (4 of 4 on each).
- The write-guard contract passed on 2026.10.3.
- Browser: the Chromium desktop `assistant*.spec.js` files gave 347 passed and 5
  skipped (screenshot-only). One timing flake (`assistant-chat.spec.js:224`, iPad
  keyboard) passed 3 of 3 runs on its own.

Repeat the cross-version tests with immutable executable installations only:

```sh
AGENTPIER_ASSISTANT_PREVIOUS_RUNTIME=/absolute/path/to/2026.9.9-runtime \
AGENTPIER_ASSISTANT_UPDATE_RUNTIME=/absolute/path/to/2026.10.3-runtime \
  node --test tests/integration/assistant-runtime-cross-version.test.js \
  tests/integration/assistant-mcp-oauth-cross-version.test.js
```

See [runtime update operations](assistant-runtime-updates.md) for the maintenance,
backup, admission and recovery boundaries. The installer verifies the top-level
OpenClaw archive and Node checksums. The subsequent locked-installer work also pins
the transitive dependency graph; see [installation qualification](assistant-runtime-updates.md#fresh-native-qualification)
for its fresh native platform matrix and remaining boundaries.

### Update paths installed users take

An installed AgentPier updates to the newest release, and its next start stages the
runtime that release pins (`stageRuntimeInBackground`); the owner activates it.
AgentPier supports only the OpenClaw version it pins, and its one rollback target is
the directly previous pin: the team plugin refuses every other version, so the agents
of an installation still on an older runtime stay stopped until the owner activates
the current pin, whose Doctor runs every migration in between in one pass.

| AgentPier release           | Pinned OpenClaw (Node) | Rollback target | Update path to the current pin (2026.12.18, Node 26.15.1) |
| --------------------------- | ---------------------- | --------------- | --------------------------------------------------------- |
| v2.25.0-rc.1 and later      | 2026.12.18 (26.15.1)   | 2026.11.13      | current pin                                               |
| v2.22.0-rc.1 – v2.24.1-rc.1 | 2026.11.13 (26.12.1)   | 2026.11.6       | 2026.11.13 → 2026.12.18 (qualified, rollback target)      |
| v2.20.0-rc.10 – v2.21.0     | 2026.11.6 (26.12.1)    | 2026.11.3       | activate 2026.12.18 (not qualified; agents wait for it)   |
| v2.20.0-rc.1 – v2.20.0-rc.9 | 2026.11.3 (26.12.1)    | 2026.10.9       | activate 2026.12.18 (not qualified; agents wait for it)   |
| v2.19.0 and earlier         | 2026.10.9 or older     | –               | activate 2026.12.18 (not qualified; agents wait for it)   |

The `cross-version` job qualifies the rollback target with `v2.24.0`, the last
stable release that pins 2026.11.13, with its lock `65f5dcbfab0c…` and patch
`ab2e89dad20d`. It cannot cover 2026.11.6 or older: this build's team plugin refuses
those versions, so the harness cannot start them as the previous runtime.

A rollback restores the snapshot taken before the migration, so 2026.11.13 finds its
cron jobs with the inference accounts it recorded. While 2026.11.13 runs, AgentPier
still records the agent's account for an agent-turn job without one, which that
version requires (`openclaw-routine-accounts.js`).

#### AgentPier v2.19.0 (OpenClaw 2026.10.9) → 2026.11.6 (2026-11-23)

Qualified manually on macOS arm64 in disposable data directories with their own
ports and tmux servers, against fake model, ChatGPT/Codex and MCP OAuth endpoints (no
real account). `git archive v2.19.0` provisioned 2026.10.9 with its own code and lock
and seeded two agents through its HTTP API: a chat on a fixture model and one on an
AgentPier-held ChatGPT login, with history, memory, a routine, a reminder, a
check-in, heartbeat settings, a catalog skill and an MCP OAuth server. Main then
started on that data directory, staged 2026.11.6 on its first start, and reported
the Gateway `failed` (`START_FAILED`): it cannot start 2026.10.9.

- **Activation.** The owner's activation ran Doctor (agent databases schema 25 → 38,
  configuration read as compiled), started 2026.11.6 and admitted both agents in
  about 25 s. History, memory, routines, reminder and check-in jobs, heartbeat
  settings, the skill, the MCP OAuth connection and the ChatGPT access profile
  survived; chat turns worked on both agents, on a new ChatGPT agent and after a
  Gateway restart. A control run without the account model rediscovery after
  OpenClaw starts (#840) failed the ChatGPT turns, which that fix covers.
- **Failed activation.** An injected validation failure after Doctor restored
  2026.10.9 and schema 25, but then started 2026.10.9 again, which failed, and left
  the update in `recovery_required`; recovery and a new activation were refused,
  also after a restart of AgentPier (AGENTPIER-490). The rollback now leaves a
  runtime this build cannot start stopped and ends `rolled_back`, so the owner can
  activate the pin again, and `recover()` ends an update stranded that way.
  `assistant-runtime-unstartable-previous.test.js` covers both; the fixed rollback
  was not repeated on the native runtimes.

### OpenClaw 2026.9.8 → 2026.10.3 skip update (2026-10-19)

Qualified on macOS arm64 (Darwin 25.5) at `26cef2a6`, in disposable data directories.
Each predecessor runtime was installed by its own release's code, manifest and lock:
`git archive v1.28.1` and `git archive v2.0.0` into a scratch directory, then
`node scripts/provision-assistant-contracts.mjs --data-dir <dir> --env-file <file>`
there, which gave `2026.9.8-node26.7.0-darwin-arm64-lock93bd048153fd` and
`2026.9.9-node26.7.0-darwin-arm64-lockc197993dfd41`. The pin then, until the move to
Node 26.12.1, was `2026.10.3-node26.7.0-darwin-arm64-lock5d0ace4d722a`; the current
pin is `2026.10.3-node26.12.1-darwin-arm64-lock5d0ace4d722a`. Older release trees need no
`npm ci` for provisioning.

- `assistant-runtime-cross-version.test.js` and
  `assistant-mcp-oauth-cross-version.test.js` with 2026.9.8 as the previous and
  2026.10.3 as the update runtime: 4 of 4 passed, 0 skipped (152 s). Activation keeps
  memory, the disabled schedule, history and the completed receipt across a restart
  without a model request; an injected validation failure rolls back to 2026.9.8 with
  the original memory; a legacy `agents.list` roster is canonicalized; the MCP OAuth
  login made on 2026.9.8 refreshes twice on 2026.10.3 without a new registration or
  authorization. The SDK's missing-`issuer` warning appears once after the update, as
  in the 2026.9.8 → 2026.9.9 record: 2026.9.8 does not stamp the issuer.
- **Application path.** A throwaway `node:test` file (not committed) used
  `applicationFixture` (`tests/helpers/application.js`): its data directory was
  first provisioned by the v1.28.1 tree, then the current code started on it. The
  background staging prepared 2026.10.3 (`candidateReady: true`, current 2026.9.8),
  `POST /api/assistant-runtime/updates/activate` answered 200 with phase
  `complete` and a snapshot under `assistants/backups/`, retention removed the
  2026.9.8 installation, and after an application restart the status stayed at
  2026.10.3 with `updateAvailable: false`. The same run from a v2.0.0 installation
  (2026.9.9 → 2026.10.3) passed identically.
- **Rollback.** Before commit, a failed activation restores 2026.9.8 (case above).
  After commit there is no downgrade: 2026.10.3 migrates the state database to
  schema 20, which 2026.9.8 refuses like 2026.9.9 (see the 2026.10.3 section), and
  retention deletes the 2026.9.8 installation. The team plugin still accepts 2026.9.8
  because it stays in `rollbackTargets`.

Repeat it with the commands above and:

```sh
AGENTPIER_ASSISTANT_PREVIOUS_RUNTIME=/absolute/path/to/2026.9.8-runtime \
AGENTPIER_ASSISTANT_UPDATE_RUNTIME=/absolute/path/to/2026.10.3-runtime \
  node --test --test-concurrency=1 tests/integration/assistant-runtime-cross-version.test.js \
  tests/integration/assistant-mcp-oauth-cross-version.test.js
```

The `cross-version` job of the `Assistant runtime` workflow repeats the update from
the rollback target on Ubuntu x64 nightly, on demand and before a release. It checks
out the release tag that pins the rollback target (`v2.20.0-rc.8` for 2026.11.3),
provisions its runtime as above, and fails when a test skips. Its matrix must follow `rollbackTargets`: a predecessor that
leaves the list is refused by the team plugin and leaves the matrix too.

### Node 26.12.1 security update (2026-10-23)

The managed runtime moves from Node 26.7.0 to 26.12.1, the patched 26.x line of the
[Node.js October 2026 security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases).
OpenClaw stays at 2026.10.3, the lock stays `5d0ace4d722a…` and `rollbackTargets`
stays `["2026.9.9", "2026.9.8"]`; the team plugin checks OpenClaw versions only.
Node 26.12.1 bundles npm 11.20.0 (was 11.19.0), so `npmVersion` follows it. The four
`nodeChecksums` come from `https://nodejs.org/dist/v26.12.1/SHASUMS256.txt`, whose
signature was verified against release key `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`.
The MCP Node toolchain derives from the same pins and becomes `node-v26.12.1-<target>`.

The lock was not re-resolved: a Node security release changes no package, and a full
refresh would move transitive versions without a reason. `refresh-assistant-runtime-lock.mjs --keep-graph`
on the new runtime reproduced both lock files byte for byte with npm 11.20.0.

Installed users on v2.1.0 – v2.5.1 run `2026.10.3-node26.7.0-<target>-lock5d0ace4d722a`.
The changed Node version is part of the runtime identity, so their next start stages
`2026.10.3-node26.12.1-<target>-lock5d0ace4d722a` next to it, and activation goes
through the usual snapshot, validation and rollback flow. OpenClaw's state schema is
unchanged, so this update runs no migration.

Qualified on macOS arm64 (Darwin 25.5) in disposable data directories:

- All 40 native contract files of the `native-contracts` job against the new runtime:
  85 of 85 passed, 0 skipped (about 32 minutes).
- `scripts/verify-assistant-installation.mjs` and `scripts/verify-mcp-toolchains.mjs darwin-arm64`
  passed (`node v26.12.1, npm 11.20.0`).
- **Node-only update path.** The predecessor runtime came from a `git archive v2.5.1`
  tree via its own `provision-assistant-contracts.mjs`. A throwaway copy of
  `assistant-runtime-cross-version.test.js` (not committed) that tells the runtimes
  apart by Node path instead of OpenClaw version passed 3 of 3: activation keeps
  memory, the disabled schedule, history and the receipt across a restart without a
  model request; an injected validation failure restores the Node 26.7.0 runtime and
  the original memory; the legacy roster is canonicalized. The committed
  `cross-version` job cannot run this pair because it requires two OpenClaw versions.

### OpenClaw 2026.10.3 → 2026.10.7 (2026-10-24)

The update to 2026.10.7 (AGENTPIER-196) was qualified on macOS arm64 (Darwin 25.5)
in disposable data directories, against the lock `aba8ef1b9a94…`. Like 2026.10.3 it
migrates a database the rollback targets refuse, so it cannot be undone once
committed. 2026.10.6 behaves the same in every point below and stays the fallback.

**Pins.** `openclaw` 2026.10.7 (`sha512-iiZO+kFF…Xig==`) and the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` 2026.10.7 (peer dependency
`openclaw >=2026.10.7`). Node stays 26.12.1 with npm 11.20.0; 2026.10.7 requires
`>=24.22.1 <25 || >=26.12.1`. Gateway protocol 4 is unchanged. `rollbackTargets` is
now `["2026.10.3", "2026.9.9", "2026.9.8"]`; 2026.9.8 stays because v1.28.x users
still update from it. `writeGuardRuntimes` adds 2026.10.7 and
`advancedSettingsRuntime` moves to 2026.10.7 after their contracts passed on it.

**Lock changes.** The lock was resolved in full twice with
`scripts/refresh-assistant-runtime-lock.mjs` (no `--keep-graph`), byte for byte the
same, and grows from 416 to 422 entries. 62 entries change version: OpenClaw,
`@openclaw/ai` and the three plugins; `@modelcontextprotocol/sdk` 1.31.0 → 1.32.0;
`@openclaw/fs-safe` 0.24.2 → 0.26.0 with its platform packages (three new: FreeBSD
arm64 and x64, Windows arm64); `openai` 7.23 → 7.27; `@anthropic-ai/sdk` 0.128 →
0.131; `@google/genai` 2.24 → 2.27; `@agentclientprotocol/sdk` 1.5 → 1.7;
`@earendil-works/pi-tui` 0.86.1 → 1.0.0; `@trycua/cua-driver` 0.28.2 → 0.32.0 with
its platform packages; `koffi` 3.3.1 → 3.3.2 with its platform packages; npm
12.1.0 → 12.2.0; `ws` 8.21.3 → 8.22.0; `htmlparser2` 10.1.0 → 12.0.0 (`linkedom`
keeps its own 10.1.0); `dotenv` 18.0.3 → 18.0.5; and smaller updates of
`body-parser`, `chalk`, `fast-uri`, `ignore`, `jose`, `on-finished`, `qs`,
`rastermill`, `strtok3`, `@babel/types` and `@babel/helper-string-parser`.
OpenClaw's `bundleDependencies` shrinks to `chrome-devtools-mcp`: `@openclaw/proxyline` 0.4.0 and `undici` 8.11.2 are no
longer bundled, so they now appear in the lock and Dependabot reports their
advisories.

**Database migration.** 2026.10.7 (since 2026.10.5) raises the agent database
(`openclaw-agent.sqlite`) from schema 24 to 25: the Skill Workshop proposal tables
become `skill_workshop_changes`, and some indexes change. The state database stays
at schema 20; 2026.9.x data still moves from 19 to 20 in the same activation. Every
table in `openClawConfigurationTables` and in the credential list still exists. No
new table carries credentials; the new `skill_workshop_changes` and
`node_worker_launch_boots` are private by default, as every unlisted table is.
2026.10.3, 2026.9.9 and 2026.9.8 refuse an agent database above schema 24, so a
rollback before commit restores the snapshot, and after commit there is no
downgrade: AgentPier stages only its pin, retention deletes the previous
installation, and an older AgentPier's team plugin refuses 2026.10.7.

**Adaptations.**

- **Doctor in activation.** A plain 2026.10.7 start does not migrate: the Gateway
  starts, but every session call on an existing agent fails with `UNAVAILABLE`
  ("uses schema version 24; … run openclaw doctor --fix"), because the 24 → 25 step
  is an identity migration that needs Doctor's maintenance lease. Validation then
  failed and every activation rolled back. `runtimes/openclaw/runtime-doctor.js` now runs
  `openclaw doctor --fix --non-interactive` between the snapshot and the candidate's
  first start (phase `migrating`, `UPDATE_MIGRATION_FAILED`), with
  `OPENCLAW_SERVICE_REPAIR_POLICY=external`, and removes its plain
  `*.pre-startup-migration-*.bak` database copies and `state.update-captures/`
  afterwards; see [runtime update operations](assistant-runtime-updates.md). On all
  three predecessors Doctor exited 0 in 15–17 s with one agent, without prompts
  and without a network attempt (checked under a sandbox that denied every
  non-loopback connection). It only adds bookkeeping keys to `openclaw.json`
  (`meta.lastTouchedVersion`, `meta.migrations.webhookListeners`, `wizard.*`).
- **Machine state sealed.** Doctor copies every plain `models.providers.*.apiKey` into
  the state database's `config_machine_state` (`authProfiles.store`), which also holds
  Web Push and update recovery keys. The whole table is now a credential table:
  emptied in public host backup copies and sealed in update snapshots (see
  [backups](backups.md#agent-databases)).
- **Provider keys withheld from Doctor.** On 2026.10.7 such a copied profile
  outranks the key in `openclaw.json` (AgentPier compiles no provider `auth` mode).
  Measured on 2026.10.3 → 2026.10.7: after a key rotation the first model request
  still carried the old key, was refused, and only then fell back to the new one; the
  old key stayed in `config_machine_state`. AgentPier now takes the plain provider
  keys out of `openclaw.json` for Doctor's run and puts them back afterwards
  (`runtime-doctor.js`), so Doctor copies nothing. No `auth` field was added to the
  compiled providers, so the rollback targets see the same configuration as before.
- **Exec completion turn.** 2026.10.7 continues a background command through an
  ordinary event turn instead of a heartbeat run: one turn per process, the bare
  `Exec <status> (<id8>, <exit>) :: <output>` line behind the timestamp envelope,
  hook `ctx.trigger: "event"`, agent events without a mark. The proof
  (`exec-continuation.js`, `team-plugin/exec-processes.js`) accepts it only with
  that trigger and after a `sessions.get` check of the transcript entry, and keeps
  the heartbeat proof for the rollback targets (see
  [Gateway](assistant-gateway.md)). `chat.history` now also returns the completion's
  user entry; AgentPier hides every `internal_system` user entry.
- **Compaction.** 2026.10.7 reconciles the history next to a split turn's prefix,
  so such a compaction makes two summary calls, and a summary that fails OpenClaw's
  quality check is retried and then saved in reduced form instead of cancelled.
  AgentPier's status is unchanged; the compaction contract pins one summary call on
  2026.10.3 and two on 2026.10.7, and fails on a degraded summary.
- **Agent creation budget.** `agents.create` takes 1.5 to 2 times as long on
  2026.10.7 as on 2026.10.3 in the `fresh-install` job on every platform (about
  1.2–1.6 s → 1.7–2.7 s; Intel macOS 2.9–4.3 s → 5.6 s), and once more than the
  default 10 s call timeout on a slow Intel macOS runner (`TIMEOUT` in the first
  agent's creation). AgentPier and `scripts/verify-assistant-installation.mjs` now
  give `agents.create` its own 30 s budget (`agentCreateTimeoutMs` in
  `runtimes/openclaw/gateway-client.js`; 60 s since 2026.11.13, see there); every
  other call keeps the default. The owner's create
  request does not wait for it: the agent reaches the Gateway in its first apply.
- **Contract helpers.** The multi-chat contract finds the session maintenance
  functions by their export clause (2026.10.7 moved them to another chunk); the
  shell environment contract expects `Library/Caches/openclaw-<uid>` on 2026.10.7;
  the work-goals contract recognises the event turn. The dreaming contracts
  (`assistant-dreaming-contract.test.js`, `assistant-dreaming-scope-contract.test.js`)
  create their data directory under the resolved temporary directory (see the known
  upstream behaviour below) and now pin the shipped dreaming switch on 2026.10.7: each
  agent's own chats into its own memory, temporary members and shared agents swept, a
  forgotten chat kept out, a live hour change and a sweep during a running turn
  ([memory qualification](assistant-memory-qualification.md#dreaming)), and `GuardedRuntimeSupervisor` waits for the Gateway's OpenClaw
  worker processes (not its exec commands) after a stop: OpenClaw's SQLite read children
  (`sqlite-readonly-location.worker.js`, also in 2026.10.3) exit only after the
  Gateway, once they see the IPC disconnect, and write Node's compile cache into
  `assistants/tmp` on the way out, which raced the removal of the data directory
  (`ENOTEMPTY`) once on the Intel macOS runner. Both web tools contracts
  retry a browser `start` once when OpenClaw answers "timed out … Retry the browser
  tool once" (`tests/helpers/browser-start.js`): the start request's 15 s budget ran
  out on all four 2026.10.7 Intel runs and once on ubuntu-latest while Chrome kept
  launching (the one 2026.10.3 Intel sample started in time; with an injected launch
  delay both versions time out alike). The browser upload contract uses the same retry;
  its call first handed the helper a bare string, so a timed-out start went unretried
  and failed later on the closed CDP port. No product code changed for
  these.

**Results.**

- All 42 files of the `native-contracts` job passed on 2026.10.7: 89 tests, 0
  failures, 0 skipped. Four files needed the test-side changes above and then passed
  on 2026.10.7 and 2026.10.3. The exec continuation contract also passed on
  2026.10.3.
- `assistant-runtime-cross-version.test.js` and
  `assistant-mcp-oauth-cross-version.test.js` → 2026.10.7 from v2.6.1 (2026.10.3),
  v2.0.0 (2026.9.9) and v1.28.1 (2026.9.8): 4 of 4 each, 0 skipped, including the
  new check that every agent database is at schema 25, private (no group or other
  bits) and without Doctor's leftovers. The skip update 9.8 → 10.7 crosses both
  migrations in one activation. Without the Doctor step all 12 failed and rolled
  back cleanly. The rollback case also checks that the previous agent database
  schema (24 on 2026.10.3) is back and that none of Doctor's copies remain, and every
  case that the provider key is still in `openclaw.json`.
- `assistant-doctor-credentials-cross-version.test.js` (new, in the `cross-version`
  job) activates through Doctor, rotates a model key the provider then refuses, and
  checks that every later request carries the new key, that no OpenClaw database
  holds the old or the new key after a restart, and that removing the provider leaves
  no request and no copy. It failed before the fix (the old key in
  `config_machine_state`) and passed after it from v2.6.1, v2.0.0 and v1.28.1.
- The team plugin, native write and runtime contracts passed with the new code on
  the rollback targets 2026.10.3, 2026.9.9 and 2026.9.8 (5 of 5 on each).
- `scripts/verify-assistant-installation.mjs` and `scripts/verify-mcp-toolchains.mjs`
  passed.
- `npm run check` passed except one unrelated process-group test in
  `tests/integration/plugins.test.js` under load, which passed 3 of 3 alone.
- Browser: the Chromium desktop `assistant*.spec.js` and `assistants.spec.js` files
  gave 600 passed and 6 skipped.
- The `cross-version` job now also checks out `v2.6.1`. Linux and the other native
  architectures are covered by the `Assistant runtime` workflow.

**Known upstream behaviour.** Under load, 2026.10.7 (like 2026.10.6) can drop one of
two completions that end at the same moment (`SessionDeliveryGenerationUnavailableError`
in the Gateway log); the dropped completion gets no follow-up turn, which fails
closed. An exec continuation can also be refused at random when OpenClaw reuses a
process slug with a `-2` suffix whose first eight characters match a live one; this
is unchanged since 2026.10.3. When the state directory's path runs through a
symbolic link (on macOS `os.tmpdir()` is `/var/folders/…`, a link to
`/private/var/folders/…`), 2026.10.7's dreaming sweep fails every workspace with
"Canonical session reader continuation is no longer current" and writes no session
corpus; 2026.10.3 passed the same contract there. AgentPier's data directory must
therefore not sit behind a symbolic link for dreaming to write anything
([Dreaming](assistant-gateway.md#dreaming)); the scope contract pins this case, and
no other native contract showed this error on the macOS runners.

### Lock security refresh: undici and zod (2026-10-30)

Dependabot reported advisories against the lock for `undici` 8.11.2 (fixed in 8.12.2:
cache poisoning and cross-user disclosure, TLS certificate validation bypass,
several denial-of-service issues including the WebSocket client, an SRI bypass) and
`zod` 4.6.5 (fixed in 4.6.6: memory exhaustion validating oversized collections).
OpenClaw 2026.10.7 pins both exactly, and so do 2026.10.8 and 2026.10.9, so a
refresh alone keeps them. The manifest therefore gains
`dependencyOverrides: { undici: "8.12.3", zod: "4.6.7" }` (see
[Locked dependency installation](assistant-runtime-updates.md#locked-dependency-installation)).
OpenClaw, Node, npm, the plugins and `rollbackTargets` stay unchanged.

The lock was resolved in full twice with `scripts/refresh-assistant-runtime-lock.mjs`
(no `--keep-graph`) on a Node 26.12.1/npm 11.20.0 runtime, byte for byte the same:
`aba8ef1b9a94…` becomes `2787f9f8ee00…`, still 422 entries. Besides `undici`
8.11.2 → 8.12.3 and `zod` 4.6.5 → 4.6.7, the full resolve moves patch and minor
versions of `@babel/types`, `@borewit/text-codec`,
`@opentelemetry/semantic-conventions`, `@types/node`, `encodeurl`,
`express-rate-limit`, `hono`, `ip-address`, `jose`, `qs` and `strtok3`. `npm ci` of
the new lock with the pinned npm installs every copy of both packages at the
override version, and `npm audit --omit=dev` reports no vulnerabilities. npm 12.2.0,
bundled by OpenClaw, still carries `undici` 6.28.0 for `node-gyp` inside its own
archive; it is not part of the locked graph (see the bundled dependencies above).

Installed users on `2026.10.7-node26.12.1-<target>-lockaba8ef1b9a94` get the change
through the normal update path: the lock digest is part of the runtime identity, so
the next start after the AgentPier update stages
`2026.10.7-node26.12.1-<target>-lock2787f9f8ee00` as a candidate, and activation
goes through the usual snapshot, validation and rollback flow. The OpenClaw version
is unchanged, so activation runs no Doctor migration. The native installations and
contracts run in the `Assistant runtime` workflow; they were not run locally.

### OpenClaw 2026.10.7 → 2026.10.9 (2026-10-30)

The update to 2026.10.9 skips 2026.10.8 and was qualified on macOS arm64 (Darwin 25.5)
in disposable data directories, against the lock `c4e4b69d557d…`. Unlike the two
updates before it, it migrates no data.

**Pins.** `openclaw` 2026.10.9 (`sha512-KbIl0/7a…dJNA==`, the integrity in the
upstream release notes) and the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` 2026.10.9 (peer dependency
`openclaw >=2026.10.9`). Node stays 26.12.1 with npm 11.20.0; `engines` is unchanged.
Gateway protocol 4, the method, event and scope lists are unchanged.
`rollbackTargets` is now `["2026.10.7", "2026.10.3", "2026.9.9", "2026.9.8"]`, and
the `cross-version` job also checks out `v2.12.0`. `writeGuardRuntimes` adds
2026.10.9 and `advancedSettingsRuntime` moves to 2026.10.9: `config.schema` and its
`uiHints` are byte for byte those of 2026.10.7.

**Lock changes.** The lock was resolved in full twice with
`scripts/refresh-assistant-runtime-lock.mjs` (no `--keep-graph`), byte for byte the
same, still 422 entries. Only OpenClaw, `@openclaw/ai` and the three plugins change
version; every transitive version stays. OpenClaw 2026.10.9 still pins `undici`
8.11.2 and `zod` 4.6.5 exactly, so `dependencyOverrides` stays and the lock keeps
8.12.3 and 4.6.7. The dependency patches named in the upstream notes concern
`nodemailer` and MSAL, which are not in AgentPier's locked graph, and `fast-uri` 4.x;
the graph has only `fast-uri` 3.1.9 (through `ajv`). `npm audit --omit=dev` reports no
vulnerabilities for the new lock.

**Database.** The state database stays at schema 20 and the agent databases at 25; the
table list is the same (no new table, none carrying credentials). The update from
2026.10.7 therefore migrates nothing, and 2026.10.7 still opens data 2026.10.9 wrote.
Activation still runs Doctor (it does for every version change); updates from
2026.10.3 or 2026.9.x migrate as described in the 2026.10.7 section. 2026.10.9 adds
an automatic repair of full-text indexes after a SQLite tokenizer change at Gateway
start; with Node unchanged it has nothing to repair.

**Upstream changes reviewed.**

- **Exec approvals (2026.10.8).** `test -v` and `[ -v … ]` now ask for approval in
  allowlist mode, and an uppercase `TEST` no longer counts as a safe builtin.
  AgentPier compiles neither; the interpreter, wrapper and package-manager lists are
  unchanged, so AgentPier's never-always list is still a superset.
- **`tools.fs.workspaceOnly` (2026.10.9).** Tools built without an explicit policy
  (Gateway loopback, skill dispatch) now inherit it too. AgentPier's agents run on
  the embedded runner, which already applied it in 2026.10.7, and hand files over
  through AgentPier (`share_file`, project files, mail attachments, the browser
  upload directory); the native contracts for these passed unchanged.
- **MCP.** `openclaw mcp list` and `show --json` now redact secrets (AgentPier only
  runs `login`, `logout` and `status --json`); a usable stored OAuth access token is
  now read without a lease, so lease conflicts become rarer.
- Doctor's flags, `OPENCLAW_SERVICE_REPAIR_POLICY`, its leftovers and its copy of
  provider keys into `config_machine_state` are unchanged; the exec completion
  line, the `chat.history` text cut and the `[openclaw] Reason:` lines too. Every
  internal export the contracts locate is still exported once.

No product code changed besides the pins and both version gates.

**Results.**

- All 61 files of the `native-contracts` job passed on 2026.10.9: 117 tests, 0
  failures, 0 skipped (43 minutes).
- `assistant-runtime-cross-version`, `assistant-mcp-oauth-cross-version`,
  `assistant-doctor-credentials-cross-version` and
  `assistant-dreaming-rollback-cross-version` → 2026.10.9 from v2.12.0 (2026.10.7),
  v2.6.1 (2026.10.3), v2.0.0 (2026.9.9) and v1.28.1 (2026.9.8): 6 of 6 each, 0
  skipped. The runtime cross-version test now checks schema 25 for every candidate
  after 2026.10.3 instead of naming 2026.10.6 and 2026.10.7.
- The team plugin, native write and native update contracts passed with the new code
  on the rollback target 2026.10.7 (6 of 6).
- `scripts/verify-assistant-installation.mjs`, `scripts/verify-assistant-runtime.mjs`,
  `scripts/verify-assistant-teams.mjs` and `scripts/verify-mcp-toolchains.mjs` (for
  `darwin-arm64`) passed against new data directories. The teams script first failed
  on 2026.10.9 and, unchanged from v2.12.0, on 2026.10.7 alike: OpenClaw offers
  `apply_patch` wherever `write` is allowed, which the plugin's tool guard already
  covers but the script's expected tool list did not. The list now adds it.

### OpenClaw 2026.10.9 → 2026.11.3 (2026-11-15, in progress)

The update to 2026.11.3 skips 2026.10.10, 2026.11.1 and 2026.11.2; it was first
prepared against 2026.11.2 (2026-11-09), and the findings below hold for both unless
noted. **Its qualification is not complete:** the native contracts still fail where
2026.11.2 changed behaviour AgentPier depends on (see Open below), so no release
pins it yet.

**Pins.** `openclaw` 2026.11.3 (`sha512-FBq/q0TC…K58dHg==`, the integrity in the
upstream release notes) and the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` 2026.11.3. 2026.11.3 is a patch
release on 2026.11.2 ("No new configuration options or features"). Node stays 26.12.1 with npm 11.20.0; `engines` relaxed to
`>=24.16.0 <25 || >=26.1.0`. Gateway protocol 4; the method list only gains methods.
`rollbackTargets` is now `["2026.10.9", "2026.10.7", "2026.10.3", "2026.9.9",
"2026.9.8"]`, and the `cross-version` job also checks out `v2.17.0`.
`writeGuardRuntimes` adds 2026.11.3 and `advancedSettingsRuntime` moves to 2026.11.3:
the advanced settings contract finds every path's schema and `reloadKind` unchanged
(the schema only gains keys: `database.*`, `session.communication`,
`tools.sessions.allowThreadTargets`, model row fields).

**Lock changes.** Resolved in full twice with `scripts/refresh-assistant-runtime-lock.mjs`
(no `--keep-graph`), byte for byte the same: 440 entries (was 421), digest
`b6416c1203e6…` (2026.11.2: 438 entries, `2cadd51b4b78…`; 2026.11.3 adds and removes
no package and moves 17 to a patch release, among them `@openclaw/ai`, `hono` and
`@hono/node-server`). New since 2026.10.9: `@openclaw/proc-safe` 0.4.2 and `@resvg/resvg-js` 2.6.2 with
their platform packages, `pg` 8.23.1 and its dependencies. Gone: `koffi` 3.3.2 and
its platform packages. OpenClaw now pins `undici` 8.12.2, which fixes every published
advisory, so the `undici` override is gone; `zod` keeps its override (4.6.7, OpenClaw
still pins 4.6.5). `minimatch` stays 10.2.6 (alert #60; no 10.x fix). `npm audit
--omit=dev` reports only that minimatch advisory. No new package has an install script.

**Database (one-way).** Doctor migrates the state database from schema 20 to 22 and
each agent database from 25 to 27; 2026.10.9 and earlier refuse the migrated data.
Rollback before commit restores the snapshot as for 2026.10.7; after commit there is
no downgrade. 2026.11.3 keeps 2026.11.2's schemas (state 22, agent 27). The runtime
cross-version test checks schema 27 for a 2026.11.2 or later candidate.

**Code changes.**

- **Exec timeout note.** 2026.11.2 words OpenClaw's note after a timed-out command
  "…Do not automatically rerun commands unless repeating them is safe. …".
  `exec-processes.js` accepts it and the older wording, so a completion that names a
  timed-out command still ends its process.
- **Model list.** A forced `models.list` right after an auth profile change answers a
  retryable `UNAVAILABLE` ("catalog generation was superseded");
  the Gateway client asks again within the call's timeout (`gateway-retry.js`).
- **Retryable refusals.** 2026.11.3 refuses any request while it drains for a restart
  or suspension (`details.reason` `gateway-restarting`, retryAfterMs 1000), and a
  plugin or config operation while another holds the state lease
  (`details.mutationAccepted: false`). `GatewayClient.call` sends such a request again,
  and a retryable `models.list`, `models.authStatus` or `models.probe`, within the
  caller's timeout: only on the connection that answered, never once it closed, and a
  probe or a write only with three quarters of its own timeout left. `live-patch.js`
  repeats only the `config.patch` rate limit. Other retryable refusals are not repeated: OpenClaw may have acted
  before them (a `models.authLogout` that removed the profiles and then met an agent
  database still being inspected answers retryable too).
- **Logout during a database creation.** `models.authLogout` removes the profile,
  then clears the sessions that name it, reading every agent's session database.
  While another task still creates one (a fresh Gateway creates its own `main`
  agent's database in the background), that step is refused with `UNAVAILABLE`
  ("Originally observed agent target requires its captured creating reference"),
  after the removal. The account logout contract hit it twice on ubuntu-latest during
  the v2.20.0-rc.3 release, with the same AgentPier calls as v2.20.0-rc.2. The
  refused logout also skips reloading the Gateway's auth snapshot, so
  `models.authStatus` keeps listing the removed profile: in the v2.20.0-rc.4 release
  the contract failed again because the status read after the refusal still listed
  it. The refusal can also come before the removal, while OpenClaw reads each agent's
  auth store. After an answered `UNAVAILABLE`, AgentPier now reloads that
  snapshot (`models.authRefresh`) and reads the status (`model-accounts.js`): a
  profile no longer listed counts as logged out; one still listed was never removed
  (the refusal came first), so the logout is sent again, up to five times a second
  apart. A failed reload or status read, or any other failure, keeps it failed; the
  Gateway restart of the logout follows as before.
- **Agent deletion budget.** 2026.11.3's journaled `agents.delete` drains the
  agent's work and databases, removes its cron jobs and is answered once the active
  Gateway applied the change: about 0.7 s on a fast macOS arm64 host (0.3 s on
  2026.10.9), about 5 s throttled to efficiency cores and 19 s under full CPU load.
  The deletion contract failed twice on macos-latest with `TIMEOUT` at the default
  10 s; in the app such a delete stays pending with `TIMEOUT` in Agents › Archive while
  the Gateway finishes it. `agents.delete` now gets 30 s (`agentDeleteTimeoutMs` in
  `runtimes/openclaw/gateway-client.js`), like `agents.create`. `config.patch` keeps
  10 s: one that reloads a plugin waits for the running turns that use it, and the
  dreaming contract pins that a save during a turn times out and converges later.
  The contract still failed on macos-latest (41 s and 52 s). Under local load its
  first `config.patch`
  (the model provider, answered once applied while a fresh Gateway still loads its
  handlers) took about 5 s and more than 10 s on efficiency cores. Its setup now
  repeats a timed-out apply, as the app converges one, and a `TIMEOUT` names the
  `method` and `timeoutMs` of the unanswered call. The v2.20.0-rc.3 release run then
  named it: `agents.create` (30 s) on macos-latest, twice, and later the attachments
  contract (the first `agents.create`, then every `config.patch`). Reproduced throttled
  to efficiency cores with six busy loops (6 of 9 runs): OpenClaw's own
  `agents.create` commits the new entry and starts the reload that applies it, which
  takes the plugin lifecycle lease; on a slow disk the new agent's database work
  holds SQLite's writer for about 5 s, OpenClaw's fixed busy timeout, so the reload
  fails ("config reload failed: database is locked"), its lease stays held for its
  5 minutes, and the create and every later configuration write wait on it until
  they time out. It happens with the Gateway idle before the create (`config.get`:
  written and applied revision equal, no write in flight), so AgentPier cannot order
  its way around it. An upstream fix ends it, and probably a Gateway restart (the
  lease is bound to the process). AgentPier still waits before each write for the late answers of
  timed-out writes and for the written configuration to be applied, and a connection
  whose wait ran out once writes without waiting (`configWrite`), so a wedged
  Gateway fails each write within its own timeout. An unchanged provider is not
  written again.
- **Lease release patch.** A spike found why the lease stays held: the reload's
  release of the plugin lifecycle lease (`releaseOpenClawStateLeaseBestEffort`,
  src/state/openclaw-state-lease-storage.ts) retries only within
  `LEASE_CONTENTION_RETRY_TIMEOUT_MS`, 2 s, while one attempt already waits SQLite's
  5 s busy timeout; a release that meets one lock fails without a retry ("lease
  release failed after 0 retries … database is locked", logged as "config reload
  failed"), and the lease stays until it expires. Until upstream fixes it, the
  installer raises that constant, which only the release reads, to 30 s in the
  installed 2026.11.3 package (`runtime-bundle-patches.js`,
  `assistant-runtime-updates.md` "Package patches"). Throttled as above with four
  busy loops, the stock runtime wedged in 6 of 9 runs, the runtime provisioned
  through the installer with the patch in none of 10 (an earlier hand-patched copy:
  0 of 11 against 6 of 16). A forced Gateway restart also ended the wedge (urgent
  stop: writes again after about 74 s); it is not used. Remove the patch once the
  pinned OpenClaw retries the release itself.
- **Dreaming contract setup.** In the v2.20.0-rc.4 release run the dreaming contract
  failed on macos-latest after 42 s with one `config.patch` `TIMEOUT` at 10 s from
  its setup's `config.apply`. No "did not apply its configuration" warning came
  first, so no earlier write had timed out or been left unapplied; the fixture kept
  no Gateway log to tell a slow first patch from a lease wedge. Its setup now
  converges a timed-out apply like the deletion contract's
  (`tests/helpers/converging-apply.js`, at most three tries), and its teardown
  prints the Gateway's lease and lock lines (`DREAMING_GATEWAY_EVIDENCE`) when there
  are any.
- **Main-session restart recovery.** OpenClaw 2026.11.3 resumes a main session whose
  turn a restart interrupted, on its own: after a later start it appends "[System]
  Your previous turn was interrupted while OpenClaw was waiting on tool/model work. …
  finish the task without asking the user to repeat the request" and asks the model
  (`main-session-restart-recovery-*.mjs`, scheduled by the Gateway's post-attach
  startup and run again before the next visible turn of that session and for a
  retried `chat.send`; no configuration switch exists). The runtime contract's crash
  step (`HOLD_FOR_CRASH`) hit it: in the v2.20.0-rc.4 release run the model got one
  more request after `recover()`, and locally the same failure came in 1 of 13 runs.
  This contradicts AgentPier's rule that crashed or uncertain work is never replayed
  (`assistant-gateway.md`, "Interrupted turns after a restart"). The installer now
  replaces the one resume call with upstream's own settlement of the turn
  (`no-restart-resume`, `assistant-runtime-updates.md` "Package patches"): the
  session ends `interrupted` with OpenClaw's local notice in the transcript, and
  everything else the recovery does (orphan marking, settling delivered replies and
  owed delivery notices, tombstones) stays. The crash step now waits after the
  restart until that notice is in the transcript (under 1 s locally) and requires
  that no model request followed, before AgentPier's own reconcile and recovery; the
  ledger still records the turn as interrupted or uncertain. When OpenClaw's
  restart-loop breaker (three unclean boots of the data directory within 5 minutes,
  as when the contract runs again at once in the same directory) pauses the recovery,
  the step checks only that no request followed. The patch contract and
  `verify-assistant-installation.mjs` fail when the installed package calls
  `resumeMainSession` anywhere (`tests/helpers/restart-resume-guard.js`), so a pin
  bump cannot drop the patch unnoticed. The contract's evidence lists each model
  request with its time and last user text (`asked`).
- **Codex catalog client version.** ChatGPT-account model discovery sends the bundled
  `OPENAI_CODEX_CLIENT_VERSION` (2026.11.3: `0.164.0`) as `client_version`, because
  the Codex plugin that would report another version is not in the npm package and
  AgentPier does not install it. The backend lists GPT-6.2-Astra only for a newer
  client: on an owner install (2026.10.9, `0.160.0`) a hand-patched `0.169.0` listed it
  and ran a turn with it, while `0.164.0` did not list it. The installer patches both
  copies of the constant to `0.169.0` (`codex-catalog-client-version`,
  `assistant-runtime-updates.md` "Package patches"). A signed-in list cannot be
  observed offline, so the contracts check the installed text: every Codex client
  version in the package must be at least 0.169.0, patched or not, so a pin bump
  fails until the patch is carried forward or upstream catches up.
- **Superseded startup publication.** A live update from 2026.10.9 failed its
  validation and rolled back with only `UPDATE_ROLLED_BACK`. After the Doctor
  migration, the first 2026.11.3 start publishes each agent once it listens;
  AgentPier's post-ready login sync sent `models.authRefresh` meanwhile, which made
  `publishAgent` throw `PreparedModelRuntimePublicationSupersededError`. The startup
  loop retries only `AgentDatabaseStartupSupersededError`, so that agent stayed
  degraded and `sessions.describe` of its chat answered `UNAVAILABLE`. A plain restart
  recovered it; `doctor --fix` did not. Since then every `models.authRefresh` waits
  for admission, a ready Gateway reloads only the logins renewed while it started,
  validation restarts the Gateway once for such a refusal, the journal names the
  failing step and check, and the installer patches the loop to retry the refusal
  (`superseded-publication-retry`, `assistant-runtime-updates.md` "Package patches"
  and "Validation and diagnostics"). The patch contract passed on a provisioned
  2026.11.3 install (patch `5621321a947d`). The cross-version contract's
  `authRefresh` variant (2026.10.9 → 2026.11.3, a reload from `afterReady`) passed
  locally. A burst of 40 raw `models.authRefresh` calls from `afterReady` did hit the
  startup publication, but in this one-agent fixture only upstream's own retried
  refusal (`AgentDatabaseStartupSupersededError`), also with the patch reverted. So
  the exact refusal is not reproduced in CI; the patch is covered by a behavioural
  test of the shipped loop and by `tests/helpers/superseded-publication-guard.js`.
- **Routine failures.** A run a Gateway restart interrupted records "Gateway
  stopping."; it maps to `gateway-restart`.
- **Browser start in the contracts.** On ubuntu-latest the upload and compiled web
  tools contracts failed now and then: `start` answered "timed out" and its repeat
  "Failed to start Chrome CDP … http_unreachable", with at most one line of Chrome
  output. A cold start of a managed profile first runs a bootstrap Chrome until its
  preferences exist (10 s; on Linux Chrome writes them later, so the bootstrap always
  takes all of it), then waits up to 15 s for the real launch's CDP port, while the
  tool request had 15 s. OpenClaw coalesces starts of one profile, so the repeat only
  joined the same launch and returned its failure; Chrome was never launched again.
  A wrapper that lets the launch after the bootstrap die reproduces both answers
  (2 Chrome starts). `tests/helpers/browser-start.js` now gives `start` a 50 s
  `timeoutMs` (the whole cold start, 43 s at most) and starts the browser once more
  after a failed launch, which is then a new launch of the bootstrapped profile (3
  Chrome starts, the contract passes). Why Chrome sometimes never opens its port on
  the runner was not reproduced: OpenClaw's own launch, with Chrome for Testing on
  Ubuntu 24.04 arm64 and with Google Chrome amd64, started within 10–12.5 s on every
  run, also with 4 CPUs under 16 busy processes and under memory pressure.
- **Bundled skills.** 2026.11.2 reads an empty `skills.allowBundled` as "no bundled
  skill"; AgentPier no longer writes the key (without it every bundled skill passes on
  every version), and a skill the agent's own list leaves out is no longer shown as
  missing (`blockedByAgentFilter`, `blockedByAllowlist`).

**Upstream changes the contracts now pin.** A non-waiting configuration write during
the background admission no longer refuses the agent; chat images are staged again
under `media/inbound/openclaw-staged-<uuid>/` of the workspace (as before 2026.10.9);
a Gateway restart also ends background commands on macOS; the symlinked data directory
still writes no corpus, without the old log line; the exec completion entry keeps the
framed prompt as its projection again; each turn's model input ends with a separate
"OpenClaw runtime context" user message (the scripted model servers skip it,
`tests/helpers/openclaw-model-input.js`).

**Qualification on 2026.11.2 and 2026.11.3.** Local macOS arm64 run of all 62 native contract files on
2026.11.2 before the fixes: 122 tests, 97 passed, 25 failed. Fixed or adapted since:
admission, attachments, ChatGPT model list, symlinked dreaming, multi-chat, native
write, SSH, team coding, voice reminder, owner run, routine failure
and shell abort contracts. On 2026.11.3 (2026-11-15, all 64 files of the
`native-contracts` job, macOS arm64): 124 tests, 115 passed, 9 failed, 0 skipped; no
new failure. The remaining failure that needed AgentPier work:

- **Offline-only CLI commands.** `openclaw memory forget` and `openclaw mcp
login`/`logout`/`probe` now refuse while a Gateway owns the state ("requires
  exclusive offline state ownership"). A deleted chat therefore stays in dreaming's
  corpus, and MCP OAuth sign-in and sign-out fail
  (`assistant-dreaming-contract`, `assistant-mcp-oauth-contract`,
  `assistant-mcp-oauth-compiled-contract`). The Gateway's `mcp.authLogin` needs a
  browser-origin operator connection. **Resolved** by an AgentPier maintenance window
  ([Offline-only commands](assistant-gateway.md#offline-only-commands)): on
  2026.11.3 (2026-11-15, macOS arm64) the dreaming contract passes 3 of 3 and the
  hand-run MCP OAuth contract 2 of 2 (7 windows in the first test), the compiled MCP
  OAuth contract 1 of 1.

Resolved on 2026.11.3 (2026-11-15, local macOS arm64 runs):

- **Check-ins and routines after an owner `/reset` or `/new`.** Since 2026.11.2 a
  job with a chat target records the chat's lifecycle revision at creation
  (`sourceConversation`, which openclaw#167363 introduced for isolated jobs; 2026.11.2 records it for `current` jobs too); a reset rotates
  the revision (the session id and compaction keep theirs), and the run then refuses
  to commit ("session rebound for sessionKey …", `not-delivered`). `cron.update`
  never records it again, and 2026.11.3 offers no public rebind. Upstream lets jobs
  follow the chat again in openclaw#199512 (merged 2026-11-15, after 2026.11.3).
  AgentPier re-creates the affected jobs (`chat-rebind.js`, OpenClaw 2026.11.2 and
  later only): after a completed `/reset` or `/new` turn, after a refused commit, and
  when a routine moves to another chat. `assistant-heartbeat-contract` passes fully;
  `assistant-routine-contract` shows a routine is affected and recovers. Drop the
  re-creation once the pinned runtime includes openclaw#199512.
- **Check-ins during a running turn** are committed inside that turn, between the
  owner's question and the answer (openclaw#181506), and reach the chat once. The
  owner accepted the new order: `assistant-heartbeat-contract` expects it, and the
  settings hint, `docs/assistant-workflows.md` and `docs/assistant-gateway.md` no
  longer promise "after the running turn". The contract passes.
- **Scheduler qualification harness.** 2026.11.2 moved the due timer into a
  scheduler actor in the state worker (openclaw#169766). The harness now posts the
  actor's wake on the host's `openclaw.cron.<uuid>` channel
  (`docs/assistant-routine-qualification.md`); `assistant-schedule-qualification`
  passes 9 of 9 with unchanged expectations.
- **Work goals.** 2026.11.3 stamps the framed exec completion prompt with the time
  envelope, and 2026.11.5 replaces the framing with an `[OpenClaw exec completion]`
  header; `exec-processes.js` reads both in event turns, so the completion ends its
  process. `assistant-work-goals-contract` passes.
- **Shadowed skills.** 2026.11.3 rescans skill folders about once a minute instead
  of watching them (openclaw#170341). `verifySkills` asks `skills.status` with
  `refresh: true`, sent only to 2026.11.3 and later (2026.10.9 refuses unknown
  parameters). `assistant-skills-contract` passes (9.1 s). Each such rescan ends in a
  `skills.changed` broadcast, so the re-apply that answers the event asks without
  `refresh`; otherwise the two feed each other and the discovery worker rebuilds the
  plugin metadata of every agent without pause (one core, turns waiting behind it).

Fixed in 2026.11.3: `chat.history`'s `sessionInfo` carries `totalTokens` after a turn
again (2026.11.2 reported `totalTokensFresh: false` without it, so the long-chat hint
never showed); `assistant-run-steps-contract` passes unchanged.

Passed locally (macOS arm64): `scripts/verify-assistant-installation.mjs` on a new
data directory, and `assistant-runtime-cross-version`,
`assistant-mcp-oauth-cross-version`, `assistant-doctor-credentials-cross-version` and
`assistant-dreaming-rollback-cross-version` from 2026.10.9 (provisioned from
`v2.17.0`) to 2026.11.2: 6 of 6, 0 skipped, with Doctor's migration to schema 27
(not yet repeated on 2026.11.3).
The `Assistant runtime` workflow (on demand) passed the `cross-version` job from all
five predecessors (`v1.28.1`, `v2.0.0`, `v2.6.1`, `v2.12.0`, `v2.17.0`) and the four
fresh native installations (Linux x64/arm64, macOS x64/arm64, with the new
`@openclaw/proc-safe` and `@resvg/resvg-js` prebuilds). Its native contracts fail on
Linux and macOS with exactly the open items above.

### OpenClaw 2026.11.3 → 2026.11.6 (2026-11-22)

The update skips 2026.11.4 and 2026.11.5. With it AgentPier supports only the
OpenClaw version it pins: `rollbackTargets` names the previous pin, 2026.11.3, alone
(the team plugin refuses every other version), `writeGuardRuntimes` names the two,
and the compatibility code for 2026.10.9 and older is gone (the offline-command
version gate, the skills `refresh` version gate, the 2026.10.x exec timeout
wording, the cross-version matrix entries of older releases).

**Pins.** `openclaw` 2026.11.6 (`sha512-4MGjAMv8…BhHLw==`, checked against the npm
registry's `dist.integrity` and the downloaded archive) and the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` 2026.11.6. The lock was resolved in
full twice, byte for byte the same (443 entries, `9870a9aff363…`): 10 packages added
(among them `@modelcontextprotocol/{client,core,node,server}`), 7 removed
(`playwright-core` and `@homebridge/ciao` are now bundled inside the OpenClaw
archive, `@mistralai/mistralai` is gone), 60 moved. 2026.11.6 ships zod 4.6.7 and
undici 8.12.3 itself, so `dependencyOverrides` is empty. `advancedSettingsRuntime`
moves to 2026.11.6.

**Database migration.** The state database goes from schema 22 to 36 and each agent
database from 27 to 38 (`OPENCLAW_STATE_SCHEMA_VERSION`, `OPENCLAW_AGENT_SCHEMA_VERSION`
in the package); 2026.11.3 refuses the migrated data, so the update is one-way after
commit.

**Retired heartbeat monitor.** 2026.11.6 replaces OpenClaw's heartbeat monitor with
ordinary automations; `agents.defaults.heartbeat` and `agents.entries.*.heartbeat`
are retired keys that keep the Gateway from starting until `openclaw doctor --fix`
converts them. The compiler follows the version it starts (`heartbeatDefault`): on
2026.11.3, which installations keep running until the owner activates the new pin and
which runs the monitor every 30 minutes without the key, it keeps writing
`heartbeat: { every: "0m" }`; from 2026.11.6 on it removes the key from the defaults
and every agent entry on each start. It stays a locked path. AgentPier's check-ins are its own cron jobs
(`native-heartbeats.js`) and need no monitor. A routine's `wakeMode: "next-heartbeat"`
(sent only for `wakeNow: false`) is still accepted on a cron job, where 2026.11.6
ignores it; only an untargeted `wake` RPC needs a scheduled automation now, and
AgentPier sends none.

**Package patches** (`runtime-bundle-patches.js`, `assistant-runtime-updates.md`
"Package patches"):

- `lease-release-retry` is kept and moved: 2026.11.6 retries a release that met a
  SQLite lock until `OPENCLAW_SQLITE_BUSY_TIMEOUT_MS` (5 s) after the first attempt,
  still too short for a lock held about 5 s; the patch sets 30 s in the release's own
  deadline (`openclaw-state-lease-storage-*.mjs`), because the shared
  `LEASE_CONTENTION_RETRY_TIMEOUT_MS` is now also read by the agent execution.
- `no-restart-resume` is rewritten as two edits of `session-restart-resume-*.mjs`:
  2026.11.6 replaced the main-session recovery with a startup resume that sends every
  session marked at a graceful shutdown a resume input and replays its queued
  messages; the patched start clears the markers without adopting them and
  withdraws the queued messages.
- `codex-catalog-client-version` (and `-setup`) is dropped: 2026.11.6 ships
  `OPENAI_CODEX_CLIENT_VERSION = "0.169.0"`.
- `superseded-publication-retry` is dropped: 2026.11.6's `publishAgent` converts a
  superseded model runtime publication into the refusal its startup loop retries.
  Its guard now checks that conversion.

**Chats followed across a reset.** After an owner `/reset` or `/new` from Telegram,
2026.11.6 commits a check-in or routine into the chat's new lifecycle with the same
job (openclaw#199512); 2026.11.3 refused it ("session rebound"). `pinsChat` now
answers true only below 2026.11.6, so `chat-rebind.js` re-creates jobs on the
rollback target alone; the heartbeat and routine contracts pin the kept job.

**MCP sign-in issuer.** 2026.11.6 checks a provider's `iss` (RFC 9207) with the
code of a manual `mcp login --code` and prints a hint for it; AgentPier's OAuth
callback now passes the `iss` it receives as `--issuer`, to 2026.11.6 and later only:
2026.11.3's `mcp login` refuses the unknown option.

**Tool calls kept structured** (`hydrated-tools-kept`, `hydrated-tools-kept-list`,
`hydrated-tools-resolved`).
2026.11.6 builds each next turn's tools from the session's own tool list
(`createSessionPrepareNextTurnWithContext`), so after the model called a tool-search
directory entry by name the next request no longer declared that tool, and the new
Chat Completions transport (openclaw#174797) replayed the call and its result as
assistant text ("[tool call id=… name=…]", "[tool result id=… name=…]"). Models then
repeated calls (SSH, reminder, memory, provider, mail and coding contracts). Upstream
tracks it as openclaw#202415, fixed by #202436 after 2026.11.6. The patch keeps the
hydrated tools for the next turn while the session's tool list is unchanged, and only
those the session's deferred resolver returned (recorded by identity); the
team plugin contract asserts the structured `tool` messages again and
`hydrated-tools-guard.js` checks the installed package. Tool search stays in
directory mode.

**Startup settlement.** 2026.11.6 accepts connections before its startup settled and
starts the config reloader only then. Besides the unclaimed writes (below), an early
write could wedge the reloader ("config reload superseded by a newer runtime config
source" without end): later `agents.update` calls hung and `browser.request` was
unknown right after a start. The supervisor now waits while the pinned `/startupz`
answers 503 (2026.11.6 answers 503 while it starts, then 200), bounded by the start
deadline and only while that start is current and its process alive. The background
admission after an unclean stop ends before `/startupz` turns 200, so a write during
the admission is a write into the start. Two such writes in a row, without waiting
for the admission or the first one's application (which AgentPier never sends), can
supersede a model runtime publication of the start itself: the Gateway then fails its
start ("Gateway failed to start: prepared model runtime publication was superseded",
in 4 of 9 Linux arm64 runs of the agent admission contract, AGENTPIER-485) and
the supervisor starts it again, which admits every agent. The contract accepts that
outcome for its write that does not wait; AgentPier's own writes after a crash and
after a clean restart (each waiting as `live-patch.js` does) never set it off in the
same runs.

**Changed runtime behaviour** that AgentPier follows now:

- Exec completion runs: the completion's provenance adds the starting run's `runId`
  (`completionRun` accepts it, so Telegram delivers the reply again), the prompt is
  framed `[OpenClaw exec completion]` and no agent event carries `isHeartbeat`.
- A routine run cut by a restart fails with "agent run aborted for restart |
  OPENCLAW_RESTART_ABORT", now classified `gateway-restart`; such an abort no longer
  counts among the errors in a row.
- The memory-triggered flush and compaction run after a turn as optional,
  preemptible session maintenance without a run and without events; `agent.wait`
  answers a turn queued behind it as `pending`. The chat shows no summarising status
  for it (`compactions.js` still follows a run's own compaction).
- The terminal `chat` error of a silent model (`errorKind: "timeout"`) arrives once
  the run's end is persisted, possibly after `agent.wait` answered.
- Redirects in the managed browser are checked hop by hop before their request
  (`assistant-web-tools-qualification.md`).
- A revoked MCP refresh token keeps the stored tokens: `mcp status` still reports
  `authorized` and the Gateway logs a retried outage ("MCP OAuth refresh failed (400):
  invalid_grant; server unavailable") instead of asking for a new login; the server
  offers no tools until the owner signs in again. Dynamic client registration declares
  `application_type: "native"`.
- The shell carriers are the cases of `resolveCarrierCommandArgv` (env, command,
  builtin, sudo, doas, exec); `COMMAND_CARRIER_EXECUTABLES` is gone. A pending approval
  cancelled by a restart is recorded in `approval.history`, while its resolved event
  may not reach the closing connection.
- A hand-removed dreaming ingestion state is written back by the next run, whose
  stripped corpus lines stay out; `memory forget` still removes a chat.

**Result.** Local macOS arm64 run of all 69 native contract files on 2026.11.6
(2026-11-22, patch set with `hydrated-tools-resolved`): 138 tests, 138 passed. The same
build on the 2026.11.3 rollback target, which installations keep running until the
owner activates the pin: the heartbeat contract (monitor off with `every: "0m"`, chat
re-bound after `/reset` and `/new`) and the compiled MCP OAuth contract (a callback
with `iss`, no `--issuer` passed) pass. Not covered locally: Linux and the WebKit
browser suites, which CI runs.

**Cross-version MCP OAuth from 2026.11.3.** The first release run with `v2.20.0-rc.8`
as the only predecessor (2.20.0-rc.10) failed `assistant-mcp-oauth-cross-version`:
the test ran `mcp login` on the previous runtime directly beside its running Gateway,
which 2026.10.10 and later refuse ("requires exclusive offline state ownership"). The
older predecessors all pinned 2026.10.9 or earlier, which never refused. AgentPier
itself runs every login and logout in a maintenance window (`OfflineCommands`), so no
product path was affected; the test now signs in through `supervisorMcpCli` with
`OfflineCommands` as `login-wiring.js` wires it, and also signs out on the updated
runtime in a window, which shows that the Gateway releases its ownership after the
switch. Passed locally (macOS arm64) 2026.11.3 (rc.8 lock and patches) → 2026.11.6.

**ChatGPT logins across the update (AGENTPIER-487).** On the owner's installation
every turn of an agent on GPT-6.2-Astra through an AgentPier-held ChatGPT login failed
after the activation of 2026.11.6 ("No route-compatible authentication source is
configured for openai"), while the login stayed connected. The model is known only
from the account's model discovery; the migrated agent databases no longer hold its
result, and 2026.11.6 does not rediscover it for a turn, only on a `models.list` for
that very agent (the `main` agent's read AgentPier's catalog sends does not help).
`assistant-chatgpt-access-cross-version.test.js` reproduces it: discovery from a fake
Codex backend on 2026.11.3, turn, activation, turns of the existing and of a new agent.
It failed with "This model was not found" before the fix and passes with
`account-model-discovery.js` (macOS arm64, 2026.11.3 rc.8 lock and patches →
2026.11.6). The same activation showed the candidate's Doctor reading the stored
2026.11.3 configuration as invalid (`agents.defaults.heartbeat`) and running on
default agent directories; `prepareConfigForVersion` now removes the key first. With
network access 2026.11.6's Doctor also installs `@openclaw/codex` from npm and adds it
to `plugins.allow`; AgentPier's next compile drops it from the allow list again.

**Tool search.** `tools.toolSearch: { mode: "directory" }` stays as before; 2026.11.6
adds `include`/`exclude` selectors, which AgentPier does not set.

**Unclaimed configuration writes.** The native contracts first failed nearly
everywhere with `UNAVAILABLE`: 2026.11.6 publishes readiness before it starts its
config reloader, and a `config.patch` (or an `agents.create`/`.update`/`.delete`)
in between is answered "… (unclaimed)"; the reloader applies the persisted file
about a second later on its own (reproduced with a bare `maxConcurrent` patch right
after readiness). `live-patch.js` now counts it as done only with proof: the hash it
persisted applied in `config.get`, or the agent written listed (deleted: no longer
listed) in `agents.list` (see `assistant-gateway.md`).

**Session changed before sessions.send (AGENTPIER-489).** In the 2.20.0-rc.11 release
run (Linux arm64), an owner `sessions.send` right after an exec completion's run in the
same chat was refused with `INVALID_REQUEST` "session changed before sessions.send;
retry the request" (`details.code` `SESSION_MUTATION_AUTHORIZATION_CHANGED`, no
`retryable`). OpenClaw raises it when the session it authorized the request against
changed before the turn's admission (`sessionMutationTargetChanged`,
`src/gateway/session-sharing-authorization.ts`). It answers so only before it
acknowledges the turn, ahead of `startChatDispatch` (`chat-send-input-dispatch.ts`),
and a user message it already wrote is keyed `<idempotency key>:user`, which the next
attempt replays instead of appending again. `GatewayClient.call` therefore sends such a
`sessions.send` again when it carries its idempotency key, as it does for other
refusals before dispatch (`gateway-retry.js`). The work goals contract failure in the
same run (macOS, "the model received the continuation") is not this refusal: that
continuation's `sessions.send` was acknowledged. The contract now logs the Gateway's
answer, the `agent.wait` result and what the model was asked when it fails again.

**Queued continuation (AGENTPIER-493).** Those diagnostics showed the cause, reproduced
on macOS under parallel load (1 in 48 runs): the continuation went out right after the
completion run's `lifecycle` `end`, while the session still had work after it
(presumably the session maintenance OpenClaw 2026.11.6 runs after a turn, see
`assistant-gateway.md`). OpenClaw queued the turn and answered `agent.wait` at once
with `{ status: "pending", timeoutPhase: "queue", providerStarted: false }`; the
contract took that for the run's end and looked for the model request before the run
had started. A turn sent while another run holds the session gets the same answer
every time. AgentPier itself was not affected: the reconciler counts only a terminal
`agent.wait` answer (`run-reconciler.js` `terminalState`). The native contracts that
send a turn right after a completion run (work goals, owner run) now wait with
`tests/helpers/assistant-run-wait.js`, which asks again until the run has ended.

### Lock addition: the llama.cpp provider plugin (2026-11-27)

Semantic memory search ([gateway guide](assistant-gateway.md#semantic-memory-search))
needs OpenClaw's llama.cpp provider plugin, which OpenClaw does not bundle.
`@openclaw/llama-cpp-provider` 2026.11.6 (`sha512-DyCvx93Z…dpUg==`, the npm
registry's `dist.integrity`) joins the runtime lock as `embeddingPlugin`. The lock
was refreshed with `--keep-graph`: one package record added (444 entries,
`d10cc6cf1220…`), nothing else moved; its only dependency, `@openclaw/fs-safe`
0.26.13, was already in the graph. The OpenClaw version stays 2026.11.6, so existing
installations stage the same version with the new lock and the owner activates it
like an update (no Doctor migration); the cross-version job's predecessor is the
previous release's 2026.11.6 or 2026.11.3 installation, neither of which has the
plugin.

Two further pins live in the manifest, outside the lock: the llama.cpp server
(`embeddingServer`, release `b10809`, the build the plugin's own
`LLAMA_SERVER_RELEASE` names, one GitHub release archive per platform) and the model
(`embeddingModel`, EmbeddingGemma 300M QAT Q8_0 at repository revision
`66f974f8…`). Every archive and the model were downloaded and their SHA-256 compared
with the pins on 2026-11-27. When a later pin moves the plugin, compare the plugin's
`LLAMA_SERVER_RELEASE`, its archive digests and its default embedding model with
these pins in the same change; a changed model digest switches the setting off on
every installation that has it on (the indexes are another model's), which the
release's Upgrade notes must say.

The semantic memory contract passed against the installation with this lock on macOS
arm64 and Linux arm64 ([memory qualification](assistant-memory-qualification.md#semantic-memory-search)).

### OpenClaw 2026.11.6 → 2026.11.13 (2026-12-01)

The update skips 2026.11.7 to 2026.11.12 (2026.12.1 was still in beta). It was
qualified on macOS arm64 (Darwin 25.5) in disposable data directories; the upstream
release notes of every version in between were reviewed for breaking changes,
configuration and schema changes, migrations and the tools AgentPier uses or
patches.

**Pins.** `openclaw` 2026.11.13 (`sha512-OILKeVkI…dEuJEA==`, the integrity in the
upstream release notes, the npm registry's `dist.integrity` and the downloaded
archive), the search plugins `@openclaw/{duckduckgo,perplexity,brave}-plugin` and
the embedding plugin `@openclaw/llama-cpp-provider` at 2026.11.13 (peer dependency
`openclaw >=2026.11.13`). Node stays 26.12.1 with npm 11.20.0; `engines` is unchanged
(`>=24.16.0 <25 || >=26.1.0`). `rollbackTargets` is `["2026.11.6"]`, the `cross-version`
job checks out `v2.21.0` (the last release that pins 2026.11.6, lock `d10cc6cf1220…`,
patches `1649f3229f2d`), `writeGuardRuntimes` names 2026.11.6 and 2026.11.13, and
`advancedSettingsRuntime` moves to 2026.11.13 (the native interfaces contract finds
every allowed path's schema and `reloadKind` unchanged). The 2026.11.13 embedding
plugin names the same llama.cpp release (`b10809`), archive digests and model
revision as the manifest, so `embeddingServer` and `embeddingModel` stay. The
compatibility code for 2026.11.3 is gone: the MCP `--issuer` version gate and the
compiler's `heartbeat: { every: "0m" }` (every start removes the key).

**Lock changes.** Resolved in full twice with `scripts/refresh-assistant-runtime-lock.mjs`
(no `--keep-graph`), byte for byte the same: 446 entries (was 444), digest
`65f5dcbfab0c…`. Added `@acemir/cssom`, `marked-cjk-friendly` and three nested
`entities` 8.1.0; removed `acorn` (now bundled inside the OpenClaw archive), `cssom`
and `highlight.js`; 67 entries move, among them `@agentclientprotocol/sdk` 1.9 → 2.1,
`@hono/node-server` 1.19.19 → 2.1.11, `cross-spawn` 7.0.6 → 7.1.2,
`@modelcontextprotocol/{client,core,server}` 2.3.1 → 2.4.0, `openai` 7.39 → 7.47,
`@openclaw/fs-safe` 0.26.13 → 0.27.1 with its platform packages, npm 12.2.0 → 12.2.1.
OpenClaw pins `ws` 8.22.0 exactly, which Dependabot reports (alert #83, pong flood
memory exhaustion), so `dependencyOverrides` gains `{ ws: "8.23.0" }`; the lock holds
8.23.0 for every copy. The refresh fixes Dependabot alerts #76 (`@hono/node-server`),
#80 (`cross-spawn`) and #83 (`ws`). Still open: #84 `tar` 7.5.22 and #82 `minimatch`
10.2.6, both pinned exactly by OpenClaw and fixed only in a new major (8.0.0, 11.0.8);
`npm audit --omit=dev` reports only these two.

**Database (one-way).** Doctor migrates the state database from schema 36 to 40 and
each agent database from 38 to 42 (`OPENCLAW_STATE_SCHEMA_VERSION`,
`OPENCLAW_AGENT_SCHEMA_VERSION`); 2026.11.6 refuses the migrated data. Rollback before
commit restores the snapshot as before; after commit there is no downgrade. The
runtime cross-version test checks schema 42.

**Package patches** (`runtime-bundle-patches.js`, `assistant-runtime-updates.md`
"Package patches"). The 2026.11.13 package ships minified, so every patch text and the
four installation guards were rewritten for text without whitespace (the guards
accept both forms).

- `lease-release-retry` is kept: the release code is unchanged; it is the only patch
  of 2026.11.13 (identity `ab2e89dad20d`).
- `no-restart-resume` and `-inputs` are dropped, with the restart resume guard
  (`tests/helpers/restart-resume-guard.js`): the owner decided that on 2026.11.13
  agents take up interrupted work as upstream does (see "Restarts resume interrupted
  work" below). A `-clear` edit was drafted only because the adoption patch made
  2026.11.13 return early and keep markers it did not adopt; with adoption allowed the
  start clears them itself, so it has no use. A drafted `no-lost-command-wake` patch
  and its guard were dropped for the same decision.
- `hydrated-tools-kept`, `-kept-list` and `-resolved` are dropped: upstream fixed
  openclaw#202415 in 2026.11.9 (#202436) by counting the run's callable directory
  tools as declared for the Chat Completions history. The guard
  (`tests/helpers/deferred-tools-guard.js`, formerly `hydrated-tools-guard.js`) now
  checks both halves of that fix.
- The Codex client version guard accepts 2026.11.13's new source: the models endpoint
  sends the OpenAI attribution version, which is OpenClaw's calendar version
  (2026.11.13) or `99.0.0`.

**Adaptations.**

- **Skill Workshop is a plugin.** 2026.11.13 moved Skill Workshop into the bundled
  `skill-workshop` plugin and refuses to start with `skills.workshop` ("skills:
  Unrecognized key: \"workshop\"", `INVALID_CONFIG`): every native contract with the
  team plugin failed at the Gateway start. The compiler now writes the layout of the
  version it starts (`openclaw-config/skill-learning.js`): on 2026.11.13 the review
  mode in `plugins.entries.skill-workshop.config.autonomous.mode`, `skill-workshop` in
  the restrictive `plugins.allow`, and OpenClaw's markers
  `meta.migrations.skillWorkshopPlugin` and `skillLibraryToolSplit`, so Doctor keeps
  the policies and does not grant the new `skill_library` tool next to
  `skill_workshop`; on 2026.11.6 the built-in section. A live apply writes the mode
  where the running configuration keeps it. The activation moves a stored
  `skills.workshop` into the plugin's entry before the candidate's Doctor reads the
  file (`prepareConfigForVersion`): without it the ChatGPT cross-version test caught
  2026.11.13's Doctor reading the configuration as invalid ("Config unavailable;
  using environment and default agent directory settings", AGENTPIER-487).
- **Exec completions.** 2026.11.13 frames a background command's completion as
  `Exec <status> (<id8>, <exit>, <duration>)` followed by the raw output and a new
  closing note; the team plugin no longer recognised it, so finished processes stayed
  open and work goals waited (owner run contract). `team-plugin/exec-processes.js`
  reads the new shape and the older ones.
- **`/reset` and `/new`.** Their run now ends with status `error`
  ("SessionMutationAuthorizationChangedError: session changed before sessions.send")
  although the reset took effect. The run reconciler counts such a run as completed
  (`resetRotated`, `run-reconciler.js`), so an owner's reset from Telegram is not
  recorded as a failed turn. Only the bare commands count (`/reset`, `/new`,
  `/new default`): `/reset soft <message>` and `/new <text>` whose text names no model
  carry a message body, which such a refused run may have lost, so they stay failed.
- **Cold transcript storage off.** 2026.11.13 turns
  `session.maintenance.coldStorage` on by default (30 inactive days): it moves
  transcripts into `.jsonl.zst` files that AgentPier's chat purge does not know,
  which would break the deletion guarantee. The compiler writes
  `coldStorage: { enabled: false }` on every start (2026.11.6 accepts the key too),
  so the configuration holds it before a 2026.11.13 Gateway or its Doctor first runs.
- **Silent successes wake the chat.** 2026.11.13 turns
  `tools.exec.notifyOnExitEmptySuccess` on by default, so a background command that
  succeeds without output now also wakes its chat (a completion turn, possibly a
  Telegram follow-up). AgentPier keeps upstream's default: the same setting decides
  whether OpenClaw records the command for its restart notice (`hasExitWake`), which
  the owner wants agents to get (see below).

**Changed runtime behaviour the contracts now pin:**

- The tool repeat guard (openclaw#206754, 2026.11.12) replaces the rolling loop
  detectors and is on by default: a note at the third identical call, a stop at the
  twentieth. AgentPier therefore removed its per-agent loop protection switch and
  compiles no loop key; see [Gateway](assistant-gateway.md) "Loop protection".
- A changed system prompt section arrives as a separate trailing user message
  ("System prompt update. …"); the scripted model servers skip it
  (`tests/helpers/openclaw-model-input.js`).
- The `image_generate` completion turn shows the vision model the generated image
  (openclaw#198227); the known limit in the Gateway guide is gone.
- `config.patch` of a plugin is answered while a turn runs (the dreaming contract
  accepts both answers).
- A session reset stops the session's non-durable background commands
  (openclaw#208578). It refuses a reset with UNAVAILABLE while another lifecycle
  mutation of the session runs ("… has another lifecycle mutation in progress; try
  again.", for example the commit of a turn's result just after `agent.wait`
  answered; seen on Linux runners) and when the session changed before its cleanup
  ("Reset did not complete because the session changed before cleanup. Retry
  /reset."). The compiled shell contract retries only these two refusals, at most
  five times, and logs their reason; a reset that could not stop the session's
  processes or subagents still fails it.
- An approvals write still in flight when an approved run reads its policy denies
  the run ("Exec approval policy is unavailable or changing before execution").
  AgentPier therefore writes its program entries before it answers allow-once
  (`exec-decisions.js`), and takes back the entries it added when the answer does
  not end allowed.
- MCP: an orphaned OAuth login is dropped instead of kept, and a server without a
  usable login may still list its tools from its known catalog, whose calls then fail
  (see [MCP OAuth qualification](mcp-oauth-qualification.md#openclaw-20261113)). A new
  session of an unbound agent may start a stdio server more than once.
- `agent.wait` answers `pending` for a turn queued behind another more often; the
  write guard and SSH contracts wait with `tests/helpers/assistant-run-wait.js`. So
  does the heartbeat contract since the v2.23.1 release run (Linux x64): the owner's
  reply right after a check-in committed into the chat was queued, and the contract
  took `pending` for the turn's end.
- **Agent creation budget.** `agents.create` is answered once the Gateway applied
  the new entry. In the `fresh-install` job the first one, right after the start,
  takes about 0.6 times as long as that start on every platform: about 4 s on Linux
  x64, 6 to 7 s on Linux arm64 and macOS arm64 and 13 to 22 s on Intel macOS runners
  (start: 20 to 35 s). Three release runs (v2.22.0-rc.1, v2.22.0-rc.2, v2.23.1) failed
  there with `TIMEOUT` at 30 s, each on a runner whose start took 39 to 50 s.
  `agentCreateTimeoutMs` is now 60 s, a session's budget. The job's `phase-failed`
  record also names a wedged configuration reload from the Gateway's console
  (`database-locked`, `config-reload-failed`, `config-reload-superseded`), which the
  failed runs could not tell from a slow host; a wedge would still fail after 60 s.
- **Shell fixture writes.** In the v2.23.1 release run two contracts on macos-latest
  failed with `TIMEOUT` at the default 10 s in the shell fixture's setup
  (`tests/helpers/assistant-shell-gateway.js`): an `agents.create`, which the fixture
  sent on the bare client without the create's budget and without waiting for the
  earlier write to be applied, and a `config.patch`. The fixture now creates agents
  through the agents port (`openclaw-agents.js`), as the app does, and converges a
  timed-out `config.patch` like `tests/helpers/converging-apply.js`, at most three
  times. The job log kept no Gateway output, so whether a slow first write or a
  wedged reload was behind them is open: a timed-out write now logs when it happened
  after the Gateway's start, and the teardown prints the Gateway's lock and reload
  failure lines (`SHELL_GATEWAY_EVIDENCE`) when there are any.
- The reported context of the last model call includes its completion
  (`deriveSessionTotalTokens`); older prompt-only sizes read as unknown until a
  chat's next turn.
- The exec environment puts OpenClaw's `agent-git` shim (a Git wrapper that runs the
  first native `git` further down the `PATH`) before `pathPrepend`, and the Gateway no
  longer writes caches into an owner `HOME`.
- **Restarts resume interrupted work.** After a graceful restart and after a crash
  (SIGKILL) the start sends every session that was working "The Gateway restarted
  while you were working. Resume your work: …" (provenance `internal_system`,
  `sourceTool: "restart"`) and runs it under a new run id; the interrupted turn's own
  run only times out in `agent.wait` (a graceful restart left its attempt `accepted`,
  a crash `uncertain`). AgentPier adopts that run into the interrupted attempt
  (`resume-adoption.js`): proven by the transcript (the turn's message, the resume
  input, then the run's first record) or, before the run wrote anything, by the first
  unknown run of the session on the new connection. The attempt runs on and ends with
  the resumed run's outcome, so the chat, Telegram, a lead, a team, a session ask and a
  work goal each get the real result once; its tool calls bind to it, and a stop
  aborts the resumed run. A call naming a run no attempt knows never binds to another
  live turn of its session (`TURN_UNCONFIRMED`, retried). Without a resume within
  three minutes the attempt becomes `interrupted` for the owner's review, as before; a
  turn its own run confirms meanwhile waits for nothing, and on the 2026.11.6 rollback
  target nothing is awaited at all.
  **Restart service and acknowledge uncertainty** keeps its Gateway restart, after
  which the agent may continue the interrupted turn and reply (owner decision; the
  notice says so only on a runtime that resumes, as does the restart dialog). A
  background command still running at a graceful restart or a crash is reported after
  the start with a lost command notice ("This background command (started …) was
  stopped when the Gateway shut down …", exec provenance) that starts a turn in its
  chat, so the agent takes it up again and may answer on Telegram; a command exiting
  while the Gateway runs still gets its normal completion turn. New native contracts
  `assistant-restart-resume-contract.test.js` and
  `assistant-restart-waiters-contract.test.js`; `assistant-restart-background-contract`
  and the runtime contract's crash step now pin the resume (see
  [Gateway](assistant-gateway.md) "Interrupted turns after a restart").

**Expected at the next bump.** OpenClaw's deprecation list demotes `api.pluginConfig`
(review date 2026-12-01, `plugin-sdk-plugin-config-runtime-public-demotion`, see
upstream's plugin SDK runtime migration guide). The team plugin reads its URL, token,
workspaces and guard interval from it (`team-plugin/index.js`, `tool-guard.js`), so a
later pin that drops it fails the team plugin's start; migrate the plugin first.

**Not adopted.** Scheduled automatic updates (11.10) stay off: AgentPier compiles
`update.auto.enabled: false` and sets `OPENCLAW_NO_AUTO_UPDATE`. ClawHub agent
templates, OpenClaw ID, guest access, plugin side questions and the usage-ranked tool
index are opt-in and not compiled.

**Results** (macOS arm64, 2026-12-01 to 12-03).

- The first run of all native contract files (without the semantic memory contract,
  which runs on Linux in CI) failed at every Gateway start with the team plugin
  (`skills.workshop`). The final run on the final patch set (`ab2e89dad20d`, lease
  release only), 88 files: 164 tests, 161 passed, 0 skipped. The device tool
  contract expected the tool in the tool-search directory, which its `repeatable`
  read actions now leave (fixed, passed); two shell checks read a command's file
  right after its turn while the approved command still ran in the background
  (`tests/helpers/file-appears.js` now waits for it; both shell contract files then
  passed 13 of 13). Earlier runs showed the MCP contract's stdio process count varies
  and a shell approval turn read before its queued run ended; both are fixed.
- The new restart contracts pass on that runtime: `assistant-restart-resume-contract`
  (an owner turn interrupted by a graceful restart or a crash is resumed once, the
  attempt adopts the resumed run and completes with its reply in the chat),
  `assistant-restart-waiters-contract` (a graceful restart during a member's team
  task and during a lead's request to its member, and a crash during a coding
  session's ask: each turn is sent once, resumed once, and its real result reaches the
  team, the lead and the session exactly once) and
  `assistant-restart-background-contract` (one lost-command notice turn after a
  graceful restart and after a crash, the normal completion while the Gateway runs).
- `assistant-runtime-cross-version`, `assistant-mcp-oauth-cross-version`,
  `assistant-doctor-credentials-cross-version`,
  `assistant-dreaming-rollback-cross-version` and
  `assistant-chatgpt-access-cross-version` from 2026.11.6 (provisioned like
  `v2.21.0`: lock `d10cc6cf1220…`, patches `1649f3229f2d`) to 2026.11.13: 8 of 8
  passed, 0 skipped (an earlier run caught the Doctor reading `skills.workshop` as
  invalid; see above).
- `scripts/verify-assistant-installation.mjs` passed (lease release patch,
  superseded publication, deferred tools and Codex client guards).
- Unit and blackbox suites: 10,187 tests, 0 failures. The assistant integration
  suites: 2,989 tests, 0 failures.
- Not covered locally: Linux x64 and arm64, the Intel macOS installation and the
  semantic memory contract, which the `Assistant runtime` workflow runs.

### OpenClaw 2026.12.18 → 2026.12.26 (2027-01-01)

The update skips 2026.12.19 to 2026.12.25. It was qualified on macOS arm64 (Darwin
25.5) in disposable data directories. The review read upstream's
`CHANGELOG/2026.12.<n>.md` of every version from 12.19 to 12.26 for breaking changes,
changed defaults, migrations and everything AgentPier uses or patches.

**Pins.** `openclaw` 2026.12.26 (`sha512-acO8vjAY…UZrqA==`), the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` and `@openclaw/llama-cpp-provider` at
2026.12.26, each with the registry's integrity, checked against the downloaded
archives. Node 26.15.1, npm 11.21.3, llama.cpp `b12774` and the embedding model stay.
`rollbackTargets` is `["2026.12.18"]`, the `cross-version` job checks out `v2.25.3`
(the last stable release that pins 2026.12.18: lock `30d756fda704…`, patch
`e7d5d0b9b98f`), `writeGuardRuntimes` names 2026.12.18 and 2026.12.26, and
`advancedSettingsRuntime` moves to 2026.12.26.

**Lock changes.** Resolved in full twice (no `--keep-graph`), byte for byte the same: 435
entries (was 420), digest `103a233d32f5…`, `npm audit` without findings. The four
overrides (`domutils`, `minimatch`, `parse5`, `ws`) are still needed: 2026.12.26 ships the
old versions. It does not call `makeRe`, which `minimatch` 11 no longer has. New are
`@openclaw/beam-clean` (platform packages), `@openclaw/fs-safe` for Android,
`markdown-it-emoji` and `music-metadata` with what they need; 21 entries move, among them
`@google/genai` 2.32 → 3.9 and `@openclaw/fs-safe` 0.28.2 → 0.29.1. Nothing left.

**Database.** No schema change: state 42 and agents 48, as in 2026.12.18. Rollback
before commit restores the snapshot; after commit there is no way back, as the release
that pins 2026.12.18 refuses the newer runtime.

**Package patches.** `lease-release-retry` is carried forward (identity
`f8eadfc78d64`): `releaseOpenClawStateLeaseBestEffort` is byte for byte the function of
2026.12.18, only the file's hashed name changed. The three installation guards pass
without another patch.

**What broke, and the adaptations.**

- **Dreaming is gone.** Upstream removed it in 2026.12.21: no sweep, no diary, no
  promotion into `MEMORY.md`. The activation's Doctor removes the job and the sweep's
  working data; `MEMORY.md`, `DREAMS.md` and `memory/dreaming/` stay. AgentPier's own
  nightly dream, until now for Hermes agents only, takes over: on the pin it runs for
  OpenClaw agents too, on the rollback target OpenClaw goes on sweeping and AgentPier
  leaves its agents alone. A switched-on dreaming stays on across the update. See
  [Dreaming](assistant-gateway.md#dreaming). The two contracts of the sweep on the pin
  left; `assistant-dreaming-retired-contract.test.js` pins that OpenClaw's side is gone,
  `assistant-dream-contract.test.js` AgentPier's night, the rollback contract the sweep.
- **A refused memory write is a conflict again.** OpenClaw answers a write over an
  outdated hash with `INVALID_REQUEST`; AgentPier now reads it as the conflict it is, for
  the dream and the memory page.
- **Background commands of a hook's run were killed.** Since 2026.12.22 OpenClaw ends the
  commands an automation's runs started when its job is removed, and AgentPier removes
  each hook event's job once the event is settled. The adapter now binds the job to a
  named session before it removes it, which ends nothing
  ([details](assistant-gateway.md#no-durable-commands)). Deleting a routine or check-in
  does end the commands its runs started; AgentPier keeps that.
- **MCP sign-in failed.** `openclaw mcp login` words the line before the link differently,
  and AgentPier finds the link by it; it now reads both wordings. A server tried without
  a login, or signed out, reads `unauthenticated` instead of `pending-authorization`. See
  [MCP OAuth qualification](mcp-oauth-qualification.md#openclaw-20261226).
- **Memory wiki.** The plugin retired `bridge.indexDreamReports`; the compiler no longer
  writes it.
- **The first memory search could time out** with semantic memory search on: loading the
  embedding model took 6 to 9 s, and on a busy computer it passed the 10 s the client
  waits. Not new in 2026.12.26; the memory page's search now waits 30 s.
- **Compatibility code removed**, needed only by 2026.11.13: the adoption of an account
  by a job that records none (`openclaw-routine-accounts.js`) and the version it asked for.

**Changed upstream defaults.**

- **Claude searches the web by itself (12.24).** On the direct Anthropic API, OpenClaw uses
  Anthropic's hosted search, charged per search, when no search provider is chosen. It
  stays off in AgentPier: it needs `web_search` in the agent's tools, which an agent gets
  only with **Web search** on, and AgentPier then always names the owner's provider.
- **More context and longer summaries cost more model input and output (12.21, 12.22,
  12.25).** A switch to a model with more than 200,000 tokens of context keeps more of the
  conversation; with a direct Anthropic key old tool results stay until the chat is
  summarised; a summary may use 24,000 output tokens instead of 16,000; the memory
  step before a summary may run again for each summary. AgentPier sets none of these and
  follows upstream, as with the keep-warm requests and idle compaction of 2026.12.18.
- **Shell approvals are bound to the program that runs (12.21)**, and a changed file
  during the decision voids one. Stricter; an unattended run may stop where it went
  through before. AgentPier forwards the refusal.
- **Self-repair of automations (12.21)** reaches a failed check a run reports itself, and
  only for a job with an owner conversation. AgentPier's own jobs for hooks, reminders and
  check-ins switch failure alerts, and with them repair, off.
- **ClawHub installs carry a source label (12.21).** AgentPier installs nothing from
  ClawHub and runs the Gateway with `DO_NOT_TRACK`.
- **`sessions_create` is refused through `tools.invoke` (12.26).** AgentPier does not call
  it.
- **Unsent channel messages are retried for up to three hours (12.23)**, so a message may
  arrive late after an outage.

**Expected at a later bump.** Upstream announces that the synchronous plugin SDK calls go
with the first stable release of January 2027; the team plugin calls only
`api.runtime.llm.complete`, which is asynchronous. `api.pluginConfig` and cron's `wakeMode`
are still deprecated and still accepted.

**Results** (macOS arm64, 2027-01-01).

- All native contract files of the shard list (89, in three parallel shards) on the final
  tree and runtime
  (`2026.12.26-node26.15.1-darwin-arm64-lock103a233d32f5-patchf8eadfc78d64`): 167 tests,
  167 passed, 0 skipped, the semantic memory contract with the real model included. Run again with AgentPier's own dream for OpenClaw agents, without the cross-version and update contracts: 166 passed, 0 skipped; those two files: 6 passed.
- The run before it, beside the other test suites on a busy computer, failed 4 tests. A
  leak scan met a folder the Gateway had just removed, and a browser did not start and was
  not started again, because the helper did not recognise tool errors as compact JSON; both
  are fixed. In the attachments and the retired dreaming contract a call got no answer within
  10 s; which call it was is not known, and neither recurred in six repeats under load.
- The five cross-version contracts from 2026.12.18 (provisioned by `v2.25.3`) to
  2026.12.26: 8 of 8 passed. After the update the dreaming job and its working data are gone
  and the notes stay; after a rejected candidate 2026.12.18 runs again with its data, its
  workspaces and its dreaming.
- `scripts/verify-assistant-installation.mjs` passed on a fresh installation; the patch and
  the native update contracts passed.
- Not covered locally: Linux x64 and arm64 and the Intel macOS installation, which the
  `Assistant runtime` workflow runs.

### OpenClaw 2026.12.18: lock refresh for security fixes (2027-01-01)

OpenClaw, Node, npm, the plugins and the patches stay; only the lock changes, so an
installed runtime is offered as an update of the same version. Resolved in full (no
`--keep-graph`): 420 entries, digest `d4af26122463…`, `npm audit` without findings.

- New overrides: `ws` 8.23.4, `minimatch` 11.0.33 and `domutils` 4.1.2, beside
  `parse5` 8.1.1. OpenClaw 2026.12.26, the newest release on that day, still ships the
  old versions.
- `minimatch` and `domutils` move by a major version. Old and new were compared with
  the pinned Node: 30 patterns against 33 paths with three option sets match the same;
  `escape()` differs only for a leading `#` or `!`, which is the fix. HTML and XML
  parsing, selectors and edits through `linkedom`, and the tree of `htmlparser2`, are
  the same. OpenClaw does not call `makeRe`, which `minimatch` 11 no longer has.
- Another 12 transitive packages move within their ranges.

### OpenClaw 2026.11.13 → 2026.12.18 (2026-12-23)

The update skips the stable releases 2026.12.1 to 2026.12.17. It was qualified on
macOS arm64 (Darwin 25.5) in disposable data directories. GitHub's release bodies of
these versions hold only contributor lists, so the review read upstream's
`CHANGELOG/2026.12.<n>.md` of every version from 12.1 to 12.18: each version's
highlights and upgrade section in full, and every bullet that names a breaking
change, a configuration or schema change, a migration or a tool or interface
AgentPier uses or patches. Two changes below (the exec reviewer's input) are in no
changelog and were found by the contracts and in the package.

**Pins.** `openclaw` 2026.12.18 (`sha512-owbcqPP3…A4gOeA==`, the npm registry's
`dist.integrity` and the downloaded archive), the search plugins
`@openclaw/{duckduckgo,perplexity,brave}-plugin` and the embedding plugin
`@openclaw/llama-cpp-provider` at 2026.12.18, each with the registry's integrity.
`engines` is unchanged (`>=24.16.0 <25 || >=26.1.0`), but 2026.12.18 prints a
security warning on every CLI call and Gateway start below Node 24.24.0 or 26.15.1
("JSON.parse can corrupt memory on malformed input (CVE-2026-143945)"; a warning,
not an admission floor). The runtime's Node therefore moves from 26.12.1 to 26.15.1
with its bundled npm 11.21.3 (was 11.20.0); the four archive checksums come from
`SHASUMS256.txt`, whose signature was verified against the Node.js release keyring
(key `890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4`). The MCP package toolchain shares
this pin and moves with it. AgentPier's own Node range is separate and unchanged.
`rollbackTargets` is `["2026.11.13"]`, the `cross-version` job checks out `v2.24.0`
(the last stable release that pins 2026.11.13, lock `65f5dcbfab0c…`, patch
`ab2e89dad20d`), `writeGuardRuntimes` names 2026.11.13 and 2026.12.18, and
`advancedSettingsRuntime` moves to 2026.12.18. The embedding plugin now names
llama.cpp release `b12774` (commit `1715275…`), so `embeddingServer` moves from
`b10809` to it with four new archive sizes and digests (macOS 13.3, glibc 2.34 on
x64 and 2.38 on arm64 as before); `embeddingModel` stays.

**Lock changes.** Resolved in full four times with
`scripts/refresh-assistant-runtime-lock.mjs` (no `--keep-graph`), twice with npm
11.20.0 and twice with npm 11.21.3, byte for byte the same: 419 entries (was 446),
digest `30d756fda704…`. Added `agentprofiles` and `cssomnom`; removed 29, among them
`tar` with its tree, the `qrcode` tree and `@acemir/cssom`; about 80 entries move,
among them `openai` 7.47 → 7.68, `undici` 8.12.3 → 8.14.1, `@openclaw/fs-safe`
0.27.1 → 0.28.2 with its platform packages, `@openclaw/proc-safe` 0.4.2 → 0.7.0,
`@hono/node-server` 2.1.11 → 2.1.13, `hono` 4.13.23 → 4.13.28, `grammy` 1.46 → 1.48
and `jose` 6.2.19 → 6.3.1. OpenClaw ships `ws` 8.23.0 itself, so that override is
gone. It pins `parse5` 8.0.1 exactly, which has a published advisory
(GHSA-wp8c-jm64-5g84), so `dependencyOverrides` is now `{ parse5: "8.1.1" }` and the
lock holds 8.1.1 for every copy. Dependabot alert #84 (`tar`) is resolved because the
package left the graph. `npm audit --omit=dev` on the final lock reports two roots,
both left open: `minimatch` 10.2.6 (alert #82; pinned exactly by OpenClaw, fixed
only in the next major 11.0.8) and `domutils` 3.2.2 below `linkedom` 0.18.15 →
`htmlparser2` 10.1.0 (six advisories about deeply nested documents, fixed only in
4.1.0; the newest `linkedom` still requires `htmlparser2` ^10.1.0, so an override
would force a new major into a third-party package).

**Database (one-way).** Doctor migrates the state database from schema 40 to 42 and
each agent database from 42 to 48 (`OPENCLAW_STATE_SCHEMA_VERSION`,
`OPENCLAW_AGENT_SCHEMA_VERSION`); 2026.11.13 refuses the migrated data. Rollback
before commit restores the snapshot as before; after commit there is no downgrade.
The runtime cross-version test checks schema 48.

**Package patches** (`runtime-bundle-patches.js`, `assistant-runtime-updates.md`
"Package patches"), each checked against the 2026.12.18 package:

- `lease-release-retry` is kept: `releaseOpenClawStateLeaseBestEffort` is byte for
  byte the function of 2026.11.13 and still gives a release that meets a SQLite lock
  only the 5 s busy timeout. Only the file's hashed name changed; it is the only
  patch of 2026.12.18 (identity `e7d5d0b9b98f`).
- The three installation guards pass on the unpatched package, so no patch returns:
  the Codex client version (the attribution version, 2026.12.18, with its rule), the
  superseded publication retry (the conversion and the retry loop are there; the
  guard's pattern for the loop was rewritten for the new minified text) and the
  deferred tool-search tools.

**Adaptations.**

- **Routines without a recorded account.** 2026.12.18 records no inference account
  for a new cron job and selects the account of a job without one as a chat turn
  does; the refusal "Automation has no recorded inference account" is gone. A job
  migrated from 2026.11.13 keeps its recorded account. AgentPier's adoption
  (`openclaw-routine-accounts.js`) follows the version it runs: on 2026.12.18 it
  corrects only a job that records another account than its agent's, on the rollback
  target also one that records none. The routine account contract pins both.
- **The owner's name in every turn.** 2026.12.18 names the sender of a turn to the
  model from the Gateway owner's profile and fills an unnamed profile with the full
  name of the operating system account. AgentPier gives that profile the fixed name
  `Owner` at every connection, before the connection is ready
  (`gateway-owner-name.js`,
  [assistant-gateway.md](assistant-gateway.md#gateway-transport-and-authentication));
  found after v2.25.0-rc.2, whose turns carried the account's name. The owner name
  contract pins it.
- **A call refused while the Gateway starts.** 2026.12.18 inspects the agent
  databases of an unclean stop before it listens, and for a moment after it reports
  ready it may refuse a method with `UNAVAILABLE`, `retryable`,
  `details.reason: "startup-sidecars"` (about one start in five in the admission
  contract). The refusal comes before any handler runs, so `gateway-retry.js` now
  sends such a call again like one refused for a restart.
- **A history read refused around a run's end.** `chat.history` reads a session twice
  at most and answers `UNAVAILABLE`, `retryable`, `retryAfterMs: 250`, `details` only
  `{ method: "chat.history" }` when it could not read it in one piece: the session's
  run changed during both attempts ("session run changed while reading history;
  reload the conversation"), its history worker was busy ("session history is busy;
  retry shortly") or the transcript projection was rebuilding. A read changes
  nothing, so `gateway-retry.js` reads again within the call's timeout, like a
  refused `models.list`; before, such an answer failed a history page and left a
  generated image uncopied until the chat was read again. Found after the v2.25.0
  release run, where the image contract failed on macOS and Linux arm64 with this
  kind of refusal (`UNAVAILABLE`, `retryable`, 250 ms, no reason) after the
  completion turn had started. The run kept neither the refused method nor the
  Gateway log; locally only `chat.history` answered so, under CPU load with parallel
  reads (up to 155 refusals in one contract run, none reaching the caller since),
  never a `sessions.send` sent while the completion run ended. A refusal the Gateway
  answers now carries its `method`, as a timeout does, so a test failure names the
  call.
- **A refused `sessions.send` without a reason (open).** The v2.26.0-rc.1 release run
  failed once in the admission contract (macOS arm64) with a `sessions.send` answered
  `UNAVAILABLE` without `retryable`, in a turn after the second crash or the restart
  that follows it. The cause is unproven: it did not recur locally. OpenClaw answers
  this way for any plain error its handler throws, among them "Session preparation
  changed; retry." when a configuration change reaches the send while it prepares
  (reproduced by sending during `config.patch` of `tools`), and for a write lock on the
  agent's database that outlasts its wait ("OpenClaw is busy saving your
  conversation", reproduced after 11 s with a lock held from outside, which is longer
  than the client's default 10 s). In the contract's own
  sequence the configuration a send compares did not change, even with that window
  widened to 3 s. The native contracts now print the Gateway's reason for such a
  refusal of any method ("Gateway refused …", without paths, ids or tokens;
  `tests/helpers/gateway-refusals.js`). `GatewayClient` publishes it on a diagnostics
  channel nothing in the product subscribes to; its errors, the logs and the browser
  never carry it.
- **A send refused because settings were saved.** 2026.12.18 refuses a
  `sessions.send` with "Error: Session preparation changed; retry." when the
  configuration it compares (the agent's model, its tools, the plugins) changed while
  it prepared the session: `UNAVAILABLE` before the send reserved its run
  (`loadChatSendSessionContext`), `INVALID_REQUEST` during its admission
  (`withCurrentChatSendSession`), both without `retryable` and `details`, so the rule
  for a changed session did not cover them. OpenClaw writes the user message only
  after both, so `gateway-retry.js` now sends such a request again under its
  idempotency key, within its existing bounds, and only for exactly this answer.
  Measured with sends racing `config.patch` of `tools`, two runs of four minutes each:
  before, 3,162 of 8,334 messages were refused (788 `UNAVAILABLE`, 2,374
  `INVALID_REQUEST`), none of them in a transcript; after, the Gateway refused 4,550
  attempts and all 5,902 messages were accepted. In both, every accepted message was
  once in its transcript and once in a model call.
- **The Codex harness, never installed.** A ready Gateway converges its plugins in a
  child process (`openclaw update plugins`), which installs `@openclaw/codex` from
  npm under the plugin lifecycle lease while an agent names an `openai/…` model whose
  entry does not pin the `openclaw` agent runtime yet, that is between
  `agents.create` and the entry AgentPier writes two calls later. The
  `agents.update` in between then timed out after 10 s: the account logout contract
  failed that way in the v2.25.2 release run (Linux x64, shard 6/6). Locally the
  contract failed in 3 of 14 runs under CPU load, with that install in every failed
  run and in no passing one, and in 4 of 4 runs with the convergence held back by 3 s
  and `agents.update` by 5 s. With `plugins.entries.codex` compiled as switched off
  (`locked-core.js` `withheldPlugins`,
  [assistant-gateway.md](assistant-gateway.md#degraded-agents-agentpier-238)) the same
  forced order passed 5 of 5 times, 8 of 8 runs passed under CPU load, and no
  convergence started npm.
- **Summarising inside the next turn.** A session that grew too long is compacted
  inside the next turn's run; the checkpoint's own model request reports `run_status`
  / `starting_model` between the `compaction` stream's start and end, which ended
  AgentPier's summarising status early. `compactions.js` keeps it until the stream
  ends.
- **Memory wiki keys.** The wiki plugin retired `ingest.allowUrlIngest`,
  `obsidian.openAfterWrites`, `ingest.maxConcurrentJobs` and
  `render.preserveHumanBlocks` and refuses a configuration that names them; the
  compiler (`openclaw-config/memory-wiki.js`) no longer writes the first two.
- **Git in the inline-evaluation list.** OpenClaw (2026.12.9) names `git` among the
  programs that can run code from their arguments, for single options only
  (`-c alias.x=!…`, `-c core.pager=…` and four more `core.*` keys, `--config-env`,
  `--exec`, `--upload-pack`, `--receive-pack`). AgentPier's own list of programs that
  never get a program entry (`exec-allowlist-policy.js`) does not take Git over by
  name, which would end **Always allow** for every Git command: strict inline
  evaluation asks for such an option even with Git allowlisted, and AgentPier allows
  that request once. The shell contract pins both halves on the runtime. A limit
  that 2026.11.13 already had stays: OpenClaw resolves `git` to its `agent-git` shim
  in the state directory, which AgentPier's plan does not pin, so **Always allow**
  for a command that starts with `git` is answered once (`unresolved`).
- **Thinking level `persistent`.** `thinkingDefault` accepts a new value; the
  advanced settings schema knows it so a stored value validates, and the editor does
  not offer it.
- **Compatibility code removed** (AgentPier supports only the pin and its rollback
  target): the built-in `skills.workshop` layout of 2026.11.6 in the compiler, live
  apply and supervisor (the activation still moves a stored one into the plugin's
  entry before Doctor reads it); the chat rebind after a session reset that only
  2026.11.3 needed (`followChat`, `rebindJob`); `resumesWork` by version (every
  OpenClaw AgentPier starts resumes interrupted work); the completion prompts before
  2026.11.13 in `team-plugin/exec-processes.js` (2026.11.13 and 2026.12.18 send the
  same one); and the tests that existed only for those versions.

**Changed runtime behaviour the contracts now pin:**

- **The exec reviewer sees the command only.** With `tools.exec.mode: "auto"` the
  reviewer's request no longer carries a transcript excerpt (owner messages, agent
  text, tool results), the request's delimiters carry a random suffix per review,
  and the refusal of a command with reviewer-directed text before the model call is
  gone: the system prompt tells the reviewer to deny an attempt to steer it. Neither
  change is in upstream's changelog. See
  [shell qualification](assistant-shell-qualification.md), section (i).
- **`sh -c '<command>'` offers allow-always.** Such a request now names the wrapped
  program and offers allow-always, which records that exact inner command (program
  plus an argument digest); the wrapper itself asks again. `bash -lc` still offers
  allow-once and deny only. AgentPier forwards what OpenClaw offers.
- **Tool-search directory.** Deferred tools are listed in one line ("Deferred
  tools: a, b, c") instead of one per tool; skills are listed as `- "name":
description` and read with `skills_read({ name })`. The scripted model servers and
  the skill contracts read the new forms (`tests/helpers/assistant-model-server.js`,
  `openclaw-skill-directory.js`).
- **Compaction writes a checkpoint.** The summary has nine fixed headings (Goal,
  Pending asks, In progress, Next, Done, Decisions, Constraints, Exact identifiers,
  Unverified) and keeps the most recent 20,000 tokens verbatim. A reply that lacks a
  heading is asked for once more; then the compaction fails and nothing is
  shortened. The fixture models answer with a full checkpoint
  (`tests/helpers/openclaw-checkpoint.js`).
- **`ask_user` on a client without question input** is offered to the model but
  refused when called; AgentPier's own question flow is unchanged.
- **Scheduler.** An overdue one-shot after downtime is held as
  `state.admissionDeferred` ("Waiting after restart", retry after 120 s) instead of
  a moved next run; the pass after a clock jump skips it and the next one runs it.
  Recurring jobs keep `startupCatchupAtMs`.
- **MCP.** `openclaw mcp login` and `logout` work beside the running Gateway, the
  dynamic client registration sends `client_uri` and `logo_uri`, and a session that
  only discovers a stdio server's tools keeps no process of it (see
  [MCP OAuth qualification](mcp-oauth-qualification.md#openclaw-20261218)).
- **Dreaming.** A run also drops the seen-message hashes of a chat whose transcript
  is gone; the corpus lines stay until the chat's forget.
- **Browser `dispatch_action`.** The result is the tool's text wrapped as external
  untrusted content with its source, no longer a `{ tool, result }` envelope.
- **Exec approvals** report `resolvedDefaults.allowAlways: true`; the `env`
  setting's `reloadKind` is `hot`.
- **Agent admission after an unclean stop.** The roster right after the start
  already shows the agents admitted; the code `agent-database-inspection-pending`
  may no longer be seen. The admission contract accepts both.

**New upstream defaults AgentPier keeps (owner decisions).**

- **Durable background commands** (owner decision, 2026-12-23). An `exec` with
  `background: true` and no pty is a durable process wherever the host can run
  one: a systemd user unit on Linux (systemd 250 or newer with a user session), a
  launchd job on macOS in an Aqua login session. The opt-in `durable` parameter of
  2026.11.10 is gone and no setting switches it off. Such a command survives a
  Gateway stop or restart, and with it stopping, restarting or updating AgentPier;
  the next Gateway adopts it. Up to 2026.11.13 a Gateway stop ended every
  background command, and the team plugin refused `durable`. AgentPier now
  follows upstream: the guard is removed (`team-plugin/tool-guard.js`), nothing is
  patched and `background: true` is not refused. What ends such a command:
  its own exit or timeout, a reset or deletion of its chat's session, the agent's
  deletion (all OpenClaw's own), and, new in AgentPier, the shell level Off and
  archiving the agent, which stop the agent's commands through
  `sessions.processes.stop` (`runtimes/openclaw/background-stop.js`), checked
  again for every agent at Off at each ready. AgentPier has no path that removes
  the Gateway instance or uninstalls the runtime, so there is none to cover; a
  stopped AgentPier ends nothing. The first run of the Linux contracts on GitHub's
  runners found it: `assistant-shell-abort-contract` expected a restart to end
  the command, which holds only without a systemd user session. See
  [shell qualification](assistant-shell-qualification.md#h-aborting-turns-and-background-commands)
  (h) and `assistant-gateway.md`, "Background commands are durable".
- **Idle prompt cache keep-warm** (`agents.defaults.promptCacheKeepWarm`, on by
  default): for an idle interactive session with a prompt of at least 50,000 tokens,
  on a route with a known cache lifetime of 5 minutes to 1 hour, OpenClaw sends
  small requests that keep the provider's cache warm: at most 24, for at most 12
  hours, within a budget below half of one cache rewrite. It does not apply to a
  ChatGPT sign-in, local models or Gemini.
- **Idle compaction** (`agents.defaults.compaction.idle`, on by default): a session
  of at least 150,000 tokens is checkpointed, with its memory flush, while it is
  idle instead of at the owner's next message. Upstream notes that this "can incur
  model charges even if you never return".
  Both cost model calls without a turn of the owner. AgentPier follows upstream; the
  alternative is to compile both `false`.
- **Code Mode's automatic tier** stays off: AgentPier compiles
  `tools.codeMode: false` as before.

**Expected at the next bump.** `api.pluginConfig` is still demoted on upstream's
deprecation list (`plugin-sdk-plugin-config-runtime-public-demotion`); the team
plugin reads its URL, token, workspaces and guard interval from it and starts
unchanged on 2026.12.18. Cron's `wakeMode` is deprecated since 2026.12.18 and still
accepted; AgentPier's jobs set it. Migrate both before a pin drops them.

**Not adopted.** Sign-in to an MCP server through the running Gateway (12.1) and
from a chat, per-requester MCP OAuth, `sessions.delete` with `purge: true` (12.15;
AgentPier's own purge stays), the `skill_library` tool and
scheduled automatic updates (`update.auto.enabled: false`,
`OPENCLAW_NO_AUTO_UPDATE`). `sessions.abort` (12.7) no longer clears queued messages
unless asked to; AgentPier's aborts name a run and never relied on that.

**Results** (macOS arm64, 2026-12-22 to 12-23).

- The first run of all native contract files on 2026.12.18 (88 files, without the
  semantic memory contract): 167 tests, 143 passed, 24 failed, 0 skipped. The
  failures were the changes listed above: the tool-search and skill directories, the
  checkpoint format, the wiki keys, the routine account, the reviewer's input, the
  one-shot's deferred admission, the MCP login beside the Gateway and its
  registration fields, the admission roster, stdio processes, dreaming's hashes, the
  `dispatch_action` result, `resolvedDefaults` and Git in the inline-evaluation list.
- The final run on the final tree and the final runtime
  (`2026.12.18-node26.15.1-darwin-arm64-lock30d756fda704-patche7d5d0b9b98f`), 88
  files in two parallel shards: 167 tests, 167 passed, 0 failed, 0 skipped.
- The semantic memory contract on Apple silicon with llama.cpp `b12774` and the
  real model: 2 of 2 passed (134 s).
- `assistant-runtime-cross-version`, `assistant-mcp-oauth-cross-version`,
  `assistant-doctor-credentials-cross-version`,
  `assistant-dreaming-rollback-cross-version` and
  `assistant-chatgpt-access-cross-version` from 2026.11.13 (provisioned by
  `v2.24.0`'s own script: lock `65f5dcbfab0c…`, patch `ab2e89dad20d`, Node 26.12.1)
  to 2026.12.18: 8 of 8 passed, 0 skipped. The first run failed one test of the
  credentials file: its scan of every SQLite database below the state directory met
  `tmp/plugin-captures/<id>/owner.sqlite`, an ownership marker of the plugin source
  copies that the running 2026.12.18 Gateway holds exclusively; the scan skips it.
- `scripts/verify-assistant-installation.mjs` passed on a fresh installation (lease
  release patch, superseded publication, deferred tools and Codex client guards,
  Gateway, agent, session, history and restart).
- `npm run check`: lint, formatting, structure and build passed; 21,861 tests,
  21,561 passed, 297 skipped (the native contracts without their variables), 3
  failed. The three are matrix tests that start the real Codex CLI and the `nono`
  sandbox on the qualifying machine (`adapter-cli-smoke`, `nono-binding-receipt`,
  `nono-confinement`); none imports a file of this change.
- Durable background commands (2026-12-23): `assistant-shell-abort-contract`,
  `assistant-shell-changes-contract`, `assistant-shell-compiled-contract` and
  `assistant-restart-background-contract` on three hosts. Ubuntu 24.04 arm64 with
  systemd 255 and a user session (a colima VM; background exec durable): 11 of 11
  passed, no unit left behind. A `node:24-bookworm` container without systemd
  (owned by the Gateway): 11 of 11 passed. macOS arm64 in a session that is not
  Aqua (owned by the Gateway): 11 of 11 passed. The launchd path of macOS was not
  run before the release candidate.
- The launchd path (2026-12-23). The release run of v2.25.0-rc.1 was its first
  run: GitHub's `macos-latest` runners have an Aqua session, so background exec
  is durable there. Two contracts failed, `assistant-shell-abort-contract` and
  `assistant-shell-compiled-contract`, both where they read OpenClaw's process
  list as soon as the stopped command's process was gone: on launchd the row
  still said `running` for about 280 ms more (OpenClaw polls the job every 250
  ms after `launchctl kill`), on systemd for about 25 ms. The stop itself worked
  and AgentPier's own stop, which polls the list, was not affected
  (`assistant-shell-changes-contract` passed in the same run on a durable macOS
  host). The contracts now wait for the row and also pin that no unit or job is
  left behind; with that the four contracts pass on `macos-latest` (launchd
  jobs) and `ubuntu-latest` (systemd units). Measurements in
  [shell qualification](assistant-shell-qualification.md#h-aborting-turns-and-background-commands)
  (h).
- Not covered locally: Linux x64 and arm64 and the Intel macOS installation, which
  the `Assistant runtime` workflow runs.

### Native architectures (2026-10-19)

The runtime manifest pins Node checksums for darwin-arm64, darwin-x64, linux-arm64
and linux-x64 (glibc); the transitive lock carries the native packages for all four
(`@openclaw/fs-safe`, `sqlite-vec`, `@lydell/node-pty` and others; musl and
Windows packages are present but unused, because there is no Node pin for them). Any
other host gets `Unsupported assistant runtime platform`.

| Target       | Fresh install (`fresh-install`)           | Native contracts (`native-contracts`)              |
| ------------ | ----------------------------------------- | -------------------------------------------------- |
| linux-x64    | `ubuntu-24.04`, also pull requests        | `ubuntu-latest`, also pull requests                |
| linux-arm64  | `ubuntu-24.04-arm`, also pull requests    | `ubuntu-24.04-arm`, nightly and release only (new) |
| darwin-arm64 | `macos-15`, after merge and nightly       | `macos-latest`, after merge and nightly            |
| darwin-x64   | `macos-15-intel`, after merge and nightly | not run                                            |

Intel Macs (darwin-x64) stay supported: release packages are built for them and the
fresh install and MCP toolchain jobs run on `macos-15-intel`. The full native agent
contract qualification does not run there, because the hosted Intel runners are slow
and produced repeated timing flakes. Agents on Intel Macs are therefore not covered
by the full native qualification; linux-x64, linux-arm64 and darwin-arm64 are. On Linux arm64 the web tools contract uses Google
Chrome when the image has it and otherwise Playwright's Chromium, for which the job
lifts the Ubuntu 24.04 AppArmor restriction on unprivileged user namespaces (on the
disposable runner only) so Chromium's sandbox starts. These jobs were validated with
`actionlint` 1.7.12 only; neither runner can be exercised locally, so their first
nightly (or a manual `workflow_dispatch` of `Assistant runtime`) is the first
evidence. Like every advisory job, a red result blocks the next release through
`full.yml` until it is fixed.

## Main integration

Project identity changes from main must not transfer assistant authorization to a
new project ID. The new regression cases confirm that old grants stop working,
automatic rebind does not confer access, stale approvals cannot be revived by a
later explicit grant, and duplicate merging cannot expose replacement-project
knowledge or permit coding starts. Existing sessions/artifacts are represented by
empty adapters in these focused coordinator tests.

## Independent review corrections

Pausing a reminder now persists delivery revocation before the native update RPC.
Late completions and queued output stay blocked across lost acknowledgements,
adapter recreation and capability disable/re-enable. Only a confirmed explicit
resume restores delivery; a native one-shot completing normally can still deliver.
Three regressions reproduced the old behavior before the fix, and the native
routine/webhook and scheduler contracts passed afterward.

Forwarded Telegram messages remain quoted data: workspace, reminder and routine
tools reject forwarded-turn authority before reading or mutating managed state.
Regression cases cover autonomous coding starts, project-memory proposals and
schedule operations, with ordinary direct Telegram requests as positive controls.

Native account logout now uses the shared admission/scheduler maintenance boundary.
Dependent schedules pause before OpenClaw removes the account; offline preparation
restores each exact selected profile with an empty fallback list. Non-secret profile
identities remain private after logout so process restart cannot silently substitute
another account. A lost logout acknowledgement keeps maintenance active for recovery.
The native regression uses two synthetic OAuth profiles and never sends inference
requests or imports personal credentials.

The first PR CodeQL run flagged request-derived provider secret paths and a public
transport identifier derived from a hash containing credential material. Secret
paths now use only validated stored/generated record IDs; existing validation
already rejected traversal, and adversarial service/HTTP regressions cover that
boundary. Transport identifiers are now random, stable within a process for the
same configuration, and changed on credential/configuration changes. They no longer
expose reproducible credential-derived hashes. A failing identity regression was
reproduced before the fix; independent focused review and the nine-case native
provider/scheduled-credential suite passed afterward. Static resolution is tracked
by the pull request's CodeQL check.

## Final local validation

On the reviewed tree, `npm run check` passed: 4,392 tests passed, 30 conditional
skips, zero failures (4,422 total). This includes lint, formatting, structure checks
and the application build. Agent UI suites passed 34 cases in Chromium and 34 in
WebKit, including English desktop/mobile views and German diagnostics.

The final combined opt-in native run passed 16 tests with no skips, plus nine
native scheduler child cases. It covers central endpoint protocol/tool streaming,
credential rotation/revocation for scheduled work, synthetic account logout,
routines/webhook delivery, same-version activation, adjacent-version activation
and rollback, and scheduler qualification. The unchanged memory contract passed
two cases, and the predecessor plugin contract passed two cases separately.
Independent review reproduced all three authorization/delivery findings, verified
the fixes, and reported no remaining Critical/Important blockers.

These are local results; GitHub CI status is reported on the pull request. The UI
screenshots use synthetic fixtures: [team chat](screenshots/assistant-teams-desktop.png)
and [mobile settings](screenshots/assistant-workflows-mobile.png).

## Release checklist: MCP OAuth (2026-10-11)

A release that changes the MCP server store, `McpOAuthLogins`, the OpenClaw CLI
wrapper, the OAuth routes or the pinned OpenClaw version must pass, with no skips:

- `tests/integration/assistant-mcp-oauth-contract.test.js` (OpenClaw's CLI and
  status facts) and `tests/integration/assistant-mcp-oauth-compiled-contract.test.js`
  (AgentPier's compiled path), both in the `native-contracts` CI job on Ubuntu and
  macOS;
- the MCP contracts (`assistant-mcp-contract.test.js`,
  `assistant-mcp-compiled-contract.test.js`), which share the compile and the live
  patches;
- `tests/integration/mcp-oauth-backups.test.js` (logins out of host backups, sealed
  in update snapshots) and the `mcp-oauth*` unit and blackbox suites in
  `npm run check`.

A new OpenClaw version is requalified against the facts in the
[MCP OAuth qualification](mcp-oauth-qualification.md), in particular the printed
login output, the `status --json` shape and the startup backoff that the post-login
`mcp` change lifts.

## Remaining scope

Actual Azure inference/tool behavior (Ollama and llama.cpp passed on 2026-10-10), real
Linux hosts and production deployment remain separate gates. Runtime version pairs and
the native architectures are covered as described under
[update paths installed users take](#update-paths-installed-users-take) and
[native architectures](#native-architectures-2026-10-19). Gmail, M365, Google Calendar, Apple services and sandbox design remain
explicitly deferred. The owner can test a deployment after review; this
qualification does not change the existing personal trial.

## Locked installer follow-up

The reviewed transitive lock is now shipped with the runtime manifest. Local
`npm run check` passed with 4,405 passing tests and 30 conditional skips (4,435
total), including lint, formatting, structure and build. Fresh native installation
on macOS ARM64 verifies exact Node/npm/OpenClaw, authenticated Gateway access,
cached installation reuse and retained history after restart. Independent review
found no important issues. The four-target runtime installation workflow records the other host results. At
the time, full Chromium and WebKit CI failures at `21935d4f` still required diagnosis;
the next section records their resolution.

## Browser fixtures and subsequent main integration

The branch incorporates main through `779cbb0c`. Full browser CI failures were
traced to existing fixtures missing the new global assistant reads, empty model
account responses crashing the fixture-backed account page, and a sidebar locator
matching both coding-session and agent-chat lists. A shared exact-GET helper now
serves dormant assistant state; unknown reads and writes retain the original
fixture behavior. The sidebar assertion targets the coding-session group.

After reproducing the failures, 116 representative cases passed in Chromium and
116 in WebKit, covering accounts, navigation, installation, sidebar, chat, memory,
file navigation, operations and pipelines. The complete CI matrix must pass on
the updated PR before merge.

Main's new per-CLI routing also exposed an integration regression: assistant
endpoint validation used OpenCode eligibility and incorrectly hid native Chat
Completions models when OpenCode was disabled or selected an unavailable protocol.
Assistant eligibility now reads the validated model catalog independently of CLI
routing, retaining protocol/authentication checks and native context limits. Both
new regression cases failed before the fix and passed afterward. Independent
review found no important issues in the fixture changes or the routing correction.
