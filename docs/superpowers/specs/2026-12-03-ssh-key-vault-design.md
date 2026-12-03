# SSH key vault — design

Status: approved by the owner, 2026-12-03. Working document; delete before the pull
request (lasting guidance moves to `docs/ssh-access.md`, `docs/installation.md`,
`docs/linux.md`, `docs/sandbox.md`, `SECURITY.md` and an ADR).

## Intent

A CLI session runs as the same operating-system user as AgentPier. Today it can read
every managed SSH private key with a plain file read
(`<data>/ssh/identities/<keyId>/identity`, plaintext, mode 0600) and send it anywhere.
The owner's concern is exactly this: an agent, by mistake or through prompt injection,
reads a key and leaks it. A leaked key stays usable from anywhere until someone rotates
it.

The session-side SSH agent already avoids handing key material to a session: it signs
only for a granted host with a pinned host key. The gap is the storage behind it.

The owner chose a vault with a broker: keys are held where an agent cannot read them
and are only ever *used* on its behalf, never handed out.

## Goals

- With the vault set up, no process running as the AgentPier user can obtain SSH
  private-key material: not by reading files, not by asking the vault.
- SSH through the session agent and the SFTP tools keep working unchanged for the user
  and for sessions.
- Installations without the vault keep working exactly as today (soft mode).
- Works on macOS and Linux.

## Non-goals (this stage)

- SFTP passwords, HTTP tokens (MCP headers, provider keys, GitHub, ticket sources),
  the secrets store, CLI logins, session capability tokens. Second stage, own design.
- Per-use confirmation by the owner.
- Hardware-bound keys (Secure Enclave, TPM, FIDO).
- Tooling that rotates keys on remote hosts.
- Preventing *use* of a key by a same-user process while it runs on the machine (see
  Limits).

## Anti-goals

- A silent fallback from the vault to key files. Once the vault is active, a vault
  outage fails SSH visibly.
- A vault whose code or runtime the AgentPier user can modify.
- An update that breaks SSH on installations that did not set up the vault.

## Constraints found in the code

- Signing happens in the server process: `SshAgentRegistry.identity()` reads the key
  file (`server/features/ssh/ssh-agent-registry.js:90`) and `ssh-agent-keys.js:157`
  signs. Policy (granted host, pinned host key, user, key, no forwarding) lives in
  `ssh-agent-policy.js` and stays there.
- The SFTP tools pass the key text to the `ssh2` library
  (`sftp-host-access.js:147`).
- Key generation and import shell out to `ssh-keygen` and write into the store
  (`ssh-keys.js`, `ssh-key-store.js`); `ssh-management.js:363` reads key files when
  registering hosts.
- A sandboxed session with the SSH tools is granted all of `<data>/ssh`
  (`ssh-integration.js:137-147`), recorded as deferred in `docs/sandbox.md`.
- The launch environment allowlist passes the owner's own `SSH_AUTH_SOCK` to sessions
  (`server/lib/clean-environment.js:21`); `ssh-agent-launch.js:40` sets the session
  agent only when the variable is absent.
- `ssh-access-store.js:397` builds an `ssh -i …/identity` command, used by
  `ssh-sessions.js:197` and by agent SSH (`server/features/assistants/agent-ssh.js:352`).
  In vault mode these need a server-internal agent socket backed by the key backend
  instead of an identity file.
- SSH keys are never part of a backup (`docs/backups.md:258`).
- AgentPier installs without administrator rights today: a LaunchAgent on macOS, a
  systemd *user* unit on Linux, or `npm start`. Homebrew and source checkouts exist.
  `sudo` is used only for optional apt packages.
- `SECURITY.md` and ADR 0001 state the current model: trusted local workspace, no
  encryption at rest, the nono sandbox is not a boundary against a hostile CLI.

## Approaches considered

1. **Encrypt in the server process, master key in the OS keychain.** No administrator
   rights, quick to build. Only a hurdle: the agent runs as the same user and can ask
   the keychain itself, and a headless Linux server has no keychain, so the master key
   would again be a file next to the data. Rejected: much change for a protection one
   targeted command defeats.
2. **A vault service under its own system user, sign-only.** Key files belong to
   another user; the service offers no export. Holds on both platforms. Costs a
   one-time administrator step at setup and for vault updates, and the key download in
   the UI goes away. **Chosen by the owner.**
3. **Hardware-bound keys.** Non-exportable by construction, but only for newly
   generated keys of certain types, no import, uneven on Linux. Possible later
   addition, not a replacement.

## Design

### Two operating modes

- **File mode** (today's behaviour): keys in `<data>/ssh/identities`. Default for new
  and existing installations, the only mode for source checkouts and tests.
- **Vault mode**: active once the vault is set up and the keys were moved.

The mode belongs to one AgentPier instance (one data directory), not to the OS user
(author's call). Setup enrolls the instance that ran the command; the vault keeps a
separate key namespace per user and instance. Another instance of the same user, a
stage instance or a source checkout stays in file mode until it is enrolled itself,
and tests never talk to an installed vault. A root-owned enrollment file, not a flag in the user-writable data directory, says
whether an instance is enrolled, so editing local state cannot switch an enrolled
instance back to key files.

The SSH settings show which mode is active. In file mode they show a clear notice that
sessions can read the keys, with a **Set up vault** action. Nothing is blocked in file
mode.

All code that touches private-key material goes through one key-backend interface with
two implementations (file, vault). Operations: generate, import, read public key, sign,
delete, list. There is no "read private key" operation in the interface the vault
backend implements; file-mode-only paths (the UI download) are explicit about that.

### The vault service

- Runs as a dedicated system user (macOS: LaunchDaemon; Linux: systemd system unit).
- Code and its Node runtime are copied at setup into a directory owned by root and not
  writable by the AgentPier user. It must not execute anything from the user-owned
  install root, data directory or PATH.
- Stores keys in a directory only the vault user can read, separated per calling
  user ID.
- Listens on one Unix socket per enrolled instance, owned by that instance's user and
  protected by file permissions so that only that user can connect (author's call: no
  native peer-credential addon in the root-owned vault). The daemon starts as root to
  create the sockets and drops to the vault user before it serves anything.
- Speaks the SSH agent protocol (list, sign, remove) with extensions for generate,
  import and version (planning decision), so `ssh` and the `ssh2` library can use it
  directly. No message returns private-key material.
- The protocol is versioned. The vault stays small so that ordinary AgentPier updates
  do not need to touch it.
- Writes one audit record per signature (time, caller user ID, key ID, key
  fingerprint) to a log the AgentPier user can read but not modify. This stage only
  writes the log and documents where it is; showing it in the UI or matching it against
  the server's own SSH audit is not part of this stage (author's call).

Policy stays in the server. The vault is a plain signer; it does not know hosts,
sessions or grants.

### Using keys

- Session agent: unchanged for the session. Where the server signed with key text, it
  asks the key backend to sign.
- SFTP tools: authenticate through the key backend's signing instead of passing key
  text to `ssh2` (ssh2 supports agent-based authentication; how exactly is the
  builder's call).
- Generate: in vault mode the key pair is created inside the vault; only the public
  key comes back.
- Import: key text goes into the vault. The source file the user or agent pointed at
  is not AgentPier's and is left alone.
- UI key download: not available in vault mode; the UI says why and names the
  administrator command. Unchanged in file mode.

### Setup, update, removal

- The UI cannot run `sudo`. **Set up vault** shows a terminal command; the guides
  name the same command, also for Homebrew installations. The installers do not offer
  it (planning found they never prompt and hand over without a shell step afterwards).
  Setup is always optional and never fails an installation.
- Setup checks whether the AgentPier user can run `sudo` without a password. If so it
  warns, and the SSH settings repeat the warning: an agent could then become root and
  read the vault. Setup is not refused (author's call); `SECURITY.md` records the
  limit.
- After setup AgentPier moves every key into the vault, verifies each by comparing
  public keys, then deletes the files. The move is resumable and never leaves a key in
  neither place.
- Moved keys are marked "created before the vault" in the SSH settings with a
  recommendation to replace them: they were readable until then and may persist in
  snapshots or Time Machine. No rotation tooling.
- A vault update needs the administrator command again. When the server needs a newer
  protocol than the installed vault offers, the UI shows the command; the installed
  vault keeps serving until then.
- An administrator command exports keys back to file mode and removes the vault. This
  is the only way key material leaves the vault.
- Vault unreachable in vault mode: SSH and SFTP fail with a clear, translated message
  that names the service. No fallback to files.

### Changes that ride along

- The owner's own `SSH_AUTH_SOCK` gets a switch in the SSH settings: "Sessions may use
  my own SSH agent" (owner decision 2026-12-03). Default on, for existing and new
  installations, so no update changes behaviour. Off: the variable is not passed and
  the session agent's socket is always set. The switch applies to sessions started
  after the change. The vault notice recommends switching it off and says why: a
  session can use, not read, whatever keys the personal agent holds, for any host.
  The switch is independent of the mode and available in file mode too. It needs
  German and English texts and a search index entry.
- The sandbox grant on `<data>/ssh` stays as it is (planning found that the SSH MCP
  server still needs the folder at start). In vault mode it no longer exposes private
  keys, only public ones; it still exposes SFTP passwords, which the second stage
  covers. `docs/sandbox.md` is updated to say so.

## Limits (stated to the owner and accepted)

- A session can still *use* a key it is granted, as designed.
- Every process of the AgentPier user has the same user ID as the server, so it can
  ask the vault to sign directly and bypass the server's host policy. It cannot
  obtain the key; misuse ends when the process ends and is recorded in the vault's
  audit log. Because the vault is a standard SSH agent, this takes one `ssh` option.
- On macOS a nono-sandboxed session with network access can connect to the vault
  socket too (macOS does not check sockets there, `docs/sandbox.md`).
- Keys that existed before the vault were exposed; the vault cannot undo that.
- An administrator (root) can read the vault, and so can an agent whose user has
  passwordless `sudo`.
- The server's own code and data directory belong to the AgentPier user. A hostile
  same-user process could alter the server and intercept key text at the moment a key
  is imported. Keys generated inside the vault are not affected.

## Left to the builder

- Names: system user, service label, install path, command name, socket path.
- How the system user is created on macOS and on Linux, and the systemd hardening.
- Wire format of the socket protocol and storage layout inside the vault.
- How the root-owned Node runtime is provisioned and kept current.
- How the move tracks progress and resumes.
- How SFTP signs through the backend with `ssh2`.
- Test strategy for the service without real root in CI (the vault must be runnable
  unprivileged against a temporary directory for tests).
- UI placement and wording within `docs/ui-guide.md`, German and English catalogs,
  search index entries for the new action, live topic for the mode.

## Documentation the change touches

`docs/ssh-access.md`, `docs/installation.md`, `docs/linux.md`, `docs/sandbox.md`,
`docs/architecture.md`, `SECURITY.md`, `README.md`, `README.de.md`, the session SSH
hint text (`ssh-hook.js`, which mentions the UI key download), and a new ADR for the
vault and its trust boundary.
