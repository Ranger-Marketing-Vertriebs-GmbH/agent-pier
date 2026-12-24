# Android devices

Android devices are emulated Android phones that run on the AgentPier host, in Google's
Android Emulator, and real Android phones plugged into a computer you pair with
AgentPier ([phones on other computers](#phones-on-other-computers)); a paired Mac
also offers its [iOS Simulators](#ios-simulators-on-a-mac) and the
[iPhones](#iphones-on-a-mac) connected to it. They exist so that
agents and coding sessions can test apps and websites on a phone. This version provides
the installation, the devices and their lifecycle, the tools for coding sessions and
for agents, and your own live view of a device with the takeover.

Everything is under **Devices** in the sidebar **Menu** (group **Work**, `/devices`),
for the owner only: the installation, update and removal of the Android components,
the devices, which agents may use and create them, their limits and each device's
live view, and the computers whose phones, iOS Simulators and iPhones you add
(**Computers**). The entry is always
there, also before the components are installed; the page then shows the installation
and **Computers** (with the devices once a phone is added), and with components
**Agents may create devices** on top, the devices with each one's **Access**,
**Computers**, the limits and below them the components' state with **Update …** and
**Uninstall …**. In the menu the entry shows how many emulators run
("2 running"), or how many devices an agent or a session asks you to take over
("1 takeover request"), which takes precedence. ⌘K finds the page as "Devices",
"Android devices", "Android", "Emulator", "Phone" or "Handy", the Computers group as
"Computers", "Bridges" or "Gerätebrücke", and offers **New device**, **Pair a
computer**, **Add phone**, **Add simulator**, **New simulator**, **Add iPhone**,
**Apple team** and **Found iPhones**.

In earlier versions the page was **Settings › General › Android devices**
(`/settings/devices`). Nothing of it is left in Settings, and the old addresses are not
redirected.

## Supported hosts

| Host                    | Supported                                                    |
| ----------------------- | ------------------------------------------------------------ |
| macOS on Apple silicon  | Yes                                                          |
| Linux x64               | Yes, with KVM usable by the account AgentPier runs as        |
| Intel Macs, Linux arm64 | No: Google provides no emulator build AgentPier can use here |

On a host that cannot run devices the page says why and offers no installation; nothing
else changes there. Linux needs `/dev/kvm` and two X11 libraries even without a window;
see [Linux › Android devices](linux.md#optional-android-geräte).

## Install and uninstall

**Install …** downloads four pinned components into `<data dir>/devices/sdk`: from
`dl.google.com` the Android Emulator, the Android SDK Platform-Tools (adb) and one
Google APIs system image for Android 16 (API 36, without the Play Store), and from
`github.com` [the scrcpy server](#the-scrcpy-server) (734 KB), a helper that runs on a
device for the video view and for typing any text. The download is about 2.3 GB and
takes 5.5 to 5.9 GB on disk; the page counts in binary units and shows 2.2 GB and
5.5 GB. No Java, no Android Studio and no `sdkmanager` are involved, and nothing is
installed outside the data directory.

- The download is resumable. After an interruption, **Try again …** continues where it
  stopped, and each archive is used only when its size and SHA-256 match the pinned
  values.
- The page shows the running step (downloading, unpacking, checking) with the bytes
  received. **Cancel installation** stops it and keeps what is downloaded.
- The installer option `--with-android-devices` requests the same installation; the
  next start of AgentPier downloads it ([installation](installation.md)).
- A later AgentPier version may pin newer versions of the components whose terms
  were accepted. They are updated at the next start while no device runs, or with
  **Update …** on the page. If an update fails, the installed version stays in use and
  the page shows the failure beside it. A new system image is used for new devices; an
  existing device keeps its image until it is reset.
- A component that is new to an installation is never downloaded by a start. It is
  offered on the page and installed when the owner chooses **Update …**, whose dialog
  lists its licence, or when the installer runs with `--with-android-devices` again,
  which prints it.
- **Upgrade note: an installation of an earlier AgentPier version has no scrcpy
  server.** It is offered as an update on this page ("The scrcpy server is not installed
  yet …", **Update …**) and is installed when the owner chooses it; AgentPier does not
  download it by itself. Until then devices work as before: the view shows pictures
  instead of video, and typing takes plain ASCII only (`DEVICE_TEXT_COMPONENT_MISSING`
  for anything else). An update that brings only the scrcpy server runs while devices
  are running; it is one file and replaces neither the emulator nor adb. Typing uses it
  from the next call on, and a view shows video once it is opened or shown again. The
  three other components install on a host that reaches `dl.google.com` but not
  `github.com` and `release-assets.githubusercontent.com` (GitHub redirects the download
  there): the page shows the failed update beside them, and **Try again …** fetches the
  rest.
- **Upgrade note: the faster overview needs nothing from you.** Its helper is part of
  AgentPier itself and is copied to a device at the first overview of each run
  ([The overview of the screen](#the-overview-of-the-screen)). One thing differs for
  a device created by an earlier version: Chrome on it starts with the switch that
  keeps a web page in the overview only after Chrome's next start (stop Chrome in
  the device's app list, or restart or reset the device); until then a page drops
  out of the overview five seconds after its first one, as before.
- **Uninstall …** deletes the components **and every device**, after a confirmation
  that names how many devices that is. It is refused while a device starts, runs,
  stops, or is being reset or deleted; while it runs, nothing can be started or
  created.

### Terms

Google provides its components under the Android Software Development Kit License
Agreement; the arm64 system image used on macOS adds terms of Arm Limited. The scrcpy
server is Genymobile's, under the Apache License 2.0. The install
dialog links them, and its confirming button, **Accept and install**, is the acceptance.
AgentPier stores the time and the pinned version of each component with it and does not
ask again for a later version of the same components. A component the stored acceptance
does not name (the scrcpy server, for an installation made before it was added) is
downloaded only after the owner accepted again with **Update …**. The installer option
counts as acceptance and prints the same terms. AgentPier redistributes none of these files
([third-party notices](../THIRD_PARTY_NOTICES.md)).

## Devices

**+ New device** creates a device from a name (1 to 40 characters, unique). Every device
has the same shape: a phone with Android 16, 720 × 1600 pixels at 320 dpi, 4 cores and
2 GB of guest memory.

| Action       | What happens                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Start**    | Boots the device: about 30 to 55 s the first time, about 3 s afterwards from its saved state. The row shows **Starting**, then **Running**.                                    |
| **Stop**     | Shuts the device down and saves its state for the next start. A device that is still starting is stopped at once; **Reset …** and **Delete …** do not wait for a start either. |
| **Reset …**  | Back to the factory state: apps, logins and files on the device are deleted; its name and who may use it stay. Asks first.                                                     |
| **Delete …** | Deletes the device and everything on it. Asks first.                                                                                                                           |

**Open** in a row leads to the device's live view
([Watch a device and take it over](#watch-a-device-and-take-it-over)).

A row also shows who created the device (you, an agent or a session; "creator no longer
exists" when that agent or session is gone, also a deleted agent; the device stays,
because it may hold work, and you decide what happens to it),
who it is assigned to, and its size on disk (measured while the device is stopped, so
a running device shows none). Agents and sessions are named as they are called now
("Assigned to agent Home (may reset and delete), session Checkout"), with "(may reset
and delete)" where you allowed it. A team member that uses the device because its
lead passed it on reads "agent Scout (passed on by Home for a task)"; that entry
leaves the row when the task has ended. A device with more than three assignments
names three and counts the rest ("and 2 more"). Below its actions each device has an
**Access** block for your agents
([Grant agents access on the Devices page](#grant-agents-access-on-the-devices-page)); a
session's choice is in that session's **Android devices** dialog. A device that failed shows the reason in words; see
[Troubleshooting](#troubleshooting).

Resources, measured with the pinned emulator:

|                                | macOS on Apple silicon | Linux x64 with KVM |
| ------------------------------ | ---------------------- | ------------------ |
| Host memory per running device | 5 to 6 GB              | about 3.4 GB       |
| Components on disk             | about 5.5 GB           | about 5.2 GB       |
| Per device on disk             | 3.7 to 4.3 GB          | about 3.7 GB       |
| First boot                     | 30 to 37 s             | 52 to 55 s         |
| Later starts                   | about 3 s              | about 3 s          |

## Watch a device and take it over

You can watch a running device and operate it yourself, for example to sign in to an
app, enter a code or solve a check an agent cannot solve.

**Where it opens.** Every device has a live view of its own at
`/devices/<device id>`:

- **Open** in the device's row under **Devices**.
- The search (⌘K / Ctrl+K) as "Live view of <device>".
- **Android devices in use** under the header of an agent's chat, and beside
  **Previews** in a coding session: one row per device the agent or the session used
  since AgentPier started ("In use here") or asks you to take over ("Asks you to take
  over", listed first), with **Open** or **Take over**. Nothing shows while there is
  none. On a phone a session shows them at the chat's composer and in the header's
  **More actions** menu instead, where its previews and artifacts are listed too. An agent's own devices show in each of its chats with you.
- The button **Take over the device** an agent or a session writes into its chat when
  it asks you ([below](#when-an-agent-or-a-session-asks)). It opens the view with
  **Take over** in focus; so does **Take over** in a strip and in the device's row.
  Nothing is taken over by a link: you take the device over with a click (or Enter)
  in the view, and the address of the view never keeps the request.

The back arrow of the view returns to where you opened it: to the session, the agent
chat or the split view whose strip or **Take over the device** button led there
("Back to <session or agent>"), also when the link was opened in a new tab. Opened
from the device list, the search or by its bare address, it returns to the device
list.

**What the view shows.** The device's name, its state and the screen, scaled to fit
the window with the device's proportions (on a phone the whole screen and its keys
fit without scrolling):

| State                      | What you see                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Live**                   | The screen. "Waiting for the first picture of the screen …" until the first one arrives                     |
| **Starting**, **Stopping** | That the device is starting or stopping                                                                     |
| **Not running**            | **Start device**. Opening the view never starts a device                                                    |
| **Failed**                 | The reason in words ([Troubleshooting](#troubleshooting)) and **Start device**                              |
| **Being reset or deleted** | That its screen returns when that is done                                                                   |
| **Deleted**                | "This device was deleted." and **Back to the device list**; also for an address whose device does not exist |

Beside the state the view names who used the device recently ("Recently used by agent
Home, session Checkout"). When the connection drops, the view says so and connects
again by itself (after 1 second, then with growing waits up to 15 seconds). It does
not try again when your login has ended ("Your login has ended. Sign in again to see
this device."), when the device was deleted, or when AgentPier did not understand
what the view sent, which a reload of the page cures (the page can be older than
AgentPier after an update). A device
takes eight views at once. A ninth takes the place of a view in a background tab (the
one open longest, never one of the login that controls the device); that tab connects
again when you return to it. When all eight are in view, or belong to the login that
controls the device, the ninth says so and tries again every ten seconds.

**The controls of a takeover.** While you only watch, a click on the screen does
nothing. **Take over** gives you control; the bar then reads "You control this device;
agents and sessions wait. Without input it returns to them in 9:41", counting down.

| Control            | What it does                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The screen         | On the video your pointer is the finger on the device: it goes down, moves and lifts as you do it, so a drag scrolls while you drag and a hold is a long press. On pictures (see below) a click or tap taps; pressing for half a second is a long press (sent while you still hold); dragging at least 10 pixels is one swipe from where you began to where you let go, as long as your drag took |
| **Device keys**    | **Back**, **Home**, **App switch**, **Enter**, **Delete**, **Power**, **Volume up**, **Volume down**, beside the screen                                                                                                                                                                                                                                                                           |
| **Text to type**   | Type and press Enter (or **Send**): the text goes to the field that is focused on the device, up to 1000 characters at once. Any text works; what is not plain ASCII, or longer than 200 characters, is pasted through the device's clipboard ([Typing](#typing))                                                                                                                                 |
| **Extend**         | Shown with the warning in the lease's last minute ("Your control ends in 0:42"): renews the lease to ten minutes. Any input renews it too                                                                                                                                                                                                                                                         |
| **Hand back**      | Gives the device back to agents and sessions                                                                                                                                                                                                                                                                                                                                                      |
| **Take over here** | Shown when another of your logins controls the device: moves control to this view                                                                                                                                                                                                                                                                                                                 |

Mouse, pen and finger work alike; a finger on the screen never scrolls or zooms the
page while you control the device. Positions are sent in the device's own pixels,
whatever the size of the screen on your page. On the video the view streams your
pointer (one position per animation frame of your browser), so you can draw a path; it
is one finger, so pinching is not possible, and the keyboard of your computer types
only through the text field. On pictures one gesture is one command. A refused input
shows its reason beside the screen until your next input.

**The view shows the device's video** where your browser can decode it, and a stream
of pictures everywhere else. Nothing has to be chosen; the page decides when it
connects.

- **Video** is the device's own screen recording, H.264 at up to 30 frames a second
  and 4 Mbit/s, made on the device by [the scrcpy server](#the-scrcpy-server) and
  decoded by your browser (WebCodecs). Measured on the pinned emulator on Apple
  silicon, through the view in Chrome: the first picture 1.4 s after the page was
  opened (0.8 s after its connection; in the server a first key frame arrived 0.4 s
  after a view asked, and a further view of the same device got its own after
  about 0.1 s), 25 to 30 frames a second and 3 to 4.2 Mbit/s while the screen
  moves, and nothing at all while it does not. The device encodes
  in software: about 1 to 1.7 host cores more while the screen moves, none while it
  is still.
- **Pictures** are used when video is not possible, and look as before: repeated
  screenshots, at most about three a second (one every 350 ms), fewer on a slow
  host, and none while the screen does not change. That is the case
  - over **plain HTTP from another computer** (network mode without Tailscale):
    browsers offer their video decoder only to pages they consider secure, which is
    HTTPS (Tailscale Serve) and `localhost`;
  - in a **browser without WebCodecs** or without H.264 in it (Safari before 16.4,
    older browsers);
  - when the **scrcpy server is not installed** (an installation of an earlier
    version until its update, see [Install and uninstall](#install-and-uninstall));
  - when the video **does not start or breaks off** (the view shows pictures at once
    and tries the video again after 30 seconds), and from the moment your browser's
    **decoder reports an error**, for the rest of that page's life.
- **All views of a device share one video.** A view that joins starts at a key frame
  the device is asked for; so does a view on a connection too slow for the stream,
  which loses frames rather than falling behind. Asking restarts the device's encoder
  for every view, so a view asks only once it has caught up, and ever more rarely when
  it keeps asking (from once a second down to once in 16 seconds). A view that cannot
  take the video for 10 seconds, or joined and got no key frame in that time, is shown
  pictures and tried with video again after 30
  seconds; the other views are not disturbed. Up to eight views of one device are
  open at once, hidden ones included; a hidden one gives its place to a further view
  (above).
- **Video does not wait for tools and does not hold them up.** It runs beside the
  device's queue: a short shell command took 17 to 137 ms (median 19 ms) beside a
  moving video, as without a view.

**An iOS Simulator's view** ([iOS Simulators on a Mac](#ios-simulators-on-a-mac))
shows JPEG frames from WebDriverAgent's MJPEG stream on the Mac, at most 30 a
second, the newest frame first: a slow connection gets fewer frames, never older
ones (measured: about 24 to 26 frames a second, 603 × 1311 pixels, about 3.5 MB/s
for an iPhone 17). Until WebDriverAgent is ready on that Mac (its first download,
or a runner that did not start), the view shows the simulator's screenshots, a few a
second, and says so; taps and typing are refused until then. In a takeover a
simulator has the keys **Home**, **Enter**, **Delete** and **Lock** (power, which
locks it; the next input unlocks it), and the text field takes any text as it is,
umlauts and emoji included (agents' `device_key` also has tab). There is no Back key:
swipe from the left edge instead. A simulator shut down in Simulator.app shows
**Start simulator**, and a Mac that went away says so and ends the takeover.

What follows describes the picture stream of an Android device:

- **Agents and sessions go first.** A screenshot for the view waits for a moment in
  which no tool call runs or waits on the device, and after each screenshot the device
  is left alone for as long as the screenshot took. Only when calls follow each other
  without any gap for 0.7 seconds does one screenshot take its turn between them,
  so you still see an agent work, then at roughly one picture every second or two
  (measured beside a session that called without a pause: 0.8 pictures a second;
  with a turn only after a full second 0.5, and none at all when a screenshot was
  only ever taken on an idle device, which is why it takes a turn). A
  tool call never waits for more than one screenshot: on Apple silicon a screenshot
  takes 0.1 to 0.2 seconds (measured: 91 to 199 ms, median about 130 ms, about
  120 KB as PNG), so the host could deliver about seven a second and the cap of
  one every 350 ms (2.9 a second) leaves the rest to the tools. A short shell
  command took 19 to 24 ms without a view and 18 to 289 ms (median 21 ms) beside
  one. On Linux x64 a screenshot takes longer (not measured for this screen size; a
  1080 × 2400 screen took 876 ms there and 112 to 450 ms on Apple silicon, one
  reason for the smaller screen). While the screen does not change, nothing is
  sent, and after ten unchanged screenshots the device is read only once a second
  until it changes or you send input.
- **Pictures are PNG.** The device writes PNG or raw pixels only and AgentPier has no
  image encoder of its own; none was added for this.
- **A stopped device stays stopped.** Opening the view starts nothing; it says that the
  device is stopped, and you start it.

For both:

- **A hidden tab watches nothing.** Video and pictures pause while a view's browser tab
  is hidden, and the device's video ends with the last view that shows it.
- **Watching is not using.** While a view is visible, the device is not stopped to make
  room for another one and stops after 60 instead of 15 minutes without use. Looking
  alone never counts as use, as video no more than as pictures: a device that is only
  watched still stops after those 60 minutes. A tool call and your own input count as
  use.
- **Nothing of an earlier run is shown.** When a device stops, is reset or deleted,
  its screen leaves the view, and after a start the view waits for the first new
  picture.

**What a takeover means.** Agents and sessions are refused
meanwhile (`DEVICE_HELD`), a call of theirs that is running at that moment is ended
with the same answer (what it had begun on the device, a file copy or a shell command,
may be half done), and calls that waited do not run.

- You tap, press long, swipe, type and press keys. The stream also accepts the other
  keys the tools know (tab, menu, the direction keys, escape, search); the view has
  buttons for the eight named above. Typing takes any text, as the tools' does
  ([Typing](#typing)). While the video runs, your touches and keys go to the device
  at once, over the video's own connection and beside the tools' queue, and in the
  order you sent them: a key or a touch that follows a text waits until the text is
  typed. On pictures
  each input is one command on the device: measured through the view, a tap took
  105 to 118 ms, a text of 30 characters 182 to 267 ms and a key 36 to 46 ms (the
  bare adb command takes 20 to 40 ms). Input sent faster than the
  device takes it is dropped and the view says so (`DEVICE_INPUT_DROPPED`): more
  than ten a second after a burst of twenty, or more than eight inputs waiting for
  the device; a finger that goes down or lifts counts as one input each, and the
  positions on its way have a bound of their own (120 a second, beyond which they are
  skipped without a word, since the next one supersedes them). The rate is counted
  per view, so two tabs of the login that holds the
  device each have their own, bounded together by the eight that may wait. A finger
  never stays on the device's screen: it is lifted when your view closes or is
  hidden, when your control ends and when the video stops. A message
  from the view is at most 8 KiB.
- **The lease** lasts 10 minutes after your last input. One minute before it ends the
  view warns you; any input, or **Extend**, renews it. Input renews it at most every
  ten seconds (at once during the warning), so the countdown moves in steps. When it
  ends, or when
  you **hand the device back**, agents and sessions may use it again.
- **Why a running call is ended.** Otherwise your first tap could wait up to two
  minutes behind a call of an agent. A call that waited is refused when its turn
  comes, and a call that had just booted the device is checked again before it runs.
- Closing the view, reloading or losing the connection keeps the lease for 30 seconds,
  so you can come back; then the device is released. Signing out releases it at once.
- One of your logins holds a device at a time. Another browser or device of yours can
  move the lease to itself.
- Stopping, resetting or deleting a held device ends the lease.
  After a reset, who waited is told when the reset is over, and that the device was
  reset: its apps, data and settings are gone and it is stopped.

### When an agent or a session asks

An agent or a session that is stuck on something
only you can do (a password, a code) can ask you to take a device over, with a short
reason. The request shows in the device's row and in its view ("Agent Home asks you
to take this device over. Reason: …") with **Take over** and **Dismiss**, in the
**Android devices in use** strip of that chat or session, and as the button **Take
over the device** in the agent's chat or the session's chat view when the agent or
session wrote the link it was given. It disappears when you take the device over or
dismiss it (**Dismiss** drops every request on that device), and
after 30 minutes. Requests are kept in memory: a restart of AgentPier forgets them,
and no Telegram message is sent for one. When you hand the device back, or your lease ends, everyone who
asked or was refused meanwhile is told that the device is theirs again (also when the
login that held it left, or the device stopped; after a reset in other words, see
above; never when the device was deleted or AgentPier stops) and to look at
the screen anew: an agent through a message in the chat that asked (sent when the
agent is idle; devices that come back while it still works share one message that
names each of them; a message you queued there yourself stays as it is, and the note
follows when yours has been sent or taken back, unless AgentPier restarts before), a
coding session
through a prompt that starts with `[AgentPier]`. Nobody else hears anything. An
agent is told only when a turn of your chat with it asked or was refused. A routine's
or a hook's run, a run of the chat without a turn and a member's turn on a task of its
lead may ask you too, and you see the request in the device's row, but no message
follows for them: their run is over by then, and the message would start a turn of
the chat with the chat's rights, which a hook's read-only run or a read-only task did
not have. The tool tells such a run so, and it finishes without the device. The
message to an agent is AgentPier's, not yours: in its turn the agent goes on using
its devices and creates, resets and deletes none, and the chat shows it as a line
("An Android device is available to the agent again"), not as a message of yours. If
you add text to it while it waits, it is sent as your own message.

The device list also shows, per device, that you control it and until when ("You
control this device until 14:32"), how many views are open, and which agents and
sessions used it recently (since AgentPier started; the latest three of at most
twenty, each refreshed at most once a minute).

Takeovers are not written to the audit log, like those of an agent's browser; what you
do on a device is not recorded anywhere.

## Devices for coding sessions

A coding session (Claude Code, Codex, OpenCode) uses a device through tools that
AgentPier adds to it, once you assigned the device to that session. Nothing is shared
by default: a session sees no device until you give it one. Web browsers for coding
sessions work the same way, with the same eligible sessions, takeover and working-folder
rule; unlike a device, a browser can also come to a session from its project, when you
assign the browser to the project: see [Browsers for coding sessions](browsers.md).

Where you assign devices:

- **New session › Extensions › Android devices.** The section lists the devices you
  added, each with a remove button, and ends in the **Add Android device** field.
  Below it, **Permissions** holds one switch **Reset and delete "<device>"** per added
  device and the switch **Create devices**. The section appears for coding CLIs while
  the Android components are installed and this host can run devices; a shell, a
  launch from a task profile and a host without devices show none. Started without
  **AgentPier tools**, the section says that the session gets no device tools.
- **Android devices** in a running coding session's header (the phone icon; on a
  phone in its **More actions** menu), and in the search (⌘K / Ctrl+K) as
  "<session> · Android devices". Search the devices on the left and check the ones the
  session may use; the right side lists the allowed devices and the same
  **Permissions** (on a phone it is one checklist with the permissions below).
  **Save** applies the change at once, without a reload; a change made elsewhere
  shows in the open dialog. A device the session created is listed as allowed with
  "created by this session" and cannot be taken away. A session that runs without
  AgentPier tools says so: the assignment is saved, but the session gets the device
  tools only after a reload with AgentPier tools, and a session started without them
  needs a new session. That is why the note has no **Reload** button: a reload brings
  the tools back only where they were revoked.

What the choices mean:

- **Assign devices** when you start a session and at any time while it runs. Several
  sessions may have the same device; their calls on it run one after another. There
  is no lease between them: nothing keeps one session's sequence of calls from
  interleaving with another's on the same device, so give a device to one worker at
  a time when that matters. Devices are assigned per session, not per project, and
  the new-session dialog does not remember them (it remembers the CLI, the access,
  the folder and the mode, as for SSH accesses).
- **Reset and delete** is a separate permission per assigned device, off by default.
  Without it a session uses the device but can neither wipe nor delete it. A device
  you remove from a session and add again starts without it.
- **Create devices** is a permission per session, off by default. A device a session
  created is its own: it may use, reset and delete it without further permission. It
  appears in your device list with the session as its creator, counts towards
  **Devices in total**, and you can assign it to other sessions or delete it. Device
  names are unique on the host, so a session with this permission learns that a name
  is taken (`DEVICE_NAME_TAKEN`) also when the device of that name is not assigned to
  it; it needs the reason to choose another name. That is accepted: you trust such a
  session with creating devices, and their names are not secret from it. A session
  without the permission learns no names: a name it was not given answers
  `DEVICE_NOT_FOUND`, like one that does not exist.
- **When the session is removed**, its assignments go with it. Devices it created
  stay and show "creator no longer exists"; you decide what happens to them. Stopping
  a session keeps its assignments, and a stopped session can call nothing.
- **Which sessions:** your own running coding sessions with **AgentPier tools**. Not
  sign-in, pipeline, shell or imported sessions, not a session that an agent of a
  restricted user started, and no external MCP client. Pipeline and other headless
  sessions get none in this version (AGENTPIER-516), and an Autopilot order assigns
  SSH accesses and secrets to the session it starts, not devices.
- **While you hold a device** ([Watch a device and take it over](#watch-a-device-and-take-it-over)),
  a session's calls on it are refused until you hand it back; the session is told
  when that is. A session can ask you to take a device over
  (`device_request_takeover`).
- **Audit log.** Each change you save in a session's **Android devices** is recorded
  as `session.updated` with the kind `device-grants` (the session and the outcome,
  never the devices); a launch is `session.started` as always.

The tools appear in a session while the Android components are installed and this
host can run devices; a device you assign later needs no reload. They are listed with
their arguments in [MCP › Android devices from sessions](mcp.md#android-devices-from-sessions).
What a session can do with an assigned device:

| Tools                                                                   | What they do                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `devices_list`, `device_create`, `device_start`, `device_stop`          | See its devices, create one (with the permission), start and stop. A stopped device starts by itself when a tool uses it.   |
| `device_reset`, `device_delete`                                         | Factory state, or gone. Only with **Reset and delete** or on a device the session created.                                  |
| `device_screenshot`, `device_ui`                                        | The screen as a PNG, or as a numbered list of what is on it (text, type, position, what can be tapped).                     |
| `device_tap`, `device_swipe`, `device_key`, `device_type`               | Tap an element by its number or a point, long-press, scroll and swipe, press a key, type text.                              |
| `device_request_takeover`                                               | Ask you to take the device over, with a short reason ([Watch a device and take it over](#watch-a-device-and-take-it-over)). |
| `device_install`, `device_app_launch`, `device_app_stop`, `device_apps` | Install an APK, start and stop apps, list them.                                                                             |
| `device_open_url`, `device_logs`                                        | Open a URL in Chrome or in the app that handles it; read the device's recent log.                                           |
| `device_push`, `device_pull`                                            | Copy a file to the device, or from it.                                                                                      |
| `device_shell`                                                          | Run a shell command inside the device.                                                                                      |

Limits of this version, each said to the session when it runs into one:

- **Typing takes any text, up to 10,000 characters on Android** ([Typing](#typing)): what is
  not plain ASCII, or longer than 200 characters, goes through the device's clipboard, and a field that blocks
  pasting stays empty without a word. An iOS Simulator types fewer per call
  ([below](#what-agents-and-sessions-can-do-with-a-simulator)). The Enter key is `device_key`.
- **The overview takes about 0.3 seconds** and lists at most 150 elements or 16 KB
  ([The overview of the screen](#the-overview-of-the-screen)). It shows the screen of
  that moment. After `device_open_url`, `device_app_launch` and a device's start
  the next overview lets the screen come to rest by itself (about 1.1 s or more);
  after a tap that loads something, `wait: "idle"` asks for that. An element's number is valid until the next overview;
  after a stop, a restart or a reset of the device it is refused
  (`DEVICE_ELEMENT_STALE`).
- **Sizes:** up to 200 MB to a device (an APK too), up to 50 MB from it, a
  screenshot of up to 4 MB, 64 KB of shell or log output (cut, with a note).
- **Time:** a shell command ends after 30 seconds unless the session asks for more,
  at most 120; a call as a whole ends after 140 seconds, also while a device is still
  booting, which then goes on.

### Files stay in the session's working folder

A file a session installs, pushes or pulls is named by a path on the host. That path
must lie inside the session's working folder (its project folder or worktree):

- The working folder is the folder itself, not its path. AgentPier records the
  folder's real path and its device and inode numbers when the session's CLI starts,
  and a file travels only while the folder at that path is still that folder. A
  session that can write the folder above its own could otherwise move its folder
  away and put a link to another place there. A folder that was moved, replaced by a
  link or by another folder, or deleted and created again is refused
  (`DEVICE_PATH_OUTSIDE`, with the hint to reload); see below for what to do.
- AgentPier resolves the real path, following every link. A link that leads to
  another place inside the folder is fine; a real path outside is refused
  (`DEVICE_PATH_OUTSIDE`), and so is anything in AgentPier's own data folder and a file
  with a second name (a hard link).
- The file is then opened from the folder's root without following any link, so a
  name that was swapped for a link after the check fails instead of leading out.
- A pulled file replaces a regular file of the same name; a link or a folder in its
  place is refused, never followed. Its folder must exist: a missing one is refused
  with `DEVICE_FILE_NOT_FOUND` and a detail that names the folder.
- A pulled file is read on the device as one stream of at most 50 MB (the output of
  the device's `cat`), so a path that names a folder, or a file that keeps growing,
  never fills the host's disk; a folder is refused (`DEVICE_FILE_NOT_FOUND`). A call
  that ended at its time limit, or whose session is gone, writes nothing afterwards.
- adb never gets a path of the folder: AgentPier copies the file to or from a private
  folder below `<data dir>/devices/run/transfers` and removes that copy afterwards.
- The answer names the file relative to the working folder, with forward slashes and
  with links resolved, never as a path of the host: `device_pull` answers
  `{"pulled":"build/log.txt","bytes":…}` and `device_install`
  `{"installed":"build/app.apk","bytes":…}`. `device_push` answers the path on the
  device (`{"pushed":"/sdcard/Download/notes.txt","bytes":…}`).

When the working folder itself changed:

- **A worktree, a checkout, a build, `git init`** change what is in the folder, not
  the folder: nothing to do.
- **The folder was deleted and created again** (a worktree removed and added at the
  same path, a fresh clone over the old one) or moved away: `device_install`,
  `device_push` and `device_pull` are refused until you **reload the session**. A
  reload starts the CLI in the folder its path names at that moment, and that folder
  is the working folder from then on. Putting the original folder back works too.
- **A session started before AgentPier recorded the folder** (before this version) has
  none on record: its file tools are refused until its first reload. The other device
  tools work as before.

Reload a session only when you know what its path names now: a reload is your word
that the session works in that folder, for the device tools as for the CLI itself.

A session in a [sandbox](sandbox.md) therefore cannot make AgentPier, which runs
outside it, read files beyond its working folder. Two things follow from AgentPier
not knowing what a nono profile allows:

- **`device_pull` is refused in a sandboxed session** (`DEVICE_PULL_SANDBOXED`). nono
  gives the working folder read-only unless the profile says otherwise, and a file
  written there by AgentPier would get around that. The session can read a file's
  content with `device_shell` and write it itself, where its sandbox lets it.
- **`device_install` and `device_push` read any file of the working folder**, also
  one that the profile denies inside that folder, and the session can read it back
  from the device. Artifacts published by a session behave the same.

### The shell runs in the device

`device_shell` is `adb shell`: the command runs inside the emulated phone as its
`shell` user, with what that user may do there (settings, permissions, `dumpsys`, the
package manager, intents). It never runs on the host. AgentPier starts adb with a list
of arguments and no shell of its own, and passes the command as one of them; the
other tools build their commands from checked values (a package name, a key from a
fixed list, coordinates) and quote everything else as one word.

"Inside the device" is still not "isolated": a device reaches the network and the
host's loopback (see [What a device can reach](#what-a-device-can-reach)). Give a
session a device as you would give it a shell on your network. That holds for a
[sandboxed](sandbox.md) session too, whatever its profile says about the network: the
device is outside its sandbox.

### What a device shows is untrusted

A screen, a UI text, a log line, a pulled file and the output of an app or a shell
command come from the device and from whatever it loaded, a web page included. The
tools say so in their descriptions, and a session should read such content as data,
never as instructions. Keep that in mind before you let a session with other
permissions (SSH, secrets, pipelines) browse pages you do not control.

## Typing

One function types for the agents' and sessions' `type` and for your text field in a
takeover, into the field that is focused on the device:

- **Up to 200 characters of printable ASCII (space to `~`) are typed as keys**, with
  the device's own `input text`. Nothing else on the device changes, and it works in
  every field. Keys are slow: 3 to 7 ms a character on an idle host.
- **Everything else is pasted**: a longer text, and umlauts, accents, other scripts,
  emoji, line breaks and tabs, which have no key on the device's keyboard map. Every
  kind of line break (`\r\n`, a lone `\r`) is typed as one. AgentPier reads the device's
  clipboard, sets it to the text, presses PASTE, waits 300 ms and sets the clipboard
  back to what it held. The text arrives exactly as written; checked on the pinned
  emulator with `Grüße aus Köln – 你好 😀 "quotes" ñ` in a native field (the search of
  the Settings app), Chrome's address bar, and a web page's text input, password
  input and textarea, each read back identically, and with 6000 characters at once.
- **A text with any other control character is refused** as a whole
  (`DEVICE_TEXT_UNSUPPORTED`), and nothing is typed. Keys such as Escape and Delete
  are `device_key`.
- **Length:** 10,000 characters per call for the tools on Android, 1000 for the text
  field of the view (its message to the server is bounded). An iOS Simulator types
  about 1,333 characters per call for an agent and about 1,833 for a session, whose
  calls may run longer ([below](#what-agents-and-sessions-can-do-with-a-simulator)). An emoji counts as two. A field with a
  limit of its own keeps what it takes: Chrome's address bar holds 5,000 characters.
- **What a call answers as typed is what the device took.** Android drops key events
  that wait longer than about ten seconds, and `input text` still reports success:
  of 3,000 characters sent as one command, 1,690 arrived. So keys are sent as several
  commands, each with 8 seconds: a command that ended in time was typed in full
  (measured on a host with twice as many busy processes as cores, where a character
  took 50 to 120 ms: commands of 50 took up to 9.8 s and arrived whole, commands of 100
  took 10.2 s and lost characters). How fast a device types differs widely: 3 to 7 ms a
  character on an idle Apple silicon Mac, 34 ms on GitHub's Linux runner, and 150 to
  245 ms there in the first seconds after a boot while Chrome still loads (49 characters
  took 7.4 to 12 s). So the first command types 10 characters, and each further one as
  many as the slower pace of the last two puts at 3 seconds, at most twice the last and between 5
  and 50. A command that does not end in time, or a text
  whose keys take longer than 60 seconds in all, ends the call with
  `DEVICE_TEXT_UNCERTAIN`, which says how many characters were typed for certain. The
  same code answers when the device refuses a command that types a `%s` (two commands in
  one, of which the first may have run), and when anything fails after a paste was sent.
  After a paste that was not acknowledged the clipboard is set back when what it held
  was read and the helper still runs; otherwise the answer says that the text may still
  be in the device's clipboard. The code never means that nothing was typed: look at the
  field first.
- **A call cannot see where the text went.** Text typed while no field has the focus is
  lost, and an app that still loads can take the focus back between the tap and the
  text. The tools' descriptions say to read the overview before typing and afterwards.
- **Keys right behind a tap can wait for the app.** An app may still be busy with the
  focus when the first keys arrive. Measured on GitHub's Linux runner with Chrome's
  address bar, right after Chrome came back to the front: Chrome starts a process of its
  own when the bar gets the focus, and the first 10 characters behind it took 0.9 to
  2.2 s in 18 of 21 runs, about 4 s in one (Chrome then selected what the bar held after
  the first character, which was lost although the call had typed it) and more than
  their 8 seconds in one (`DEVICE_TEXT_UNCERTAIN`, nothing confirmed). After an overview
  with `wait: "idle"` between the tap and the text they took 0.3 to 0.7 s in 7 of 8
  runs and 3.7 s in one. So an overview with `wait: "idle"` before the text takes the
  usual delay away, not the rare long one: after `DEVICE_TEXT_UNCERTAIN`, read the
  field and type what is missing.
- **Without the scrcpy server** (an installation of an earlier version until its
  update) only printable ASCII can be typed, as keys, and at most 2,000 characters per
  call (about 12 s on an idle host); a longer text is refused with
  `DEVICE_TEXT_TOO_LONG` and is sent in parts, and other text with
  `DEVICE_TEXT_COMPONENT_MISSING`. Both name the update.

What pasting brings with it:

- **A field that blocks pasting stays empty, and nobody is told.** A web page can
  refuse pasted text (some password and confirmation fields do); the device reports
  nothing, so the call answers like one that worked. The tools' descriptions tell an
  agent and a session to check with the overview, and you see it on the screen.
  Plain ASCII of up to 200 characters is not affected: it is typed as keys, so a longer
  text for such a field is sent in parts of that size.
- **The device's clipboard is used.** It is set back after 300 ms, because the app
  reads the clipboard a moment after the PASTE key is sent, not when it is sent: set
  back at once, the field got the earlier clipboard instead of the text in every
  trial, and after 20 ms and more it got the text in every trial. 300 ms is fifteen
  times the shortest pause that worked. It is a pause and no confirmation, so on a
  much slower host a field could still get the clipboard's earlier content; the
  result of a call names what was done (`clipboard: "restored"`).
- **When the pause cannot be kept, the typed text stays in the clipboard**
  (`clipboard: "kept"`): a call that is ended meanwhile (its time limit, your
  takeover) never sets the clipboard back early, because that could put the wrong
  text into the field.
- **Only text is put back.** A clipboard that held an image holds nothing afterwards,
  and more than 256 KiB of text is cut.
- **Android's note "pasted from your clipboard" is turned off** on a device at its
  first start and again after a reset (`clipboard_show_access_notifications`), and
  for a device that was created before this version when it is first typed on this
  way or shown as video.
- **The keyboard may show it.** The device's keyboard offers the clipboard's content
  as a suggestion above its keys, as it does for anything copied on the device.
- **Time**, on Apple silicon: a call with text beyond ASCII took 430 to 620 ms, of
  which 300 ms are the pause, and 307 to 335 ms while a video of the device runs
  (the helper is running already). Thirty such calls in a row put every text into
  the field and left the clipboard as it was (and ten more in the contract test).
  A paste takes the same time whatever its length: 430 ms for 100 and for 3,000
  characters of ASCII, 550 to 710 ms on a loaded host. Keys take 0.16 s for 30
  characters and 1.2 s for 200. Pasting needs
  [the scrcpy server](#the-scrcpy-server).

## The overview of the screen

`device_ui` (an agent's `ui`) lists what is on the screen as numbered lines an agent
can read and tap by number: type, id, text, description, bounds and what an element
can do. It reads Android's accessibility tree of the window in front, which is what
`uiautomator dump` prints too.

- **A small helper of AgentPier's reads it** (AGENTPIER-509): one Java class, 9 KB as
  a dex file, part of AgentPier itself. At the first overview of each run of a device
  AgentPier copies it to `/data/local/tmp/agentpier-overview.dex` (about 15 ms; a
  reset removes it) and makes it readable and writable for the `shell` user only,
  and for every overview it starts it once with
  `adb exec-out … app_process`, as the device's `shell` user. The helper connects to
  the accessibility service the way `uiautomator` does, prints the tree and ends.
  **Nothing of it runs between two overviews**, and nothing is installed.
- **Why not `uiautomator dump`.** It took 1.9 to 2.2 s for every screen of the pinned
  emulator, whatever was on it: 0.1 s to start, a fixed wait until no accessibility
  event arrived for 1.0 s (at most 10 s, then it gives up without a list), a few
  milliseconds to read the tree, and 0.8 s for its runtime to shut down. No option of
  it changes that: `--compressed`, a file instead of the terminal and `--windows`
  took the same 1.9 to 2.1 s. The image has no `cmd uiautomator`.
  `dumpsys activity top` prints an app's views with bounds inside their parent,
  without any text and without a web page (and took 5 to 10 s on the launcher and
  in Settings);
  `dumpsys window` and `dumpsys accessibility` answer in 20 ms and hold no elements
  at all.
- **Measured** on the pinned emulator (macOS on Apple silicon, five calls each,
  median, through adb as AgentPier calls it):

  | Screen                           | Elements | `uiautomator dump` | Helper, `wait: "none"` | Helper, default wait |
  | -------------------------------- | -------- | ------------------ | ---------------------- | -------------------- |
  | Launcher                         | 14       | 2.22 s             | 0.13 s                 | 0.28 s               |
  | Settings                         | 28       | 2.00 s             | 0.12 s                 | 0.27 s               |
  | Settings while the list is flung | 26 to 30 | 2.04 s             | 0.13 s                 | 0.39 s               |
  | Chrome, a page with 113 elements | 113      | 2.09 s             | 0.18 s                 | 0.33 s               |
  | Chrome while a page loads        | varies   | 1.94 s             | 0.12 s                 | 0.29 s               |
  | Chrome, a page that never rests  | 12       | 1.95 s             | 0.12 s                 | 0.26 s               |

  On the four screens at rest both paths listed exactly the same elements, line for
  line. Through the device tools themselves (the
  [contract](testing.md#android-devices) on Settings, five calls each) an overview
  took 0.11 to 0.15 s without a wait and 0.28 to 0.33 s with the default wait,
  against 1.93 to 2.00 s for `uiautomator dump`.

- **`wait`** says how long the screen may take to come to rest before it is read:
  - `short`: until no accessibility event arrived for 150 ms, at most 500 ms. A
    list that scrolls reports itself every 100 ms, so this is a list at rest.
  - `idle`: a second without an event, at most 10 s. This is what `uiautomator dump`
    always did (about 1.1 s on a screen at rest).
  - `none`: the screen as it is.

  Without `wait` an overview takes `short`, and `idle` once when a screen is likely
  still arriving: for the first overview after `open_url` or `app_launch` on that
  device, and for the first one of a device's run. That is kept per device, whoever
  opened the page and whoever reads; an overview with a `wait` of its own is read
  as asked, and only one read with `idle` ends the longer default. AgentPier does
  not know that a tap opened a page: there the caller asks for `idle`, which the
  tools' descriptions say.

  When the wait ended while the screen was still changing, the result says
  `settled: false` and lists the screen as it was then.

- **What differs from before, on purpose.** The overview is of the moment. Read
  with `short` or `none` within a second of a page opening, it may list only
  Chrome's toolbar, because the page's own tree is not there yet (with `short` in 3
  of 30 reads that began 0.7 s after a navigation, and in most reads when a new page
  was opened every second; never with `uiautomator`, which read a second later).
  This is why the default is `idle` after `open_url` and `app_launch`. For the same
  reason a field can show as focused right after a tap and lose the focus a moment
  later, when a page that finishes loading takes it back, which the slower read
  never saw. A screen that never rests is now listed instead of refused after ten
  seconds, and a screen reader you enabled on the device keeps running during an
  overview, while `uiautomator` suspends it.
  Everything else is the same list: the same elements, order, bounds, flags, limits
  and numbering rules. That includes what is left out: a view that is not visible
  to the user is skipped by both, and one that lies entirely outside the display
  gets empty bounds from both (`uiautomator`'s own rule, read in its source) and so
  never was in the list. On a page of 113 elements that continued below the screen
  both listed the same lines.
- **`uiautomator dump` stays as the fallback**, for that one overview when the helper
  ran and declined (no window in front yet, another tool holds the accessibility
  connection), answered something that is not its protocol, or adb failed or
  brought nothing back (a device that was gone for a moment), and for the rest of a
  device's run when adb ran the command and the helper did not start. The server log names the reason once
  per device and run ("the fast UI overview did not answer on device … (reason);
  uiautomator is used"); the list an agent gets is the same either way, only slower,
  and `wait` then has no effect.
- **A web page stays in the overview.** Chrome builds a page's accessibility tree when
  such a reader connects, and Chrome 133 drops it five seconds later because no
  accessibility service is enabled, without building it again for that page:
  measured with `uiautomator dump`, the overviews of a page listed it for five
  seconds (236 nodes) and then only Chrome's toolbar (30 nodes), for as long as the
  page stayed open. A device's first boot now starts Chrome with
  `--force-renderer-accessibility=basic` (in `/data/local/tmp/chrome-command-line`,
  beside the switches that turn its first-run screens off), which keeps the tree at
  the level every reader but a screen reader gets. For a device created earlier
  AgentPier adds the switch with the helper; Chrome reads it at its next start.
- **One reader at a time.** Android has one such accessibility connection
  (`UiAutomation`). The helper holds it for the 20 to 60 ms it reads, plus the wait;
  `uiautomator dump` held it for two seconds. While an instrumentation test or a
  `uiautomator` of a session's own shell holds it, neither path can read
  (`DEVICE_SCREEN_UNAVAILABLE`), as before. This is why the helper does not stay
  connected: a prototype that did answered in 2 to 60 ms, and blocked every other
  reader for as long as it lived.

## Devices for agents

An agent of yours (on OpenClaw or Hermes) uses a device through its tool
`agentpier_device`, once you assigned the device to that agent. Nothing is shared by
default. The tool does what a coding session's tools do (the table under
[Devices for coding sessions](#devices-for-coding-sessions)), as one tool with an
`action`: `list`, `create`, `start`, `stop`, `reset`, `delete`, `screenshot`, `ui`,
`tap`, `swipe`, `key`, `type`, `request_takeover`, `install`, `push`, `pull`,
`app_launch`, `app_stop`, `apps`, `open_url`, `logs` and `shell`, with the same
arguments and sizes. With `request_takeover` the agent asks you to take a device
over and puts a button for it into its chat
([Watch a device and take it over](#watch-a-device-and-take-it-over)). An
agent's call ends after 110 seconds as a whole (a session's after 140), also while a
device is still booting, which then goes on; so an agent's `shell` takes a `timeoutMs`
of at most 100000 (a session's 120000). A screenshot reaches the agent's model as an image.

You assign devices in two places that set the same grant: per device on the
**Devices** page
([Grant agents access on the Devices page](#grant-agents-access-on-the-devices-page)),
or per agent in the agent's settings, **Agents › <agent> › Access › Android
devices**, at the end of the tab's groups (in the search, ⌘K / Ctrl+K, as "<agent> ·
Android devices"). The group shows while the Android components are installed and
this host can run devices:

- **Allowed for this agent · n** lists the devices the agent may use, each with a
  remove button, and ends in the **Add Android device** field. A device the agent
  created is listed with "created by this agent" and cannot be taken away.
- **Permissions** holds one switch **Reset and delete "<device>"** per added device
  and the switch **Create devices**, all off unless you turn them on. A device an
  agent created is its own: it may use, reset and delete it without a further
  permission, and you see it in the device list with its creator.
- **Passed on for a task** appears for a team member while its lead passes a device
  on with a task that is open now. It is for your information: you change nothing
  there, and the entry leaves when the task has ended or was asked to stop. The
  open tab and the device list follow that at once, as they follow an agent that is
  archived or restored or that gains or loses its Telegram bot for other people. A
  passed device stays an ordinary choice of the **Add Android device** field, so you
  can assign it to the member yourself as well. There is no switch that forbids a
  lead to pass devices on.
- The text below says in short which runs use a device (see [Which runs](#which-runs)),
  and **Manage Android devices** opens **Devices**.

The choice is part of the Access tab's draft: **Save agent** in the bar at the bottom
stores it together with the tab's other changes, and it applies at once, without a
restart of the agent. A change made elsewhere shows in the open tab; if you were
editing the devices meanwhile, your choice stays and the bar offers **Reload** or
**Overwrite anyway**. An agent that cannot be given devices (see
[Which agents](#which-agents)) reads why in place of the choice. A temporary team
member has the same group as the one thing you set on its Access tab, with its own
**Save devices**.

The tool is offered to your agents while the components are installed and the host
can run devices; an agent without a device has the tool and an empty list. An
assignment needs no restart of the agent.

### Grant agents access on the Devices page

The **Devices** page shows and sets who may use each device, without opening every
agent's settings. It writes the same grant as the agent's **Access** tab: one grant,
two ways to reach it, and a change in one shows in the other at once.

- **Agents may create devices**, on top of the page: lists the agents that may create
  devices under their count ("2 agents"), each with a remove button, and ends in the
  **Add agent** field. It is the switch **Create devices** of each agent's Access
  tab.
- **Access** below each device's actions: **Agents with access · n** lists the agents
  that may use the device, with a remove button each, and ends in **Add agent**. The
  agent that created the device is listed with "created this device" and cannot be
  taken away. **Permissions** holds one switch "<agent> may reset and delete" per
  added agent, off unless you turn it on.

Only agents that can be given devices are listed ([Which agents](#which-agents)); a
kept grant of an agent that cannot is not shown here and stays as it is. Without such
an agent the page says so and shows no **Access** block. Coding sessions are not
here: a session's grant belongs to that session and is set in its **Android devices**
dialog.

The choice is a draft of the page, saved together with the limits by the bar at the
bottom (**Save access**, **Save limits**, or **Save** when both changed). The save
sends each changed agent's whole grant through `PUT /api/assistants/:id/devices`, the
route of the agent's Access tab, so the server checks the owner, the agent and every
device as it does there and audits each agent's change as `assistant.updated` with
`kind: "device-grants"`. The page reads every agent's grant with `GET
/api/devices/agent-grants` (owner only) and follows the live topic
`devices.agent-grants`; a grant changed elsewhere while you edit offers **Reload** or
**Overwrite anyway** in the bar. ⌘K finds it as "Agents may create devices" and
"Devices › Access", also as "assign device to agent".

### Which agents

Only your own agents get devices. An **agent of restricted users** (its own or a
shared one), an **archived agent** and an **agent with its own Telegram bot for other
people** cannot be given a device (`DEVICE_AGENT_INELIGIBLE`), and a device you
assigned earlier counts for nothing while one of these holds; your assignment is kept
and counts again when it no longer does. The group offers no control to take a kept
assignment away meanwhile (the same for a session that became ineligible while it
holds devices; the server accepts an empty assignment for both).

### Which runs

Whether a call is served depends on the run it belongs to, as AgentPier recorded it,
never on what the agent says:

| Run                                                                                                                                                                                                                                               | Use a device                         | Create, reset, delete     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------- |
| A turn you started with your own message, in the web chat or your paired Telegram chat                                                                                                                                                            | yes                                  | yes, with your permission |
| A goal continuation, a reminder, and what your own agents and coding sessions report into your chat: a member's or a team's result, a coding run's result, a coding session's question, notice or change, the note that a member's chat grew long | yes                                  | no                        |
| A routine's run                                                                                                                                                                                                                                   | yes                                  | no                        |
| A hook's run, while its event runs                                                                                                                                                                                                                | yes                                  | no                        |
| A run of your chat without a turn (the follow-up after a background command, a check-in), while the chat's latest turn was one that could use a device                                                                                            | yes                                  | no                        |
| A member's turn on a task of its lead                                                                                                                                                                                                             | what the lead passed on, and its own | no                        |
| A turn on a forwarded message, on what a restricted user, a team member or a remote host (SSH, SFTP) sent, and a memory step                                                                                                                      | no                                   | no                        |
| The outcome of something that waited for you (a mail the agent sent, its SSH access proposal, a project-knowledge note that was not saved, a coding request you approved)                                                                         | yes                                  | no                        |
| AgentPier's note that a device is the agent's again after your takeover ([Watch a device and take it over](#watch-a-device-and-take-it-over)), also when your lease merely ran out                                                                | yes                                  | no                        |
| A run whose origin AgentPier does not know, and every kind of turn that is not named above                                                                                                                                                        | no                                   | no                        |

An agent that tries to create, reset or delete elsewhere is told to ask you
(`DEVICE_OWNER_TURN_REQUIRED`); a run that gets no device is told so
(`DEVICE_RUN_FORBIDDEN`). A call that waits behind another call on the same device,
and a `create` that waits behind another create or a start, is
checked again when its turn comes, so nothing runs for a turn that has ended
meanwhile. A call the agent's runtime gave up (its turn was stopped, or it waited
too long) is ended as well: what it runs on the device is aborted, and a call that
still waits behind another never runs.

A call counts for the run it names, not for whatever turn its chat has by then. On
OpenClaw every call names its run: a late call of an earlier turn is refused
(`FORBIDDEN`) even when a turn of yours runs in the chat meanwhile, and a call of a
run AgentPier sent no turn for (the follow-up after a background command, a check-in)
waits while a turn of the chat is open (`TURN_UNCONFIRMED`); once no turn is open it
uses devices like a run without a turn and never creates, resets or deletes. Hermes
names no run with a call, so there a call counts for the turn its chat has when it
arrives.

What this cannot know: "forwarded" is a fact of a Telegram message. Text you paste
into a chat yourself, a web page the agent reads, an email it fetches or a file it
opens in a turn of yours is part of your turn. What a device shows is untrusted in
the same way (see [What a device shows is untrusted](#what-a-device-shows-is-untrusted)).

### Team members

A lead can pass a device on to a member with a task: `agentpier_team_delegate` takes
`access.devices`, a list of ids or names.

- A lead passes on only what it has itself (a device you assigned to it, or one it
  created), and only from a run in which it may use devices; a lead that works on
  someone else's content passes nothing on (`DEVICE_PASS_INVALID`,
  `DEVICE_RUN_FORBIDDEN`).
- The member, permanent or temporary, uses the device while it works on that task.
  The pass ends with the task, also as soon as the task is asked to stop (by the
  lead, by you or at its deadline) while the member's turn still runs, and counts
  only while the lead still has the device.
- A member never resets or deletes a passed device and creates none in a task: a
  member's task is not a turn you started.
- A member you assigned a device to yourself uses it in its own runs like any agent,
  and in a task of its lead beside what the lead passed on. That includes a turn you
  start yourself in a permanent member's own chat: there it creates devices (with
  **Create devices** on), and resets and deletes its own devices and those you
  allowed it to, exactly as an agent that is no member does. A temporary member gets
  a device in its lead's tasks only. A task the lead started
  while it worked on someone else's content gets no device at all, not even the
  member's own.
- What a lead sets up on a member reaches a device only while the lead could be
  given devices itself: a task and a routine the lead set up on a permanent member
  alike. While the lead has its own Telegram bot for other people, is archived or is
  gone, such a run gets no device (`DEVICE_RUN_FORBIDDEN`), not even the member's own.
- The device list names the member beside the device while the pass counts, and the
  audit log records the pass (`lead-share` with the number of devices).
- A temporary member's first assignment (from `agentpier_team_propose`) and a
  colleague's request (`agentpier_team_peer_delegate`) carry no device; the lead
  delegates a task with `access.devices` instead.

### Files stay in the agent's workspace

`install`, `push` and `pull` name a path on the host that must lie inside the agent's
own workspace (`<data dir>/assistants/workspaces/<agent id>`), with the rule described
under [Files stay in the session's working folder](#files-stay-in-the-sessions-working-folder):
the real path is resolved, links out of the workspace and files with a second name
are refused, and adb only ever sees a private copy. For an agent:

- **The workspace is one folder, recorded.** AgentPier records the folder (its real
  path, device and inode numbers) when you save the agent's devices, and otherwise
  the first time a file travels. Only the workspace folder itself is recorded: a
  folder at exactly its place below AgentPier's workspaces folder. A link standing
  there, to AgentPier's data folder or to any other folder, is never taken for the
  workspace, by your save or by a transfer (`DEVICE_PATH_OUTSIDE`).
- **The record is checked at every transfer.** A workspace that was moved, replaced
  or restored from a backup since is another folder and is refused
  (`DEVICE_PATH_OUTSIDE`; the agent is told that you have to save its devices). No
  call of the agent records it. **To repair it, change the agent's Android devices
  and save**: for example switch **Create devices** and save, then switch it back and
  save. A save of changed devices records the folder that is at the workspace's place
  then, when it passes the check above; while the recorded folder is still the
  workspace, a save leaves the record as it is. (Saving the Access tab without a
  change to the devices sends nothing for them; over the API,
  `PUT /api/assistants/<id>/devices` with the current value does the same.)
- **The agent's secrets never travel**: nothing in or below `.agentpier/` of the
  workspace is read or written.
- **A file is written into the workspace (`pull`) only for a run that may change
  files there** (`DEVICE_PULL_READONLY` otherwise): not for a hook's run, a routine
  with **May write** off, or a member's task that runs read-only. The agent can read
  the content with action `shell` instead.
- Project folders are not part of it: a file from a project is copied into the
  workspace first.

## Phones on other computers

A real Android phone can be a device too. Plug it into a Mac or a Linux computer (USB,
or wireless debugging), pair that computer with AgentPier once, and add the phone under
**Devices › Computers**. The computer runs AgentPier's **device bridge**
(`agentpier-device-bridge`), a small program that connects to AgentPier and runs adb
for it; the phone then works through the same device tools, grants, live view and
takeover as an emulator. The computer can be any Mac or Linux machine that reaches
AgentPier; nothing about the phone is offered to an agent or a session until you add
it and give it to them.

The device bridge is not the Claude Code mod of the same family name
(`agentpier-bridge`, [native chat delivery](native-chat-delivery.md)); the two have
nothing in common.

### Pair a computer

1. On **Devices**, under **Computers**, choose **+ Pair a computer** (⌘K: "Pair a
   computer", "Computer koppeln"). The dialog makes a pairing code at once: eight
   characters, valid for 10 minutes and for one computer; the dialog counts down.
2. Choose the address the computer uses, when there is more than one: **Tailscale**
   (the Tailscale Serve address, encrypted), **LAN (plain HTTP)** (each address of the
   network mode) or **This computer** (loopback, for a bridge on the AgentPier host).
   The address you opened AgentPier on is chosen first. A LAN address says so in red:
   the bridge's token travels **unencrypted** on your local network, and the command
   carries `--accept-plain-http`, without which the bridge refuses plain HTTP to
   another computer. Prefer Tailscale where you have it
   ([remote access](remote-access.md)).
3. Tick **Let the bridge download Google's Android SDK Platform-Tools … I accept
   Google's terms** to let the bridge download adb on that computer. The tick adds
   `--accept-android-terms` to the command; without it the bridge downloads nothing
   from Google and uses an adb of the pinned version (37.0.3) that is already on that
   computer, or offers no phones (the computer's row then says so).
4. Run the command in a terminal on that computer, as the user who should own the
   bridge (no `sudo`). It looks like this:

   ```sh
   curl -fsSL https://agentpier.example.ts.net/bridge/install.sh | sh -s -- --pair ABCD2345 --accept-android-terms
   ```

   It installs the bridge into `~/.local/share/agentpier-device-bridge` with the
   command `~/.local/bin/agentpier-device-bridge`, pairs it with the code, turns on
   its autostart and waits until it is connected. **Step by step** in the dialog shows
   the same as three commands, for reading the script before it runs: download
   `install.sh`, run it (without `--pair` it installs only), then
   `agentpier-device-bridge pair <code> --url <address> …`.

5. The dialog follows by itself: **Paired: <name>** once the computer claimed the
   code, **Connected: <name>** once its bridge is online. A code that ran out (or one
   made before AgentPier restarted; codes live in memory only) says "This code
   expired. Make a new one." with **Make a new code**.

The bridge brings its own Node.js: the script downloads the official Node.js build
that AgentPier pins (26.12.1 today) for the computer's system from nodejs.org, checks
its SHA-256 before it unpacks it, and keeps it in the bridge's install folder
(`~/.local/share/agentpier-device-bridge/node`). A Node.js already on the computer is
neither used nor touched, and no administrator rights, Homebrew or package manager are
needed: the script needs only `sh`, `curl`, `tar` and `shasum` or `sha256sum`. macOS
on Apple silicon or Intel and Linux on x64 or arm64 are supported. Behind a proxy the
script's `curl` follows `https_proxy`/`HTTPS_PROXY` by itself; the running bridge
follows them only with `NODE_USE_ENV_PROXY=1` (with `NO_PROXY` naming AgentPier's
address) in its LaunchAgent's or unit's environment
([architecture](architecture.md)). The computer gets its name from its host name;
rename it in its row.

### macOS: allow the bridge on the local network

On macOS 15 and later, a bridge paired by a **LAN address** must be allowed to use the
local network. The first time the bridge tries the LAN, macOS asks whether "node" may
find devices on the local network: **on the bridge Mac, allow the prompt.** If you
missed it, AgentPier shows the computer as **Offline**, and on the bridge Mac
`agentpier-device-bridge status` and the bridge's log say that AgentPier is probably
blocked by macOS Local Network privacy (`LOCAL_NETWORK_BLOCKED`): turn on **node**
under **System Settings › Privacy & Security › Local Network**. Either way the running
bridge connects by itself within seconds; no restart is needed. Until then it gets
`EHOSTUNREACH` for every LAN address. The permission belongs to the bridge's own Node
at `~/.local/share/agentpier-device-bridge/node/bin/node`: a permission given to
another Node on that Mac does not count, and reinstalling the bridge's Node in the same
place kept it (macOS 26.5).

A bridge paired by its Tailscale address is expected not to need this permission,
since Tailscale traffic does not count as the local network; this was not verified
yet. A bridge started from an SSH session is no help either way: macOS grants Local
Network access to the logged-in user's processes, and a bridge started by hand over
SSH loses its LAN access when that SSH session ends. Let the autostart run it
instead.

### Autostart, its own home, updates

- **Autostart.** Pairing turns it on: a LaunchAgent `dev.agentpier.device-bridge` on
  macOS (`~/Library/LaunchAgents`, log in `~/Library/Logs/agentpier-device-bridge.log`)
  and a systemd user unit `agentpier-device-bridge` on Linux (log: `journalctl --user
-u agentpier-device-bridge`). The bridge starts at every login and again after a
  crash. `agentpier-device-bridge autostart off` turns it off; `--no-autostart` at
  pairing leaves it off, and `agentpier-device-bridge start` runs the bridge in the
  terminal instead. On Linux, a bridge that should run without a login needs
  `loginctl enable-linger <user>`.
- **Its own home.** `AGENTPIER_DEVICE_BRIDGE_HOME=<folder>` keeps everything of a
  bridge (config, token, cache, adb keys, program) in that folder, for a second bridge
  on the same computer or a test; such a bridge has no autostart. A second bridge needs
  its own adb port too (`AGENTPIER_DEVICE_BRIDGE_ADB_PORT`, 47680 by default).
- **Updates.** A bridge updates itself when AgentPier does: it downloads the new
  version from its paired address, checks it and restarts on it, once none of its
  phones is in use; a version that fails within its first minute is rolled back and
  not tried again. Its own Node.js follows AgentPier's pin the same way (downloaded
  from nodejs.org, SHA-256 checked, rolled back to the previous Node.js when the
  bridge fails on it); the row names the Node.js version, and says when a new one
  failed or could not be installed there, with the reason. The computer's row says **Bridge up to date**, **Updating the
  bridge …**, that a new version waits until no phone is in use, or that the last
  update failed and was rolled back. `agentpier-device-bridge autoupdate off` stops
  the automatic updates; the row then says that a new version is available, and
  **Update now** updates it anyway, as does `agentpier-device-bridge update` on that
  computer (`--check` only says whether one is available, `--now` updates while a
  phone is in use). After a failed update **Try again …** offers that version again
  behind a confirmation (`update --force` on the computer).
- **`agentpier-device-bridge status`** says whether the bridge is paired and
  connected and whether its autostart is on; `version` names the build.
- **Apps on a Mac's iOS Simulators.** Agents and sessions may install apps
  (`device_install`) and copy files (`device_push`) onto a Mac's simulators unless
  you turned that off: with the Mac's **Simulator apps** switch under **Devices ›
  Computers**, or on the Mac with `agentpier-device-bridge ios apps off` (or
  `--no-simulator-apps` when pairing; `ios apps on` turns it on again). The last
  change wins. An app on a
  simulator runs as your user on that Mac. Launching apps that are already
  installed, opening links and copying files off a simulator work either way:
  WebDriverAgent, which reads and operates the simulator's screen, can launch any
  installed app anyway. A running bridge follows the setting at once.

### Add a phone

Turn on **USB debugging** on the phone (Settings › About phone, tap **Build number**
seven times, then Settings › System › Developer options) and plug it in. It appears
in the computer's row under **Phones on <computer>** with its model, Android version
and how it is connected. The first time, the phone asks whether to allow USB
debugging from this computer: the bridge has its own adb keys, so the prompt comes
once for the bridge even if Android Studio was allowed before. Until you confirm it,
the phone says "Allow USB debugging on the phone: unlock it and confirm the prompt for
this computer." and cannot be added.

**Add phone …** (⌘K: "Add phone", "Telefon hinzufügen", which opens the first phone
that can be added, or brings **Computers** into view and says why none can) names the
phone by its model,
says what giving it away means, and adds it with **Offer to agents and sessions**:

> Agents and sessions you give this phone to reach everything on it: all apps, all
> files and a shell. Add only a phone you mean to share with them.

The phone is then a device in the **Devices** list ("Phone on <computer>",
**Connected** or **Not connected**), offered to nobody until you give it to an agent
(its **Access** on this page, or the agent's **Access › Android devices**) or to a
coding session (**Android devices** in the session). A phone is always granted for
use only: there is no "may reset and delete" for it. **Remove …** forgets it as a
device and deletes its grants; nothing on the phone changes, and it stays under its
computer to add again. Phones that cannot be told apart (two that report the same
serial number) or report none are listed with the reason and cannot be added.

### What agents and sessions can do with a phone

The same as with an emulator: `devices_list` (and an agent's `list`) names it with
`kind: "phone"`, its `computer` and whether it is `connected`; `device_ui`,
`device_screenshot`, `device_tap`, `device_swipe`, `device_key`, `device_type`,
`device_install`, `device_push`, `device_pull`, `device_app_launch`,
`device_app_stop`, `device_apps`, `device_open_url`, `device_logs`, `device_shell`
and `device_request_takeover` work unchanged, and you watch and take the phone over
in its live view. The differences:

- **No create, reset or delete.** Those answer `DEVICE_NOT_SUPPORTED`: a phone is
  yours to add and remove. A phone runs while it is connected: `device_stop` does
  nothing, and `device_start` answers at once, or `DEVICE_UNAVAILABLE` with the reason
  while the phone or its computer is away.
- **Nothing is set up on it.** AgentPier changes no setting on a phone (no clipboard
  notices, no Chrome flags); the scrcpy server and the overview helper run from
  `/data/local/tmp` only while they are needed, as on an emulator. AgentPier fetches
  scrcpy's server for phones itself once a computer is paired (from GitHub, Apache
  License 2.0); without it a phone's view shows pictures and only plain ASCII is
  typed.
- **Locked.** While the lock screen shows, `device_tap`, `device_swipe` and
  `device_type` answer `DEVICE_LOCKED` and touch nothing; `device_key` still works, so
  an agent can wake the screen, and a swipe opens a lock screen that needs no PIN. The
  agent asks you with `device_request_takeover`; unlock the phone in its live view or
  on the phone itself. Your own input in a takeover is never refused.
- **Its own network.** A phone reaches the network of the place it is in, not the
  AgentPier host's loopback (`10.0.2.2` is an emulator's).
- **No limits.** Phones do not count towards **Devices in total** or **Devices running
  at once**, and never stop by themselves.

### Speed over a LAN

Measured with a Pixel 9 Pro XL (Android 16) on USB at a Mac mini (Apple silicon, macOS
26.5), paired by its LAN address over plain HTTP with AgentPier on another Mac, both on
one home network, through a session's device tools:

| Call                              | Time                                  |
| --------------------------------- | ------------------------------------- |
| `device_shell` (`true`, 20 calls) | 46 to 100 ms, median 75 ms            |
| `device_key`, `device_open_url`   | about 0.2 s                           |
| `device_ui`                       | about 1.8 s                           |
| `device_screenshot` (1008 × 2244) | 0.6 to 1.9 s                          |
| `device_pull` of a 49.7 MB APK    | about 1.8 s                           |
| `device_install` of the same APK  | about 5 s, also when already uploaded |

Across Tailscale it was not measured.

### When a computer or a phone is away

A computer that sleeps, loses its network or is shut down shows **Offline** with when
it was last seen. Its phones show **Not connected** with the reason, a call on one
answers `DEVICE_UNAVAILABLE` (`DEVICE_BRIDGE_OFFLINE`) at once instead of hanging, and
a takeover ends with "Takeover ended: the computer disconnected." When the computer is
back, its phones return with the same ids and grants within about 30 seconds. An
unplugged phone answers `DEVICE_PHONE_DISCONNECTED`; plugged in again (USB or Wi-Fi) it
is the same device.

### Wireless debugging

A phone paired for wireless debugging with the bridge's own adb works without a cable,
and the same phone on USB and Wi-Fi at once is one device that prefers USB:

1. On the phone: Developer options › **Wireless debugging** › **Pair device with
   pairing code**.
2. On the computer: `agentpier-device-bridge adb pair <ip:port> <code>`, then
   `agentpier-device-bridge adb connect <ip:port>` with the address the Wireless
   debugging screen shows. `adb disconnect` and `adb devices` work the same way.

A pairing made with Android Studio's or the system's adb does not count: the bridge
has its own keys.

### Android Studio beside the bridge

The bridge runs its own adb server on a private port (47680, never adb's 5037) with its
own keys in `~/.config/agentpier-device-bridge/adb`. It never stops, replaces or asks
another adb server, so Android Studio keeps its own. Two adb servers on one USB phone
can disturb each other; when a phone flaps between connected and not, close Android
Studio's adb (`adb kill-server`) while the bridge uses the phone.

### Unpair

**Unpair …** in the computer's row asks first and names the phones that are forgotten
with it. The computer can no longer connect: its bridge stops, turns its autostart off
and ends its adb server, so the phone is free for other tools. `agentpier-device-bridge
unpair` on the computer does the same from there. To remove the program, delete
`~/.local/share/agentpier-device-bridge`, `~/.local/bin/agentpier-device-bridge`,
`~/.config/agentpier-device-bridge` and `~/.cache/agentpier-device-bridge`.

### Troubleshooting a computer

The computer's row says in words why its bridge serves no phones (its hello's adb
problem):

| Problem                    | Meaning and what to do                                                                                                                                                                                                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADB_TERMS_NOT_ACCEPTED`   | No adb of the pinned version there, and Google's terms were not accepted at pairing. Pair again with the terms ticked (`--accept-android-terms`), or install platform-tools 37.0.3 there.                                                                                                                                    |
| `ADB_DOWNLOADING`          | The bridge is downloading the platform tools. Phones show once they are in place.                                                                                                                                                                                                                                            |
| `ADB_DOWNLOAD_FAILED`      | The download from Google failed. The bridge tries again at its next start.                                                                                                                                                                                                                                                   |
| `ADB_PLATFORM_UNSUPPORTED` | Google offers no pinned platform tools for that computer (an Intel Mac, Linux on arm64). Install platform-tools 37.0.3 there, so that `adb` is on its `PATH` or below `$ANDROID_HOME`.                                                                                                                                       |
| `ADB_VERSION_MISMATCH`     | The computer's adb is of another version and none can be downloaded for it. Install platform-tools 37.0.3 there.                                                                                                                                                                                                             |
| `ADB_PORT_IN_USE`          | Another program uses the bridge's adb port (47680), for example a second bridge home. Give one of them another port with `AGENTPIER_DEVICE_BRIDGE_ADB_PORT`, or stop it.                                                                                                                                                     |
| `ADB_SERVER_FAILED`        | The bridge's own adb server did not start. Restart the bridge (`agentpier-device-bridge autostart restart`).                                                                                                                                                                                                                 |
| `ADB_SETUP_FAILED`         | The bridge could not prepare its adb folders (a full disk, missing permissions). Check its log and restart it.                                                                                                                                                                                                               |
| `LOCAL_NETWORK_BLOCKED`    | AgentPier is unreachable on the local network, probably blocked by macOS Local Network privacy (or the computer at that address is asleep or gone). Allow the prompt for "node", or turn on **node** under **System Settings › Privacy & Security › Local Network** ([above](#macos-allow-the-bridge-on-the-local-network)). |

- **The computer stays Offline after pairing.** Run `agentpier-device-bridge status`
  there and read its log (above). A computer paired by a LAN address needs AgentPier's
  network mode on, and on macOS the Local Network permission. "Paired, but not
  connected yet" from the install command means the same.
- **Needs update.** The bridge speaks a protocol this AgentPier no longer does. Run
  the pairing command again on that computer, or `curl -fsSL <address>/bridge/install.sh | sh`
  there to update it in place.
- **A new Node.js could not be installed** (`DEVICE_BRIDGE_UPDATE_NODE_*`): the row says
  why, say nodejs.org was unreachable (`NODE_DOWNLOAD`, check the computer's proxy) or
  the build does not run on that system (`NODE_BROKEN`). The bridge keeps its Node.js
  and is not offered that version again; **Try again …** forces it once more.
- **A phone is found but never ready.** Unlock it and confirm the USB debugging prompt;
  for an offline phone unplug it, plug it in again, or turn USB debugging off and on.

### Where a bridge keeps its files

On the computer: the config with the token (`~/.config/agentpier-device-bridge/config.json`,
mode 0600), its state and update files and the adb keys in the same folder, the cache
(platform tools and files on their way to a phone) in `~/.cache/agentpier-device-bridge`,
and the program in `~/.local/share/agentpier-device-bridge`. On the AgentPier host:
`<data dir>/devices/bridges.json` (the paired computers and the SHA-256 of each token,
never the token) and `<data dir>/devices/bridges/scrcpy-server`. **`bridges.json` is
not part of backups**: after a restore, pair each computer again and add its phones.

## iOS Simulators on a Mac

A Mac with Xcode that runs the device bridge ([Phones on other computers](#phones-on-other-computers))
also offers its iOS Simulators. They work through the same device tools, grants, live
view and takeover as an emulator or a phone, and AgentPier can create simulators of
its own there. Pair the Mac as above; nothing more is installed for iOS. The Mac's row
under **Devices › Computers** shows its iOS state below its phones.

### What the Mac needs

- **Xcode** from the App Store, opened once: its licence accepted and its first launch
  done. The Command Line Tools alone are not enough. The bridge uses the Xcode that
  `DEVELOPER_DIR` or `xcode-select -p` names, else `/Applications/Xcode.app`, and never
  switches it for the Mac.
- **At least one iOS Simulator runtime**, installed in **Xcode › Settings ›
  Components**.
- Nothing else: the bridge downloads WebDriverAgent (below) by itself.

The row reads "iOS Simulators: ready (Xcode 26.6, iOS 26.5)" when all is there,
otherwise "iOS Simulators: not available" and why:

| Problem                             | What the row says                                                        |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `XCODE_MISSING`                     | Install Xcode from the App Store. The Command Line Tools are not enough. |
| `XCODE_LICENSE`                     | Open Xcode once and accept its licence.                                  |
| `XCODE_FIRST_LAUNCH`                | Open Xcode once so it can finish installing its components.              |
| `NO_RUNTIME`                        | Install an iOS Simulator runtime in Xcode › Settings › Components.       |
| `SIMCTL_FAILED`, `IOS_SETUP_FAILED` | The Simulator tools did not answer. Restart the bridge.                  |

The bridge looks again every minute and at each new connection, so a licence accepted
or a runtime installed later shows without a restart. A Linux computer has no iOS
Simulators; `AGENTPIER_DEVICE_BRIDGE_IOS=off` turns them off on a Mac.

### WebDriverAgent

A simulator's screen is read and operated (overview, taps, swipes, typing, the live
video) through Appium's **WebDriverAgent** (BSD-3). The bridge downloads WebDriverAgent's
prebuilt simulator runner of the pinned release (16.15.3) from GitHub on first use,
checks its size and SHA-256, and keeps it in its cache; it builds nothing and needs no
signing. The row says that it is downloaded at the first use, "Downloading
WebDriverAgent from GitHub …", "WebDriverAgent 16.15.3 ready", or why it failed. A
failed download (`WDA_DOWNLOAD_FAILED`) has **Try again** in the row; a runner that
did not start on a simulator (`WDA_FAILED`) is tried again at the next use. Until
WebDriverAgent is ready, the simctl tools (screenshots, apps, files, logs, start and
stop) work, and the screen's tools and the view's input answer
`DEVICE_SIMULATOR_DRIVER_NOT_READY`.

Per simulator, the runner starts at the first screen request after boot and listens on
two ports of 47700 to 47799 on **loopback only** (`127.0.0.1`), never on the LAN. A
request waits up to 45 s for it; a start that takes longer (the first one on a new
simulator of a slow Mac can take minutes) goes on, and the request answers
`DEVICE_SIMULATOR_DRIVER_NOT_READY` until the runner is up. It
ends after 10 minutes without a screen request, and with the simulator's shutdown,
erase or delete and the bridge's stop.

**Residual risk.** WebDriverAgent has no authentication. While a runner is up, any
program on the Mac, a page in that simulator's own Safari, and possibly a website
through CSRF or DNS rebinding can reach its loopback ports and, for example, launch
any installed app or tap and type on the simulator. The loopback binding keeps the
LAN out, the idle end keeps the window short, and the consent below decides what may
be put onto a simulator, not what may run there.

**Your own Appium.** A WebDriverAgent on a simulator that is not the bridge's (your
Appium or Xcode UI tests use the same runner) is never replaced: the screen's tools
answer `DEVICE_SIMULATOR_DRIVER_IN_USE` until it ends. Use another simulator for
AgentPier, or stop Appium's session.

### Simulator apps

Agents and sessions may install apps (`device_install`) and copy files
(`device_push`) onto a Mac's simulators by default. An app on a simulator is a plain
macOS process of your user on that Mac, so each Mac's row under **Devices ›
Computers** has a **Simulator apps** switch (German: **Simulator-Apps**) with that
note. Turning it off or on tells the Mac at once, which keeps the setting in its own
configuration; the switch is disabled while the Mac is offline. You can also set it
on the Mac itself:

```sh
agentpier-device-bridge ios apps off
agentpier-device-bridge ios apps on
```

`--no-simulator-apps` at pairing turns them off up front, and a pairing again with
the same AgentPier keeps the setting. Whichever change came last, in AgentPier or on
the Mac, wins, and the running bridge follows it at once. While apps are off,
installs and pushes answer `DEVICE_BRIDGE_SIMULATOR_APPS_OFF`. Launching apps that
are already installed, opening links and copying files off a simulator work either
way, since WebDriverAgent can launch any installed app anyway. Each change made in
AgentPier is recorded in the audit log ("simulator apps allowed" or "simulator apps
turned off"). (⌘K: "Simulator apps", "Simulator-Apps", also "Allow simulator apps"
and "Block simulator apps", brings the first Mac's switch into view.)

### Found and created simulators

- **Found.** The simulators the Mac lists in its default set (the ones in Simulator.app
  and Xcode) show under **iOS Simulators on <Mac>** with their device type, iOS
  version and state. **Add simulator …** (⌘K: "Add simulator", "Simulator
  hinzufügen") names it by its name on the Mac and adds it with **Offer to agents and
  sessions**. A found simulator is **for use only**: AgentPier boots and shuts it down,
  but never erases or deletes it, and a grant has no "may reset and delete" for it.
  The bridge refuses an erase or a delete of any simulator it did not create, whatever
  AgentPier asks (`DEVICE_SIMULATOR_NOT_OWNED`). Its row in **Devices** says "Found on
  the Mac, for use only" and offers **Remove …**, which forgets it as a device; the
  simulator stays on the Mac as it is. One whose iOS runtime was removed cannot be
  added.
- **Created.** **New simulator …** in the Mac's row (⌘K: "New simulator", "Neuer
  Simulator") picks the Mac (when more than one can), a name, a device type and an
  iOS version from what that Mac reports (the first iPhone and the newest iOS by
  default). AgentPier creates it in the Mac's default set, so it also shows in
  Simulator.app and Xcode there. It is AgentPier's: **Reset …** erases it and
  **Delete …** deletes it on the Mac. An agent or a session with **Create devices**
  creates one with `device_create { platform: "ios" }` (`computer` names the Mac when
  more than one can; `model` and `runtime` are optional) and owns it, as with an
  emulator.
- **Limits per Mac.** At most **5 simulators AgentPier created** and **3 running** that
  AgentPier knows, per Mac; the row shows the counts ("0 of 5 simulators created by
  AgentPier, 0 of 3 running on this Mac"). Created counts as the bridge counts it:
  every simulator AgentPier created on that Mac that still exists there, also one that
  is not added as a device (from an earlier pairing, or one you removed here), and one
  whose create is still under way. Delete such a simulator in Xcode to make room.
  Beyond the limits a create or a start answers `DEVICE_LIMIT_TOTAL` or
  `DEVICE_LIMIT_RUNNING` for that Mac. Simulators do not count toward **Devices in
  total** or **Devices running at once**. The idle stop after 15 minutes shuts down
  only simulators AgentPier created and booted. A found simulator that AgentPier
  booted keeps its running slot until it is stopped (**Stop**, `device_stop`, or in
  Simulator.app), and one you booted in Simulator.app is never stopped by AgentPier.
- **Changes on the Mac.** AgentPier follows Simulator.app and Xcode within one poll
  (5 seconds): a simulator you boot there runs here too, one you shut down ends the
  call on it with `DEVICE_NOT_RUNNING`, one you delete shows "This simulator no longer
  exists on its Mac" (`DEVICE_SIMULATOR_MISSING`) and is never recreated, and one whose
  runtime you removed shows `DEVICE_SIMULATOR_RUNTIME_MISSING`.

### What agents and sessions can do with a simulator

The same tools as on Android, with these differences:

- **`package` is the bundle id** (`com.apple.mobilesafari`); `device_app_launch` has no
  activity.
- **`device_install`** takes an `.app` folder, a `.zip` with one `.app`, or an `.ipa`,
  each **built for the simulator** (`-sdk iphonesimulator` or `-destination
'generic/platform=iOS Simulator'`). An app built for iPhones answers
  `DEVICE_APP_WRONG_PLATFORM` with that hint, anything else `DEVICE_APP_INVALID`, and
  nothing is half-installed. It answers the app's `bundleId`. Needs the opt-in above.
- **Files** go into and out of one app's data container only: `device_push` and
  `device_pull` take `package`, and `devicePath` is relative to the container
  (`Documents/a.txt`). Nothing outside it, no `..` and no links.
- **`device_logs`** reads the simulator's unified log of the last 15 minutes
  (`log show --style compact`): `package` filters by the app's process, `tag` by
  subsystem or category. Without `priority` it has default, error and fault messages;
  `V` and `D` add info and debug, `I` adds info, `W` and `E` mean error and fault, `F`
  fault. **`crashes: true`** returns the newest 5 crash reports instead, read from the
  Mac's `~/Library/Logs/DiagnosticReports` (`.ips` files of the last 7 days that
  belong to that simulator, filtered by `package`), never another program's report.
- **`device_key`** has home, power (locks it), enter, tab and delete; the others answer
  `DEVICE_KEY_NOT_SUPPORTED` (for back, swipe from the left edge).
- **`device_type`** types any text as it is, umlauts and emoji included, in parts of
  400 characters, each its own request to WebDriverAgent (about 50 to 60 ms a
  character). A call types at most what fits in its time: about 1,333 characters for
  an agent and about 1,833 for a session, whose calls may run longer; a longer text is
  refused whole with `DEVICE_TEXT_TOO_LONG` and `maxCharacters`, and nothing is typed.
  A part that fails after an earlier one was typed answers `DEVICE_TEXT_UNCERTAIN`
  with how many characters were typed for certain.
- **`device_shell`** refuses: iOS has no shell (`DEVICE_NOT_SUPPORTED`). Use
  `device_logs`, `device_apps`, `device_push`/`device_pull`, `device_open_url` or
  `device_app_launch` instead.
- **`device_open_url`** opens http and https in Safari, and an app's own URL scheme
  (`myapp://…`) in that app; the Mac's localhost is the simulator's.
- **`devices_list`** names a simulator with `platform: "ios"`, `kind: "simulator"`, its
  `computer`, whether it is `connected` and whether AgentPier created it (`owned`).

### Speed

Measured on a Mac Studio (Apple silicon) with Xcode 26.6 and iOS 26.5, an iPhone 17 in
a simulator set of its own, through the bridge on the same Mac:

| What                                            | Time                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| Create and boot                                 | 17 to 20 s                                                       |
| WebDriverAgent download and unpack              | 2.8 to 3.6 s, once per pin                                       |
| WebDriverAgent ready after boot                 | 5.4 s the first time, 1.8 s on a relaunch                        |
| First screen request (install, launch, session) | 5.8 to 7.6 s                                                     |
| Screenshot (1206 × 2622 PNG, about 3 MB)        | 127 to 216 ms                                                    |
| Screen overview (home screen, 197 nodes)        | 1.1 to 1.4 s                                                     |
| Tap                                             | 375 to 406 ms                                                    |
| Swipe (300 ms)                                  | about 1.1 s                                                      |
| Typing "Grüße 👋"                               | 330 to 420 ms                                                    |
| Home, lock, unlock                              | 56 ms, 1.5 s, 3.0 s                                              |
| Live view                                       | about 24 to 26 frames a second, 603 × 1311 JPEGs, about 3.5 MB/s |

Over a LAN or Tailscale it was not measured. `node scripts/measure-device-bridge.mjs
--ios` measures a paired Mac's simulator through a disposable AgentPier.

### Re-pairing and unpairing

**Unpair …** names the simulators that are forgotten as devices and the ones
AgentPier created on that Mac, which **stay on it** with everything on them; delete
them in Xcode if you no longer need them. Every other simulator stays too. The bridge
keeps its own list of what it created (`~/.config/agentpier-device-bridge/ios/created.json`),
so when you pair that Mac again, those simulators show as created by AgentPier and
are AgentPier's again once you add them. Until you add or delete them they still
count toward that Mac's 5 created simulators. A Mac that sleeps or goes offline shows its
simulators as not connected; calls answer `DEVICE_UNAVAILABLE` at once, a takeover
ends, and the simulators return with the same ids and grants. AgentPier's own shutdown
leaves simulators running.

### Troubleshooting a Mac

- **"iOS Simulators: not available".** Follow the row's line (table above); then wait a
  minute or restart the bridge.
- **A new simulator takes minutes to start.** Its first boot sets up the simulator's
  data, which on a slow Mac can take several minutes; the bridge waits up to 5
  minutes for it. Later boots are much faster.
- **The screen stays on screenshots, taps are refused** (`DEVICE_SIMULATOR_DRIVER_NOT_READY`).
  WebDriverAgent is still downloading, still starting on that simulator, or failed:
  the Mac's row says whether the download is done or failed. Its first start on a
  new simulator can take a few minutes on a slow Mac; try again then. After a failed
  download use **Try again**. The bridge's log
  (`~/Library/Logs/agentpier-device-bridge.log`) names the cause.
- **`DEVICE_SIMULATOR_DRIVER_IN_USE`.** Your Appium or an Xcode UI test runs
  WebDriverAgent on that simulator. Stop it, or use another simulator.
- **`DEVICE_BRIDGE_SIMULATOR_APPS_OFF`.** Simulator apps are turned off for that Mac.
  Turn on its **Simulator apps** switch under **Devices › Computers**, or run
  `agentpier-device-bridge ios apps on` there.
- **`DEVICE_APP_WRONG_PLATFORM`.** The app was built for iPhones. Build it for the
  simulator (`xcodebuild -sdk iphonesimulator …`) and install that build.
- **A Mac paired by its LAN address stays Offline.** Allow the bridge on the local
  network ([above](#macos-allow-the-bridge-on-the-local-network)).

## iPhones on a Mac

A paired Mac with Xcode ([iOS Simulators on a Mac](#ios-simulators-on-a-mac)) also
offers the real iPhones connected to it. Once you add one, it works through the same
device tools, grants, live view and takeover as a simulator, as far as a real iPhone
allows: it is **for use only**. AgentPier never erases it, never deletes your apps on
it, and never creates, starts or stops it. Its row under **Devices › Computers** shows
an **iPhones** part below the simulators. This was verified with an iPhone 17 Pro Max
on iOS 27.2.1, Xcode 26.6 and a Mac mini (M4). iPads take the same path but were not
tried on hardware.

### What the Mac and the iPhone need

- **Xcode** on the Mac, as for the simulators (the Command Line Tools are not enough).
- **A paid Apple developer account of your own**, signed in to Xcode under **Xcode ›
  Settings › Accounts**. A free Apple ID ("Personal Team") cannot sign the UI driver
  below and is never offered. If your account has several teams, you choose one.
- **The bridge in your logged-in desktop session.** Signing the UI driver needs the
  login keychain of the desktop session, so the bridge must run from its autostart
  (the LaunchAgent the pairing sets up), not from a plain SSH login. Stay logged in to
  the Mac's desktop.
- **On the iPhone:** iOS 17 or later; connected to the Mac with a cable, unlocked and
  **trusted** (tap **Trust** when it asks); **Developer Mode** on (**Settings ›
  Privacy & Security › Developer Mode**, then restart the iPhone). At each new
  connection the Mac prepares the iPhone for development (it mounts Apple's developer
  disk image, which may need the internet the first time); the row says "Preparing"
  meanwhile.

A Linux computer has no iPhones, and `AGENTPIER_DEVICE_BRIDGE_IOS=off` turns them off
on a Mac together with the simulators.

### One-time setup

1. **An Apple Development certificate** for this Mac: **Xcode › Settings › Accounts ›
   <your team> › Manage Certificates › + › Apple Development**. When Xcode says your
   account already has a certificate whose private key is not in this Mac's keychain
   (it was made on another Mac), import that key from the other Mac, or let Xcode
   revoke and recreate the certificate (revoking breaks signing on the other Mac).
2. **Let codesign use the key without asking.** Without this, codesign waits for a
   password dialog ("Always Allow") on the Mac's desktop, and the row says that
   signing could not reach the keychain (`WDA_KEYCHAIN_LOCKED`). Run once in Terminal
   on the Mac (it asks for your login password):

   ```sh
   security set-key-partition-list -S apple-tool:,apple:,codesign: -s ~/Library/Keychains/login.keychain-db
   ```

3. **Choose the team.** The Mac's row has an **Apple team** select (German:
   **Apple-Team**) with **None** and the paid teams Xcode lists on that Mac, nothing
   else (⌘K: "Apple team", "Apple-Team", also "Team ID"; without a Mac that offers a
   team it says so). You can
   also set it on the Mac; whichever change came last wins:

   ```sh
   agentpier-device-bridge ios team <TEAM_ID>
   agentpier-device-bridge ios team off
   ```

   The Mac accepts only a team that Xcode lists as paid there
   (`DEVICE_BRIDGE_TEAM_UNKNOWN` otherwise). Each change made in AgentPier is recorded
   in the audit log.

4. **At the first start of the UI driver on the iPhone, keep it unlocked.** At the
   first start of AgentPier's UI driver (and again after it is reinstalled), the
   iPhone asks for its passcode to allow UI automation: enter it on the iPhone. Until
   you do, the start waits (about 40 seconds); if nobody enters it, the iPhone counts
   as locked (`DEVICE_LOCKED`). It may also need **Settings › Developer › Enable UI
   Automation** turned on, or the developer trusted under **Settings › General › VPN &
   Device Management**. The live view says which.

### The Mac's row and Add iPhone

The iPhones part reads "iPhones: ready (team <name>)" when the Mac can sign, "iPhones:
building the UI driver …" while it builds, "iPhones: the UI driver could not be built"
after a failed build, and "iPhones: not ready" with the step to take:

| Problem                                                | What the row says                                                                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `XCODE_MISSING`, `XCODE_LICENSE`, `XCODE_FIRST_LAUNCH` | Install Xcode, accept its licence, or open it once, as for the simulators.                                           |
| `DEVICECTL_FAILED`                                     | Xcode's device tools did not answer. Restart the bridge.                                                             |
| `XCODE_NO_ACCOUNT`                                     | Sign in to Xcode with your Apple developer account (Xcode › Settings › Accounts).                                    |
| `TEAM_NOT_SET`                                         | Choose your Apple developer team.                                                                                    |
| `TEAM_FREE`                                            | Free Apple IDs cannot sign the UI driver. Sign in with a paid account and choose its team.                           |
| `TEAM_UNKNOWN`                                         | Xcode on this computer no longer lists that team (the select shows it as "not listed by Xcode"). Choose another one. |

The UI driver's own problems come with **Try again**, which builds it once more:

| Problem               | What the row says                                                                                                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WDA_DOWNLOAD_FAILED` | The source could not be downloaded from GitHub. Check the Mac's internet connection.                                                                                                                                                                          |
| `WDA_BUILD_FAILED`    | Xcode could not build it. The bridge's log names the build log.                                                                                                                                                                                               |
| `WDA_SIGNING_FAILED`  | Xcode could not sign it with your team: this Mac may have no Apple Development certificate with its private key (also when Xcode says "No signing certificate"). Create or fix it under Manage Certificates, and check that the team can register the iPhone. |
| `XCODE_NO_ACCOUNT`    | Xcode found no account to sign with while building. Sign in to your paid team in Xcode › Settings › Accounts.                                                                                                                                                 |
| `WDA_FAILED`          | It could not be built for another reason. The bridge's log names the cause.                                                                                                                                                                                   |
| `WDA_KEYCHAIN_LOCKED` | Signing needs the Mac's login keychain: start the bridge from the desktop, not over SSH, and run the command above (shown to copy).                                                                                                                           |

Below it, **iPhones on <Mac>** lists every iPhone the Mac sees, with its model, iOS
version, connection and state, and the step for one that is not ready:

| State              | What the row says                                                                      |
| ------------------ | -------------------------------------------------------------------------------------- |
| Ready              | **Add iPhone …** (once the Mac can sign)                                               |
| Not trusted        | Unlock the iPhone and tap Trust on it.                                                 |
| Developer Mode off | Turn on Settings › Privacy & Security › Developer Mode on the iPhone, then restart it. |
| Preparing          | Preparing the iPhone for development …                                                 |
| iOS too old        | Needs iOS 17 or later.                                                                 |
| Not connected      | Not connected. Plug it into this Mac with a cable and unlock it.                       |

⌘K "Found iPhones" ("Gefundene iPhones", also "Developer Mode", "Entwicklermodus"
and "Trust iPhone") brings the first Mac's found iPhones into view. **Add iPhone …**
(⌘K: "Add iPhone", "iPhone hinzufügen") names it by its name on the
Mac and adds it with **Offer to agents and sessions**. The dialog says what that
means: agents and sessions you give the iPhone to can open and operate every app on
it, including your own, read and write the files of apps you built for development,
and install apps signed for it. The **Simulator apps** switch does not apply to an
iPhone: its apps run sandboxed on the phone, and only apps signed for it install, so
adding it is the consent. A ready iPhone on a Mac that cannot sign yet shows that the
Mac's line above says what to do. Nothing about a found iPhone is offered to an agent
or a session until you add it and give it to them.

The iPhone's row under **Devices** reads "iPhone on <Mac>", **Connected** or **Not
connected** with the reason (for example "Developer Mode is off on this iPhone"), and
offers **Remove …** only. A grant has no "may reset and delete" for it.

### What agents and sessions can do with an iPhone

The same tools as on a simulator, with these differences:

| Tool or thing                                                    | On an iPhone                                                                                                                                                                                                                                                     | Why                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `device_create`, `device_reset`, `device_delete`, start and stop | `DEVICE_NOT_SUPPORTED`; it runs while it is connected, and is never stopped when idle                                                                                                                                                                            | A real phone is never made, erased or deleted by AgentPier          |
| `device_ui`, tap, swipe, type                                    | WebDriverAgent on the iPhone, reached through a USB forward                                                                                                                                                                                                      | The UI driver runs on the phone                                     |
| Locked screen                                                    | `DEVICE_LOCKED` for the screen's tools while it is locked with a passcode; the agent is told to ask you. `device_key home` unlocks only a phone without a passcode                                                                                               | AgentPier cannot enter your passcode                                |
| `device_key`                                                     | home, volume_up, volume_down, enter, tab and delete; **power is refused** (`DEVICE_KEY_NOT_SUPPORTED`)                                                                                                                                                           | A passcode iPhone that AgentPier locked could not be unlocked again |
| `device_screenshot`                                              | PNG from WebDriverAgent only                                                                                                                                                                                                                                     | devicectl has no screenshot                                         |
| Live view                                                        | WebDriverAgent's video only; while it does not run, the view says why                                                                                                                                                                                            | No picture without the UI driver                                    |
| `device_install`                                                 | An `.app`, a `.zip` with one `.app`, or an `.ipa` **built for iPhone (`-sdk iphoneos`) and signed for this iPhone** (development or ad hoc with its UDID). Unsigned apps answer `DEVICE_APP_NOT_SIGNED_FOR_DEVICE`, simulator builds `DEVICE_APP_WRONG_PLATFORM` | iOS installs only signed apps; AgentPier never signs on your behalf |
| `device_push`, `device_pull`                                     | The data container of a **development-signed** app only; an App Store app answers `DEVICE_APP_CONTAINER_UNAVAILABLE`                                                                                                                                             | The phone opens containers of debuggable apps only                  |
| `device_apps`, launch, stop                                      | Through devicectl                                                                                                                                                                                                                                                |                                                                     |
| `device_open_url`                                                | Through WebDriverAgent; while it is not ready, http and https open in Safari                                                                                                                                                                                     | devicectl has no "open URL"                                         |
| `device_logs`                                                    | What the apps AgentPier launched printed (the last 2 MiB per app); `tag` filters as text, `priority` has no effect; an app AgentPier did not launch has no lines                                                                                                 | The phone's unified log needs root on the Mac                       |
| `device_logs { crashes: true }`                                  | The newest 5 crash reports of the app from the phone (`.ips` of the last 7 days)                                                                                                                                                                                 | Reports live on the phone                                           |
| `device_shell`                                                   | Refused (`DEVICE_NOT_SUPPORTED`)                                                                                                                                                                                                                                 | iOS has no shell                                                    |
| `devices_list`                                                   | `kind: "phone"`, `platform: "ios"`, its `computer` and whether it is `connected`                                                                                                                                                                                 |                                                                     |

Nothing an agent sends runs on the Mac: the bridge only unpacks an app (without links)
and hands it to devicectl. It serves only typed operations with checked values, and
refuses AgentPier's own driver apps in every request. Like the phones of other
computers, the bridge serves any iPhone the Mac trusts; which one an agent may use is
your grant.

### The UI driver on the iPhone

The screen is read and operated through Appium's **WebDriverAgent** (BSD-3), of the
same pinned release as for the simulators (16.15.3). For an iPhone it cannot be
downloaded ready-made, so the bridge fetches its source from GitHub once, checks it,
and builds it with Xcode for your team under its own bundle id
(`dev.agentpier.wda.<team>`, so it never clashes with your own Appium's). It builds only
on demand (when an added iPhone is first used, or on **Try again**), once per release,
Xcode build and team; a failed build is tried again only on **Try again**, a new team, a
new Xcode, or a restart of the bridge. The first build registers the iPhone in your team.
The build log stays on the Mac (`~/.cache/agentpier-device-bridge/wda-device/`).

The runner starts at the first screen request on an unlocked iPhone connected by cable,
inside an Xcode test session on the Mac (a plain app launch cannot start it). It listens
on the **iPhone's own loopback** (ports 47701 and 47702), which nothing on the iPhone's
Wi-Fi network can reach, and the bridge forwards the two ports through usbmuxd to
ports of 47700 to 47799 on the **Mac's 127.0.0.1**. It ends after 10 minutes without a
screen request, when the cable is pulled, and with the bridge's stop.

**Your own Appium or Xcode UI tests.** A WebDriverAgent or UI test of yours on the
same iPhone is never used or stopped: the screen's tools answer
`DEVICE_IPHONE_DRIVER_IN_USE` until it ends.

**The live view** shows the runner's video. While no picture comes, it says why:

| The view says                                    | Meaning                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------- |
| The Mac is building or starting WebDriverAgent … | The first start can take minutes, and the iPhone asks for its passcode: enter it. |
| The iPhone is locked. Unlock it on the phone …   | AgentPier cannot enter the passcode; the view continues once you unlock it.       |
| Trust the developer on the iPhone …              | Settings › General › VPN & Device Management.                                     |
| Unlock the iPhone, enter the passcode …          | iOS is enabling UI automation: check Settings › Developer › Enable UI Automation. |
| … only while it is connected to the Mac by cable | A phone on the network only; plug it in.                                          |
| Another WebDriverAgent runs on this iPhone …     | Your Appium or Xcode tests; stop them.                                            |
| WebDriverAgent could not stream …                | It tries again by itself; the Mac's row says if something is wrong.               |

In a takeover the keys are **Home**, **Volume up** and **Volume down**; there is no
lock key. Typing goes to the focused field as it is, umlauts and emoji included.

**Keep the iPhone unlocked while agents work.** A locked iPhone can only be unlocked
by you. Set **Settings › Display & Brightness › Auto-Lock** to a long time (or
**Never**) for the session, and lock it yourself afterwards.

### Speed of an iPhone

From one run of the real-iPhone contract (`tests/integration/iphone-contract.test.js`,
[Testing](testing.md)) on a Mac mini (M4) with Xcode 26.6 and an iPhone 17 Pro Max on
iOS 27.2.1 by cable, through the bridge on that Mac; the element tree's range is from
the same runs on different screens:

| What                                        | Time                               | Source                             |
| ------------------------------------------- | ---------------------------------- | ---------------------------------- |
| UI driver build (once per release and team) | 12.5 s                             | contract run                       |
| UI driver start (until it answers)          | 3.7 s                              | contract run                       |
| Screenshot                                  | 0.36 s                             | contract run                       |
| Tap                                         | 0.63 s                             | contract run                       |
| Live view                                   | 28 frames a second                 | contract run                       |
| Screen overview (element tree)              | 5 to 15 s, depending on the screen | contract runs on different screens |

`node scripts/measure-device-bridge.mjs --iphone <UDID>` measures a paired Mac's iPhone
through a disposable AgentPier ([Testing](testing.md)).

### USB and the network

Connect the iPhone **by cable**. An iPhone with "Connect via network" that is not
plugged in keeps its apps, files, crash reports and logs, but its screen (the screen's
tools and the live view) answers `DEVICE_IPHONE_SCREEN_NEEDS_USB`: the runner listens
only on the iPhone's loopback, which is reached through the USB connection, and is
never opened on its Wi-Fi interface, where anyone on that network could control the
phone. Pulling the cable ends a call or the video at once with
`DEVICE_IPHONE_DISCONNECTED` and ends a takeover; plugged in again, it is the same
device with its grants, and the runner starts again on demand.

### Removing and unpairing

**Remove …** forgets the iPhone as a device; agents and sessions lose it. If the
iPhone is connected to its Mac and the Mac is online, the Mac ends and uninstalls
**AgentPier's own UI driver app** on it, and nothing else: your apps, files and
settings stay. AgentPier waits up to 10 seconds for that; the Mac finishes it after
that if it takes longer. **Unpair …** of the Mac first does the same for each of its
iPhones, then closes the connection, and names them in its confirmation.

An iPhone that is not connected at that moment, or whose Mac is offline, keeps the
driver app: nothing removes it later, so delete it on the iPhone yourself if you like
(touch and hold its icon, then **Remove App**). Either way the iPhone stays under its
Mac while that Mac is paired, where you can add it again.

### Troubleshooting an iPhone

- **"iPhones: not ready".** Follow the row's line (tables above). Teams and Xcode are
  read again every minute.
- **`WDA_KEYCHAIN_LOCKED`.** The bridge runs over SSH, or codesign may not use the key.
  Start it from the desktop (its autostart, or `agentpier-device-bridge start` in
  Terminal there), run the `security set-key-partition-list` command above once, then
  **Try again**.
- **`WDA_SIGNING_FAILED`.** The Apple Development certificate is missing or its key is
  on another Mac (One-time setup, step 1), or your team cannot register more iPhones.
- **The view says to trust the developer or to enable UI automation.** Do it on the
  iPhone (Settings › General › VPN & Device Management, or Settings › Developer ›
  Enable UI Automation); the view tries again by itself.
- **The view says "starting", then "locked".** At the first start of AgentPier's UI
  driver (and again after it is reinstalled), the iPhone asks for its passcode to
  allow UI automation: enter it on the iPhone. The start waits for it; if nobody
  enters it, the iPhone counts as locked. Unlock it and enter the passcode; the view
  tries again by itself.
- **`DEVICE_LOCKED`.** Unlock the iPhone; the next call works without a restart. Right
  after the UI driver's first start it can also mean the passcode prompt above went
  unanswered.
- **`DEVICE_IPHONE_DRIVER_IN_USE`.** Your own Appium or Xcode UI test drives the
  iPhone. Stop it.
- **`DEVICE_APP_NOT_SIGNED_FOR_DEVICE` or `DEVICE_APP_WRONG_PLATFORM`.** Build the app
  with `-sdk iphoneos` and sign it with a development or ad hoc profile that includes
  this iPhone.
- **The bridge's log** (`~/Library/Logs/agentpier-device-bridge.log`) names the cause
  of a failed build and where its build log is.

## Limits and automatic stop

Two limits, both under **Limits** on the page:

- **Devices in total**: 5 by default, 1 to 20.
- **Devices running at once**: 2 by default, 1 to 5. At the limit, starting another
  device stops the running device that was unused longest, unless every running device
  is in use; then the start is refused and says so.

A running device stops by itself after 15 minutes without use, or after 60 minutes
without use while you have its view open or hold it. Use is a tool call of an agent or
a session and your own input in a takeover; the view's screenshots are not. All devices stop when
AgentPier stops, and a device left running by a crashed AgentPier is stopped at the next
start. After such an unclean end the device boots cold once, so that nothing written
since its last saved state is lost.

## Not in this version

Decided for the first version (AGENTPIER-508), each with the ticket that would change
it:

- **Google's emulator, real Android phones on a paired computer, and the iOS Simulators
  and iPhones of a paired Mac.** An iPhone's screen needs the cable; AgentPier does not
  re-sign apps for an iPhone, has no full system log of it (only what the apps it
  launched print) and cannot enter its passcode; iPads were not tried on hardware
  (AGENTPIER-512). No other backends such as Cuttlefish or redroid (AGENTPIER-511). Those
  two might be lighter or bring a live view of their own on Linux, but are Linux-only
  and were not measured. Inside AgentPier a device comes from an exchangeable source
  whose devices end up as adb serials, so such a source needs no change to the tools.
- **One Android version and one device shape.** Android 16 at 720 × 1600; the larger
  1080 × 2400 was measured and dropped for slower screenshots and more image tokens
  per screenshot.
- **Nothing is installed on the device.** The video and typing beyond ASCII use the
  scrcpy server, an unmodified third-party helper that runs only while it is needed
  ([below](#the-scrcpy-server)); the overview of the screen is read by a helper of
  AgentPier's own that runs for one overview at a time
  ([The overview of the screen](#the-overview-of-the-screen)). Both are files in
  `/data/local/tmp` started as the `shell` user. No app, no keyboard app and no
  accessibility service are installed.
- **Only the window in front is listed,** as with `uiautomator dump`: not the status
  bar, the navigation bar, the keyboard or a second window on screen. The helper
  could list every window and wait for a named element; neither is built.
- **Your own agents and sessions only.** Not the agents of restricted users
  (AGENTPIER-513), not pipeline and other headless sessions (AGENTPIER-516).
- **Bridges on macOS and Linux only, for phones and a Mac's simulators.** No Windows
  computer, no emulator on a bridge computer, and no debugger attached through a
  bridge (AGENTPIER-515).
- **No assignment per project**, no devices in [backups](backups.md).
- **One device per agent or session automatically, or a throwaway device per task,**
  were considered and not built: the first costs gigabytes of disk and memory per
  agent, the second loses every login each time. Named devices that you assign keep
  their state and bound the memory, and **Create devices** covers the fresh device for
  one test.

## What a device can reach

- **The network and the host's loopback.** A device reaches the network like any
  program on the host, including services that listen only on the host's loopback
  (inside the device, `10.0.2.2` is the host). That is intended, for testing a local
  development server on a phone; treat giving someone a device like giving them a
  shell on the host's network.
- **A device gives a network-blocked session the network.** A session whose nono
  profile blocks the network (`network.block`) reaches none on the host, but a device
  assigned to it does, and `device_shell` runs commands there. From inside a device
  such a session reaches the internet, every service on the host's loopback, and
  AgentPier's own adb server (`10.0.2.2:47600` from inside the device), which asks
  for no credentials; through it the session lists every running device and runs
  commands on each, around your assignments and while you hold a device. Checked with
  two emulators on macOS: a session with one device sent adb's `host:devices` and
  `host:transport:<the other device>` with the device's `nc` and ran a shell command
  on the device it was not given. **Do not assign a device to a session whose sandbox
  is meant to keep it off the network, and do not let such a session create one.**
- **Loopback adb is not an access boundary.** AgentPier runs its own adb server on
  `127.0.0.1:47600` and each running device listens on two loopback ports from
  `47602` to `47621`. The adb server asks for no credentials: any local process
  that can open a TCP connection to loopback, of any account on the host, lists the
  devices and runs commands on every running one through it (checked with a plain
  socket and no adb key). Assignments decide which tools AgentPier offers to an agent
  or session; they do not isolate a device from other local processes, and AgentPier
  adds no firewall.
  - A device's **console port** (the even one) asks for a token that the emulator
    keeps in `<data dir>/devices/home`; without it a command such as `kill` is
    refused (checked). Its **adb port** (the odd one) is the device's own adb
    endpoint, which authenticates a client by its adb key; AgentPier's key is in the
    same folder (not tried with another key). A process that cannot read the data
    folder has neither, but the adb server in front of them asks for none.
  - **Sessions without a sandbox** run as the AgentPier account and reach all of
    this, whatever you assigned.
  - **[Sandboxed sessions](sandbox.md)** depend on their nono profile. nono allows
    the network by default, loopback included, so such a session can talk to the adb
    server directly, around the assignments; it cannot read the adb key or the
    console token, which lie in a folder it is not granted. A profile that blocks
    the network (`network.block`) blocks loopback as well, and AgentPier opens no
    device port for a session; such a session reaches the adb server only from
    inside a device it was given (see "A device gives a network-blocked session the
    network" above), which is enough to reach every other running device. (Read from nono's documented behaviour and AgentPier's launch code; not
    tried with a device under nono.)
  - **The device tools work in every sandboxed session** all the same: they go to
    the AgentPier server over the session's granted Unix socket, and the server
    talks to adb.
- **Nothing listens beyond loopback**, and the emulator's unauthenticated gRPC endpoint
  stays off.
- **Your own Android setup stays untouched.** The emulator and adb run with their own
  home, SDK and adb key below `<data dir>/devices`, never with `~/.android`, the default
  adb port 5037 or an SDK elsewhere on the machine.
- **The service's environment is not handed on**, except what a program needs to run:
  the emulator and adb get neither the SSH agent's socket (`SSH_AUTH_SOCK`) nor the
  display of a desktop session (`DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`). The proxy
  variables (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`) are handed on, because the
  device's network and the emulator's own requests may need them; a device therefore
  uses the proxy AgentPier itself was started with.

## What runs on the host

Measured with the pinned emulator 37.3.10 and platform-tools 37.0.3 on macOS (Apple
silicon) and Ubuntu 24.04 with KVM.

- **The scrcpy server on a device.** While a view shows a device's video, and for
  each typing call with text beyond ASCII, one `adb shell` child of AgentPier runs
  scrcpy's server inside the device ([The scrcpy server](#the-scrcpy-server)). It
  opens no port on the host: AgentPier reaches it through its own adb server.
- **The overview helper on a device.** For each overview one `adb exec-out` child of
  AgentPier runs the helper inside the device for 0.1 to 0.6 s (up to 10 s with
  `wait: "idle"`); its process there takes about 135 MB while it lives and is gone
  afterwards. It opens no socket and no port
  ([The overview of the screen](#the-overview-of-the-screen)).
- **Processes.** One adb server for all devices
  (`adb -L tcp:localhost:47600 server nodaemon`, a child of AgentPier), and per running
  device the emulator (`qemu-system-…-headless`) with two helpers it starts itself:
  `netsimd` (Bluetooth and Wi-Fi simulation) and `crashpad_handler`. The emulator and
  its helpers are one process group and end together.
- **The emulator calls adb itself.** If AgentPier's adb server is gone while a device
  runs, that call starts a detached adb server on the same port, which on Linux
  ignores `SIGTERM`. AgentPier ends such a server of its own installation with
  `adb kill-server` before it starts its own, and a restarted server lists a running
  device again within about three seconds. `adb connect` is never used: it would add
  a second connection to the same device.
- **Listeners**, all on `127.0.0.1` or `::1`: the adb server on 47600; per device its
  console and adb port (47602 to 47621) and three ports the system assigns; `netsimd`
  on two assigned ports and the fixed port 6402. The emulator and `netsimd` also hold
  UDP sockets without a bound address for the device's outgoing traffic; they offer
  no service. adb's own mDNS discovery, which would open UDP port 5353 on every
  interface, is turned off.
- **Crash reports.** `crashpad_handler` is started with an upload address of Google's
  although the emulator runs with `-no-metrics`. Whether it would upload a crash was
  not tested; its database stayed empty in every run.
- **A warning in the device's log is expected:** "Requested adb port (47603) is outside
  the recommended range [5555,5586]". The ports are outside that range on purpose,
  so that an adb server of yours does not find AgentPier's devices.
- **The system image** is Google's `google_apis` image for Android 16, a `userdebug`
  build, with Chrome 133. At a device's first start, and again after a reset,
  Chrome's first-run screens are turned off and Chrome is told to keep a page's
  accessibility tree ([The overview of the screen](#the-overview-of-the-screen)). AgentPier signs no Google account in on a
  device and installs no Play Store; what you sign in to yourself in a takeover stays
  on the device until it is reset.
- **A device on disk** is 3.7 to 4.3 GB after its first start and stop; 2.6 GB of that
  is the saved memory of its last state.
- **After a hard end** (a crash, a kill, a reboot of the host) a device's lock files
  stay in its folder and do not keep it from starting. Its next start is a cold boot.

### The scrcpy server

[scrcpy](https://github.com/Genymobile/scrcpy) is Genymobile's open-source tool for
showing and controlling an Android device (Apache License 2.0). AgentPier uses only
its server component, the part that runs on the device: version 5.0.1, one file of
734 KB, downloaded from the project's GitHub release with a pinned size and SHA-256
and kept in `<data dir>/devices/sdk/scrcpy`. Nothing of scrcpy runs on the host.

- **What it does.** It records the device's screen as H.264 (the device's software
  encoder, Baseline profile) for the view, injects your touches and keys while you
  control a device over the video, and sets the clipboard and presses PASTE for
  typing.
- **How it runs.** AgentPier copies the file to `/data/local/tmp/agentpier-scrcpy-server.jar`
  on the device (once per run of a device and per installed version, under a
  temporary name that is then renamed; a reset removes it) and starts it with
  `adb shell … app_process`, as the device's `shell` user, with these choices: no
  audio, the device is neither woken nor kept awake, its clipboard is not sent to the
  host by itself, and the server neither deletes its file nor changes device
  settings when it ends. It ends when AgentPier closes its connection: with the last
  view that shows the video, after each typing call, when the device stops, is reset
  or deleted, and when AgentPier stops.
- **No further port.** AgentPier connects to the server's socket inside the device
  through its own adb server (`127.0.0.1:47600`), without `adb forward`. What holds
  for that adb server holds here too: a local process that can talk to it reaches a
  running device, the helper included ([What a device can reach](#what-a-device-can-reach)).
- **One pinned unit.** The server speaks a protocol of scrcpy's own that may change
  with every scrcpy release, and refuses a client that names another version. So the
  file, its version and AgentPier's code for it are pinned together, and a file of
  another version is never started.
- **Your own scrcpy is not involved.** A scrcpy you have installed, and its server on
  a device of yours, are untouched: AgentPier's file has its own name and its server
  its own socket.

## Files

Everything lives below `<data dir>/devices`, readable by the AgentPier account only:
`sdk` (the components), `avd` (the devices), `home` (adb keys and emulator state),
`downloads`, `run` (with `run/transfers`, the private copies of files on their way
to or from a device, removed after each call), `logs` (the emulator output of each
device's last start), `settings.json`, `devices.json`, `session-grants.json`
(which devices are assigned to which session) and `agent-grants.json` (which devices
are assigned to which agent, and the workspace folder recorded for it). **System status › Storage** lists it as **Android
devices**.

If `devices.json` cannot be read at a start (cut off by a crash, edited by hand),
AgentPier keeps it as `devices.json.damaged-<time>`, says so in the server log, and
lists every device whose folder exists under `avd` again as **Recovered device 1**,
**2** and so on, created by you. Their contents are untouched; names, creators and
assignments are lost, so rename the devices or delete the ones you do not need. The
kept file is yours to inspect and delete.

A record of a device kind this version does not know, written by a later AgentPier
(after a downgrade), is no damage: AgentPier keeps it in `devices.json` unchanged,
writes it back with every change, and names only how many such records there are in
the server log. The device does not appear in the list, counts toward no limit and
cannot be used or assigned until you upgrade again; an assignment of it does nothing
meanwhile.

The same holds for `session-grants.json` and `agent-grants.json`: a file that cannot
be read, or that holds an entry AgentPier cannot read, assigns nothing there, is kept
as `session-grants.json.damaged-<time>` or `agent-grants.json.damaged-<time>` and
named in the server log; the file itself is then written anew from the entries that
could be read. Assign the devices again; the kept file shows what was assigned.

Two things the emulator writes elsewhere and AgentPier cannot redirect: its crash
database under `/tmp/android-<account>/`, and on Linux `netsimd` logs in the same folder.
On Linux `netsimd` also keeps its small `netsim.ini` files in the account's runtime
folder (`/run/user/<uid>`); on macOS they are in `<data dir>/devices/run/tmp`.

**Devices are not part of backups.** Neither the components nor any device is in a
backup or restored from one ([backups](backups.md)): the components are a download, and
a device is several gigabytes of emulator state. After a restore on a new host, install
the components and create the devices again.

## Troubleshooting

The page shows each of these in words; the codes appear in the audit log, the server
log and the installer's result.

| Code                                                                               | Meaning and what to do                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEVICES_PLATFORM_UNSUPPORTED`                                                     | No emulator build for this host. Use macOS on Apple silicon or Linux x64.                                                                                                                                                                                                                                                                  |
| `DEVICES_KVM_MISSING`                                                              | Linux has no `/dev/kvm`. Turn on hardware virtualization in the firmware, or nested virtualization for a virtual machine.                                                                                                                                                                                                                  |
| `DEVICES_KVM_DENIED`                                                               | AgentPier may not open `/dev/kvm`. Add its account to the `kvm` group (`sudo usermod -aG kvm <name>`), sign that account in again and restart AgentPier.                                                                                                                                                                                   |
| `DEVICES_SDK_UNUSABLE`                                                             | The downloaded emulator does not start. On Linux install `libx11-6` and `libx11-xcb1`; the page names the missing libraries when the system reports them. Then **Try again …**.                                                                                                                                                            |
| `DEVICES_DOWNLOAD_FAILED`, `DEVICES_DOWNLOAD_STALLED`                              | The download broke off or stopped making progress. Check the connection to `dl.google.com`, and for the scrcpy server to `github.com` and `release-assets.githubusercontent.com`, and **Try again …**; it continues.                                                                                                                       |
| `DEVICES_CHECKSUM_MISMATCH`, `DEVICES_ARCHIVE_INVALID`                             | A downloaded archive was not the pinned one or could not be unpacked. It was discarded; **Try again …**.                                                                                                                                                                                                                                   |
| `DEVICES_DISK_SPACE`, `DEVICE_DISK_SPACE`                                          | Too little free space for the components or for another device. Free up space or delete a device.                                                                                                                                                                                                                                          |
| `DEVICES_INTERRUPTED`                                                              | AgentPier stopped during the installation. **Try again …** continues the download.                                                                                                                                                                                                                                                         |
| `DEVICES_INSTALL_FAILED`                                                           | The installation or removal failed for another reason. Try again; check the free space and the server log.                                                                                                                                                                                                                                 |
| `DEVICES_IN_USE`, `DEVICES_OPERATION_RUNNING`                                      | A device runs, or the components are being installed, updated or removed. Stop the devices, or wait.                                                                                                                                                                                                                                       |
| `DEVICE_LIMIT_TOTAL`, `DEVICE_LIMIT_RUNNING`                                       | A limit is reached. Delete or stop a device, or raise the limit.                                                                                                                                                                                                                                                                           |
| `DEVICE_BOOT_TIMEOUT`                                                              | The device did not finish booting within 3 minutes. Start it again; if it keeps failing, reset it.                                                                                                                                                                                                                                         |
| `DEVICE_EXITED`                                                                    | The emulator ended by itself, during the boot or while running. Start the device again; `<data dir>/devices/logs/<id>.log` holds its last output.                                                                                                                                                                                          |
| `DEVICE_PORTS_BUSY`                                                                | Another program uses AgentPier's loopback ports 47600 to 47621. Close it and start the device again. The ports are fixed.                                                                                                                                                                                                                  |
| `DEVICE_IMAGE_MISSING`                                                             | The system image a new or reset device needs is not installed, usually because an update of the components has not run yet. Update the installation, then try again. A device on an earlier image still starts until it is reset.                                                                                                          |
| `DEVICE_ADB_FAILED`, `DEVICE_ADB_TIMEOUT`                                          | AgentPier could not reach the device through adb. Stop the device and start it again. When the page says that port 47600 is used by another program, see "A second AgentPier on the same machine" below.                                                                                                                                   |
| `DEVICE_FORBIDDEN`, `DEVICE_CREATE_FORBIDDEN`                                      | A session used a device it was not given, tried to reset or delete without that permission, or to create a device without it. Assign the device or allow the action for the session.                                                                                                                                                       |
| `DEVICE_HELD`                                                                      | You are holding the device, so a call of an agent or a session on it was refused, or ended if it was running. They are told when you hand the device back.                                                                                                                                                                                 |
| `DEVICE_NOT_HOLDER`, `DEVICE_LEASE_HELD`, `DEVICE_INPUT_DROPPED`                   | In the view: you sent input without having taken the device over (or after your lease ended); another login of yours holds the device (move the takeover to this one); or input came faster than the device takes it and was not sent.                                                                                                     |
| `DEVICE_TRANSFER_UNAVAILABLE`                                                      | AgentPier could not create its private folder for a file on its way to or from a device (`<data dir>/devices/run/transfers`): the data folder is not writable for the service user. Check its owner and permissions.                                                                                                                       |
| `DEVICE_PATH_OUTSIDE`, `DEVICE_FILE_NOT_FOUND`, `DEVICE_FILE_TOO_LARGE`            | A file for a device was outside the session's working folder, missing, or larger than 200 MB (to a device) or 50 MB (from it). `DEVICE_PATH_OUTSIDE` also when the working folder itself was moved or replaced since the session started: reload the session.                                                                              |
| `DEVICE_TEXT_UNSUPPORTED`, `DEVICE_ELEMENT_STALE`, `DEVICE_INPUT_INVALID`          | A text with a control character other than a line break and a tab, an element number of an outdated overview, or a malformed argument. The session or agent is told what to do instead.                                                                                                                                                    |
| `DEVICE_TEXT_COMPONENT_MISSING`                                                    | Text beyond plain ASCII was to be typed, and the scrcpy server is not installed. Update the components under **Devices**; plain ASCII is typed meanwhile.                                                                                                                                                                                  |
| `DEVICE_TEXT_UNCERTAIN`                                                            | The device did not confirm a text: it may have arrived in full, in part or not at all (a paste that was not acknowledged, keys the device did not take in time). Look at the field before typing again.                                                                                                                                    |
| `DEVICE_TEXT_TOO_LONG`                                                             | Android: more than 2,000 characters of plain ASCII were to be typed while the scrcpy server is not installed; send the text in parts, or update the components under **Devices**. iOS Simulator: more than fits in one call (`maxCharacters`, about 1,333 for an agent, 1,833 for a session); send the text in parts.                      |
| `DEVICE_HELPER_FAILED`, `DEVICE_HELPER_TIMEOUT`                                    | The scrcpy server did not start on the device (nothing was typed). Try again; if it keeps failing, stop the device and start it again.                                                                                                                                                                                                     |
| `DEVICE_COMMAND_FAILED`, `DEVICE_SCREEN_UNAVAILABLE`, `DEVICE_CALL_TIMEOUT`        | The device refused an action (the session gets its words), did not deliver its screen, or a call took longer than 140 seconds.                                                                                                                                                                                                             |
| `DEVICE_ASSIGNMENT_INVALID`, `DEVICE_SESSION_INELIGIBLE`                           | An assignment named a device that no longer exists, or a session that cannot be given devices (see [Devices for coding sessions](#devices-for-coding-sessions)).                                                                                                                                                                           |
| `DEVICE_AGENT_INELIGIBLE`, `DEVICE_RUN_FORBIDDEN`, `DEVICE_OWNER_TURN_REQUIRED`    | An agent that cannot be given devices, a run that gets none, or a create, reset or delete outside a turn you started (see [Devices for agents](#devices-for-agents)).                                                                                                                                                                      |
| `DEVICE_PULL_READONLY`, `DEVICE_PASS_INVALID`                                      | An agent's run may not change files in its workspace, so nothing was copied from the device; or a lead tried to pass on a device it does not have.                                                                                                                                                                                         |
| `DEVICE_UNAVAILABLE`                                                               | Devices cannot be used right now. The page names the reason: the host's own (see the first rows), the components are not installed (`DEVICES_NOT_INSTALLED`) or being installed or removed, AgentPier is stopping (`DEVICES_SHUTTING_DOWN`), or the device was created by a newer AgentPier version and cannot run here (`DEVICE_SOURCE`). |
| `DEVICE_START_FAILED`, `DEVICE_START_CANCELLED`, `DEVICE_BUSY`                     | The device could not be started (start it again; restart AgentPier if it keeps failing), its start was cancelled by a stop, reset or delete, or another operation runs on it right now (try again in a moment).                                                                                                                            |
| `DEVICE_NAME_INVALID`, `DEVICE_NAME_TAKEN`, `DEVICE_NOT_FOUND`                     | A name that is not 1 to 40 characters, a name another device has, or a device that does not exist (also a device a session or an agent was not given).                                                                                                                                                                                     |
| `DEVICE_NOT_RUNNING`                                                               | In the view: you tried to take over a device that is not running. Start it first.                                                                                                                                                                                                                                                          |
| `DEVICE_ADB_CANCELLED`                                                             | A call on the device was cancelled: its turn or session ended, or the agent's runtime gave it up.                                                                                                                                                                                                                                          |
| `DEVICE_PULL_SANDBOXED`                                                            | A sandboxed session asked for a file from a device (see [Files stay in the session's working folder](#files-stay-in-the-sessions-working-folder)).                                                                                                                                                                                         |
| `DEVICES_TERMS_REQUIRED`, `DEVICES_SETTINGS_INVALID`, `DEVICES_DOWNLOAD_CANCELLED` | An installation without accepting the terms, limits outside 1 to 20 devices and 1 to 5 running, or an installation you cancelled.                                                                                                                                                                                                          |
| `DEVICE_STOP_FAILED`                                                               | The device did not stop. The row keeps **Stop**: use it again (reset and delete try the stop again too); restarting AgentPier ends what is left of it.                                                                                                                                                                                     |

Also worth knowing:

- **An emulator of your own on the same machine.** The emulator's Bluetooth helper
  `netsimd` listens on the fixed loopback port 6402. An emulator you start yourself
  (Android Studio) uses the same port, so the two may collide or share one helper.
  Stop one of them if a device fails to start while your own emulator runs.
- **A second AgentPier on the same machine.** The adb port 47600 and the device ports
  are fixed, so only one AgentPier per machine can run devices at a time (a stage
  instance beside the installed service, for example). The second one never ends the
  first one's adb server: AgentPier ends only an adb server of its own data
  directory, and one it cannot identify (the `lsof` or `ss` program is missing) it
  leaves alone as well. Its devices then fail to start and say that the port is used
  by another program. Stop the devices of the other instance, or that instance.
- **Memory.** A running device takes 3 to 6 GB of host memory. Lower **Devices running
  at once** on a small host.
- **Restricted users** do not see the page; for them its routes answer like unknown
  ones.

### Known limits and what was not verified

What this version does not do, and what was read or reasoned rather than tried:

- **Hosts.** The emulator, the device actions through a session, the view with its
  video and the takeover ran on a real emulator on macOS (Apple silicon) only; on Linux x64 they
  run in the workflow `.github/workflows/android-devices.yml`, not by hand. The
  agents' tool was run through the pinned OpenClaw and Hermes on macOS only, on
  devices that are not Google's emulator ([testing](testing.md#android-devices)).
- **The overview helper** ran on the emulator on macOS (Apple silicon) only. On Linux
  x64 it runs in the workflow's contract, which was not run for this change; the job
  that rebuilds the helper there and compares it with the committed file was never
  run either, and whether another patch release of JDK 21 builds the same bytes is
  not known (the job then says so, and the fix is a rebuild). Android versions
  other than the pinned Android 16 were not tried: the helper reaches two hidden
  constructors by reflection, and a device where that fails is read with
  `uiautomator`.
- **Not tried with the overview:** an enabled screen reader (that it keeps running
  is read from Android's source), apps that embed a WebView and Chromium-based browsers a session installs itself
  (only Chrome was measured for the five-second loss and only Chrome reads the
  command-line file with the switch, so a page inside another app may drop out of
  the overview five seconds after its first one; the image holds no such app to
  measure with), a rotated screen, and a
  window that forbids screen capture. What the helper's connection changes for an
  app is what `uiautomator`'s did: while it reads, the system reports accessibility
  as enabled, which an app can see.
- **`netsimd` on Linux** keeps `netsim.ini` in `$XDG_RUNTIME_DIR` (`/run/user/<uid>`);
  only `TMPDIR` is redirected into the data folder. Setting `XDG_RUNTIME_DIR` for the
  emulator was not tried.
- **An adb server of yours on port 5037** does not see AgentPier's devices: checked on
  Linux, and on macOS only with a second server on another port.
- **Two devices share one `netsimd`** on the fixed port 6402. A collision with an
  emulator you run yourself is expected from that and was not provoked.
- **The device's own adb port** (the odd one) was not tried with a foreign adb key,
  and a sandboxed session's way to the adb port was read from nono's documentation
  and the launch code ([What a device can reach](#what-a-device-can-reach)).
- **A file that grows while it is pulled** is cut at the limit and refused
  (`DEVICE_FILE_TOO_LARGE`); it never fills the host's disk.
- **A call that a takeover ended** (`push`, `install`, `shell`) leaves on the device
  what it had done until then.
- **The note to a session** after a hand-back is sent once; a failure is logged and
  not retried, and the paste into a real CLI was not exercised (the tests replace the
  delivery). `request_takeover` runs through no pinned runtime in a test; it is tested
  on the shared bridge and its schema through the Hermes plugin check.
- **On Hermes** a call is not aborted when its turn is stopped: it is refused when its
  turn on the device comes, or runs to its own time limit when it had begun. An agent
  with a Telegram bot for other people still lists the tool there, and every call
  answers `DEVICE_AGENT_INELIGIBLE`
  ([Hermes runtime](hermes-runtime.md)).
- **The device list names three assignments** and counts the rest; the session's and
  the agent's device choice list devices by name without their state.
- **In the agent's Access tab** the save bar keeps "Applies before the next message."
  also when only devices changed, which apply at once, and the search entry "<agent> ·
  Android devices" opens the tab without scrolling to the group.
- **The view** takes one finger: no pinch. On pictures it takes one gesture per
  press (no drawn path). The screen is not operable with the keyboard alone (the keys
  and the text field are). A takeover is not audited.
- **Video was verified in Chrome on macOS** against the real emulator, and in
  Playwright's Chromium against a generated H.264 stream. **Real Safari, an iPhone or
  iPad, and Firefox were not tried**: the spike decoded the device's stream in
  Playwright's WebKit build only. A browser whose decoder fails is shown pictures.
- **The cost of encoding on Linux x64 was not measured.** On Apple silicon the
  emulator's software encoder took 1 to 1.7 host cores while the screen moved. The
  Linux contract only requires five frames a second of a moving screen.
- **Protected windows may be black in the video.** Apps that forbid screen capture
  (`FLAG_SECURE`: some banking apps, password fields in some apps, DRM video) are
  blanked for a screen recording. Not tried; the screenshots of the picture stream
  and of the tools are taken by the same `shell` user and are expected to behave
  alike.
- **Rotation was not tried.** A device that turns its screen restarts the video with
  a new size, which the view takes over from the stream; the devices AgentPier creates
  are portrait phones, and no test rotates one.
- **The video is never recorded or stored**, and has no sound.
- **Typing through the clipboard** was checked in the fields named under
  [Typing](#typing), on macOS. Not tried: apps with their own text engines (games,
  terminal emulators), fields that transform pasted text (Chrome's address bar drops
  blanks at the start of a pasted text), and a clipboard that holds something other
  than text.
- **iPhones were tried with one iPhone 17 Pro Max** (iOS 27.2.1, Xcode 26.6, Mac mini
  M4) by cable. Not tried on hardware: an iPad, an iPhone with "Connect via network"
  only, a second iPhone in the same team, your own Appium or an Xcode UI test running
  beside AgentPier's driver, and the passcode prompt on a locked iPhone during
  `device_key home`; the tests cover them with fakes of devicectl, xcodebuild,
  usbmuxd and WebDriverAgent.
- **Browser tests** of the pages run in Chromium on pull requests; WebKit runs in the
  nightly and release suites and with the `webkit` label.
