# Browsers for coding sessions — design

Status: draft for owner approval (2026-11-30)

## Intent

Coding sessions (Claude Code, Codex, OpenCode) get a real browser of their own, like
agents have one today. The owner's driving use case: let a CLI set up and run a
YouTube channel — create the channel, upload videos, edit titles, descriptions and
thumbnails — on external sites where the owner is signed in. The CLI never signs in
itself: the owner watches the browser live and takes it over to sign in (Google
login with 2FA), then hands it back and the CLI continues in the signed-in profile.
Sign-ins persist across sessions, so the owner signs in once per browser, not per
session.

## Goals

- **Named browsers** the owner creates (e.g. "Google private"), each with its own
  persistent Chromium profile, owned and launched by AgentPier.
- **Explicit assignment**, modelled on Android devices and SSH accesses:
  - to a **project**: every existing and future session of that project may use the
    browser by default, without a per-session prompt (owner requirement);
  - to a **single session**: only that session.
- **Tools for the CLI** in the `agentpier_session` MCP server (`browser_*`, like
  `device_*`), enforced by the server; the CLI never gets a CDP endpoint.
- **Live view and takeover** for the owner, reusing the agent browser's live view,
  toolbar, takeover and hand-back; the CLI can ask for a takeover
  (`browser_request_takeover`) and is told when the browser is handed back.
- **File uploads** from the session's working folder (a video, a thumbnail).

## Non-goals (this version)

- Sharing a session browser with agents, or an agent browser with sessions.
- Running JavaScript in pages (`evaluate`), reading cookies or storage through tools.
- Downloads from the page into the working folder.
- Importing cookies or profiles from the owner's own Chrome.
- Pipeline, headless, sign-in, shell and imported sessions, sessions started by a
  restricted user's agent, external MCP clients (same eligibility as devices).
- Restricted users creating browsers of their own.

## Anti-goals (a failure even if it works)

- A session that was not given a browser can drive it, through tools or by reaching
  its debugging endpoint.
- The owner's own Chrome or its profile is launched or touched.
- Two sessions interleave clicks in the same signed-in browser.
- Page content, screenshots or frames end up on disk, in logs or in the audit log.

## Constraints

- **Independent of the agents feature** (owner decision): session browsers work
  while agents are turned off. Browser detection, launch check, the Chromium
  installer (**Install browser**), live view, takeover and hand-back move out of the
  agent graph (`server/application/assistant-graph.js`) into a shared host service
  that both agents and session browsers use; **Install browser** also appears on the
  Browsers page. The agent browser must keep working unchanged (regression tests).
- No CDP port a session's shell could connect to. Chromium starts with
  `--remote-debugging-pipe` (CDP over the inherited pipe, only AgentPier holds it),
  not `--remote-debugging-port`. If the live view or another reused part needs a
  port-based connection, it is adapted to the pipe rather than opening a port.
  Known cost (builder check): today every reused piece is port-based —
  `chromium-launch.js:65`, takeover input (`browser-takeover.js`, `browser-input.js`),
  window keeper, the Hermes guard, control, upload and screencast (per-tab
  WebSockets from `/json/version`). The build needs a pipe CDP client that
  multiplexes browser- and target-level sessions (`flatten`), and an adapter that
  offers the live view's browser port (`/screencast`, `/navigate`, `/tabs`) for a
  session browser. Agent browsers may stay port-based in this change.
- Browser app: the same detection as agent browsers (`detectBrowser()`, managed
  Chrome for Testing, Brave, Chromium), never the owner's Chrome; on Linux the same
  launch check and display requirement. **Install browser** is shared with the agent
  browser settings.
- Navigation guard: every document the browser loads is checked like in agent
  browsers (guard: `runtimes/hermes/hermes-browser-guard.js`, address check:
  `browser-navigation.js`); a browser whose guard cannot start is stopped. Private,
  loopback and cloud-metadata addresses are blocked unless the browser's own switch
  **Allow private networks** is on (off by default; owner decision; independent of
  the agents' switch).
- Visible window by default, kept in the screen corner by the existing window keeper
  (Google and YouTube refuse headless sign-ins); **Headless** is a per-browser
  setting.
- File paths: the device rule — inside the session's working folder, checked by the
  folder's real path and device/inode identity recorded at CLI start
  (`docs/devices.md`, "Files stay in the session's working folder"); reuse that code.
- Live updates over the live channel (`useLiveTopic`), no polling.
- UI from `docs/ui-guide.md`; German and English catalogs with `i18n:confirm`;
  ⌘K entries; source files ≤ 600 lines.
- Known limit, documented, not solved: an unsandboxed CLI runs as the same OS user
  and could read the profile folder in AgentPier's data directory. The assignment is
  a boundary for the tools and the debugging endpoint; a nono-sandboxed session does
  not get the data directory. Same stance as for agent profiles today.

- Google sign-in: the owner already runs an agent signed in to Google and working
  on YouTube in today's agent browser setup (same browser apps, visible window,
  navigation guard), so no sign-in spike is planned. If Google refuses the pipe
  launch anyway, the fallback is a sign-in launch without remote debugging, then a
  relaunch with it (builder's call to add only if needed).

## Approaches considered

1. **Own `browser_*` tools, AgentPier drives Chromium over CDP** — *chosen.* The
   server enforces assignment, the one-session lease, the owner's takeover, the
   navigation guard and the upload folder; the CLI never sees CDP. Cost: snapshot,
   click, type and upload tools are written by us (parts exist in
   `hermes-browser-files.js` and the Hermes browser control).
2. **Off-the-shelf browser MCP (Playwright MCP, chrome-devtools-mcp) on our
   Chromium** — rejected: needs a reachable CDP endpoint, so any local process could
   enter the signed-in profile and the assignment would be decoration; takeover lock
   and upload limits cannot be enforced; adds a runtime package to provision.
3. **Share the agent browser with sessions** — rejected: it belongs to an agent and
   runs through OpenClaw/Hermes; the owner wants standalone, named browsers.

The owner picked 1 and assignment model B (named browsers assigned to projects or
sessions, with project assignment as the "allowed by default" setting).

## Decided design

### Browsers (owner resource)

- Owner creates, renames, resets (clears the profile, signs out of everything) and
  deletes browsers. Names are unique on the host. A browser stores: id, name,
  headless flag, project assignments, created/last used.
- Profile folder: `<data>/browsers/<id>/user-data`, private permissions. Deleting a
  browser stops it and removes the folder.
- Started on demand by the first tool call or the owner's **Start browser**; stopped
  by **Stop browser**, by the owner's delete/reset, and after 15 minutes without a
  tool call, a viewer or a takeover (profile stays). *(15 min: builder's call to
  tune.)*

### Assignment

- **Project assignment** (on the browser's page and in the project's view): all
  sessions bound to that project inherit the browser — but only sessions the owner
  started (owner decision). Coding sessions started by the owner's agents (coding
  requests, AgentBus, session-agent talk) and by Autopilot orders get a project
  browser only through an explicit session assignment. Project binding follows the
  SSH rules (launch directory identity, Git common directory, worktrees share the
  project; `docs/ssh-access.md`, "Project ownership and session assignments").
- **Session assignment**: in **New session › Extensions › Browsers** and in a
  running session's **Browsers** dialog (header icon, ⋯ on a phone, ⌘K
  "<session> · Browsers"). Inherited project browsers show as allowed and marked
  **Project managed**, removable only on the browser or project, exactly like SSH.
- Changes apply on the next call without a reload (tools are offered whenever the
  browser feature is available, as for devices).

### One session at a time (lease)

- A tool call takes the browser's lease for its session; the lease lasts until 5
  minutes after that session's last browser call (same idea as the agent browser's
  driver lease). Another session's call meanwhile is refused with `BROWSER_BUSY`,
  naming that another session uses it (not which one) and when to retry.
- The owner's takeover beats any lease: while the owner holds the browser, calls
  answer `BROWSER_HELD`. **Hand back** (or ten minutes without owner input) ends it.
- The CLI is told both ways (owner decision): when the owner takes over, the
  session holding the lease (or the one that asked via `browser_request_takeover`)
  gets a prompt that the owner now controls the browser; on hand-back it gets a
  prompt that the browser is available again (mechanism as `device-hand-back.js`).
- Typing into password fields is allowed (owner decision); the owner usually signs
  in through takeover, but the CLI is not stopped from filling a field.

### Tools (`agentpier_session` MCP server)

| Tool | Does |
| --- | --- |
| `browsers_list` | The browsers this session may use, with running state and current tab. |
| `browser_open` | Open a URL in the current tab or a new one. |
| `browser_tabs`, `browser_tab_select`, `browser_tab_close` | List, switch, close tabs (sign-ins open their own). |
| `browser_snapshot` | The page as numbered elements (role, name, value, state), from the accessibility tree; capped like `device_ui` (element and byte limit, with a note when cut). |
| `browser_screenshot` | A JPEG/PNG of the viewport, size-capped. |
| `browser_click` | Click an element by number, or a point. |
| `browser_type` | Type into an element by number; optional Enter. |
| `browser_key`, `browser_scroll`, `browser_select` | Press a key, scroll, choose an option. |
| `browser_upload` | Set files on a file input by element number; paths inside the working folder. |
| `browser_wait` | Wait for text to appear or the page to settle, bounded. |
| `browser_back`, `browser_forward`, `browser_reload` | Navigation. |
| `browser_request_takeover` | Ask the owner to take over, with a short reason; shows in the owner's notifications with a link to the live view. |

Element numbers are valid until the next snapshot (`BROWSER_ELEMENT_STALE`
otherwise). Everything a page returns is untrusted data; the server instruction says
so, like `deviceInstruction`. Refusals reach the client as `{ error, code, status }`
with an English sentence.

### Owner UI

- **Browsers** list and detail page (create, rename, headless, projects, sessions
  using it, reset, delete). Placement: next to Android devices in the same area, at
  `/browsers` and `/browsers/<id>` *(my call; builder may propose Connections if the
  devices area does not fit)*.
- Live view at `/browsers/<id>/live`, reusing `BrowserScreen`, `useBrowserStream`,
  toolbar, **Take over**, **Hand back**, **Take over here**, phone input. Shows which
  session holds the lease.
- A takeover request appears as a notification and in the session's chat view with
  a **Take over browser** button.
- ⌘K: "Browsers", "<browser>", "<browser> · Live view", "<session> · Browsers".

### Audit

`browser.created`, `browser.updated` (rename, headless, projects), `browser.reset`,
`browser.deleted`, `session.updated` kind `browser-grants`. Takeovers are not
audited, as for devices and agent browsers. Never URLs, page content or frames.

### Docs

New `docs/browsers.md`; `docs/mcp.md` (tool list), `docs/devices.md` cross-link,
`docs/architecture.md` (live topics), `README.md` / `README.de.md`, ADR for the
pipe-only CDP decision.

## Left to the builder

- Module layout (`server/features/browsers/`, `web/features/browsers/`) and how much
  of the agent browser code is extracted into shared modules versus wrapped.
- Exact snapshot format and limits, screenshot size, wait bounds.
- Whether the live view keeps one shared screencast per browser (as for agents).
- Idle-stop and lease durations within the stated intent.
- Test split (unit, integration with a fake Chromium, contract test with a real
  browser as in `assistant-web-tools-qualification.md`, Playwright for the UI).
