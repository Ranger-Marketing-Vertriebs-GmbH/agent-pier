# SSH Key Vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep managed SSH private keys in a vault service under its own system user
that only signs, so no process of the AgentPier user can read them; installations
without the vault keep today's key files.

**Architecture:** A small daemon (`vault/`) starts as root, binds one Unix socket per
enrolled instance, drops to its own user and speaks the SSH agent wire protocol
(sign, list, remove) plus two extensions (generate, import). The server gets one key
backend with two implementations (file, vault). Because the vault is an SSH agent,
`ssh -o IdentityAgent=…` and `ssh2`'s `agent` option use it directly; the session
agent forwards its already-authorized sign requests to it.

**Tech Stack:** Node.js ES modules, `node:net`, `ssh2` 1.17.0 (already a dependency),
launchd LaunchDaemon, systemd system unit, `node:test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-03-ssh-key-vault-design.md`

## Global Constraints

- Branch `feat/ssh-key-vault`, worktree `.worktrees/ssh-key-vault`; parts A–F are
  stacked commits on this one branch, reviewed per part, one pull request.
- File mode must behave exactly as today. Every existing SSH test passes unchanged
  unless a task names the test it changes.
- No silent fallback: an enrolled instance whose vault is unreachable fails SSH and
  SFTP with a translated message.
- The vault must not load code, a runtime or libraries from a path the AgentPier user
  can write.
- No operation on the vault socket returns private-key material.
- Source files stay under 600 lines (`npm run check:structure`).
- UI text: German and English catalogs with matching keys, `npm run i18n:confirm`,
  components and tokens from `docs/ui-guide.md` only.
- Tests never touch an installed vault, the default tmux server or real user data;
  the daemon runs unprivileged against a temporary directory.
- Delete this plan and the spec before the pull request opens.

Fixed names (all tasks use these):

| Thing | Value |
| --- | --- |
| Service label | `dev.agentpier.vault` |
| System user / group | macOS `_agentpier-vault`, Linux `agentpier-vault` |
| Code directory (root-owned) | macOS `/Library/PrivilegedHelperTools/dev.agentpier.vault/`, Linux `/usr/local/libexec/agentpier-vault/` |
| Key state (vault user, 0700) | macOS `/var/db/agentpier-vault/`, Linux `/var/lib/agentpier-vault/` |
| Enrollment file (root-owned, 0644) | `/etc/agentpier-vault/enrolled.json` |
| Socket (owner: enrolled user, 0600, in root-owned 0755 dir) | `/var/run/agentpier-vault/<uid>-<instanceId>.sock` |
| Audit log (vault user, 0644) | `<state>/audit.log` |
| Extensions | `generate@agentpier.dev`, `import@agentpier.dev`, `version@agentpier.dev` |
| Protocol version | `1` |
| Command | `scripts/vault.mjs` (`npm run vault -- <install\|status\|export\|remove>`) |
| Test overrides | env `AGENTPIER_VAULT_ENROLLMENT` (path of the enrollment file) |

`enrolled.json` is `{ version: 1, instances: [{ uid, dataDir, instanceId, socket,
passwordlessSudo, enrolledAt }] }`; `dataDir` is a real path.

## Review Focus

1. The vault stops (crash, `launchctl bootout`) while sessions run: `ssh` in a session
   fails with the translated "vault unreachable" message, and works again after the
   vault restarts without restarting the session. → Task C1.
2. The move is interrupted (server killed) after some keys were imported: the next
   start finishes it; no key ends up in neither place; a key already in the vault is
   not imported twice. → Task D1.
3. A key file whose public half does not match the catalog row: it is not moved, not
   deleted, the key is shown as needing attention, other keys still move. → Task D1.
4. An RSA key on a host marked legacy (SHA-1 `ssh-rsa`): signs through the vault as it
   does from a file; on a non-legacy host it is refused before the vault is asked.
   → Task C1.
5. A second instance of the same user (stage, checkout) on a machine with an enrolled
   instance: stays in file mode and cannot list the first instance's keys through its
   own backend. → Task B3.

## File Structure

```
vault/                              daemon, self-contained (no import from server/ or web/)
  main.mjs                          argument parsing, bind, drop privileges, serve
  agent-server.mjs                  one socket: agent protocol + extensions
  key-files.mjs                     store and read keys under the state directory
  audit.mjs                         append one line per signature
  manifest.json                     files copied to the code directory (see A3)
server/features/ssh/
  key-backend.js                    createKeyBackend(), the interface doc
  key-backend-file.js               today's files
  key-backend-vault.js              vault client
  vault-client.js                   agent-protocol client over a Unix socket
  vault-enrollment.js               reads enrolled.json, answers the instance's mode
  vault-move.js                     moves file keys into the vault
  vault-status.js                   value for the route and the live topic
scripts/
  vault.mjs                         install | status | export | remove
  vault-service.mjs                 renders the LaunchDaemon and the systemd unit
  vault-runtime.mjs                 copies and verifies the root-owned runtime
web/features/ssh/
  SshVaultNotice.jsx                mode notice, setup dialog, sudo warning
  useSshVault.js                    live value
```

---

## Part A — The vault daemon

### Task A1: Key files and audit

**Files:**
- Create: `vault/key-files.mjs`, `vault/audit.mjs`
- Test: `tests/unit/vault-key-files.test.js`

**Interfaces:**
- Produces:
  - `new KeyFiles({ root })` — `root` is one instance's folder
    (`<state>/<uid>/<instanceId>`), created 0700.
  - `keyFiles.put(keyText: string): { blob: Buffer, publicKey: string }` — stores an
    unencrypted private key (OpenSSH or PEM) under the SHA-256 hex of its public blob;
    putting the same key again returns the same result and writes nothing.
  - `keyFiles.read(blob: Buffer): string | null`, `keyFiles.list(): { blob, publicKey }[]`,
    `keyFiles.remove(blob: Buffer): boolean`.
  - `appendAudit(file: string, { uid, instanceId, fingerprint }): void` — one JSON line
    with an ISO `time`.

- [ ] **Step 1: Write failing tests**

```js
test("put stores a key once and returns its public half", ...)
// put(ed25519Text) twice -> equal blobs, one file, mode 0o600
test("put refuses an encrypted or malformed key", ...)
// throws { code: "VAULT_KEY_UNSUPPORTED" }, nothing written
test("read, list and remove address keys by public blob", ...)
test("appendAudit writes one parseable line per call", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/vault-key-files.test.js` — fails: module missing.
- [ ] **Step 3: Implement.** Parse with `ssh2`'s `utils.parseKey`; accept the same key
  types as `server/features/ssh/ssh-agent-keys.js` (`ssh-ed25519`, `ssh-rsa`,
  `ecdsa-sha2-nistp256/384/521`).
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Commit** `feat: add the vault's key files and audit log`.

### Task A2: Agent server

**Files:**
- Create: `vault/agent-server.mjs`
- Modify: `server/features/ssh/ssh-agent-keys.js`, `ssh-agent-protocol.js`,
  `ssh-agent-shared.js` only if they import anything outside these three files and
  `ssh2` (they must stay copyable, see A3)
- Test: `tests/unit/vault-agent-server.test.js`

**Interfaces:**
- Consumes: `KeyFiles`, `appendAudit` (A1); `signUserauth`, `WireReader`, `wireString`
  from the three server modules above.
- Produces: `serveVault({ server: net.Server, keyFiles, auditFile, uid, instanceId })`
  — handles agent messages on every connection:
  - `REQUEST_IDENTITIES` (11) → all keys, comment empty.
  - `SIGN_REQUEST` (13) → signature for a stored blob, flags honoured like
    `signUserauth(..., { allowSha1: true })`; unknown blob → failure. One audit line
    per signature.
  - `REMOVE_IDENTITY` (18) → success or failure.
  - `EXTENSION` (27) `generate@agentpier.dev` → creates an Ed25519 key, replies
    `EXTENSION_RESPONSE` with the public key line.
  - `EXTENSION` `import@agentpier.dev` (string: key text) → public key line.
  - `EXTENSION` `version@agentpier.dev` → uint32 `1`.
  - Everything else, including `ADD_IDENTITY` and `REMOVE_ALL_IDENTITIES` → failure.
  - Message size limit 256 KiB; a larger frame closes the connection.

- [ ] **Step 1: Write failing tests** against a server on a temporary socket:

```js
test("ssh-add -L lists a generated key and ssh-keygen verifies its signature", ...)
// OpenSSH itself is the client: SSH_AUTH_SOCK=<sock> ssh-add -L; then
// ssh-keygen -Y sign with the agent key, ssh-keygen -Y verify succeeds
test("import returns the public key and never the private key", ...)
// every reply buffer of the connection contains no byte run of the key text
test("no message returns private material", ...)
// property test (fast-check): random frames of every message type 1..255 ->
// replies never contain the stored private key bytes
test("RSA honours the SHA-2 flags and signs SHA-1 with flags 0", ...)
test("each signature appends one audit line", ...)
test("an oversized frame closes the connection", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/vault-agent-server.test.js` — fails.
- [ ] **Step 3: Implement.** Generate with `ssh-keygen` at the absolute path
  `/usr/bin/ssh-keygen` into a 0700 temporary folder inside the state directory, then
  `put` and remove the temporary files.
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Commit** `feat: add the vault's agent server`.

### Task A3: Daemon entry and manifest

**Files:**
- Create: `vault/main.mjs`, `vault/manifest.json`
- Test: `tests/integration/vault-daemon.test.js`, `tests/unit/vault-manifest.test.js`

**Interfaces:**
- Produces: `node vault/main.mjs --enrollment <file> --state <dir> --run-dir <dir>
  [--user <name>] [--no-drop]`
  - Reads the enrollment file, binds one socket per instance, `chown`s it to the
    instance's uid with mode 0600, then `setgid`/`setuid` to `--user` and only then
    accepts connections. `--no-drop` (tests) skips chown and the drop.
  - Refuses to start when it runs as root and its own file, the runtime
    (`process.execPath`) or any directory above them is writable by a non-root user.
  - `SIGHUP` re-reads the enrollment file: after a drop it cannot bind new sockets, so
    it exits 0 and the service manager restarts it.
- `manifest.json`: `{ "files": [...], "modules": ["ssh2", "asn1", "bcrypt-pbkdf",
  "safer-buffer", "tweetnacl"] }` — `files` lists `vault/*.mjs` and the three
  `server/features/ssh/ssh-agent-*.js` modules A2 imports.

- [ ] **Step 1: Write failing tests**

```js
// integration: start with --no-drop and a two-instance enrollment file
test("serves each instance from its own socket and key folder", ...)
// a key generated through socket A is absent from REQUEST_IDENTITIES on socket B
test("exits 0 on SIGHUP", ...)
// unit
test("the manifest covers every import the daemon reaches", ...)
// walk imports from vault/main.mjs; every local file is in files, every bare
// specifier is node:* or in modules (including transitive requires of ssh2)
test("the daemon imports nothing from server/ or web/ outside the manifest", ...)
```

- [ ] **Step 2: Run** both tests — fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both tests — pass.
- [ ] **Step 5: Commit** `feat: add the vault daemon entry point`.

---

## Part B — Key backend in the server (no behaviour change yet)

### Task B1: Backend interface and file backend

**Files:**
- Create: `server/features/ssh/key-backend.js`, `server/features/ssh/key-backend-file.js`
- Modify: `server/features/ssh/ssh-agent-socket.js:296-330`,
  `server/features/ssh/ssh-agent-registry.js:89-96,158`
- Test: `tests/unit/key-backend-file.test.js`; existing `ssh-agent-socket.test.js`,
  `ssh-agent-registry.test.js` adapted to the new option

**Interfaces:**
- Produces (both backends):

```js
backend.mode                      // "file" | "vault"
backend.agentSocket               // string | null — an SSH agent serving this instance's keys
await backend.generate()          // { publicKey }           (vault only in file mode: throws)
await backend.import(keyText)     // { publicKey }
await backend.sign(key, data, flags, { allowSha1, keyBlob })   // Buffer, as signUserauth
await backend.remove(key)         // void
await backend.has(key)            // boolean
// key: { id, publicKey } — a catalog key row
```

- `SessionAgentSocket` takes `sign(keyId, data, flags, options): Promise<Buffer>` in
  place of `readIdentity`; `SshAgentRegistry` takes `keyBackend` and `keys(): rows`
  and passes `sign`.
- The file backend's `sign` is today's `signUserauth(readFile, …)`; `agentSocket` is
  `null`; `generate`/`import` throw (the key store keeps its own file path, B2).

- [ ] **Step 1: Write failing tests**

```js
test("file backend signs like signUserauth for ed25519, ecdsa and rsa", ...)
test("file backend refuses a key file whose public half differs from keyBlob", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/key-backend-file.test.js` — fails.
- [ ] **Step 3: Implement**, then switch socket and registry to `sign`.
- [ ] **Step 4: Run** `node --test tests/unit/key-backend-file.test.js
  tests/unit/ssh-agent-socket.test.js tests/unit/ssh-agent-registry.test.js
  tests/integration/session-ssh-agent.test.js` — pass.
- [ ] **Step 5: Commit** `refactor: sign session agent requests through a key backend`.

### Task B2: Vault client and vault backend

**Files:**
- Create: `server/features/ssh/vault-client.js`, `server/features/ssh/key-backend-vault.js`
- Test: `tests/integration/key-backend-vault.test.js` (starts `vault/main.mjs --no-drop`)

**Interfaces:**
- Consumes: the daemon (A3).
- Produces:
  - `new VaultClient({ socket, timeoutMs = 5000 })` with `identities()`,
    `sign(blob, data, flags)`, `remove(blob)`, `generate()`, `importKey(text)`,
    `version()`; one connection per call. A refused or missing socket throws
    `codedError("SSH_VAULT_UNREACHABLE")`; an agent failure reply throws
    `codedError("SSH_VAULT_REFUSED")`.
  - `createVaultBackend({ socket })` — the B1 interface, `mode: "vault"`,
    `agentSocket: socket`. `sign` refuses SHA-1 itself unless `allowSha1` (the vault
    follows the flags) and requires `keyBlob`.

- [ ] **Step 1: Write failing tests**

```js
test("generate, sign, has and remove round-trip through the daemon", ...)
test("sign with flags 0 on an RSA key throws SSH_AGENT_LEGACY unless allowSha1", ...)
test("a stopped daemon throws SSH_VAULT_UNREACHABLE and a restarted one serves again", ...)
```

- [ ] **Step 2: Run** `node --test tests/integration/key-backend-vault.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Commit** `feat: add the vault key backend`.

### Task B3: Enrollment decides the mode

**Files:**
- Create: `server/features/ssh/vault-enrollment.js`
- Modify: `server/features/ssh/key-backend.js`; the place that constructs
  `SshAgentRegistry` and `SshKeyStore` (find with
  `grep -rn "new SshAgentRegistry\|new SshKeyStore" server`)
- Test: `tests/unit/vault-enrollment.test.js`

**Interfaces:**
- Produces:
  - `readEnrollment({ dataDir, file = process.env.AGENTPIER_VAULT_ENROLLMENT ??
    "/etc/agentpier-vault/enrolled.json", uid = process.getuid() })` →
    `{ instanceId, socket, passwordlessSudo } | null`. It matches `uid` and the real
    path of `dataDir`. It trusts the file only when it and its directory are owned by
    root and not group- or world-writable (skipped when the env override is set).
  - `createKeyBackend({ dataDir })` → vault backend when enrolled, else file backend.

- [ ] **Step 1: Write failing tests**

```js
test("an instance with a matching uid and data directory is enrolled", ...)
test("another data directory of the same user is not enrolled", ...)   // Review Focus 5
test("a symlinked data directory matches by real path", ...)
test("a missing or malformed file means file mode", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/vault-enrollment.test.js` — fails.
- [ ] **Step 3: Implement** and wire the backend into the server's composition.
- [ ] **Step 4: Run** `node --test tests/unit/vault-enrollment.test.js` and
  `npm run test:integration` — pass.
- [ ] **Step 5: Commit** `feat: pick the SSH key backend from the vault enrollment`.

---

## Part C — Everything that used key files, in vault mode

### Task C1: Session agent, server `ssh`, SFTP

**Files:**
- Modify: `server/features/ssh/ssh-access-store.js:380-400` (`connection()`),
  `server/features/ssh/sftp-host-access.js:143-148`,
  `server/features/sftp/sftp-client.js:44-46`
- Create: `server/lib/i18n/de/…` and `en/…` entry `ssh.vaultUnreachable` (follow the
  existing server catalog layout), `server/features/ssh/ssh-errors.js` mapping
- Test: `tests/integration/ssh-vault-consumers.test.js`

**Interfaces:**
- Consumes: `backend.mode`, `backend.agentSocket`, `backend.sign` (B1–B3).
- Produces, in vault mode only:
  - `connection()` replaces `-i ../../identities/<id>/identity` with
    `-o IdentityAgent=<backend.agentSocket>` and `-i ../../identities/<id>/identity.pub`
    (`IdentitiesOnly=yes` stays, so `ssh` asks the agent for exactly that key).
  - `sftpConnection()` returns `{ agent: { socket, publicKey } }` instead of
    `privateKey`; `authMethods` builds `{ type: "agent", username, agent }` with an
    `ssh2` `BaseAgent` that offers only the key whose public blob matches.
  - `SSH_VAULT_UNREACHABLE` surfaces as HTTP 503 with `ssh.vaultUnreachable`
    ("The key vault is not running. Start the service dev.agentpier.vault." /
    German equivalent) in routes, MCP tool results and the session agent's denial
    code.

- [ ] **Step 1: Write failing tests** against a local `sshd` fixture (reuse the one in
  `tests/integration/session-ssh-agent.test.js`) and the unprivileged daemon:

```js
test("a session signs in through the session agent with a vault key", ...)
test("the server's own ssh connection uses the vault as identity agent", ...)
test("SFTP signs in with the vault key and offers only that key", ...)
// the vault holds three keys; the sshd fixture allows MaxAuthTries 1
test("a legacy RSA host signs with SHA-1, a normal host refuses before the vault", ...)
// Review Focus 4: the vault's audit log has no line for the refused request
test("a stopped vault fails ssh with vaultUnreachable; a restarted one works without a new session", ...)
// Review Focus 1
```

- [ ] **Step 2: Run** `node --test tests/integration/ssh-vault-consumers.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test plus `node --test tests/unit/ssh-access.test.js
  tests/integration/assistant-ssh-execute.test.js` — pass.
- [ ] **Step 5: Commit** `feat: use the vault for session, server and SFTP sign-in`.

### Task C2: Generate, import, delete, download

**Files:**
- Modify: `server/features/ssh/ssh-key-store.js` (`prepare`, `publishKey`,
  `cleanupIdentity`, `openPrivate`), `server/features/ssh/ssh-keys.js`
  (`prepareIdentity`), `server/features/ssh/ssh-management.js:363-378`,
  `server/http/routes/ssh.js:73-90`, `server/features/ssh/ssh-hook.js:41`
- Test: `tests/unit/ssh-key-store-vault.test.js`

**Interfaces:**
- Consumes: `backend.generate`, `backend.import`, `backend.remove`.
- Produces, in vault mode:
  - `prepare()` gets the public key from the backend and writes only
    `identity.pub`; a prepared key that is never published is removed from the vault
    by `cleanup()`.
  - `cleanupIdentity()` also calls `backend.remove`.
  - `openPrivate()` throws `problem(serverMessages.ssh.keyInVault, 409)` with code
    `SSH_KEY_IN_VAULT`; the download route answers 409 and emits no
    `ssh.key.exported`.
  - `ssh_import_key`'s duplicate check compares public keys instead of reading
    identity files.
  - The session start hint drops "private-key download is available in the AgentPier
    UI" in vault mode.

- [ ] **Step 1: Write failing tests**

```js
test("a generated key leaves no private file anywhere under the data directory", ...)
// walk dataDir after create(): no file contains "PRIVATE KEY"
test("an imported key is signable and its staging folder holds no private file", ...)
test("an abandoned preparation removes the key from the vault", ...)
test("removing a key removes it from the vault", ...)
test("download answers 409 SSH_KEY_IN_VAULT", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/ssh-key-store-vault.test.js` — fails.
- [ ] **Step 3: Implement.** New server messages `ssh.keyInVault` in German and English.
- [ ] **Step 4: Run** the test plus `node --test tests/unit/ssh-key-store.test.js
  tests/unit/ssh-management.test.js tests/unit/ssh-import.test.js` — pass.
- [ ] **Step 5: Commit** `feat: create, import and delete SSH keys in the vault`.

---

## Part D — Moving existing keys

### Task D1: The move

**Files:**
- Create: `server/features/ssh/vault-move.js`
- Modify: the server start sequence where the SSH stores are created (before the
  session agents start); `server/features/ssh/ssh-key-store.js` (`project()` adds
  `preVault`, `needsAttention`)
- Test: `tests/integration/vault-move.test.js`

**Interfaces:**
- Consumes: vault backend, `SshKeyStore`/catalog.
- Produces: `await moveKeysToVault({ keyStore, backend, log })` →
  `{ moved: string[], kept: string[] }`. Per key, in this order:
  1. no `identity` file → skip;
  2. `backend.import(text)`; public key differs from the row → `backend.remove`, mark
     `needsAttention: true`, keep the file, continue;
  3. write `preVault: true` to the row;
  4. delete `identity`, then the legacy copies `keys/<hostId>/identity` of
     `legacyHostIds`. `identity.pub` stays.
  Runs at every start in vault mode, so an interrupted run finishes. Key rows expose
  `preVault` and `needsAttention` through `project()`.

- [ ] **Step 1: Write failing tests**

```js
test("every key file moves, signs through the vault afterwards and is gone from disk", ...)
test("a run killed between import and delete finishes on the next start", ...)
// Review Focus 2: simulate by importing key 1 by hand first; the run deletes the
// file, imports nothing twice (the vault lists each key once)
test("a key file that does not match its row stays and is flagged", ...)   // Review Focus 3
test("legacy keys/<hostId>/identity copies are removed", ...)
test("file mode never calls the move", ...)
```

- [ ] **Step 2: Run** `node --test tests/integration/vault-move.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Commit** `feat: move existing SSH keys into the vault`.

---

## Part E — Setup command

### Task E1: Service files and runtime copy

**Files:**
- Create: `scripts/vault-service.mjs`, `scripts/vault-runtime.mjs`
- Test: `tests/unit/vault-service.test.js`, `tests/unit/vault-runtime.test.js`

**Interfaces:**
- Produces:
  - `renderLaunchDaemon({ node, main, enrollment, state, runDir, user })` → plist
    text for `/Library/LaunchDaemons/dev.agentpier.vault.plist` (`RunAtLoad`,
    `KeepAlive`, no `UserName`: the daemon drops itself).
  - `renderSystemdUnit(sameOptions)` → unit text for
    `/etc/systemd/system/dev.agentpier.vault.service` (`Restart=always`,
    `NoNewPrivileges=yes`, `ProtectHome=yes`, `PrivateTmp=yes`).
  - `copyRuntime({ projectDir, target, node = process.execPath, run })` — copies the
    Node binary, the manifest's files and modules into `target`, all `root`-owned,
    0755/0644. Then `verifyRuntime({ target, node, run })` throws
    `VAULT_RUNTIME_UNSAFE` when the binary loads a library (`otool -L` / `ldd`) from a
    path that is not root-owned or is writable by others; the message names the
    library and asks for an official Node.js build.

- [ ] **Step 1: Write failing tests**

```js
test("the plist and the unit quote paths with spaces, quotes, $ and %", ...)
// same cases as the existing service tests for scripts/service.mjs
test("copyRuntime copies exactly the manifest", ...)        // injected runner, temp dirs
test("verifyRuntime refuses a library in a user-writable path", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/vault-service.test.js
  tests/unit/vault-runtime.test.js` — fail.
- [ ] **Step 3: Implement** with an injected command runner like `scripts/service.mjs`.
- [ ] **Step 4: Run** the tests — pass.
- [ ] **Step 5: Commit** `feat: render the vault service and copy its runtime`.

### Task E2: `vault.mjs` install, status, export, remove

**Files:**
- Create: `scripts/vault.mjs`
- Modify: `package.json` (script `"vault": "node scripts/vault.mjs"`),
  `scripts/install.sh` / `scripts/install-bootstrap.sh` (offer, see below)
- Test: `tests/unit/vault-command.test.js`

**Interfaces:**
- Consumes: E1.
- Produces (all need root except `status`; each refuses without it and prints the
  `sudo` line):
  - `install --user <name> --data-dir <path>`: create the system user and group if
    missing (macOS `dscl`/`sysadminctl`, Linux `useradd --system`), create state and
    run directories, copy and verify the runtime, add or keep the instance in
    `enrolled.json` (new random `instanceId`), record `passwordlessSudo` (does
    `sudo -n true` succeed for `<name>`), write the service file, load or restart the
    service, wait until the socket answers `version`, then restart the AgentPier user
    service hint: print "Restart AgentPier to move the keys." Running it again
    updates the runtime and keeps the enrollment (this is the vault update).
  - `status`: prints mode, protocol version of the installed vault, enrollment.
  - `export --data-dir <path>`: writes each key of the instance back to
    `<data>/ssh/identities/<keyId>/identity` (owner: the user, 0600; the key ID comes
    from the catalog row with the same public key), removes the instance from
    `enrolled.json` and its keys from the state directory, signals the daemon.
  - `remove`: refuses while any instance is enrolled; otherwise unloads the service
    and deletes code, state, run directory, service file and system user.
  - The installer scripts ask "Set up the key vault now? (needs administrator
    rights)" only when stdin is a terminal; "no" and any failure leave the
    installation successful.

- [ ] **Step 1: Write failing tests** with an injected runner and temporary roots:

```js
test("install writes the enrollment, the service file and the runtime", ...)
test("install twice keeps the instance id", ...)
test("install records passwordless sudo", ...)
test("export restores key files with the catalog's key ids and unenrolls", ...)
test("remove refuses while an instance is enrolled", ...)
test("every subcommand except status refuses without root", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/vault-command.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Verify by hand on macOS** in a disposable data directory:
  `sudo node scripts/vault.mjs install --user "$USER" --data-dir <tmp>`, start a server
  on that directory, create a key, `ls <tmp>/ssh/identities/*/` shows only
  `identity.pub`, `sudo -u "$USER" cat /var/db/agentpier-vault` is refused; then
  `export` and `remove`. Record the output in the pull request. Linux: the same in a
  VM or container with systemd, or state plainly in the pull request that it was not
  run.
- [ ] **Step 6: Commit** `feat: add the vault setup command`.

---

## Part F — Product surface

### Task F1: Vault status route and live topic

**Files:**
- Create: `server/features/ssh/vault-status.js`
- Modify: `server/http/routes/ssh.js`, `server/features/ssh/live-topics.js`,
  `docs/architecture.md` (Live channel topic list)
- Test: `tests/unit/vault-status.test.js`

**Interfaces:**
- Produces: `GET /api/ssh-vault` and live topic `ssh.vault` (owner only), value

```js
{
  mode: "file" | "vault",
  reachable: boolean,          // vault mode: does version() answer
  updateNeeded: boolean,       // installed protocol < 1 the server needs
  passwordlessSudo: boolean,
  setupCommand: string,        // sudo "<node>" "<projectDir>/scripts/vault.mjs" install --user "<name>" --data-dir "<dataDir>"
  keysNeedingAttention: number,
}
```

  The topic is signalled after the move and whenever a sign call changes
  `reachable`.

- [ ] **Step 1: Write failing tests** for the value in file mode, vault mode, an
  unreachable vault, and shell quoting of `setupCommand` with spaces and quotes.
- [ ] **Step 2: Run** `node --test tests/unit/vault-status.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test — passes.
- [ ] **Step 5: Commit** `feat: report the SSH vault status`.

### Task F2: "Sessions may use my own SSH agent" switch

**Files:**
- Modify: `server/features/settings/preferences.js` (boolean
  `sessionsUseOwnSshAgent`, default `true`, like the existing booleans),
  `server/lib/clean-environment.js:9-36`, `server/features/ssh/ssh-agent-launch.js:33-42`,
  the session launch path that calls `cleanEnvironment()` for CLIs
- Test: `tests/unit/own-ssh-agent-switch.test.js`

**Interfaces:**
- Produces: `cleanEnvironment({ ownSshAgent = true })` omits `SSH_AUTH_SOCK` when
  `false`; `withAgentEnvironment(launch, details, { tool, inherited, ownSshAgent })`
  sets `env.SSH_AUTH_SOCK = details.socketPath` unconditionally when `false`. Applies
  to sessions launched after the change. Tool installers and other
  `cleanEnvironment()` callers are unchanged.

- [ ] **Step 1: Write failing tests**

```js
test("on: a session keeps the owner's SSH_AUTH_SOCK", ...)             // today's behaviour
test("off: a session with SSH hosts gets the session agent's socket", ...)
test("off: a session without SSH hosts has no SSH_AUTH_SOCK", ...)
test("the default is on", ...)
```

- [ ] **Step 2: Run** `node --test tests/unit/own-ssh-agent-switch.test.js` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test plus `node --test tests/unit/launch-preferences.test.js` — pass.
- [ ] **Step 5: Commit** `feat: let the owner keep their own SSH agent out of sessions`.

### Task F3: SSH settings UI

**Files:**
- Create: `web/features/ssh/SshVaultNotice.jsx`, `web/features/ssh/useSshVault.js`
- Modify: the SSH section of the connections page (where `SshKeyCard` is listed),
  `web/features/ssh/SshKeyCard.jsx`, `web/lib/i18n/de/…` and `en/…` SSH catalogs,
  `web/app/search-entries.js`, `tests/unit/search-index.test.js`,
  `tests/unit/quick-open.test.js`, both `translation-lock.json` files
- Test: `tests/browser/ssh-vault.spec.js`

**Interfaces:**
- Consumes: `ssh.vault` (F1), key rows' `preVault` / `needsAttention` (D1), the
  preference (F2).
- Produces, with existing components only (notice, dialog, switch, badge, copy
  field):
  - File mode: a notice above the key list — sessions can read these key files; the
    vault keeps them out of reach — with **Set up vault**. The dialog shows
    `setupCommand` with a copy action, says it needs administrator rights and that
    AgentPier must be restarted afterwards.
  - Vault mode: a quiet "Keys are in the vault" line; a warning when
    `reachable === false` (names the service), when `updateNeeded` (shows the
    command), when `passwordlessSudo` (an agent could become root), and when
    `keysNeedingAttention > 0`.
  - Key card: no download action in vault mode, replaced by a hint naming
    `npm run vault -- export`; a "created before the vault" badge with the
    recommendation to replace the key when `preVault`.
  - The switch "Sessions may use my own SSH agent" with its explanation: a session
    can use, not read, the keys your own agent holds, for any host. In vault mode the
    notice recommends switching it off.
  - Search: entries for the vault setup action and the switch, German and English,
    in the SSH section.

- [ ] **Step 1: Write failing browser tests** with the live stub:

```js
test("file mode shows the notice and the setup command", ...)
test("vault mode hides the key download and shows the pre-vault badge", ...)
test("an unreachable vault shows the warning", ...)
test("the own-agent switch saves and survives a reload", ...)
test("the page reads correctly in English", ...)
```

- [ ] **Step 2: Run** `npm run build && npx playwright test tests/browser/ssh-vault.spec.js` — fails.
- [ ] **Step 3: Implement**, run `npm run i18n:confirm`.
- [ ] **Step 4: Run** the browser test, `node --test tests/unit/search-index.test.js
  tests/unit/quick-open.test.js tests/unit/ui-guide-rules.test.js` and the catalog
  parity and translation-lock tests — pass.
- [ ] **Step 5: Commit** `feat: show the SSH vault in the settings`.

### Task F4: Documentation and cleanup

**Files:**
- Create: `docs/adr/0008-ssh-key-vault.md`
- Modify: `docs/ssh-access.md`, `docs/installation.md`, `docs/linux.md`,
  `docs/sandbox.md`, `docs/architecture.md`, `SECURITY.md`, `README.md`,
  `README.de.md`
- Delete: this plan and the spec

- [ ] **Step 1: Write the ADR**: decision, the trust boundary, the spec's Limits
  section verbatim in substance, and these two additions found while planning:
  the vault socket is a standard SSH agent, so a same-user process can use it with
  one `ssh` option; on macOS a nono-sandboxed session with network access can connect
  to it (`docs/sandbox.md` already records that macOS does not check sockets there).
- [ ] **Step 2: Update the guides**: setup, update, export and removal of the vault;
  the service names and paths from Global Constraints; the own-agent switch; in
  `docs/sandbox.md` that the grant on `<data>/ssh` no longer exposes private keys in
  vault mode and still exposes SFTP passwords.
- [ ] **Step 3: Run** `npm run check` — passes.
- [ ] **Step 4: Delete** `docs/superpowers/plans/2026-12-03-ssh-key-vault.md` and
  `docs/superpowers/specs/2026-12-03-ssh-key-vault-design.md`.
- [ ] **Step 5: Commit** `docs: describe the SSH key vault`.
