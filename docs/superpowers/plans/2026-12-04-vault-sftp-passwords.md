# SFTP passwords in the vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In vault mode the vault daemon holds every SFTP password and opens the SFTP connection itself through a local SSH relay, so no process of the AgentPier user can read a password while the `sftp_*` tools, agents' SFTP, **Test connection** and stock `sftp`/`scp` from sessions keep working.

**Architecture:** The daemon gains password records per instance (protocol 2: three agent-socket extensions and a longer version reply) and, in its own process, a second Unix socket per instance that speaks the SSH server protocol (ssh2 `Server`, auth `none`, `sftp` subsystem only) and pipes each SFTP channel to a back connection it signs into with the stored password. The server gets a password-backend seam beside the key backend; `sftpConnection` hands callers `relay` instead of `password`, and `sftp-client.js` connects over the relay socket. Sessions reach relayed accesses through a `ProxyCommand` helper in their generated ssh_config.

**Tech Stack:** Node.js ES modules, `ssh2` 1.17.0 (client and server), OpenSSH client binaries in tests, `node:test`, Playwright, React.

**Spec:** `docs/superpowers/specs/2026-12-04-vault-sftp-passwords-design.md` (builds on `docs/adr/0009-ssh-key-vault.md`)

## Design conflicts found

1. **The relay login needs the revision, not only the access id.** Spec lines 122 (`relay: { socket, accessId, hostKey }`) and 155 (`User <accessId>`) contradict lines 79–80 (records keyed by `(accessId, revision)`, the login names both) and "rendered with the current revision". Resolution: `sftpConnection` returns `relay: { login, info }` with `login = "<accessId>.<revision>"`, and the session block says `User <accessId>.<revision>`.
2. **`password-list` with bindings for all records cannot fit one reply.** Spec line 82 lists binding per record; 1000 records with RSA host keys exceed the 256 KiB reply limit of the vault and of `vault-client.js:13` (`maxReply`). Resolution: `password-list@agentpier.dev` takes a required `accessId` and lists that access's records (at most 8); the instance's record count rides on the version reply, which is all `status` needs.
3. **No unprivileged real `sshd` can check a password.** Spec line 204: `tests/helpers/ssh-openssh-fixture.js:293` (`startLocalSshd`) is key-only; password sign-in needs PAM or the shadow file as root. Resolution: tests use the ssh2 SFTP target (`tests/helpers/sftp-server.js`, password and keyboard-interactive) and the real OpenSSH `sftp`/`scp` as clients; a real `sshd` with password is covered by the VM run (Task 14).
4. **`scp` before OpenSSH 9.0 defaults to the legacy protocol (`exec scp -t`).** Session agents need OpenSSH ≥ 8.9 (`ssh-openssh-version.js:2`), so Ubuntu 22.04's `scp` would hit an SFTP-only relay (spec goal 3, line 26). Resolution: the relay accepts an `exec` request only to write one stderr line naming `scp -s` and exit 1, never opening a back connection; the docs name `scp -s` for OpenSSH older than 9.0.
5. **`remove` while password records remain.** Spec line 173 says `remove` deletes passwords with the state; ADR 0009's `remove` refuses while the state holds key files (`scripts/vault-export.mjs:349`). Records can only remain there for an instance that is no longer enrolled. Resolution: `remove` treats a password record like a key file (lists it and refuses), so a password is never lost silently. The owner may override this; it is one condition in Task 10.

## Decisions taken for "left to the builder"

- **Relay process:** in the daemon process. Sockets are bound before the privilege drop like the agent sockets; ssh2 `Server.injectSocket` serves connections of the bound `net.Server`.
- **Relay socket:** `<runDir>/<uid>-<instanceId>.relay.sock`, derived from the agent socket by replacing the trailing `.sock` (`relaySocketFor`, shared by daemon and server). A path over 103 bytes gets no relay (logged); the instance keeps its keys, and its passwords stay in files.
- **Record layout:** `<state>/<uid>/<instanceId>/passwords/<accessId>/<revision>.json`, mode 0600, folders 0700, content `{"version":1,"accessId","revision","host","port","username","hostKey","password"}`, written temp file → fsync → rename → folder fsync (as `KeyFiles`). Relay host key: `<state>/<uid>/<instanceId>/relay/host_ed25519` (never ending in `.key`, so `KeyFiles.list()` and the export never see it), made by `/usr/bin/ssh-keygen` once.
- **Wire format** (agent `EXTENSION` frames, strings are SSH `string`, ports `uint32`):
  - `password-put@agentpier.dev`: `accessId, revision, host, port(u32), username, hostKey, password` → `SUCCESS` (stored or identical) / `FAILURE`.
  - `password-remove@agentpier.dev`: `accessId, revision, keepRevision` (empty string = absent; both set = `FAILURE`; neither = all) → `SUCCESS` also when nothing matched.
  - `password-list@agentpier.dev`: `accessId` → `EXTENSION_RESPONSE` `u32 count, { revision, host, port(u32), username, hostKey }*`, sorted by revision.
  - `version@agentpier.dev` → `EXTENSION_RESPONSE` `u32 2, string relaySocket, string relayHostKey, u32 passwordCount` (empty strings without a relay). A server that reads only the first `u32` still works.
- **Login name:** `<accessId>.<revision>`, both matching `/^[0-9a-f-]{36}$/` (the server's identifier rule).
- **Failure carrier:** the relay accepts the session and the `sftp` subsystem at once, opens the back connection, and on failure writes `agentpier-vault: <CODE>: <sentence>\r\n` to the channel's stderr, sends exit status, then EOF/close. Exit status → code: 201 `SFTP_UNREACHABLE`, 202 `SFTP_HOST_KEY_MISMATCH`, 203 `SFTP_AUTH_FAILED`, 204 `SFTP_TIMEOUT`, 205 `SFTP_FAILED`; any other status before SFTP is ready → `SFTP_FAILED`. ssh2's `client.sftp()` passes the status as `err.code`. Front sign-in refused (unknown login) → `SSH_PASSWORD_NOT_IN_VAULT` (new, 409); relay socket missing or refusing → `SSH_VAULT_UNREACHABLE`.
- **Bounds:** 1000 records and 8 revisions per access per instance; password 1–65536 bytes of valid UTF-8; host 1–253 bytes without whitespace or control characters; username as the server's rule (`/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/`); host key line ≤ 16 KiB of a supported type; relay: 16 connections per instance, 10 s to finish the front handshake and sign-in, 10 s back `readyTimeout`, 15 s back keepalive, 15 min without bytes in either direction closes both, one session channel per connection. The server's own client waits 15 s for a relayed session (longer than the relay's back timeout, so it hears the relay's reason).
- **ProxyCommand helper:** `server/features/ssh/vault-relay-proxy.js`, run as `<process.execPath> <helper> <relay socket>`; node builtins only. The session config writes the server's `process.execPath` and the helper's absolute path, shell-quoted; the sandbox grants read on the helper (node is already granted).
- **Sandbox grant wording:** `vaultGrants` adds `{ access: "socket", path: <relay socket> }` and `{ access: "read", path: <helper> }`.
- **Where a password lives:** in vault mode with a relay, a password whose file `<data>/ssh/passwords/<id>/<revision>` exists is a file (not moved yet, or needs attention); otherwise it is in the vault. No catalog flag; the move deletes the file only after `password-list` proves the record.
- **Protocol-1 vault:** the vault password backend writes new passwords as files and the move skips; `VAULT_PROTOCOL` becomes 2, so the status says "update needed".
- **Removal tombstones:** a new optional catalog part `passwordRemovals: [{ accessId, keepRevision }]` (`keepRevision: null` = all), written in the same transaction as a delete or a password change in vault mode, drained after the commit and at every start.

## Global Constraints

- Node `^24.22.1 || >=26.12.1`; macOS and Linux; `ssh2` stays at 1.17.0 (tests pin the behaviour the relay relies on).
- Source and style files ≤ 600 lines (`npm run check:structure`); do not split only for the limit.
- Prettier: two spaces, double quotes, semicolons, trailing commas, 90 columns; ESLint with no warnings.
- Every UI text in `web/lib/i18n/de/` and `web/lib/i18n/en/`, every server message in `server/lib/i18n/de/` and `server/lib/i18n/en/`, matching keys and arguments; `npm run i18n:confirm -- <catalog>` and commit the `translation-lock.json` files.
- UI only with existing components and tokens of `docs/ui-guide.md`; no new hex colours, no font below 11px.
- No page, tab, settings group or action is added or renamed, so `web/app/search-entries.js` stays unchanged.
- Server state the browser shows reaches it through the live topic `ssh.vault`.
- Tests: `node:test` with strict assertions, isolated temp folders, the daemon only with `--no-drop` via `tests/helpers/vault-daemon-fixture.js` (paths under `/tmp/apv-` for the 104-byte socket limit), never an installed vault, never a real user session or the default tmux server. A test that needs the OpenSSH `sftp`/`scp`/`ssh` binary skips when it is missing.
- No message of the vault returns a password; no log, audit line, error, argv or environment holds one.
- No fallback to files once a password is in the vault.
- The relay carries the `sftp` subsystem only.
- Commits: English, prefixes `feat:`, `fix:`, `test:`, `docs:`, `chore:`; end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- One branch `feat/vault-password-relay`, one pull request, tasks in this order.

## Review Focus

1. **Stale revision after a rollback or a password change while a session runs.** A save whose commit fails must leave the old revision working and remove the new record; a committed change must rewrite every session config to the new login before the old record is removed. Pinned in Task 5 (`a failed commit removes the new revision and keeps the old one`) and Task 9 (`a password change rewrites the relay login of a running session`).
2. **A slow or dead target.** A target that accepts TCP and never answers must end in `SFTP_TIMEOUT` from the relay (not the client's own generic timeout), and a target that drops mid-transfer must close the front and leave no back connection open. Pinned in Task 2 (`a silent target ends with exit status 204 within the connect timeout`, `a target that drops mid-transfer closes the front and leaves nothing open`) and Task 6 (`a silent target reaches the client as SFTP_TIMEOUT`).
3. **A client that stops reading.** The relay must not buffer a download it cannot deliver. Pinned in Task 2 (`a front client that stops reading pauses the back leg`).
4. **Passwords with unusual characters or bytes.** Spaces, quotes, `%`, backslashes, non-ASCII and emoji, 1024 bytes through the API, 65536 bytes into the vault, over both `password` and keyboard-interactive, must arrive byte for byte and never appear in a log. Pinned in Task 1 (`a 64 KiB UTF-8 password is stored byte for byte; invalid UTF-8 is refused`), Task 2 (`unusual passwords sign in over password and keyboard-interactive`) and Task 6 (`a 1024-byte password with quotes, percent signs and emoji works end to end`).
5. **A host key rotated on the server.** The relay must refuse the new key with `SFTP_HOST_KEY_MISMATCH`, **Test connection** must report it as a host key mismatch, and saving the new host key must ask for the password again. Pinned in Task 6 (`a rotated host key fails as a mismatch and needs the password to save`).

---

### Task 1: Password records and protocol 2 on the agent socket

**Files:**

- Create: `server/features/sftp/sftp-sign-in.js`, `server/features/ssh/vault-relay-wire.js`, `vault/password-files.mjs`
- Modify: `server/features/sftp/sftp-client.js` (use the shared sign-in helpers), `vault/agent-server.mjs`, `vault/audit.mjs`, `server/features/ssh/vault-client.js`
- Test: `tests/unit/vault-password-files.test.js` (new), `tests/unit/vault-relay-wire.test.js` (new), `tests/unit/vault-agent-server.test.js`, `tests/unit/vault-manifest.test.js` (unchanged, must pass), `tests/integration/sftp-client.test.js` (unchanged, must pass)

**Interfaces:**

- Produces (`server/features/sftp/sftp-sign-in.js`, no imports):
  - `pinnedKey(line: string): { type: string, blob: Buffer } | null` (moved from `sftp-client.js`)
  - `hostKeyAlgorithms(type: string): string[]` (`ssh-rsa` → `["rsa-sha2-512","rsa-sha2-256","ssh-rsa"]`, else `[type]`)
  - `passwordMethods(username: string, password: string): object[]` (moved `authMethods` password branch: `password`, then one keyboard-interactive round answering a lone hidden prompt once)
  - `authHandler(methods: object[]): (methodsLeft: string[] | null) => object | false`
  - `connectFailureCode(error, hostRejected: boolean): "SFTP_HOST_KEY_MISMATCH" | "SFTP_AUTH_FAILED" | "SFTP_TIMEOUT" | "SFTP_UNREACHABLE" | "SFTP_FAILED"` (the classification of today's `connectProblem`)
- Produces (`server/features/ssh/vault-relay-wire.js`, imports `node:path` only):
  - `MAX_SOCKET_PATH_BYTES = 103`
  - `relaySocketFor(agentSocket: string): string | null`
  - `relayLogin(accessId: string, revision: string): string` (throws `TypeError` on an invalid id)
  - `parseRelayLogin(name: string): { accessId: string, revision: string } | null`
  - `RELAY_EXIT = { SFTP_UNREACHABLE: 201, SFTP_HOST_KEY_MISMATCH: 202, SFTP_AUTH_FAILED: 203, SFTP_TIMEOUT: 204, SFTP_FAILED: 205 }`
  - `relayProblemCode(status: number): string` (unknown → `"SFTP_FAILED"`)
  - `relayFailureLine(code: string): string` and `relayExecRefusal: string` (English, end in `\r\n`, start with `agentpier-vault: `)
- Produces (`vault/password-files.mjs`): `maxPasswords = 1000`, `maxRevisions = 8`, `maxPasswordBytes = 65536`, `maxHostKeyBytes = 16384`; `class PasswordFiles { constructor({ root, maxPasswords? }); put(record): "stored" | "same"; get(accessId, revision): record | null; list(accessId): Array<{ revision, host, port, username, hostKey }>; remove(accessId, { revision?, keepRevision? } = {}): number; count(): number }`. Errors carry `code` `VAULT_PASSWORD_INVALID`, `VAULT_PASSWORD_CONFLICT` or `VAULT_PASSWORD_LIMIT` and no field value.
- Produces (`vault/audit.mjs`): `appendAudit(file, { action, uid, instanceId, ...details })` (one JSON line; key actions keep `fingerprint`).
- Produces (`vault/agent-server.mjs`): `serveVault({ server, keyFiles, auditFile, uid, instanceId, log, limits, passwords = null, relay = null })`, `relay: { socket: string, hostKey: string } | null`.
- Produces (`VaultClient`): `versionInfo(): Promise<{ version: number, relaySocket: string | null, relayHostKey: string | null, passwords: number | null }>`; `putPassword(binding: { accessId, revision, host, port, username, hostKey }, password: string): Promise<void>`; `removePasswords(accessId, { revision?, keepRevision? } = {}): Promise<void>`; `listPasswords(accessId): Promise<Array<{ revision, host, port, username, hostKey }>>`. A `FAILURE` reply throws `SSH_VAULT_REFUSED`; `version()` stays as is.

- [ ] **Step 1: Write the failing tests**

`tests/unit/vault-relay-wire.test.js`:

```js
test("relaySocketFor derives the relay socket and refuses long paths", () => {
  assert.equal(
    relaySocketFor("/var/run/agentpier-vault/501-a.sock"),
    "/var/run/agentpier-vault/501-a.relay.sock",
  );
  assert.equal(relaySocketFor("/x/501-a"), null);
  assert.equal(relaySocketFor(`/${"d".repeat(95)}/a.sock`), null); // over 103 bytes
});
test("the relay login joins and splits id and revision", () => {
  const login = relayLogin(id, revision);
  assert.equal(login, `${id}.${revision}`);
  assert.deepEqual(parseRelayLogin(login), { accessId: id, revision });
  for (const bad of [
    "",
    id,
    `${id}.`,
    `${id}.${revision}.x`,
    `${id.toUpperCase()}.${revision}`,
  ])
    assert.equal(parseRelayLogin(bad), null);
});
test("exit statuses map to SFTP codes and back", () => {
  for (const [code, status] of Object.entries(RELAY_EXIT))
    assert.equal(relayProblemCode(status), code);
  assert.equal(relayProblemCode(255), "SFTP_FAILED");
  assert.match(
    relayFailureLine("SFTP_AUTH_FAILED"),
    /^agentpier-vault: SFTP_AUTH_FAILED: .+\r\n$/,
  );
  assert.match(relayExecRefusal, /scp -s/);
});
```

`tests/unit/vault-password-files.test.js` (records under a `fs.mkdtempSync("/tmp/apv-")` root):

```js
test("put stores a 0600 record in a 0700 folder and get returns it", ...);
  // assert.equal(files.put(record), "stored"); mode of <root>/<id>/<rev>.json === 0o600; folder 0o700
test("an identical put is 'same', a different one is a conflict and leaves the record", ...);
  // assert.throws(() => files.put({ ...record, host: "other.test" }), { code: "VAULT_PASSWORD_CONFLICT" })
test("list names revisions and bindings, never the password", ...);
  // assert.ok(!JSON.stringify(files.list(id)).includes(record.password))
test("a 64 KiB UTF-8 password is stored byte for byte; invalid UTF-8 is refused", ...);
  // 65536-byte password with "pä ss'\"%\\ 🔑" round-trips via get(); 65537 bytes and Buffer [0xff] → VAULT_PASSWORD_INVALID
test("records over 1000 per instance or 8 revisions per access are refused", ...);
  // new PasswordFiles({ root, maxPasswords: 3 }); 4th put → VAULT_PASSWORD_LIMIT; 9th revision of one id → VAULT_PASSWORD_LIMIT
test("remove deletes one revision, all but one, or all, and counts them", ...);
  // remove(id, { revision: r1 }) === 1; remove(id, { keepRevision: r3 }) === 1; remove(id) === 1; remove(id) === 0
test("invalid fields are refused before anything is written", ...);
  // ids not matching /^[0-9a-f-]{36}$/, port 0 and 65536, host with a space or newline,
  // username "-x", hostKey that does not parse or is "ssh-dss ..." → VAULT_PASSWORD_INVALID; root stays empty
test("a broken record file is not listed and a put replaces it", ...);
```

`tests/unit/vault-agent-server.test.js` — change `version extension answers uint32 1` to:

```js
test("version extension answers 2, the relay socket, its host key and the record count", async () => {
  // serveVault({ ..., passwords, relay: { socket: "/tmp/r.sock", hostKey: "ssh-ed25519 AAAA..." } })
  assert.deepEqual(await new VaultClient({ socket }).versionInfo(),
    { version: 2, relaySocket: "/tmp/r.sock", relayHostKey: "ssh-ed25519 AAAA...", passwords: 0 });
  assert.equal(await new VaultClient({ socket }).version(), 2);
});
test("without a relay the version reply carries empty relay fields", ...);
  // versionInfo() → { version: 2, relaySocket: null, relayHostKey: null, passwords: 0 }
test("password-put, -list and -remove round-trip through VaultClient", ...);
test("a conflicting or invalid put and a remove naming both revision forms fail", ...);
  // rejects { code: "SSH_VAULT_REFUSED" }
test("no reply carries a stored password", ...);
  // after putPassword with a marker password: every reply byte of version, list, identities,
  // remove and an unknown extension is searched for the marker → absent
test("password-put and password-remove each write one audit line without host or password", ...);
  // lines: { action: "password-put", accessId, revision }, { action: "password-remove", accessId, removed: 1 }
  // the log text contains neither the host nor the password
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/unit/vault-relay-wire.test.js tests/unit/vault-password-files.test.js tests/unit/vault-agent-server.test.js`
Expected: FAIL (modules missing, version answers 1)

- [ ] **Step 3: Implement**

Move `pinnedKey`, the host key algorithm table, the password branch of `authMethods`, the `authHandler` loop and the error classification of `connectProblem` from `sftp-client.js` into `sftp-sign-in.js`; `sftp-client.js` imports them and behaves as before. `PasswordFiles` follows `KeyFiles`' write discipline and validates the host key with `pinnedKey` plus `ssh2.utils.parseKey`. In `agent-server.mjs` add the three extensions with the wire format of "Decisions taken"; read `u32` with `WireReader.u32()`; decode strings with the strict UTF-8 decoder already there. `vault/manifest.json` stays as it is: `tests/unit/vault-manifest.test.js` requires exactly the files `main.mjs` reaches, and the new modules become reachable in Task 3, which adds them.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/unit/vault-relay-wire.test.js tests/unit/vault-password-files.test.js tests/unit/vault-agent-server.test.js tests/unit/vault-manifest.test.js tests/integration/sftp-client.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/sftp/sftp-sign-in.js server/features/sftp/sftp-client.js server/features/ssh/vault-relay-wire.js server/features/ssh/vault-client.js vault/ tests/unit/vault-relay-wire.test.js tests/unit/vault-password-files.test.js tests/unit/vault-agent-server.test.js
git commit -m "feat: store SFTP passwords in the vault (protocol 2)"
```

### Task 2: The SFTP relay

**Files:**

- Create: `vault/relay.mjs`
- Test: `tests/unit/vault-relay.test.js` (new; relay in-process on a `/tmp/apv-` socket, target `startSftpServer`, front an ssh2 `Client` with `sock: net.connect(socket)`)

**Interfaces:**

- Consumes: `PasswordFiles`, `appendAudit`, everything of `vault-relay-wire.js` and `sftp-sign-in.js` (Task 1).
- Produces: `relayLimits = { maxConnections: 16, handshakeMs: 10_000, connectMs: 10_000, keepaliveMs: 15_000, idleMs: 900_000 }`; `serveRelay({ server: net.Server, hostKey: string /* OpenSSH private key text */, passwords: PasswordFiles, auditFile, uid, instanceId, log, limits = relayLimits }): { open(): number }` (`open()` counts live back connections, for tests).

- [ ] **Step 1: Write the failing tests**

```js
test("sftp through the relay reads and writes the target's files byte for byte", ...);
  // 8 MiB random file up and down; sha256 equal; audit line { action: "relay", accessId, outcome: "ok" }
test("an unknown login is refused at sign-in and audited as refused", ...);
  // front client error level "client-authentication"; audit outcome "refused"; target authAttempts() === 0
test("a stale revision never connects", ...);
  // put r1 and r2, remove r1 → login id.r1 refused
test("only auth none is offered", ...);
  // a front client trying "password" gets methodsLeft ["none"]
test("shell, pty, env, x11, agent forwarding, direct-tcpip and tcpip-forward are refused", ...);
  // each request's callback reports failure; target authAttempts() === 0
test("exec is answered with the scp -s line and exit status 1, never forwarded", ...);
  // stderr === relayExecRefusal; exit code 1; target authAttempts() === 0
test("a second session channel on one connection is refused", ...);
test("wrong password ends with the reason line and exit status 203", ...);
  // client.sftp(cb) → err.code === 203; stderr matches /SFTP_AUTH_FAILED/; audit outcome "auth"
test("a pinned host key mismatch ends with exit status 202", ...);
  // record hostKey = target.otherHostKey
test("an unreachable target ends with exit status 201", ...);
  // port of a closed listener
test("a silent target ends with exit status 204 within the connect timeout", ...);
  // net server that accepts and never writes; limits.connectMs 300; elapsed < 2000 ms
test("a target that drops mid-transfer closes the front and leaves nothing open", ...);
  // target.dropAfterBytes(1 << 20); front stream errors; await until(() => relay.open() === 0)
test("a front client that stops reading pauses the back leg", ...);
  // 64 MiB file; front read stream paused after the first chunk; after 2 s the target's
  // READ ops (target.ops()) cover < 16 MiB; resuming completes with the right sha256
test("unusual passwords sign in over password and keyboard-interactive", ...);
  // for each of ["pä ss'\"%\\ 🔑", "x".repeat(1024), "a".repeat(65536)]:
  //   startSftpServer({ users: { deploy: { password } } }) and { keyboardInteractive: true }
  //   → sftp readdir("/") succeeds
test("the front closes when the handshake is not finished in time", ...);
  // raw net socket that sends nothing; closed after limits.handshakeMs (200)
test("a connection idle beyond idleMs closes both legs", ...);
  // limits.idleMs 300; open sftp, wait; front "close"; relay.open() === 0
test("connections beyond maxConnections are dropped and later ones are served", ...);
test("no password reaches the log or the audit file", ...);
  // collect log() calls and audit.log text across all failure cases above → no password substring
test("ssh2 keeps the behaviour the relay relies on", ...);
  // (a) a session channel whose client sends the subsystem request and EOF in one write
  //     is still accepted (accept() inside the "subsystem" handler returns a channel);
  // (b) exit(203) before end() reaches client.sftp's callback as err.code === 203;
  // (c) Server#injectSocket serves a socket accepted by another net.Server.
  // A failure here means the ssh2 bump changed what the relay depends on.
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/unit/vault-relay.test.js`
Expected: FAIL (`vault/relay.mjs` missing)

- [ ] **Step 3: Implement `serveRelay` in `vault/relay.mjs`**

One ssh2 `Server({ hostKeys: [hostKey] })`; `server.on("connection", (socket) => ssh.injectSocket(socket))`; `server.maxConnections = limits.maxConnections`. Sign-in: method `none` with `parseRelayLogin` and `passwords.get` → accept, anything else reject. On `subsystem` `sftp`: call `accept()` synchronously, pause the channel, connect the back `Client` (`hostVerifier` exact blob, `algorithms.serverHostKey: hostKeyAlgorithms`, `authHandler(passwordMethods(...))`, `readyTimeout: connectMs`, `keepaliveInterval: keepaliveMs`), `back.subsys("sftp")`, then pipe both ways with `pipe()` (backpressure), forward front EOF with `eof()`, and on the back channel's end send its exit status before `end()`. On failure: `connectFailureCode` → `stderr.write(relayFailureLine(code))`, `exit(RELAY_EXIT[code])`, `end()`. Either side's `close` closes the other. One audit line per authenticated connection at its first outcome (`ok`, `unreachable`, `host-key`, `auth`, `timeout`, `failed`) and one `refused` per refused sign-in. The record is read per connection and dropped after the back sign-in.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/unit/vault-relay.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add vault/relay.mjs tests/unit/vault-relay.test.js
git commit -m "feat: relay SFTP through the vault with the stored password"
```

### Task 3: Daemon wiring, the ProxyCommand helper and stock sftp/scp

**Files:**

- Create: `server/features/ssh/vault-relay-proxy.js`
- Modify: `vault/main.mjs` (`validInstances`, binding loop, post-drop setup), `vault/manifest.json` (add `vault/password-files.mjs`, `vault/relay.mjs`, `server/features/sftp/sftp-sign-in.js`, `server/features/ssh/vault-relay-wire.js`; modules unchanged), `scripts/vault-service.mjs` (comment only: outbound TCP is now used)
- Test: `tests/integration/vault-relay-daemon.test.js` (new; real daemon via `createVaultDaemonFixture`, target `startSftpServer`, OpenSSH `sftp`/`scp`/`ssh` with a test ssh_config using the helper), `tests/integration/vault-daemon.test.js`, `tests/unit/vault-service.test.js`

**Interfaces:**

- Consumes: `serveRelay`, `PasswordFiles`, `relaySocketFor`, `serveVault({ passwords, relay })`.
- Produces: `vault/main.mjs` exports `ensureRelayHostKey(folder: string): Promise<{ privateText: string, publicLine: string }>`; the helper's command line `node vault-relay-proxy.js <socket>` (exit 0 on close, 1 with `agentpier: the key vault relay does not answer (<code>)` on a connect error, 2 on a missing argument or a path over 103 bytes).

- [ ] **Step 1: Write the failing tests**

`tests/integration/vault-relay-daemon.test.js` (test ssh_config per test: `Host t`, `User <login>`, `HostKeyAlias t`, `ProxyCommand <node> <helper> <relay socket>`, `UserKnownHostsFile` with `t <relay host key>`, `StrictHostKeyChecking yes`, `PreferredAuthentications none`, `BatchMode yes`, `IgnoreUnknown WarnWeakCrypto`, `WarnWeakCrypto no-pq-kex`):

```js
test("the daemon binds a 0600 relay socket per instance and names it in the version reply", ...);
  // mode 0o600; versionInfo().relaySocket === relaySocketFor(agent socket); relayHostKey starts with "ssh-ed25519 "
test("the relay host key survives a restart and is never listed as a key", ...);
  // same relayHostKey after SIGTERM + start; REQUEST_IDENTITIES count stays 0
test("stock sftp and scp transfer through the relay", { skip: !has("sftp") }, ...);
  // sftp -F cfg -b batch t: put + get of a 4 MiB file, sha256 equal; scp -F cfg (SFTP mode) up and down
test("stock sftp shows the relay's reason for a wrong password", ...);
  // exit code !== 0; stderr matches /agentpier-vault: SFTP_AUTH_FAILED/
test("an unknown login fails with Permission denied", ...);
test("ssh t true gets the scp -s line and no shell", ...);
test("the post-quantum warning of OpenSSH 10.1+ does not appear on the local leg", ...);
  // stderr of a successful sftp does not match /post-quantum/i
test("an instance whose relay path is too long keeps serving keys without a relay", ...);
  // instanceId of 70 characters; generate@ works; versionInfo().relaySocket === null; daemon log names the instance
test("two instances of one uid see only their own records", ...);
  // put in instance a; login refused on b's relay; b's versionInfo().passwords === 0
test("the daemon log and audit log never contain a password", ...);
```

`tests/unit/vault-service.test.js`:

```js
test("the units leave outbound TCP to the vault", () => {
  for (const text of [renderSystemdUnit(opts)])
    for (const option of ["RestrictAddressFamilies", "IPAddressDeny", "PrivateNetwork"])
      assert.ok(!text.includes(option));
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/integration/vault-relay-daemon.test.js tests/unit/vault-service.test.js`
Expected: FAIL (no relay socket)

- [ ] **Step 3: Implement**

In `main.mjs`: `validInstances` adds `relaySocket: relaySocketFor(socket)` (null → `log("instance <id>: no relay, the socket path is too long")`); bind it next to the agent socket before the drop (stale removal, 0600, `chown` to the uid, waiting connections queued as for the agent socket). After the drop, per instance: `ensureRelayHostKey(<keyRoot>/relay)` (0700 folder, `/usr/bin/ssh-keygen -q -t ed25519 -N "" -f host_ed25519` when missing or unparsable), `new PasswordFiles({ root: <keyRoot>/passwords })`, `serveVault({ ..., passwords, relay: relaySocket ? { socket, hostKey: publicLine } : null })`, `serveRelay(...)`; close and remove the relay socket in `cleanup`. The helper connects with `net.connect(socket)`, pipes stdin/stdout, exits as in Interfaces.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/integration/vault-relay-daemon.test.js tests/integration/vault-daemon.test.js tests/unit/vault-service.test.js tests/unit/vault-manifest.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add vault/main.mjs vault/manifest.json server/features/ssh/vault-relay-proxy.js scripts/vault-service.mjs tests/integration/vault-relay-daemon.test.js tests/unit/vault-service.test.js
git commit -m "feat: serve the SFTP relay per enrolled instance"
```

### Task 4: The password backend seam

**Files:**

- Create: `server/features/ssh/password-backend.js` (factory and file implementation), `server/features/ssh/password-backend-vault.js`
- Modify: `server/features/ssh/key-backend-vault.js` (`VAULT_PROTOCOL = 2`, comment), `server/features/ssh/ssh-errors.js`, `server/features/assistants/tool-errors.js`, `server/lib/i18n/de/ssh.js`, `server/lib/i18n/en/ssh.js`, `server/lib/i18n/translation-lock.json`
- Test: `tests/unit/password-backend.test.js` (new), `tests/integration/password-backend-vault.test.js` (new), `tests/unit/vault-status.test.js`

**Interfaces:**

- Consumes: `VaultClient` methods (Task 1), `relaySocketFor`, `SshPasswordStore` (`write`, `read`, `file`, `removeHost`, `removeOthers`, `settle`).
- Produces:
  - `createPasswordBackend({ dataDir, keyBackend, passwords: SshPasswordStore }): PasswordBackend` — vault backend exactly when `keyBackend.mode === "vault"`.
  - `PasswordBackend = { mode: "file" | "vault", relay: { socket, hostKey } | null, onReachability: ((reachable: boolean) => void) | null, probe(): Promise<{ version: number, relay: { socket, hostKey } | null, passwords: number | null }>, put(binding: { accessId, revision, host, port, username, hostKey }, password: string): Promise<"file" | "vault">, remove(accessId: string, { revision?, keepRevision? } = {}): Promise<void>, has(accessId, revision): Promise<boolean>, location(accessId, revision): "file" | "vault", settle(accessId): void }`; only the file backend has `read(accessId, revision): string`.
  - `passwordNotInVault()` → problem `SSH_PASSWORD_NOT_IN_VAULT`, 409, `serverMessages.ssh.vaultPasswordMissing`; `isKeyBackendProblem` also matches it; `tool-errors.js` gets its English reason and the code in `sftpCode`'s pattern.
  - Server messages `ssh.vaultPasswordMissing` and `ssh.passwordRebindRequired` (used in Task 5).

- [ ] **Step 1: Write the failing tests**

`tests/unit/password-backend.test.js`:

```js
test("file mode writes, reads, settles and removes password files as before", ...);
  // put → "file"; read equals; location === "file"; relay === null; probe() → { version: 0, relay: null, passwords: null }
test("the file backend has read, the vault backend has none", ...);
  // assert.equal(typeof vaultBackend.read, "undefined")
test("a protocol-1 vault keeps new passwords in files", ...);
  // stub agent socket answering version 1 and FAILURE otherwise; put → "file"; file exists
test("an older server reading a version-2 reply still gets 2", ...);
  // stub answering the long v2 reply; new VaultClient().version() === 2
test("a relay socket other than the derived one is not followed", ...);
  // stub v2 reply naming /tmp/elsewhere.sock → probe().relay === null
test("an unreachable vault fails put and remove with SSH_VAULT_UNREACHABLE and writes no file", ...);
```

`tests/integration/password-backend-vault.test.js` (real daemon fixture):

```js
test("put lands in the vault, never in a file, and has/location agree", ...);
  // put → "vault"; no file under <data>/ssh/passwords; has === true; location === "vault"; relay.socket === relaySocketFor(agent socket)
test("remove with revision, keepRevision and neither", ...);
test("reachability is reported to onReachability", ...);
```

`tests/unit/vault-status.test.js` — extend `an older vault protocol needs an update`: version 1 → `updateNeeded: true`, version 2 → `false`.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/unit/password-backend.test.js tests/integration/password-backend-vault.test.js tests/unit/vault-status.test.js`
Expected: FAIL

- [ ] **Step 3: Implement**

The vault backend probes with `versionInfo()` before every `put` and keeps `relay` from every successful probe (null unless version ≥ 2, a host key is named and the socket equals `relaySocketFor(keyBackend.agentSocket)`). `remove` always removes matching files and, with a relay, the vault records. `location` is `"file"` when `passwords.file(id, rev)` exists, else `"vault"`. Wrap operations so `onReachability` hears the outcome as `key-backend-vault.js` does. Add the two server messages in German and English.

- [ ] **Step 4: Confirm translations and run the tests**

Run: `npm run i18n:confirm -- ssh && node --test tests/unit/password-backend.test.js tests/integration/password-backend-vault.test.js tests/unit/vault-status.test.js tests/unit/i18n-catalogs.test.js tests/unit/i18n-translation-lock.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/ssh/password-backend.js server/features/ssh/password-backend-vault.js server/features/ssh/key-backend-vault.js server/features/ssh/ssh-errors.js server/features/assistants/tool-errors.js server/lib/i18n tests/unit/password-backend.test.js tests/integration/password-backend-vault.test.js tests/unit/vault-status.test.js
git commit -m "feat: add the SFTP password backend seam"
```

### Task 5: Saving and deleting password accesses in vault mode

**Files:**

- Create: `server/features/ssh/vault-password-removals.js`
- Modify: `server/features/ssh/ssh-access-store.js` (constructor, `create`, `removeAccess`), `server/features/ssh/sftp-host-access.js` (`updateSftp`), `server/features/ssh/ssh-catalog.js` (`optionalParts`)
- Test: `tests/integration/sftp-vault-save.test.js` (new, real daemon), `tests/unit/sftp-catalog-rollback.test.js`

**Interfaces:**

- Consumes: `createPasswordBackend` (Task 4).
- Produces:
  - `new SshAccessStore({ ..., passwordBackend })` (default `createPasswordBackend({ dataDir, keyBackend, passwords: this.passwords })`), property `store.passwordBackend`.
  - `bindingChanged(stored, next): boolean` in `sftp-host-access.js` (host, port, username or host key differ).
  - `queuePasswordRemoval(catalog, { accessId, keepRevision })` (inside a transaction; `keepRevision: null` = all); `drainPasswordRemovals({ catalog, backend, log = console }): Promise<{ done: number, left: number }>` (outside any transaction; drops only the entries it confirmed).
  - Catalog optional part `passwordRemovals`.

- [ ] **Step 1: Write the failing tests**

`tests/integration/sftp-vault-save.test.js`:

```js
test("creating a password access puts it into the vault and writes no file", ...);
  // listPasswords(id) has the row's revision and binding; no <data>/ssh/passwords/<id>
test("changing host, port, user or host key without the password is refused in vault mode", ...);
  // for each field: rejects { status: 409, message: serverMessages.ssh.passwordRebindRequired }; catalog unchanged
test("changing the binding with the password stores a new revision and removes the old", ...);
  // after commit: listPasswords(id) → only the new revision; passwordRemovals empty
test("renaming or changing the allowed folder needs no password", ...);
test("a failed commit removes the new revision and keeps the old one", ...);
  // catalog.run with a beforeCommit guard that throws around store.update(id, { password, host });
  // listPasswords(id) → [old revision]; row's credentialRevision unchanged; relayLogin(id, old) still accepted by the relay
test("deleting an access removes its records after the commit", ...);
test("a removal the vault cannot confirm stays queued and the next drain finishes it", ...);
  // stop the daemon before delete → passwordRemovals has { accessId, keepRevision: null }; start it;
  // drainPasswordRemovals → { done: 1, left: 0 }; listPasswords(id) → []
test("file mode saves, changes and deletes exactly as before", ...);
```

`tests/unit/sftp-catalog-rollback.test.js`:

```js
test("an older release's write keeps passwordRemovals", ...);
  // LegacySshAccessStore.rename(...) then catalog.read().passwordRemovals unchanged
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/integration/sftp-vault-save.test.js tests/unit/sftp-catalog-rollback.test.js`
Expected: FAIL

- [ ] **Step 3: Implement**

`create` and `updateSftp` call `await store.passwordBackend.put(binding, password)` where they wrote files; `afterRollback` removes the new revision (`{ revision }`, or all for a new access); `afterCommit` settles. In vault mode a password change or delete calls `queuePasswordRemoval` inside the transaction and `afterCommit(() => drainPasswordRemovals(...))` (failures already swallowed by the catalog); file mode keeps today's `removeOthers`/`removeHost`. The rebind rule applies when `passwordBackend.mode === "vault"`, stored and next auth are `password`, the stored row has a `credentialRevision`, `bindingChanged` and no password was given.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/integration/sftp-vault-save.test.js tests/unit/sftp-catalog-rollback.test.js tests/unit/sftp-host-store.test.js tests/unit/ssh-access.test.js tests/unit/ssh-catalog.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/ssh/ tests/integration/sftp-vault-save.test.js tests/unit/sftp-catalog-rollback.test.js
git commit -m "feat: keep password accesses in the vault when they are saved or deleted"
```

### Task 6: SFTP over the relay for the tools, agents and Test connection

**Files:**

- Modify: `server/features/sftp/sftp-client.js` (`openSftp`, `connect`), `server/features/ssh/sftp-host-access.js` (`sftpConnection` and its comment), `server/features/ssh/ssh-access-store.js` (comment on `sftpConnection`)
- Test: `tests/integration/sftp-relay-client.test.js` (new, real daemon + `startSftpServer`), `tests/integration/sftp-session-tools.test.js`, `tests/integration/assistant-sftp-workspace.test.js`

**Interfaces:**

- Consumes: `passwordBackend.location`, `passwordBackend.probe` (Task 4), `relayLogin`, `relayProblemCode`, `passwordNotInVault`, `vaultUnreachable`.
- Produces: `sftpConnection(store, id)` for a password access whose password is in the vault returns `{ revision, host, port, username, hostKey, remoteRoot, relay: { login: string, info: () => Promise<{ socket, hostKey } | null> } }` and no `password`; `openSftp(connection, { signal, connectMs, idleMs })` handles `relay` (default `connectMs` 15000 for it).

- [ ] **Step 1: Write the failing tests**

```js
test("Test connection of a vault password access succeeds through the relay", ...);
  // store.test(id) → { ok: true }; sftpConnection(id) has relay.login and no password key
test("a wrong stored password reaches the client as SFTP_AUTH_FAILED", ...);
  // store.test(id) rejects; error.testOutcome.code === "SFTP_AUTH_FAILED"
test("a rotated host key fails as a mismatch and needs the password to save", ...);
  // access created pinned to target.otherHostKey (the server now presents target.hostKey)
  // → testOutcome.hostKeyMismatch === true; update(id, { hostKey: target.hostKey })
  // → 409 passwordRebindRequired; with the password as well → store.test(id) ok
test("a silent target reaches the client as SFTP_TIMEOUT", ...);
  // target port of a listener that never writes; rejects code SFTP_TIMEOUT within 15 s (relay 10 s)
test("a stopped vault fails with SSH_VAULT_UNREACHABLE and never reads a file", ...);
test("a record missing from the vault fails with SSH_PASSWORD_NOT_IN_VAULT", ...);
  // remove the record behind the store's back
test("a password still in a file is used as before", ...);
test("a 1024-byte password with quotes, percent signs and emoji works end to end", ...);
  // create via store.create with password `${"ä'\"%\\ 🔑".repeat(...)}` padded to 1024 bytes; test ok
```

`tests/integration/sftp-session-tools.test.js`: `sftp_list through the vault relay lists the allowed folder` (fixture with `createKeyBackend({ dataDir, enrollment: { instanceId, socket } })`).

`tests/integration/assistant-sftp-workspace.test.js`: `an agent's SFTP reaches a vault password host through the relay`.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/integration/sftp-relay-client.test.js tests/integration/sftp-session-tools.test.js tests/integration/assistant-sftp-workspace.test.js`
Expected: FAIL

- [ ] **Step 3: Implement**

`sftpConnection`: `location === "file"` → `password` as today; otherwise `relay: { login: relayLogin(id, row.credentialRevision), info: async () => (await store.passwordBackend.probe()).relay }`; a row without a revision keeps today's `passwordUnavailable` problem. `openSftp`: with `relay`, `await relay.info()` (null → `passwordNotInVault()`, a failed probe → `vaultUnreachable()`), then `connect` with `sock: net.connect(info.socket)`, `username: relay.login`, pin `info.hostKey`, `authHandler` returning `{ type: "none", username }` once; map a front `client-authentication` error to `passwordNotInVault()`, a socket error before the handshake to `vaultUnreachable()`, and an `err.code` number from `client.sftp` to `sftpProblem(relayProblemCode(code))`. Fix the comment "never leaves the server process": in file mode the password is in the process that calls it, which for sessions is the session's SSH MCP child.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/integration/sftp-relay-client.test.js tests/integration/sftp-session-tools.test.js tests/integration/assistant-sftp-workspace.test.js tests/integration/sftp-client.test.js tests/unit/agent-sftp-policy.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/sftp/sftp-client.js server/features/ssh/sftp-host-access.js server/features/ssh/ssh-access-store.js tests/integration/sftp-relay-client.test.js tests/integration/sftp-session-tools.test.js tests/integration/assistant-sftp-workspace.test.js
git commit -m "feat: connect SFTP password accesses through the vault relay"
```

### Task 7: Move at start and the vault status

**Files:**

- Create: `server/features/ssh/vault-password-move.js`
- Modify: `server/features/ssh/vault-status.js` (`createVaultStatus`, `wireSshVault`)
- Test: `tests/integration/vault-password-move.test.js` (new, real daemon), `tests/unit/vault-status.test.js`, `tests/integration/ssh-vault-status.test.js`

**Interfaces:**

- Consumes: `store.passwordBackend`, `store.passwords`, `store.raw()`, `drainPasswordRemovals` (Task 5).
- Produces: `movePasswordsToVault({ store, backend, log = console, onChange }): Promise<{ moved: string[], kept: string[], skipped: boolean }>` (never throws; `skipped` when the backend has no relay); `createVaultStatus({ ..., passwordsNeedingAttention = () => 0 })` and `read()` answers `passwordsNeedingAttention: number` besides the existing fields.

- [ ] **Step 1: Write the failing tests**

`tests/integration/vault-password-move.test.js`:

```js
test("every password file moves, is proven by password-list and is deleted", ...);
  // three password rows written in file mode, then vault backend: moved has 3 ids;
  // no file under ssh/passwords; listPasswords(id) has the row's revision and binding
test("a second run changes nothing", ...);
test("a run killed after the put finishes on the next start", ...);
  // put done by hand, file still there → next run deletes the file, moved has the id
test("an unreadable password file stays and counts as needing attention", ...);
  // chmod 0644 → kept has the id; status passwordsNeedingAttention === 1
test("stale revision files of a moved access are deleted with it", ...);
test("a stopped vault leaves every file and the move resolves", ...);
test("a protocol-1 vault skips the move and the status says update needed", ...);
  // stub v1 socket: skipped === true; files stay; status updateNeeded === true, passwordsNeedingAttention === 0
test("wireSshVault drains queued removals before it moves", ...);
```

`tests/unit/vault-status.test.js`: `passwordsNeedingAttention comes from the callback and is 0 in file mode`.

`tests/integration/ssh-vault-status.test.js`: `the topic is signalled after a password moved`.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/integration/vault-password-move.test.js tests/unit/vault-status.test.js tests/integration/ssh-vault-status.test.js`
Expected: FAIL

- [ ] **Step 3: Implement**

Per password row with a revision and a file: read with `store.passwords.read`, `backend.put` (must answer `"vault"`), `listPasswords` must hold the revision with the row's binding, then delete the file, the access's other revision files and its empty folder. `wireSshVault`: after `moveKeysToVault`, `await backend.probe()` (errors ignored), `drainPasswordRemovals`, `movePasswordsToVault`, `changed()`; the status callback counts password rows whose `location` is `"file"` while `backend.relay` is set.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/integration/vault-password-move.test.js tests/unit/vault-status.test.js tests/integration/ssh-vault-status.test.js tests/integration/vault-move.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/ssh/vault-password-move.js server/features/ssh/vault-status.js tests/integration/vault-password-move.test.js tests/unit/vault-status.test.js tests/integration/ssh-vault-status.test.js
git commit -m "feat: move SFTP password files into the vault at start"
```

### Task 8: Backups and restore of password accesses in vault mode

**Files:**

- Modify: `server/features/ssh/sftp-backup.js` (`captureSftpHosts`, `restoredRow`, `restoreSftpHosts`)
- Test: `tests/integration/sftp-backup.test.js`

**Interfaces:**

- Consumes: `readEnrollment` (`vault-enrollment.js`).
- Produces: `captureSftpHosts(dataDir, { vault = readEnrollment({ dataDir }) !== null } = {})`: in vault mode a host whose password is not a readable file is kept with `credentialRevision: null` and no password entry, without an omission; a restored row may have `credentialRevision: null` and then no password.

- [ ] **Step 1: Write the failing tests**

```js
test("vault mode keeps a password host in the capsule without its password", ...);
  // captureSftpHosts(dataDir, { vault: true }) → hosts[0].credentialRevision === null; passwords has no id; omissions []
test("restore brings a vault-mode host back without a password", ...);
  // after the first start: store.list() row hasPassword === false
test("a restored row with a null revision and a password is refused", ...);
test("file mode still omits a host whose password cannot be read", ...); // existing test keeps passing
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/integration/sftp-backup.test.js`
Expected: FAIL

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/integration/sftp-backup.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/ssh/sftp-backup.js tests/integration/sftp-backup.test.js
git commit -m "feat: keep vault password accesses in backups without their passwords"
```

### Task 9: Session config, sandbox grant and ssh_list_hosts

**Files:**

- Modify: `server/features/ssh/ssh-agent-policy.js` (new `relayHosts`), `server/features/ssh/ssh-access-store.js` (`relayLogins`), `server/features/ssh/ssh-session-agents.js` (`syncAgent`), `server/features/ssh/ssh-agent-registry.js` (`fingerprint`), `server/features/ssh/ssh-session-config.js` (`renderable`, `renderSshConfig`, `renderKnownHosts`, `writeOwnerFiles`), `server/features/ssh/ssh-tools.js` (`hostUse`), `server/features/ssh/ssh-integration.js` (`vaultGrants`)
- Test: `tests/unit/ssh-session-config.test.js`, `tests/unit/ssh-session-agents.test.js`, `tests/unit/ssh-tools.test.js`, `tests/unit/ssh-integration.test.js`, `tests/integration/ssh-session-relay-openssh.test.js` (new)

**Interfaces:**

- Consumes: `relayLogin`, `relaySocketFor`, `passwordBackend.relay` / `location` (Task 4).
- Produces:
  - `store.relayLogins(): Map<string, string>` — password SFTP rows with a revision, no `remoteRoot`, `location === "vault"`, while `passwordBackend.relay` is set.
  - `relayHosts(accesses, effectiveIds, { logins: Map<string, string>, relay: { socket, hostKey } | null }): Array<{ accessId, name, createdAt, relay: { login, socket, hostKey } }>` (empty without `relay`).
  - `relayProxyScript` (absolute path of `vault-relay-proxy.js`) exported from `ssh-session-config.js`; `writeOwnerFiles(root, folder, { ..., proxy = { node: process.execPath, script: relayProxyScript } })`.

- [ ] **Step 1: Write the failing tests**

`tests/unit/ssh-session-config.test.js`:

```js
test("ssh -G resolves a relay alias to the proxy command, the login and no password methods", ...);
  // `ssh -G -F config alias`: proxycommand contains node, helper and relay socket;
  // user === `${id}.${rev}`; hostkeyalias === alias; preferredauthentications === "none";
  // passwordauthentication no; kbdinteractiveauthentication no; batchmode yes; forwardagent no;
  // proxyjump absent; identityagent none
test("the relay block silences the post-quantum warning in a way older ssh accepts", ...);
  // config text has "IgnoreUnknown WarnWeakCrypto" before "WarnWeakCrypto no-pq-kex"; ssh -G exits 0
test("known_hosts pins the relay host key for a relay alias", ...);
test("relay paths with spaces, quotes and % are quoted for the shell and escaped for tokens", ...);
test("a relay host with a malformed login or socket is left out", ...);
```

`tests/unit/ssh-session-agents.test.js`:

```js
test("coding sessions get relay hosts, shell sessions do not", ...);
test("a password change rewrites the relay login of a running session", ...);
  // after store.update(id, { password }) and the publish: the session ssh_config's User line has the new revision
```

`tests/unit/ssh-tools.test.js`:

```js
test("ssh_list_hosts reports a relayed password host as sftp with its alias", ...);
  // use === { via: "sftp", command: `sftp ${alias}` }; with remoteRoot → { via: "sftp_tools" }
```

`tests/unit/ssh-integration.test.js`:

```js
test("vault mode grants the relay socket and the proxy helper", ...);
  // grants include { access: "socket", path: relaySocketFor(agentSocket) } and { access: "read", path: relayProxyScript }
```

`tests/integration/ssh-session-relay-openssh.test.js` (skip without `sftp`): `stock sftp through a session's config reaches a vault password access` — real daemon, target, `writeSessionFiles` for one relay host, `sftp -F <ssh_config> -b - <alias>` put and get, sha256 equal.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/unit/ssh-session-config.test.js tests/unit/ssh-session-agents.test.js tests/unit/ssh-tools.test.js tests/unit/ssh-integration.test.js tests/integration/ssh-session-relay-openssh.test.js`
Expected: FAIL

- [ ] **Step 3: Implement**

Relay block lines, in this order: `Host <alias>`, `User <login>`, `HostKeyAlias <alias>`, `ProxyCommand <shellQuote(node)> <shellQuote(script)> <shellQuote(socket)>` (`%` doubled; control characters refused), `IgnoreUnknown WarnWeakCrypto`, `WarnWeakCrypto no-pq-kex`, `PreferredAuthentications none`, `PubkeyAuthentication no`, `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `IdentityAgent none`, `IdentitiesOnly yes`, `BatchMode yes`, `StrictHostKeyChecking yes`, `UserKnownHostsFile <known_hosts>`, `GlobalKnownHostsFile /dev/null`, `UpdateHostKeys no`, `CheckHostIP no`, `VerifyHostKeyDNS no`, `ForwardAgent no`, `ForwardX11 no`, `ControlMaster no`, `ControlPath none`, `PermitLocalCommand no`, `ConnectTimeout 10`, `ConnectionAttempts 1`, `ServerAliveInterval 30`. `syncAgent` appends `relayHosts` for coding tools only; `authorize` is unchanged (relay hosts are never signing hosts). `hostUse` for SFTP: alias and no `remoteRoot` → `sftp`, else `sftp_tools`.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/unit/ssh-session-config.test.js tests/unit/ssh-session-agents.test.js tests/unit/ssh-tools.test.js tests/unit/ssh-integration.test.js tests/unit/ssh-agent-policy.test.js tests/unit/ssh-agent-registry.test.js tests/integration/ssh-session-relay-openssh.test.js tests/integration/ssh-session-agent-openssh.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add server/features/ssh/ tests/unit/ssh-session-config.test.js tests/unit/ssh-session-agents.test.js tests/unit/ssh-tools.test.js tests/unit/ssh-integration.test.js tests/integration/ssh-session-relay-openssh.test.js
git commit -m "feat: reach vault password accesses with stock sftp from sessions"
```

### Task 10: Administrator command: status, export and remove

**Files:**

- Create: `scripts/vault-export-passwords.mjs`
- Modify: `scripts/vault-setup.mjs` (`vaultVersion` → version info, `vaultStatus`, `formatStatus`), `scripts/vault-export.mjs` (`moveKeys`, `removeVault`)
- Test: `tests/unit/vault-command-export.test.js`, `tests/unit/vault-command.test.js`

**Interfaces:**

- Consumes: `VaultClient.versionInfo` (Task 1), the record layout (Task 1), `SshCatalog` read as `catalogKeys` does.
- Produces: `readVaultPasswords(fsImpl, keyFolder): Array<record>` (no link followed; a file that is not a valid record stops the export); `writeVaultPasswords(options, { real, owner, records, rows }): { written: Array<{ accessId, revision, file, aside }>, orphans: string[] }` (runs inside `asUser`); status instances gain `relaySocket: string | null` and `passwords: number | null`.

- [ ] **Step 1: Write the failing tests**

`tests/unit/vault-command-export.test.js`:

```js
test("export writes each vault password back as the instance user's 0600 file", ...);
  // <data>/ssh/passwords/<id>/<rev> holds the password bytes, mode 0o600, folder 0o700, owner = fixture uid
test("the exported passwords are read by the file backend", ...);
  // new SshPasswordStore({ root }).read(id, rev) === password
test("a record without a current catalog row goes to vault-export-orphans/passwords", ...);
  // file <data>/ssh/vault-export-orphans/passwords/<id>.<rev>.json with binding and password, 0600
test("a malformed record stops the export before anything is deleted", ...);
test("the export output names counts and paths, never a password", ...);
```

`tests/unit/vault-command.test.js`:

```js
test("status shows the relay socket and the number of stored passwords", ...);
  // JSON: instances[0].relaySocket and passwords === 2; text matches /relay .*\(2 stored passwords\)/
test("remove refuses while the state directory still holds a password record", ...);
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/unit/vault-command-export.test.js tests/unit/vault-command.test.js`
Expected: FAIL

- [ ] **Step 3: Implement** as in Interfaces; `moveKeys` reads passwords with the keys while the service is stopped and writes both in one `asUser` call.

- [ ] **Step 4: Run the tests**

Run: `node --test tests/unit/vault-command-export.test.js tests/unit/vault-command.test.js tests/unit/vault-runtime.test.js`
Expected: PASS, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add scripts/vault-export-passwords.mjs scripts/vault-setup.mjs scripts/vault-export.mjs tests/unit/vault-command-export.test.js tests/unit/vault-command.test.js
git commit -m "feat: show, export and guard vault passwords in the vault command"
```

### Task 11: UI and texts

**Files:**

- Modify: `web/lib/i18n/de/ssh.js`, `web/lib/i18n/en/ssh.js`, `web/lib/i18n/translation-lock.json`, `web/features/ssh/SshVaultNotice.jsx`, `web/features/ssh/SshAccessForm.jsx`, `web/features/ssh/SftpCredentialFields.jsx`, `web/features/ssh/SshAccessDetails.jsx`, `web/features/connections/SshCategory.jsx`, `web/features/connections/SshFullView.jsx`
- Test: `tests/browser/ssh-vault.spec.js`, `tests/browser/sftp-settings.spec.js`

**Interfaces:**

- Consumes: `passwordsNeedingAttention` in the `ssh.vault` value (Task 7); the 409 `passwordRebindRequired` (Task 5); projection `hasPassword`.
- Produces: copy keys `vault.active` (reworded: keys and SFTP passwords), `vault.passwordsNeedingAttention(count)`, `passwordRebindHint`, `passwordMissing` (German and English); `SshAccessForm` prop `vaultMode: boolean`.

English copy (German equivalent in the same commit):

- `vault.active`: "Your SSH keys and SFTP passwords are in the key vault. Sessions can use granted accesses but cannot read them."
- `vault.passwordsNeedingAttention(1)`: "1 SFTP password could not be moved into the vault and is still a file." / plural "`${count}` SFTP passwords could not be moved into the vault and are still files."
- `passwordRebindHint`: "The vault binds the password to this server. Enter it again when you change the address, port, user or host key."
- `passwordMissing`: "Password missing"

- [ ] **Step 1: Write the failing tests**

`tests/browser/ssh-vault.spec.js`:

```js
test("vault mode says keys and passwords are in the vault and counts passwords needing attention", ...);
  // state.vault = { ...vaultMode, passwordsNeedingAttention: 2 } → text of passwordsNeedingAttention(2) visible in the status region
```

`tests/browser/sftp-settings.spec.js`:

```js
test("in vault mode a changed host asks for the password again", ...);
  // edit a password host, change the host → the password input is required, the hint is visible, Save disabled until filled
test("a restored host without a password shows Password missing", ...);
test("the SFTP form reads correctly in English and German", ...); // extend the existing language checks
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm run build && npx playwright test tests/browser/ssh-vault.spec.js tests/browser/sftp-settings.spec.js`
Expected: FAIL

- [ ] **Step 3: Implement**

`passwordRequired = sftp && draft.auth === "password" && (!hasPassword || (vaultMode && bindingChanged))`, `bindingChanged` from host, port, username or host key against `access`; the hint line shows only while that rule asks for the password. The notice adds the passwords warning beside `keysNeedingAttention`. The badge uses the existing `badge` class as `SshKeyCard` does.

- [ ] **Step 4: Confirm translations and run the tests**

Run: `npm run i18n:confirm -- ssh && npm run build && npx playwright test tests/browser/ssh-vault.spec.js tests/browser/sftp-settings.spec.js && node --test tests/unit/ui-guide-rules.test.js tests/unit/i18n-catalogs.test.js tests/unit/i18n-translation-lock.test.js`
Expected: PASS

- [ ] **Step 5: Commit** (include the English screenshots the specs write for the pull request)

```bash
git add web/ tests/browser/ssh-vault.spec.js tests/browser/sftp-settings.spec.js
git commit -m "feat: show SFTP passwords in the vault notice and ask again on rebinding"
```

### Task 12: Documentation

**Files:**

- Create: `docs/adr/0010-sftp-passwords-in-the-vault.md`
- Modify: `docs/adr/0009-ssh-key-vault.md` (out-of-scope list: SFTP passwords now ADR 0010; the "still the SFTP passwords" limit points to ADR 0010), `docs/ssh-access.md` (vault sections: what it holds, the relay, `sftp`/`scp` from sessions, `scp -s` before OpenSSH 9.0, rebinding needs the password, protocol 2 update, limits), `docs/sandbox.md` (limitation 7: relay socket grant; after the move no password files under `<data>/ssh`), `SECURITY.md` (vault paragraph), `docs/backups.md` (vault passwords are not in a backup; a restored host asks for its password; export first), `docs/installation.md` (vault section: keys and SFTP passwords), `docs/linux.md` (German, same), `docs/README.md` (ADR 0010 row), `README.md`/`README.de.md` only if they name what the vault holds
- Test: none beyond formatting and the full check in Task 13

- [ ] **Step 1: Write ADR 0010** with Context, Alternatives (the spec's three approaches), Decision (protocol 2 wire format, relay, records, login, failure carrier, bounds, tombstones, file-or-vault rule), Trust boundary, Consequences and the spec's "Limits to document" plus: relay in the daemon process can slow signing for other instances during large transfers; scp legacy protocol refused.
- [ ] **Step 2: Update the other documents**; keep anchors (`#ssh-key-vault`, `#known-limitations`, `#status-update-export-and-removal`) stable; German text in `docs/linux.md`.
- [ ] **Step 3: Verify**

Run: `npx prettier --check docs SECURITY.md README.md README.de.md` and open every changed link target
Expected: PASS; every anchor named in the changed text exists

- [ ] **Step 4: Commit**

```bash
git add docs SECURITY.md README.md README.de.md
git commit -m "docs: describe SFTP passwords in the vault (ADR 0010)"
```

### Task 13: Delete the working documents

- [ ] **Step 1:** `git rm docs/superpowers/specs/2026-12-04-vault-sftp-passwords-design.md docs/superpowers/plans/2026-12-04-vault-sftp-passwords.md`
- [ ] **Step 2:** Run `npm run check`; expected exit 0.
- [ ] **Step 3: Commit** `git commit -m "chore: remove the vault password design and plan"`

### Task 14: Real-root VM run (checklist for the controller, not an implementer)

Linux VM (Proxmox, systemd), a release build of `main` before this branch installed first.

- [ ] Install AgentPier from the previous release, run `sudo … vault.mjs install`, create two SSH keys and two SFTP password accesses (one with an allowed folder) against a real `sshd` with `PasswordAuthentication yes`; note the files under `<data>/ssh/passwords`.
- [ ] Update to the branch build; restart AgentPier before re-running install: password accesses keep working from files, the SSH settings say "update needed".
- [ ] Run `sudo … vault.mjs install` again (update to protocol 2); `status` shows the relay socket and `0 stored passwords`; restart AgentPier: the files under `<data>/ssh/passwords` are gone, `status` shows `2 stored passwords`, the vault notice shows no warning.
- [ ] Keys still sign (session `ssh`, **Test connection**).
- [ ] From a coding session: `sftp <alias>` and `scp file <alias>:` work for the access without a folder; `ssh_list_hosts` says `sftp`; the folder-restricted one works through `sftp_*` tools only; an agent's SFTP works.
- [ ] Change the password on the server only: **Test connection** says the sign-in was refused; `sftp <alias>` prints `agentpier-vault: SFTP_AUTH_FAILED`. Save the new password: works again, old revision gone (`password-list` via status count).
- [ ] Change the host key on the server: mismatch reported; saving the new key asks for the password.
- [ ] `grep` the password in `/var/lib/agentpier-vault`, the journal, `<data>` and `ps -ef` output during a transfer: only the record file (vault user, 0600) contains it.
- [ ] As the AgentPier user, `cat` a record file: permission denied.
- [ ] Stop the vault service: SFTP fails with the vault message, no file appears; start it again.
- [ ] `sudo … vault.mjs export --data-dir …`: password files are back (0600, owned by the user), AgentPier in file mode uses them.
- [ ] `sudo … vault.mjs remove`: the vault is gone; AgentPier works in file mode.
- [ ] Owner: the same run on macOS with a LaunchDaemon.
