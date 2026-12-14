# AgentPier mods: owner-approved code, one process per mod, a registry of parts

---

Status: accepted; stage 1 (server mods) implemented.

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
  `tools`) describe what the mod may ask of the host API, nothing more. `sessions.start`
  costs money and has an owner-set limit per mod and hour (default 6); a refused or
  failed start falls back to a notification.
- A new mod and every widening (a new permission or tool) wait for the owner's
  approval. An approval names the revision the owner was shown, so a newer submission
  cannot slip through. A code-only change is published without approval only while the
  owner has switched on the mod's development mode (off by default).
- Mods reach only owner interactive sessions, and authoring needs the `mods:author`
  scope. An owner interactive session is a coding session the owner started: not a shell, a pipeline stage, a sign-in session, a restricted user's session, a session an agent started, a session an Autopilot order holds (also one the owner attached to an order later, for as long as the order holds it) or a work or repair session of an automatic ticket sequence; a session the owner started from a ticket by hand is one.
- AgentPier runs no package manager and no lifecycle scripts for a mod; no per-mod nono
  profile. `AGENTPIER_MODS=off` starts AgentPier without any mod.

### Process per mod

One Node process per enabled mod, supervised by AgentPier: restart with a growing pause,
`failed` after five crashes in a row, stop on disable. A launcher leads the mod's own
process group and kills the group when the server is gone. Host and mod speak JSON-RPC
over stdio; the mod imports a generated, self-contained client library. Storage,
logs and the current and previous revision live under `<data dir>/mods/`.

### Staged rollout

Each stage ships on its own:

1. **Core and server mods** (this ADR's implementation): store, manifest, supervisor,
   host API, authoring tools and guide, approval, the Mods page, start without mods,
   backups. Proof: the reminder mod in `docs/mods/examples/reminders/`, written only
   against the guide.
2. **Web loader and additions:** pages, sidebar, search and commands, theme tokens,
   icons and texts, and the mod's own HTTP routes and live topics.
3. **Overridable parts:** replace and wrap registered parts, error fallback to the
   original, version checks and conflicts; first the chat composer.
4. **Server hooks:** events to observe and filters that fail open.

## Consequences

- A session can add a server feature without an AgentPier release, and the owner sees
  every widening before it runs.
- A mod that crashes or hangs costs only its own process; AgentPier stays up, and the
  owner can disable, roll back, delete or start without mods.
- The owner must trust approved code like any program they run: the permissions do not
  confine file or network access.
- Stage 1 cannot change the UI or intercept events; the guide says so, so sessions tell
  the owner instead of working around it.

## Verification

`tests/integration/mods-reminders.test.js` installs, approves and enables the reminder
example through the service and checks delivery to the session, the owner
notification, per-session `list` and `cancel`, input refusals and an overdue reminder
after a restart. The mod service, supervisor, host API, session tools, routes and
backups have their own tests under `tests/unit/` and `tests/integration/`.
