# SFTP passwords in the vault (key vault stage 2, step 1)

Ticket: AGENTPIER-526. Builds on [ADR 0009](../../adr/0009-ssh-key-vault.md); read it
first, this document only says what is added.

## Intent and why

The owner's concern is unchanged from the key vault: a CLI session or agent that runs
as the AgentPier user reads a secret and leaks it. The key vault closed that for SSH
private keys. SFTP passwords are still plaintext files
(`<data>/ssh/passwords/<accessId>/<revision>`, 0600), and the SFTP tools of a coding
session run in the session's own MCP child, which reads the password itself; the
sandbox grants all of `<data>/ssh`, so even a sandboxed session can read the password
of every SFTP access, assigned or not.

A password cannot be used without being sent, so "store it elsewhere and hand it out"
protects nothing. It stays secret only if the vault itself opens the SSH connection.

## Goals

1. In vault mode no process of the AgentPier user can read an SFTP password, from
   files or from the vault.
2. Everything that works today with password SFTP accesses keeps working: the `sftp_*`
   session tools, agents' SFTP, **Test connection**, the allowed remote folder.
3. New in vault mode: password SFTP accesses without an allowed folder are reachable
   with stock `sftp <alias>` and `scp` from a session, like key accesses are today.
4. In vault mode a sandboxed session can read no password at all (there are no
   password files left).

## Non-goals

- Passwords for SSH accesses (shell, commands, tunnels, `rsync`, legacy `scp -O`).
  Owner decision 2026-12-04: passwords exist for SFTP only.
- Mail passwords, HTTP tokens, provider keys, the secrets store, CLI logins (later
  steps of AGENTPIER-526).
- Replacing a password by a vault key on the host (possible later addition).
- Any change to file mode. There the session's SSH MCP child reads the password file
  itself and holds a grant on all of `<data>/ssh`; closing that would need a broker in
  the server. The answer to that exposure is the vault. Only the wrong comment on
  `sftpConnection` ("never leaves the server process") is corrected.

## Anti-goals

- A vault message that returns a password, or lets a client point a stored password at
  another host, port, user or host key.
- A fallback to password files when the vault does not answer.
- The relay growing into a general SSH proxy: it carries the `sftp` subsystem only.

## Approaches

1. **The vault relays SFTP as a small SSH server (chosen).** A second socket per
   instance speaks the SSH server protocol to the local client and opens the real
   connection itself with the stored password. Stock `sftp`/`scp` and the `ssh2`
   client both reach it without special cases. A spike on 2026-12-04 (ssh2 1.17.0,
   OpenSSH 10.2) ran sftp, scp, large transfers with rekeying, backpressure, failure
   paths and client aborts through such a relay against a real `sshd`; about 75 % of
   direct throughput, flat memory, the password in no log, argv or environment.
2. **The vault hands out the raw SFTP channel.** Smaller daemon (SSH client only), but
   stock `sftp` would need `-S <helper>` on every call (no config option), and the
   tools would have to run SFTP over a bare stream through `ssh2` internals. Rejected.
3. **Server-only SFTP plus a narrower sandbox grant.** No administrator part, but an
   unsandboxed session still reads the file. Rejected as the main fix; its sandbox
   part is goal 4.

The owner chose approach 1 and limited it to SFTP.

## Design

### Vault daemon (protocol version 2)

- **Password records.** Stored per uid and instance next to the keys, readable by the
  vault user only: `{ accessId, revision, host, port, username, hostKey, password }`.
  `hostKey` is the pinned public host key line of the access.
- **New extensions on the existing agent socket:**
  - `password-put@agentpier.dev` (all seven fields): adds the record
    (`accessId`, `revision`); an existing pair is never overwritten. For an existing
    pair only the binding (host, port, username, host key) is compared: an equal
    binding answers success without any change, whatever password the request carries,
    and another binding is refused. The reply never depends on the stored password, so
    a put cannot test guesses of it; every refused put appends an audit line
    (`password-put`, `outcome: "refused"`). Several revisions of one access can exist
    for a short time. There is no message that changes the binding of a stored
    password without supplying the password again.
  - `password-remove@agentpier.dev` (`accessId`, and either one `revision` or
    `keepRevision` = remove all others, or neither = remove all).
  - `password-list@agentpier.dev`: `accessId`, `revision` and the binding per record,
    never the password.
  - `version@agentpier.dev` answers 2 and names the relay socket and the relay's
    public host key.
  - No message returns a password.
- **Relay socket.** One more Unix socket per enrolled instance in the same root-owned
  folder (`<uid>-<instanceId>.relay.sock`, owner the instance user, 0600; the path must
  stay under the 104-byte limit of macOS). It speaks the SSH server protocol:
  - one host key per instance, generated and kept by the vault;
  - authentication method `none` only; the user name of the connection names
    `accessId` and `revision`; an unknown pair is refused, so a stale revision never
    connects;
  - only `session` channels with `subsystem sftp`; `exec`, `shell`, `pty-req`, agent
    and X11 forwarding, `direct-tcpip` and `tcpip-forward` are refused;
  - per front connection one back connection (`ssh2` client) to the record's host,
    port and user, accepting exactly the pinned host key, signing in with `password`
    and, as today's client does, a `keyboard-interactive` round with a single hidden
    prompt; the SFTP channel is piped both ways with backpressure;
  - a failed back connection (unreachable, host key mismatch, sign-in refused,
    timeout) reaches the client as a stable, secret-free reason it can map to the
    existing `SFTP_*` problem codes; the builder picks the carrier (the spike used a
    line on the channel's stderr and exit status 255);
  - either side closing closes the other; nothing is left running.
- **Bounds.** Same style as ADR 0009: a cap on relay connections per instance, a
  connect timeout, an idle timeout, at most 1000 password records per instance, a
  64 KiB cap on a password. Exact numbers are the builder's call, documented.
- **Audit.** One line per `password-put`, `password-remove` and per relay connection
  (action `relay`, access id, outcome), never host names or secrets beyond the id.
- **Network.** The daemon now opens outbound TCP connections, only to the bound
  host and port of a stored record. The systemd unit and LaunchDaemon must allow it.
- `ssh2` is already a dependency of the daemon. Where the relay needs `ssh2`
  internals (the spike needed them for early session accept and exit-status ordering),
  a test pins the behaviour so a library bump fails loudly.

### Server

- **One password-backend seam** like the key backend (`put`, `remove`, `has`, `probe`;
  the file implementation also has `read`, the vault implementation has none), chosen
  by the same enrollment.
- **`sftpConnection`** returns, for a password access in vault mode,
  `relay: { socket, accessId, hostKey: <relay host key> }` instead of `password`.
  `sftp-client.js` then connects `ssh2` over the Unix socket with authentication
  `none`, pins the relay's host key and requests the `sftp` subsystem. All callers
  (session tools, agents' SFTP, **Test connection**) follow without their own cases.
  The allowed remote folder stays enforced by the tools, as today.
- **Saving an access.** In vault mode, changing host, port, user name or pinned host
  key of a password access requires the password again (the vault cannot rebind).
  The API refuses the change without it with a clear message; the form asks for it.
  A save follows today's transaction: `password-put` of the new revision before the
  catalog commit, removal of the other revisions after it, removal of the new one on
  rollback. The session config is rendered with the current revision.
- **Deleting an access** removes its records after the commit. Because that call can
  fail, the catalog keeps the ids of deleted password accesses until the vault has
  confirmed the removal and retries at start. There is no sweep of vault records the
  catalog does not know (same reason as for keys: a damaged catalog must not delete
  them); `export` writes such records to an orphans folder.
- **Backups and snapshots** (`sftp-backup.js`): in vault mode a password access is
  kept in the backup without its password instead of being dropped; after a restore
  it exists, shows that the password is missing and asks for it. File mode unchanged.
- **Move at start.** Like keys: for every password file of an enrolled instance,
  `password-put`, confirm through `password-list` (id and revision), then delete the
  file; resumable; a password that cannot be moved stays a file and is counted as
  needing attention in the vault status.
- **Vault older than protocol 2** on an enrolled instance: keys keep working, password
  accesses stay in files, and the status shows "update needed" with the install
  command (existing mechanism).
- **No fallback** once a password is in the vault: an unreachable vault fails the
  SFTP access with the vault's message.

### Sessions

- In vault mode the session SSH config gets a block for each assigned SFTP access
  with password and no allowed folder: `ProxyCommand` to a small helper shipped with
  the installation that pipes stdio to the relay socket, `User <accessId>`,
  `HostKeyAlias`, the relay host key in the session's `known_hosts`,
  `PreferredAuthentications none`, the hardening options of the existing blocks, and
  the post-quantum warning of OpenSSH 10.1+ silenced for this local leg in a way older
  clients accept. `ssh_list_hosts` reports these accesses as reachable with `sftp` and
  `scp`.
- Accesses with an allowed folder stay behind the `sftp_*` tools (same rule as key
  accesses, `nativeSftpHost`).
- **Sandbox.** In vault mode a sandboxed session with SSH tools is additionally
  granted the relay socket. After the move there are no password files under
  `<data>/ssh`; `docs/sandbox.md` limitation 7 is updated to say so.

### Administrator command

- `install` as an update brings protocol 2; nothing else changes for the admin.
- `export` also writes passwords back to `<data>/ssh/passwords/…` as the instance user
  (same rules as keys: service stopped, files written with the user's ids, un-enroll).
- `status` shows the relay socket and the number of stored passwords.
- `remove` deletes them with the rest of the state.

### UI and texts (German and English)

- Vault notice in the SSH settings: says that keys and SFTP passwords are in the
  vault; the needs-attention warning counts passwords too.
- SFTP access form in vault mode: the password field is required again when host,
  port, user or host key change, with one line saying why.
- No new page, tab or action; the search index changes only if a label does.

### Documentation

ADR 0010 (this decision, with its limits), `docs/ssh-access.md`, `docs/sandbox.md`
(limitation 7), `SECURITY.md`, `docs/backups.md` (passwords in the vault are not in a
backup; export first), `docs/installation.md` / `docs/linux.md` where they describe
what the vault holds, ADR 0009's out-of-scope list.

## Limits to document

- Use is not protected, as with keys: any process of the AgentPier user can connect to
  the relay socket and use any stored password access with SFTP, past the session
  assignment and past the allowed folder. It cannot read the password; each connection
  is in the audit log.
- Passwords that existed before the move were readable and may persist in backups.
- The relay sees all transferred data in plaintext (it terminates SSH on both sides).
- The installation-trust limit of ADR 0009 applies unchanged.
- No post-quantum key exchange in `ssh2` on either leg.

## Testing

- Daemon unprivileged against a temporary folder, with an `ssh2` test server and,
  where available, a real unprivileged `sshd`, driven by the real `sftp` and `scp`
  binaries: transfer integrity, refused channel types, wrong password, host key
  mismatch, unreachable target, client abort, bounds, rebinding refused, no password
  in logs, audit lines.
- Server: backend seam, move at start incl. interruption, save rules, `sftpConnection`
  through the relay for tools, agents and **Test connection**, protocol-1 vault.
- Session config rendering and a real `sftp` through a session config.
- Sandbox grant test for vault mode; backup and restore of a password access in vault
  mode; deletion with a failing vault and the retry.
- Before the pull request: a real-root run in a Linux VM (install as update from
  protocol 1 with existing keys and password files, move, `sftp`/`scp` through a
  session, export, remove). macOS real-root run by the owner.

## Left to the builder

Record format and file layout in the vault, wire format of the new extensions, the
failure-reason carrier, exact bounds, helper location and name, how the sandbox grant
is
worded in the profile, how revision and id are joined in the login name, whether the relay lives in the daemon's process or a child of it.

## Delivery

One branch, one pull request, built in reviewed parts: daemon (store, extensions,
relay) → server seam and move → session config and sandbox → admin command → UI and
texts → docs and the real runs.
