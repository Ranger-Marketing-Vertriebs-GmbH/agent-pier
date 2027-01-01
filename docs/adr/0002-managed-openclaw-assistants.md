# Managed OpenClaw assistants and visible agent teams

---

Status: agreed; implemented (opt-in, off by default). Service adapters, team spend
budgets and a sandbox are deferred.

Date: 2026-10-08, updated 2026-10-14

---

## Context

AgentPier currently hosts native coding CLI sessions. Its persistent host process,
model connections, projects and pipeline tools also provide a useful home for
personal assistants that remain available between conversations. The intended
workloads include planning software, maintaining project or home-network notes,
monitoring mail, coordinating calendars, remembering tasks, and preparing meal and
shopping plans. Assistants can delegate coding work to AgentPier.

The initial communication channel is Telegram, including voice messages transcribed
with Deepgram. Required service integrations are Gmail, Google Calendar, Microsoft
365 Calendar and native Apple Reminders. The first personal deployment runs on
macOS; AgentPier's macOS/Linux support must remain intact and Apple-specific
features must be represented as platform-dependent capabilities.

A disposable [runtime spike](../research/openclaw-runtime-spike.md) verified basic
OpenClaw process, configuration and conversation control. An interactive mockup
established a more specific UX requirement: agent conversations must be accessible
as directly as coding sessions, including conversations with dynamically created
team members. A management directory alone is insufficient.

This ADR records the subsystem boundaries and product invariants. It is not an
executable implementation plan. Open decision points below remain explicit rather
than becoming accidental defaults during implementation.

## Decision

Use a version-pinned OpenClaw Gateway as a native background process managed by
AgentPier. Present an AgentPier-native UI and control it through the AgentPier
backend. Keep OpenClaw as an external runtime behind an adapter; do not fork it or
embed its dashboard as the main product interface.

The subsystem is opt-in. **Settings > Agents** (now **Agents › Runtime ›
Function**) holds one switch; while it is off the
subsystem is dormant and nothing is created, installed, started or shown. Existing
installations that already used agents migrate to enabled. See the
[operating guide](../assistant-gateway.md#opt-in-switch).

One managed runtime per AgentPier host is the initial topology, serving multiple
assistant definitions and their teams. The initial ownership model is the existing
host/workspace owner, not a new multi-tenant service. Connecting an existing,
independently managed OpenClaw installation is a later extension, not an implicit
migration or takeover.

```mermaid
flowchart LR
  UI[AgentPier browser UI] --> API[AgentPier assistant services]
  API --> Supervisor[Runtime supervisor]
  API <-->|Backend Gateway connection| OC[OpenClaw Gateway]
  Supervisor --> OC
  Connections[Central host-scoped connections] --> API
  Telegram[Telegram] <--> Channels[AgentPier channel workers]
  Channels --> API
  Channels --> STT[Central Deepgram connection]
  OC -.->|deferred| Integrations[Google / M365 / Apple adapters]
  OC --> Coding[AgentPier coding bridge]
  Coding --> Pipelines[Existing project pipelines]
```

### 1. Direct conversations and management

- Add an **Agents** management entry for creating and configuring assistants.
- Put **Agent chats** in the sidebar alongside coding sessions. Selecting an entry
  opens its conversation directly, without going through a directory or overview.
- Show generated team members beneath their assigning agent, with name, task and
  observed status. They must appear whether creation follows a direct user request
  or an agent's permitted autonomous decision.
- Give each member a directly accessible conversation and settings. Expose the
  parent/task relationship in the chat; do not hide delegation behind a generic
  activity indicator.
- Keep per-agent settings reachable from its chat header. Connections, routines,
  knowledge and activity can remain secondary detail views.
- Preserve selected conversation in the URL and retain drafts across navigation.
  Use the same direct navigation principle on mobile.
- Report observed states such as working, waiting, completed, failed and unknown.
  Model configuration is not evidence that an agent is currently running.

![Concept: direct agent chats and nested team members](assets/0002-agent-chats.png)

These images are design studies with synthetic data, not implemented application
screens. Sidebar hierarchy is a projection of runtime relationships, not proof of
filesystem or operating-system isolation.

### 2. Assistant, team member, conversation and run are distinct

The integration maintains stable AgentPier IDs and external-runtime mappings:

| Concept              | Responsibility                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| Assistant definition | Durable name, instructions, model reference, service references, routines and behavior preferences     |
| Team/task identity   | Groups one delegation objective and its members; records creator and authorization provenance          |
| Team member          | A visible participant created for an assignment, with its own conversation and effective configuration |
| Member group         | A lead's named, lasting group of permanent members; a member is in at most one                         |
| Conversation         | Maps a direct chat or channel thread to a runtime session key; owns navigation and delivery routing    |
| Run                  | One execution attempt with a runtime run ID and terminal outcome                                       |
| Coding delegation    | Links a team/task to an existing AgentPier pipeline run or coding session                              |

A runtime subagent session is not necessarily a durable OpenClaw agent definition.
The adapter must discover and correlate the actual runtime objects; do not create a
permanent assistant definition for every transient model turn. Conversely, every
user-relevant delegated participant must receive an AgentPier identity and visible
chat entry. Replayed spawn events must not create duplicate entries.

The [permanent-agent spike](../research/openclaw-permanent-agent-spike.md) verified
model-created persistent conversations through `sessions_spawn` with `visible: true`,
and separately verified durable profiles through the backend `agents.create` API.
Both survived a graceful Gateway restart. A spawn selects an existing profile; a
permanent colleague with a new profile therefore needs an AgentPier provisioning
bridge. Separate Gateway processes also worked, but native spawning did not create
or federate them. Keep that deployment option outside the initial topology.

Use stable parent/creator IDs, task IDs, session keys, run IDs and idempotency keys.
Keep enough durable mapping to reconcile the hierarchy after either process
restarts. Reconcile history and current runs when events are missed; do not assume
an event stream replays every missed frame or that an accepted send is completion.

The same assistant may be available in AgentPier and Telegram. Shared identity and
knowledge do not imply a single shared transcript. Explicitly map channel owner,
chat/thread and assistant conversation so replies and notifications return to the
correct destination. This mapping must be tested before claiming cross-channel
continuity.

### 3. Generated members receive their own configuration

When a member is created, snapshot the selected parent configuration revision and
resolve a concrete effective model selection. Give it a distinct assignment and
record its creator. Preserve the source of each effective value: inherited at
creation, explicitly assigned for the task, or overridden for the member.

The user can inspect and change the member's settings independently. Later parent
edits do not silently rewrite an existing member's settings. Changes during a run
must distinguish saved desired configuration from the currently executing
configuration; applying at a safe turn boundary or through an explicit restart
must be observable.

Model/provider defaults may be copied as references. Service and project access
must be explicitly assigned from available host-scoped connections for the task;
copying model defaults must not silently copy every credential or grant. Central
credentials are not duplicated into browser-visible assistant records.

![Concept: inherited start configuration and independent member settings](assets/0002-team-settings.png)

The team-creation policy is independent from operating-system sandboxing. It must
support a direct user authorization for one assignment and a configurable
per-assistant preference for autonomous team creation. By default, an assistant
must ask before creating a team on its own. The user can enable standing permission
per assistant. An explicit instruction to form a team authorizes creation for that
assignment without another confirmation; it does not change the standing preference.
This default was confirmed by the user on 2026-10-07.

On 2026-10-08 the owner decided that such an instruction may be given in ordinary
words ("stell ein Team zusammen, das …"), not only through `/team` or the composer
checkbox. The model marks the proposal as owner-requested and supplies a verbatim
excerpt of at most 300 characters; AgentPier authorizes that one team only when the
turn context it recorded itself is the owner's own web or Telegram message (a
transcribed owner voice message counts), the turn is not forwarded, and the excerpt
has at least three words, contains "team" and appears in the stored user text of
that same request (whitespace and case normalized). Forwarded, scheduled, internal
and team-member turns can never authorize, one request authorizes at most one team,
and the standing autonomy preference never changes. Known limits: text pasted into
the web composer counts as the owner's own (only Telegram forwards are detected), and
an owner message that mentions a team in another sense can still be quoted. These
are accepted; the team card and the Telegram start notice show the quote that
started the team, and the owner can stop it.

### 4. Lifecycle and delegation behavior

Creation, readiness, execution, completion, stopping, archiving and deletion are
separate operations. Preserve completed or failed conversations for inspection;
completion alone must not make a team member disappear from navigation. Retention
is indefinite until explicit owner action; idle members support reversible archive
and explicit promotion to permanent colleagues without replacing their identity.

Stopping one member and stopping a whole team must be distinguishable. A request
to stop is pending until the runtime confirms a terminal state. The parent sees
individual results/failures and can report a coherent task outcome. A member's
failure must not be presented as success for the whole task.

Teams default to four members (configurable one to eight), with all admitted
members allowed to run concurrently. Shared host capacity defaults to eight and
cannot be lower than the largest allowed team. One active team per parent, one
automatic turn per member, a ten-minute default deadline (one to sixty configurable)
and no nested delegation bound execution. Uncertain work retains its slot until
terminal evidence or explicit recovery. See [team operations](../assistant-gateway.md#visible-teams-operation-and-recovery)
for authorization, promotion, admission and recovery behavior.

Use the existing AgentPier pipeline APIs for the first coding bridge:
`run_start`, `run_get`, `run_cancel` and artifact/result tools. Preserve request IDs
for retries and link back to the owning assistant, conversation and task. Existing
human gates remain human gates. The current MCP surface has no general raw
`session_create`; ad hoc coding-session creation needs a separate supported
interface if later required.

### 5. Configuration and credential ownership

AgentPier owns user-facing assistant definitions, connection references, desired
configuration revisions and runtime lifecycle. OpenClaw owns its internal session,
transcript and runtime state. Do not edit undocumented transcript/state files to
simulate Gateway operations.

AgentPier writes provider and model settings **offline**: after preparing the runtime
configuration and before spawning the Gateway, `assistant-provider-synchronization.js`
rewrites the model entries and provider records in `openclaw.json` for every agent
(it refuses to run while the Gateway is connected). Because the Gateway is stopped,
there is no concurrent writer and no conflict detection is needed; this is the
deliberate mechanism, not a gap. Changing a connection that agents use therefore
restarts the Gateway and requires an explicit restart confirmation. Fields AgentPier
does not own are preserved. Runtime-affecting changes that happen while the Gateway
runs (profiles, tools, schedules) go through the Gateway API instead, with read-back
of the effective state. Surface validation errors, pending application, restart
requirements and version mismatch as distinct conditions.

Keep the Gateway token and provider credentials in the backend. Browsers receive
opaque connection IDs and availability metadata. In the tested runtime, a holder
of the shared Gateway token can request an administrative connection; requesting
read-only scopes is not a substitute for keeping that token private.

ChatGPT/Codex authentication, API-key providers (OpenRouter, Ollama, llama.cpp,
Azure and generic OpenAI-compatible endpoints) are separate adapter capabilities. A provider appearing in the
mockup is not proof of working authentication or tool calls. Preserve existing
AgentPier account isolation; validate login, refresh, model selection and protocol
compatibility instead of copying native CLI credentials indiscriminately.

### 6. Channels, speech, knowledge and services

| Area            | Chosen direction                                                  | Required validation/integration                                                             |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Telegram        | First text and voice channel                                      | Owner pairing, bot/thread routing, replay/deduplication, reconnect and delivery status      |
| Deepgram        | First STT provider, configured centrally in AgentPier             | Shared credential reference, model/language settings, audio limits and error/retry behavior |
| Gmail           | Read/monitor messages and react to relevant events                | OAuth scopes, watch setup/renewal, event reachability and duplicate events                  |
| Google Calendar | Personal calendar integration                                     | Calendar selection, read/write behavior, timezone and conflicts                             |
| M365 Calendar   | Graph-backed or vetted MCP adapter                                | Actual tenant login, consent, refresh, calendar selection and notifications                 |
| Apple Reminders | Native macOS integration, initially evaluating remindctl/EventKit | Permission under the actual background-service identity; synced lists and reminders         |
| Knowledge       | Durable per-assistant/project context with inspectable provenance | Editing, retrieval, deletion and behavior after a model change                              |
| Routines        | Scheduled and event-driven work                                   | Durable schedules, timezone/DST, missed events, retry and delivery semantics                |

Deepgram remains a shared AgentPier setting, not a key entered independently for
every bot. AgentPier owns the Telegram transport and transcribes voice notes with
the central Deepgram connection before the text reaches the Gateway; see
[Telegram text and Deepgram voice](../assistant-gateway.md#telegram-text-and-deepgram-voice).
Sending voice notes does not depend on ChatGPT subscription support for
transcription.

Personal knowledge is conceptually separate from existing repository memory.
Reuse shared project knowledge through explicit integration rather than exposing
all repository memories to every assistant. Never promise that model changes
preserve native model context; preserve the stored knowledge and conversation
records that AgentPier/OpenClaw actually own.

#### Native capability reuse (2026-10-08)

Use OpenClaw's existing capabilities before introducing equivalent AgentPier
infrastructure. Personal knowledge uses the native memory plugin, workspace
files, index and retrieval tools. Reminders and routines use the native
automations scheduler, job persistence and run history. AgentPier provides
configuration, UI projections and adapters for its existing channel and
authorization boundaries. Do not create a second personal-memory database,
embedding pipeline or scheduler merely to expose these features in AgentPier.

Amendment (2026-11-27): the owner's optional semantic memory search follows this
rule. It is OpenClaw's own vector search (`memory.search.provider: "local"`, its
llama.cpp provider plugin and index), not an AgentPier pipeline: AgentPier pins and
installs the plugin, the embedding server and the model, compiles their paths and
runs OpenClaw's own index rebuild while its Gateway is stopped. Keyword search stays
the default, and no remote embedding provider is offered. See
[the gateway guide](../assistant-gateway.md#semantic-memory-search).

An isolated probe of the pinned OpenClaw 2026.9.8 runtime verified native memory
write/search and fresh-conversation recall after restart, plus a persisted
one-shot automation delivered once through an authenticated webhook into the
existing AgentPier Telegram outbox. Telegram HTTP was simulated. See the
[spike log](../research/openclaw-native-memory-automation-spike.md) and the
[managed implementation](../assistant-gateway.md#managed-native-memory-and-reminders-2026-10-08).

AgentPier now enables both through its managed runtime/profile configuration,
preserves source and agent ownership, and surfaces the native status and recovery
controls. Any new infrastructure still requires a demonstrated upstream gap.

### 7. Process management and installation

Launch the Gateway as an owned foreground child with a version-pinned package and
compatible Node runtime. Give it explicit private config, state, workspace and log
paths, a loopback port and an allowlisted environment. Do not install a second
independent daemon or adopt arbitrary processes based on their port alone.

Installation and upgrades for existing installations must provision required
runtime tools. The tested OpenClaw 2026.9.8 and 2026.10.3 packages require
`>=24.16.0 <25 || >=26.1.0`, and 2026.10.7 requires `>=24.22.1 <25 || >=26.12.1`; AgentPier accepted Node 22.13+ when this was decided (today `^24.22.1 || >=26.12.1`), so relying on the
host's existing Node binary is insufficient. Keep AgentPier's existing supported
runtime contract unless a separate decision changes it.

Wait for authenticated readiness, not merely an open TCP port. The Gateway listens on
loopback TCP with TLS and a certificate issued per start and pinned by the client, so
a process that takes the port first cannot receive the token. Use bounded restart
backoff (five attempts, then `RESTART_LIMIT`) and expose failures. Reconcile outstanding runs, children and history after
reconnection. A recorded process identity (pid, start time, executable, entry path) lets the
supervisor reclaim its own orphan after an abrupt AgentPier exit and refuse
everything else; graceful and abrupt cases are tested. Version upgrades need
schema/protocol compatibility checks, backup and a documented recovery path;
rolling back a package alone may not undo state migrations.

The [installation and update lifecycle](../assistant-gateway.md#installation-and-update-lifecycle)
describes the managed lifecycle for version activation, maintenance, consistent
backup and recovery. Runtime upgrades affect all profiles
on one Gateway; separate instances require independent mutable state and lifecycle.
Staging, maintenance, sealed snapshots, validation and rollback are implemented for one
Gateway instance; see [runtime updates](../assistant-runtime-updates.md).

The [status/recovery probe](../research/openclaw-status-recovery-spike.md) verified
reconciliation after a dropped connection and detected an interrupted child after
SIGKILL. Resending that interrupted request could execute it again under the same
runtime run ID. Keep an AgentPier request/action ledger, distinguish wait timeout
from terminal failure, and reconcile external effects before retrying uncertain
work. Native log warnings alone must not determine task status.

The [Gateway design](../assistant-gateway.md) places service operation in
Settings > Agents > Agent service (now Agents › Runtime ›
Agent service) while preserving direct agent chats. It separates
service availability, status reconciliation, run outcome and external delivery.

OpenClaw's logging path must be set explicitly; isolated HOME/TMPDIR does not by
itself isolate every output. Translate stable browser-visible diagnostics through
AgentPier's DE/EN catalogs while retaining native diagnostic evidence separately.

### 8. Native execution first; sandbox design deferred

The initial topology is native execution on the host. The user explicitly deferred
a concrete sandbox design. Keep tool execution behind a replaceable boundary so a
later sandbox or native host bridge can be introduced without redesigning chats,
assistant identities or central connections.

Action approvals, service access and team autonomy are separate decisions. A
restricted tool list or an instruction to ask before sending mail is not a strong
technical boundary if unrestricted host shell execution can bypass it. This ADR
neither selects mandatory confinement nor claims that profile isolation is an OS
sandbox. It does not change [ADR 0001](0001-optional-per-session-nono-sandbox.md).
Agent shell access (AGENTPIER-25) follows this decision: it is off by default, the
owner enables it per agent after a warning, and commands run unconfined as the
owner's user account (see [agent shell access](../assistant-gateway.md#agent-shell-access-2026-10-12)).

## Considered options

- **Own complete assistant runtime:** maximizes control but duplicates channels,
  schedules, memory, tools and agent orchestration before user-facing value.
- **Fork OpenClaw:** adds long-term merge and upgrade work without a demonstrated
  need in the tested Gateway workflows.
- **Embed the OpenClaw dashboard:** reduces UI work but fails the direct-chat and
  unified-settings requirements; runtime details would define AgentPier navigation.
- **Hermes or a smaller framework:** credible alternatives, retained as fallbacks.
  OpenClaw currently has the best demonstrated fit for this scope; the adapter
  boundary limits lock-in without promising trivial runtime replacement.
  [ADR 0006](0006-assistant-runtime-port.md) (proposed, 2026-11-01) turns Hermes into a
  second runtime chosen per agent, behind a runtime port.
- **Mandatory sandbox from the outset:** conflicts with the user's decision to
  defer this topic and would expand the spike into host integration design.

## Consequences

AgentPier gains a second execution subsystem in addition to native coding CLIs.
The UI can share navigation, connections and project links while keeping the
runtime's lifecycle and conversation semantics explicit. A single runtime can
host multiple assistants. A deterministic live contract probe verified profile
creation, hidden/visible delegation, parent relationships and graceful restart
persistence. The product team coordinator has separate native qualification for
authorization, four concurrent profile executions, durable results and active-crash
recovery on macOS arm64. Other hosts still require qualification before release.

There is installation footprint, version/schema churn and operational work beyond
adding a chat page. The pinned spike proves a useful control boundary, not the
entire product. ChatGPT accounts and Telegram/Deepgram have passed a personal trial. The managed
team bridge passed deterministic native and real OpenRouter tool-selection tests.
Apple service permissions and equivalent native qualification on other platforms
remain unverified.

## Open decisions and delivery gates

1. **Team lifecycle (resolved):** four task-bound members by default, all concurrent,
   configurable host capacity, preserved history and explicit promotion/archive.
   Ask-first by default; one-assignment and standing permission are durable grants.
   No nested teams or automatic replacement after uncertain work. The
   [operating guide](../assistant-gateway.md#visible-teams-operation-and-recovery)
   defines current ranges and recovery behavior.
2. **Actions with external effects:** per-service defaults for calendar mutations,
   outgoing messages and mail remain open for their service adapters.
3. **Channel identity (resolved for Telegram):** the paired private chat uses the
   assistant’s shared conversation. Late team notifications retain their original
   channel/chat/user binding in a separate outbox and cannot follow a changed pairing.
4. **Provider authentication (initial path verified):** isolated ChatGPT/Codex login
   and central OpenRouter references work. Central Ollama, llama.cpp, generic and
   Azure OpenAI-compatible endpoint adapters reuse managed connections; native
   contracts verify protocol/authentication behavior against simulated endpoints.
   Ollama and llama.cpp were qualified with small local models on 2026-10-10 (see
   [provider qualification](../assistant-provider-qualification.md)); real Azure
   qualification still needs an endpoint from the owner. Vendor-specific and local-model team quality
   remain separate qualification gates.
5. **Sandbox:** explicitly deferred; not a prerequisite for the initial design.
6. **Team spend budgets (deferred):** team size, concurrency and deadlines bound a
   team, but token or cost budgets do not exist yet. Tracked as AGENTPIER-7.

Delivery and the remaining work are tracked in the AgentPier Plane project.
Service adapters, team spend budgets (AGENTPIER-7) and the sandbox are deferred.

## Workflow extension (2026-10-08)

Project access is an explicit, revisioned per-agent grant. Coding delegation uses
existing AgentPier pipelines and durable MCP start receipts; it introduces no new
executor. Project-memory writes and default coding starts require exact action
approvals. Standing coding permission is separate from memory writes, publishing
and human gates inside pipelines. Generated permanent members start without
project access. In their team turns, team members (temporary or permanent) may
use the workspace bridge only to request and follow coding runs on their
parent's current grant: AgentPier resolves the member from the bridge session,
attributes the action to member, parent and team, always requires an exact owner
approval (the parent's standing permission never applies) and re-checks the
grant and pipeline definition before starting, failing closed with
`GRANT_REVOKED`. Stopping a team withdraws its pending member requests. Pending
or running member requests never hold a team open; the team result lists them
as pending and their outcome follows up in the member's and parent's chats.
Member runs do not trigger the parent's `coding.completed` routines. Temporary
members never receive memory-write, reminder or routine tools.

Native OpenClaw cron executes saved-prompt routines and manual/coding-completed
events with the agent's own chat tools, including writes to its own workspace as a
distinct routine origin (a deliberate widening of the owner-only write rule: the
owner configured the routine as standing work), minus scheduling, team and workspace tools (a scheduled run
is never an owner turn and cannot delegate), and commits their results into the
paired chat's conversation; reminders run without tools. AgentPier stores delivery/event identities and approval
records, not a second clock or knowledge index. Managed updates use a quiescent
boundary, private backup, validation and conservative recovery. The current
iteration excludes Gmail, M365, Google Calendar, Apple services and sandboxing.
See [workflow operation](../assistant-workflows.md), [model connections](../assistant-model-connections.md)
and [runtime updates](../assistant-runtime-updates.md) for concrete behavior and
qualification limits. The subsequent [release qualification](../assistant-release-qualification.md)
records native memory deletion/model switching, scheduler DST/downtime behavior,
the qualified runtime upgrade pair and project identity isolation after merging main.

## Lead requests (2026-10-13)

A lead reaches its own members directly with the team tools `agentpier_team_ask`,
`_delegate`, `_cancel`, `_archive` and `_members`; every lead gets them, members never
do, so there are no chains. Since AGENTPIER-197 members have their own tools to ask
each other, hand permanent colleagues tasks and report to their lead; a member
handling a colleague's request cannot start another, so chains stay one level deep.
By the owner's decision (PR #271) a lead's
questions and tasks run without an approval request as soon as the member is free.
This replaces ask-first for these requests; team creation itself keeps the proposal,
one-assignment and standing-permission rules above.

The member acts with its own capabilities: one with full shell access or bound MCP
servers uses them for a lead's request without asking, while shell set to approval
still asks the owner before each command. Questions never write. A task may write in
the member's own workspace only with the owner's explicit wording in the same turn
(the member's name and an ask or delegate verb, unnegated and unquoted) or an
`@Name` mention the owner sees as a chip (AGENTPIER-68); `MEMORY.md` and `memory/` stay read-only.
Accepted risk: an owner who gives members wide shell or MCP rights lets a lead use
them unattended. The owner-facing record lists every request as "may write" or
"read-only" in the lead's agent settings (Work → Teams, now Team › Teams). See
[lead questions and tasks](../assistant-gateway.md#lead-questions-and-tasks-for-members).

Team usage levels (2026-10-19, AGENTPIER-150): leads used members only when told to,
so each lead now has **Use team** (on request, suggest, autonomous; suggest is the
default for new and existing agents) and a "Your team" section in its instructions.
Under suggest the owner's short yes counts as the owner request when the lead's last
reply offered that member.
Under autonomous a task the lead starts itself in the owner's turn may write in the
member's own workspace and is marked self-initiated, capped per turn and hour.
AGENTPIER-276 made autonomous the default and replaced the caps with one loop guard
per agent (`agent-loop-guard.js`).
Accepted risk: an autonomous lead decides itself when a member's workspace changes;
memory, shell, SSH, project folders, GitHub, grants and new teams keep their rules.

Member groups (2026-10-30, AGENTPIER-283): a lead's permanent members can sit in
named, lasting groups, managed by the lead (`agentpier_team_groups`) and by the
owner (the lead's Team tab). A member is in at most one group; moves are one
transaction and never interrupt a running task. A task to a group fans out into one
ordinary lead task per member, each with its own write rules and limits, and the
lead receives all results in one follow-up once every part ended, also after
failures or deadlines, and summarizes them once. Groups are `member-group` team
records that older releases ignore. See
[groups of permanent members](../assistant-gateway.md#groups-of-permanent-members-2026-10-30-agentpier-283).

Related 2.0 additions follow the same ownership rule (AgentPier compiles, OpenClaw
executes):

- **MCP server bindings.** Central MCP servers are bound per agent and compiled into
  the Gateway configuration; stdio servers need an owner confirmation because they run
  host commands. See [MCP servers for agents](../assistant-gateway.md#mcp-servers-for-agents-2026-10-11).
- **Per-agent skills.** Only skills bundled with OpenClaw are assignable, per agent;
  shell access remains the real gate. See [skills](../assistant-gateway.md#skills).
- **Advanced settings.** A short allow list of OpenClaw settings outside security,
  access and management, applied only to the runtime version it was qualified
  against. See [agents](../agents.md#turn-agents-on).

## OpenClaw coupling and version requalification

AgentPier depends on OpenClaw 2026.12.26 (rollback target 2026.12.18) at these
points. A version bump must re-check each of them. File names are relative to
`server/features/assistants/`; OpenClaw's own modules, among them
`runtime-supervisor.js`, `runtime-manifest.js`, `runtime-install.js`,
`runtime-doctor.js` and the `runtime-lock/` directory, live in the OpenClaw adapter,
`runtimes/openclaw/` ([ADR 0006](0006-assistant-runtime-port.md)).

| Coupling point                                                                                                                                                                                                                                                                   | Where                                                                                                                                                                               | What to re-check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gateway protocol 4                                                                                                                                                                                                                                                               | `runtimes/openclaw/gateway-protocol.js` (`minProtocol`/`maxProtocol`)                                                                                                               | Connect handshake, scopes, events, method names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Config shape `agents.entries` (2026.10.3 refuses `agents.list` and boolean `default` markers; `canonicalAgentRoster()` converts them), `models.providers`                                                                                                                        | `assistant-provider-synchronization.js`, `runtimes/openclaw/runtime-config.js`                                                                                                      | Offline rewrite still applies; Gateway accepts the written shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| TLS listener (`gateway.tls`)                                                                                                                                                                                                                                                     | `runtimes/openclaw/gateway-tls.js`, `runtimes/openclaw/runtime-config.js`                                                                                                           | Certificate and key paths, `autoGenerate: false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Credential and state tables, SQLite stores                                                                                                                                                                                                                                       | `runtime-update-snapshot.js`, `backup-credentials.js`                                                                                                                               | Sealed table list and ledger digests still cover every secret                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Bundled `agentpier-teams` plugin and tool guard                                                                                                                                                                                                                                  | `team-plugin/`, `team-plugin-install.js`                                                                                                                                            | Plugin API, hook order, path-repair behavior of file tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Internal export names used by native contracts                                                                                                                                                                                                                                   | `tests/helpers/openclaw-dist-exports.js`                                                                                                                                            | Symbols still exported; failure names the version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Native cron, memory and webhook shapes                                                                                                                                                                                                                                           | `runtimes/openclaw/openclaw-routines.js`, `native-reminders.js`, `native-routines.js`, `native-memory.js`                                                                           | Response shapes, declaration-key creation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `config.schema` and `config.schema.lookup`                                                                                                                                                                                                                                       | `runtimes/openclaw/openclaw-config/`, native interfaces contract                                                                                                                    | `uiHints`, `reloadKind` values `hot` and `restart`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `config.patch` with `baseHash` and `replacePaths`                                                                                                                                                                                                                                | `runtimes/openclaw/live-patch.js`                                                                                                                                                   | Exact array paths; stale hash still `INVALID_REQUEST` with a changed hash                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Exec approvals (`exec.approval.requested`/`resolved`, `exec.approval.get`/`list`/`resolve`)                                                                                                                                                                                      | `gateway-event-hub.js`, native interfaces contract                                                                                                                                  | Payload fields, `exec-approvals` client cap on AgentPier's own client, every approval client receives the request                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Per-agent `tools.exec` (`mode` `ask`/`full`, `strictInlineEval`, `pathPrepend`) over a global `deny`; `exec`/`process` in the global `tools.allow`                                                                                                                               | `runtimes/openclaw/openclaw-config/shell.js`, `assistant-config.js`, shell contracts                                                                                                | The per-agent mode still replaces the global one; an agent without shell must still omit both tools; `reloadKind: "hot"` for all of them under the team `plugins.allow`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Global `tools.toolSearch: { mode: "directory" }` and `tools.codeMode: false`; no `agents.entries.<id>.tools.codeMode` or `models.<ref>.codeMode` survives a start; the team plugin marks `agentpier_team_report` `catalogMode: "direct-only"`                                    | `runtimes/openclaw/runtime-config.js`, `team-plugin/member-tools.js`, `openclaw-code-mode-config.test.js`, browser snapshot contract                                                | An absent `codeMode` still means `"auto"` (catalog-preferred models such as ChatGPT's engage it); agent and model settings still outrank the global one; a Code Mode cell still returns only a tool's `details`, so the model would lose text results such as a browser snapshot; tool search is still experimental: an absent `toolSearch` still means `"tools"` mode, directory mode still runs a deferred tool called by its exact name through the same hooks, `dispatch_action` still returns the tool's text, and whether a config route now marks core tools (`web_search`, `web_fetch`) or `browser` direct-only |
| Exec environment: `$SHELL` wrapper for `HOME`, `pathPrepend` for `PATH`                                                                                                                                                                                                          | `exec-shell.js`, `runtime-supervisor.js`, shell environment and compiled contracts                                                                                                  | Exec still runs `$SHELL`, its login probe still ignores a shell outside `/etc/shells`, still no exec `env` setting, per-call `HOME` still refused, no `OPENCLAW_GATEWAY_TOKEN` in children                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `exec.approvals.get`/`set` and allowlist entries (`pattern`, `argPattern`, `source: "allow-always"`, `=node-command:` companion), `approval.history`                                                                                                                             | `exec-allowlist.js`, `exec-decisions.js`, `exec-approvals.js`, shell contracts                                                                                                      | Stale base hash still `INVALID_REQUEST` "changed since last load"; an entry without `argPattern` still allows any arguments; history statuses `allowed`/`denied`/`cancelled`/`expired`; restart still cancels pending requests                                                                                                                                                                                                                                                                                                                                                                                           |
| Allow-always withheld for owner-writable programs; OpenClaw's interpreter, wrapper and package-manager lists                                                                                                                                                                     | `runtimes/openclaw/exec-allowlist-policy.js`, shell contract (lists read from the dist)                                                                                             | Lists still found under the same names; AgentPier's never-always list still a superset; redirections with owner-writable programs still denied                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `channels.pairing.list`/`approve`/`dismiss`                                                                                                                                                                                                                                      | native interfaces contract                                                                                                                                                          | Required scopes and response shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `web.login.start`/`wait`                                                                                                                                                                                                                                                         | native interfaces contract                                                                                                                                                          | Still excluded from discovery; channel-plugin gating                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Hello `features.methods`/`features.events` and operator scopes                                                                                                                                                                                                                   | `runtimes/openclaw/gateway-client.js`, `runtimes/openclaw/gateway-protocol.js`                                                                                                      | Field path, event list, scopes and caps in the handshake                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Advanced settings allow list (`advancedSettings`, `advancedSettingsRuntime`)                                                                                                                                                                                                     | `runtimes/openclaw/openclaw-config/advanced-settings.js`, native interfaces contract                                                                                                | Every allowed path still exists with the same type, enum, range and `reloadKind`, carries no `sensitive` hint, and OpenClaw still writes none of them itself; then re-pin `advancedSettingsRuntime`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Locked configuration paths                                                                                                                                                                                                                                                       | `runtimes/openclaw/openclaw-config/locked-core.js`                                                                                                                                  | Every path still exists and still carries the same safety meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Retired heartbeat monitor (`agents.defaults.heartbeat`, `agents.entries.<id>.heartbeat`; 2026.11.6 refuses to start while either is set)                                                                                                                                         | `runtimes/openclaw/runtime-config.js`                                                                                                                                               | The compiler still removes both from a stored configuration and the Gateway starts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Skill Workshop plugin (since 2026.11.13: `plugins.entries.skill-workshop.config.autonomous.mode`, `skill-workshop` in `plugins.allow`, `meta.migrations.skillWorkshopPlugin`/`skillLibraryToolSplit`; `skills.workshop` refused)                                                 | `runtimes/openclaw/openclaw-config/skill-learning.js`, `runtimes/openclaw/runtime-config.js`, skill learning contract                                                               | The compiler writes the plugin layout, the Gateway starts, and a learning agent still holds only `skill_workshop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Restart resume (`resumeMarkedSessions`) and the other package patches                                                                                                                                                                                                            | `runtimes/openclaw/runtime-bundle-patches.js`                                                                                                                                       | Each patch still applies to the new package or upstream fixed it; the patch contract and `verify-assistant-installation.mjs` guards pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Web search plugins (DuckDuckGo, Perplexity, Brave)                                                                                                                                                                                                                               | `runtime-manifest.js` `searchPlugins`, web tools contract                                                                                                                           | Pins match OpenClaw; provider accepted once loaded; `webSearch.apiKey` path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `openclaw mcp login` prompt line before the sign-in link                                                                                                                                                                                                                         | `runtimes/openclaw/openclaw-mcp-cli.js` (`loginPrompt`), MCP OAuth contract                                                                                                         | The line still matches; upstream rewords it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cron.remove` ends the background commands of an `isolated` or `current` job, not of a `session:` one                                                                                                                                                                            | `runtimes/openclaw/openclaw-routines.js` (`keepCommands`), hook contract                                                                                                            | A hook run's command still outlives its removed job                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `tools.web.search.provider`, `tools.web.fetch.ssrfPolicy`                                                                                                                                                                                                                        | `runtimes/openclaw/openclaw-config/web-tools.js`, compiled web tools contract                                                                                                       | Provider accepted only with its plugin loaded; `dangerouslyAllowPrivateNetwork: false` still refuses loopback                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `browser.*` (implicit `user`/`chrome` profiles, `allowSystemProfileImport`, `headless`, `executablePath`, no `ssrfPolicy`)                                                                                                                                                       | `runtimes/openclaw/openclaw-config/web-tools.js`, `browser-detection.js`, compiled web tools contract                                                                               | Implicit profiles still overridable to `driver: "openclaw"`; import still refusable; explicit `ssrfPolicy` still switches to strict mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Search plugin keys (`plugins.allow`, `plugins.load.paths`, `plugins.entries.<id>.config.webSearch.apiKey`) under the team allow list                                                                                                                                             | `runtimes/openclaw/openclaw-config/web-tools.js`, compiled web tools contract                                                                                                       | Plugin active next to `agentpier-teams`, `memory-core` and `browser`; key stays redacted and only in the plugin entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Restart rule for global web-tools sections                                                                                                                                                                                                                                       | `web-tools-changes.js`, `assistant-provider-synchronization.js` `restartGateway`                                                                                                    | Under a restrictive `plugins.allow`, enabling the browser or a search plugin live still needs a Gateway restart                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mcp`, `secrets` and `env` locked against overrides; compiler owns `mcp`                                                                                                                                                                                                         | `runtimes/openclaw/openclaw-config/locked-core.js`, `runtimes/openclaw/runtime-config.js`                                                                                           | Paths unchanged; the compiler removes any `mcp` block it did not write                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mcp.servers.<name>` shapes: HTTP `{ url, transport: "streamable-http" \| "sse", headers }`, stdio `{ command, args, env, cwd? }`                                                                                                                                                | `runtimes/openclaw/openclaw-config/mcp-servers.js`, both MCP contracts                                                                                                              | Field names; SSE still the default without `transport`; absolute `command`; `env` and `cwd` still reach the process                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| MCP tool naming `<name>__<tool>`                                                                                                                                                                                                                                                 | `mcp-servers/command-resolution.js` (name rule), `runtimes/openclaw/openclaw-config/mcp-servers.js`                                                                                 | Names of 1–30 `[A-Za-z0-9_-]` starting with a letter still pass unchanged as the prefix (sanitisation, `mcp-` prefix, 30-character truncation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Global `bundle-mcp` grant plus per-agent `<name>__*`                                                                                                                                                                                                                             | `runtimes/openclaw/openclaw-config/mcp-servers.js`, `native-capabilities.js`, both MCP contracts                                                                                    | Both levels still required; `bundle-mcp` still not a plugin id for `plugins.allow`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| MCP hot reload and removal form                                                                                                                                                                                                                                                  | `mcp-changes.js`, compiled MCP contract                                                                                                                                             | `reloadKind: "hot"` for `mcp` and `tools.allow` under the team `plugins.allow`; removal still a `null` merge with `mcp.servers.<name>.args` in `replacePaths`; one stdio process per session of every agent                                                                                                                                                                                                                                                                                                                                                                                                              |
| Per-agent skills `agents.entries.<id>.skills` over `agents.defaults.skills: []`; `skills.status { agentId }` fields (`source`, `eligible`, `missing`, `blockedByAgentFilter`); requirement checks on the Gateway `PATH`                                                          | `runtimes/openclaw/openclaw-skills.js`, `agent-skills.js`, `runtimes/openclaw/openclaw-config/agent-entry.js`, `runtimes/openclaw/runtime-config.js` `gatewayPath`, skills contract | The list is still final and `[]` still means none; `reloadKind: "hot"`; shrinking still needs `replacePaths`; a workspace skill still wins over a bundled one by name; status still carries host paths that AgentPier strips; the bundled set may change; tools granted implicitly with `read` (`skills_read` since 2026.10.3)                                                                                                                                                                                                                                                                                           |
| Backup sealing of `headers` and `env`                                                                                                                                                                                                                                            | `backup-credentials.js`, `assistant-runtime-snapshot.test.js`                                                                                                                       | Every credential-bearing member of `openclaw.json` (including new MCP fields such as `auth`/`oauth`) is in `secretMembers`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `openclaw mcp` CLI failure output: the `[openclaw] Reason:` line, printed only with `OPENCLAW_DEBUG` since 2026.10.3                                                                                                                                                             | `runtimes/openclaw/openclaw-mcp-cli.js`, MCP OAuth contract                                                                                                                         | Failure reasons and lease conflicts are still classified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| State and agent database schema versions (`createNewerSqliteSchemaVersionError`)                                                                                                                                                                                                 | [release qualification](../assistant-release-qualification.md)                                                                                                                      | Whether the update migrates a database the rollback targets refuse, which makes it irreversible after commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Exec completion run: runs in the chat's own session without an attempt under a run id of its own; 2026.10.7 event turn (transcript entry with provenance `internal_system`/`exec` directly before the run's first record); heartbeat run (`isHeartbeat`) on the rollback targets | `owner-runs.js`, `completion-runs.js`, `team-plugin/exec-processes.js`, owner run contract                                                                                          | Still the chat's own session (so it works as a run of the owner's chat, AGENTPIER-276); heartbeat mark and the positional link Telegram follow-ups read                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Database migration through `openclaw doctor --fix --non-interactive` (2026.10.7 refuses agent databases below schema 25 until Doctor migrates them) and the files Doctor leaves (`*.pre-startup-migration-*.bak`, `state.update-captures/`)                                      | `runtime-doctor.js`, `runtime-updates.js`, cross-version tests                                                                                                                      | Whether a plain start still refuses unmigrated data, Doctor's flags and leftovers, `OPENCLAW_SERVICE_REPAIR_POLICY`, whether Doctor still copies plain provider keys into its auth profile store (AgentPier withholds them during the run)                                                                                                                                                                                                                                                                                                                                                                               |

Requalification checklist for a version bump:

1. Update the manifest (`server/features/assistants/runtimes/openclaw/runtime-manifest.js`)
   and refresh the runtime lock (`runtimes/openclaw/runtime-lock/`) with
   `scripts/refresh-assistant-runtime-lock.mjs` (one reviewed change).
2. Set the plugin compatibility list (`rollbackTargets`) to the previous pin alone:
   AgentPier supports only the version it pins and rolls back only to the one before
   it. Keep the `cross-version` job's release-tag matrix in `assistant-runtime.yml` in
   step with the list, and remove compatibility code, tests and documentation that
   exist only for versions that leave it. Set `writeGuardRuntimes` to the new version
   and its rollback target once the native write and team plugin contracts pass on
   it; unit guards fail while either gate lags the pin. Review the advanced
   settings allow list against the new `config.schema` and re-pin
   `advancedSettingsRuntime`; until then a unit test fails and stored owner overrides
   stay inactive on the new runtime.
3. Run `npm run check` and the full native contracts (the `native-contracts` CI job
   or locally with the `AGENTPIER_ASSISTANT_*` variables), including the native
   interfaces contract (`AGENTPIER_NATIVE_INTERFACES_CONTRACT_RUNTIME`) and both web
   tools contracts (`AGENTPIER_WEB_TOOLS_CONTRACT_RUNTIME` with
   `AGENTPIER_ASSISTANT_CONTRACT_DIR`, and a Chromium-based browser) and both MCP
   contracts (`AGENTPIER_MCP_CONTRACT_RUNTIME`), the four shell contracts
   (`AGENTPIER_SHELL_CONTRACT_RUNTIME`) and the two recorded end-to-end runs
   (`AGENTPIER_E2E_CONTRACT_RUNTIME`). Bump the search plugin pins in the
   manifest together with OpenClaw.
4. Run the manual live-provider and cross-version tests with disposable state
   (`assistant-runtime-cross-version` and `assistant-mcp-oauth-cross-version`, with
   `AGENTPIER_ASSISTANT_PREVIOUS_RUNTIME` and `AGENTPIER_ASSISTANT_UPDATE_RUNTIME`)
   from the rollback target.
5. Run `scripts/verify-assistant-runtime.mjs` and `scripts/verify-assistant-teams.mjs`
   against new data directories.
6. Review the upstream changelog for protocol, config-schema and table changes, and
   update this table and [release qualification](../assistant-release-qualification.md).

## References

- [Pinned runtime spike evidence](../research/openclaw-runtime-spike.md)
- [Permanent agents and parallel Gateways](../research/openclaw-permanent-agent-spike.md)
- [Status diagnostics and recovery](../research/openclaw-status-recovery-spike.md)
- [Managed Gateway design](../assistant-gateway.md)
- [OpenClaw embedding](https://docs.openclaw.ai/gateway/embedding)
- [Gateway integrations](https://docs.openclaw.ai/gateway/external-apps)
- [Deepgram provider](https://docs.openclaw.ai/providers/deepgram)
- [remindctl](https://github.com/openclaw/remindctl)
- [AgentPier architecture](../architecture.md)

The repository record contains synthetic screenshots and public technical sources.
Private interactive artifacts and execution planning are linked from the private
Plane work items rather than publishing host URLs or account details here.
