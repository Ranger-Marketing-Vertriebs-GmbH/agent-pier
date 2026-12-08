# SSH server accesses

AgentPier manages SSH keys and hosts for projects and individual sessions. Local Codex, Claude Code and OpenCode sessions can provision project access through MCP. Sessions reach their hosts with [plain SSH](#plain-ssh-from-coding-sessions) (`ssh <alias>`, `scp`, `sftp`, `rsync`, `git`, tunnels) through their own SSH agent; there is no remote-command MCP tool. Devices in [interactive shell](#interactive-shell-network-devices) mode use the [manual SSH helper](#session-lifecycle-and-manual-access). Agents with shell access use plain SSH for their trusted hosts too ([plain SSH from agents](#plain-ssh-from-agents)). The CLI continues to run on your computer.

## Project ownership and session assignments

A project's hosts are available to its existing and future supported interactive sessions. Git checkouts and their worktrees share a project; separate clones remain separate. An ordinary launch directory is also a project, including a nested directory selected as its own launch root. SSH project binding works independently of the Memory setting.

The project is bound when the session launches. Running `cd` does not change it. AgentPier checks the canonical launch directory and its filesystem identity, as well as the Git common-directory identity where applicable. A removed, replaced or changed project directory requires a new binding; it cannot silently acquire another project's records. This also applies to replacing a worktree at the same path.

Open **Connections › SSH/SFTP accesses** from the sidebar **Menu** (the old address `/settings/ssh` leads there). The **Accesses** and **Keys** tabs list every entry; see [Long lists and bulk actions](#long-lists-and-bulk-actions). Select an entry to open its details beside the list; **Full view** opens the complete page with the form, [Used by](#used-by), the [last test](#last-test-result) and **Manage** (the activity log filtered to the entry, **Reassign project resources** and **Delete access**). On a phone, categories, list and details open one after another. Host fingerprints stay collapsed until opened. Connection tests and private-key downloads still require an explicit action.

![Connections with the SSH/SFTP list grouped by project](screenshots/connections-ssh-desktop.png)

The [categories with the model access list](screenshots/connections-desktop.png); on a phone: [Connections categories](screenshots/connections-phone.png).

A host is either an SSH host (commands) or an SFTP host (file transfer, see [SFTP access](sftp-access.md)). The host form has a **Type** choice for it; an SFTP host signs in with a **Password** or a **Key** (**Sign-in**) and can confine every remote path to an optional **Allowed remote folder**. The list's **Sign-in** column shows "Password" or the key's name, and SFTP hosts carry an **SFTP** badge.

Select the project when creating keys or hosts. The current project filter preselects ownership for new entries. A project host must use a key owned by the same project. Existing global entries remain global. Explicit session assignments add access to selected global or other-project hosts without transferring key ownership. A session's **SSH accesses** dialog lists inherited hosts as allowed and marks them **Project managed**; they cannot be removed there, so manage them in settings. A project host that is also assigned explicitly offers **Remove explicit assignment**. Removing an explicit assignment does not remove independently inherited project access.

### Git initialization in a session folder

One identity change keeps a running session's project: its launch folder was a plain directory and became the root of its own Git work tree, for example after `git init`. AgentPier applies this rebind only when all of the following hold:

- The folder has the same canonical path, device and inode as at launch.
- Git reports that folder as the work-tree root.
- The Git common directory is the folder's own `.git` directory. It must not be a symlink, a separate Git directory, a linked worktree or a parent repository.

Out-of-process SSH tools keep using the launch project ID until the server rebinds the session, so no access is added. The first server-side SSH management call or artifact publication moves the project to its Git identity, along with:

- memory entries, request receipts and session capabilities;
- SSH keys, hosts and their request receipts;
- artifact records and pipeline verification steps;
- the SSH binding of every session launched in that folder.

The move is refused when the Git identity already owns memory entries, SSH keys or SSH hosts, for example after an older `.git` directory was restored. The session then keeps only its launch project's SSH access. A rebind is recorded once, as the `project.updated` audit event, and a folder never rebinds to a second Git identity. If a move is interrupted, or another session registered the new identity first, the next artifact publication finishes it. An SSH management call finishes it only for a session that is still bound to the plain project ID. Verification steps merge into steps the Git project already has: missing steps are appended in order without duplicates, within the step limits. Session and OAuth grants that named the plain project follow it to the new identity; agent project access does not ([agent workflows](assistant-workflows.md#project-access-and-actions)).

After the move, the project follows Git project rules: its hosts, keys and memory are also reachable from subdirectories and linked worktrees of the new repository.

Every other change is rejected as before: a replaced folder, Git to plain directory, a different root or another common directory. Artifact tools answer "The project of this session changed. Reload the session to continue." (`ARTIFACT_PROJECT_CHANGED`), SSH answers `SSH_PROJECT_CHANGED` with "The project of this session changed. Reload the session to keep using SSH.", and server-side denials are audited as `artifact.denied` and `ssh.denied`. Removing `.git` stays strict, because a Git identity can be shared by linked worktrees and clones of the same common directory, so splitting it into a directory project is not equally safe.

The check compares the launch folder and the project identity (common directory, device and inode), not the project ID alone. A project registered before a device number change keeps its older ID on the server, while the session's SSH tool process, which opens no project memory, derives the plain hash of the same identity; an unchanged identity keeps the session's bound ID. Adding or removing linked worktrees and moving the agent's working directory into them change neither, so SSH keeps working.

Owner-only project reassignment moves the project's resources together. Colliding key identities or host endpoint/user combinations reject the whole move. The source project's sessions lose inherited access and the target project's sessions gain it; explicit assignments remain separate. Reload affected sessions to bind them to a changed launch project.

## Manage named keys

Create a named SSH key in settings. Generate a dedicated Ed25519 key or import an unencrypted OpenSSH private key. Pasted keys tolerate missing final newlines, CRLF line endings and surrounding whitespace. Passphrase-protected keys remain unsupported.

Names can be changed without changing the key or its host assignments. Two keys of the same owner (one project, or global) cannot share a name, case and spacing aside; adding or renaming one to a taken name is refused with `409`. One key may be selected by multiple hosts; its entry shows the hosts using it. A referenced key cannot be deleted: its **Delete** stays off and the key says why. **Add SSH access** without any key opens **Add SSH key** first, says that an access needs a key, and opens the access form once the key is saved. To rotate a key, create a replacement, select it on the relevant hosts, then delete the unused old key. Deleting a host leaves its reusable key available. Editing, rotation, deletion and ownership changes are owner UI operations.

Ordinary API results and every MCP result contain public metadata only. **Download private key** is an explicit owner action in settings for generated and imported keys. It downloads the **unencrypted private key** through an authenticated POST; it does not render the contents in the page. Protect the downloaded file as a credential. No private key needs to be pasted into a conversation. With the [SSH key vault](#ssh-key-vault) set up there is no download: the key card says so and points to **Export keys, passwords and API tokens back to files** above the key list, which shows this installation's export command.

## Add a server

In the hosts section, enter a name, hostname/IP address, SSH port and username, then select a saved key. For file transfer choose **Type** → **SFTP** instead; [SFTP access](sftp-access.md) describes the password sign-in, the allowed remote folder and the transfer tools.

Fetch the server's host key, compare the displayed SHA256 fingerprint with an independently trusted source such as the server console, and confirm it. Scanning alone does not authenticate a server. Save the host, copy the selected key's public key and install that public key for the intended user on the target system. **Test connection** explicitly authenticates; saving or assigning an access makes no remote connection. See [Test connection](#test-connection) for what it checks.

### Legacy algorithms (ssh-rsa)

Older network switches, routers and appliances may only accept RSA signatures with SHA-1 (`ssh-rsa`), which OpenSSH 8.8 and later disable. Such a host fails with "Permission denied (publickey,password)" although the key is installed. For these hosts only, turn on **Legacy algorithms (ssh-rsa)** (German: **Alte Algorithmen (ssh-rsa)**) in the host's add or **Edit** dialog. It is off by default; the details show its state and, while it is on, a warning that SHA-1 is outdated and meant only for old devices.

When it is on, every OpenSSH connection to that host adds `-o PubkeyAcceptedAlgorithms=+ssh-rsa` and `-o HostKeyAlgorithms=+ssh-rsa`: **Test connection**, `ssh_test_host`, plain ssh through a session's or an agent's SSH agent, agents' SSH tool and the manual helper. Other hosts are unaffected, and no other SSH options can be added. Fetching the host key already scans RSA host keys. Only the owner can change the switch; agents and CLIs cannot set it when they register a host, but `ssh_list_hosts` and the agents' host list report `legacyAlgorithms: true` for such a host. Changing it changes the host's connection revision, so pending agent approvals for that host must be requested again. A project reassignment keeps it. SFTP hosts have no switch: their built-in client already accepts `ssh-rsa` from servers that offer nothing newer.

### Interactive shell (network devices)

Some switches and routers (for example TP-Link JetStream switches) accept the SSH sign-in but offer only an interactive console: `ssh host 'command'` ends with "Connection closed by remote host". For such hosts only, turn on **Interactive shell (network devices)** (German: **Interaktive Shell (Netzwerkgeräte)**) in the host's add or **Edit** dialog. It is off by default and the details show its state.

When it is on, every command for that host runs through the console instead of as a remote command: agents' SSH tool and the manual helper with ` -- <remote command>`, which is how coding sessions reach such a device. AgentPier connects with the same pinned options plus `-tt` and `-e none` (so a typed line such as `~.` is never an OpenSSH escape), and the [legacy algorithms](#legacy-algorithms-ssh-rsa) if that switch is on. It waits for the first prompt, then types each line of the command and waits for the prompt again after each line. Enter is typed as a carriage return (CR), as a terminal sends it: raw-mode device CLIs such as TP-Link JetStream switches accept only CR, and a Unix shell's pseudo-terminal turns it into a line feed. A prompt counts once the device has answered the typed line with CR or LF, including a prompt redrawn on the same line after a lone CR (for example `Core-Switch#` after `enable`). A command with several lines therefore sends several lines, for example `enable` and then `show running-config`. Pager prompts that fill their whole line (`--More--`, `-- More --`, `<--- More --->`, `Press any key …`, `Press SPACE …`) are answered with a space. At the end AgentPier types `exit` only if the console shows a prompt; after a question such as `Proceed? [confirm]` or a file name prompt it hangs up instead, so `exit` never answers it.

The result is the console text with terminal control sequences removed, carriage returns and backspaces applied like a terminal (later characters overwrite earlier ones), pager prompts removed, line ends normalised and the echo of the typed lines dropped. It reports `interactive: true` and no exit code (`exitCode: null`); chat notes and approval cards show **Interactive shell · no exit code** instead. Only when the connection fails before the first prompt (for example a refused key) is OpenSSH's own status (255) reported, and nothing was typed. The timeout and the 64 KiB output limit apply as for other commands; the manual helper uses 120 seconds and 64 KiB for a console host. Output is never written to disk. Approvals, the **With approval** and **Trusted** modes, the activity log and the stored command text are the same as for other commands. The approved text is what is typed: its lines one by one (CRLF counts as one line break), each ended with CR, followed by `exit` only at a prompt. A command for a console host may contain no control characters other than line breaks (no tab, lone carriage return, escape, DEL, Ctrl+C, Ctrl+U or Ctrl+W, which would edit the device's line); such a command is refused with `SSH_CONSOLE_CONTROL` before an approval card is shown.

When the typed lines produced nothing but prompts (for example only `enable`, or a device that ignored the commands), the result also carries `consoleTrace`: the raw console of the run with control characters made visible (`\r`, `\n`, `\t`, `\b`, `\x1b` and other `\xNN`, a backslash as `\\`) and `[typed "…\r"]` before what followed each typed line, including the final `exit`. It shows how the device echoes, redraws and ends lines, so an agent can diagnose a console that seems to ignore commands. It is at most 4 KiB; a longer trace keeps its beginning and end. Like the output it is returned only to the caller (the manual helper prints it to stderr), is untrusted remote data, and is never written to disk, the activity log or chat notes.

Limits: the prompt is recognised by a last line that ends in `>`, `#`, `$` or `]` (plus at most one space), except a status word in capitals such as `[OK]` and a question with an answer hint such as `[confirm]`; a device that shows anything else, or a question such as `Password:`, is considered ready after 1.5 seconds without output. A command that pauses longer than that before printing more may be followed by the next line or `exit` too early; split such work into separate calls. Success or failure can only be judged from the output. The console is not a terminal emulator: full-screen programs do not work. Only the owner can change the switch; agents and CLIs cannot set it when they register a host, and `ssh_list_hosts` and the agents' host list report `interactiveShell: true`. Changing it changes the host's connection revision, so pending agent approvals for that host must be requested again. A project reassignment keeps it. SFTP hosts have no switch.

### Test connection

**Test connection** in the host details and `ssh_test_host` check that AgentPier can sign in with the pinned host key and the selected key; they do not check that the device knows a command. They run `true` after the sign-in. Only an OpenSSH error (exit status 255: network, host key or authentication) fails the test. Any other status passes: devices such as MikroTik RouterOS that do not know `true` report "Signed in successfully; the device rejected the test command true." in the settings and `commandRejected: true` from `ssh_test_host`. For a host in interactive shell mode the test opens the console, waits for its first prompt and logs out (`interactive: true`); it fails when no prompt appears within 20 seconds. A device that asks for its own login after the SSH sign-in (for example `User Name:`) passes the test, because any console output counts as ready, but its commands then answer that login question; such devices need their own login turned off for SSH or are not supported.

For a Proxmox host, use an account with the permissions needed for the intended administration. AgentPier does not provision VMs simply because an access is assigned.

### Last test result

AgentPier keeps the last result of **Test connection** for each access: whether it
succeeded, when, and for a failure one diagnostic line from OpenSSH (or the SFTP
client's problem code). Key material, passwords, tokens and other long opaque values
are removed from that line before it is stored, and it holds at most 200 characters;
command output is never stored. The result survives restarts and shows in the list
(**OK**, **Test failed**, **Host key changed** or **Untested**), in the details and in
the full view (**Last test** with **Test again**). Editing the access makes the old
result stale, so it shows as untested until you test again. A failed test or a changed
host key counts as a problem, and so does an SFTP access marked **Needs attention** or
**Password missing** ([SFTP passwords in the vault](#sftp-passwords-in-the-vault)): the
entry appears under **With problems**, and the
**Connections** entry of the sidebar **Menu** shows the number of problems.

### Host key changed

When a test reports that the host's key no longer matches the pinned one, the full
view shows **Host key changed** with the pinned fingerprint. Connections stay blocked
until you decide. **Fetch current host key** shows the key the host offers now;
compare it with a trusted source and accept it only if you know why it changed (for
example a reinstall). **Accept new key** pins it for every agent, hook and session that
uses the access after a confirmation; **Keep blocked** leaves everything as it is.

### Used by

The details and the full view list who uses an access: agents with their mode
(including grants shared by a lead and temporary team members), hooks, and the number
of running coding sessions. **Add agent …** at the end of the list adds agents with a mode
in one step; changing a mode or **Revoke** changes the same grant as the agent's
**Access › SSH/SFTP** tab, with the same confirmations. When a source cannot be read,
the list says that who uses the entry is not known right now instead of showing zero.
Shares from a lead are changed in the lead's settings.

### Long lists and bulk actions

The list has the views **All**, **With problems** and **Not used**, plus **Used today**
when last use is known. Last use covers agents' SSH commands and SFTP transfers, SFTP
transfers of sessions and [plain ssh connections of sessions and agents](#activity-log-and-last-use);
commands run through the manual SSH helper (interactive-shell devices) are not counted,
and the page says so. Search covers name, host, user and project; filters
narrow by **Project**, **Type**, **Used by** and **Status**; **Group** by project shows
the first five entries of each group with **Show n more**; **Sort** by name, last change
or last use. Arrow keys move through the rows and Space selects.

Selecting rows shows the bulk actions: **Grant agent …** (agents and a mode),
**Test** (one access after another, at most two at a time, with progress), **Assign
project …** (moves every access and key of one project, because a key belongs to its
project), **Revoke …** and **Delete** (a confirmation lists the affected agents, hooks
and sessions; keys stay). Each bulk action calls the same per-access operations and
lists the result of each access; nothing is retried on its own.

## Provision from a coding session

Codex, Claude Code and OpenCode receive the `agentpier_ssh` MCP integration independently of the AgentBus setting, including when the project has no hosts yet. The startup SSH hint composes with existing Memory, AgentBus and user hooks. When the session has a secrets file, the same startup hint also names it ([Secrets](secrets.md#coding-sessions)). Login sessions and headless pipeline sessions do not receive this integration; shell sessions have the manual helper without a model hint.

The provisioning sequence is:

1. Discover project keys with `ssh_list_keys` and effective hosts with `ssh_list_hosts`.
2. Use `ssh_generate_key` or `ssh_import_key`, then retrieve the public key with `ssh_get_public_key`.
3. Install the public key using an already authorized SSH access or a provider console/API. Preserve existing authorized keys and use the intended remote account. There is no automatic installer or password bootstrap.
4. Verify the target host key through an independent trusted channel. `ssh_scan_host` returns an unverified observation. `ssh_register_host` requires a supplied pin and provenance from an assigned pinned access, provider verification or user verification. Stop and obtain trusted verification when none is available.
5. Register the project host, call `ssh_test_host`, then reach it as `ssh_list_hosts` says (`use`): `ssh <alias>` for authorized work, the helper command for an interactive-shell device.

Import accepts a local absolute path or `~/...`, including a key outside the project. It copies an unencrypted key into managed storage (in vault mode: into the [key vault](#ssh-key-vault)) and leaves the source bytes and permissions unchanged. It rejects final-component symlinks, special files, oversized inputs, managed AgentPier identities and any file in AgentPier's data directory, recognised by device and inode on every folder, so another case or the macOS firmlink `/System/Volumes/Data` does not get past. Matching public identities within the same project reuse the existing key. MCP never accepts or returns private-key contents.

Generation, import and registration require a caller-generated `requestId`. After an uncertain connection outcome, retry the same operation with the same request ID and input. A committed import retry does not reread a changed or missing source. Changing the input conflicts. Deleting or reassigning the resulting resource makes its old request receipts terminal; retries cannot recreate it or transfer authority. Host registration reuses an identical saved connection and rejects conflicting keys or pins that require an owner UI change.

## Plain SSH from coding sessions

A session reaches its SSH hosts with plain OpenSSH: `ssh <alias>`, `scp`, `sftp`, `rsync -e ssh`, `git` over SSH and tunnels (`-L`, `-R`, `-D`). Each such session gets its own SSH agent in the AgentPier process. The local end of a tunnel (`ssh -L 8080:internal-service:80 <alias>`) can be opened for you with `preview_open` ([session previews](previews.md)). The private key never enters the session: the agent signs the sign-in for a granted host and refuses everything else. There is no approval per connection; the grant is the permission. Coding sessions have no remote-command MCP tool (`ssh_execute` was removed in favour of plain SSH); remote commands run as `ssh <alias> <command>`.

### How it works

Every host the session can use (its project's hosts and its explicit assignments) gets an **alias**: the host's name in lower case, with every run of other characters than `a-z` and `0-9` turned into `-`, at most 40 characters. A name that is empty, only digits or `localhost` gets the prefix `host-`. When two hosts would share an alias, the older one keeps it and the next gets `-2`, `-3` and so on; a host keeps its alias while it stays available. `ssh_list_hosts` reports each host's `alias`, and the session's **SSH accesses** dialog shows one `ssh <alias>` row per host.

For each session AgentPier writes a private folder `<dataDir>/ssh-agents/<session id>/` (0700) with:

- `ssh_config` (0600): one `Host <alias>` block per host with its address, port and user, the pinned host key (`StrictHostKeyChecking yes`, its own `known_hosts`, no global known hosts, no DNS or `UpdateHostKeys`), the session agent as `IdentityAgent`, the host's public key from `keys/<keyId>.pub` with `IdentitiesOnly yes`, public-key sign-in only, and `ForwardAgent no`, `ProxyCommand none`, `ProxyJump none`, `ControlMaster no` and `PermitLocalCommand no`. A host with [legacy algorithms](#legacy-algorithms-ssh-rsa) also gets `+ssh-rsa`. The file has no `Host *`, `Match` or `Include`.
  A password SFTP host the key vault's relay signs in for ([SFTP passwords in the vault](#sftp-passwords-in-the-vault)) gets a different block: `User <accessId>.<revision>` and no address or port, `HostKeyAlias <alias>`, `ProxyCommand` running `vault-relay-proxy.js` with the server's Node on the relay socket, the relay's host key pinned in `known_hosts`, `PreferredAuthentications none` with `PubkeyAuthentication`, `PasswordAuthentication` and `KbdInteractiveAuthentication` off, `IdentityAgent none`, `IdentitiesOnly yes`, `LogLevel ERROR`, and the same pinning options, `PermitLocalCommand no` and connection limits.
- `known_hosts`, `keys/<keyId>.pub` (public keys only), `aliases.json` (all 0600).
- `bin/ssh`, `bin/scp` and `bin/sftp` (0700): small wrappers for the OpenSSH programs found on the session's `PATH`. A wrapper adds `-F <session ssh_config>` only when the destination (for `scp` any remote operand, also `scp://` and `sftp://` forms) or a `-J` jump host names one of the session's aliases, and never when you pass your own `-F`. Everything else reaches the real program unchanged, so `ssh github.com` keeps your own configuration.

The session's environment gets:

- `PATH` with the wrapper folder first.
- `GIT_SSH_COMMAND` and `RSYNC_RSH` pointing at the `ssh` wrapper, so `git clone <alias>:repo.git` and `rsync <alias>:/path .` work. Values the session's environment already sets are kept.
- `SSH_AUTH_SOCK` set to the session agent only when the session has none. Your own agent stays in `SSH_AUTH_SOCK` when you started AgentPier with one; the aliases still use the session agent through `IdentityAgent`, and other hosts still use your keys. With **Sessions may use my own SSH agent** off, `SSH_AUTH_SOCK` is always the session agent ([your own SSH agent](#your-own-ssh-agent-in-sessions)).
- `AGENTPIER_SSH_CONFIG` (the session's `ssh_config`) and `AGENTPIER_SSH_AUTH_SOCK` (the agent socket). Codex, Claude Code and OpenCode also get `AGENTPIER_SSH_AGENT=1`; their startup hint then names the aliases and the fallback `ssh -F "$AGENTPIER_SSH_CONFIG" <alias>`.

The agent socket is `~/.agentpier-ssh/<hash>/<token>/agent.sock` (folders 0700, socket 0600), where the hash names the data folder and the token is random per session. When that path would be longer than a Unix socket path allows (a home folder longer than about 41 characters), it falls back to `/tmp/agentpier-sshagent-<uid>-<hash>/<token>/agent.sock` and logs `SSH_AGENT_SOCKET_TMP_FALLBACK`. The socket keeps its path across [Reload & resume](session-reload.md) and a web-service restart; stopping the session removes the socket and the session folder.

### What the agent signs

The agent signs only a sign-in that OpenSSH has first bound to the connection (the `session-bind@openssh.com` extension), and only when all of these hold:

- the server's host key is the pinned key of a host granted to this session right now;
- the user is that host's user and the key is that host's key;
- the connection was never used for agent forwarding.

So it refuses `ssh -A` (a forwarded agent gets no signature), `-l otheruser`, `-o HostName=…` that points the alias at another server, any host that is not granted, and other keys. `ssh-add -L` lists the granted public keys; `ssh-add -D` and adding keys fail. SHA-1 (`ssh-rsa`) signatures and binds, and RSA host or user keys under 2048 bits, are accepted only for hosts with **Legacy algorithms (ssh-rsa)** on. A refusal is a plain agent failure, so OpenSSH reports `Permission denied (publickey)`.

Removing an assignment, a project host or a grant takes effect at the next signature: a new connection fails at once and the alias disappears from the files. Connections and tunnels that are already open stay open until they close; the dialog says so. Close them yourself when that matters.

### Which hosts and sessions

SFTP hosts that sign in with a key and have no allowed remote folder get an alias in Codex, Claude Code and OpenCode sessions, so plain `sftp <alias>` and `scp` work through the agent; the dialog shows `sftp <alias>` for them. With the [SSH key vault](#ssh-key-vault), SFTP hosts that sign in with a password and have no allowed remote folder get such an alias too, once their password is in the vault: the vault's [SFTP relay](#sftp-passwords-in-the-vault) signs in for them. Other SFTP hosts with a password, and every SFTP host with an allowed remote folder, get no alias and keep the `sftp_*` tools, which enforce the folder ([SFTP access](sftp-access.md)). Shell sessions get no SFTP aliases. Hosts in [interactive shell](#interactive-shell-network-devices) mode get no alias either; they use the [manual helper](#session-lifecycle-and-manual-access).

`ssh_list_hosts` says for each host which way applies, in `use.via`: `ssh` (`ssh <alias>` and the other OpenSSH programs), `sftp` (`sftp <alias>`, `scp`), `helper` (`use.command` is the helper command; replace `<remote command>`), `sftp_tools` (only the `sftp_*` tools) or `unavailable` (an SSH host without an alias in this session, for example while its agent could not start).

Shell sessions always get an agent. Codex, Claude Code and OpenCode sessions get one when they have the SSH tools. Login sessions and headless pipeline sessions do not; agents get their own as described in [Plain SSH from agents](#plain-ssh-from-agents). The agent needs OpenSSH 8.9 or newer on the AgentPier host (detected with `ssh -V` at service start) and an `ssh` on the session's `PATH`. Installation and updates require OpenSSH 8.9 ([installation](installation.md#1-prerequisites-on-the-target-machine)); there is no fallback. When the agent is still unavailable, the session's **SSH accesses** dialog says why and that the session cannot reach SSH hosts ("This session cannot reach SSH hosts: AgentPier needs OpenSSH 8.9 or newer on this computer. …", "… AgentPier finds no ssh on this computer or on the session's PATH. …", "The SSH agent of this session could not be started, so plain ssh does not work here. …" or "Plain ssh is not available in this session."). When it works, the dialog says "Plain ssh works in this session. Use the alias of a host for ssh, scp, sftp, rsync, git and tunnels."

### The marked block in your SSH config

So that bare `ssh <alias>` also works where no wrapper runs (for example a program that calls `/usr/bin/ssh` directly), AgentPier adds one marked block at the top of `~/.ssh/config` once the first session has an alias. A session without aliases, such as a shell session in a project without SSH hosts, leaves `~/.ssh/config` untouched. Once written, the block stays while sessions come and go; only `include.conf` changes:

```
# BEGIN AgentPier <id> (managed, do not edit)
Match exec "printenv AGENTPIER_SSH_CONFIG >/dev/null"
  Include "<dataDir>/ssh-agents/include.con[f]"
Match all
# END AgentPier <id>
```

`<id>` names the data folder, so each installation keeps its own block. The block is active only when `AGENTPIER_SSH_CONFIG` is set, that is inside a session or an agent's shell. `include.conf` (0600) lists, for each session and agent, its aliases and its own `ssh_config`, so every session and agent resolves only its own aliases. Every other line of the file stays as it is, including its mode and line endings. A missing `~/.ssh` is created with 0700 and a missing file with 0600. After each change AgentPier runs `ssh -G` with the variable unset and set; if the output differs from the file without the block, or a session's aliases fail, it leaves that session out or removes the block again. The dialog then shows the reason and the `ssh -F "$AGENTPIER_SSH_CONFIG" <alias>` fallback. AgentPier never writes through a linked, hard-linked, unreadable or damaged file.

In your own terminal the block changes nothing, but OpenSSH runs the `Match exec` check through your shell (`$SHELL`, else `/bin/sh`): every `ssh` you start there starts that shell once to run `printenv`, which adds your shell's start-up time. The check uses `printenv` so that it prints nothing in common shells (tested with sh, bash, zsh, dash, tcsh and csh).

Before its first change AgentPier copies your file to `~/.ssh/config.agentpier-backup`. When AgentPier writes its block (once per service start, at the first session with an alias), it also removes blocks of data folders that no longer exist. To take this installation's block out, run `npm run ssh-config:remove` with the installation's `AGENTPIER_DATA_DIR` ([installation](installation.md)); the backup stays. Dev runs (`AGENTPIER_DEV=1`), data folders under the temp folder and instances started with `AGENTPIER_SSH_USER_CONFIG=0` never write the block; the wrappers and `ssh -F` keep working there.

### Activity log and last use

Each signature is recorded as `ssh.connected` with the session, the host and its project: the first per session and host at once, later ones counted per minute (`count`). Each refusal is recorded as `ssh.denied` with a code (`SSH_AGENT_UNBOUND`, `SSH_AGENT_FORWARDING`, `SSH_AGENT_NOT_GRANTED`, `SSH_AGENT_LEGACY` or `SSH_AGENT_KEY_UNSUPPORTED`), at most once per session, code and minute. An agent's rows carry `assistantId` instead of the session, the access id and `source: "system"`, like the rows of its `agentpier_ssh` tool. Neither row contains a key, the user or signed data. Only a signature request is recorded: a host whose key the agent does not list is never asked for one, so a connection refused that way (for example after a revoke or a switch to **With approval**) leaves no row, and `SSH_AGENT_NOT_GRANTED` appears only when a client asks the agent to sign for a host it has no grant for. Plain ssh connections of sessions and agents count for **Last used** and **Used today** in [Long lists and bulk actions](#long-lists-and-bulk-actions).

### Plain SSH from agents

Agents with shell access get the same: `ssh <alias>`, `scp`, `sftp`, `rsync`, `git` over SSH and tunnels in their own shell commands, through an SSH agent of their own in the AgentPier process. It works like a session's agent ([what the agent signs](#what-the-agent-signs) applies unchanged); the differences:

- **Which agents.** An agent gets one while its **Shell access** is not **Off** and it holds at least one SSH grant of any mode. Agents of restricted users and shared agents never get one, and neither do archived agents. A temporary team member gets one while its lead shares shell and SSH with it (**Team members may use shell and SSH**); its hosts are the lead's, read live.
- **Which hosts.** Only hosts granted as **Trusted** get an alias and a signature. Hosts set to **With approval** never enter the agent's SSH agent: they stay behind `agentpier_ssh` and its approval card. SFTP hosts and hosts in [interactive shell](#interactive-shell-network-devices) mode get no alias, as for sessions.
- **Where the aliases show.** The agent's **Access › SSH/SFTP** page (and a temporary member's read-only access view) shows a **Plain ssh** block with one copyable `ssh <alias>` per trusted host. The agent's instructions list the name and alias of each trusted host, and `agentpier_ssh` `hosts` reports `alias` on hosts that have one.
- **Files and environment.** The agent's folder is `<dataDir>/ssh-agents/_agents/<agent id>/` (0700) with the same files as a session's, plus `shell-env.sh` and `state.json` (both 0600). `state.json` keeps the socket's token, so the socket keeps its path across an AgentPier restart. The agent's `bin/` folder comes first on its command `PATH`, and the Gateway's exec shell sources `shell-env.sh` from it, which sets `SSH_AUTH_SOCK`, `GIT_SSH_COMMAND` and `RSYNC_RSH` only when they are unset, and always `AGENTPIER_SSH_CONFIG` and `AGENTPIER_SSH_AUTH_SOCK` (with **Sessions may use my own SSH agent** off, it always sets `SSH_AUTH_SOCK` too). Agents' commands run with your `HOME`, so the [marked block](#the-marked-block-in-your-ssh-config) resolves bare `ssh <alias>` there too.
- **Routines and hooks.** The SSH agent cannot tell which run a connection comes from. A routine or a hook run that has shell can therefore reach every **Trusted** host of the agent by plain ssh, also a host the hook's **SSH hosts** do not list.
- **Shell approvals.** With **Shell access** set to **With approval**, every `ssh`, `scp` or `sftp` command still asks. **Always allow** is offered for the agent's own `ssh`, `scp` and `sftp` wrappers and writes a program entry for that wrapper. Such an entry accepts any arguments, including options that run local programs (such as `-o ProxyCommand=…` or `-o LocalCommand=…`) and sftp `!` commands, so allow it only for agents you would let run those.
- **Revoke.** Revoking a host, removing it or switching it to **With approval** refuses the agent's next connection to it at once, also while an older shell still has the agent on its `PATH`. Open connections and tunnels stay open until they close.

The **Plain ssh** block shows one state: plain ssh works (with the aliases, or "No host has an alias yet: only trusted hosts get one." while all granted hosts are **With approval** or SFTP), it needs shell access, it needs OpenSSH or OpenSSH 8.9 or newer on this computer, it could not be started (`failed`, also while the grants cannot be read), or it is not available for this agent. When `~/.ssh/config` could not take the block, it names the reason and the `ssh -F "$AGENTPIER_SSH_CONFIG" <alias>` fallback. An agent without hosts shows no block. The block follows changes live (topic `agent.ssh-agent`); it never shows a path, socket or token.

### Known gaps

- The wrappers recognise a jump host given as `-J <alias>` or `-o ProxyJump=<alias>` (also `-oProxyJump=<alias>`, `-o "ProxyJump <alias>"` and comma lists). A jump host set in some other way, for example in your own `ssh_config`, does not make the wrapper add `-F`; use `ssh -F "$AGENTPIER_SSH_CONFIG"` then.
- Revoking a host stops new signatures, not open connections or tunnels.
- In a sandboxed session, bare `ssh <alias>` through the marked block does not work: `include.conf` lies outside the session's read grant, and the glob in its `Include` skips it. Use the wrappers (`ssh <alias>` with `bin/` first on `PATH`, `git`, `rsync`) or `ssh -F "$AGENTPIER_SSH_CONFIG" <alias>`.
- On a sandbox profile with network access, a sandboxed session can reach another session's or an agent's SSH agent socket by its path ([sandbox limitation 7](sandbox.md#known-limitations)).

## Session lifecycle and manual access

In the new-session dialog, the **SSH accesses** section lists the accesses you allowed, each with a remove button, and ends in the **Add SSH access** field: type to search, check the matches and add them. In an existing running session, open **SSH accesses**: the search field on the left filters every access and its checkbox allows it, and the list on the right shows what is allowed in this session, with a remove button for each explicit assignment. On a phone the dialog shows the allowed list with the add field at its end. Nothing is saved until **Save**. The dialog reports whether the tools are ready, still starting, or require **Reload & resume**; while they start, the server checks every 1.5 s and pushes the change over the [live channel](architecture.md#live-channel), and choices not yet saved stay. Existing CLI processes need [Reload & resume](session-reload.md) to acquire new tool schemas and startup hints while retaining their native conversation. Once updated, later project and explicit assignment changes take effect on the next call without another reload.

The explicit connection command (the manual SSH helper) remains available, including for shell sessions. Append ` -- <remote command>` to run a command, or invoke the helper alone for an interactive SSH shell. For a host in [interactive shell](#interactive-shell-network-devices) mode the helper types the remote command into the device console and prints the console text; this is how coding sessions reach such devices, and `ssh_list_hosts` names the exact command for each of them (`use.command`). A sandboxed session can run it: its sandbox already grants the AgentPier program folder, the Node runtime and the SSH store the helper reads. Native shell/network approvals may still apply.

No remote command is automatically run when an access is assigned or a session is reloaded. Capabilities rotate for each CLI launch. Each call checks the current session and effective grants. An already-started manual SSH connection may continue after revocation, and so may an open [plain SSH](#plain-ssh-from-coding-sessions) connection or tunnel; the session agent refuses the next sign-in at once. The aliases follow assignment and project changes without a reload. Stopping/removing a session clears its ephemeral assignments, while project resources remain. Reloading and restarting only the AgentPier web service preserve compatible session bindings and explicit assignments.

## Existing configurations and upgrades

The application service migrates legacy keys and hosts into one private SSH catalog. Host IDs, reusable keys, identity files and explicit session grants are preserved; legacy records remain global and are not automatically shared with a project. Older per-host identities are deduplicated by canonical public identity when converted to reusable keys.

The first unified-catalog migration invalidates persisted SSH capabilities. Existing coding sessions require **Reload & resume**. Ordinary subsequent service restarts preserve compatible capabilities. Migration records its cutover phase so an interrupted startup can recover, publishes the new catalog atomically, and archives the old active `keys.json` and `accesses.json` files as `.legacy` files. It does not read personal `~/.ssh/config` or scan unrelated keys.

Stop the old service before upgrading; concurrent old and new catalog writers are unsupported. Installations with a unified SSH catalog cannot downgrade to releases that do not support it. The earlier reusable-key catalog's version 1.8 minimum is insufficient for this format.

## Agents

Agents use SSH accesses through AgentPier, never through the session MCP server. Grant
hosts per agent in the agent's settings under **Access › SSH/SFTP**, or from the access's
[Used by](#used-by) list, and choose a mode:
**With approval** or **Trusted** (see [agents](agents.md#access)). **Trusted** also
runs in the agent's routines and hook runs; grants that were set to the former third
mode **Trusted incl. routines** became **Trusted**, and existing **Trusted** grants
now allow routines and hooks too. With shell access, an agent also reaches its
**Trusted** hosts with [plain ssh](#plain-ssh-from-agents). Any host can be granted, global or project-owned; the
project badge only says where the key lives. Temporary team members never hold SSH
accesses of their own. A lead can grant them SSH on its own accesses only while
its **Team › Team members may use shell and SSH** is on, for teams proposed while it
is on; a later SSH grant waits for the owner's approval (see [agents](agents.md)).

SFTP hosts are granted the same way and show **SFTP** in the picker; the tool lists,
downloads, uploads and syncs on them with approvals as described in
[SFTP access](sftp-access.md#agent-actions-and-approvals). On SSH hosts, the agent's
`agentpier_ssh` tool can list its granted hosts and run up to three commands at a
time (AGENTPIER-276; a fourth answers `SSH_BUSY` until one ends); it cannot create, import, scan, test or download keys or hosts, only
[propose a new access](#proposals-from-agents) for you to confirm. AgentPier runs
the command with the same pinned connection as sessions (`-F /dev/null`, only the
pinned host key, no agent forwarding), with at most 16 KiB of command, 120 seconds and
64 KiB of output. On a host in [interactive shell](#interactive-shell-network-devices) mode each line
of the command is typed into the device console and the result has no exit code. Removing a host here first revokes it from every agent and cancels
its open approvals. Editing a host's address, port, user, key or pin stops running
commands on it, and its open approvals can no longer run: allowing one marks it
**Access changed**. The activity log records `ssh.executed` and `ssh.denied` with a
SHA-256 digest and length of the command, never its text or output.

A coding session's `sftp_*` tools run inside its SSH MCP server, which cannot write the
activity log. After each transfer or remote write the server reports the outcome to
AgentPier, which checks the session and its grant and records `sftp.completed` or
`sftp.failed` (`sftp.denied` for a host the session was never granted). These rows carry
`reported: "session"`: the operation, counts, bytes, paths and code are what the
session reported; AgentPier never records passwords, keys or file contents.

Every finished run leaves a note in the chat it ran from, in **With approval** mode as
well as in the trusted modes; a denied, expired or cancelled request leaves none. The
note is an activity row with the host, the shortened command and its outcome; opened,
it shows the whole command with a copy button, the exit code and the duration. Runs
that follow one another share one group row ("SSH activity · 13 calls · proxmox-2")
that names failed runs while it is shut. Trusted
runs therefore keep up to 8 KiB of their command with the action, the newest 500 per
agent (runs from before this change kept only an 80-character preview); the output is
never stored. Recognisable secrets (password, token and key flags, `Authorization`
and API key headers, `user:password@` URLs, variables such as `DB_PASSWORD=`, JWTs and
well-known key prefixes) are stored as `•••`, best effort: a trusted run's at once, an
approval's once it has run or was declined, expired or cancelled, since the owner
decides on the exact text. The row then says **Secrets hidden**. The approval
message for the paired Telegram chat is rewritten the same way in AgentPier; a message
Telegram already delivered keeps the text it was sent with. Commands stored before
this redaction existed are redacted once at the first start after the update, also in
the database files; backups taken before keep them (see docs/backups.md).

Downgrading to a release without agent SSH keeps the stored SSH rows but no longer
understands them. Such a release shows a finished run's note as a generic coding-run
note without project or pipeline, and a waiting SSH request as a generic memory-proposal card
without the command. Allowing that card cannot run the command: the older release
checks it as a project action, finds no project grant and marks it failed. Commands
that were running when the service stopped are marked as unknown on its next start.
The grants themselves stay stored and take effect again after upgrading.

### Proposals from agents

An agent cannot add hosts or keys, but it can **propose** a new SSH access with its
`agentpier_ssh_access` tool (`agent-ssh-proposals.js`): a name, host, port, remote
user, purpose and optionally a project. Own agents and permanent team members have the
tool; temporary members, user agents and agents with a Telegram bot for other people
do not. Since you approve every proposal on its card, any run of your chat with the
agent may propose (AGENTPIER-276); forwarded content, members' content and a routine's
or hook's own run are refused (`FORBIDDEN`). Host, port and user pass the same checks
as **Add a server**, so nothing the agent writes can reach `ssh` or `ssh-keyscan` as an
option. There is no waiting or hourly limit of its own; the agent's loop guard stops a
runaway loop (`AGENT_LOOP_LIMIT`).

AgentPier reads the host key with `ssh-keyscan` (an unverified observation) and shows
you an **SSH access proposal** card in the agent's chat, in the Inbox **Agents** tab
and, with **Confirm access** and **Decline**, in the paired Telegram chat: the login
(`user@host:port`), the project, the purpose and the scanned fingerprint, with the
note to check the fingerprint through a channel you trust (the server's console, your
provider or an administrator). A host, port and user that already exist as an
access are refused (`SSH_PROPOSAL_EXISTS`); ask for a grant instead.

Nothing exists until you confirm. In the browser you can pick an existing key of the
proposal's project instead of a new managed key, and another mode than **With
approval**; Telegram confirms with a new managed key and **With approval**.
Confirming reads the host key again: when it changed, the proposal fails
(**Host key changed**) and the agent has to propose again; when the host cannot be
reached, the proposal stays open. Otherwise AgentPier registers the host pinned to
the key you checked, with **user verification** as the pin's provenance (as
`ssh_register_host` records it), creates the managed key when you did not pick one,
and grants the access to the agent in the chosen mode. The card, the Telegram result
and **Overview › Actions and coding tasks** then show the public key: install it for
the remote user in `~/.ssh/authorized_keys` yourself. AgentPier never installs keys and
never uses passwords. Declined and expired proposals (after 24 hours) leave no key,
host or grant behind; a grant that cannot be written removes the new host and key
again.

The agent hears the outcome once in the chat it proposed in, with the access's id,
mode and public key when it was created, and can check its proposals with action
`status`. The activity log records `ssh.proposed`, `ssh.accepted`, `ssh.denied`,
`ssh.expired` and `ssh.failed` with the agent and proposal ids, the access id and mode
or a code, never the purpose, the host key or a key; the host itself is recorded as
`ssh.created` and the grant as an `assistant.updated` with reason `proposal`.

## SSH key vault

Coding sessions and agents run as the same operating-system user as AgentPier. By default they can therefore read every managed private key with a plain file read (`<data>/ssh/identities/<keyId>/identity`) and send it anywhere, by mistake or because a prompt told them to. The optional key vault closes that one path: a small service under its own system user holds the keys and only signs with them. Sessions and agents keep working as before, through the same session and agent SSH agents; they can use a granted key but no longer read it. The vault holds the passwords of SFTP hosts as well and signs in to those hosts itself, so a password in the vault cannot be read either ([SFTP passwords in the vault](#sftp-passwords-in-the-vault)). Three kinds of API tokens that only the AgentPier server uses, Plane API keys of ticket connections, Telegram channel bot tokens and text-to-speech keys, go into the vault too, which sends the requests that carry them itself ([HTTP tokens in the vault](#http-tokens-in-the-vault)), and so do the tokens of GitHub connections, which sessions and agents use through a broker in AgentPier without being able to read them ([GitHub tokens in the vault](#github-tokens-in-the-vault)), and the API keys of model providers, which sessions and agents use through a model door in the same broker ([provider keys in the vault](#provider-keys-in-the-vault)).

### File mode and vault mode

- **File mode** is the default for every installation and the only mode for tests. Keys are files in the data directory, as described under [scope and storage](#scope-and-storage). Nothing is blocked; the **Keys** tab of **Connections › SSH/SFTP accesses** says above the key list that sessions and agents can read the key files, saved SFTP passwords and API tokens, with **Set up vault**.
- **Vault mode** belongs to one AgentPier instance, that is one data directory of one operating-system user. Whether an instance is enrolled is decided by the root-owned file `/etc/agentpier-vault/enrolled.json`, never by anything in the data directory, so editing AgentPier's own files cannot switch an enrolled instance back to key files. Another instance of the same user, a stage instance or a source checkout stays in file mode until it is enrolled itself. AgentPier ignores an enrollment file that is not owned by root or that others can write.

### Set up the vault

The vault needs administrator rights once at setup and for each vault update. It runs on macOS (launchd) and on Linux with systemd as the service manager; on a Linux system that was not started with systemd (for example WSL without systemd, or a container) setup refuses before it changes anything. A first installation run in a terminal asks once at its end whether to set up the vault now (`[y/N]`, default no) and on yes runs the same command as the dialog below; sudo asks for your password in the terminal. A no, a cancelled sudo or a failed setup leaves the installation complete, and the step stays available in the settings. Updates, installations over existing data, runs without a terminal, systems without `sudo` or the service manager, and data directories that are already enrolled are not asked; `AGENTPIER_NO_VAULT_PROMPT=1` turns the question off.

1. In **Connections › SSH/SFTP accesses**, open the **Keys** tab and choose **Set up vault** (also in the ⌘K search as **Set up SSH key vault**). The dialog shows the exact command for this installation, with its Node, its program folder, your user name and the data directory:

   ```sh
   sudo <node> <install>/scripts/vault.mjs install --user <name> --data-dir <data directory>
   ```

   In a source checkout, `npm run vault -- install --user "$USER" --data-dir .data` prints the same `sudo` command with full paths (any command except `status` does that when it runs without root); run what it prints. The data directory must exist and belong to the named user, and the user must not be root.

2. Run the command in a terminal on the computer AgentPier runs on. It creates the system user, copies the Node that runs the command and the vault's own code into a root-owned folder, enrolls the instance, writes and starts the service, and waits up to 15 seconds for the vault to answer. When the vault does not answer by then, the command says that the vault did not answer, names the vault's log and exits with an error; the instance stays enrolled. When the user can run `sudo` without a password, it warns: an agent could then become root and read the vault (see [limits](#limits-of-the-vault)). The install continues, and the SSH settings repeat the warning.

3. Restart AgentPier. At start it moves every key file into the vault: it imports the key, checks that the vault now lists exactly that key, and only then deletes the file (and older per-host copies of the same key). An interrupted move finishes at the next start; while the vault does not answer, the files stay. A key that cannot be moved (the file holds another key than the catalog says, or it cannot be read or parsed) keeps its file, is marked **Needs attention**, and cannot be used in vault mode; replace it with a new key. Then it moves the SFTP password files the same way ([below](#sftp-passwords-in-the-vault)), and, once every token store is open, the HTTP tokens ([below](#http-tokens-in-the-vault)), the GitHub connection tokens ([below](#github-tokens-in-the-vault)) and the provider keys ([below](#provider-keys-in-the-vault)).

Keys that existed before the vault are marked **Created before the vault**. They were readable as files until then and may still exist in backups, snapshots or Time Machine; replace them with new keys (create a key, select it on the hosts, delete the old one, as in [manage named keys](#manage-named-keys)). AgentPier has no tooling that rotates keys on remote hosts.

### What changes in vault mode

- **Generate** creates the Ed25519 key inside the vault; only the public key comes back. The vault runs `/usr/bin/ssh-keygen` for it.
- **Import** (settings and `ssh_import_key`) sends the key text to the vault. The source file is not AgentPier's and stays as it is. The vault accepts unencrypted Ed25519, RSA (up to 16384 bits) and ECDSA keys of at most 32 KiB of key text, and only a key whose private part signs for the public key the file states.
- **At most 1000 keys** per instance, and the vault's answer listing all keys must stay within 200 KiB: the vault refuses to generate or import a key that would break either limit. Ed25519 keys reach only the count (1000 of them list in about 58 KiB); the largest RSA keys (16384 bits) reach the size after 98 keys. An instance already beyond a limit still lists, signs with and removes its keys.
- **Download private key** is gone: the key card says the key cannot be downloaded from the vault and that an administrator can export the keys back to files (with the command under **Export keys, passwords and API tokens back to files** when the page has that command). The vault notice above the key list has **Export keys, passwords and API tokens back to files** with this installation's exact export command and a copy button. The session start hint no longer mentions a download.
- **Signing.** The session and agent SSH agents, **Test connection**, agents' `agentpier_ssh`, the manual helper and SFTP key sign-in all sign through the vault. Host policy is unchanged: it stays in AgentPier, and the vault itself knows no hosts or sessions. AgentPier's own `ssh` names the key by its public file `ssh/identities/<keyId>/identity.pub`; a file that is missing, empty (for example after a power cut) or names another key is written again from the key list before the connection.
- **Vault down.** SSH and SFTP with keys fail with "The key vault is not running. Start the service dev.agentpier.vault." AgentPier never falls back to key files. Start the service with `sudo systemctl start dev.agentpier.vault.service` on Linux, or `sudo launchctl kickstart -k system/dev.agentpier.vault` on macOS (`sudo launchctl bootstrap system /Library/LaunchDaemons/dev.agentpier.vault.plist` when it is not loaded).

In vault mode a line above the key list says that your SSH keys and SFTP passwords are in the key vault and that sessions and agents can use them but cannot read them. It names the SFTP passwords only while the vault serves the SFTP relay (the status field `passwordsInVault`); for a vault that needs an update, or one without a usable relay, the line names only the SSH keys. While the vault holds API tokens, a second line counts them ("2 API tokens (GitHub, Plane, Telegram bots, speech, provider keys) are in the key vault. AgentPier can use them but cannot read them."; a GitHub connection counts once, whatever number of records it has). It warns, each only when it applies:

- the service does not answer: SSH with keys, SFTP with passwords and API tokens from the vault fail until it runs again, and AgentPier does not fall back to files;
- the installed vault is older than this AgentPier needs, so some SFTP passwords and API tokens stay in files that sessions and agents can read until it is updated, with the setup command to run again and the advice to restart AgentPier afterwards ("Run the setup command again, then restart AgentPier:");
- your user can run `sudo` without a password, so the vault does not protect the keys and passwords as intended on this computer;
- keys could not be moved and are still files (**Needs attention**);
- SFTP passwords are not in the key vault although they should be: passwords that could not be moved and are still files, and passwords that the start found neither as a file nor in the vault. Such accesses are marked **Needs attention** in place of their last test in the access list and the full view, and as a badge in the detail pane. The warning names the remedies in order: restart AgentPier, which moves a password that is still a file; if the access stays marked, enter the password again in the SFTP access to put it into the vault (its form says "This password is not in the key vault. If it is still a file, restarting AgentPier moves it there; otherwise enter it again."). The warning is hidden while the vault does not answer, because entering a password needs the vault; the unreachable warning shows instead. Accesses marked **Needs attention** or **Password missing** count under **With problems**.
- API tokens are no longer in the key vault: a ticket connection, Telegram channel, voice key, GitHub connection, provider connection or account names a token the vault does not hold (for example after a restore onto another vault). Enter it again where it is used. Hidden while the vault does not answer, like the password warning.
- API tokens are still readable files, with the reason: the vault is too old (only when the update warning above does not already say so), the vault serves no forwarder, AgentPier runs with a proxy or its own certificate authority, some tokens are outside the vault's limits, Telegram bot tokens wait for a pending agent update to be recovered, or else the advice to restart AgentPier.
- AgentPier runs with a proxy or its own certificate authority while every API token is in the vault: tokens in the vault may fail until the setting is removed or the vault is exported.

A password SFTP access restored without its password is marked **Password missing** the same way, in any mode; its form asks for the password.

The notice follows the `ssh.vault` live topic. Its token counts are taken at start, at once when the tokens the vault holds change, and otherwise at most every 15 seconds when the page reads the status. Whether the vault answers is seen when AgentPier signs, generates, imports, lists or removes keys, when it checks the vault before **Test connection**, an agent's SSH command or an SFTP sign-in, and when the page reads the status (at most every 5 seconds). The signatures of AgentPier's own `ssh` commands and of SFTP transfers, and the SFTP tools and the manual helper inside sessions, talk to the vault socket directly and do not report, so after the vault stops the warning can appear only with the next of the events above.

### SFTP passwords in the vault

In vault mode the vault also keeps the passwords of SFTP hosts and uses them itself: once a password is in the vault, no process of your user can read it, from files or from the vault (passwords that could not be moved, and passwords not yet moved or saved while the vault serves no relay, stay files; passwords already in the vault then fail until the relay is back; see below). The design and its limits are recorded in [ADR 0010](adr/0010-sftp-passwords-in-the-vault.md).

- **Move at start.** After the keys, AgentPier moves every SFTP password file into the vault at start. It hands the password to the vault under a new revision bound to the host's address, port, user and pinned host key, checks that the vault lists exactly that, saves the host with the new revision, and only then deletes the file. An interrupted move finishes at the next start. A password that cannot be moved (the file cannot be read, or the vault refuses it) stays a file, is counted in the vault notice and marks its access **Needs attention**; entering the password again in the SFTP access puts it into the vault. Because each moved password gets a new revision once, the host's last test result shows as untested afterwards, and an SFTP job of a session that kept running across the restart is refused once.
- **The relay.** The vault serves a second socket per instance, `/var/run/agentpier-vault/<uid>-<instanceId>.relay.sock`, which speaks SSH and offers SFTP only. A client signs in there without a password, with the host's id and password revision as the user name; on the SFTP request the vault reads that record again, connects to the SFTP server with the stored password, accepts only the pinned host key, and passes the SFTP session through. The `sftp_*` tools of sessions, agents' SFTP and **Test connection** use it, and the allowed remote folder is enforced by the tools as before.
- **Plain `sftp` and `scp` from sessions.** A password SFTP host without an allowed remote folder gets an alias in Codex, Claude Code and OpenCode sessions once its password is in the vault, like a key host; the session's `ssh_config` block reaches the relay through a small helper (`ProxyCommand`) and logs at `LogLevel ERROR`, so OpenSSH 10.1 and newer do not warn about the local connection. `ssh_list_hosts` reports such hosts with `use.via` `sftp`. `scp` works only over the SFTP protocol: that is its default from OpenSSH 9.0; with OpenSSH 8.7 to 8.9 use `scp -s`, and an older `scp` cannot reach the alias (use `sftp`). Legacy `scp -O`, `ssh` to the alias, commands, `rsync` and tunnels are refused; the relay answers legacy `scp`, `ssh` to the alias with a command, and `rsync` with "agentpier-vault: This access carries SFTP only: use sftp, or scp -s with OpenSSH before 9.0. Remote commands, shells and rsync are not available.". A failed connection to the server shows as one line such as `agentpier-vault: SFTP_AUTH_FAILED: The SFTP server refused the user name or password.`
- **Changing a host.** The vault binds a password to the host's address, port, user and host key and never hands it back. Changing any of them on a host whose password is in the vault therefore needs the password again: the form says so under the password field and makes the field required, and the API refuses the change without it (`SSH_PASSWORD_REBIND_REQUIRED`: "The password is kept in the key vault. Enter it again to change the host, port, username or host key."). Changing only the name, project or allowed folder does not.
- **Deleting a host or changing a password** removes the old records from the vault after the change is saved; running sessions get the new login first. When the vault does not answer, the removal is kept in the catalog and retried at the next start.
- **Vault down.** SFTP with a password in the vault fails with "The key vault is not running. Start the service dev.agentpier.vault."; AgentPier never falls back to a password file. A host whose password the vault does not hold fails with "The SFTP password is not in the key vault. Enter the password again in the SSH settings." A host whose password the vault holds while the vault serves no relay fails with "The key vault serves no SFTP relay, so it cannot sign in with this password. The vault's log names the cause."; entering the password again would only save it as a readable file.
- **Older vault.** A vault installed before SFTP passwords moved into it keeps signing, and the SSH settings say that it is older than AgentPier needs. Until you run the install command again and restart AgentPier, passwords stay files, and new passwords are saved as files. The move runs only at start: after the install command, and until AgentPier restarts, the notice counts every password file as not in the key vault and their hosts are marked **Needs attention**; the restart moves them and clears the marks.
- **Downgrading AgentPier.** A release before SFTP passwords moved into the vault reads them only from files. Downgrading after the move leaves every password host the vault holds without a usable password ("The saved SFTP password is unavailable.") until you export the vault first (`export` writes them back as files) or enter the passwords again. Keys keep working.
- **Backups.** A credential backup taken in vault mode keeps a password host without its password; a restore onto another computer or another vault instance leaves it marked "Password missing" until you enter the password ([backups](backups.md#sftp-hosts-in-backups)).

### HTTP tokens in the vault

In vault mode the vault also keeps three kinds of API tokens that only the AgentPier server uses, and sends the requests that carry them itself: the API keys of Plane ticket connections, the bot tokens of AgentPier's Telegram channels, and the OpenAI and ElevenLabs keys of talk mode's voice. Once a token is in the vault, no process of your user can read it from a file, a database or the vault. The server still sees every request and answer, only not the token. GitHub connection tokens and provider keys are covered below ([GitHub tokens](#github-tokens-in-the-vault), [provider keys](#provider-keys-in-the-vault)). Other tokens (the CLI vendors' own keys on accounts, MCP headers, the secrets store, Telegram bots OpenClaw runs for other people, Hermes agents' other keys, Deepgram, the Brave key and the Perplexity copy of web search) are not covered. The design and its limits are recorded in [ADR 0011](adr/0011-http-tokens-in-the-vault.md).

- **The forwarder.** The vault serves a third socket per instance, `/var/run/agentpier-vault/<uid>-<instanceId>.http.sock`, which speaks HTTP. Each token is a record bound to the origin it may be sent to (scheme, host and port) and to the place it goes: the `x-api-key` header for Plane, the path after `bot` at `https://api.telegram.org` for Telegram, `authorization: Bearer …` for OpenAI and `xi-api-key` for ElevenLabs. A request names the record; the vault builds the destination from the record alone, inserts the token, connects itself and passes the answer back. It forwards only GET, HEAD, POST, PUT, PATCH and DELETE (TRACE, which makes a server echo the request with the token, and every other method are refused), never follows a redirect, and replaces an answer whose headers carry the token by an error. The tokens are managed on the same socket. Sessions are never granted it, but that does not keep a sandboxed session from connecting to it (see the limits below).
- **Move at start.** Once every token store is open, AgentPier hands each token that is still plaintext to the vault under a new reference, checks that the vault lists it with the right destination, and only then replaces the token in its store by that reference (in the secret file of a Plane connection, or in a table of its own in `channels.sqlite` and `speech/connections.sqlite`, whose files are then compacted so no copy remains). An interrupted move finishes at the next start. Tokens of a switched-off agent feature move as well. Telegram bot tokens do not move while an agent runtime update still needs recovery (with agents switched off AgentPier reads the update state from disk, and a state file it cannot read or that holds no update record counts as pending); the vault notice says so. The move of a Telegram token destroys the agent runtime's backup keys, as rotating a bot token does: earlier runtime-update snapshots lose their credential rollback, and earlier host backups their sealed agent credentials ([backups](backups.md#tokens-in-the-key-vault)). After the move, AgentPier removes records of the vault that no store names, but only for a store it could read.
- **Saving and replacing.** A new or changed token goes into the vault before the connection, channel or voice is saved; the old record is removed afterwards. Changing the API URL of a Plane connection to another host needs the key again, as before.
- **Vault down.** A Plane connection, Telegram channel or voice whose token is in the vault fails until the vault runs again; AgentPier never falls back to a file. A token whose reference the vault does not hold reads as missing, and its form asks for it.
- **Tokens that stay files.** A token stays plaintext, and new tokens are saved as plaintext, while the vault is older than this AgentPier needs, while it serves no forwarder, while AgentPier runs with a proxy (`HTTPS_PROXY` or `HTTP_PROXY`, in either case) or its own certificate authority (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`), which the vault does not use, or when the token is outside the vault's limits (a Plane or voice key must be 1 to 16384 printable ASCII characters without leading or trailing spaces). The vault notice counts them and names the reason. Tokens already in the vault stay there under a proxy or own CA, and may fail until the setting is removed or the vault is exported.
- **Older vault.** After an AgentPier update that needs the forwarder, the SSH settings say the vault is older than AgentPier needs. Run the install command again and restart AgentPier; until then the tokens stay files.
- **Downgrading AgentPier.** A release before this change reads these tokens only as plaintext, and a moved connection, channel or voice has no token there. Before you downgrade, export the vault, start this release once (it is then in file mode and takes the exported tokens back into their stores), and only then install the older release.

### GitHub tokens in the vault

In vault mode the vault also keeps the tokens of **Connections › GitHub connections**. Sessions, agents and the AgentPier server keep using them with `git`, `gh` and the agents' GitHub MCP server, but no process of your user can read a token once it is in the vault: a broker in the AgentPier server stands between these tools and GitHub, and the vault's forwarder adds the token to each request. What sessions and agents see is described in [GitHub tokens in the key vault](github-agents.md#github-tokens-in-the-key-vault); the design and its limits are recorded in [ADR 0012](adr/0012-github-tokens-in-the-vault.md).

- **Records.** A connection's token is kept as one record per origin it needs (for `github.com`: `github.com`, `api.github.com`, `gist.github.com` and `uploads.github.com`), each sending the token as `authorization: Basic …`. The connection's secret file `repository-secrets/<id>.json` then holds only the references. The vault notice counts a connection once.
- **Move at start.** After the other tokens, AgentPier moves each GitHub token that is still a file: it stores the records, checks that the vault lists them, and runs the token check through the vault before it replaces the token by the references. Afterwards it writes the GitHub folders of all sessions and agents again and compiles the agents' GitHub access again (for a switched-off agent feature at its next start), so that no copy it wrote itself keeps the token.
- **Tokens that stay files.** A token stays a file, and **Connections › GitHub connections** says why under the connection, when the vault cannot verify the host's certificate ("Token is a readable file: the key vault cannot verify this host's certificate.") or cannot reach the host ("Token is a readable file: the key vault cannot reach this host."), for example because only AgentPier or git knows a proxy or a private certificate authority for it; such a connection is tried again at every start. A connection whose host is not a full host name on port 443 (a host with a port of its own, an IP address, a single-label name, a trailing dot or `localhost`) stays a file, because the broker serves only full host names on port 443 ("Token is a readable file: the key vault's GitHub access serves only a full host name on port 443."); it works as in file mode, and the vault notice does not count it or ask for a restart. It also stays a file for the reasons of [HTTP tokens](#http-tokens-in-the-vault): the installed vault is too old ("Token is a readable file: the installed key vault is too old and must be set up again."), the vault serves no forwarder ("Token is a readable file: the key vault has no HTTPS connection for it."), AgentPier runs with a proxy or its own certificate authority ("Token is a readable file: AgentPier runs with a proxy or its own certificate authority, which the key vault does not support yet.") or the token is outside the vault's limits ("Token is a readable file: the value is too short or too long, or contains characters the key vault does not accept."; a GitHub token shorter than 4 characters counts as outside them as well). A connection whose token is in the vault shows "Token in the key vault."
- **Records the vault no longer holds.** After a restore onto another vault, or when a record was removed, the connection shows "Token is no longer in the key vault. Edit the connection and enter the token again." and the vault notice counts it among the tokens to enter again. Edit the connection and enter the token again.
- **Saving a token.** A new or changed token goes into the vault when it is saved. Changing a connection's host needs the token again. While the vault does not answer, saving a token fails.
- **Vault down.** git and `gh` get the answer "The key vault is not reachable." (502) for hosts whose token is in the vault; AgentPier does not fall back to a file.
- **Broker not running.** When the broker cannot start with AgentPier, it is tried again after 5 seconds, 30 seconds, 2 minutes and 10 minutes, then at the next AgentPier start. Until it runs, cloning a project with a connection in the vault fails with "The key vault's GitHub access is not available right now. Please try again later.", and sessions start without their connections in the vault; reload such sessions once the broker runs. Agents get their GitHub access again when it starts.
- **Running sessions.** A session started before its connection moved into the vault has no GitHub access until you reload it ([Reload & resume](session-reload.md)); the same holds whenever a connection changes between file and vault while a session runs. A new token for a connection that stays in the vault reaches running sessions at once. Sessions keep working across an AgentPier restart, unless the broker's port is taken by then; the log then says that running sessions need a reload.
- **Older vault.** GitHub tokens need vault protocol 4. A vault of protocol 3 keeps serving the other API tokens, while GitHub tokens stay files and the SSH settings say the vault is older than AgentPier needs. Run the install command again and restart AgentPier.
- **Earlier copies.** The token was readable before the move and may persist in earlier backups, update snapshots, the agent runtimes' own recovery copies (`assistants/state/openclaw.json.bak` to `.bak.4` and `.last-good`, a Hermes agent's `assistants/hermes/state/<id>/backups/`), the compiled agent configuration of a runtime that is switched off until its next start, and shell history. AgentPier does not rewrite those. Renew the token on GitHub after the move if that matters.
- **Downgrading AgentPier.** A release before this change reads a GitHub connection's secret file only as a token and sees no token in a moved one. Export the vault, start this release once (in file mode it takes the tokens back), then install the older release. Sessions that ran before the export still send git through the broker; reload them after the start in file mode.

### Provider keys in the vault

In vault mode the vault also keeps the API keys of provider connections (**Connections › Model access**: OpenRouter, Z.ai, Z.ai Coding Plan and custom endpoints) and the OpenRouter or Z.ai key of a managed account with a provider. Sessions, adapter routes, the Craft builder and agents keep calling their providers, but none of them holds the key: they call a model door on the GitHub broker's loopback port with an access token of their own, and the vault's forwarder adds the key to each request. Accounts whose key is the CLI vendor's own (Anthropic on Claude Code, OpenAI on Codex and OpenCode), Codex's `auth.json` and CLI logins are not covered. What users see is described in [provider keys in the key vault](providers.md#provider-keys-in-the-key-vault); the design and its limits are recorded in [ADR 0013](adr/0013-model-keys-in-the-vault.md).

- **Records.** A key is kept as one record per origin it is sent to (one for OpenRouter and Z.ai; one per base URL of a custom endpoint), placed as `authorization: Bearer …` or as the endpoint's own auth header. The secret file (`provider-connection-secrets/<id>.json`, or `profiles/<id>/secret.json` for an account) then holds only the references. The vault notice counts a connection or account once.
- **Move at start.** After the GitHub tokens, AgentPier deletes leftover session launch files and moves each provider key that is still a file: it stores the records, checks that the vault lists them and reaches the provider with one request for its model list (any answer counts), then replaces the key by the references. When a key moved, the agents compile their model access again. Sessions started before the move keep the key in their environment until they are reloaded; renew the key at the provider if that matters.
- **Keys that stay files.** A key stays a file, and the connection or account says why ("Key is a readable file: <reason>."), when its endpoint uses plain HTTP, loopback included ("the endpoint uses plain HTTP, which the key vault does not send keys over"; not counted by the vault notice and not tried again), when it is shorter than 8 characters or otherwise outside the vault's limits, when the vault cannot verify the host's certificate or reach the host (tried again at every start), and for the reasons of [HTTP tokens](#http-tokens-in-the-vault) (the vault is too old, serves no forwarder, or AgentPier runs with a proxy or its own certificate authority).
- **Saving a key.** A new or changed key goes into the vault when it is saved. A key in the vault must be entered again when a base URL's origin or the auth header changes or a base URL is added or removed. While the vault does not answer, saving a key fails.
- **Vault down.** Model calls get "The key vault is not reachable." (502); AgentPier does not fall back to a file. While the broker does not run, a session launch or a Craft build that needs a moved key fails with "AgentPier's model access is not available; restart AgentPier.", and an agent whose model uses such a key is blocked ("This model connection is not available for agents.") until the broker runs; a broker that starts on a later try has the agents compile again by themselves.
- **Perplexity web search.** OpenClaw's Perplexity plugin refuses loopback addresses, so it cannot use the model door. With its OpenRouter connection's key in the vault, the web search settings ask for the key once more and keep that copy for web search only ([search provider](assistant-gateway.md#search-provider)).
- **Older vault.** Provider keys need vault protocol 5. A vault of protocol 3 or 4 keeps serving the other tokens, while provider keys stay files and the SSH settings say the vault is older than AgentPier needs. Run the install command again and restart AgentPier.
- **Downgrading AgentPier.** A release before this change reads a moved key as "no key". Export the vault, start this release once (in file mode it takes the keys back), then install the older release. Running sessions keep door URLs that no longer work; reload them after the start in file mode.

### Status, update, export and removal

All commands are the same `scripts/vault.mjs` as in the setup command (`npm run vault -- <command>` in a source checkout). Every command except `status` needs root.

```sh
<node> <install>/scripts/vault.mjs status            # without sudo: your own instances
<node> <install>/scripts/vault.mjs status --json
```

`status` shows the service file, whether the enrollment file is present and trusted, and for each enrolled instance its user id, data directory, instance id, socket and whether the vault answers (with its protocol version). For an instance it could ask, it adds the SFTP relay and how many passwords the vault holds, as `relay <socket> (3 stored passwords)`, `relay: none (0 stored passwords)` when the vault serves no relay for the instance, or `relay: none (SFTP passwords stay in files)` for a vault older than protocol version 2. A second line names the HTTP forwarder and how many tokens the vault holds, as `forwarder <socket> (2 stored tokens)`, `forwarder: none (0 stored tokens)` when the vault serves no forwarder for the instance, or `forwarder: none (HTTP tokens stay in files)` for a vault older than protocol version 3. It shows counts only, never a host, user, access id, token reference or destination. Without root it asks the vault only for the calling user's instances.

- **Update.** Run the install command again (the one **Set up vault** shows). It keeps the instance, its keys, its SFTP passwords and its tokens, replaces the vault's code and Node with the current ones, refreshes the `sudo` check and restarts the service. AgentPier updates do not need it unless the SSH settings say the vault is older than AgentPier needs. After an update that adds SFTP passwords (protocol 2), HTTP tokens (protocol 3), GitHub tokens (protocol 4) or provider keys (protocol 5) to the vault, restart AgentPier so that it moves the password files, tokens and keys; until then the SSH settings mark them as not in the key vault, or count the tokens as readable files. After the restart, reload the sessions that were started before it, so that they use the GitHub tokens and provider keys through the vault.
- **Export.** `sudo <node> <install>/scripts/vault.mjs export --data-dir <data directory>` (the exact command is under **Export keys, passwords and API tokens back to files** in the vault notice) is the only way key material leaves the vault. It refuses, before it stops or reads anything, when the data directory, or a link on the way to it, belongs to someone other than root or the enrolled user (the data directory itself must belong to the enrolled user); if the data directory's owner changed after enrollment (for example the user's uid changed), give it back to the enrolled uid first (`status` shows the uid). It stops the vault for a few seconds (other enrolled instances cannot use their keys, SFTP passwords and API tokens meanwhile), writes each key back as `ssh/identities/<keyId>/identity` in the data directory, owned by the instance's user with mode 0600, removes the instance from the enrollment, deletes its keys from the vault and starts the vault again. An `identity` file that is already there and holds the same key is left; one that holds something else is renamed to `identity.before-export-<time>` beside it, and the export names it. Then restart AgentPier: until then it still uses the vault, which no longer serves this instance, so SSH and SFTP with keys fail. After the restart it is in file mode again, and sessions can read the key files again. A vault key that no catalog row names is written to `ssh/vault-export-orphans/<hash>.key`. If writing a key fails, the export stops; keys written so far stay, and the vault and the enrollment are unchanged.
  The export writes the SFTP passwords back the same way: the current password of each host to `ssh/passwords/<accessId>/<revision>`, owned by the instance's user with mode 0600 in 0700 folders, and prints `Exported <n> password(s).` with one line per file (paths and ids, never a password). A different file already there is moved to `ssh/vault-export-orphans/passwords/` first. Records of hosts the catalog does not know, older revisions of a host whose current password is missing, and passwords AgentPier cannot read from a file (over 1024 bytes, or with a line break) are written as plaintext JSON to `ssh/vault-export-orphans/passwords/`; delete them once they are not needed. For a host whose current password went there because AgentPier cannot read it from a file, the export asks for a password AgentPier can use instead of reporting it missing. Older revisions of a host whose current password was exported or is already a file, and records of hosts that no longer sign in with a password, are dropped. A host whose current password is neither in the vault nor a file is named with "password missing: …"; enter its password again in AgentPier.
  The HTTP tokens go to `vault-export/http-tokens/<ref>.json` in the data directory (owned by the instance's user, 0600, folders 0700), one file per token with its kind, destination and token (a GitHub connection or a provider key with several records writes one file per record, each with the token); a different file already there is renamed to `<ref>.json.before-export-<time>` beside it. The export prints `Exported <n> HTTP token(s).` with one line per file (kind, reference and path, never a token). At the restart after the export, AgentPier, now in file mode, writes each token back to the connection, account, channel or voice whose reference it names, deletes the file and removes the folders once empty. A token saved there as plaintext in the meantime wins over the exported copy. Files it cannot take in (a reference no store names, for example a record whose database was deleted by hand, a renamed `.before-export-` file, or a file with other owner or permissions) stay, and AgentPier logs each by name at every start. They hold the token in plaintext: delete them by hand once they are not needed.
- **Remove.** `sudo <node> <install>/scripts/vault.mjs remove` takes the vault off the machine: the service, its code, the run folder, the state folder with the audit log, the enrollment, the service log and the system user. It refuses while any instance is enrolled (it lists the export command for each) or while key files, SFTP password records or HTTP token records remain in the state folder ("The vault's state directory still holds keys, SFTP passwords or HTTP tokens; nothing was removed:").

### Names and paths

|                                 | macOS                                                                                  | Linux                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Service                         | LaunchDaemon `dev.agentpier.vault`, `/Library/LaunchDaemons/dev.agentpier.vault.plist` | systemd system unit `dev.agentpier.vault.service`, `/etc/systemd/system/dev.agentpier.vault.service` |
| System user and group           | `_agentpier-vault`                                                                     | `agentpier-vault`                                                                                    |
| Code and Node (root-owned)      | `/Library/PrivilegedHelperTools/dev.agentpier.vault/`                                  | `/usr/local/libexec/agentpier-vault/`                                                                |
| Keys and audit log (vault user) | `/var/db/agentpier-vault/`                                                             | `/var/lib/agentpier-vault/`                                                                          |
| Service log                     | `/var/log/dev.agentpier.vault.log`                                                     | `journalctl -u dev.agentpier.vault.service`                                                          |
| Enrollment (root-owned, 0644)   | `/etc/agentpier-vault/enrolled.json`                                                   | the same                                                                                             |
| Sockets                         | `/var/run/agentpier-vault/<uid>-<instanceId>.sock`                                     | the same                                                                                             |
| SFTP relay sockets              | `/var/run/agentpier-vault/<uid>-<instanceId>.relay.sock`                               | the same                                                                                             |
| HTTP forwarder sockets          | `/var/run/agentpier-vault/<uid>-<instanceId>.http.sock`                                | the same                                                                                             |

Each enrolled instance has its own socket, its own SFTP relay socket and its own HTTP forwarder socket, all owned by its user with mode 0600 in a root-owned folder, so only that user can connect. An instance whose relay socket path would be longer than 103 bytes (the limit macOS and Linux share), or is taken, or whose relay cannot be served (its host key or password folder fails), gets no relay: the vault's log says why, `status` shows `relay: none`, the vault notice shows nothing, its SFTP password files stay files, and a host whose password the vault already holds fails with the no-relay message above. Its relay socket file may then stay in the run folder (the vault has already given up root and cannot remove it) and refuses connections until the next start binds it again. The relay's host key is kept across restarts, so the sessions' pinned copy stays valid: it is made only when the file is missing and replaced (with a log line) only when it cannot be parsed; a key file that cannot be read leaves the instance without a relay until the cause is fixed, and is never replaced. The service starts as root, creates the sockets, then switches to the vault user before it serves anything; it refuses to start when its code, its Node or a folder above them can be written by anyone but root. Keys are stored per user and instance as unencrypted files below the state folder, in folders only the vault user can open; SFTP passwords likewise, as `passwords/<accessId>/<revision>.json` together with the address, port, user and host key they may be used with, and the relay's own host key as `relay/host_ed25519`; HTTP tokens as `tokens/<ref>.json` together with the destination and the place in the request they may be used with. The vault opens outbound connections to SFTP servers, only to the address and port stored with a password, and HTTPS connections, only to the destination stored with a token. An instance whose forwarder socket path would be longer than 103 bytes, or is taken, or cannot be bound, or whose token folder cannot be used, gets no forwarder: the vault's log says why, `status` shows `forwarder: none`, and its tokens stay files (the vault notice names the reason). The vault reads the enrollment once at start; install and export restart it.

### Audit log

The vault writes one line per signature and per key it generates, imports or removes to `audit.log` in its state folder (`/var/db/agentpier-vault/audit.log` on macOS, `/var/lib/agentpier-vault/audit.log` on Linux):

```json
{
  "time": "2026-12-03T14:20:38.000Z",
  "action": "sign",
  "uid": 501,
  "instanceId": "…",
  "fingerprint": "SHA256:…"
}
```

It names the time, the action (`sign`, `generate`, `import` or `remove`), the user id the instance's socket belongs to, the instance and the key's SHA-256 fingerprint, and never key material or what was signed. SFTP passwords add three actions with the host's access id instead of a fingerprint: `password-put` (with the revision and `outcome` `stored` or `refused`), `password-remove` (with the number of records removed) and `relay`, one line per sign-in to the relay: `refused` for a login that names no stored password, otherwise one line per connection with the revision and an `outcome` (`ok`, `unreachable`, `host-key`, `auth`, `timeout`, `failed`, `aborted` or `exec-refused`). A connection that never signs in, or tries another sign-in method, is not logged. No line names the SFTP server or holds a password. HTTP tokens add `token-put` (the token's reference, the destination's host name and `outcome` `stored` or `refused`) and `token-remove` (reference and host name); requests sent with a token are not logged, and no line holds a token. Every local user can read it; only the vault user can write it. Listing keys is not logged. AgentPier does not show the log and does not rotate it.

### Backups and moving an installation

SSH keys are not part of AgentPier backups in either mode, and in vault mode neither are the SFTP passwords, HTTP tokens and provider keys the vault holds ([backups](backups.md#sftp-hosts-in-backups), [tokens in the key vault](backups.md#tokens-in-the-key-vault)). In vault mode the keys are not in the data directory at all, and the vault knows an instance by the path of its data directory: a data directory that is moved, or copied or restored into another folder, starts in file mode without key files, so its keys cannot be used. Before you move an installation to another folder or another computer, export its keys, passwords and tokens (`export --data-dir <current data directory>`), start AgentPier once so that it takes the tokens back in, move it, and set up the vault again for the new data directory if you want it there. Keep an independent, secure copy of keys you cannot replace; the vault offers no download.

### Limits of the vault

The vault narrows one thing: reading a managed SSH private key, an SFTP password, one of the [HTTP tokens it holds](#http-tokens-in-the-vault), a [GitHub token](#github-tokens-in-the-vault) or a [provider key](#provider-keys-in-the-vault) by a process that runs as your user. It does not make sessions or agents trustworthy.

- A session or agent can still **use** a key it is granted, as designed.
- Any process of your user can ask the vault to sign directly, because it has the same user id as AgentPier. The vault is a standard SSH agent, so this takes one option (`ssh -o IdentityAgent=/var/run/agentpier-vault/<uid>-<instanceId>.sock …`) and bypasses AgentPier's host policy and grants. The process never obtains the key, the misuse ends when it ends, and every signature is in the audit log. The same process can also add keys to the vault or delete keys from it; that is in the audit log as well.
- With [your own SSH agent](#your-own-ssh-agent-in-sessions) on, sessions can use every key that agent holds, for any host.
- A sandboxed session with the SSH tools is granted the vault socket and read access to the enrollment folder, because its SFTP tools with key sign-in and the manual helper connect to the vault from inside the session, and the relay socket for SFTP with a password. Such a session can use, not read, every vault key of the instance, for any host, and every SFTP password in the vault. On macOS a sandboxed session without the SSH tools, on a profile with network access, can connect to the vault socket and the relay socket too ([sandbox limitation 7](sandbox.md#known-limitations)).
- Any process of your user can connect to the relay socket and use every SFTP password in the vault, past the session's assignments and past a host's allowed remote folder (the user name it needs is in the catalog). It never obtains the password, and every sign-in to the relay is in the audit log.
- Any process of your user can connect to the forwarder socket and use every HTTP token in the vault towards its destination, with any GET, HEAD, POST, PUT, PATCH or DELETE request; for an API token that is close to full power over that service. It never obtains the token. Single requests are not in the audit log; adding and removing tokens on that socket is. A destination that echoes a request in its response body would reveal the token to that process. No process of the AgentPier user can read a token from the vault, but any process of that user that can reach the forwarder socket can make requests with a stored token to that token's origin: on Linux this includes sandboxed sessions, because the Linux sandbox restricts file access by path but not connecting to a Unix socket the user may open; on macOS, sandboxed sessions on a profile with network access. That no session is granted the socket is defence in depth, not a boundary. On Linux this was seen on Ubuntu 24.04 (kernel 6.8, nono 0.83.0), also with the network blocked ([sandbox limitation 7](sandbox.md#known-limitations)).
- GitHub tokens are unreadable, not unusable. Any process of your user can read the broker's access tokens (`github-broker/access.json` in the data directory) and use every granted GitHub connection through the broker, or use the records directly through the forwarder socket. The broker enforces no **Read** level: that stays the agent's `--read-only` MCP server and its push refusal. Details are in [ADR 0012](adr/0012-github-tokens-in-the-vault.md#limits).
- Provider keys are unreadable, not unusable, in the same way: any process of your user that is not sandboxed can read `github-broker/access.json` and use every holder's provider connections through the model door, or use the records directly through the forwarder socket, with any of the six forwarded methods (GET, HEAD, POST, PUT, PATCH, DELETE) and any path under the record's origin. Sessions started before the move keep the key in their environment until reloaded. Keys on plain-HTTP endpoints stay readable files, and so does the Perplexity copy of web search. Details are in [ADR 0013](adr/0013-model-keys-in-the-vault.md#limits).
- Root can read the vault, and so can an agent whose user can run `sudo` without a password. Setup warns, and the SSH settings repeat it.
- Keys, SFTP passwords and tokens that existed before the vault were readable and may persist in backups, snapshots or shell history; the vault cannot undo that. Change such passwords on the server, and renew such tokens, if that matters.
- The relay sees everything transferred through it in plaintext, and it uses no post-quantum key exchange, neither towards the session nor towards the SFTP server.
- AgentPier's program and data directory belong to your user. A hostile process of your user could change AgentPier and intercept key text while a key is imported, or a password while it is saved or moved into the vault. Keys generated inside the vault are not affected by this, but they are by the next limit.
- The administrator command and the vault service it installs come from your AgentPier installation, which belongs to your user. A process of your user that changes those files beforehand runs as root the next time an administrator runs `install` (also as an update), `export` or `remove`, and can then read every vault key and every SFTP password in the vault. Set the vault up on a fresh installation before agents run on the machine, and run the command only from a release you trust: the installers check a release's SHA-256 checksum when they download it ([installation](installation.md)), but nothing checks the installed release folder afterwards.
- The vault serves every enrolled instance of the machine. It limits what one connection can make it do (64 connections per socket, 416 on the forwarder socket, a 60-second idle timeout, one request at a time per connection with a turn for the other connections between two requests, the import and key limits above), but a process of one enrolled user can still keep it busy for the others. The SFTP relay and the HTTP forwarder run in the same process: large transfers of one instance can slow signing for the others. The forwarder takes at most 32 requests at once per instance, 64 MiB per body in each direction and 30 minutes per request; GitHub tokens have their own 64 requests at once, no body limit and 6 hours per request; provider keys their own 256 requests at once, 128 MiB per body in each direction, 1 hour per request, 300 seconds without traffic and 600 seconds to the answer's head. All model calls of an instance run through this one process, each on a new connection to the provider. The vault holds at most 500 tokens per instance (a GitHub connection uses two to four, a provider connection one or two), a limit any process of your user can fill.
- The relay takes at most 16 connections per instance and closes a connection after 15 minutes without traffic; a client that keeps transferring keeps its connection. A full relay closes further connections before the key exchange, so a stock `sftp` or `scp` shows only `kex_exchange_identification: Connection closed by remote host`, while AgentPier's own tools report `SFTP_BUSY`. The vault holds at most 1000 SFTP passwords per instance and 8 revisions per host, and any process of your user can fill those limits, after which saving a password fails.
- The sandbox grant on `<data>/ssh` stays: in vault mode it exposes public keys, and SFTP passwords only while they are still files ([sandbox limitation 7](sandbox.md#known-limitations)).
- A key that reached the vault but has no catalog row (for example after a crash during import) stays in the vault. AgentPier does not delete such keys automatically, because a damaged catalog would then delete every key; `export` writes them to `ssh/vault-export-orphans/`.
- On macOS the vault flushes key files with `fsync`, which does not flush the drive's cache (`F_FULLFSYNC` would). A power loss right after a key, SFTP password or token was stored can lose it.

Not covered by the vault: passwords for SSH hosts (AgentPier keeps passwords for SFTP hosts only), tokens other than the three [HTTP tokens](#http-tokens-in-the-vault), [GitHub tokens](#github-tokens-in-the-vault) and [provider keys](#provider-keys-in-the-vault) (MCP headers, the CLI vendors' own keys on accounts, Codex's `auth.json`, OAuth logins), mail passwords, the secrets store, CLI logins, hardware-bound keys (Secure Enclave, TPM, FIDO), a confirmation per use, and tooling that rotates keys on remote hosts. The design is recorded in [ADR 0009](adr/0009-ssh-key-vault.md) and, for SFTP passwords, [ADR 0010](adr/0010-sftp-passwords-in-the-vault.md), for HTTP tokens [ADR 0011](adr/0011-http-tokens-in-the-vault.md), for GitHub tokens [ADR 0012](adr/0012-github-tokens-in-the-vault.md), for provider keys [ADR 0013](adr/0013-model-keys-in-the-vault.md).

## Your own SSH agent in sessions

**Connections › SSH/SFTP accesses** has the switch **Sessions may use my own SSH agent** (group **SSH agent**, below the list; in the ⌘K search too). It is independent of the vault and on by default, so an update changes nothing.

- **On:** sessions and the Craft Anything builder inherit the `SSH_AUTH_SOCK` AgentPier was started with, so `git` over SSH with your personal key works in them. They can then use, but not read, every key your own `ssh-agent` holds, for any host.
- **Off:** sessions no longer receive your `SSH_AUTH_SOCK`; a session with SSH hosts gets its session agent's socket instead, one without has none. Agents with [plain SSH](#plain-ssh-from-agents) always get their own agent's socket, and the Craft Anything builder gets no socket.

The switch saves at once. It applies to sessions started afterwards (running sessions keep their environment until [Reload & resume](session-reload.md)) and to the Craft Anything builder from its next start. Agents are not governed by it: they never receive your agent. Pipeline verification steps never receive it either, whatever the switch says. In vault mode the notice above the key list recommends switching it off while it is on.

## Scope and storage

This is convenience scoping under one OS user, **not an operating-system sandbox**. Processes with that user's filesystem permissions may read the same private files. Use OS/container isolation when that must be prevented; the [SSH key vault](#ssh-key-vault) takes the managed private keys out of their reach. Existing personal `~/.ssh` access is not revoked. The only change to `~/.ssh` is the [marked block in your SSH config](#the-marked-block-in-your-ssh-config), which acts only inside sessions.

In file mode, private keys live in owner-only files (0600) under `AGENTPIER_DATA_DIR/ssh/identities`, inside owner-only directories (0700). The versioned `ssh/catalog.json` contains keys, hosts, project records and mutation receipts. The application owns catalog writes through a private local management socket; standalone MCP/helper processes read published state and delegate mutations. Prepared identities use `ssh/staging`; each connection receives an immutable pin snapshot under `ssh/connections` and cleans up its own snapshot. Session agents keep their per-session files under `ssh-agents/<session id>`, agents' SSH agents theirs under `ssh-agents/_agents/<agent id>`, and both their sockets under `~/.agentpier-ssh` ([plain SSH](#how-it-works)); none of them holds a private key.

Catalog publication is atomic. Receipts are retained, with a 16 MiB limit on new catalog growth; deletion and size-reducing changes remain available. Legacy migration preserves oversized catalogs instead of dropping records. Generated keys are unencrypted at rest and rely on local account/filesystem protection. Private bytes are excluded from ordinary responses, prompts and audit records; the explicit authenticated owner download is the export path. Host keys are pinned, and the managed helper disables inherited SSH configuration, other agents, password fallback, agent forwarding and connection multiplexing.

SFTP hosts live in the same catalog (`sftpHosts`). In file mode their passwords are 0600 files under `ssh/passwords/<host>/`, unencrypted at rest like keys; in vault mode the vault holds them ([SFTP passwords in the vault](#sftp-passwords-in-the-vault)). Ordinary backups omit them; a backup with a passphrase and credentials seals password hosts (see [backups](backups.md#sftp-hosts-in-backups)).

SSH accesses, private keys, project records, receipts and session grants are **omitted from AgentPier backups**, including backups with credentials. Keep an independent secure key backup through the owner download or retain imported source keys. In vault mode the keys live outside the data directory and there is no download; see [backups and moving an installation](#backups-and-moving-an-installation). Do not put the runtime SSH directory into Git.

OpenSSH 8.9 or newer (`ssh`, `ssh-keygen`, `ssh-keyscan`) must be installed on the AgentPier host; installation and updates check it. No Proxmox-specific integration or remote CLI hosting is included. A session's or an agent's aliases can serve as each other's jump host (`ssh -J <alias> <alias>` or `-o ProxyJump=<alias>`); AgentPier adds no other jump-host configuration.
