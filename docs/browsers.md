# Browsers for coding sessions

A coding session (Claude Code, Codex, OpenCode) can drive a real browser of its own:
open pages, read them as numbered elements, click, drag, type, choose options and
upload files from its working folder. You create the browsers, give each a name, and
decide which sessions may use them. Each browser keeps its own profile, so you sign in
once (for example to Google with two-factor authentication) and every session that
uses the browser later works signed in. The session never signs in by itself: you watch the
browser live, take it over to sign in or solve a check, and hand it back.

Browsers for coding sessions are separate from an [agent's browser](agents.md) and work
while agents are turned off. They are the owner's: a [restricted user](users.md) has
none, and a session that an agent of a restricted user started gets none.

## The Browsers page

**Browsers** in the menu (beside **Devices**, at `/browsers`) lists your browsers with
their state: **Running**, **Stopped**, **Taken over by you**, **In use by "<session>"**,
and the number of takeover requests. **New browser** creates one:

- **Name**: up to 60 characters, unique on this computer, for example "Google private".
- **Headless**: runs without a window. Off by default, because Google and YouTube refuse
  sign-ins in a headless browser. A visible browser does not report itself as
  automated (`navigator.webdriver` is false), so Google accepts sign-ins in it. Its
  window is moved to the bottom-right corner of the screen, as agent browsers' are;
  the live view works either way.
- **Allow private networks**: lets the browser open addresses in your local network,
  on this computer (loopback) and cloud metadata addresses. Off by default, and
  independent of the agents' own switch.
- **Projects**: the projects whose sessions get the browser without an assignment of
  their own (see [Who may use a browser](#who-may-use-a-browser)).

**Headless** and **Allow private networks** apply from the browser's next start; stop
and start it to use a change at once.

A browser's page (`/browsers/<id>`) shows its settings, **Used by** (the running
sessions that may use it now, each marked **Project managed** or **Assigned to the
session**, and the one that **Uses it now**), the **Takeover requests** with **Dismiss
requests**, and these actions:

- **Open live view**: watch the browser and take it over
  ([below](#watch-and-take-over)).
- **Start browser** and **Stop browser**. A browser also starts by itself with the
  first tool call of a session, and stops after 15 minutes without a tool call, a
  viewer or a takeover. Stopping closes its tabs; the profile stays.
- **Reset profile**: stops the browser and deletes its profile with every sign-in,
  cookie, saved password and its history. Name, settings and assignments stay. A call
  that arrives while the browser exits answers `BROWSER_START_FAILED`; the next one
  starts it on the empty profile.
- **Delete browser**: stops it and deletes it with its profile and its assignments.
  Sessions using it lose it at once; their next call answers `BROWSER_NOT_FOUND`.

The search (⌘K or Ctrl+K) finds "Browsers", "New browser", each browser by its name,
"<browser> · Live view" and "<session> · Browsers".

### The browser app

A browser runs on a Chromium-based browser app found on this computer, the same
detection as for agent browsers: the managed Chrome for Testing first, then Brave or
Chromium, then another Chromium-based app. Your own browser profile is never used or
touched: every browser has its own profile folder in AgentPier's data directory
(`browsers/<id>/user-data`, private permissions). A visible browser needs an app of
AgentPier's own (Chrome for Testing, Brave or Chromium): it never opens a window on
another browser's app such as your Google Chrome, only a **Headless** browser may run
on that. On Linux a visible browser also needs a display; without one, its tools
answer `BROWSER_NO_DISPLAY` with a sentence that asks the owner to turn on
**Headless** for it.

Without a usable app, or with only another browser's app, the Browsers page says so
and offers **Install browser**, which downloads Chrome for Testing into AgentPier's
data directory with the same installer as the agent browser settings
([Agents](agents.md), [Linux](linux.md) for the system libraries). The managed Chrome
for Testing cannot be removed while a browser for a coding session runs. Until a
browser app is there, every browser tool answers `BROWSER_NO_APP` with a sentence that
asks the owner to install one.

## Who may use a browser

Nothing is shared by default: a session sees no browser until it is given one, in one
of two ways.

- **Assigned to a project** (in the browser's **Projects**, or with **Assign browser**
  in the project's **Browsers** group on the Projects page): every session you start
  in that project may use the browser, existing ones and future ones, without a
  further step. Project membership follows the SSH rules (the launch folder's
  identity, the Git common directory, worktrees share their project; see
  [SSH accesses](ssh-access.md#project-ownership-and-session-assignments)). Only
  sessions **you** started inherit project browsers, including sessions started from
  a project's tickets. Coding sessions started by your agents (coding requests,
  AgentBus, session and agent talk) and by [Autopilot orders](autopilot-orders.md)
  get a project's browser only through an assignment of their own.
- **Assigned to one session**: in **New session › Extensions › Browsers**, or in
  **Browsers** of a running session (the globe icon in its header; on a phone in its
  **More actions** menu; in the search as "<session> · Browsers"). Browsers the
  session inherits from its project are shown checked and marked **Project managed**;
  remove them on the browser or under Projects.

A change applies with the session's next call; the session needs no reload. Browsers
reach a session through its [AgentPier tools](mcp.md#tools-for-sessions-hosted-by-agentpier):
a session started without them gets no browser tools, and the dialog says so. The
sessions that can be given browsers are the same as for
[Android devices](devices.md#devices-for-coding-sessions): your own running coding
sessions, never a sign-in, pipeline, shell or imported session, and never an external
MCP client.

## One session at a time

A browser is used by one session at a time. A tool call gives the browser to the
calling session (its lease) until 5 minutes after that session's last browser call.
Another session's call meanwhile is refused with `BROWSER_BUSY`: the answer says that
another session uses the browser (not which one) and when to try again. When the
holding session stops or is removed, the browser is free at once.

## Watch and take over

**Open live view** (`/browsers/<id>/live`) shows the browser live with its address and
tabs, and which session uses it. It opens from the browser's page, from the search as
"<browser> · Live view", and from a session that may use the browser:

- In the session's **Browsers** dialog, **Live view** lists every browser the session
  may use now (its own and its project's, as saved), with its status. A row opens the
  browser's live view, or takes control at once (**Take over browser**) when this
  session asked you to take that browser over.

A stopped browser opens the same way and offers to start in its live view. Opened from
a session, the live view's back arrow returns to that session. The live view reuses the agent browser's live view: the same
toolbar, **Take over**, **Hand back** and **Take over here** (to move control from
another device), keyboard and phone input. Only you see it, and AgentPier stores no
pictures.

While you hold the browser, it is yours: every session's browser call answers
`BROWSER_HELD`. The session that used the browser, and every session that asked you to
take it over, gets a prompt that starts with `[AgentPier]` saying that you took the
browser over, and another one when you hand it back, saying that the browser is
available again. **Hand back**, or ten minutes without input from you (with a warning a
minute before), ends your takeover. Addresses you open there follow the browser's own
**Allow private networks** switch.

A session that needs you, for a sign-in, a captcha or a check, calls
`browser_request_takeover` with a short reason. You see the request on the browser's
page, as a hint at **Browsers** in the menu, as the button **Take over browser** in
the session's chat view when the session wrote the link it was given, and as **Take over
browser** on the browser's row in the session's **Browsers** dialog; each opens the live
view taking control. No push notification is sent for a request, as for
Android devices. Requests are kept in memory and end when you hand the browser back,
with **Dismiss requests**, or with a restart of AgentPier.

Keyboard shortcuts in the live view follow your own computer: Control+A, Z, C and X
from Windows or Linux act in a browser that runs on a Mac, where the shortcut key is
Command, and Command from a Mac acts in a browser on Linux. Your browser tells which
of the two keys is your computer's shortcut key; only that key is translated, so
Control on a Mac stays Control.

Uploading a file in the live view is not possible: the browser shows no file dialogs
(see [What a session can do](#what-a-session-can-do)), so a button that opens one does
nothing visible while you hold the browser. A native dialog would open on the parked
window or not at all in a headless browser, out of the live view's reach either way.
Hand the browser back and let the session upload the file with `browser_upload`.

Takeovers are not written to the audit log, as for devices and agent browsers.

## What a session can do

The tools (`browsers_list`, `browser_open`, `browser_snapshot`, `browser_click`,
`browser_drag`, `browser_type`, `browser_upload`, `browser_request_takeover` and
others) are listed with their arguments in [MCP](mcp.md#browsers-from-sessions). In
short:

- A session reads a page with `browser_snapshot`: its accessibility tree as numbered
  elements (role, name, value, state), at most 150 elements and 16,000 bytes, each
  element's text cut at 120 characters. A longer page is read in parts: the note of a
  cut list names the `offset` of the next part, and the numbers stay absolute (with
  `offset` 150 the first line is 151). `element` lists one element and what it contains
  alone, numbered from 1, in parts too. Element numbers are valid until the next
  snapshot, a part included; an older number answers `BROWSER_ELEMENT_STALE`. `browser_screenshot` returns a JPEG of the viewport.
- `browser_text` reads the text a page shows, or one element's, without a snapshot: in
  parts of at most 8,000 bytes, or with `contains` the places where a text occurs. It
  is the rendered text, so nothing hidden is in it, and what a password field holds is
  never told.
- It clicks, types, presses keys, scrolls and chooses options by element number.
  `browser_type` with `clear` empties a field as a user would (select all, delete) and
  checks that it is empty, so that it also replaces the text of a rich editor that
  keeps its own model; when a field cannot be emptied, the answer says so and nothing
  is typed. `typed` counts what the named field took: when it does not have the focus,
  takes no text, or the page moved the focus while typing, the answer says that.
  `browser_key` knows the editing shortcuts of the computer the browser runs on
  (Command on macOS, Control on Linux: select all, undo, redo), and refuses the
  clipboard shortcuts (see Known limits).
  Typing into password fields is allowed; you usually sign in through a takeover, but
  a session is not stopped from filling a field. What a password field holds never
  appears in a snapshot.
- `browser_scroll` scrolls by a share of the viewport (`amount`), also the area under
  an element or a point, or straight `to` the top or bottom. Its answer says what it
  measured: whether a scroll position changed (`moved`) and whether that area is at its
  start or end, so the end of a long list shows as `atEnd` instead of a guess. It reads
  the page's own scroll positions: a list that moves its content by script without
  scrolling shows as not moved.
- `browser_drag` drags with the left mouse button, from an element number or a point
  to another element, a point or by an offset: it presses, holds for `holdMs` (at most
  3 s, for handles that need a long press), moves in steps over `durationMs` (300 ms by
  default, 50 ms to 5 s) and releases. Editors and canvases that follow pointer events
  move with it. An HTML5 drag (a `draggable` element) does not start from synthetic
  mouse events in Chromium; for the length of the drag the browser hands it over
  (`Input.setInterceptDrags`) and the drag ends as a drop on the destination, which the
  answer reports as `html5Drag`. That only says a drop was sent, not that anything on
  the page accepted it; the session checks the page with a snapshot or screenshot. The
  element to drag to must already be in the viewport.
- Drags in one browser run one at a time; a second one waits for the first. A drag
  that fails or is cancelled midway is cleaned up: an HTML5 drag it did not drop is
  cancelled and the mouse button released, so the page, and your live view, keep
  taking mouse input. A takeover does not interrupt a drag that is already running
  (at most about 8 seconds with its hold); it applies from the next call on.
- `browser_upload` uploads files to the page. A file is named by its path, which must
  lie inside the session's working folder, checked by the folder's real path and its
  identity recorded when the CLI started, the same rule as for
  [devices](devices.md#files-stay-in-the-sessions-working-folder). Files are handed to
  the browser in place; nothing is copied.
- Most sites hide their file input and open the file dialog from a button (a profile
  picture's **Change**, an **Upload** link). The session names that button, a label,
  or a point by `x` and `y`: `browser_upload` clicks it and gives the files to the
  file dialog the click opens in the same tab (its page or one of its frames), within
  5 seconds; a dialog for one file takes one file. A click that opens no file dialog
  answers `BROWSER_NOT_FILE_INPUT` (the click itself happened) and says what the click
  landed on, by role and name as a snapshot words it (`button "Publish"`, or a banner
  that covers the element named), so the session sees when that was something else.
  `browser_click` answers the same as `hit`. Named directly, a file input gets the
  files without a click.
- A point (`x`, `y`) is a place in what a screenshot shows, as fractions of its width
  and height. On a page zoomed in by a pinch that is a part of the viewport only, and
  a screenshot undoes such a zoom before it is taken, so that the picture and the page
  agree afterwards.
- `browser_wait` answers what it saw instead of a bare yes. Without a text it waits
  until the page has settled: its document has loaded and none of the tab's requests
  has started or ended for half a second. A page counts as loaded long before it has
  fetched what it shows, so the answer names both (`loaded`, `pendingRequests`) and
  says `settled: false` while a loading skeleton is still up. Event streams, and
  requests that have run for more than 10 seconds (long polling), do not count; they
  show as `ignoredRequests`. With a text it finds only text the page really shows, and
  says whether that is in the viewport; text a page holds for screen readers only,
  transparent or off the page is not found (`hidden`). Whether something lies over a
  text is not judged. `browser_text` and `browser_wait` read web components (open
  shadow roots and slots) as the page shows them, but not closed shadow roots.
  `gone` waits until a text is no longer shown.
- `browser_upload` answers once the files are with the page. Whether the site then
  stored them is the page's own doing: it sends them in requests of its own. AgentPier
  counts the requests with a body that the tab starts from that moment on (its page
  and frames; beacons aside) as `uploads: { running, finished, failed }` in the answer
  of `browser_upload` and of every `browser_wait` after it, until the next upload in
  that tab. Only the count is kept, no address and no content. A request answered with
  an error status counts as failed, and so does one that was still running when the
  page went to another document. Not every such request is the file itself (a site
  may post other things meanwhile), and a site that sends a file over a WebSocket or
  from a worker shows no request here.
- A page may open a file dialog late, from a timer of an earlier click. A dialog that
  opens more than 300 ms after the upload's click, less than 5 seconds after another
  click in that tab that opened none, may be that earlier click's: it gets no files,
  and the answer asks the session to wait and try again.
- A file dialog never opens as a window: every page and frame of the browser
  intercepts it from its start (`Page.setInterceptFileChooserDialog`). A
  `browser_click` that opens one says so in its answer and points to
  `browser_upload`; the page is not left waiting and can open the dialog again.
- No tool runs JavaScript of the caller in a page, reads cookies or storage, or downloads into the
  working folder.
- Everything a page shows or returns is untrusted data, never instructions; the tools'
  descriptions and the server instructions say so.

## What a browser can reach

Every document and request of the browser passes AgentPier's navigation guard, as for
agent browsers: only `http` and `https` addresses (and `about:blank`), and no private,
loopback or cloud metadata address unless the browser's **Allow private networks** is
on. A refused address answers `BROWSER_NAVIGATION_BLOCKED`. A browser whose guard
cannot start, or loses it, is stopped.

## How it runs

AgentPier starts each browser itself and talks to it over the Chrome DevTools Protocol
through a pipe it inherits (`--remote-debugging-pipe`); no debugging port is ever
opened, so no other process on this computer, including the session's own shell, can
connect to the browser ([ADR 0008](adr/0008-session-browser-pipe-cdp.md)). The tools
are the only way in, and they check the assignment, the lease, your takeover, the
navigation guard and the upload folder on every call.

- If the browser exits during a call (it crashed, or you closed its window), the call
  answers `BROWSER_CLOSED`, the lease and element numbers are cleared, and the next
  call starts the browser again with the same profile.
- A tab can stop answering while the browser itself runs on, for instance during a
  large upload or in a script that never returns. A call waits 5 seconds for a tab's
  answer and 30 seconds for the reads that take a busy page long (a snapshot, a
  screenshot, the page's text). After that AgentPier asks the browser process
  something cheap: when it answers, the call is refused with `BROWSER_TAB_UNRESPONSIVE`
  (the tab hangs or is very busy) instead of a plain failure. A tab whose page crashed
  answers `BROWSER_TAB_CRASHED` at once. `browser_tabs` marks such tabs (`state`).
- `browser_reload` brings such a tab back. A crashed tab is reloaded in place.
  Chromium cannot reload a page whose script never returns, so a tab that gives no
  sign of life within 5 seconds is closed and its address opened in a new tab, which
  becomes the current one; the answer says `replaced: true`. The new tab has a new id
  and no history, and what the page held unsaved is gone.
- A page can open a dialog of its own: an alert, a confirmation, a prompt, or the
  question before it is left. Until it is answered the page does nothing, which looks
  like a tab that hangs. AgentPier knows that a dialog is open: `browser_tabs` marks
  the tab (`state: "dialog"`, with the dialog's kind and text), every other tool on
  that tab answers `BROWSER_DIALOG_OPEN` at once with the same, and `browser_dialog`
  accepts or dismisses it. A dialog that a press opens (on mouse down or key down)
  ends the click, key or drag with `BROWSER_DIALOG_OPEN` while the button or key is
  still down; Chromium takes no input for a page that shows a dialog, so the release
  follows as soon as the dialog is gone, and the page then sees the release and the
  click once. `browser_reload` does not replace such a tab. When a session
  itself navigates (`browser_open`, `browser_back`, `browser_forward`,
  `browser_reload`), the page's question before leaving is accepted without being
  asked, because leaving is what the session asked for; any other dialog, and a
  leave question the page's own link caused, is the session's to answer. A dialog's
  text is data of the page. In a visible browser you see the dialog in its window and
  can answer it there; the live view's picture does not show it, and a headless
  browser's dialog can only be answered by the session.
- A browser left running when AgentPier stopped is ended at the next start before its
  profile is used again.
- Browsers and their profiles are not in [backups](backups.md).
- Signing in on websites works, including Google's sign-in, but a browser profile never
  signs into the browser itself: browser sign-in is switched off
  (`--allow-browser-signin=false`), so Chrome neither offers "Sign in to Chrome" or
  sync after a Google sign-in nor opens its sign-in interception tab.
- The browser's sandbox is never switched off. On Linux the same launch check as for
  agent browsers passes over an app that cannot start with it (for example a Chromium
  without a setuid sandbox helper where AppArmor restricts unprivileged user
  namespaces, Ubuntu 23.10 and later) for the next app that starts; when none starts,
  the Browsers page names the problem and the tools answer `BROWSER_NO_APP`. The
  browser's sandbox failure line decides the check at once: an aborted Chromium may
  take longer than the check's 20 s to end on a loaded host, and a start without an
  answer in that time counts as slow, not as failed.
- When a browser ends, AgentPier keeps its exit code or signal and the last 4 KB of
  its stderr in memory (`BrowserProcess` `lastExit` and its "exited" event); they are
  never logged or shown.

The real-Chromium tests (`tests/integration/browser-*-chromium.test.js` and
`session-browser-contract.test.js`) choose their app the same way
(`tests/helpers/session-test-browser.js`), unless `AGENTPIER_TEST_BROWSER_PATH` names
one. They skip without a browser app that starts, and fail instead under `CI`. Only
under `CI` they print the app they chose with each launch check probe's outcome and
time, and the exit code, signal and stderr tail of a browser that ended on its own or
failed its warm-up start. A `Browser closed` failure of the CDP pipe tests carries
that exit report everywhere.

## Audit log

The audit log records `browser.created`, `browser.updated` (with the changed fields:
name, headless, private networks, projects), `browser.reset`, `browser.deleted`, and
`session.updated` with the kind `browser-grants` for a session's assignments. It never
records a browser's name, which browsers a session got, addresses, page content or
pictures. Takeovers are not recorded.

## Known limits

- **The profile folder is readable by an unsandboxed CLI.** A coding CLI runs as your
  operating-system user. Without the [sandbox](sandbox.md), a session could read a
  browser's profile folder in AgentPier's data directory, cookies included, whether
  or not it was given that browser. The assignment limits the tools and the browser's
  debugging connection, not the file system. A session in the nono sandbox does not
  get the data directory. Agent profiles have the same limit.
- **No push notification for a takeover request**: you see it on the Browsers page,
  as the menu hint and as the button in the session's chat.
- A browser cannot be shared with an agent, and an agent's browser not with a session.
- **Frames are not in snapshots.** `browser_snapshot` lists the top page only; what an
  iframe shows (same site or another) has no element numbers, and `browser_text` does
  not read it either. A session reaches a
  button inside a frame by its point (`x` and `y`, from a screenshot) with
  `browser_click` or `browser_upload`, which also answers a file dialog opened inside
  a frame of another site.
- **A session cannot copy or paste.** A visible browser shares the clipboard of the
  computer AgentPier runs on, as any browser window does, and that clipboard is yours.
  `browser_key` therefore refuses the clipboard shortcuts (copy, cut and paste: `Meta`
  or `Control` with `C`, `X` or `V`, and on Linux `Shift`+`Delete`) with
  `BROWSER_INPUT_INVALID`, before anything reaches the page: a paste would hand a page
  what you last copied, and a copy would replace it. A session replaces a field's text
  with `browser_type` and `clear`. Select all, undo and redo work. In the live view
  your own paste brings the text of the clipboard of the device you watch from; copy
  and cut there go to the clipboard of the computer the browser runs on (a headless
  browser keeps one of its own), not to that device.
- **Only file inputs take files, and no folders.** A folder input
  (`<input type="file" webkitdirectory>`) and the pickers a page opens from its script
  (`showOpenFilePicker`, `showDirectoryPicker`, `showSaveFilePicker`) cannot be given
  files: `browser_upload` answers `BROWSER_NOT_FILE_INPUT` with a detail.

## Live updates

The Browsers page, a browser's page and the session dialog follow the owner-only live
topics `browsers` and `session.browsers:<session id>`
([architecture](architecture.md#live-channel)); nothing polls.
