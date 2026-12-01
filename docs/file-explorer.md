# File Explorer

AgentPier's file explorer browses, edits, transfers, and recovers files that the
AgentPier server process can access. Open **Files** for host-wide navigation or the
**Files** tab of a session for its project.

![English desktop editor](screenshots/file-explorer/chromium-en-desktop-editor.png)

The final browser evidence also covers the
[mobile conflict controls](screenshots/file-explorer/chromium-en-mobile-conflict.png),
[upload recovery](screenshots/file-explorer/webkit-en-desktop-upload-recovery.png),
[German operations view](screenshots/file-explorer/webkit-de-desktop-operations.png), and
[mobile Trash confirmation](screenshots/file-explorer/chromium-de-mobile-trash.png).

## Access and scope

The two entry points have different boundaries:

- Global **Files** starts in the configured user's home directory. Its scope root is
  `/`, so mounted volumes are visible when the server's operating-system user can read
  their mount points.
- A session's **Files** tab is limited to that session's canonical working directory.
  A URL or request cannot widen the project boundary. Absolute project paths, `..`, and
  `~` are rejected. A followed symbolic link must also resolve inside the project.
- A headless pipeline session exposes its project as read-only: it offers no **New**
  and no **Upload**.

AgentPier is not a filesystem sandbox. Reads and writes use the effective rights of the
user running the web service, including ACLs, mount options, and removable-media rights.
Running AgentPier as a more privileged user gives the explorer those additional rights.
Use a dedicated normal account and grant it only the directories it needs.

The normal login and same-origin checks protect browser requests. Session and MCP tokens
do not grant access to global **Files**, and machine Authorization tokens are rejected on
these browser endpoints.

## Browse and inspect

The location field, breadcrumbs, favorites, project shortcuts, and directory tree change
the current folder. The breadcrumbs keep the current folder in view on a long path, and
the directory tree opens every folder on the way to it and marks it. Tree names stay on
one line and end with an ellipsis (hover shows the full name); a deeply nested tree
scrolls sideways in its own box and brings the current folder into view. Show hidden files
explicitly when dot-prefixed names should appear.
Sorting and paging operate on a 30-second directory snapshot. Refresh after a snapshot
expires or when an external program changes the folder.

A listing contains at most 100,000 entries and returns 200 entries per page by default.
AgentPier retains at most eight listing snapshots. Search and size calculations run as
bounded jobs rather than blocking a listing.

The properties panel reports the selected path, entry type, regular-file size, modification
time when available, mode bits, readable/writable hints, symbolic-link target, and an
observed revision. A symbolic link is selected without following its leaf; preview, text
read, and download follow its target within the current scope. Permission flags and
revisions describe what AgentPier observed. They are not a complete ACL, xattr, generation,
or file-history record, and identical inode/stat observations can hide inode reuse or a
ctime-only change. When the listing sees a new revision of the selected file, the panel
reads its metadata and preview again, so the preview follows changes on disk.

Names are limited to 255 UTF-8 bytes. `/`, control characters, `.` and `..` are invalid.

## Preview, download, and edit

Valid UTF-8 text up to 2 MiB opens in the editor. NUL/binary data and UTF-16 do not. PNG,
JPEG, GIF, and WebP images preview up to 20 MiB. A regular file can still be downloaded
when no preview is available; direct downloads stream instead of buffering the complete
file in AgentPier. A single regular file has a **Download** item in its row menu and in
the selection's **More actions** menu (also in read-only scopes); folders and multiple
selections keep **Download as ZIP**. A PDF is not loaded into the page: its properties
offer **Open PDF**, which opens `GET .../download?path=...&inline=1` in a new window
(system viewer on iPhone). That route sends `Content-Type: application/pdf` and
`Content-Disposition: inline` only when the file starts with `%PDF-`; every other file,
and every request without `inline=1`, stays an `application/octet-stream` attachment
(with `nosniff`). The inline answer also carries `Content-Security-Policy: default-src
'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`, like AgentPier's other
inline file routes. A file that starts with `%PDF-` but is plain text stays a text file
for the editor; the legacy `GET /api/sessions/:id/files/content` keeps answering 415 for
a PDF.

Audio and video play in the properties panel with the browser's own controls, as in an
agent chat, both in global **Files** and in a session's **Files** tab (the same panel;
global **Files** streams from `/api/files/download`, a session from
`/api/sessions/:id/files/explorer/download` within its project): MP3, M4A, AAC, WAV, Ogg
(`.ogg`, `.oga`, `.opus`), FLAC and WebM audio (`.weba`) in an audio player; MP4, M4V,
MOV, WebM, Ogg video (`.ogv`), MKV and AVI in a video player. The preview answers `{ type:
"media", kind, mime }` without reading the file: the extension must be one of these and
the first 4 KiB must hold its container (an MP4 `ftyp` box, MPEG or ADTS frames, `OggS`,
`fLaC`, `RIFF` with `WAVE` or `AVI `, or an EBML header), so a renamed file stays a
download. The player streams from the same `GET .../download?path=...&inline=1` route,
which then sends the file's media type (`audio/mpeg`, `video/mp4`, …) with
`Content-Disposition: inline` and the same `nosniff`, sandbox CSP and
`Cross-Origin-Resource-Policy` headers as a PDF. The page's own CSP is unchanged: media
loads from the same origin. A format the browser cannot play (MKV or AVI in Safari, HEVC
in some browsers) shows a note above **Download file**; AgentPier does not transcode. A
file that fails to load for another reason (a dropped connection, a file that changed)
shows a load error with **Retry**.

`GET .../download` answers a single byte range (`Range: bytes=start-end`, `bytes=start-`
or `bytes=-suffix`) with `206 Partial Content`, `Content-Range` and only those bytes, so a
player seeks without loading the whole file and a large file is never read into memory. A
range past the end, and any range of an empty file, answers `416` with `Content-Range:
bytes */size`; several ranges or an `If-Range` get the whole file. Every answer carries
`Accept-Ranges: bytes`; a range of a download without `inline=1` stays an
`application/octet-stream` attachment. Ranges pass the same login, origin, scope and
project checks as a whole download. A download takes one of the three transfer slots it
shares with uploads, copies and extractions. An `inline=1` view (a player or a PDF) does
not: a paused player keeps its request open, so it runs beside the slots, still checked
against the current scope and ended when the file service closes. An inline answer that
the browser takes no bytes of for 30 seconds is cut off; a player asks for a new range
when playback resumes.

The editor preserves an optional UTF-8 BOM, LF or CRLF line endings, and trailing newlines.
Mixed endings and bare CR require an explicit output choice. It displays a selected
symbolic-link path separately from its resolved target and saves through the selected
identity. A file with more than one hard link is read-only in place; **Save As** creates a
new independent file.

On macOS, an in-place save strictly preserves mode, uid, gid, ACL, and extended attributes.
It does not preserve the old content modification time. The current Linux adapter cannot
certify complete metadata preservation on a new inode because namespaces such as
`trusted.*` can be hidden. Existing files therefore open read-only for in-place editing on
Linux, and overwrite or cross-device actions that require strict preservation refuse
before mutation. **Save As** can create an independent new file or retain a draft that
already exists; it does not make the existing Linux source editable. Same-inode
rename/exchange remains available.

Tabs, drafts, and attempted save bytes exist only in browser RAM. They remain while moving
between routes, sessions, modes, or working directories in the same running page, but a
reload, tab close, browser close, or crash discards them. AgentPier does not autosave them
to browser storage, URLs, jobs, or audit records.

Dirty, pending, and unresolved-attempt tabs guard tab close and Back/Forward navigation
with the shared **Save changes?** sheet: **Save and continue**, **Discard**, **Cancel**.
An uncertain or failed save retains the exact attempted bytes for an explicit retry. Only
`FILE_CONFLICT_CHANGED` opens the current-disk comparison. Choose the current version,
edit manually, use **Save As**, or explicitly replace at the newly observed revision.
There is no generic retry of a text save through the **Activity** job list: editor saves
report in the editor (saved, conflict, failed) and never appear in **Activity**, so a
refused save leaves no **Needs attention** there. A save refused because the file changed
on disk says so in words and opens the comparison; a **Save As** onto an existing entry
asks to inspect and replace it or to choose another path.

The editor uses the dark theme's syntax colours (`--syntax-*`, WCAG AA on the editor
background). Its tabs show the file name; the full path is the tab's accessible name and
tooltip.

An open document learns of changes on disk through the live channel: the document
metadata read (`GET .../metadata?view=document`) names the file's topic in its
`X-File-Watch` header (`file.meta:<token>`), and the server then watches the file's
folder and pushes the metadata whenever the file is written, replaced atomically,
deleted or created again, so **Reload disk version** appears within a second and
nothing is polled. As a safety net the editor still reads the metadata once on window focus,
when the tab is shown again and every 5 minutes while visible. Only the owner's local
scopes are watched, under the same scope and link checks as the read, and never a
folder in AgentPier's data directory. A watch whose folder fails or is replaced is set
up again; one that cannot be (more than 128 open files, a folder that cannot be
watched) is retried every 30 s. Without the channel, for a token the server no longer
knows (after a restart), for a refused or unwatched file and for any other scope, the
editor polls the metadata every 15 s and on window focus as before, only while the tab
is visible; a read that names a new token makes it follow the topic again. A change
that no folder watch sees, a write through a hard link in another folder or a
re-pointed linked parent folder, shows at the next safety read, at most 5 minutes
later while the tab is visible.

Tab inserts indentation in CodeMirror. To move keyboard focus out of the editor, press
Escape and then Tab within two seconds.

## File operations

Create, rename, copy, move, Trash, restore, purge, ZIP creation/extraction, search, size,
and upload use bounded operations. New files use mode 0600 and new directories 0700,
subject to the process umask.

Long-running work appears under **Activity** with one of these states: `queued`,
`running`, `waiting_for_conflict`, `cancelling`, `completed`, `partially_completed`,
`failed`, `cancelled`, or `interrupted`. Conflict choices are **Replace**, **Skip**,
**Keep both**, and **Cancel**.
The conflict dialog names the **Source** and the **Destination**. Job results list
completed, skipped and unfinished entries separately; a rename names its old and new path,
a trashed entry its path once.
Folder merge is available only for copy or move. A restore collision first needs **Keep
both**; merge the retained directory later with an explicit copy or move.

Merging into a directory retains the existing destination root's inode, owner, mode, ACL,
and extended attributes. Its timestamps can change. Children use their normal copy/move
preservation rules.

Replacing an entry moves the displaced version to private Trash. Cancellation stops new
work and preserves results that already completed. A move can publish its destination
before source cleanup finishes; inspect the displayed `outputPublished`, `sourceRemoved`,
and `sourceRemovalPending` outcome before trying it again.

The job list reaches the browser through the live channel (`/api/live`, topic
`files.jobs:global` or `files.jobs:session:<id>`): the server pushes the first page of the
scope's job envelopes, as `GET .../jobs` answers it, after every job write. This includes
a job started in another tab or by another client. When more jobs follow that page, it
also carries `active`: up to 50 running jobs beyond it, upload children aside, so a job
started after 200 others is followed like one on the page. Each envelope carries
`updatedAt`, the job's version; it rises with every write of the job and of its result
rows. Result and entry pages are not pushed. The explorer reads them over REST, page by
page, only when a tracked job's version changes, so an idle explorer sends no request,
not on focus either. A hidden tab shows pushed envelopes and reads their pages once it is
visible again.

Without the live channel the explorer reads the job list once when it opens and again
when the tab becomes visible or the window gains focus. It then polls every 1.5 s only
while it tracks a running job or a watched upload group, never from a hidden tab. Part-read
result pages and watched upload groups are polled the same way.

Recorded operation checkpoints allow AgentPier to reconstruct jobs after a web-service
restart. Recovery replays durable facts, then observes the current filesystem before a new
destructive step. It is not a historical filesystem journal. A native process can change
a path after the last observation, and final finite cleanup has an unavoidable check/action
race with another process of the same user. AgentPier does not provide inode compare-and-
swap or general online replay protection.

### Interrupted replacement example

Suppose `/example/reports/report.txt` is replaced. AgentPier may have published the new
file and retained the previous version in Trash before the browser loses the response.
Open **Files → Activity** after reconnecting and inspect the recovered job and both
displayed versions. Do not repeat the move just because the browser did not receive its
reply. Open **Files → Trash**, compare the retained synthetic entry, and explicitly restore
the desired copy when the UI marks it eligible. A pending, changed, or unavailable Trash
entry stays retained and cannot be restored or purged until AgentPier can prove its state.

Trash has no expiry. **Delete permanently** requires explicit confirmation. Large
selections are submitted in finite batches that fit the 64 KiB JSON request limit, so an
earlier batch may already have completed when a later one fails. Permanent deletion is not
secure overwrite, and AgentPier never silently falls back from Trash to permanent delete.

## Uploads and archives

Selected browser `File` handles are RAM-only. After a reload, reselect every unfinished
file with the same relative path and size. AgentPier never resends rows already marked
completed, skipped, published, or `outputPublished`. Browser folder selection can omit
empty directories.

Upload name collision checks use Unicode 15.1 NFD plus a full case fold. This conservative
policy can reject two names that a case-sensitive filesystem would allow; it is not proof
of the mounted filesystem's own equivalence rules.

ZIP creation omits symbolic links and asks for explicit acceptance of the omission list.
Extraction rejects unsafe paths, encrypted entries, corruption, depth/entry/byte excess,
and aliases under the proven target policy. It is supported only when native checks prove
the exact policy of live APFS or unencrypted ext4. Unknown filesystems, unavailable native
metadata, insufficient permission, encrypted ext4, and other formats refuse before the
first output. A policy change during extraction can still leave a partial result.

Direct and ZIP downloads share the configured concurrent-transfer limit per owner. A ZIP
download is shown only after its artifact is durably ready; the download request remains
authoritative. **Download as ZIP** starts the browser download by itself once the archive
is ready (the job in **Activity** keeps a **Download archive** link). The ZIP is named
after the single selected entry or, for several, after the current folder, and every entry
keeps its modification time.

The upload pickers are buttons in the app's language (**Upload files**, **Upload
folder**); the browser's own file input stays hidden behind them.

## Limits and retention

Defaults are read at server startup:

| `files.limits` key  |        Default | Purpose                               |
| ------------------- | -------------: | ------------------------------------- |
| `listPageSize`      |            200 | entries per listing page              |
| `listEntries`       |        100,000 | entries in one directory snapshot     |
| `searchEntries`     |        100,000 | entries inspected by search           |
| `searchResults`     |         10,000 | search results                        |
| `searchMs`          |         30,000 | search duration in milliseconds       |
| `textBytes`         |      2,097,152 | editor/read bytes                     |
| `imageBytes`        |     20,971,520 | image preview bytes                   |
| `uploadBytes`       | 10,737,418,240 | one upload file                       |
| `jobBytes`          | 53,687,091,200 | operation payload bytes               |
| `jobEntries`        |         50,000 | operation entries                     |
| `maxDepth`          |            128 | traversal/archive depth               |
| `transfers`         |              3 | concurrent transfers per owner        |
| `jobsRetentionMs`   |    604,800,000 | unclaimed ZIP-artifact cleanup window |
| `uploadRetentionMs` |     86,400,000 | inactive upload window                |

To override a value, stop AgentPier, edit `$AGENTPIER_DATA_DIR/config.json`, and restart it:

```json
{
  "files": {
    "limits": {
      "searchResults": 5000,
      "transfers": 2
    }
  }
}
```

Every value must be a positive safe integer and every key must be recognized; invalid
configuration prevents startup. There are no environment variables or Settings controls
for individual file limits. Job, Trash, and operation-result pages use a separate fixed
page size of 200. Metadata size observations and ZIP output also have separate internal
bounds; `jobBytes` does not configure them.

Ordinary terminal jobs and resolved publication journals use a fixed seven-day cleanup
horizon, preserving the seven-day request replay window. Jobs remain pinned by unresolved
publications, child jobs, or Trash records. `jobsRetentionMs` controls cleanup eligibility
for completed, unclaimed ZIP download artifacts (seven days by default); it does not
shorten ordinary job or request replay retention. Active artifact consumers and uncertain
artifacts remain protected, and published user ZIP files are never retention-deletion
targets. Inactive incomplete uploads are considered after 24 hours only without an active
owner; ambiguous content remains retained.

Native metadata capture accepts at most 256 xattrs, 64 KiB of xattr names, 8 MiB of xattr
values, and a 64 KiB Darwin ACL. Exceeding a bound refuses the operation rather than
silently dropping metadata.

## Storage and backups

Private Explorer state lives under `$AGENTPIER_DATA_DIR/files`, including SQLite state,
Trash payloads, recovery journals, and staging/transfer artifacts. Do not edit it manually
or build integrations against its private path layout. Protection is operation-specific:
publication and text-write guards protect filesystem/project roots and ancestors of the
Explorer storage root; Trash and transfer guards additionally reject protected storage
and active staging descendants. These guards are not a universal ban on reading or
accessing every private descendant through global **Files**, which uses the host OS
user's permissions.

AgentPier application backups exclude file Trash, file-operation journals, and transfer
bytes, even with **Include credentials**. They are not Explorer recovery exports. Move
needed files out of Trash and back up project/file content separately. Current application
backup configuration also does not restore custom `files.limits` overrides.

## HTTP boundary

The browser uses the following authenticated route families. They are documented to make
the security and recovery model explicit, not as a replacement for the UI:

- Global: `/api/files/...`
- Session: `/api/sessions/:id/files/explorer/...`
- Reads: `context`, `preferences`, `entries`, `metadata`, `preview`, `text`, `jobs`,
  `jobs/:jobId/entries`, `jobs/:jobId/retry`, `jobs/:jobId/upload-children`, and `trash`
- Mutations: `preferences`, `operations`, `jobs/:jobId/cancel`,
  `jobs/:jobId/resolve`, `jobs/:jobId/retry`, `upload-groups`, and `uploads`
- Streams: `uploads/:uploadId/content`, `jobs/:jobId/download`, and `download`

Every mutation uses the current opaque `X-File-Scope` returned by `context`. Operation
bodies include a stable `requestId`. Text PUT uses `X-File-Request` plus exactly one quoted
`If-Match` content revision, or `If-None-Match: *` for a new file. Reusing an operation ID
with different content is a conflict. Clients must re-read context after a session working
directory or read-only state changes.
