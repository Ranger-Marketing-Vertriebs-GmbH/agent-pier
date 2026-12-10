# SSH private keys in a sign-only vault under its own system user

---

Status: accepted; implemented (optional, off until an administrator sets it up).

Date: 2026-12-03

---

## Context

AgentPier manages SSH keys for projects, sessions and agents
([SSH accesses](../ssh-access.md)). Coding CLIs, their shells, agents with shell access
and local MCP servers all run as the same operating-system user as the AgentPier
server. Each managed private key was a plaintext file with mode 0600 under
`<data>/ssh/identities/<keyId>/identity`, so any of those processes could read it with
a plain file read and send it anywhere, by mistake or through prompt injection. A
leaked key stays usable from anywhere until someone replaces it on every host.

The session and agent SSH agents already avoid handing key material to a session: they
sign only for a granted host with a pinned host key
([what the agent signs](../ssh-access.md#what-the-agent-signs)). The gap was the
storage behind them. [SECURITY.md](../../SECURITY.md) and
[ADR 0001](0001-optional-per-session-nono-sandbox.md) describe AgentPier as a trusted
local workspace without encryption at rest, and the nono sandbox is not a boundary
against a hostile CLI; for SSH it even grants the whole `<data>/ssh` store
([sandbox limitation 7](../sandbox.md#known-limitations)).

AgentPier installs without administrator rights: a LaunchAgent on macOS, a systemd user
unit on Linux, or `npm start`.

## Alternatives considered

1. **Encrypt the key files in the server, master key in the OS keychain.** No
   administrator rights and quick to build, but only a hurdle: an agent runs as the
   same user and can ask the keychain itself, and a headless Linux server has no
   keychain, so the master key would again be a file next to the data. Rejected:
   much change for a protection one targeted command defeats.
2. **A vault service under its own system user that only signs.** The key files belong
   to another user, and the service offers no message that returns a private key.
   Holds on macOS and Linux. Costs an administrator step at setup and for vault
   updates, and the key download in the UI goes away. **Chosen.**
3. **Hardware-bound keys** (Secure Enclave, TPM, FIDO). Not exportable by
   construction, but only for newly generated keys of certain types, without import,
   and uneven on Linux. A possible later addition, not a replacement.

## Decision

1. **Two modes per instance.** File mode stays the default and behaves as before.
   Vault mode belongs to one AgentPier instance (one data directory of one user). The
   root-owned file `/etc/agentpier-vault/enrolled.json` says which instances are
   enrolled (`{ version: 1, instances: [{ uid, dataDir, instanceId, socket,
passwordlessSudo, enrolledAt }] }`); nothing in the user-writable data directory
   can switch an enrolled instance back to files. An enrollment file that is not
   root-owned, or that others can write, is ignored.
2. **One key-backend seam.** Everything in the server that touches private-key material
   goes through one interface (`server/features/ssh/key-backend.js`: generate,
   import, sign, remove, has, probe) with a file and a vault implementation. The vault
   backend has no operation that reads a private key; the UI download exists only in
   file mode.
3. **The vault daemon.** A LaunchDaemon on macOS and a systemd system unit on Linux,
   label `dev.agentpier.vault`. Its code and a copy of the Node runtime live in a
   root-owned folder, and it refuses to start when a component above them is
   writable by anyone but root. It starts as root, creates one Unix socket per
   enrolled instance (owned by that instance's user, mode 0600, in a root-owned
   folder), then drops to its own system user (`_agentpier-vault`,
   `agentpier-vault`) before it serves. Keys are files per user and instance in a
   folder only that system user can read.
4. **Protocol.** The socket speaks the SSH agent protocol (list, sign, remove) plus
   the extensions `generate@agentpier.dev`, `import@agentpier.dev` and
   `version@agentpier.dev` (protocol version 1; version 2 adds the SFTP password
   extensions of [ADR 0010](0010-sftp-passwords-in-the-vault.md), version 3 the HTTP
   forwarder of [ADR 0011](0011-http-tokens-in-the-vault.md)). There is no export
   message. Because it is a standard agent, `ssh` and the `ssh2` library use it
   directly.
5. **Policy stays in AgentPier.** The vault is a plain signer that knows no hosts,
   sessions or grants. The session and agent SSH agents, **Test connection**, agents'
   SSH tool, the manual helper and SFTP key sign-in sign through it.
6. **No fallback.** An enrolled instance whose vault does not answer fails SSH and SFTP
   with keys, with a message that names the service.
7. **Setup and the way back are administrator commands** (`scripts/vault.mjs install`,
   `status`, `export`, `remove`). The UI cannot run `sudo`; it shows the install
   command. After setup the server moves every key file into the vault at start,
   proves the vault holds the key, and only then deletes the file; moved keys stay
   marked as created before the vault. `export` is the only way key material leaves
   the vault. A first installation run in a terminal offers the step once
   (`scripts/vault-offer.mjs`, default no, `AGENTPIER_NO_VAULT_PROMPT=1` turns it
   off); it runs the same command on yes and never changes the installation's result
   or exit status. Updates and runs without a terminal never ask.
8. **Audit.** The vault appends one JSON line per signature and per key it generates,
   imports or removes (time, action `sign`, `generate`, `import` or `remove`, the
   enrolled uid of the socket, instance id, key fingerprint) to a log every local user
   can read and only the vault user can write. Listings are not logged.
9. **Own SSH agent switch.** Independent of the mode, **Sessions may use my own SSH
   agent** (on by default) decides whether sessions and the Craft Anything builder
   inherit the owner's `SSH_AUTH_SOCK`. Agents with plain SSH always use their own
   agent's socket, and pipeline verification steps never receive the owner's.

## Trust boundary

The vault separates two operating-system users: the AgentPier user, under which the
server and everything it starts run, and the vault's system user. It protects the
**confidentiality of managed private keys** against processes of the AgentPier user.
It does not protect their **use**: any process of the AgentPier user can connect to
its instance's socket, exactly like the server. Root is on the vault's side of the
boundary, and so is anyone who can become root without a password. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault
protocol 10 the vault serves only callers that send the installation's access key,
which a sandboxed session can read only when its working directory or profile covers the data directory; every unsandboxed process of the AgentPier user,
and a sandboxed session whose working directory or profile covers the data directory,
can read it and use the vault like the server.

## Consequences

- For every key the vault holds, no process of the AgentPier user can read it from
  files or obtain it from the vault. A key marked **Needs attention** is still a file.
- SSH through the session and agent SSH agents and the SFTP tools work as before.
  Installations without the vault are unchanged.
- The private-key download disappears in vault mode. The keys are not in the data
  directory, so a moved, copied or restored data directory has no usable keys until
  they are exported first and the vault is set up again for the new location.
- Setup and vault updates need an administrator. Ordinary AgentPier updates do not,
  unless AgentPier needs a newer vault protocol; the SSH settings then show the
  command.
- Stage instances, source checkouts and tests stay in file mode unless enrolled; tests
  run the daemon unprivileged against a temporary folder and never touch an installed
  vault.

## Limits

The first six were approved by the owner with the design; the others were found while
building.

- A session or agent can still use a key it is granted, as designed.
- Every process of the AgentPier user has the server's user id, so it can ask the
  vault to sign directly and bypass AgentPier's host policy. It cannot obtain the key;
  the misuse ends when the process ends and is recorded in the audit log. Because the
  vault is a standard SSH agent, this takes one `ssh` option
  (`-o IdentityAgent=<socket>`). The same access lets such a process add keys to the
  vault or delete keys from it; each addition and deletion is in the audit log too.
  _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from protocol 10 the option alone is refused: only a process that can read the
  access key (every unsandboxed one, and a sandboxed session whose working directory or profile covers the data directory) can still do this, and the server's own `ssh`
  signs through a one-shot agent of the server.
- On macOS a nono-sandboxed session on a profile with network access can connect to
  the vault socket as well, because macOS does not check Unix-socket connections there
  ([sandbox limitation 7](../sandbox.md#known-limitations)). _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ so can a sandboxed
  session on Linux; from protocol 10 it is refused without the access key, unless its working directory or profile covers the data directory, and can otherwise only hold the socket's connections.
- Root can read the vault, and so can an agent whose user has passwordless `sudo`.
  Setup warns and the SSH settings repeat it; setup is not refused.
- Keys that existed before the vault were readable and may persist in backups,
  snapshots or Time Machine. The vault cannot undo that; the UI recommends replacing
  them.
- The server's code and data directory belong to the AgentPier user. A hostile
  process of that user could alter the server and intercept key text while a key is
  imported. Keys generated inside the vault are not affected by this, but they are by
  the next limit.
- The administrator command and the daemon it installs come from the AgentPier
  installation, which belongs to the AgentPier user. A process of that user that
  changes those files beforehand runs as root the next time an administrator runs
  `install` (also as an update), `export` or `remove`, and can then read every vault
  key, generated ones included. Set the vault up on a fresh installation before agents
  run on the machine, and run the command only from a release you trust: the
  installers check a release's SHA-256 checksum when they download it, but nothing
  checks the installed release folder afterwards.
- In vault mode a sandboxed session with the SSH tools is granted the vault socket and
  read access to the enrollment folder, because the SFTP tools with key sign-in and
  the console helper connect to the vault from inside the session. Such a session can
  use, not read, every vault key of the instance, for any host (in file mode it can
  read every key file through the store grant). _Amended 2026-12-10 (AGENTPIER-531):_
  no session is granted the vault socket or the enrollment folder any more; the SFTP
  tools ask the server to sign (`sign`) and the console helper signs through the
  session's SSH agent ([sandbox limitation 7](../sandbox.md#known-limitations)).
- The sandbox grant on `<data>/ssh` stays, because the SSH MCP server needs the folder
  at start. In vault mode it exposes public keys, and SFTP passwords only while they
  are still files ([ADR 0010](0010-sftp-passwords-in-the-vault.md) moves them into the
  vault). _Amended 2026-12-10 (AGENTPIER-531):_ the grant is gone; the SSH MCP server
  reads only its capability token from the session's own folder and asks the server
  for everything else.
- A vault key without a catalog row (for example after a crash during an import) is
  not swept automatically: a damaged or empty catalog would otherwise delete every
  key. `export` writes such keys to `ssh/vault-export-orphans/`.
- On macOS the vault's key writes use `fsync`, which does not flush the drive cache;
  Node offers no `F_FULLFSYNC`.
- The vault stores keys unencrypted, protected by file ownership only.
- The audit log is bounded: once `audit.log` would pass 8 MiB it becomes `audit.log.1`
  (replacing the older one) and a new `audit.log` starts, so the vault keeps at most
  about 16 MiB of lines and never drops the newest. Any process of an enrolled user can
  add lines (a refused put, a relay sign-in, a refused forwarder request) and can so
  push older lines out of both files; a lasting record needs a copy taken elsewhere.
- The vault is shared by every enrolled instance of the machine. It bounds what one
  client can make it do (64 connections per socket, a 60-second idle timeout, one
  request at a time per connection with a return to the event loop between two
  requests, 32 KiB of key text and at most 16384 RSA bits per import, and per
  instance at most 1000 keys and a key listing of at most 200 KiB), but a process of
  one enrolled user can still keep it busy for the others.

Out of scope of this decision: SFTP passwords (decided in
[ADR 0010](0010-sftp-passwords-in-the-vault.md)), HTTP tokens (Plane API keys,
Telegram channel bot tokens and text-to-speech keys are decided in
[ADR 0011](0011-http-tokens-in-the-vault.md); MCP headers, provider keys and GitHub
tokens are not covered), the secrets store, CLI logins, session capability
tokens, hardware-bound keys, per-use confirmation by the owner, and tooling that
rotates keys on remote hosts. GitHub tokens, provider keys and MCP headers moved into
the vault later ([ADR 0012](0012-github-tokens-in-the-vault.md),
[ADR 0013](0013-model-keys-in-the-vault.md),
[ADR 0015](0015-mcp-headers-in-the-vault.md)).
