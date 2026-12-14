# AgentPier mods: design

Status: draft for owner approval. Working document, to be deleted before the last
pull request of this work (see AGENTS.md).

## Intent

The owner wants to tell a session in plain words "build a mod for AgentPier that does
X" and have that session write the mod, hang it into the running AgentPier and use it
afterwards. Two cases drive the design:

1. **A missing function.** Example: reminders. A session sets a reminder; when it is
   due, the mod wakes a session with a prompt or sends the owner a notification. This
   must work while no session is active.
2. **Changing what exists.** Example: "I do not like the look of the chat input, make a
   mod that changes it." Mods are meant like game mods: they may replace assets,
   override parts of the UI and change behaviour, not only add things beside the
   product.

A mod applies to all CLIs or only to named ones (for example a tool only in Codex
sessions, a composer change only for Claude sessions).

## Direction (owner, at approval)

- The long-term aim is complete modifiability: over time every part of AgentPier can be
  extended or replaced by a mod. The stages below are the start, not the limit.
- Mods are also a delivery path for the owner: small additions and fixes can ship as a
  mod instead of a new AgentPier release.
- A curated mod shop or page may follow later. It is not part of this work, but nothing
  here may block it: a mod stays a self-contained folder with a manifest that carries
  id, version, author and API version, and can be installed from a folder or archive.

## Goals

- A session of any supported CLI can scaffold, check, install, reload and debug a mod
  through AgentPier tools, with the mod API documentation available through a tool.
- Mods add tools for sessions, background behaviour, HTTP routes, live topics, pages,
  panels, sidebar entries, search entries and commands.
- Mods replace or wrap registered UI parts, theme tokens, icons and UI texts.
- Mods observe and intercept named server events.
- The owner approves each mod once, sees what it may do, and can disable it at any time.
- A broken mod never takes AgentPier down: there is a start without mods, and a failing
  override falls back to the original.

## Non-goals

- No marketplace, no sharing flow, no signing. A mod is a folder; copying it is sharing.
- No mods in the restricted users' app and no mod tools in restricted users' sessions
  in the first version.
- No guarantee that an override survives an AgentPier update. The guarantee is that a
  mismatch is detected and shown.
- Not every screen is overridable from day one; parts are registered step by step.

## Anti-goals

- Mods that patch AgentPier's source or build output.
- Mod code running inside the server process.
- A session installing or widening a mod without the owner noticing.
- Silent breakage after an update (a blank screen or a missing input field).

## Constraints found in the code

- Tools, routes and live topics are hand-wired: `server/features/mcp/tool-schemas.js`
  and the per-feature entry functions in `server/features/mcp/tool-service.js`
  (`list`, `call`), about 65 `api.mount` calls in `server/app.js`, `hub.define` in
  `server/application/live-wiring.js`. Web routes, sidebar and search entries are
  static (`web/app/routes.js`, `sidebar-menu-model.js`, `search-entries.js`).
- The app's CSP is `script-src 'self'` (`server/http/security.js`). Mod web code must be
  served from AgentPier's own origin; no inline or blob scripts.
- Session tools are scoped by capability grants (`server/features/mcp/tool-policy.js`).
  Mod authoring tools need their own scope.
- The names "plugin" and "extension" already mean CLI plugins
  (`server/features/plugins/`, `server/features/extensions/`), and
  `server/features/claude-mod/` is a Claude Code mod. The new feature is called
  **AgentPier mods** in the UI and lives in `server/features/mods/` and
  `web/features/mods/`.
- Repository rules apply to the core side: live updates over `/api/live`, search index
  entries, German and English catalogs, UI guide components, 600-line limit.

## Approaches

- **A. Fixed extension points, UI in iframes** (VS Code style). Safe and stable, but a
  mod cannot override existing screens. Covers reminders, not the composer case.
- **B. Overridable registry** (Fabric/Forge style). AgentPier registers its own parts
  under stable ids; mods add, replace or wrap them. Web mod code runs inside the app;
  server mod code runs in its own process and talks to a host API.
- **C. Source patches and rebuild.** Unlimited, but breaks on almost every update and
  has no permission model.

The owner picked **B**: it is the only one that covers both cases while keeping updates
survivable.

## Design

### Trust model (confirmed by the owner, including development mode)

A mod is owner-approved code, comparable to installing a CLI plugin. Only the owner
installs mods. Web mod code runs in the owner's browser with the owner's rights; this is
stated in the approval dialog. Server mod code runs as its own process under the same
OS user; the separate process keeps crashes and blocking out of the server and gives the
mod only a scoped token, but it is not a security sandbox against malicious code. No
nono profile per mod.

Consequences (my calls):

- `permissions` describe what the mod may ask of the host API, nothing more. The
  approval dialog says in plain words that the server part can also read files and use
  the network like any program the owner starts, and that the web part can do in the
  app whatever the owner can.
- No install step in the first version: a mod ships the files it needs (it may vendor
  libraries); AgentPier runs no package manager and no lifecycle scripts for it.
- Mod tools appear in the owner's interactive sessions, in all projects or in the
  projects the owner selects per mod, filtered by `appliesTo`. Pipeline stage sessions
  and assistant sessions get no mod tools in the first version.
- Every tool call and hook delivery tells the mod the calling session's id, project id
  and CLI id, so a reminder can wake the session that set it.
- Disabling and rolling back keep the mod's `storage`; a mod versions its own data.
  Deleting a mod asks whether to delete its data too (default: yes).

### Mod package

A mod is a folder `<data dir>/mods/<id>/` with a manifest `mod.json`:

- `id`, `name`, `version`, `description`
- `apiVersion`: the mod API version it was written for
- `appliesTo`: `"all"` or a list of CLI ids; the owner can override it per mod
- `permissions`: host API permissions the server part needs (below)
- `server`: entry file of the server part (optional)
- `web`: entry file of the web part (optional)
- `tools`: session tools the mod offers (name, description, JSON schema, read-only flag)
- `overrides`: the registered parts it replaces or wraps, each with the part version it
  targets
- `hooks`: the server events it observes or intercepts

Installed mods are stored by revision so that the previous revision stays available as
rollback target.

### Authoring from a session

New session tools under a new scope `mods:author`, which the owner grants per project
or session (off by default):

- `mod_guide`: returns the mod API documentation and the list of registered parts,
  events and permissions of this AgentPier version. This is how every CLI learns the
  API; no CLI-specific skill is required.
- `mod_create`: scaffolds a mod in a drafts folder the session can write to.
- `mod_check`: validates manifest, entries, override targets and API version.
- `mod_install`: submits a draft. A new mod, new permissions, new overrides or new
  hooks need the owner's approval in AgentPier (a human gate like in pipelines).
- `mod_reload`: publishes changed code of an approved mod. No new approval while the
  manifest's permissions, overrides and hooks are unchanged and the owner has left
  "development mode" on for that mod (off by default); otherwise it goes through
  approval again, and the dialog lists the changed files.
- `mods_list`, `mod_logs`, `mod_disable`.

### Server part

- One Node process per enabled mod, started and supervised by AgentPier (restart with
  backoff, stop on disable, output captured as mod log with size limit).
- JSON-RPC over stdio between host and mod. The mod gets a small client library.
- Host API, each group behind a permission:
  - `notify`: send the owner a notification through the existing notification service
  - `sessions.read`: list sessions with CLI, project and state
  - `sessions.send`: deliver a prompt to a running session ("wake it"), through the
    same path as chat input
  - `sessions.start`: when the target session no longer runs, bring one up with the
    prompt (owner decision). If the session still exists and AgentPier can resume it,
    it is resumed; otherwise a new session starts in the same project with the CLI,
    account and profile of the session that registered the request, or the project's
    defaults when the mod names only a project. This is a separate permission, shown
    prominently at approval, with an owner-set limit of starts per mod and hour
    (my call, default 6) because sessions cost money. A refused or failed start falls
    back to a notification to the owner
  - `storage`: a private key-value store and folder for the mod
  - `routes`: serve HTTP under `/api/mods/<id>/…` (proxied to the process, owner only,
    mutation guard applies)
  - `live`: define and signal own live topics `mod.<id>.<name>`
  - `tools`: answer calls of the tools declared in the manifest
- Tool calls from sessions are routed by `McpTools` to the mod process. Tools are
  listed only for sessions whose CLI matches `appliesTo`. New sessions always see them;
  running sessions as far as their CLI supports tool list changes, otherwise after a
  session reload.
- Timers are the mod's own business; a mod that must survive restarts persists its
  schedule in `storage` (the reminder mod does).

### Server hooks (behaviour)

- Core code announces named points through one hook service: **events** (observe only,
  for example `session.turnFinished`, `run.finished`) and **filters** (may change or
  veto a value, for example `notification.beforeSend`).
- Filters have a short timeout and fail open: a slow or crashed mod never blocks core
  behaviour. Order follows the owner's mod order.
- The first set of hook points is small and chosen with the first real mods; each point
  is versioned like UI parts.

### Web part

- The web entry is served from AgentPier's origin under a revisioned URL and loaded as
  an ES module after the core registry is ready. It exports `activate(api)`.
- The host hands in its own React instance; mods never bundle their own.
- `api` offers:
  - `parts.replace(id, Component)`, `parts.wrap(id, wrapper)`: override registered parts
  - `parts.add(area, Component)`: add to registered areas (session header, composer
    toolbar, sidebar, settings)
  - `routes.add`, `sidebar.add`, `search.add`, `commands.add`
  - `tokens.set`: override CSS custom properties of `web/styles/base.css`
  - `icons.replace`, `messages.override` (German and English)
  - `live.follow` for the mod's own topics and `request` for the mod's own routes
  - every override and addition can carry a CLI condition, evaluated against the
    session the part is rendered for
- Core side: a registry in `web/lib/mods/` and a `Part` component. Core registers its
  default implementation under an id with a version (`chat.composer`, version 1) and
  renders through `Part`. The version rises when the part's props contract changes.
- Each overridden part renders inside an error boundary. On error the original is shown
  and the mod's override is marked as failed in the Mods page.
- A version mismatch between an override and the part skips the override and shows a
  notice ("mod X needs an update for the chat input").
- Two mods replacing the same part: the later one in the owner's order wins, and the
  conflict is shown. Wrappers compose in order.

### Owner UI

- A **Mods** page next to the CLI extensions: list, enable and disable, order,
  permissions, overrides, applies-to, development mode, logs, failed and skipped
  overrides, rollback to the previous revision, delete.
- Approval dialog for installs and widened manifests.
- Start without mods: `AGENTPIER_MODS=off` on the server and `?mods=off` in the
  browser, plus a link to it on the app's error screen.
- Search entries, German and English texts and live topics for the page follow the
  repository rules.

### Stages

Each stage is shippable on its own and gets its own plan.

1. **Core and server mods.** Store, manifest, supervisor, host API (`notify`,
   `sessions.read`, `sessions.send`, `sessions.start`, `storage`, `tools`, `routes`, `live`), authoring
   tools and guide, approval, Mods page, start without mods. Proof: a session-written
   reminder mod, kept as a documented example and test fixture.
2. **Web loader, assets and additions.** Loader, `tokens`, `icons`, `messages`, pages,
   sidebar, search, commands, added areas.
3. **Overridable parts.** `Part`, replace and wrap, error fallback, version checks,
   conflicts. First part: the chat composer. Then further parts by demand, with a rule
   in AGENTS.md that new screens register their parts.
4. **Server hooks.** Hook service, first events and filters.

Changes made while planning stage 1:

- `routes` and `live` move from stage 1 to stage 2: only the web part consumes them.
- A session writes its draft in a folder inside its own working directory and submits
  that folder; there is no shared drafts folder (a sandboxed session could not write
  there).
- The API reference returned by `mod_guide` ships beside the server code
  (`server/features/mods/guide/`), so it exists in every installation; `docs/mods.md`
  is the owner guide.
- A restored backup brings mods back disabled.

### Testing

- Unit and property tests for manifest validation and the web registry.
- Integration tests with fixture mods running as real processes in a disposable data
  directory (crash, restart, timeout, permission refusal, tool routing, applies-to).
- Browser tests with a fixture web mod: override, failing override falls back, version
  mismatch notice, start without mods.

### Documentation

`docs/mods.md` (owner guide and mod API reference, the source of `mod_guide`), an ADR
for the trust model and the registry, updates to `docs/architecture.md`, `docs/mcp.md`
and both READMEs.

## Left to the builder

- Exact manifest schema, JSON-RPC method names and client library shape.
- Whether mods are written as plain ES modules or the host bundles JSX on install; the
  requirement is same-origin delivery and the host's React instance.
- How tool list changes reach running sessions per CLI.
- Storage layout, revision retention beyond "current and previous", log limits.
- Whether mods are part of backups (default: yes, without logs).
- Which parts after the chat composer, and the first hook points.
