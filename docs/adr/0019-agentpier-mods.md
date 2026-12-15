# AgentPier mods: owner-approved code, one process per mod, a registry of parts

---

Status: accepted; stages 1 to 4 (server mods, web part, overridable parts, server hooks) implemented.

Date: 2026-12-14

---

## Context

The owner wants to tell a coding session in plain words "build a mod for AgentPier that
does X" and have the session write it, hang it into the running AgentPier and use it.
Two cases drive the design:

1. **A missing function**, for example reminders: a session sets one, and when it is due
   the mod wakes a session with a prompt or notifies the owner, also while no session
   is active.
2. **Changing what exists**, for example a different chat input. Mods are meant like
   game mods: they may replace assets, override parts of the UI and change behaviour.

The long-term aim is complete modifiability, and mods are also a delivery path for
small additions and fixes between releases. Tools, routes, live topics, web routes,
sidebar and search entries are hand-wired in AgentPier today, the app's CSP allows only
same-origin scripts, and the names "plugin" and "extension" already mean CLI plugins.

## Alternatives considered

1. **Fixed extension points with UI in iframes** (VS Code style). Safe and stable, but a
   mod cannot change an existing screen: it covers reminders, not the chat input.
   Rejected.
2. **Source patches and a rebuild.** Unlimited, but breaks on almost every update and
   has no permission model. Rejected.
3. **An overridable registry** (Fabric or Forge style). AgentPier registers its own
   parts under stable, versioned ids; mods add, replace or wrap them. Web mod code runs
   in the app; server mod code runs in its own process behind a host API. Chosen: the
   only approach that covers both cases while updates stay survivable, because a
   mismatched override is detected and skipped instead of breaking the screen.

## Decision

### Trust model

A mod is owner-approved code, comparable to installing a CLI plugin. Only the owner
approves, enables, disables, rolls back and deletes mods.

- The server part runs as its own process under the owner's OS user. The process keeps
  crashes and blocking out of the server and gives the mod only the host API, but it is
  **not a sandbox** against malicious code. The approval dialog says so in plain words:
  "The server part of a mod runs as a program under your user account. It can read
  files and use the network like any program you start." and "The permissions below
  only limit what the mod may ask AgentPier to do."
- Permissions (`notify`, `sessions.read`, `sessions.send`, `sessions.start`, `storage`,
  `tools`, and for a web part `routes` and `live`) describe what the mod may ask of the host API, nothing more. `sessions.start`
  costs money and has an owner-set limit per mod and hour (default 6); a refused or
  failed start falls back to a notification.
- A new mod and every widening (a new permission or tool, or a web part added to an
  installed mod) wait for the owner's approval. An approval names the revision the owner was shown, so a newer submission
  cannot slip through. A code-only change is published without approval only while the
  owner has switched on the mod's development mode (off by default).
- Mods reach only owner interactive sessions, and authoring needs the `mods:author`
  scope. An owner interactive session is a coding session the owner started: not a shell, a pipeline stage, a sign-in session, a restricted user's session, a session an agent started, a session an Autopilot order holds (also one the owner attached to an order later, for as long as the order holds it) or a work or repair session of an automatic ticket sequence; a session the owner started from a ticket by hand is one.
- AgentPier runs no package manager and no lifecycle scripts for a mod; no per-mod nono
  profile. `AGENTPIER_MODS=off` starts AgentPier without any mod.

- A web part runs in the owner's browser tab with the owner's rights there. The
  approval dialog of a mod with a web part says: "The web part of this mod runs in your
  browser inside AgentPier. It can see and do there whatever you can." It never runs in
  the restricted users' app, on the login screen or in the artifact viewer.

### Process per mod

One Node process per enabled mod, supervised by AgentPier: restart with a growing pause,
`failed` after five crashes in a row, stop on disable. A launcher leads the mod's own
process group and kills the group when the server is gone. Host and mod speak JSON-RPC
over stdio; the mod imports a generated, self-contained client library. Storage,
logs and the current and previous revision live under `<data dir>/mods/`.

### Web part (stage 2)

- **Plain ES modules with the host's React.** AgentPier bundles nothing on install: a
  web part is `.mjs`/`.js` files the browser loads as they are, without JSX or
  package imports. React and AgentPier's components come through the `api` object
  `activate(api)` receives, because a file outside the app's bundle cannot import
  `react` and an import map would need a change of the content security policy, which
  stays `script-src 'self'` (no inline scripts, `blob:` or `data:` modules, no
  `eval`).
- **Served only from `web/`, under a revisioned URL.** Only the `web/` folder of the
  active revision of an enabled mod is served, at
  `/api/mods/<id>/web/<revision>/<path>`, with a fixed content type table, `nosniff`
  and an immutable cache header. A mod's server code and manifest never reach the
  browser, and a new revision is a new URL, so no tab keeps old code from a cache.
- **Own addresses `/m/<id>/…`.** Mod pages get their own address space;
  `/mods/<id>` stays the owner's page about the mod. Registered ids are namespaced as
  `mod:<id>:<own id>`, so mods cannot collide with each other or with AgentPier.
- **Routes over the RPC, not ports.** A mod's routes (`/api/mods/<id>/x/<path>`) are
  JSON calls over the existing JSON-RPC connection: no listening port per mod, the same
  supervision as tools, a 30-second timeout, 512 KiB answers, owner only behind the
  mutation guard. Live topics are declared in the manifest, named `mod.<id>.<name>`
  on the live channel, and exist while the mod runs.
- **Failures contained and reported to the mod log.** A module that fails to load, an
  `activate` that throws or times out, a component that throws while rendering and a
  failing command are caught; the app renders as without that mod and the Mods page
  names the failure from the tab's own state. The tab also reports each failure, and
  that it loaded the current revision, to the mod's log (rate-limited, active revision
  only), so the session that wrote the mod reads the result with `mod_logs`.
  `?mods=off` turns web parts off for a browser tab.

### Overridable parts (stage 3)

- **A table of parts, each with a contract and a version.** `web/lib/mods/parts.js`
  declares the parts a mod may override and the version of each part's contract:

  | Part            | Version | Contract                                         |
  | --------------- | ------- | ------------------------------------------------ |
  | `chat.composer` | 1       | `web/features/chat/composer-contract.js` (props) |

  An override receives the props of that contract and no host internals; the mod guide documents each part and its version, and a unit test fails
  when a part or a raised version has no heading in the guide. A new part is added when
  a mod needs it, not in advance, and the version rises when a key is removed or the meaning of a key changes. New
  keys, and new values of `status`, of an item's `status` and of `session.status`,
  may appear within a version: an override ignores props it does not know and treats an
  unknown status value as the neutral case (`"idle"`, not ready). Every function in the
  contract is an input boundary of the host: `setText` ignores a non-string and cuts
  at `maxLength`, `remove` does nothing while `canRemove` is false.

- **`api.parts.replace` and `api.parts.wrap` name the version they were written for.**
  An unknown part or a malformed version throws in `activate` like an unknown area. A
  different version does not throw: the override is registered, and recorded as the web
  failure `part <id>` in the API call itself, and the resolver skips it, so the Mods page and `mod_logs` say that
  the mod needs an update, and the original shows.
- **The resolver is a pure function** (`resolvePart`): of the replacements that apply
  (version and `cli` condition), the last in the registry's order (owner order, then
  registration) wins and the others are reported as shadowed (the Mods page shows the
  conflict); wrappers nest in that order, the first innermost.
- **Every override sits in an error boundary that falls back to what it covers.**
  `Part` renders the default as `children`; a replacement that throws while rendering
  is replaced by it, a wrapper by its inner rendering, recorded once per mount (an
  updated component is tried again). The state the host owns (the draft, the
  attachments) stays outside the override, so the fallback continues with the user's
  input. An error thrown while rendering or in an effect or its cleanup reaches the
  boundary too (fallback, logged); errors in event handlers, timers and promises are
  outside React's boundaries and stay the mod's own to catch. No new permission: a web part already runs with the owner's
  rights.

### Server hooks (stage 4)

Three points, declared in `server/features/mods/hook-points.js`: the events
`session.turnFinished` and `run.finished` and the filter `notification.beforeSend`.
Core calls them through `services.hooks` (late lookup), never by importing mod code.

- **Fail open, never block.** Every delivery is bounded: a filter has 1000 ms per mod and
  3000 ms for one value in all, an event 10 s with at most 8 in flight per mod (the rest
  are dropped and counted). A failure, a timeout or an answer of the wrong shape leaves
  the value unchanged and goes to the mod's log, at most one line per mod and point per
  minute. A filter that timed out is paused for 60 s so a hanging mod cannot add its
  second to every notification.
- **Order.** Mods are asked in the owner's order. Events reach one mod in the order they
  happened (a handler may still overlap the next).
- **Versioning.** Each hook names the version of its point; a mismatch skips the hook,
  logs it once and shows "needs an update". Within a version only new keys appear.
  A new hook widens the mod and needs approval, also in development mode.
- **Who is told.** The rule that offers a mod's tools to a session (`appliesTo`,
  selected projects, owner interactive sessions); a delivery about a project alone
  honours the selected projects, and one about neither a session nor a project goes
  only to the mods set to all projects. Notices for restricted users never pass through
  a mod.
- **Allowlist of filterable kinds.** Only four informational notifications may be
  filtered (`modFilterableKinds` in the notifications feature: a finished turn, a
  session's message, a completed run, an available update; not a session's end, which
  also reports crashes, and not the agents' notices, which are outside the mods' scope). Approval requests, questions,
  warnings, failures, AgentPier's own mod notices and notifications mods send never
  pass through the filter, so a mod cannot hide something that waits for the owner or
  went wrong, and two mods cannot loop. A new kind of notification is classified when it
  is added.
- **Turn tracking apart from notifications.** A finished turn is a working-to-idle
  transition tracked for mods in its own state, independent of whether a push device
  exists; a mod that starts listening mid-turn may or may not be told about that turn
  (it is, unless the turn ends before the next check), and an old turn may be announced
  once after a pause in listening.
- **What a change does.** A changed text goes through the same path as AgentPier's own
  text for that kind and shows only where AgentPier shows text for it today: the preview
  of a finished turn and of a session's message, and the title of a session's message.
  For the other kinds a mod can only suppress. No mod text reaches a device beyond what
  that kind shows at the device's detail level; the mod guide has the table.

### Staged rollout

Each stage ships on its own:

1. **Core and server mods** (this ADR's implementation): store, manifest, supervisor,
   host API, authoring tools and guide, approval, the Mods page, start without mods,
   backups. Proof: the reminder mod in `docs/mods/examples/reminders/`, written only
   against the guide.
2. **Web loader and additions** (implemented): pages, sidebar, search and commands,
   components in named areas, theme tokens, icons and texts, and the mod's own HTTP
   routes and live topics. Proof: the quick-notes mod in
   `docs/mods/examples/quick-notes/`, written only against the guide.
3. **Overridable parts** (implemented): replace and wrap registered parts, error
   fallback to the original, version checks and conflicts; first the chat composer.
4. **Server hooks** (implemented): events to observe and a filter that fails open; see
   [Server hooks](#server-hooks-stage-4).

## Consequences

- A session can add a server feature without an AgentPier release, and the owner sees
  every widening before it runs.
- A mod that crashes or hangs costs only its own process; AgentPier stays up, and the
  owner can disable, roll back, delete or start without mods.
- The owner must trust approved code like any program they run: the permissions do not
  confine file or network access.
- A web part has the owner's rights in the browser: approving one is trusting its
  code with everything the owner can do in AgentPier.
- Mods cannot replace or wrap AgentPier's own UI beyond the registered parts, nor hook
  tool calls, messages or CLI input, nor filter approvals; the guide says so, so
  sessions tell the owner instead of working around it.

## Verification

`tests/integration/mods-reminders.test.js` installs, approves and enables the reminder
example through the service and checks delivery to the session, the owner
notification, per-session `list` and `cancel`, input refusals and an overdue reminder
after a restart. `tests/integration/mods-quick-notes.test.js` does the same for the
quick-notes example (routes, live topic, tool), and `tests/browser/mods-web.spec.js`
runs it and two broken web parts in a real AgentPier in the browser: page, menu,
search, command, composer button, live updates, disabling, `?mods=off`, and failures
on the Mods page and in the mod log. The mod service, supervisor, host API, session tools, routes and
backups have their own tests under `tests/unit/` and `tests/integration/`.
