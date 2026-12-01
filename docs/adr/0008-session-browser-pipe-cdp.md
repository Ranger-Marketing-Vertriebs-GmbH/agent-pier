# Session browsers speak CDP over a pipe only

---

Status: accepted; implemented.

Date: 2026-11-30

---

## Context

Coding sessions get browsers of their own ([Browsers for coding sessions](../browsers.md)).
The owner signs in to them once, for example to Google, and the profiles keep those
sign-ins. A browser may be used only by the sessions the owner assigned it to, one at a
time, and not while the owner has taken it over.

AgentPier drives a browser through the Chrome DevTools Protocol (CDP). Agent browsers,
and every part reused from them (live view, takeover input, window keeper, navigation
guard, screencast), connected to a TCP debugging port (`--remote-debugging-port`) and to
per-tab WebSockets listed under `/json/list`. Such a port listens on loopback, and
every process of the same OS user can connect to it, including a coding CLI's shell.
A connection there is full control of the signed-in profile: pages, cookies, storage,
script execution. The owner's assignment, the one-session lease and the takeover would
then hold only for the tools, not for the browser.

Two other ways were considered:

- **An off-the-shelf browser MCP** (Playwright MCP, chrome-devtools-mcp) on AgentPier's
  Chromium. Both need a reachable CDP endpoint, which is the problem above, and neither
  could enforce the lease, the takeover or the upload folder.
- **A port with a secret path or a firewall rule.** Chromium's debugging port has no
  authentication, and a per-user firewall is not available on every host AgentPier
  runs on.

## Decision

1. **Pipe only.** A session browser starts with `--remote-debugging-pipe` and never
   with `--remote-debugging-port`. CDP runs as NUL-terminated JSON over the browser's
   file descriptors 3 and 4, which only AgentPier's process holds
   (`server/features/browsers/cdp-pipe.js`). No TCP endpoint exists for a session
   browser. The pipe switch turns on Blink's `AutomationControlled` feature
   (`navigator.webdriver` is true), and Google's sign-in refuses such a browser as
   "not secure", so the launch adds `--disable-blink-features=AutomationControlled`
   (`chromiumPipeArgs` in `server/features/assistants/chromium-launch.js`). The
   profile never signs into the browser: `--allow-browser-signin=false` turns off
   Chrome's account consistency (DICE), which after a Google sign-in on a website
   opened a "sign in to Chrome" interception tab
   (`chrome://signin-dice-web-intercept.top-chrome/`) that the live view cannot show.
   The switch is used rather than the `signin.allowed` profile pref, which Chrome
   resets at every start.
2. **One pipe, many users.** The navigation guard, the window keeper, the tools, the
   owner's takeover input and the live view all share that one pipe, with flattened
   target sessions (`Target.attachToTarget` with `flatten`) for the tabs.
3. **An adapter for the live view.** The agent browser's live view
   (`browser-live-view.js`) expects the browser control API of an agent runtime
   (`/tabs`, `/screencast`, `/navigate`). `browser-view-port.js` answers those calls
   and the screencast stream over the pipe, so the view, toolbar and takeover are reused
   unchanged.
4. **Agent browsers stay as they are.** They run inside the agent runtimes (OpenClaw,
   Hermes), which own their launch; this decision covers session browsers only.

## Consequences

- No process on the host can drive a session browser except through AgentPier's
  tools, which check the assignment, the lease, the owner's takeover, the navigation
  guard and the upload folder on every call.
- The profile folder itself is still readable by an unsandboxed CLI that runs as the
  same OS user; that limit is documented, not solved
  ([Known limits](../browsers.md#known-limits)). The nono sandbox does not give a
  session the data directory.
- AgentPier owns the browser's lifetime: when the pipe closes, the browser is gone, and
  a browser left over from an earlier AgentPier run is found by its pid file and
  profile and ended before the profile is reused.
- External debugging tools cannot attach to a session browser. The owner uses the live
  view instead.
