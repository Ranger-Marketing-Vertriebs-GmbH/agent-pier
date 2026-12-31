# Sandboxed sessions

A session may opt in to running its coding CLI inside [nono](https://nono.sh), an
external capability-based operating-system sandbox. nono is not a fourth coding CLI:
it holds no model conversation and cannot occupy the CLI slot that Codex, Claude Code
or OpenCode occupy. AgentPier detects it as a supporting binary, exactly like `gh`, and
wraps the chosen CLI as `nono wrap -p <sandbox profile> <grants> -- <cli> <cli args>`
while the launch description is composed. Sandboxing is opt-in per session; every other
session keeps today's unconfined behaviour.

## Enabling a sandboxed session

nono must be installed on the AgentPier host, and at least one sandbox profile must
exist under nono's own configuration (`nono profile list` reports it). AgentPier
installs and updates it like the other optional tools: the tool settings offer it
beside the GitHub CLI, and both operations run nono's own official installer
(`https://nono.sh/install.sh`), which resolves the latest release for the platform and
verifies its SHA-256 against the release's own checksum file. The binary is pinned to
the server home (`~/.local/bin`), never `/usr/local/bin`, so no step of an unattended
install can reach `sudo`. nono supports macOS and Linux only; on any other platform the
tool settings report the install as unavailable rather than offering it. nono has no
self-update subcommand, so an update re-runs that same installer. Installing it by hand
— Homebrew, a distribution package, Nix — works just as well; AgentPier detects
whichever copy is on the path. A new installation gets the latest nono; an existing
one keeps the version it has until you update it under **CLIs and extensions › Installation**. Keep it
current: nono 0.80 and 0.81 carry security fixes, and what this guide says about
Claude Code and Codex was checked with nono 0.79.0 and 0.81.0, about OpenCode 2 with
nono 0.79.0 on macOS and with 0.79.0 and 0.84.0 on Linux. The launch
dialog shows a sandbox-profile picker backed by `GET /api/sandbox-profiles`, which
returns `{ available: false }` when nono is not installed and otherwise the list of
sandbox profile names nono itself reports. The route answers at most 120 requests a
minute (`429`, `SANDBOX_PROFILES_RATE_LIMITED` beyond that); the dialog reads it once
each time it opens. Choosing one sends `nonoProfile` on session
creation (`POST /api/sessions`). There is no separate boolean: the presence of
`nonoProfile` is what enables the sandboxed session, so "sandboxed, but no sandbox
profile" cannot be represented. AgentPier does not create or edit sandbox profiles
itself; manage their capabilities with `nono` directly, the same way you would for any
other program you run under it.

A sandboxed session shows a badge in the sidebar naming its sandbox profile. If nono is
missing, or the requested sandbox profile is not one `nono profile list` reports at
launch time, session creation is rejected outright. The same goes for a profile nono cannot
start this way ([below](#profiles-that-cannot-start)). AgentPier never silently falls back
to an unsandboxed launch.

**Reload and resume** rebuilds the launch description through a separate adapter chain
and recovers the sandbox profile from the persisted `session.sandbox.profile`, never by
re-parsing the previous command line, so a reloaded session stays confined under the
same sandbox profile.

<a id="profiles-that-cannot-start"></a>

**Profiles that cannot start.** AgentPier starts a session with `nono wrap`, which has no
network proxy. A profile that needs nono's proxy is therefore refused by nono: "nono wrap does
not support proxy mode". Which settings of a profile's `network` that concerns depends on
nono's version. Measured on macOS and Linux with every release from 0.79.0 to 0.84.0:

| Setting           | Refused by nono           | To use such a profile                                                                                               |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `network_profile` | from 0.83.0               | A profile of your own that extends it: `{ "extends": "node-dev", "network": { "network_profile": null } }`          |
| `credentials`     | from 0.83.0               | A profile of your own that extends it, with `"credentials": []`                                                     |
| `allow_domain`    | from 0.83.0               | Remove the setting where it stands. A profile that extends it keeps the hosts, whatever it says (`[]` adds nothing) |
| `upstream_proxy`  | by every measured version | Remove the setting where it stands. A profile that extends it keeps the proxy, with `null` as well                  |

Without the setting the network is open, unless the profile blocks it. Seven of nono's
built-in profiles set `network_profile`: `bun-dev`, `go-dev`, `java-dev`, `mise-dev`,
`node-dev`, `python-dev` and `rust-dev`. `default` and `linux-host-compat` start with every
version.

A nono older than 0.83.0 starts a profile with one of the first three settings **without
applying it**: with 0.79.0, a program under `node-dev`, and one under a profile whose
`allow_domain` names one host only, reached another server. Do not rely on these settings for
a session; `"network": { "block": true }` holds with every version, but next to
`allow_domain` nono 0.83.0 refuses the profile all the same.

AgentPier reads this from nono before every launch and reload (`nono --version` and `nono
profile show <profile> --json`) and refuses with a message that names the profile and what to
change (`409`, `SANDBOX_REFUSED`); a running CLI is not stopped for it. Reading starts nothing
under the profile and leaves its credentials alone (`env_credentials`; checked with a stand-in
for 1Password's CLI). If nono does not answer in time, a reload is refused as well and the CLI
keeps running, while a launch leaves the decision to nono. The launch dialog shows these profiles
as **cannot start** and does not let you choose them (`refusedProfiles` in the answer of
`GET /api/sandbox-profiles`). Agents that start sessions are not offered them either.

From 0.83.0 nono also refuses `deny_domain` and `custom_credentials`, but `nono profile show`
does not print them. AgentPier cannot name such a profile beforehand: the session ends at once,
with nono's own message in its terminal, and a reload ends the running CLI. Remove the setting
from the profile.

## What can be sandboxed

Coding sessions (Claude Code, Codex, OpenCode) and shell sessions may be sandboxed.
Shell sessions need no AgentPier integrations, so beyond the working directory, the
installation subtrees described below and the session SSH agent's grants (see the next
section), AgentPier declares no grant for them at all.

Every sandboxed launch passes `--allow-cwd`, because a coding CLI cannot work without
its project directory. That flag does not choose an access level: it takes the level
from the sandbox profile's `workdir` field. A profile that wants the session to write
to the project has to say so, for example `"workdir": { "access": "readwrite" }`.

A profile that says nothing gets the project read-only. nono's `workdir.access`
defaults to `none` (`nono profile schema`), and nono's built-in `default` profile is
such a profile. With `none`, `--allow-cwd` grants nothing and nono 0.79.0 and 0.81.0
start the process in `/` instead of the session's folder, so a CLI would work in the
wrong place (Claude Code reports "Accessing workspace: /"). AgentPier therefore also
passes `--read <session folder>` on every sandboxed launch. That is the one grant it
adds to the operator's choice: the session starts in its folder and can read it, and
writes stay denied unless the profile's `workdir` field or one of its own grants
allows them. nono adds the profile's level on top of the read grant, so a read-write
profile stays read-write. The filter programs the server's git runs under a session's
profile get the same grant for the working tree.

Login sessions and pipeline stages reject `nonoProfile` and cannot be sandboxed in this
version. A login session depends on a browser handoff that confinement would break, and
a pipeline stage runs headless in a worktree with no way to answer the interactive
prompt nono raises on a denial (see limitation 3 below).

## The grant model

Each launch adapter that gives the CLI a working integration — project memory,
AgentBus, the GitHub credential helper, the SSH tools, the MCP integration, native
session binding, native chat questions, the session's secrets folder (read,
[secrets](secrets.md#coding-sessions)), the session SSH agent
([plain SSH](ssh-access.md#plain-ssh-from-coding-sessions)) — declares the filesystem and Unix-socket paths
that integration needs by appending to the launch description's grant list
(`server/features/nono/sandbox-grants.js`). The final adapter in the chain,
`server/features/nono/nono-launch.js`, only consumes that list; it does not infer
grants centrally, because a central copy of path knowledge rots silently and the
symptom is a runtime denial rather than a failing test.

nono keeps directory grants and single-file grants separate: `--read`, `--write` and
`--allow` are recursive and refuse a path that is actually a file, while
`--read-file`, `--write-file` and `--allow-file` are for one file and refuse a
directory. Both fail loudly rather than silently widening or narrowing access.
AgentPier classifies each declared grant by checking the target on disk and emits the
matching flag. `server/`, `vendor/` and `node_modules/` under the AgentPier
installation root are always granted read access, because several integrations run a
script of ours as a subprocess inside the sandboxed CLI, and those scripts import
across those three subtrees. The installation root itself is never granted: nono has
no flag to carve a subtree back out of a broader grant, and a checkout's default data
directory (`<installation root>/.data`) sits right beside `server/` and `vendor/`. The
root `package.json` is granted as a single file, because Node resolves a script's module
type by walking up to the nearest `package.json`
and a denied read of that file aborts the script with `ERR_INVALID_PACKAGE_CONFIG`
instead of being skipped — every hook and MCP server AgentPier runs inside the sandboxed
CLI would show a warning while start. The
CLI executable named by the launch — `launch.command` — is granted read access because
nono denies the interpreter's read of a shebang-script wrap target
(`/bin/sh: <path>: Operation not permitted`), so an interpreted CLI never starts without
this grant; a compiled binary execs without it, but AgentPier cannot assume every CLI it
manages ships as one or the other. A CLI that AgentPier installed itself needs its whole
install directory, not only that file: its modules live beside the script that
`<dataDir>/clis/<tool>` points at, so the account store resolves that symlink and grants
the directory read access. A CLI installed outside AgentPier gets no
such grant. A single binary needs none, and Codex's standalone package folder is granted
separately. An npm installation of Codex, which is a script with its modules beside it,
starts only under a sandbox profile that reads its folder: nono's built-in profiles read
Homebrew's, one below your home folder (nvm, fnm, an npm prefix of your own) needs a
profile that names it. The Node such a script runs on is always AgentPier's own, which
comes first on a session's PATH and is granted. The
working directory is granted through
`--allow-cwd` at whatever level the sandbox profile's `workdir` field sets, and at
least read-only through `--read <session folder>` (see above). The rest of
the AgentPier data directory, beyond the specific subtrees the sections below name, is
reachable only if the operator's own sandbox profile grants it, or if the data directory
happens to sit inside one of the subtrees above. A packaged install that ships without a `node_modules/` directory still
declares that grant: AgentPier classifies a path that does not exist as a single file
(the degenerate case `server/features/nono/nono-launch.js` documents), and nono accepts
a missing file grant without complaint, so this is harmless.

Central MCP servers bound to a coding CLI ([mcp.md](mcp.md#central-mcp-servers-in-the-coding-clis))
run inside that CLI's sandbox. For each bound stdio server whose AgentPier entry is in
effect in that CLI (status _written_)
`server/features/mcp-servers/cli-grants.js` declares read access to its resolved
command, to the file that command links to, and to the interpreter its `#!` line names
(for `#!/usr/bin/env name` also `name` resolved on the session's PATH), and full access
to its working directory. Each read grant is declared only for an executable regular
file outside the AgentPier data directory: a `#!` line naming a directory, or a command
linked to a non-executable file such as a key, gets no grant. No allow grant is
declared for a working directory that is `/`, the owner's home or an ancestor of it,
the AgentPier data directory or an ancestor of it, or anything inside the data
directory. These folders are compared by device and inode as well, so another case
or the macOS firmlink `/System/Volumes/Data` (the data volume's root counts as `/`)
gets no broader grant, and a mount's root on the device that holds the home or the
data directory counts as too broad. So a working directory that is a bind mount
from the same disk as the home folder or the data directory counts as too broad
(`MCP_CWD_TOO_BROAD`). If the home or the data directory cannot be
identified, no working directory and no read grant is declared. Such a server gets the code `MCP_CWD_TOO_BROAD` as a warning and may fail
under nono. A server whose name the owner's own entry holds, whose entry the owner
edited, or that could not be written (for example _layout_ or an unreadable file) gets
no grant: the CLI runs the owner's command or none. Remote servers need no grant. A packaged MCP server is the one exception
for the data directory: its install under `mcp-packages/installs/<id>` and the
toolchain it runs with under `toolchains/` are granted read-only; nothing else in the
data directory is opened.

### Folders a session cannot replace

nono resolves the path of a grant when it starts and follows links. On macOS a process
that may write a folder may also move that folder away and leave a link in its place
(measured with nono 0.79.0: the next launch granted the same path got read and write on
the link's target). A process a session left running could so prepare the grants of a
later session. AgentPier closes this in three places:

- **At launch.** Right before nono starts, every writable grant below the data directory
  must lead to its folder without a link and through folders of the same user, and no
  link may lead to the working directory. Another real folder in its place is not
  noticed. Otherwise the launch, reload,
  account switch or resume is refused with that reason. The data directory
  itself may be a link.
- **While the session runs, on macOS.** AgentPier starts nono with a profile of its own,
  `<dataDir>/sandbox-profiles/<session id>.json`, which extends the chosen one by two
  rules: the folders the session may write, its working directory, the CLIs' socket
  folders and every folder above them cannot be moved, removed or replaced by a link.
  Everything inside them stays as the chosen profile has it. A session therefore cannot
  delete or rename its own working directory. Under a profile with nono's group
  `unlink_protection`, such as the one of the package `nolabs-ai/claude`, it can: nono puts
  that group's rules last. A link in the empty place stays impossible there too.
  A nono that does not know such rules starts
  the session with the chosen profile; only the check at launch then applies, the server
  logs a warning, and **Settings → Operations → Diagnostics** names the session.
  nono 0.79.0 accepts the rules on top of each of its built-in profiles, of a package's
  profile (`claude`, `nolabs-ai/claude`) and of your own profiles that extend one.
- **When nono does not confirm the profile.** Any other answer, or none within 5 and then
  20 seconds, refuses the launch; the server log has nono's answer. Check the profile with
  `nono profile validate`, or choose another. A reload, account switch or resume asks
  before it stops the running CLI, so the session keeps running and the reload dialog
  shows the reason.
  Linux ignores the rules: Landlock refused to move or remove a folder granted by itself
  (nono 0.79.0, kernel 7.0 in a container). A folder above it that the profile makes
  writable, such as `/tmp`, lifts that.
- **When the server removes a session's files.** Removing a session's folders, and
  opening a locked folder to do so, follows no link, also not one put in place during the
  removal. While a process keeps swapping entries the removal can fail; the folder then
  stays, and the server log says why.
- **When the server prepares an account.** In an account that has had a sandboxed session,
  a folder of the profile that is a link (`claude`, `codex`, `config`, `data`, `state`,
  `cache`) is refused: its mode, and a login or key AgentPier keeps in it, would otherwise
  change behind that link. The message names the account and the folder; only that
  account's launches stop. Links you made yourself keep working: every link in an account
  without a sandboxed session, and afterwards the ones that were there when the first
  sandboxed session started, as long as they lead to the same place. An account whose
  sandboxed sessions are older than this rule has no such list, so a link there has to be
  replaced by a folder.

What this does not cover:

- Sessions started before this version have no such profile. Reload them.
- A session whose grant lies **above** another session's folder, on macOS and Linux: one
  that works in `~/projects` can replace `~/projects/app`, the working directory of
  another, between the check and nono's own look at the path. Do not nest the working
  directories of sessions that are to be kept apart.
- Folders only your own sandbox profile makes writable, and the working directory of a
  central MCP server that lies in a project another session may write.
- Files the server **writes** into an account's folder or a project (configuration,
  skills, the copy of OpenCode's data): links are refused by a check before the write,
  not by the write itself. `git worktree remove` is git's own.
- macOS releases without the `/.nofollow` path prefix (26.5 has it): there a link swapped
  in at the last instant of a removal is still followed.

`tests/matrix/nono-grant-roots.test.js` checks the rules with a real nono.

### An example launch

A Claude Code session on sandbox profile `claude-default`, with project memory and
AgentBus active and no other integration enabled, is launched as follows (the generated
profile extends `claude-default`):

```
nono wrap -p <dataDir>/sandbox-profiles/<session id>.json --allow-cwd \
  --read      <installation root>/node_modules \
  --read-file <installation root>/package.json \
  --read      <installation root>/server \
  --read-file <installation root>/server/features/memory/memory-mcp.js \
  --read      <installation root>/vendor \
  --read      <installation root>/vendor/agentbus/ \
  --read-file /opt/homebrew/Cellar/node/26.8.2/bin/node \
  --read-file /opt/homebrew/bin/claude \
  --read      <session folder> \
  --allow     <dataDir>/agentbus/projects/<project hash>/adapters/<session id> \
  --read-file <dataDir>/agentbus/sessions/<session id>/capability.json \
  --allow     <dataDir>/memory/sessions/<session id> \
  --allow-unix-socket <AgentBus broker socket> \
  --allow-unix-socket /tmp/agentpier-memory-<uid>-<memory root hash>/mcp.sock \
  --allow-unix-socket-dir-bind <Claude Code's socket folder, see below> \
  -- /opt/homebrew/bin/claude \
     --plugin-dir <dataDir>/agentbus/projects/<project hash>/adapters/<session id> \
     --plugin-dir <dataDir>/memory/sessions/<session id>/plugin
```

Grants are merged and then sorted by path and access, so the order never depends on the
order of the adapter chain and the same session composes the same command line across
restarts. Everything after `--` is the CLI and its own arguments, verbatim (for an
account that sets XDG folders behind `env`, see [nono's own folders](#nonos-own-folders));
reload appends its resume flags at the end of that list. Enabling further integrations adds
their own grants to the same list — the MCP integration's capability folder and bridge
socket, the SSH tools' and GitHub helper's folders, the session SSH agent's own folder
`<dataDir>/ssh-agents/<session id>` (`--read`, never write; never an agent's folder under
`ssh-agents/_agents`), its own `agent.sock`
(`--allow-unix-socket`, never a folder or a `-bind` variant) and the OpenSSH programs
its wrappers call (`--read-file`), the session's own folder
`<dataDir>/native-sessions/<session id>` (`--allow`), its own request folder
`<dataDir>/requests/<session id>` (`--read`) with the session's own entries in it
(`--allow` on `<session id>.claude` and `<session id>.claude-bridge` for Claude
Code), for Claude
Code also `<dataDir>/request-runtime` (`--read`; it holds the hook dispatcher
`claude-hook.sh` and nothing else) and, with the bridge mod, the mod's own
`claude-mod.sock` beside the request socket, a chat attachment directory, and a managed account's own profile
directory. `<dataDir>/native-sessions` and `<dataDir>/requests` themselves, with the
other sessions' folders in them, `<dataDir>/request-state` (remembered approvals), the
project's AgentBus folder beyond the session's own plugin folder, and
`<dataDir>/agentbus/sessions` (the server's own record of each AgentBus launch) are
never granted; of the latter a session reads only its own `capability.json`. The MCP
integration grants `<dataDir>/session-mcp/<session id>` (`--allow`: the session's
credential file and Claude Code plugin); the grant it checks requests against, the
credential's digest and the revocation marker lie in
`<dataDir>/session-mcp-grants/<session id>`, which is never granted
([details](mcp.md#tools-for-sessions-hosted-by-agentpier)). Likewise the GitHub helper
grants `<dataDir>/github-sessions/<session id>` (`--allow`), while the selection that
decides which connection's token is written there lies in
`<dataDir>/github-selections/`, which is never granted
([details](github-agents.md#private-dateien)).

AgentBus needs no file of the project's bus: the session's MCP server and hooks read
their capability file and ask the broker over its socket, and the broker alone reads
and writes the queue, the peer registry and the launch records. Only Claude Code loads
a plugin folder from there (`adapters/<session id>`, `--allow`); Codex and OpenCode
get nothing of the bus folder.

The SSH tools need no file of the SSH store either. Their MCP server reads only its
capability token from the session's own folder `<dataDir>/ssh-tools/<session id>`
(`--allow`; it writes its `ready.json` there), runs from its own script
`server/features/ssh/ssh-mcp.js` with AgentPier's Node (both `--read-file`), needs no
`ps` (which a sandbox may deny) and asks
the server for everything
else over the SSH management socket (`--allow-unix-socket`): the session, its hosts,
the connection data of an SFTP access, the signature of an SFTP key sign-in, and every
key and host management step. Plain `sftp` and `scp` to a password host in the key
vault reach the server's relay door beside that socket (`--allow-unix-socket`) through
the ProxyCommand helper `server/features/ssh/vault-relay-proxy.js` (`--read-file`). The
SSH store `<dataDir>/ssh`, the session records `<dataDir>/sessions`, the key vault's
enrollment folder, the vault's sockets and the vault's access key
(`<dataDir>/vault-access`) are never granted
(`tests/unit/ssh-session-grants-guard.test.js`); what a session can still reach is in
[limitation 7](#known-limitations).

<a id="sandboxed-sessions-across-updates"></a>

**Across an update.** An installed AgentPier runs from
`<install root>/releases/<version>`, and an update activates another release folder
(see [installation](installation.md)). The grants above name the release a session
was started from, but a session that keeps running uses code of the active release
afterwards: Claude Code's request hooks run through the dispatcher
`<dataDir>/request-runtime/claude-hook.sh`, which the server points at its own Node
and hook script at every start, and a hook that is waiting for an answer hands over
to that script. A sandbox that could read only the old release denies both, and the
session's questions and approvals no longer reach AgentPier. Every sandboxed launch
of an installed release therefore also gets read access to the install root's
`releases/` directory (`releasesDirectory` in `server/features/nono/nono-launch.js`).
The directory holds only release code and runtimes, never the data directory; the
install root itself is not granted. The GitHub credential helper relies on the same
grant: it is started through the install root's `current` link (see
[the helper across updates](github-agents.md#stable-helper)), which nono resolves to
the release it pointed at when the session started.

What this does not cover: a server started from a different folder that is not a
release of the same install root (a source checkout pointed at the data directory of
an installation, or a moved installation). Its code is outside every grant of the
running sandboxed sessions; reload them, or stop them and start new ones. A sandboxed
session started before this grant existed is in the same position after the next
update.

<a id="nonos-own-folders"></a>

**nono's own folders.** nono reads the XDG variables of the environment it is started
with for itself: it keeps its state (sessions, audit trail, rollbacks) under
`$XDG_STATE_HOME/nono`, `~/.local/state/nono` when the variable is unset, and its
configuration with the operator's sandbox profiles under `$XDG_CONFIG_HOME/nono`
(`~/.config/nono`). It protects the state root: a grant on it, below it, or on a
folder that contains it is refused (`nono profile guide`, "Protected nono state
roots"). A managed OpenCode account points all four XDG folders into its account
folder, which the launch grants. Started with them, nono 0.79.0 and 0.81.0 refuse the
launch ("Refusing to grant '<account folder>' … because it overlaps protected nono
state root '<account folder>/state/nono'") and do not find a profile chosen by name
("Profile not found"). So `XDG_CACHE_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and
`XDG_STATE_HOME` of a launch never reach nono. It runs with the environment of a
launch without an account folder, and the CLI gets the variables from `env`, which
execs into it:

```
nono wrap -p <sandbox profile> --allow-cwd <grants> --read-file /usr/bin/env \
  -- /usr/bin/env XDG_CACHE_HOME=<account>/cache XDG_CONFIG_HOME=<account>/config \
     XDG_DATA_HOME=<account>/data XDG_STATE_HOME=<account>/state <cli> <cli args>
```

nono's state stays where every other launch has it, outside everything the session
may touch, and is never granted. `$XDG_*` in a sandbox profile's own paths therefore
means the server user's folders for every account (`$XDG_CONFIG_HOME/opencode` is
`~/.config/opencode`, the CLI's own profile, not the account's), like `$HOME`.
Claude Code and Codex accounts set none of these variables (`CLAUDE_CONFIG_DIR`,
`CODEX_HOME`), and a local account sets none either; their launches are unchanged
(`server/features/nono/nono-environment.js`).

Network access is allowed by default under nono; no grant is needed for provider or
GitHub egress. An explicitly named sandbox profile keeps its own capabilities in effect
alongside the grants AgentPier injects.

A session on a protocol adapter route talks to its adapter on `127.0.0.1:<port>`. A
profile with `network.block` denies loopback as well, so every adapter launch under nono
also carries `--open-port <adapter port>`, placed just before `--`. The server composes the command
before the port exists, so it writes a placeholder that the terminal launcher replaces
once the adapter has bound. AgentPier adds the flag regardless of the profile, because
it cannot resolve built-in or inherited profiles. With an open network the flag grants
nothing new. The adapter already holds that port. With a blocking profile, it opens the
one hole the session needs. This has been verified on macOS. On Linux it is for the same
flag on the model door's port, not for the adapter's: under a profile that blocks the
network, Claude Code reached its model through the door and no other server
(`tests/integration/model-vault-e2e.test.js`, nono 0.79.0 and 0.84.0, 7.0 kernel). See [the adapter's security model](protocol-adapter.md#security).

<a id="github-connections-in-the-key-vault"></a>

**GitHub connections in the key vault.** In vault mode a session's git and `gh` reach
the hosts of its GitHub connections through the GitHub broker in the AgentPier server
([GitHub tokens in the key vault](github-agents.md#github-tokens-in-the-key-vault)).
A sandboxed session with such a connection is additionally granted read access to the
broker's CA file (`<dataDir>/github-broker/ca.pem`, or the session's
`ca-bundle.pem`, which lies in its GitHub folder), its own gh socket
(`--allow-unix-socket` on that one file, never its folder, which holds the sockets of
other sessions and agents), and `--open-port <broker port>` for git's proxy on
`127.0.0.1`. As with the adapter, the server cannot tell whether a profile blocks the
network, so every sandboxed launch with a connection in the vault gets the flag; with
an open network it grants nothing new. For the same reason the broker treats every
sandboxed session as one without network: requests `gh` sends for other hosts than the
session's own reach only GitHub's download hosts. On Linux the flag has a wider meaning:
Landlock's network rules know port numbers, not addresses, so the session may then
connect to that port on any address, not only on loopback. And Landlock does not
restrict connecting to a Unix socket, so on Linux the socket grant confines nothing
(see [limitation 7](#known-limitations)). Both follow from Landlock's design and were
not verified with nono on Linux for the broker.

<a id="session-tools-door"></a>

**Session tools door.** A coding session reaches `agentpier_session`, `agentpier_memory`
and `agentpier_agentbus` by URL through the
[session tools door](mcp.md#session-tools-door), a loopback listener of the AgentPier
server, so every sandboxed launch that uses it gets `--open-port <door port>` and read
access to the door's certificate file (`session-tools-door/cert.pem`), which its CLI
trusts for the door's TLS through `NODE_EXTRA_CA_CERTS` or `CODEX_CA_CERTIFICATE`. A
sandboxed Codex on macOS still gets `SSL_CERT_FILE=/etc/ssl/cert.pem` beside the door's
certificate (recognised by `AGENTPIER_SESSION_TOOLS_CA`): Codex 0.177.4 adds
`CODEX_CA_CERTIFICATE` to the roots that file names. The
existing grants stay as they are: the AgentBus hooks still read their capability file and
ask the broker over its socket, and a session launched while the door was unavailable
uses the stdio relays. A profile that blocks the network reaches the door only through
that flag; this has been verified with nono 0.79.0 on macOS
(`tests/matrix/nono-session-tools-door.test.js`). On Linux the flag opens the port on
every address, as above.

**Residual risk of the door.** Unlike the private (0600) Unix sockets behind it, the door's loopback
port can be reached by every local user and every local process with network access,
before any authentication; the door only bounds that by its connection cap and the 10 s
limit for a TLS handshake and a request's head. A process that binds the saved port while
AgentPier is not running cannot present the door's certificate, so a CLI sends it no
bearer (see [MCP](mcp.md#session-tools-door)). When the door is not listening, or the
launch already names a CA file of its own, sessions use the stdio relays over the private
sockets.

<a id="provider-keys-in-the-key-vault"></a>

**Provider keys in the key vault.** In vault mode a session whose provider key is in the
vault calls its provider through the model door, on the same broker port on
`127.0.0.1`, with an access token in place of the key
([provider keys in the key vault](providers.md#provider-keys-in-the-key-vault)). Every
sandboxed launch with such a key gets `--open-port <broker port>`, so a profile that
blocks the network still reaches its model through the door; with an open network it
grants nothing new. An account's own OpenRouter or Z.ai key, kept in the account's
profile folder that its sessions may read and write, is then only the vault's
reference there. On Linux the flag opens the
port on every address, as above. A session that uses a CLI vendor's own key (an
Anthropic key on Claude Code, an OpenAI key on Codex or OpenCode) is not affected.

<a id="mcp-headers-in-the-key-vault"></a>

**MCP headers in the key vault.** In vault mode a remote MCP server whose header values
are in the vault reaches the CLI through AgentPier's MCP proxy on `127.0.0.1`
([MCP headers in the vault](ssh-access.md#mcp-headers-in-the-vault)). A sandboxed launch
of a CLI with such a server in effect (_written_) gets `--open-port <proxy port>`, so a
profile that blocks the network still reaches the server through the proxy; with an
open network it grants nothing new. On Linux the flag opens the port on every address,
as above; this was not verified with nono on Linux for the proxy.

nono cannot initialize nested inside another operating-system sandbox: if the AgentPier
server process itself already runs under one, wrapping a session in nono on top of it
fails at launch. Run AgentPier unsandboxed if you want to use this feature.

<a id="what-claude-code-and-codex-need-in-a-sandbox"></a>

## What Claude Code, Codex and OpenCode need in a sandbox

Every nono profile denies the macOS keychain: the `com.apple.SecurityServer` service
and `~/Library/Keychains`. Granting it is not an option, because the keychain cannot
be opened for one item only: a session that may read it reads every item in it,
including the logins of all other accounts. So AgentPier gives the CLIs what they need
without it. Each CLI's part lives in its driver (`server/features/clis/<id>/sandbox.js`,
`claude/login-store.js`).

**Claude Code: the login is a file in the account folder (macOS).** Claude Code stores
a subscription login in the keychain by running `security`, under a service named
`Claude Code-credentials-<hash of its config folder>`, and falls back to
`.credentials.json` in its config folder when the keychain has no item and takes none.
A managed account (a **separate profile**) keeps its login in that file,
`<data dir>/profiles/<account>/claude/.credentials.json` (mode 0600), for every
process of the account, sandboxed or not: the sign-in terminal, sessions, status checks,
history and plugin commands. One store means that a token refreshed in one session is the
token every other session reads. AgentPier does this with a small `security` stand-in
(`server/features/clis/claude/keychain-shim.sh`, installed to
`<data dir>/login-shims/claude/security`) that is first on the PATH of these
processes. It answers "not found" (exit code 44) for the services
`Claude Code-credentials*` and runs `/usr/bin/security` unchanged for every other
call, so other tools in the session use the keychain as before. A sandboxed session
gets read access to the stand-in's folder. Linux needs none of this: Claude Code uses
the file there already.

An account from before this change is moved once. When the file is missing or empty
and the keychain holds the account's item, AgentPier writes the item's value to the
file (written to a temporary file and renamed, read back, mode 0600), then deletes the
item, then marks the account (`<data dir>/profiles/<account>/claude-login-store.json`).
The value is never logged. This happens at server start, before a launch and before a
status check, but only while **no session of the account is running**: a session
started before the move reads the keychain first, and when it refreshes its token it
writes the keychain and deletes the file, which would sign out the sessions that use
the file. Until then the account keeps the keychain for all its processes. A
sandboxed session would start signed out, so AgentPier does not start one: the launch
dialog says that the sandbox cannot read the sign-in, and the server refuses the
launch (`409`) with the same instruction. Stop the account's sessions and start the
sandboxed session again; the launch moves the login first. Unsandboxed launches of
the account are not affected, and neither is an account that signs in otherwise: with
an API key set on the account in AgentPier, through a provider connection, or through
its own `settings.json` (`apiKeyHelper`, a key or token under `env`, Bedrock or
Vertex). The dialog and the server decide this with the same check
(`managedHidden` in `server/features/clis/claude/login-store.js`). If the keychain cannot be read
(locked, or a service context without one), nothing changes. A stop at any point of
the move leaves the login in at least one store, and the next attempt finishes it.
Deleting an account also deletes a keychain item it may have left.

**Claude Code: the cross-session socket.** Claude Code binds
`<XDG_RUNTIME_DIR or CLAUDE_CODE_TMPDIR or /tmp>/cc-socks/<pid>.sock` (and
`/tmp/cc-socks-<uid>/` when that path is too long); AgentBus wakes the session through
it. A profile that does not make the shared temporary folder writable denies the bind.
For a sandboxed Claude Code launch AgentPier creates that folder (mode 0700) from the
environment the session gets and grants it with `--allow-unix-socket-dir-bind`, which
covers binding and connecting sockets directly inside it. The path to it may contain no
link but the system's own (macOS's `/tmp` and `/var`): behind one you made yourself there is no
grant, and AgentBus cannot wake the session where the profile denies the bind. AgentPier
cannot tell such a link from one a sandboxed session planted, because both belong to the
same user. Sessions inherit neither of the two variables from the
AgentPier service. Sessions of the same user share this folder, as they do without a sandbox; each socket has its own key. The grant
is more than sockets: a session can list, read, write and delete every entry of that
folder (measured with nono 0.79.0), so it can remove another session's socket or leave a
link there. On macOS it cannot replace the folder itself
([above](#folders-a-session-cannot-replace)); on Linux it can where the profile makes
`/tmp` writable. Where Claude Code's temporary folder is the session's own (next
paragraph), the socket's path is nearly always too long for a socket address, and Claude
Code uses `/tmp/cc-socks-<uid>` by itself; AgentPier grants that one as well.

**Claude Code: the temporary folder.** Claude Code keeps the output of background shells and
other temporary files in `<CLAUDE_CODE_TMPDIR or /tmp>/claude-<uid>` and does not start when
it cannot read that folder ("Temp directory /tmp/claude-1000 is not readable"). nono's
built-in profiles on Linux let a program write to `/tmp`, not read there, `linux-host-compat`
excepted (0.79.0 and 0.84.0). AgentPier therefore asks nono (`nono why`) whether the chosen
profile lets a program read and write `/tmp/claude-<uid>`. If it does not, the session gets the
private folder in its own `native-sessions/<session id>` as `CLAUDE_CODE_TMPDIR`. nono's
built-in profiles on macOS share the folder, so nothing changes there. Setting
`CLAUDE_CODE_TMPDIR` for the AgentPier service changes nothing: sessions do not inherit it. The chat shows the output of a
background shell from this session's own folder too, never from another session's. The
folder goes with the next launch of the session: after a reload the output of earlier
background shells is no longer available. Programs the agent starts inherit
`CLAUDE_CODE_TMPDIR`; their `TMPDIR` does not change, so under those Linux profiles a program
that writes a file to `/tmp` still cannot read it back.

**Claude Code: unpacked libraries.** Claude Code is a Bun program too and carries native
libraries for audio, voice and computer use, which Bun unpacks when a feature loads one
([why that matters](#unpacked-libraries)). A sandboxed session gets a private folder in
its own `native-sessions/<session id>` as `BUN_TMPDIR`, and a run outside a sandbox
`<data directory>/bun-unpack`. `--version` and `--help` of Claude Code 2.1.358 unpacked
nothing; loading one of the libraries was not measured. Programs the session starts
inherit `BUN_TMPDIR`: a `bun` of your own, or a program built with it, unpacks there too,
and what it leaves goes with the session. Codex 0.180.0 is no Bun program and unpacked
nothing.

**Claude Code: the shared extension folders.** A managed account's `skills`,
`agents`, `commands` and `plugins` are links into the CLI's own profile
(`~/.claude`, see [shared CLI extensions](shared-cli-extensions.md)), which the grant
on the account folder does not cover. Claude Code creates `plugins/data/<plugin>`
before it runs a plugin's hook, for AgentPier's own plugins as well, so without
access a sandboxed session shows "hook error: EPERM … mkdir …/plugins/data" and
none of its hooks run. A sandboxed launch of a managed Claude account therefore gets
the four linked folders read-only, and AgentPier makes the data folder of each plugin (up to 200) of
the launch beforehand: with the folder there, the hooks run. Writable are only the data
folders of AgentPier's own plugins (`plugins/data/agentpier-…-inline`), which keep
nothing there. **Your other plugins cannot store data inside the sandbox**; one that
needs to belongs in an unsandboxed session, or in a sandbox profile that grants its
folder. A plugin only a project's settings enable needs its folder made by an unsandboxed
session once. The profile itself, with its settings, history and login,
is not granted, and a link counts only while it points where AgentPier put it. The
plugin code stays read-only, because unsandboxed sessions run it too: installing a
plugin or refreshing a marketplace from inside a sandboxed session does not work,
do that in **CLIs and extensions** or in an unsandboxed session. `plugins/data` is
read-only for the same reason: a plugin may run code it keeps there. A sandbox profile
that grants `~/.claude` itself, such as the one of the package `nolabs-ai/claude`, lifts
all of this.

<a id="the-binding-receipt-in-a-sandbox"></a>

**The binding receipt.** A session's hooks tell AgentPier which native conversation
runs in it by writing a receipt into the session's own folder
(`native-sessions/<session id>/<session id>.receipt.json`): the conversation's id,
the launch's token, and the CLI's process id with its start time. **Reload & resume**
and the chat's check that an input reaches the right conversation need a receipt for
a process that is still alive. The hook reads the process facts with `ps`, which is
a setuid program on macOS; nono denies running it (`spawn /bin/ps EPERM`), and no
other way to read another process's start time is left inside the sandbox. A hook
that cannot read even its own process therefore asks the server over the session's
request channel, naming only itself. The server, which runs outside the sandbox,
checks that this process descends from the session's own tmux pane, finds the one
CLI process between them, reads its start time and writes the receipt
(`server/features/sessions/native-session-binding.js`, `claim`;
`native-session-runtime.js`). The receipt proves what it proves without a sandbox:
the claim must carry the launch's token and project, a second live CLI cannot take
the binding over, and a CLI replaced while the claim ran gets none. With the server
stopped no receipt is written; the next hook (each prompt) asks again.
`tests/matrix/nono-binding-receipt.test.js` runs this through a real nono. OpenCode
has no hook process. AgentPier names its session at launch, which needs no receipt.
When the user opens another conversation in the terminal UI, AgentPier's launch wrapper
(`server/features/requests/opencode-launch.js`) writes the receipt, and where the
sandbox denies `ps` it asks the server, which finds that wrapper in the session's pane
(`tests/matrix/nono-opencode-needs.test.js`).

**Codex: CA certificates from a file (macOS).** Codex verifies TLS certificates against
the system trust store, which it reaches through the denied `SecurityServer` service.
Without it every connection fails: `codex doctor` reports "invalid peer certificate:
UnknownIssuer", and a session ends with "workspace routing discovery failed". A
sandboxed Codex launch on macOS therefore gets `SSL_CERT_FILE=/etc/ssl/cert.pem`, the
system's root certificates as a file, and read access to it. Codex's own login is
already a file in the account folder (`auth.json`). Programs Codex starts inherit the
variable.

- A CA that exists only in the keychain (a company proxy's root, a development CA you
  trusted in Keychain Access) is **not** trusted in a sandboxed Codex session. Export
  it, append it to a copy of `/etc/ssl/cert.pem`, and start AgentPier with
  `SSL_CERT_FILE` or Codex's own `CODEX_CA_CERTIFICATE` pointing at that bundle.
  AgentPier passes both variables to every session, sets nothing of its own when
  either is set (the session tools door's certificate in `CODEX_CA_CERTIFICATE` is not
  the operator's and keeps the system bundle), and grants a sandboxed Codex session read
  access to the file each names (an absolute path to a regular file; on macOS and Linux), so the bundle may
  lie anywhere the server can read.

**Codex and OpenCode: the shared extension folders.** The same links exist in a
managed Codex account (`skills`, `agents`, `commands`, `plugins` and
`.tmp/marketplaces`, into `~/.codex`) and a managed OpenCode account (`skills`,
`agents`, `commands`, `plugins` and `plugin`, into `~/.config/opencode`). Codex
reads `agents` when it starts and ends on the denial: its app server prints "Error:
Operation not permitted (os error 1)" and the session shows "The native Codex request
backend stopped unexpectedly." Without the other folders Codex starts, and so does
OpenCode, but neither loads the shared skills, agents, commands and plugins. A
sandboxed launch of a managed account therefore gets the targets of these links
**read-only**, and nothing else of the CLI's own profile: `~/.codex/auth.json`,
`history.jsonl`, `sessions/`, `config.toml` and Codex's databases stay unreadable,
and so do OpenCode's config files and its data folder. As for Claude Code, a link
counts only while it points where AgentPier put it, at the folder of the same name
in the profile of the launch's own home
(`linkedFolderTargets` in `server/features/clis/linked-folders.js`, shared by the
three CLIs). Nothing in these folders is writable from the sandbox:

- Installing a plugin or a skill, or adding a marketplace, from inside a sandboxed
  session does not work; do it in **CLIs and extensions** or in an unsandboxed
  session.
- Codex installs its own system skills into `skills/.system` at every start. A
  sandboxed session cannot, and uses the ones an unsandboxed Codex left there.
- A local account (the CLI's own profile) has no links; what a sandboxed session of
  it reads is the sandbox profile's to grant.

Checked with nono 0.79.0 and 0.81.0 and Codex 0.164.0 in a home folder that the profile
does not read (OpenCode's links with OpenCode 1.19.5; not repeated for 2.x). nono's built-in `default` profile reads
`/private` on macOS, so a home folder below the temporary folder hides a missing
grant. `tests/matrix/nono-cli-needs.test.js` runs the grants through a real nono,
and Codex's app server when `codex` is installed.

**AgentPier data directories in the temporary folders (macOS).** On macOS nono's
`default` profile grants read access to the temporary folders (all of `/private/var`,
which holds `$TMPDIR` under `/private/var/folders/…`; writing there is granted too) and
read and write access to `/private/tmp`. An AgentPier data directory placed there, as
development or test runs do, is therefore readable from every sandboxed session, key
files and tokens included. Real installations keep their data under
`~/Library/Application Support`, which the profile does not grant. Checked with
`nono why --profile default --path <path> --op read|write` on nono 0.79.0.

**Codex: the package folder of a standalone install.** A sandboxed launch may read
its executable through a grant on that one file (`--read-file`, declared in
`server/features/clis/codex/requests.js` for a session, by the nono adapter for a
launch that runs Codex itself). Codex's standalone installer puts each release into a
package folder inside the CLI's own profile,
`~/.codex/packages/standalone/releases/<version>-<target>/`, and links
`~/.local/bin/codex` and `~/.local/bin/codex-code-mode-host` to it. Beside the
executable lie files Codex reads at run time: `codex-package.json`, the code-mode
host, its own `rg` (`codex-path/`) and its resources. Without access Codex still
starts, but nono reports the reads of `codex-package.json` and the code-mode host
as denied. A sandboxed Codex launch therefore gets the package folder its executable
really belongs to **read-only**: the nearest folder above the executable's real path
that holds a `codex-package.json` naming it as the entry point
(`executablePackageGrants` in `server/features/clis/codex/sandbox.js`). That is one
release folder, not `~/.codex/packages` and never the profile: a folder that is a
Codex profile (`~/.codex`, the account's `CODEX_HOME`), lies above one, or holds an
`auth.json`, a `history.jsonl` or `sessions/` is not granted, and the launch then
gets nothing beyond the executable.

- A Homebrew install and a global npm install below `/opt/homebrew` need nothing:
  nono's built-in profiles read that folder. A Codex that AgentPier installed itself
  is covered by the grant on its installation folder
  ([the grant model](#the-grant-model)).
- An npm install whose prefix the sandbox profile does not read (below the home
  folder, as with a Node version manager, or `/usr/local/lib`, which the built-in
  `default` profile does not read) is not covered: the launch names npm's script, and
  the binary lies in another package beside it. Codex then ends at start with
  `ERR_INVALID_PACKAGE_CONFIG` (0.180.0 on macOS, with a profile that reads only what
  a binary needs to start). Grant the prefix in the sandbox profile.

**Codex on Linux: SQLite's temporary files.** Codex sets up its databases at the first
start, for which SQLite needs a temporary file it may write and read. nono's `default`
profile on Linux lets a program write to `/tmp` but not read there (checked with nono
0.79.0 and 0.84.0), and Codex 0.180.0 then ends with "unable to open database file". A
sandboxed launch on Linux therefore sets `SQLITE_TMPDIR`; nothing more is granted. A
session gets a new, private folder inside its own session folder, which it is granted
anyway; the next launch and the end of the session remove it. A login or a headless run
has no session folder and uses Codex's own folder: the account's `CODEX_HOME`, or
`~/.codex` for a local account. Codex keeps its databases there, so the sandbox profile
must let a local account write and read `~/.codex` in any case.

- An `SQLITE_TMPDIR` set for the AgentPier server does not reach its sessions, with or
  without a sandbox: AgentPier passes on only the variables it knows.
- The commands a session runs inherit the variable. The temporary files of `sqlite3`, or
  of a test suite that uses SQLite, then lie in the data directory for as long as they
  are open; a large sort needs its space there, not in `/tmp`.

**Codex: nono is the only sandbox.** Codex confines the commands it runs with a
sandbox of its own (`sandbox_mode`, Seatbelt on macOS). macOS refuses a second
Seatbelt profile inside nono's, so a sandboxed Codex with its own sandbox on ran no
command at all: every `exec_command` ended with exit 71, `sandbox-exec:
sandbox_apply: Operation not permitted` (Codex 0.169.1 with nono 0.79.0; YOLO was
spared because it turns Codex's sandbox off). Inside nono AgentPier therefore starts
Codex with `sandbox_mode="danger-full-access"`: the nono adapter marks the launch
(`AGENTPIER_OUTER_SANDBOX=nono`, `server/features/clis/codex/sandbox.js`) and
`server/features/requests/codex-launch-args.js` replaces any sandbox pin, such as the
`workspace-write` of a chat attachment grant, for both the TUI and its app server.
Commands then run under the nono profile alone. The approval policy is left as the
launch mode set it: Standard keeps Codex's `on-request`, so Codex still asks whenever
it decides a command needs the owner, and YOLO keeps `never`. Codex 0.169 has no
policy that asks before every command (it refuses `approval_policy="untrusted"` as
"no longer supported"), so a Standard session inside nono asks about as often as an
unsandboxed one, which also runs workspace commands without asking. What the nono
profile denies fails in the command instead of raising an escalation prompt.

Claude Code and OpenCode do not have this problem. Claude Code's own bash sandbox
(`sandbox.enabled` in its settings) is off unless the owner turns it on, and AgentPier
never does; turned on inside nono it would hit the same macOS refusal. OpenCode has no
operating-system sandbox of its own.

**Codex: no shared app-server daemon.** Codex 0.157 and later attach an interactive
TUI to a shared background app server (the "daemon", `codex app-server daemon`) when
one runs for the same `CODEX_HOME`. That server runs the tools, so a sandboxed TUI
attached to a daemon outside the sandbox would run them unconfined;
[nono's Codex guide](https://nono.sh/docs/cli/clients/codex) therefore recommends
`codex --no-daemon`. An AgentPier session does not need the flag and cannot take it:
every session that can be sandboxed starts Codex through
`server/features/requests/codex-launch.js`, which runs an app server of its own
(`codex app-server --stdio`, a child of the wrapper and so inside the same sandbox)
and names it to the TUI with `--remote`. A TUI given `--remote` does not look for
the shared daemon, and Codex refuses the two flags together ("--no-daemon cannot be
used with --remote"; checked with Codex 0.164.0, where the session's own app server
created no daemon files in its `CODEX_HOME`). A managed account also has a
`CODEX_HOME` of its own, apart from a daemon the owner runs for `~/.codex`.
`tests/integration/codex-shared-daemon.test.js` pins the launch shape.

**OpenCode: login, certificates and the account's folders.** A managed OpenCode
account keeps everything in its account folder, which the launch grants: the login
and the sessions (`data/opencode/opencode.db`, a file, not a keychain item), the
state, the cache and the config. OpenCode verifies TLS certificates against the roots
its runtime (Bun) carries, not the macOS trust store, so it reaches public hosts with
the keychain service denied and gets no `SSL_CERT_FILE`. A CA of your own reaches it
through `NODE_EXTRA_CA_CERTS` or `SSL_CERT_FILE` set for AgentPier, which passes
both to every session, in a sandbox or not. A sandboxed OpenCode launch gets read
access to the file either one names (an absolute path to a regular file); without it
OpenCode prints "Ignoring extra certs from …, load failed: Operation not permitted"
and refuses that CA's certificates. For nono's own folders see
[above](#nonos-own-folders).

**OpenCode: an npm cache of the account's own.** OpenCode installs the npm plugins of
its configuration into its cache folder with a built-in npm, whose own cache is
`~/.npm`. A sandbox profile does not make that writable unless it says so, and without
it the plugin fails to load ("NpmInstallFailedError"). `~/.npm`
is not granted, because every npm of the user trusts what lies there. A sandboxed
launch of a managed account gets `npm_config_cache=<account folder>/cache/npm`
instead, unless the launch already names a cache. Programs the session starts inherit
the variable, so an `npm install` the agent runs uses that cache too.

**OpenCode: a temporary folder of its own and the server's port.**

- OpenCode does not start without a temporary folder it may write (it creates
  `opencode` there), and it loads native libraries that Bun unpacks: into
  `BUN_TMPDIR`, else the temporary folder. AgentPier grants neither: what the profile
  says about the temporary folders decides, asked with `nono why` at every launch.
- **A profile that shares the temporary folder** (`$TMPDIR` read and write; all of
  nono's built-in profiles on macOS, checked with 0.79.0): the session keeps `TMPDIR`, as
  a Claude Code or Codex session under that profile does, and Unix sockets work. Such
  sessions can read and write each other's temporary files, and those of programs
  outside a sandbox. OpenCode's libraries are the exception, see below.
- **A profile that does not**, or where another process left a link or a file at
  `<temporary folder>/opencode`: the session gets a new, private folder (mode 700) as
  `TMPDIR`, inside its own `native-sessions/<session id>/t-XXXXXX`, which no other
  session may write. **Known limitation: a Unix socket below it cannot be bound in a
  default installation.** A socket path holds at most 104 bytes on macOS (measured
  under nono and without it: 104 binds, 105 fails with `EINVAL`). The folder's path is
  the data directory plus 62 bytes, and `~/Library/Application Support/AgentPier` alone
  is 38 bytes plus the home folder (115 bytes for a home of 15). A program the agent
  runs that binds a socket there fails (not measured with a particular tool).
- <a id="unpacked-libraries"></a>**The unpacked libraries are never shared.** Bun names a library by its content and
  loads a file of the expected size that is already there, without checking what it
  holds (measured with OpenCode 2.7.0: a library of our own, padded to that size, ran in
  the terminal UI, in `opencode run` and for `opencode --version`). In a shared temporary folder any sandboxed
  session could so run code in another OpenCode, one outside a sandbox included.
  Therefore a sandboxed session always gets its private folder as `BUN_TMPDIR`, and
  every OpenCode AgentPier runs outside a sandbox (sessions, pipeline stages, one-shot
  commands, installations, version probes and diagnostics) unpacks into
  `<data directory>/bun-unpack`. Where that folder is a link or another user's, the
  CLI is not run, and a version that could not be read this way shows as unknown until
  the folder is repaired.
  AgentPier grants no sandbox this folder, but a sandbox can still
  write it where an operator profile grants the data directory, where the session's
  working directory contains it and the profile grants the working directory for
  writing, or where the data directory lies below a temporary folder the profile
  shares (`/private/tmp`). Files there that were unused for 30 days are removed when
  the server starts. An OpenCode started outside AgentPier, one you type in an
  AgentPier shell session included, still unpacks into the temporary folder, which a sandbox of any tool that may write it can prepare.
- The private folders: earlier ones are removed at the next launch, and with the
  session; where none can be created, the launch is refused with that reason. They are
  not part of a backup, and the storage cleanup does not read them. Programs the session
  starts inherit the variables.
- A profile that reads only the system folders also needs `/dev/null` writable, or
  OpenCode cannot start its processes ("spawn EPERM").
- A session is a private `opencode serve` on loopback, and its terminal UI and
  AgentPier's launch wrapper connect to it. A sandboxed launch names a random port
  between 20000 and 29999 (`AGENTPIER_OPENCODE_PORT`) and opens it (`--open-port`), so
  that a profile that blocks the network does not block the session itself. The flag
  opens that one loopback port, which the session's own server holds while the session
  runs: the port is checked free just before the launch, a taken one is tried once
  more, and only then another port, which a blocked network denies (reload the session
  then). Such a profile must still allow the way to the model provider. Server, terminal UI, tools and
  MCP servers all run inside the sandbox; a session never uses OpenCode's per-user
  background service.

**On Linux an OpenCode session may read all of `/proc`.** OpenCode 2.7.0 carries Bun 1.4,
which aborts at start when it cannot read `/proc/self/maps`. nono opens that folder only
for the process it turns into, not for OpenCode's server and terminal UI below it, so
AgentPier adds `--read /proc`, read-only, to sandboxed launches of OpenCode on Linux, and
to no other. The price is in [limitation 5](#known-limitations): **the session sees the
command lines of every process on the machine, those of root and of other users included,
and with them passwords given to a program as an argument.**
Bun 1.5 no longer reads the file; the grant goes once OpenCode's oldest supported version
has it.

What a sandboxed OpenCode session is denied and does not need: listing the folders
above its project, its account folder and the installation (also reported in OpenCode's
log as "failed to watch directory"), the keychain service, the setuid `ps` (the server
writes the receipt), `~/.npm`, and the CLI's own profile beyond the linked folders.

Checked with nono 0.79.0 and OpenCode 2.7.0 on macOS, with a local stand-in for the
model provider, in a disposable AgentPier whose home and temporary folders lie where
the profile reads nothing, with a profile that reads only the system folders and with
nono's built-in `default` profile: the TUI starts, the AgentBus, project memory,
session tools and SSH MCP servers connect, the agent's shell commands run through
AgentPier's wrapper without the server password, the inline configuration, the
provider key and the request and binding variables (the session's secrets file stays
readable: it holds the secrets assigned to that session), the request folder is readable
and not writable, and stopping the session leaves no process and no listening port. A headless `opencode run --standalone` under nono runs its
tools; it fails under a profile that blocks the network (pipeline stages are never
sandboxed; their commands run through the same shell wrapper).
`tests/matrix/nono-opencode-needs.test.js` runs the grants and whole sessions through a
real nono, with a profile that shares the temporary folder and one that does not. The same file passed on Linux with OpenCode 2.7.0 and nono
0.79.0 and 0.84.0 (Debian container, arm64, 7.0 kernel). Not checked: nono 0.81.0 or later
on macOS, OpenCode's build for musl, a
signed-in provider login and its token refresh, and an OAuth login of an MCP server.
nono's own OpenCode profile names `opencode --standalone`; AgentPier does not use
nono's profile for it.

**Not supported in a sandbox: a local Claude account.** A local account is the CLI's
own profile outside AgentPier (`~/.claude`), with its login in the keychain. AgentPier
neither moves that login nor puts the stand-in in front of it, so a sandboxed session
of a local Claude account starts signed out. The launch dialog says so when you pick
a sandbox profile for it; the launch is not refused, because a local profile can sign
in in ways AgentPier does not see. Use a managed account for sandboxed sessions. The
note is not shown for a local profile that holds a login file
(`~/.claude/.credentials.json`) or whose `settings.json` signs in by itself
(`apiKeyHelper`, a key or token under `env`, Bedrock or Vertex); whether the session
can read it depends on the sandbox profile granting `~/.claude`. Local Codex and
OpenCode accounts keep their login in files; whether a sandboxed session reads them
depends on the sandbox profile granting `~/.codex` or OpenCode's folders. A local
OpenCode account needs all of them writable (`~/.local/share/opencode`,
`~/.local/state/opencode`, `~/.cache/opencode`, `~/.config/opencode`); under a
profile that grants none, nono's `default` among them, OpenCode does not start (seen
with 1.19.5, not repeated for 2.x). Use a managed account, which needs no entry in the
profile.

Also outside this: a Claude Code login with a Console API key, which Claude Code keeps
in a separate keychain item (`Claude Code-<hash>`). Give such an account its key in
AgentPier instead (**API key** on the account), which reaches every session as a
variable.

## Unattended launch modes

The launch dialog's launch mode decides how often the CLI stops to ask before it acts.
Codex offers YOLO (`--yolo`: no approval prompts and no Codex sandbox) and Claude Code
offers "No permission prompts" (`--dangerously-skip-permissions`). In that mode Claude
runs every command and file change without asking; only the few safety checks Claude
Code keeps even then (in 2.1.300, for example, dangerous removals) can still raise a
prompt, which reaches AgentPier's approval relay as usual. `AskUserQuestion` keeps
working, because AgentPier relays it through a `PreToolUse` hook rather than a
permission prompt. OpenCode's Auto mode (`--auto`) counts as unattended as well: the
launch dialog and the approval of an agent-started session flag it with the warning.
The mode applies only to the new session, is stored with it and survives a reload;
login sessions reject it like every non-default mode.

Claude Code refuses this flag when it runs as root, and AgentPier does not forward
`IS_SANDBOX` to the CLI, so a server running as root rejects the mode at launch with a
clear message instead of starting a session that exits immediately.

All three unattended modes (Codex YOLO, Claude Code "No permission prompts", OpenCode
Auto) remove the CLI's own last line of defence. Use them only in projects you trust,
and preferably together with a nono sandbox profile: the sandbox
still limits which files and paths the CLI can reach, even when nothing asks first. The
dialog remembers the last launch mode per CLI in the browser and preselects it next
time; a remembered mode the CLI no longer offers falls back to the default (Codex YOLO,
Claude Code and OpenCode Auto). The server also keeps the mode of your last launch
per CLI (in `preferences.json`); a session a mod starts in a project without naming a
mode uses it (see [Mods](mods.md)). It also remembers the CLI of the last plain launch and
the account or provider connection per CLI: **New session** without a chosen CLI (for
example from a project) starts on that CLI, and each CLI starts on its last access
ahead of the configured default account. Without a configured default, the dialog
prefers the first account AgentPier manages over the CLI's **Local** account, which runs
with this computer's own CLI login and settings (`~/.claude`, `~/.codex`) and is marked
as such; a remembered Local account counts only when you chose it yourself. A task
profile on the Local account (the seeded profiles) preselects a managed account the same
way. A CLI that is no longer installed or an access that was removed falls back to the
first CLI and the default account. Launches with a task profile do not change the
remembered CLI and access. The working folder of the last launch is remembered too and
preselected unless the dialog opens for a project folder, and so is the model last
launched with each provider connection. Until a connection has a model, the dialog says
that one is needed to start.

## What a session can leave for others to run

A sandboxed session may write its account's folder: the CLI's configuration with its
hooks, plugins and MCP server commands, the extensions it downloads and the npm cache.
**A sandboxed session and an unsandboxed session of the same account are not isolated
from each other**: what one writes there, the other runs. Use an account of its own for
sessions whose sandbox matters. The same holds for a project both may write.

**The server.** AgentPier runs a CLI on an account by itself, outside a sandbox, to show
the sign-in state and, for Codex, to read history. Those runs must not run what a session wrote:

- **OpenCode** runs the plugins and local MCP commands of the account's and the
  project's configuration even for `auth list` (measured with 2.7.0). The sign-in state,
  and the one run that brings the data of OpenCode 1 up to date, therefore run with an
  empty configuration folder (`<dataDir>/opencode-no-config`, granted to no session) and
  without the project's configuration. Stored conversations and the session list are read
  from the account's database without running OpenCode. Cache, data and state stay the account's: packages, plugins, programs,
  a `bunfig.toml`, a `.env` and a configuration planted there, in `~/.opencode` and in
  the project ran in neither command.
- **Codex** runs the sign-in command of the configured model provider when its app server
  starts (measured with 0.180.0). The history reader therefore names the built-in
  provider, which the configuration cannot redefine. A provider that signs in with a
  command and serves its own model list is the one case that shows: on a reload its
  models are missing from the list, and the session keeps the model it was started with. `login status`, `plugin list`, `plugin marketplace list` and `mcp list` ran
  nothing.
- **Claude Code** runs none of what its configuration names for `auth status`,
  `plugin list --available` and `plugin marketplace list` (measured with 2.1.358:
  `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `otelHeadersHelper`,
  `statusLine`, a SessionStart hook, MCP servers, an installed plugin with a hook, and a
  marketplace clone with programs in its git configuration). It does read it: with an
  `apiKeyHelper` a session wrote, the account shows as signed in.

`tests/matrix/opencode-real-reads.test.js` and `tests/matrix/claude-real-reads.test.js`
check this with the real CLIs.

An action you take on an account in AgentPier (sign in, install a plugin) runs the CLI
with the account's own configuration, like an unsandboxed session.

**Other accounts.** The [shared CLI extensions](shared-cli-extensions.md) copy MCP servers,
plugin settings and marketplaces between the accounts of a CLI. An account in which a
sandboxed session has run is left out of that in one direction: it still gets the shared
extensions, but what is added or changed in it reaches neither the CLI's own profile nor
another account until you take it over
([Accounts with sandboxed sessions](shared-cli-extensions.md#accounts-with-sandboxed-sessions)).
Of `~/.claude/plugins/data` a sandboxed Claude Code session may write only the folders of
AgentPier's own plugins ([above](#what-claude-code-and-codex-need-in-a-sandbox)).

Taking over approves the entry, not the files it names: a program in the account's folder
can be changed by that account's sandboxed sessions afterwards. The dialog warns then.

This does not cover a sandbox that may write the shared profile itself: a session of the
**local** account, or a profile that grants the CLI's own folder (`~/.claude`,
`~/.codex`, `~/.config/opencode`), as some published nono profiles do.

**Programs every account uses.** The CLIs AgentPier installed (`<dataDir>/clis`), the hook
dispatcher (`request-runtime`), the launch files in `requests/<session id>` and the plugin
code in the shared folders are read-only for a sandboxed session, unless its profile or
its working directory includes the data directory or `~/.claude`.

## Why the boundary is partial

Full integration parity — keeping project memory, AgentBus, the SSH tools, the GitHub
credential helper and a managed account's own credentials working — means granting the
CLI read-write access to each of those integrations' own subtrees of the AgentPier data
directory (project memory's own capability folder, the session's own AgentBus plugin
folder, the SSH tools' and GitHub helper's own directories, and, for a managed
account, that account's own profile directory), plus read access to `server/`, `vendor/`,
`node_modules/` and the Node binary, because those integrations run as subprocesses
that the CLI itself spawns, and the scripts they run import across those subtrees. A
CLI that can read and write its own credentials and invoke Node with an arbitrary
script is not meaningfully confined against a CLI that is actively trying to escape. A
sandboxed session is confined against accident, not against intent: it stops the CLI
from wandering into files it was never meant to touch, but it is not a boundary against
a hostile CLI.

This is consistent with, and does not replace, the existing security posture described
in the [README](../README.md#data-and-security-boundaries): AgentPier remains a trusted
personal workspace, not an isolation boundary for mutually untrusted users.

## Known limitations

1. **Not a boundary against a hostile CLI.** As described above, full integration
   parity requires granting each active integration's own subtree of the AgentPier
   data directory, `server/`, `vendor/`, `node_modules/` and the Node binary. A
   sandboxed session is confined against accident, not against intent.
2. **Codex's own sandbox is off inside nono.** A sandboxed Codex session runs with
   `sandbox_mode="danger-full-access"`, because macOS cannot apply Codex's Seatbelt
   profile inside nono's ([details](#what-claude-code-and-codex-need-in-a-sandbox)).
   The nono profile is the only file and network boundary of such a session, and a
   denial shows up as a failing command rather than as a Codex escalation prompt.
3. **Denial prompts are unhandled.** When nono denies an access, it raises an
   interactive save-profile prompt in the CLI's own terminal and writes a draft under
   `~/.config/nono/profile-drafts`. AgentPier does not surface that prompt in the chat
   view, and `server/features/requests/native-questions.js` does not recognise it, so a
   chat message sent at the wrong moment can be consumed answering nono's prompt
   instead of reaching the CLI. Use the native terminal to resolve a denial.
4. **Supply chain and availability.** A sandbox profile may `extends` a signed pack
   from nono's own registry. A real launch verifies that pack, which needs network
   reachability to the registry — an availability dependency at launch time, not only a
   trust question. A sandbox profile with no such `extends` has no such dependency.
5. **Shared folders, one part per session.** `<dataDir>/native-sessions` and
   `<dataDir>/requests` are shared by all sessions. Each launch keeps its files there
   in a folder of its own (`<session id>/`: the launch file with its token, the
   receipt and activity files its hooks write, its plugin folders and TUI
   configuration), and a sandboxed session is granted only that folder:
   `native-sessions/<session id>` read-write, because every CLI's hooks write their
   receipt and activity through a temporary file beside them, and
   `requests/<session id>` read-only with its own plugin folders writable. A folder is
   granted rather than single files because these files are replaced by rename, which
   a single-file grant does not follow on Linux. Of the project's AgentBus folder
   (`<dataDir>/agentbus/projects/<project hash>`: message queue, peer registry,
   identities, launch records) a session is granted nothing but the plugin folder
   Claude Code loads its own hooks from (`adapters/<session id>`); every bus
   operation goes through the broker, which checks the caller's capability. A
   sandboxed session therefore cannot read another session's request or
   binding token, change another session's hooks, receipts or activity, or read,
   forge or delete queue entries, peers and launch records on disk. What that still
   leaves open:

   - Within its own folders a session can change its own hook commands, launch file
     and reports. They run and count for that session only, inside its own sandbox.
   - Through the broker a session sends messages to the peers of its project and
     reads its own inbox, as AgentBus is meant to work; it does so under its own
     identity.
   - **An OpenCode session can obtain its private server's password**, and with it
     answer its own permission requests. The shell the agent runs commands in does not
     inherit the password, and AgentPier writes it to no file, so there is none a
     session could read, in a sandbox or without one. But OpenCode's server,
     terminal UI and launch wrapper carry it in their environment, the session's local
     MCP servers inherit it, and so do the OpenCode plugins, which run inside the server. Without
     a sandbox any process of the same user can read that environment. A sandbox does
     not prevent it either on macOS: with nono 0.79.0 and OpenCode 2.7.0, under a
     restrictive profile and under `default`, `ps` was refused, but a program the agent
     compiled read the password of the real `opencode serve` with the
     `KERN_PROCARGS2` system call, and the server accepted it. The same call returned
     the environment of a process outside the sandbox. On Linux the session reads the
     password from `/proc/<pid>/environ` of its own server, which the grant below opens.
   - **On Linux an OpenCode session can read what `/proc` tells about every other
     process on the machine**, because it is granted that folder, read-only: command
     lines and status of all processes, those of root and of other users included, and
     for the user's own also statistics, control group, mounts and how many files they
     have open. So it reads every password or token that any program is given as an
     argument. That is what every user of the machine can see with `ps`, unless
     `/proc` is mounted with `hidepid`; other sandboxed sessions do not see it. Their
     environment, memory, memory map, working folder and the names of their open files
     stay denied. Of the session's own processes it can read the
     environment as well. Measured with nono 0.79.0 and 0.84.0 on a 7.0 kernel. Sessions
     of Claude Code and Codex, and every session on macOS, have no such grant.
   - **On Linux every program in a session can read the environment its top process was
     started with**, from `/proc/<pid>/environ`: nono opens the `/proc` folder of the
     process it turns into, and that is the CLI AgentPier starts. The environment holds the
     session's `AGENTPIER_REQUEST_TOKEN` and whatever else the launch passes in variables,
     also where the CLI hides a variable from the commands it runs. The environment of the
     session's other processes (except in an OpenCode session, above), and of processes
     outside the sandbox, stays denied
     (measured with nono 0.79.0 and 0.84.0 on a 7.0 kernel). The token is the session's
     own, and the session can read it in its launch file as well.
   - **On macOS a sandboxed session can reach OpenCode servers that run outside a
     sandbox**, of any account of the same user, in the same way: it needs the port and
     the password, and both can be found while the server runs. Such a server runs
     commands for whoever has the password (`/api/shell`, `/api/pty`), also with every
     permission denied in its configuration (measured with 2.7.0), and answers with the
     conversations of its account. These servers are those of OpenCode sessions started
     without a sandbox, for as long as they run, and the one OpenCode starts itself for a
     moment in `--standalone` commands: the sign-in status, a sign-in, an unsandboxed
     pipeline turn, bringing the data of OpenCode 1 up to date. Reading the history of a
     stopped session starts none for data OpenCode 2 has written, also while it is locked.
     It starts one for a moment, with `--standalone session list` and after the data was
     copied, when the account's database has no table `session_v2`, as OpenCode 1 leaves
     it. A session can write that database, so it can rename the table and bring this
     about the next time someone opens a stopped OpenCode chat of its account.
     Where that matters, run every OpenCode session in a sandbox.
   - **Sessions started before this release** keep the files and the grants they were
     started with until they are reloaded: their files lie directly in
     `native-sessions/` and `requests/`, a sandboxed one among them can still write
     all of `native-sessions/` and its project's whole bus folder and read all of
     `requests/` (from before the earlier narrowing even write it, including the
     dispatcher's old place `requests/claude-hook.sh`, which the server keeps writing
     at every start because the hooks of Claude Code sessions from before still run
     it), and with that reach the folders of sessions started later. For a session
     from before, the server takes its copy of the AgentBus launch from the launch
     record the first time it needs it, and the remembered approvals were taken over
     once from `requests/remembered-approvals.json`; both trust the old file as it was
     at that moment. **Reload sandboxed sessions after updating.** A reload moves a
     session to its own folders and removes its old files. A sandboxed session
     started before AgentPier wrote the binding receipt for it (see
     [the binding receipt](#the-binding-receipt-in-a-sandbox)) has no confirmed
     conversation and its reload is refused: stop the session and start a new one;
     deleting the old session removes its old files.

   None of this reaches the rest of the data directory: each adapter grants only its
   own subtree (project memory's own capability folder, the session's own AgentBus
   plugin folder, a managed account's own profile directory, and the per-session
   folders above), never the data directory as a whole, and the installation grant
   above does not cover it either. The data directory is reachable beyond those
   subtrees only if the operator's own sandbox profile grants it, or if it happens to
   sit inside `server/`, `vendor/` or `node_modules/`.

   The narrowed grants are checked against a real nono by
   `tests/matrix/nono-confinement.test.js`, and what the CLIs themselves need
   (socket folder, login stand-in, CA file, linked extension folders, the releases
   folder, the binding receipt) by `tests/matrix/nono-cli-needs.test.js` and
   `tests/matrix/nono-binding-receipt.test.js`: on macOS with nono 0.79.0 and 0.81.0
   (Seatbelt), and on Linux with nono 0.81.0 (Landlock; checked in a Debian container
   on a 7.0 kernel, and the merge queue runs the same files on its Ubuntu runners).
   They use stand-ins for the CLIs and need none installed. The folder a session
   starts in, and the level of its working directory, is checked by
   `tests/matrix/nono-working-directory.test.js` on macOS with nono 0.79.0 and 0.81.0;
   on Linux only the merge queue's runners run it. The
   adapter port and the SSH agent socket remain verified on macOS only,
   as their sections say.

6. **A failed sandboxed reload leaves the session stopped.** Reload kills the old CLI
   process before the adapter chain — including the nono adapter — runs to build the
   new launch description. If nono has since been uninstalled, or the sandbox profile
   the session was using has been deleted, the reload fails after the old process is
   already gone, and the session does not come back on its own. Start a new session, or
   restore the missing sandbox profile and reload again.
7. **SSH: what a session can still reach.** A session with the SSH tools is not
   granted the SSH store, the session records, the vault's enrollment folder or a vault
   socket ([the grants](#the-grant-model)); the server checks its capability, the
   session and its assignments on every request. A sandboxed session is still given the
   SSH tools only when it can reach a host at launch, counting both the hosts assigned
   to it and the hosts its project owns. Reaching none means no MCP server and none of
   its grants, so setting up a first host from inside a sandboxed session is not
   supported: register it from the AgentPier UI, or from an unsandboxed session, and
   reload, which `status()` already reports as `reload-required`. An unsandboxed
   session is unaffected and keeps taking assignments while it runs. What remains:

   - **Unsandboxed processes read the store as before.** Sessions without a sandbox
     profile, coding or shell, agents' runtimes and the MCP servers of
     unsandboxed CLIs run as the AgentPier user without a sandbox and can read
     `<dataDir>/ssh`, in file mode with every private key and SFTP password, and the
     key vault's access key `<dataDir>/vault-access/key`, with which they can use the
     vault as AgentPier does ([the vault access key](ssh-access.md#the-vault-access-key)). So can a
     sandboxed session whose working directory contains the data directory (the home
     folder; in a source checkout the development default `<checkout>/.data`), because
     `--allow-cwd` grants it, or whose sandbox profile grants the data directory.
   - **The session's own tools enforce the rest.** The server checks that an access is
     assigned to the session, not what the session does with it. An access's allowed
     remote folder is enforced only by the `sftp_*` tools, and the host a signature is
     for only by the SFTP client: a session can use an access assigned to it outside its
     allowed remote folder (through the relay door, through the signatures the server
     makes for an SFTP key sign-in, or with the password), and it can present such a
     signature to another host that accepts the same user and key. With such a
     signature or a password it can sign in to that host for a shell, commands or
     tunnels, not only SFTP; only the relay door carries SFTP alone. Whenever the
     password of an assigned access is a file (in file mode, or in vault mode while the
     password is not in the vault yet), the server hands it to the session's tools; it
     never hands out a private key.
   - **The relay door checks the first line only.** The door is one socket per data
     directory beside the management socket. It admits a connection only when its first
     line names a valid capability and an access assigned to that session, at most 4
     per session, and then passes the connection on to the vault's relay unchanged; ssh
     signs in there with the login the session's `ssh_config` names. The door hands the
     vault the login of the admitted access with the access key, and a vault of
     protocol 10 accepts the sign-in only for that login. An older vault does not check
     it: there a session admitted for one access can sign in with another access's
     `<accessId>.<revision>` if it knows them.
   - **The relay door can be kept busy.** The door holds at most 64 connections and
     gives each 5 seconds to send its first line. Any process of the AgentPier user that
     can reach it can hold those slots without sending a line; each idle slot closes
     after 5 seconds but can be taken again at once. This keeps plain `sftp` and `scp`
     and the `sftp_*` tools from reaching password hosts in the vault; it gains nothing
     else.

   The [session SSH agent](ssh-access.md#plain-ssh-from-coding-sessions) is a socket
   the sandbox may not confine. It lives under `~/.agentpier-ssh/<hash>/<token>/`, which
   a sandboxed session can neither list nor change, and the session is granted only its
   own socket. But on a profile with network access (nono's default), macOS does not
   check a Unix-socket `connect()` against the grants, and `netstat` or `lsof` show the
   paths of other sessions' sockets, so a sandboxed session can connect to another
   session's agent by its path and get signatures for that session's hosts. The same
   holds for the [SSH agents of agents](ssh-access.md#plain-ssh-from-agents), which live
   under the same folder: a sandboxed session on such a profile can connect to an
   agent's socket and get signatures for that agent's trusted hosts. On a profile that
   blocks the network (`network.block`, `--block-net`), nono allows only the granted
   socket and the isolation between sessions holds on macOS (verified there). On Linux
   the sandbox restricts file access by path but not connecting to a Unix socket the
   user may open: on Ubuntu 24.04 (kernel 6.8, Landlock V4) with nono 0.83.0 a session
   sandboxed with `--block-net` connected to the vault's forwarder socket without a
   grant (below); other sessions' agent sockets were not tested there, but a session can
   read their paths on Linux too (`/proc/<pid>/net/unix`, below). Closing this gap
   needs a peer check on the agent socket.

   With the [SSH key vault](ssh-access.md#ssh-key-vault) set up, neither the private
   keys nor, once AgentPier has moved them at start, the SFTP passwords are in
   `<dataDir>/ssh`: the store then holds public keys and catalog data. A password that
   could not be moved, and a password not yet moved or saved while the vault serves no
   SFTP relay (a vault older than protocol version 2, or an instance without a usable
   relay), is still a file there, readable by the processes in the first point above.
   Signatures come from the vault through its socket
   `/var/run/agentpier-vault/<uid>-<instanceId>.sock`, SFTP with a password through its
   relay socket `/var/run/agentpier-vault/<uid>-<instanceId>.relay.sock`. The server
   connects to both for the sessions: no session is granted either socket or the
   enrollment folder (`/etc/agentpier-vault`). A sandboxed session can still connect to
   both where the sandbox does not confine Unix sockets, on Linux and on a macOS
   profile with network access, for the reason above. From vault protocol 10 every
   vault socket refuses a request without the installation's access key, which no
   session is granted, so such a session gets nothing there; it can still hold the sockets' connections without the key (each closes after 5 to 15 seconds but can be opened again at once) and so keep AgentPier from the vault for as long as it keeps reconnecting ([limits](ssh-access.md#limits-of-the-vault)). With a vault older than
   protocol 10 (the install command not yet run again after the update) the session
   gets signatures for every
   vault key of the instance, for any host, and, given a host's id and password
   revision (which it has no grant to read), SFTP connections for every password of the
   instance, past its assignments and past a host's allowed remote folder, though never
   a key or a password itself. The vault is also an outbound SSH path: through the two
   sockets such a session can store a password record for any host and port and have
   the vault connect there, even on a profile without network access.

   The vault's third socket, the HTTP forwarder
   `/var/run/agentpier-vault/<uid>-<instanceId>.http.sock` that uses Plane API keys,
   Telegram channel bot tokens and voice keys
   ([HTTP tokens in the vault](ssh-access.md#http-tokens-in-the-vault)), is granted to
   no session, with or without the SSH tools. Not granting it is defence in depth, not a
   boundary: a sandboxed session can still connect to it, on Linux on every profile
   (verified on Ubuntu 24.04, kernel 6.8, nono 0.83.0, also with `--block-net`: the
   session listed the token records and sent requests with a stored token, while
   reading files outside its grants was denied) and on macOS on a profile with network
   access, for the reasons above. With a vault older than protocol 10 it can then use
   those tokens towards their origins,
   and add and remove token records, though never read a token. The same holds for
   the records of GitHub connections
   ([GitHub tokens in the vault](ssh-access.md#github-tokens-in-the-vault)), of
   provider keys
   ([provider keys in the vault](ssh-access.md#provider-keys-in-the-vault)) and of
   the agents' service keys, the Deepgram record also for a WebSocket
   ([service keys in the vault](ssh-access.md#service-keys-in-the-vault)). Sessions
   get no grant at the broker's service door.

   The vault's fourth socket, the mail relay
   `/var/run/agentpier-vault/<uid>-<instanceId>.mail.sock` that signs in with the
   passwords of agents' email accounts
   ([email passwords in the vault](ssh-access.md#email-passwords-in-the-vault)), is
   granted to no session either, and the same reasoning applies (not verified for this
   socket): with a vault older than protocol 10, a sandboxed session that can connect
   to it and knows an account's id and
   password revision gets a signed-in IMAP or SMTP session for that mailbox, though
   never the password. Such an older vault socket also answers the mail record requests: given
   only an account's id, a session that can connect to it can list its
   records (the revision, both servers and both user names), remove them, or store a
   record bound to any host and port, though never read a password; by removing an
   account's record and storing one under the same revision it can also make
   AgentPier's own IMAP and SMTP connections for that account go to a server of its
   choice, with a password of its choice (the saved password is lost). The mail socket
   itself is granted to no session.

   The gh sockets of the GitHub broker (`~/.agentpier-gh/<hash>/<hash>.sock`) follow
   the same rule: a sandboxed session is granted only its own, but on Linux, and on
   macOS on a profile with network access, it can connect to another session's or
   agent's socket whose path it knows. Requests that need a token still need that
   holder's access token, but the socket of a holder that is not sandboxed passes
   requests for any other host on port 443 on without credentials. A sandboxed
   session on Linux that knew the path of such a socket could therefore reach HTTPS
   hosts through it even on a profile that blocks the network. This follows from
   Landlock's design (it does not confine Unix sockets); it was not verified with nono
   on Linux. The socket names are hashes and their folders are not granted, but that hides
   a path on macOS only as far as described for the SSH agent sockets above, and on Linux
   not at all: a sandboxed session reads the paths of all Unix sockets of the host in
   `/proc/<pid>/net/unix` of its own top process, and connected to one in a folder it
   could not list (measured with nono 0.79.0 and 0.84.0 under `default`). On Linux, count
   on a session reaching every Unix socket its user may open.

8. **MCP servers outside the central list.** Stdio servers the owner added to a CLI
   outside AgentPier get no grants until they are adopted. A bound command that loads
   more files while it runs (for example `npx` with its package cache) needs the
   operator's sandbox profile to allow them.

9. **A writable repository is trusted by git.** With a profile that makes the working
   directory writable, a sandboxed session can write the repository's `.git/config`,
   `.git/hooks` and `.gitattributes`. Git runs programs those name, and it does so for
   whoever uses the repository next. AgentPier's own git calls, which it makes in
   session and project folders for the **Changes** tab, project detection, tickets and
   pipelines, all go through one place (`server/lib/git-command.js`, guarded by
   `tests/unit/git-call-guard.test.js`) and no longer run such a program outside the
   sandbox on their own:

   - The file-system monitor (`core.fsmonitor`) is off and the pager is fixed.
   - Hooks (`core.hooksPath`, `.git/hooks`) are off for every command that only reads
     (`status`, `diff`, `rev-parse`, `ls-files`, …; a plain `git status` would
     otherwise run `post-index-change`), and these reads take no optional lock
     (`GIT_OPTIONAL_LOCKS=0`), so they do not rewrite the index.
   - Every diff that prints a patch passes `--no-ext-diff --no-textconv`.
   - Clean and smudge filters named by `.gitattributes` (`filter.<name>.*`) cannot be
     switched off without changing the result: `git status` and `git diff` run the
     clean filter on changed files, and a Git LFS file would read as modified. So in a
     repository a sandboxed session works in (its folder or any worktree of the same
     repository), a filter the repository's own config defines runs under
     `nono wrap` with that session's sandbox profile, in the working tree, exactly as
     it does when the session runs git itself
     (`server/lib/git-repository-programs.js`). The owner's global or system filter
     definitions and Git LFS' standard commands (also when `git lfs install --local`
     wrote them into the repository) run as before, so LFS repositories show the same
     status and diff. Git LFS itself moves into the sandbox when the repository's
     config gives it extensions (`lfs.extension.*`), which are programs too.

   What you may notice: a repository with a filter of its own (`git-crypt`,
   `nbstripout`, a custom driver) shows correct changes in a sandboxed session, and
   checks out correctly into a ticket or pipeline worktree, only if the sandbox
   profile lets that filter run. If it cannot (the profile denies the
   program, or nono or the profile is gone), git reports the filter as failed: a
   required filter fails the **Changes** tab with the git error, an optional one shows
   the file as modified. Nothing falls back to running the filter unconfined.

   Still open:

   - **Whoever else uses the repository.** The owner in a terminal or an editor, and
     every unsandboxed session, run git without any of this. A hook or filter a
     sandboxed session planted runs for them as them.
   - **The owner's actions keep their hooks**: a pipeline's commit and `git add`, a
     worktree's checkout, a fast-forward merge, a fetch and a push run the
     repository's hooks, and fetch, push and commit use `core.sshCommand`,
     `credential.helper`, `gpg.program` and the remote URLs of the repository's
     config; in a partial clone git may fetch from the promisor remote during a diff.
     The server's network calls are the fetch before a ticket worktree, a pipeline
     workspace or an agent's coding session is created, a pipeline's push, and the
     clone of a new project (which starts from no repository config at all).
   - **Only while a sandboxed session exists.** A repository counts as sandboxed
     while a session with a sandbox profile is recorded for it. After the last such
     session is deleted, a filter it left behind runs unconfined again. If sessions
     under different profiles share a repository, the profile of the first by
     session id is used.
   - **Submodules and included files.** The filter definitions are read from the
     repository git runs in. A submodule's own config, which `git status` consults
     when it looks into the submodule, and a config file inside the repository that
     the owner's global config includes are not examined.
   - `gh`, which pipelines use for pull requests, starts git on its own; it inherits
     the monitor and pager settings through the environment (git 2.31 or newer), not
     the rules for hooks and filters.

   Only a profile whose working directory is read-only closes this completely.

10. **Android devices on loopback.** AgentPier's adb server listens on
    `127.0.0.1:47600` and asks for no credentials. On a profile with network access
    (nono's default) a sandboxed session can connect to it and operate every running
    device, whatever was assigned to it; a profile that blocks the network
    (`network.block`) blocks that direct way. The device tools work under both, because
    they go to AgentPier over the session's granted socket.

    **A device is a way around a network block.** A device is not in the session's
    sandbox: it reaches the network and the host's loopback (inside the device,
    `10.0.2.2` is the host). A sandboxed session with one assigned device can
    therefore, through `device_shell`, do from inside the device what its profile
    forbids it on the host: reach the internet, reach services that listen only on
    the host's loopback, and reach AgentPier's own adb server at `10.0.2.2:47600`,
    which asks for no credentials. Through that server it lists every running device
    and runs commands on each, around your assignments and while you hold a device
    (checked with two emulators: a session that had one device ran a command on the
    other with the device's own `nc`). So do not assign a device to a session whose
    sandbox is meant to keep it off the network, and do not let it create one;
    AgentPier adds no firewall between a device and the host.

    Files a session installs or
    pushes come from its working folder only, and copying a file from a device into
    that folder is refused in a sandboxed session, because the profile may give it
    the folder read-only. A file the profile denies inside the working folder is
    still read by AgentPier for an install or a push
    ([Android devices](devices.md#what-a-device-can-reach)).

## Tools that do not run sandboxed

AgentPier does not try to make every tool work under nono. Some tools need access a
sandbox profile is meant to withhold: attaching a debugger (LLDB) or Frida to another
process, or reading other processes through a setuid `ps`. Such tools are shown, not
supported: run them in an unsandboxed session, or widen the sandbox profile yourself
with `nono`.

[REA](mcp.md#managed-rea) is one of them, and its dialog lists the features that need
an unsandboxed session. Checked on 2026-10-27 on macOS 26 (Apple silicon) with nono
0.79.0 and its `default` profile, running REA 6.8.0 with the managed row's environment,
once with the grants AgentPier gives a packaged MCP server (its install and toolchain,
read-only) and once with REA's components and home granted in addition:

| REA feature                                          | Unsandboxed | Sandboxed                         |
| ---------------------------------------------------- | ----------- | --------------------------------- |
| `rea doctor --provider ghidra`, `rea decompile`      | works       | fails, even with the extra grants |
| Frida device list (`list-frida-devices`)             | works       | works                             |
| Frida process list (`list-frida-processes`)          | works       | works                             |
| Process list through the setuid `/bin/ps`            | works       | fails (`Operation not permitted`) |
| Frida spawn or attach, LLDB (`observe-native-calls`) | timed out   | not judged                        |
| Hopper, IDA and JEB bridges                          | not checked | not checked                       |

With AgentPier's grants, Ghidra's files under the data directory cannot be read;
with them granted, REA's start of the JVM is still denied (`spawn EPERM`). Frida spawn
and LLDB timed out even unsandboxed on that Mac (macOS Developer Mode was off), so the
sandbox could not be judged for them; the dialog keeps them on its list, like the
bridges, which were not available there.

When a tool call fails in a sandboxed session and its output reads like an operating
system denial — `EPERM`, `EACCES`, "Operation not permitted", "Permission denied" or a
Seatbelt `deny(1)` line, but not SSH's own `Permission denied (publickey)` — the chat marks that call **Likely blocked by the sandbox**
instead of **Failed** and, when opened, names the session's sandbox profile and the two
ways out. This applies to every tool row, MCP servers included, because the sandbox
confines every subprocess of the CLI. It is a hint read from the output the CLI
recorded (only the first and last 16 KiB of a long output are scanned), not a report
from nono: the same errors can have other causes, and a server that swallows the error
or a denial that only shows up as nono's own prompt in the terminal (limitation 3) is
not recognised.

See the [architecture guide](architecture.md#persistence-and-safety-boundaries) for
where this fits alongside AgentPier's other persistence and safety boundaries.
