# SFTP passwords in the key vault, used through an SFTP-only relay

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-04

---

## Context

[ADR 0009](0009-ssh-key-vault.md) moved managed SSH private keys into a vault daemon
under its own system user, so that a coding session or agent running as the AgentPier
user can use a granted key but not read it. SFTP passwords stayed plaintext files
(`<data>/ssh/passwords/<accessId>/<revision>`, mode 0600). The `sftp_*` tools of a
coding session run in the session's own SSH MCP server, which read the password file
itself, and the nono sandbox grants all of `<data>/ssh` to a session with the SSH tools
([sandbox limitation 7](../sandbox.md#known-limitations)), so even a sandboxed session
could read the password of every SFTP access of the instance, assigned or not.

A password cannot be used without being sent. Storing it elsewhere and handing it out
on request protects nothing: it stays secret only if the vault itself opens the SSH
connection to the SFTP server.

## Alternatives considered

1. **The vault relays SFTP as a small SSH server.** A second socket per instance speaks
   the SSH server protocol to the local client and opens the real connection itself,
   with the stored password. Stock `sftp` and `scp` and the `ssh2` client of the server
   reach it without special cases. A spike (ssh2 1.17.0, OpenSSH 10.2) ran `sftp`,
   `scp`, large transfers with rekeying, backpressure, failures and client aborts
   through such a relay against a real `sshd` at about 75 % of direct throughput with
   flat memory. **Chosen.**
2. **The vault hands out the raw SFTP channel.** A smaller daemon (SSH client only), but
   stock `sftp` would need `-S <helper>` on every call (there is no config option for
   it), and the tools would have to run SFTP over a bare stream through `ssh2`
   internals. Rejected.
3. **SFTP only in the server process, plus a narrower sandbox grant.** No administrator
   part, but an unsandboxed session still reads the file. Rejected as the fix; its
   sandbox part (no password files left under `<data>/ssh`) is a result of the chosen
   design.

The owner decided three limits of scope, which are decisions, not gaps to close later:

- Passwords go into the vault for SFTP accesses only (passwords exist only there).
- File mode is unchanged.
- The allowed remote folder of an access stays enforced only by the `sftp_*` tools; the
  relay does not know it.

## Decision

1. **Same mode, same enrollment.** Vault mode of ADR 0009 now covers SFTP passwords as
   well. One enrollment chooses the key backend and the password backend
   (`server/features/ssh/password-backend.js`: put, remove, has, probe; the vault
   backend also has `list`, the file backend `read`). An enrolled instance never
   falls back to a password file once its password is in the vault. File mode is
   unchanged.
2. **Password records.** The vault keeps one record per access revision,
   `<state>/<uid>/<instanceId>/passwords/<accessId>/<revision>.json` (mode 0600 in 0700
   folders, readable by the vault user only), holding the password together with the
   host, port, user name and pinned host key line it may be used with. A record is
   never overwritten and never rebound: a put for an existing access and revision
   compares only that binding, answers success without any change when it is equal
   (whatever password the request carries) and refuses it otherwise. The reply never
   depends on the stored password.
3. **Protocol version 2.** The agent socket of ADR 0009 gains three extensions and a
   longer version reply. No message returns a password.
   - `password-put@agentpier.dev`: access id, revision, host, port, user name, host key
     line, password.
   - `password-remove@agentpier.dev`: access id, and one revision, or a revision to keep
     (all others go), or neither (all go).
   - `password-list@agentpier.dev`: the revisions and bindings of one access, never the
     password.
   - `version@agentpier.dev` answers 2, the relay socket, the relay's public host key
     and the number of password records of the instance. A server that reads only the
     first number still works with it.
4. **The relay.** The daemon serves, in its own process, a second Unix socket per
   enrolled instance beside the agent socket, `<uid>-<instanceId>.relay.sock`, bound as
   root before the privilege drop, owned by the instance's user, mode 0600. It speaks
   the SSH server protocol with its own Ed25519 host key, made once with
   `/usr/bin/ssh-keygen` (bounded at 10 seconds, written beside its final name and
   renamed) and kept in `<state>/<uid>/<instanceId>/relay/host_ed25519` across restarts.
   It is made again only when the file is missing, and replaced (with a log line) only
   when it cannot be parsed; any other read error leaves the file alone and serves the
   instance without a relay, so a passing fault never changes the key sessions pinned.
   - Sign-in is authentication `none` only, with the login `<accessId>.<revision>`
     (both 36-character ids); a login that names no record is refused, so a stale
     revision never connects. The record is read again on the `sftp` request, so one
     removed after the sign-in does not connect either.
   - Per connection one `session` channel and on it one `sftp` subsystem request.
     `shell`, `pty-req`, forwarding, `direct-tcpip` and other subsystems are refused. A
     second `session` channel is refused; a second `exec` or subsystem request on the
     session ends the connection instead of getting a failure reply. An
     `exec` request (legacy `scp`, `ssh <alias> <command>`, `rsync`) gets one stderr
     line saying the access carries SFTP only (use `sftp`, or `scp -s` before OpenSSH
     9.0) and exit status 1, without a connection to the SFTP server.
   - On the `sftp` request the relay connects to the record's host and port, accepts
     exactly the pinned host key, signs in with `password` and then one
     `keyboard-interactive` round that answers a single hidden prompt (as the server's
     own client does), and pipes the subsystem both ways with backpressure. Either side
     closing closes the other.
   - A failed connection to the SFTP server reaches the client as one stderr line,
     `agentpier-vault: <CODE>: <sentence>`, and an exit status: 201
     `SFTP_UNREACHABLE`, 202 `SFTP_HOST_KEY_MISMATCH`, 203 `SFTP_AUTH_FAILED`, 204
     `SFTP_TIMEOUT`, 205 `SFTP_FAILED` (any other status before SFTP is ready counts as
     `SFTP_FAILED`). The server maps these to its existing SFTP problem codes.
   - A relay socket path longer than 103 bytes (the limit macOS and Linux share) gets no
     relay; the daemon logs it and the instance keeps its keys.
5. **Bounds.** Per instance at most 1000 password records and 8 revisions per access; a
   password of 1 to 65536 bytes of valid UTF-8; a host as an IP address or DNS name of
   at most 253 bytes; a host key line of at most 16 KiB of type `ssh-ed25519`,
   `ssh-rsa` or `ecdsa-sha2-nistp256/384/521`. The relay takes at most 16 connections
   per instance, closes a connection that has not signed in after 10 seconds, gives the
   SFTP server 10 seconds to accept the connection and the sign-in, sends keepalives
   every 15 seconds on that leg, and closes both legs after 15 minutes without bytes in
   either direction. The server's client waits 15 seconds for a relayed session, longer
   than the relay's own timeout, so it hears the relay's reason. The API still takes
   passwords of 1 to 1024 bytes without line breaks.
6. **Audit.** The vault's audit log (ADR 0009) gains `password-put` (access id,
   revision, `outcome` `stored` or `refused`; a put that changed nothing is not
   logged), `password-remove` (access id and the number of records removed) and `relay`,
   one line per sign-in with `none`: `refused` for a login that names no record (with
   the ids only when the login has their form), otherwise one line per connection with
   access id, revision and `outcome` `ok`, `unreachable`, `host-key`, `auth`, `timeout`,
   `failed`, `aborted` or `exec-refused`. Other sign-in methods and connections that
   never sign in are not logged. No line names a host or holds a password.
7. **The server.** `sftpConnection` returns, for a password in the vault, the relay
   login instead of the password; `sftp-client.js` then connects over the relay socket,
   pins the relay's host key from the version reply and signs in with `none`. The
   `sftp_*` tools of sessions, agents' SFTP and **Test connection** follow without their
   own cases; the allowed remote folder stays enforced by the tools. A refused login
   fails with `SSH_PASSWORD_NOT_IN_VAULT`; a vault that answers without a relay, for a
   password it holds, with `SSH_VAULT_NO_RELAY` (503); a vault or relay that does not
   answer (also a relay that takes the connection and stays silent, or presents another
   host key than the vault named) with `SSH_VAULT_UNREACHABLE`; a full relay with
   `SFTP_BUSY`.
8. **Move at start.** At every start in vault mode, once the vault answers with a relay,
   the server moves each password file: it reads the file, puts the password under a
   **fresh revision** with the access's current binding, proves the record through
   `password-list`, commits the new revision to the catalog, and only then lets the
   reconciliation delete the file and every other revision. A crash at any point leaves
   the password in the file or record the catalog names; the next start finishes. A
   password that cannot be moved stays a file and counts as needing attention in the
   vault status. The move holds a lease of the SSH mutation barrier, so no backup
   snapshot interleaves; it runs before the HTTP server listens, and each step re-reads
   the catalog in a transaction of its own.
9. **Save, delete and reconciliation.** A save with a new password puts the new
   revision before the catalog commit and removes it again on rollback. Changing host,
   port, user name or host key of an access whose password is in the vault requires the
   password again (`SSH_PASSWORD_REBIND_REQUIRED`, 409); the form asks for it. Every
   change that can leave a stray record (a committed password or binding change, a
   delete, a switch away from password sign-in, a rollback whose removal failed) queues
   the access id in the catalog part `passwordRemovals`. The queue is drained after the
   commit and at every start, and decides from the catalog as it is then: keep the
   current revision of a password access, remove everything of any other. Before a
   drain removes old records, running sessions get configs with the new login (bounded
   at 10 seconds). A current revision found neither as a file nor in the vault removes
   nothing. There is no sweep of records the catalog does not know: a damaged catalog
   must not delete them; `export` writes them out.
10. **Backups and restore.** In vault mode a credential backup keeps a password access
    without its password, still naming its revision. At the first start of a restored
    data directory the vault keeps the access working when it still holds that
    revision; otherwise the access is left without a password and asks for it
    ([backups](../backups.md#sftp-hosts-in-backups)).
11. **Sessions.** In vault mode a Codex, Claude Code or OpenCode session gets an alias
    for each assigned password SFTP access without an allowed remote folder whose
    password is in the vault. Its block in the session's `ssh_config` has
    `User <accessId>.<revision>`, `ProxyCommand <node> <helper> <relay socket>` (the helper
    is `server/features/ssh/vault-relay-proxy.js`, run with the server's own Node, and
    joins ssh's stdio to the relay socket), the relay's host key in the session's
    `known_hosts`, `PreferredAuthentications none`, `LogLevel ERROR` (keeps OpenSSH
    10.1+ from warning about the relay's key exchange; `WarnWeakCrypto` would break
    every alias on older clients), and the hardening options of the key blocks.
    `ssh_list_hosts` reports these accesses with `use.via` `sftp`. Accesses with an
    allowed remote folder stay behind the `sftp_*` tools.
12. **Sandbox.** In vault mode a sandboxed session with the SSH tools is additionally
    granted the relay socket and read access to the helper (Node is already granted).
    _Amended 2026-12-10 (AGENTPIER-531):_ sessions are no longer granted the relay
    socket. The helper and the `sftp_*` tools connect to the server's relay door
    (`relay.sock` beside the SSH management socket) with the session's capability and
    the access id; the door admits only an access assigned to that session and passes
    the connection on to the relay unchanged, where ssh signs in with the login the
    session configuration names. The door does not check that login: a session
    admitted for one access can sign in with another access's `<accessId>.<revision>`
    if it knows them. The helper's argv is
    `<door socket> <capability file> <accessId>`. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10 the door
    opens the relay with a first line naming the admitted access's login and the access
    key, and the relay accepts the sign-in only for that login.
13. **Administrator command.** `install`, also as an update, brings protocol 2; after it
    AgentPier needs a restart to move the passwords. `status` shows the relay socket
    and the number of stored passwords per instance. `export` writes the current
    password of each access back to `<data>/ssh/passwords/<accessId>/<revision>` as the
    instance user, with the keys and under the same rules. `remove` refuses while
    password records remain, like key files.
14. **Network.** The daemon now opens outbound TCP connections, only to the bound host
    and port of a stored record. The systemd unit and the LaunchDaemon do not restrict
    the network.

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of the stored SFTP
passwords against processes of the AgentPier user. It does not protect their **use**.
Root, and anyone who can become root without a password, are on the vault's side.
_Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10 their use is protected against sandboxed sessions, not against unsandboxed processes of the AgentPier user nor against a sandboxed session whose working directory or profile covers the data directory.

## Consequences

- In vault mode, every password the move took is neither a file nor readable from the
  vault for any process of the AgentPier user, and a sandboxed session finds no file of
  it under `<data>/ssh`. A password the move could not take, and a password not yet moved
  or saved while the vault serves no relay, stay readable files; a password already in
  the vault then fails until the relay is back.
- The `sftp_*` tools, agents' SFTP and **Test connection** work as before. New: password
  accesses without an allowed folder work with stock `sftp <alias>` and `scp` from
  coding sessions, as key accesses already did.
- A vault older than protocol 2 keeps signing; the SSH settings show the update command,
  and passwords stay files until the vault is updated and AgentPier restarted.
- Changing where a vault password may be used needs the password again.

## Limits

- **Use is not protected.** Any process of the AgentPier user can connect to its
  instance's relay socket and use any stored password access with SFTP, past the
  session assignment and past the allowed remote folder (the login is two ids from the
  catalog). It cannot read the password; each sign-in with `none` is in the audit log
  with its outcome (a connection that never signs in, or tries another method, is not).
  The same access lets it add or remove records through the agent socket; every
  addition, removal and refused put is in the audit log too. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from protocol 10
  this needs the access key, which every unsandboxed process of the AgentPier user can read, and of the sandboxed sessions only a sandboxed session whose working directory or profile covers the data directory.
- Passwords that existed before the move were readable and may persist in backups,
  snapshots or Time Machine. The vault cannot undo that; change them on the server.
- The relay terminates SSH on both legs, so it sees all transferred data in plaintext.
- The installation-trust limits of ADR 0009 apply unchanged: a hostile process of the
  AgentPier user could alter the server and intercept a password while it is saved, and
  a process that alters the installation before an administrator runs `install`,
  `export` or `remove` runs as root and can read every password.
- `ssh2` offers no post-quantum key exchange, so neither the local leg nor the leg to
  the SFTP server uses one.
- Any process of the AgentPier user can fill the record limits (1000 per instance, 8 per
  access), after which saving a password fails. A put cannot test guesses of a stored
  password (the reply depends on the binding only), but refused puts are audited
  without a rate cap, like signatures; the log is bounded, so a flood pushes older lines
  out.
- The relay runs in the daemon's process; large transfers of one instance can slow
  signing for the other enrolled instances.
- The idle timeout counts traffic, not use: a client that keeps transferring holds one
  of the 16 relay connections for as long as it does.
- A full relay closes further connections before the key exchange: a stock `sftp` or
  `scp` sees only `kex_exchange_identification: Connection closed by remote host`,
  while AgentPier's own tools report `SFTP_BUSY`.
- File mode is unchanged: there the session's SSH MCP server reads the password file
  and the sandbox grant on `<data>/ssh` exposes every password. _Amended 2026-12-10
  (AGENTPIER-531):_ the grant is gone; whenever the password of an assigned access is a
  file (in file mode, or in vault mode while it is not in the vault yet), the server
  hands it to the session's SFTP tools, and unsandboxed processes still read the
  files.
- Passwords exist for SFTP accesses only. `ssh` with a password, shell, commands,
  tunnels, `rsync` and legacy `scp -O` are refused by the relay. `scp` must use the SFTP
  protocol: the default from OpenSSH 9.0, `scp -s` with 8.7 to 8.9; an older `scp`
  cannot reach a relay alias (use `sftp`).
- An instance without a relay keeps its passwords as files, silently: the relay is
  missing when its socket path is over 103 bytes, when that path is taken, or when the
  relay cannot be served (its host key or the password folder fails). Only the vault's
  log names the cause; `status` shows `relay: none`. The same holds when the vault names
  another relay socket than the one beside the agent socket, except that `status` then
  shows that socket. When the relay cannot be served, its socket file may stay in the
  run folder (the daemon has already dropped root and cannot remove it) and refuses
  connections until the next start binds it again.
- Moving a password gives it a fresh revision once: the access's last test result shows
  as untested, and an SFTP job of a session that survived the restart is refused once,
  as for a changed access.
- Vault-mode credential backups do not contain the passwords the vault holds, and they
  cannot be restored on releases before this decision: those refuse the whole restore.
- A restore keeps a vault password only on the same vault instance, that is when the
  restored folder takes the enrolled folder's place before its first start. After a
  restore, an older record of an access that asked for its password again stays in the
  vault until a new password is saved, and records of accesses missing from the
  restored data stay until the vault's `export`, which writes them to
  `ssh/vault-export-orphans/passwords/` (`remove` refuses while they remain). Switching
  back to the old folder after
  the restored one has started is not supported.
- `export` writes only the current revision of each access as a file. Records of
  accesses the catalog does not know, older revisions of an access whose current
  password is lost, and current passwords the file backend cannot read (over 1024 bytes
  or with a line break) go to `ssh/vault-export-orphans/passwords/` as plaintext JSON.
  Older revisions of an access whose current password was exported or is already a
  file, and records of accesses that no longer sign in with a password, are dropped.
- A release before this decision reads SFTP passwords only from files. Downgrading
  after the move leaves every password access the vault holds without a usable password
  ("The saved SFTP password is unavailable.") until the vault is exported first
  (`export` writes them back as files) or the passwords are entered again; keys keep
  working, because such a release accepts the protocol-2 vault.
- The vault is an outbound SSH path. A sandboxed session that is granted the vault's
  agent and relay sockets (every sandboxed session with the SSH tools in vault mode) can
  store a record for any host and port and have the vault connect there, even on a
  profile without network access. _Amended 2026-12-10 (AGENTPIER-531):_ no session is
  granted these sockets any more; a sandboxed session that can connect to them where
  the sandbox does not confine Unix sockets still can. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ not from protocol 10: the vault refuses it without the access key, which it cannot read unless its working directory or profile covers the data directory.
- _Added 2026-12-10 (AGENTPIER-531):_ the server's relay door does not enforce the
  allowed remote folder either, and any process of the AgentPier user that reaches it
  can hold its 64 connection slots without sending a line; each idle slot closes after
  5 s but can be taken again at once. This keeps plain `sftp` and `scp` and the
  `sftp_*` tools from reaching password hosts in the vault.
- On macOS a nono-sandboxed session on a profile with network access can connect to the
  relay socket without a grant, because macOS does not check Unix-socket connections
  there ([sandbox limitation 7](../sandbox.md#known-limitations)). _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from protocol 10
  the relay closes such a connection without the access key, which such a session cannot read unless its working directory or profile covers the data directory.

Out of scope: passwords for SSH accesses, mail passwords (decided in [ADR 0017](0017-mail-passwords-in-the-vault.md)), HTTP tokens (the server-only
ones are decided in [ADR 0011](0011-http-tokens-in-the-vault.md)), the secrets store, CLI logins, replacing a password by a vault key on the host, and any change to
file mode.
