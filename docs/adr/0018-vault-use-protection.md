# Sessions leave the key vault; the vault requires the server's access key

---

Status: accepted; implemented (vault protocol 10; the session side in every mode).

Date: 2026-12-10

---

## Context

[ADR 0009](0009-ssh-key-vault.md) to [ADR 0017](0017-mail-passwords-in-the-vault.md)
made SSH keys, SFTP and email passwords and the server's tokens **unreadable** for
processes of the AgentPier user, but not **unusable** (AGENTPIER-526 kept secrets from
sessions; AGENTPIER-531 is the rest). Each of those ADRs listed "use is not protected":

- The vault did not check who connected. Every process of the AgentPier user could use
  all four sockets of its instance: sign with any key for any host, add and delete
  keys, sign in to SFTP with any stored password through the relay, get a signed-in
  mailbox through the mail relay, use, list, add and remove every token through the
  forwarder, and replace a password or mail record under the same revision with one
  bound to another server.
- A sandbox confines file access, not connecting: sessions with the SSH tools were
  granted the vault's agent and relay sockets and the enrollment folder, and on Linux,
  and on macOS on a profile with network access, a sandboxed session connects to Unix
  sockets it was not granted ([sandbox limitation 7](../sandbox.md#known-limitations)).
- The SSH rules lived where sessions could write them. A session with the SSH tools ran
  the real SSH store in its own process and was granted read-write access to
  `<data>/ssh` (catalog, every session's assignments and management capability, in file
  mode the private keys and password files) and read access to `<data>/sessions`. It
  could assign itself any access, repoint a host, or act as another session.

The owner set the boundary (2026-12-10): sandboxed sessions are kept out; unsandboxed
processes of the same user are not, and this is documented, not solved.

## Alternatives considered

1. **Peer credentials** (`SO_PEERCRED`, `getpeereid`, a caller-pid check) in the vault.
   Every process of the AgentPier user has the same uid, so a uid check tells nothing
   apart; telling a server process from a session by pid needs native code in the vault
   and is racy. Rejected.
2. **A separate OS user for the server (or for sessions).** The only design that also
   keeps unsandboxed processes out. It changes how AgentPier installs and starts
   sessions (a privileged launch across a user boundary, ownership of every profile,
   project folder and runtime). Out of scope; recorded as the way to close the
   remaining limit.
3. **Per-session keys for the vault.** Once sessions no longer talk to the vault (part
   1 below), only the server does, so a key per session would protect nothing more, and
   the vault would have to learn about sessions. Rejected.
4. **The access key in the OS keychain.** Any process of the same user can ask the
   keychain for it, as ADR 0009 found for its own first alternative, and a headless
   Linux server has none. Rejected: a file in the data directory, which no session is
   granted, gives the same protection everywhere.
5. **Only an access key, sessions still on the vault sockets.** Leaves signing and the
   relay open to every session that holds the key. Rejected: the key needs sessions off
   the vault first.
6. **All SSH tool work in the server** (the in-session MCP a thin client), or **remote
   work in the server with local bytes streamed from the session.** Both would also
   enforce the allowed remote folder, but the server is not sandboxed and does not know
   a profile's rules: it would write where the sandbox forbids and give network-blocked
   sessions SFTP; the second also needs a streaming protocol and splits the transfer
   code. Rejected.

## Decision

Two parts on one branch.

### Part 1: sessions ask the server

1. **Capability.** A session with the SSH tools gets a random capability token in its
   own folder `<data>/ssh-tools/<session id>`, granted `allow` because the MCP server
   writes its `ready.json` there. The server keeps only the token's digest, in
   `<data>/ssh/capabilities/<session id>.json`, and trusts nothing else in that folder.
   Folders of the old layout are swept at start.
2. **Management requests.** The in-session MCP builds no store. It sends `session`,
   `list_hosts`, `sftp_connection`, `authorize` and `sign` over the SSH management
   socket; each checks the capability, the session and its current grants. `sign` signs
   only an SSH user-authentication request for an access assigned to the session, with
   that access's user and key (an SFTP access signs with SHA-1 when the server asks for it and has no Legacy switch).
   `sftp_connection` names how to sign in: `sign`, `door` (a password in the vault), or
   the password itself when the password of an assigned access is a file. A private
   key is never handed out. At most 8 pending requests per session and 256 in all.
3. **Relay door.** Plain `sftp`/`scp` and the `sftp_*` tools reach a password in the
   vault through the server's relay door (`relay.sock` beside the management socket):
   first line `<session id>.<token> <access id>` within 5 s, at most 4 connections per
   session and 64 in all, an assignment re-check every 2 s. The door opens the vault's
   relay itself and joins the streams.
4. **Helper and session agent.** The manual helper reads a server-written `helper.json`
   in the session's agent folder and signs in through the session's own SSH agent,
   which also signs for interactive-shell hosts. It needs that agent (OpenSSH 8.9 or
   newer) in both modes.
5. **Grants removed.** No session is granted `<data>/ssh`, `<data>/sessions`, the vault
   enrollment folder, a vault socket or `<data>/vault-access`;
   `tests/unit/ssh-session-grants-guard.test.js` fails when the SSH tools' or the
   session SSH agent's part of a launch, or an in-session entry point, names one of
   them (it does not check the whole launch chain).

### Part 2: the vault asks for the access key (protocol 10)

6. **The key.** One per instance: 32 random bytes as 43 base64url characters in
   `<data>/vault-access/key` (folder 0700, file 0600, owned by the server's user;
   links, other types, owners, modes, lengths and characters are refused; a missing
   folder or file is created). The server creates it, written
   exclusively, when it builds the vault backend of an enrolled instance; `install`
   creates it too when missing, and `export` removes it (as the instance's user,
   never through a link) once the instance is unenrolled. An unusable key folder
   never stops the server: the instance then has no key and the vault notice names
   the folder and the reason.
7. **Registration.** `install` reads each enrolled instance's key as that instance's
   user and writes the SHA-256 digest of the key text as `accessDigest` into the
   enrollment, for every instance whose data directory exists and belongs to its user;
   another instance keeps the digest it had. The vault never holds the key.
8. **Four wire forms**, each compared in constant time against the digest
   (`server/features/ssh/vault-access-wire.js`, shared by vault and server). A
   protocol-9 vault never passes the key on; the server sends keyed forms only to a
   vault that reported protocol 10:
   - agent socket: the extension `access@agentpier.dev` with the key as the first frame,
     pipelined with the request (a protocol-9 vault answers the frame with a failure and
     the request as before, which tells the server its protocol); before it, only
     `version@agentpier.dev` is answered (it gains a last field: whether the instance
     has a digest);
   - relay: a first line `<login> <key>`; the relay then accepts the SSH sign-in only
     for that login, so the door's derived login binds the connection;
   - mail relay: the key as the first word of the request line;
   - forwarder: the key first in the control header's comma list, and as the path
     prefix `/.vault/access/<key>/tokens` of management requests; the vault takes it off
     before anything is forwarded.
9. **Refusals.** A missing or wrong key, or any key for an instance without a digest,
   ends the request: `access-denied` on each socket in its own shape, audited as
   `access-denied` with the socket kind and a count, at most one line a minute per
   socket, never what was sent. The agent socket, the relay and the mail relay close a
   connection without the key after 5 s (the mail relay's request line, up to 192
   bytes, carries the key), the forwarder after its 10 s to the request head.
10. **`VaultAccess`.** One state per instance in the server (key, last protocol, digest
    known, refused, problem) that every vault client uses: the key is sent only to a
    vault of protocol 10, an `access-denied` answer triggers one re-probe and one retry
    for requests that can be replayed. Its states and the vault's protocol feed five
    notice texts: vault older than 9 (files stay files), vault at 9 (does not check
    who uses it yet), key unknown, key refused, key file unusable; each of the last
    four shows the setup command and asks for a page reload after it.
11. **The server's own `ssh`.** OpenSSH cannot send the key, so **Test connection**,
    `ssh_test_host` and the agents' `agentpier_ssh` point `IdentityAgent` at a one-shot
    call agent in a folder no session is granted: one key, one host and user, one
    connection, closed after use and after at most 120 s, at most 32 at once. It signs
    a request with a session-bind only for that host's pinned key. With OpenSSH 8.9 or
    newer it refuses a request without a bind; with an older or undetected OpenSSH,
    which sends none, it signs such a request only for that host's user and key.

## Trust boundary

The vault and the server's sockets answer only a caller that proves itself (apart from
the vault's version answer): the vault accepts only the holder of the access key; the
management socket and the door accept only the holder of a session's capability, for
that session's grants. A sandboxed session can read neither
the key (no grant on `<data>/vault-access` or the data directory) nor another session's
capability, so against a protocol-10 vault it gets nothing from any of the four vault
sockets, even where it can connect to them.

**Not protected, by design:** every unsandboxed process of the AgentPier user (shell
sessions without a profile, the agents' runtimes such as OpenClaw and Hermes, MCP
servers of unsandboxed CLIs, anything else the user runs) can read the access key and
use the vault exactly as the server does, with every key, password and token of the
instance, and can read the SSH store. So can a sandboxed session whose working
directory or profile covers the data directory (a session in the home folder; in a
source checkout the development default `<checkout>/.data`). The access key is as
protected as the data directory, no more. Root, and anyone who can become root without
a password, stay on the vault's side (ADR 0009).

## Consequences

- After updating AgentPier the owner runs the vault's `install` again and reloads the
  page; the server needs no restart, it notices the new protocol at its next vault
  request. Until then the vault stays on protocol 9, the server talks to it without
  the key, everything works as before with the old exposure, and the notice says so
  with the setup command.
- Running sessions with the SSH tools need **Reload & resume** once after the update.
- Backups do not contain the access key, so a restored data directory has no key
  folder; if it starts in vault mode in place of the enrolled one, it makes a new key,
  which the vault refuses until `install` is run again. A moved or copied data
  directory keeps its key folder; it starts in file mode unless its new path is
  enrolled, and a copy shares the original's key.
- A downgrade: an older AgentPier sends no key, so a protocol-10 vault refuses all of
  its requests. Export with this release first, start it once in file mode, then
  install the older release, as the earlier ADRs require.
- `vault.mjs status` shows per instance whether a key is registered and whether the
  running vault knows one.

## Limits that remain

- **Unsandboxed processes** of the AgentPier user use the vault and the SSH store
  (above).
- **The session's own tools enforce the rest.** `sign` is not bound to a host: the
  ssh2 client sends no session-bind, so a signature for an assigned access can be
  presented to another host that accepts the same user and key. The allowed remote
  folder is enforced only by the `sftp_*` tools; neither the server nor the door knows
  it. With a signature, or a password the server hands over, a session can sign in for
  a shell, commands or tunnels, not only SFTP.
- **Protocol 9.** Against a vault not yet updated, nothing of part 2 applies: any
  process that can connect to its sockets, sandboxed sessions included where the
  sandbox does not confine Unix sockets, uses the vault as before, and the relay does
  not bind the door's login (a session admitted for one access can sign in as another
  whose `<access id>.<revision>` it knows).
- **Denial of service.** A process that can connect to a vault socket, a sandboxed
  session where sockets are not confined included, can hold its connections without
  the key and keep the server out without being served: 64 on the agent socket and on
  the mail relay, 16 on the relay, 864 on the forwarder; each unkeyed connection lives
  at most 5 s (agent socket, relay, mail relay) or 10 s (forwarder) but can be
  opened again at once. The same holds for the server's relay door (64). A session can
  likewise hold the connections of the SSH management socket (512; a connection that
  sends no request is closed after about 5 s): the SSH tools of other sessions then
  fail with `SSH_UNAVAILABLE` and their running transfers end as failed, not revoked.
- **The call agent's race.** The call agent takes one connection, not one signature. A
  process of the user that learns its socket path (for example with `lsof` on macOS)
  and connects first can get signatures with that call's key on that connection until
  the server's call ends (at most 120 s). On OpenSSH 8.9 or newer each signature is
  bound to the call's host key; on older OpenSSH there is no bind, and such a signature
  works on any host that accepts that user and key. The server's own `ssh` then fails.
- **A relay refusal of the key** closes the connection before the SSH handshake, like
  a full relay. After such a drop the server asks the vault once (2 s) whether it
  accepts the key: `SSH_VAULT_ACCESS_DENIED` when it does not, `SFTP_BUSY` when it does
  or the check fails.
- **Streams are not retried** after a refusal right after a vault update: an SFTP relay
  connection, a mail connection or a streamed forward fails once.
- **Other session sockets.** A sandboxed session that learns another session's agent,
  gh or door socket path can connect to it where the sandbox does not confine Unix
  sockets ([sandbox limitation 7](../sandbox.md#known-limitations)); the door still
  needs that session's capability.

## Verification

Unit and integration tests run a spawned vault daemon unprivileged: each socket refuses
a missing, wrong or carried-over key and serves the right one, `version` works without
it, the audit has no key, the relay refuses another login (with real OpenSSH), the
forwarder strips the key, a protocol-9 resolver refuses the keyed forms, the server
re-probes once, `install` registers digests, the status states and the notice
(`vault-access*.test.js`, `vault-agent-server.test.js`, `vault-relay.test.js`,
`vault-forwarder-access.test.js`, `vault-mail-relay.test.js`,
`vault-client-access.test.js`, `ssh-call-agent.test.js`, `ssh-vault-status.test.js`,
`ssh-session-relay-openssh.test.js`, `ssh-session-grants-guard.test.js`). The release
candidate is tested on Linux and macOS from inside a sandboxed session against each
vault socket, the SSH store and another session's capability.

## Out of scope

A separate OS user for the server or for sessions, the only way to keep unsandboxed
processes out; enforcing an access's allowed remote folder in the server; binding the
SFTP tools' signatures to a host; peer credential checks in the vault; tombstones for
removed vault revisions; key rotation from the UI; the rules that still lie in
session-writable files (a session's AgentPier-tools grant, the file-mode GitHub
selection and the other findings of the second check), handled in their own change;
and any change to file mode beyond the session side.

This ADR amends the limits of [ADR 0009](0009-ssh-key-vault.md),
[ADR 0010](0010-sftp-passwords-in-the-vault.md),
[ADR 0011](0011-http-tokens-in-the-vault.md) to
[ADR 0017](0017-mail-passwords-in-the-vault.md) that said "use is not protected". The
current protocol (10) is this ADR's.
