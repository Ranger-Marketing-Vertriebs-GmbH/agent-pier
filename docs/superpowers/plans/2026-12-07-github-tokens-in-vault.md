# GitHub Tokens in the Key Vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In vault mode a GitHub connection's token lives only in the key vault, and `git`, `gh`, the agents' GitHub MCP server and the server's own GitHub calls keep working through a broker that never holds the token.

**Architecture:** The token is stored as one vault record of kind `github` per origin a connection needs; `repository-secrets/<id>.json` keeps only the refs. A broker in the AgentPier server (loopback CONNECT proxy for git, one Unix socket per session or agent for gh, plain loopback HTTP for the MCP server) authenticates each caller by a random access token, picks the record for the request's origin and streams the request through the vault's forwarder socket, which adds the token. The vault daemon gets per-kind bounds for `github` and protocol version 4; file mode is unchanged.

**Tech Stack:** Node.js ES modules (`node:http`, `node:https`, `node:tls`, `node:net`, `node:crypto`), `node:test` with strict assertions, real `git` (and `gh`, `nono` where installed) in integration tests, React + the i18n catalogs for the UI.

**Spec:** docs/superpowers/specs/2026-12-07-github-tokens-in-vault-design.md

## Global Constraints

- Node.js `^24.22.1 || >=26.12.1`; JavaScript ES modules; Prettier (two spaces, double quotes, semicolons, trailing commas, 90 columns). Run `npx prettier --write <files>` and `npx eslint <files> --max-warnings=0` before every commit.
- Source files ≤ 600 lines (`npm run check:structure`); tests and language catalogs are exempt. Today: `server/application/services.js` 599, `server/app.js` 595, `server/features/repositories/repository-store.js` 577, `vault/forwarder.mjs` 540. Add no line to `services.js` or `app.js`.
- No GitHub token, no `Basic` value and no access token in any log line, error message, audit line, HTTP answer or file outside the vault. Log lines name a holder kind, a hostname, a status and a failure code only.
- Tests never touch an installed vault, port 4380, the user's `~/.ssh`, `~/.gitconfig`, keychain, own `gh` login or the default tmux server. Vault tests run the real daemon or forwarder code unprivileged in a temp dir (`tests/helpers/vault-daemon-fixture.js`, `vault-forwarder-fixture.js`, `vault-token-backend-fixture.js`); socket paths stay under `/tmp/apv-`.
- Commits: English, prefixes `feat:` / `fix:` / `test:` / `docs:` / `chore:`, each ending with the trailer `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. No push; no direct change to `main`.
- UI text: German and English with the same keys and arguments, `npm run i18n:confirm`, updated `translation-lock.json` committed. Docs change in the same branch (Task 15).
- Record kind `github`; placement `{ in: "header", name: "authorization", prefix: "Basic " }`; secret `base64("x-access-token:" + token)`.
- Origins per connection host: `https://github.com` → `https://github.com`, `https://api.github.com`, `https://gist.github.com`, `https://uploads.github.com`; `https://<tenant>.ghe.com` → that origin, `https://api.<tenant>.ghe.com`, `https://uploads.<tenant>.ghe.com`; any other host (GitHub Enterprise Server) → the host's origin and `https://gist.<host>`.
- Daemon bounds for kind `github`: no body limit, 6 h total (`21_600_000` ms), 60 s idle unchanged, its own budget of 64 forwards at once. All other kinds keep 32 at once, 30 min, 64 MiB. Vault protocol version 4.
- A v3 daemon keeps serving Plane, Telegram and speech tokens; only kind `github` needs protocol 4. Until `install` ran again, GitHub tokens stay files with the reason `update-needed`. Under `proxy-or-ca` and `no-forwarder` they stay files too.
- An older release must read a marker file as "no token": the marker has no `token` member.
- File mode behaves exactly as today; every existing test of file mode stays green unchanged.
- The broker listens on `127.0.0.1` only. `CONNECT` to a host that is not granted answers 403. A client's `Authorization` never reaches GitHub on the token path.

## Review Focus

Each class is pinned by a test in the task named.

1. **A secret that escapes.** The token or its `Basic` value in a file under the data directory after the move (Task 12), in a response header GitHub reflects (Task 1), in a log line or an error text (Tasks 6, 7), in `hosts.yml`, `shell-env.sh` or Hermes `.env` (Tasks 10, 11, 12).
2. **A request that gets the wrong record or a record it must not get.** Host spelled with upper case, a trailing dot or a port; `CONNECT` target differing from SNI or `Host`; `gist.` and `api.` hosts of a connection the holder was not granted; an access token of another session; a request-smuggled second request on a kept-alive connection (Tasks 4, 6, 7, 8).
3. **Half-finished and mixed states.** A crash between put, marker and removal; one of a connection's records missing in the vault; a v3 daemon; a connection that fell back to a file beside one in the vault within the same session; a server restart with running sessions (port taken, sockets gone); export and take-in of N records for one connection (Tasks 2, 3, 4, 7, 10).
4. **Large and slow streams.** Bodies over 64 MiB in both directions, chunked uploads, back pressure, a client that goes away (the slot is freed once), `busy` while 64 github forwards run, the vault cutting the connection after the response head (Tasks 1, 6, 14).
5. **The rejected-token path.** Only a request without a body is repeated; the mark is per connection; anonymous requests never go through the vault and never carry a client credential; the mark ends with a successful check or a new token; gh and MCP pass the 401 on (Tasks 4, 6).

---

## File structure

**Create**

| File                                                  | Responsibility                                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `server/features/repositories/github-token-vault.js`  | Origins per host, the `Basic` secret, save/rotate/remove of a connection's record set, token-store adapter, start move |
| `server/features/repositories/repository-clone.js`    | `cloneEnvironment` and `runClone`, moved out of `repository-store.js` unchanged, plus the vault clone configuration    |
| `server/features/repositories/github-vault-launch.js` | Pure builders: scoped git config, gh `hosts.yml`/`config.yml`, CA bundle rule, gh socket location                      |
| `server/lib/der.js`                                   | The DER writer moved out of `gateway-tls.js`, shared with the broker CA                                                |
| `server/features/github-broker/access-tokens.js`      | Access tokens per holder with grants, persisted                                                                        |
| `server/features/github-broker/broker-routes.js`      | Access token + hostname → vault record, own token or refusal; rejected-token marks                                     |
| `server/features/github-broker/broker-ca.js`          | Broker CA (ECDSA P-256) on first use, leaf certificates, secure-context cache                                          |
| `server/features/github-broker/vault-exchange.js`     | Streams one client request through the forwarder socket or directly; vault error → HTTP answer                         |
| `server/features/github-broker/git-door.js`           | CONNECT handling, TLS termination, per-request forwarding, anonymous fallback                                          |
| `server/features/github-broker/gh-door.js`            | Request handler of a holder's Unix socket                                                                              |
| `server/features/github-broker/mcp-door.js`           | GHES-shaped paths → origin and path; request handler on the loopback listener                                          |
| `server/features/github-broker/github-broker.js`      | The listener, port and state persistence, sockets per holder, `issue`/`revoke`/`retain`                                |
| `server/application/github-vault-wiring.js`           | Builds token vault and broker from `services`, attaches them, moves at start, removes old copies                       |
| `docs/adr/0012-github-tokens-in-the-vault.md`         | The lasting decision record                                                                                            |
| Tests                                                 | One file per module under `tests/unit/` or `tests/integration/`, named in each task                                    |

**Modify**

| File                                                                                                        | Change                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `vault/forwarder.mjs`, `vault/agent-server.mjs`                                                             | Per-kind bounds and budget, reflected check for `Basic`, protocol 4           |
| `server/features/ssh/vault-token-wire.js`                                                                   | `basicToken(secret)`                                                          |
| `server/features/ssh/key-backend-vault.js`, `token-backend-vault.js`, `token-backend.js`                    | `VAULT_PROTOCOL = 4`, `fileReasonFor(kind)`                                   |
| `server/features/repositories/repository-store.js`                                                          | Marker-aware secrets, `credentialAccess`, clone through the door, `onChecked` |
| `server/features/repositories/github-token-check.js`                                                        | `token` optional, `knownType`                                                 |
| `server/features/repositories/github-credentials.js`                                                        | Vault wiring in `prepare`, `prepareAgent`, `write`, `discard`                 |
| `server/http/routes/repositories.js`                                                                        | Create, update, remove and list through `services.githubTokens`               |
| `server/application/vault-token-wiring.js`                                                                  | GitHub adapter, its own move, counts per connection                           |
| `server/features/tickets/ticket-service.js`, `sources/github.js`, `pr-forge.js`                             | `credentialAccess`, no `Authorization` without a token                        |
| `server/features/nono/nono-launch.js`                                                                       | `--open-port` for `launch.openPorts`                                          |
| `server/features/assistants/agent-github.js`                                                                | MCP environment in vault mode                                                 |
| `server/features/assistants/runtimes/openclaw/gateway-tls.js`                                               | Imports the DER writer                                                        |
| `server/application/shutdown.js`                                                                            | Closes the broker                                                             |
| `web/features/repositories/CredentialList.jsx`, `web/lib/i18n/{de,en}/…`                                    | Storage line per connection, vault notice wording                             |
| `tests/unit/cli-id-lists.test.js`                                                                           | `ROOT_ALLOWED`: `repository-store.js` → `repository-clone.js`                 |
| `docs/github-agents.md`, `docs/sandbox.md`, `docs/ssh-access.md`, `docs/adr/0011-…`, `docs/architecture.md` | Task 15                                                                       |

`vault/manifest.json` does not change: no file is added to the daemon.

---

### Task 1: Vault daemon and protocol 4

**Files:**

- Modify: `vault/forwarder.mjs:25-35` (limits), `:93-100` (`reflects`), `:384-395` and `:405`, `:488`, `:508`, `:529` (bounds in `forward`), `vault/agent-server.mjs:30`, `server/features/ssh/vault-token-wire.js` (end), `server/features/ssh/key-backend-vault.js:9-15`, `server/features/ssh/token-backend-vault.js:23-42`, `:96-108`, `server/features/ssh/token-backend.js:6-22`, `:53-76`
- Test: `tests/unit/vault-forwarder-bounds.test.js`, `tests/unit/vault-token-wire.test.js`, `tests/integration/vault-forwarder-daemon.test.js:98`, `tests/integration/token-backend-vault.test.js`, `tests/unit/token-backend.test.js`

**Interfaces:**

- Produces: `forwarderLimits.kinds = { github: { maxRequests: 64, requestMs: 21_600_000, maxBodyBytes: Infinity } }` (a test's `limits` may override `kinds`); `basicToken(secret: string): string | null` in `vault-token-wire.js`; `backend.fileReasonFor(kind: string): null | "update-needed" | "no-forwarder" | "proxy-or-ca"` on both token backends; `VAULT_PROTOCOL === 4`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/unit/vault-forwarder-bounds.test.js (records put with kind "github" / "plane")
test("a github record passes a body over maxBodyBytes in both directions", async (t) => {
  // limits: { ...forwarderLimits, maxBodyBytes: 1024 }; upload 4096 bytes, download 4096 bytes
  assert.equal(up.status, 200);
  assert.equal(up.received, 4096);
  assert.equal(down.body.length, 4096);
});
test("a plane record with the same body still answers too-large", async (t) => {
  assert.equal(answer.headers["agentpier-vault-error"], "too-large");
});
test("github forwards have their own budget", async (t) => {
  // limits: maxRequests 2, kinds.github.maxRequests 3; hold 2 plane + 3 github requests open
  assert.equal(fourthGithub.headers["agentpier-vault-error"], "busy");
  assert.equal(thirdPlane.headers["agentpier-vault-error"], "busy");
  // after one github request ends, the next github request is forwarded
});
test("a github request ends after kinds.github.requestMs, not requestMs", async (t) => {
  // requestMs 50, kinds.github.requestMs 400, destination trickles a byte every 20 ms
  assert.ok(elapsed >= 350);
});
test("a response that reflects the raw token of a Basic record answers reflected", async (t) => {
  // secret = base64("x-access-token:ghp_reflectme"); destination answers X-Echo: ghp_reflectme
  assert.equal(answer.headers["agentpier-vault-error"], "reflected");
});
// tests/unit/vault-token-wire.test.js
assert.equal(basicToken(Buffer.from("x-access-token:a:b").toString("base64")), "a:b");
assert.equal(basicToken("not base64 !"), null);
assert.equal(basicToken(Buffer.from("nocolon").toString("base64")), null);
// tests/integration/vault-forwarder-daemon.test.js
test("version reports protocol 4, the forwarder socket and the token count", …);
// tests/integration/token-backend-vault.test.js (daemon fixture started with protocol 3)
test("a protocol 3 vault takes plane tokens and leaves github tokens as files", async (t) => {
  assert.equal(backend.fileReason, null);
  assert.equal(backend.fileReasonFor("github"), "update-needed");
  assert.equal(await backend.put({ kind: "github", origin, placement }, secret), null);
  assert.match(await backend.put({ kind: "plane", origin, placement }, secret), /^[0-9a-f-]{36}$/);
});
```

- [ ] **Step 2: Run them** — `node --test tests/unit/vault-forwarder-bounds.test.js tests/unit/vault-token-wire.test.js tests/integration/vault-forwarder-daemon.test.js tests/integration/token-backend-vault.test.js`. Expected: FAIL (`basicToken` is not exported; `too-large`; protocol 3).
- [ ] **Step 3: Implement.** In `forward`, take `const bounds = { ...limits, ...(limits.kinds?.[record.kind] ?? {}) }` and count `active` per budget key (`record.kind` when it has an entry in `limits.kinds`, else `""`). `reflects` gets the record and adds `basicToken(record.secret)` to its forms only when `record.placement.prefix === "Basic "`. Set `protocolVersion = 4` and `VAULT_PROTOCOL = 4`; keep `TOKEN_PROTOCOL = 3` and add `const kindProtocol = { github: 4 }`, used by `fileReasonFor(kind)` and by `put`. If the daemon fixture cannot start an older protocol, give `vault/agent-server.mjs` no switch: stub `VaultClient.versionInfo` in the test instead.
- [ ] **Step 4: Run tests** — the command of Step 2 plus `node --test tests/unit/vault-status.test.js tests/unit/vault-forwarder.test.js tests/unit/vault-manifest.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git add vault server/features/ssh tests && git commit -m "feat: vault bounds for GitHub tokens and protocol 4" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 2: A connection's record set

**Files:**

- Create: `server/features/repositories/github-token-vault.js`, `server/features/repositories/repository-clone.js`, `tests/integration/github-token-vault.test.js`
- Modify: `server/features/repositories/repository-store.js:89-170` (moved out), `:266-374`, `server/features/repositories/github-token-check.js:71-103`, `server/http/routes/repositories.js:19-63`, `tests/unit/cli-id-lists.test.js` (`ROOT_ALLOWED` entry renamed, same reason text)
- Test: `tests/integration/github-token-vault.test.js`, `tests/integration/github-token-check.test.js`

**Interfaces:**

- Consumes: `backend.put/remove/list/holds/access/fileReasonFor` (Task 1).
- Produces:
  - `githubOrigins(host: string): string[]`, `basicSecret(token: string): string`, `tokenOfBasic(secret: string): string | null`, `GITHUB_KIND = "github"`, `GITHUB_PLACEMENT`.
  - `new GithubTokenVault({ repositories, tokens, originFor = (origin) => origin, onSaved = () => {}, log = console })`; `async create(input) → credential`; `async update(id, input) → credential`; `async remove(id) → void`; `refs(id) → { [origin]: ref } | null`; `access(id, origin) → { ref, fetchImpl } | null`; `view(credential) → { ...credential, tokenStorage: "vault" | "file", tokenFileReason: string | null }`. `originFor` is the only test seam: it maps a logical origin to the origin stored in the record (identity in production).
  - `RepositoryStore`: `createCredential(input, { vaultRefs = null, fileReason = null } = {})`, `updateCredential(id, input, { vaultRefs = null, fileReason = null } = {})`, `secret(id) → { token } | { vaultRefs } | null`, `credentialAccess(id, origin) → { token: string, fetchImpl } | { token: null, fetchImpl } | null`, properties `vault` (the `GithubTokenVault` or null) and `onChecked` (`(id, result) => void` or null). `token(id)` keeps answering the plaintext token or null.
  - `checkGithubToken({ host, token = null, knownType = null, … })`: without a token it sends no `Authorization` and reports `tokenType: knownType`.
  - Marker file: `{ "vaultRefs": { "<origin>": "<ref>", … } }`. Credential metadata gains `tokenType` (set at every token save from the prefix) and `tokenFileReason` (`"host-tls" | "host-unreachable"` or absent).

- [ ] **Step 1: Write the failing tests** (real daemon via `startTokenVault`, a loopback fake GitHub, `originFor` mapping every logical origin to it)

```js
test("origins per host kind", () => {
  assert.deepEqual(githubOrigins("https://github.com"), [
    "https://github.com", "https://api.github.com",
    "https://gist.github.com", "https://uploads.github.com",
  ]);
  assert.deepEqual(githubOrigins("https://acme.ghe.com"), [
    "https://acme.ghe.com", "https://api.acme.ghe.com", "https://uploads.acme.ghe.com",
  ]);
  assert.deepEqual(githubOrigins("https://git.corp.example"), [
    "https://git.corp.example", "https://gist.git.corp.example",
  ]);
});
test("create stores one record per origin and a marker without a token", async (t) => {
  const saved = await vault.create({ name: "n", host: "https://git.corp.example", token: "ghp_abc" });
  const file = JSON.parse(fs.readFileSync(store.secretFile(saved.id), "utf8"));
  assert.deepEqual(Object.keys(file), ["vaultRefs"]);
  assert.deepEqual(Object.keys(file.vaultRefs).sort(), githubOrigins("https://git.corp.example").sort());
  assert.equal(store.token(saved.id), null); // what an older release reads
  const records = await backend.list();
  assert.ok(records.every((r) => r.kind === "github" && r.placement.prefix === "Basic "));
  assert.equal(saved.tokenType, "classic");
  assert.equal(fakeGithub.lastAuthorization, `Basic ${basicSecret("ghp_abc")}`); // the check ran through the records
  assert.equal(vault.view(saved).tokenStorage, "vault");
});
for (const reason of ["tls", "unreachable"])
  test(`a host the vault cannot reach (${reason}) keeps the token a file`, async (t) => {
    const saved = await vault.create(input);
    assert.equal(store.token(saved.id), "ghp_abc");
    assert.deepEqual(await backend.list(), []);
    assert.equal(vault.view(saved).tokenFileReason, `host-${reason}`);
  });
test("rotation writes new records, switches the marker, then removes the old records", …);
test("a marker write that throws removes the new records and keeps the old token usable", …);
test("remove deletes the records and the file", …);
test("with fileReasonFor('github') set the token is written as { token } and the view names the reason", …);
test("a check answered while the token was rotated is dropped", …); // repository-store.js:364-370
```

- [ ] **Step 2: Run them** — `node --test tests/integration/github-token-vault.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** First move `cloneEnvironment` and `runClone` to `repository-clone.js` unchanged (this frees the lines the store needs) and rename the `ROOT_ALLOWED` key. `create`/`update` follow `TicketService.withToken` (`ticket-service.js:501-`): put every record, confirm kind and binding through `backend.list()`, run `checkGithubToken` with `fetchImpl` from `backend.access(ref)` for the API origin, wrapped so that a `VAULT_FORWARD_FAILED` with `reason` `tls` or `unreachable` is remembered; on that reason remove the records and write `{ token }` with `fileReason`; otherwise let the store write the marker and store the check result as `tokenCheck`. The routes call `services.githubTokens` (read per request) and answer `view(...)` for every credential; in file mode `GithubTokenVault` delegates to the store. `checkCredential` compares the secret file's JSON text for staleness and calls `onChecked`.
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/integration/github-token-check.test.js tests/integration/github-credentials.test.js tests/unit/cli-id-lists.test.js && npm run check:structure`. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: keep a GitHub connection's token as vault records per origin" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 3: Move at start, reconciliation, counts, export and take-in

**Files:**

- Create: `server/application/github-vault-wiring.js`, `tests/integration/github-vault-move.test.js`
- Modify: `server/features/repositories/github-token-vault.js`, `server/application/vault-token-wiring.js:66-93`, `:108-139`, `:165-190`, `server/features/ssh/token-backend.js:26-39` (adapter contract comment: `markerGroups`)
- Test: `tests/integration/github-vault-move.test.js`, `tests/integration/vault-token-wiring.test.js`, `tests/integration/vault-token-backups.test.js`

**Interfaces:**

- Consumes: `GithubTokenVault` (Task 2).
- Produces: `GithubTokenVault.tokenStore() → { kind: "github", markers(): string[], markerGroups(): string[][], plaintext(): [{ id, origin, placement, secret }], commit: () => false, settle(): void, takeIn(ref, secret): boolean }`; `GithubTokenVault.moveAll() → Promise<{ moved: number, left: number }>`; `wireGithubVault(services, { log }) → { adapter, move }`, which also sets `services.githubTokens` and `services.repositories.vault`.

- [ ] **Step 1: Write the failing tests**

```js
test("the start moves every plaintext GitHub token and leaves markers only", async (t) => {
  await wireVaultTokens(services, { log });
  for (const id of ids) assert.deepEqual(Object.keys(readSecret(id)), ["vaultRefs"]);
  assert.equal((await backend.list()).filter((r) => r.kind === "github").length, 2 + 4);
});
test("a crash after the puts leaves stray records the same start removes", …);
test("a connection whose host the vault cannot reach stays a file; the others move", …);
test("a protocol 3 vault moves plane tokens and leaves GitHub tokens with update-needed", …);
test("the status counts one token per connection, not per record", async (t) => {
  assert.equal((await status.read()).tokensInVault, 2);
});
test("a connection with one record missing in the vault needs attention once", …);
test("reconciliation removes github records no marker names and keeps them when repositories.json cannot be read", …);
test("take-in writes { token } back from any of a connection's exported records and deletes all of its files", async (t) => {
  // vault-export/http-tokens/<ref>.json for each of the 4 refs, secret = Basic value
  const result = await takeInExportedTokens({ dataDir, adapters, log });
  assert.equal(result.taken, 4);
  assert.deepEqual(result.left, []);
  assert.deepEqual(readSecret(id), { token: "ghp_abc" });
});
test("take-in refuses a record whose decoded token differs from the one already taken in", …);
```

- [ ] **Step 2: Run them** — `node --test tests/integration/github-vault-move.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `wireVaultTokens` appends the adapter from `wireGithubVault`, keeps it out of `moving` (the generic `moveOne` commits one ref per id and has no pre-commit check) and calls `move()` after `moveTokensToVault` and before `reconcileTokens`. `tokenCounts` reads `adapter.markerGroups?.()` and falls back to one group per marker: a group is in the vault when `holds` is true for all of its refs, and needs attention when it is false for any. `takeIn` answers true for every ref of the marker it replaced: after writing `{ token }` it remembers that marker's refs (and the token) in memory for the rest of the run. `plaintext()` exists for the counts and the `outside-limits` reason.
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/integration/vault-token-wiring.test.js tests/integration/vault-token-move.test.js tests/integration/vault-token-backups.test.js tests/unit/vault-export-tokens.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: move GitHub tokens into the key vault at start and take exports back in" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 4: Broker core: access tokens, grants, routes, rejected marks

**Files:**

- Create: `server/features/github-broker/access-tokens.js`, `server/features/github-broker/broker-routes.js`, `tests/unit/github-broker-routes.test.js`

**Interfaces:**

- Consumes: `GithubTokenVault.refs(id)`, `githubOrigins(host)`, `repositories.credential(id)`.
- Produces:
  - Holder names: `session:<sessionId>`, `agent:<agentId>`, `mcp:<credentialId>:<level>`, `server:<credentialId>`.
  - Grants: `{ hosts: { [hostname]: credentialId }, sandboxed: boolean }` (`hostname` is the connection's native host, e.g. `github.com`).
  - `new AccessTokens({ file })`; `issue(holder, grants) → token` (32 random bytes, base64url; the same holder keeps its token, grants are replaced); `resolve(token) → { holder, grants } | null`; `revoke(holder) → boolean`; `retain(keep: (holder) => boolean) → number`; `holders() → string[]`. `file` is JSON, mode 0600, written atomically on every change.
  - `new BrokerRoutes({ accessTokens, githubTokens, repositories })`; `route(token, hostname) → null | { holder, credentialId, origin, mode: "vault", ref } | { holder, credentialId, origin, mode: "anonymous" } | { holder, credentialId, origin, mode: "own" }`; `granted(token) → { holder, grants } | null`; `markRejected(credentialId)`; `clearRejected(credentialId)`; `rejected(credentialId) → boolean`.
  - `mode: "own"`: the connection's token is a file (per-connection fallback); the caller's own `Authorization` is passed on. `mode: "anonymous"`: the mark stands.

- [ ] **Step 1: Write the failing tests**

```js
test("a token routes the hosts of its granted connections only", () => {
  const token = tokens.issue("session:s1", { hosts: { "github.com": "c1" }, sandboxed: false });
  for (const host of ["github.com", "api.github.com", "gist.github.com", "uploads.github.com"])
    assert.equal(routes.route(token, host).ref, refs[`https://${host}`]);
  for (const host of ["GitHub.com", "github.com.", "github.com:443", "evil.github.com", "example.com", ""])
    assert.equal(routes.route(token, host)?.mode ?? null, host === "GitHub.com" ? "vault" : null);
  assert.equal(routes.route("wrong", "github.com"), null);
});
test("a connection that became a file routes as own, one missing a record routes as null", …);
test("a removed connection routes nothing", …);
test("tokens survive a restart and a holder keeps its token", () => {
  const again = new AccessTokens({ file });
  assert.deepEqual(again.resolve(token).grants, grants);
  assert.equal(again.issue("session:s1", grants), token);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
test("revoke and retain drop holders", …);
test("a rejected mark is per connection and ends with clearRejected", () => {
  routes.markRejected("c1");
  assert.equal(routes.route(token, "github.com").mode, "anonymous");
  assert.equal(routes.route(other, "git.corp.example").mode, "vault");
  routes.clearRejected("c1");
  assert.equal(routes.route(token, "github.com").mode, "vault");
});
```

- [ ] **Step 2: Run it** — `node --test tests/unit/github-broker-routes.test.js`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.** Hostnames are lower-cased; anything that is not a bare DNS name is refused. Tokens are looked up through a map keyed by their SHA-256. Rejected marks live in memory: after a restart the first 401 sets the mark again.
- [ ] **Step 4: Run tests** — Step 2's command. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server/features/github-broker tests && git commit -m "feat: access tokens and routes of the GitHub broker" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 5: Broker CA and leaf certificates

**Files:**

- Create: `server/lib/der.js`, `server/features/github-broker/broker-ca.js`, `tests/unit/github-broker-ca.test.js`
- Modify: `server/features/assistants/runtimes/openclaw/gateway-tls.js:6-56` (imports the writer from `server/lib/der.js`)

**Interfaces:**

- Produces: `loadBrokerCa({ dir, now = Date.now }) → { caFile: string, caPem: string, contextFor(hostname) → tls.SecureContext }`. Files `<dir>/ca.pem` (0644) and `<dir>/ca-key.pem` (0600) in a 0700 folder, made on first use. CA: ECDSA P-256, `CA:TRUE, pathlen:0`, key usage `keyCertSign`, valid 10 years. Leaf: ECDSA P-256, one `dNSName` SAN, `CA:FALSE`, extended key usage `serverAuth`, key usage `digitalSignature`, valid from one hour before `now` for 7 days, cached per hostname and renewed one day before it ends.

- [ ] **Step 1: Write the failing test**

```js
test("the CA is made once and reused", (t) => {
  const first = loadBrokerCa({ dir });
  assert.equal(loadBrokerCa({ dir }).caPem, first.caPem);
  const ca = new X509Certificate(first.caPem);
  assert.equal(ca.ca, true);
  assert.equal(fs.statSync(path.join(dir, "ca-key.pem")).mode & 0o777, 0o600);
});
test("a leaf verifies against the CA for its host only, in a real handshake", async (t) => {
  const server = tls.createServer({ SNICallback: (name, cb) => cb(null, ca.contextFor(name)) });
  // tls.connect({ ca: ca.caPem, servername: "github.com", ALPNProtocols: ["http/1.1"] }) → authorized
  assert.equal(peer.subjectaltname, "DNS:github.com");
  assert.ok(new X509Certificate(peer.raw).checkIssued(new X509Certificate(ca.caPem)));
  // tls.connect with checkServerIdentity for "api.github.com" against that leaf → rejects
});
test("a leaf is renewed one day before it ends", …); // injected now
test("gateway-tls still issues a certificate OpenClaw pins", …); // existing gateway-tls test, unchanged
```

- [ ] **Step 2: Run it** — `node --test tests/unit/github-broker-ca.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `loadBrokerCa` with the DER writer; no `openssl` call. The serial number is 16 random bytes with the top bit cleared.
- [ ] **Step 4: Run tests** — Step 2's command plus the existing gateway TLS tests (`node --test $(grep -l "gateway-tls" tests/unit/*.test.js tests/integration/*.test.js)`). Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: certificate authority of the GitHub broker" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 6: Forwarder exchange, listener and the git door

**Files:**

- Create: `server/features/github-broker/vault-exchange.js`, `git-door.js`, `github-broker.js`, `tests/integration/github-broker-git-door.test.js`
- Modify: `server/application/github-vault-wiring.js`, `server/application/shutdown.js:82`

**Interfaces:**

- Consumes: `BrokerRoutes` (Task 4), `loadBrokerCa` (Task 5), `forwarderSocketFor(agentSocket)`, `VAULT_TOKEN_HEADER`, `VAULT_ERROR_HEADER`.
- Produces:
  - `forwardExchange({ socket, ref, req, res, path = req.url }) → Promise<{ status: number | null, vaultError: string | null }>`: streams `req` to the forwarder with the control header, without the client's `authorization`, `proxy-*`, `host` and hop-by-hop headers, and streams the answer back; resolves when the exchange ended. With `res: null` it resolves at the response head with `{ status, vaultError, response }` and the caller pipes.
  - `directExchange({ origin, req, res, path = req.url, keepAuthorization = false, request = https.request }) → Promise<{ status }>`.
  - `vaultAnswer(code) → { status, text }`: `busy` → 503, `unknown-token` → 401, `timeout` → 504, `too-large` → 413, `bad-request` → 400, `unreachable`, `tls`, `reflected` → 502; `text` is one plain-text line without a host or ref.
  - `new GithubBroker({ dataDir, routes, accessTokens, forwarderSocket, directRequest, log })`; `async start() → { port }`; `port`; `caFile`; `issue(holder, grants) → { token, socket: string | null }` (socket from Task 7); `revoke(holder)`; `retain(keep)`; `async close()`. State in `<dataDir>/github-broker/` (`state.json` with the port, `access.json`, `ca.pem`, `ca-key.pem`). The port is kept across restarts as `runtime-proxy.js:143-164` does; a taken port means a new one and one warning.
  - `createGitDoor({ routes, ca, forwarderSocket, directRequest, log }) → { connect(req, socket, head) }`.

- [ ] **Step 1: Write the failing tests** (real forwarder via `startForwarder`, records whose origin is a loopback fake GitHub serving `git http-backend`; the client is real `git` with `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `HOME` in the temp dir and `http.https://git.corp.example/.proxy=http://x:<token>@127.0.0.1:<port>`, `.sslCAInfo=<caFile>`, `.proxyAuthMethod=basic`)

```js
test("clone, fetch, push, shallow clone and a submodule on the same host work without any credential", …);
test("the fake GitHub saw only the Basic value, never the client's Authorization", async (t) => {
  assert.deepEqual([...fake.authorizations], [`Basic ${basicSecret("ghp_abc")}`]);
});
test("CONNECT without Proxy-Authorization answers 407, with a wrong token 407", …);
test("CONNECT to a host that is not granted answers 403", …);
test("CONNECT to a port other than 443 answers 403", …);
test("a Host header that names another host than the CONNECT target answers 421 and reaches nothing", …);
test("only http/1.1 is offered", …); // ALPN of a raw TLS client
test("busy answers 503, an unknown record 401 with a plain-text reason", …);
test("a 401 for info/refs marks the connection, is repeated without the token and the clone of a public repository succeeds", async (t) => {
  assert.equal(routes.rejected("c1"), true);
  assert.equal(direct.requests[0].headers.authorization, undefined);
  assert.equal(forwarder.requestsAfterMark, 0);
});
test("a 401 for a POST is passed on and not repeated", …);
test("a client that goes away ends the forwarder request", …);
test("the vault cutting the connection after the head ends the client connection", …);
test("no log line holds the access token, the token or the Basic value", …);
test("the port is kept across a restart and replaced when taken", …);
```

- [ ] **Step 2: Run it** — `node --test tests/integration/github-broker-git-door.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** One `http.Server` on `127.0.0.1`; its `connect` event goes to the git door, which answers `200 Connection Established` and hands the socket to an `https.Server` that never listens (`SNICallback` from `ca.contextFor`, `ALPNProtocols: ["http/1.1"]`), remembering route and holder per socket. Every request on that connection is checked again against the CONNECT target. `wireGithubVault` builds the broker only in vault mode, starts it before the move and registers `close` in `shutdown.js` beside the token monitor.
- [ ] **Step 4: Run tests** — Step 2's command. Expected: PASS (skips only when `git` is missing, with a logged reason).
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: git door of the GitHub broker" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 7: The gh door

**Files:**

- Create: `server/features/github-broker/gh-door.js`, `tests/integration/github-broker-gh-door.test.js`
- Modify: `server/features/github-broker/github-broker.js`, `server/features/repositories/github-vault-launch.js` (created here with `ghSocketLocation` only)

**Interfaces:**

- Consumes: `forwardExchange`, `directExchange`, `vaultAnswer`, `BrokerRoutes.route/granted`.
- Produces:
  - `ghSocketLocation(dataDir, holder, { home = os.homedir() }) → string`: `~/.agentpier-gh/<hash8 of the physical data dir>/<hash16 of holder>.sock`, or `/tmp/agentpier-gh-<uid>-<hash20>/<hash16>.sock` when the first is longer than 100 bytes (the rule of `ssh-agent-socket.js:46-52`); folders 0700.
  - `GITHUB_DOWNLOAD_HOSTS = ["objects.githubusercontent.com", "release-assets.githubusercontent.com", "codeload.github.com", "raw.githubusercontent.com", "gist.githubusercontent.com"]`.
  - `createGhDoor({ routes, forwarderSocket, directRequest, log }) → (req, res) => void`.
  - `GithubBroker.issue(holder, grants)` now listens on the holder's socket (mode 0600) for `session:` and `agent:` holders and answers its path; `revoke` closes and unlinks it; `start()` listens again for every persisted holder, replacing a stale socket file.

- [ ] **Step 1: Write the failing tests** (plain HTTP over the Unix socket, as gh sends it)

```js
test("a granted host goes through the forwarder with the record of its origin", async (t) => {
  const answer = await overSocket(socket, { host: "api.github.com", path: "/user",
    headers: { authorization: `token ${token}` } });
  assert.equal(answer.status, 200);
  assert.equal(fake.lastAuthorization, `Basic ${basicSecret("ghp_abc")}`);
});
test("a 302 of a granted host is passed on with its Location", …);
test("another host is passed on without Authorization or Cookie", async (t) => {
  assert.equal(direct.requests[0].headers.authorization, undefined);
});
test("a wrong or missing access token answers 401 for a granted host and is still dropped for other hosts", …);
test("a sandboxed holder reaches granted hosts and GITHUB_DOWNLOAD_HOSTS only; anything else answers 403", …);
test("a host whose connection is a file keeps the caller's Authorization and goes direct", …);
test("GitHub's 401 is passed on and sets no mark", …);
test("after a restart the same socket path answers again", …);
test("the socket path stays under 104 bytes for a long data directory", …);
```

- [ ] **Step 2: Run it** — `node --test tests/integration/github-broker-gh-door.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** The holder is known from the socket; the `Authorization: token <access token>` must still match that holder's token for granted hosts. The target host is the `Host` header.
- [ ] **Step 4: Run tests** — Step 2's command. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: gh door of the GitHub broker" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 8: The MCP door

**Files:**

- Create: `server/features/github-broker/mcp-door.js`, `tests/unit/github-broker-mcp-door.test.js`
- Modify: `server/features/github-broker/github-broker.js` (the loopback server's `request` event)

**Interfaces:**

- Produces: `mcpTarget(host: string, url: string) → { origin: string, path: string } | null`; `createMcpDoor({ routes, forwarderSocket, log }) → (req, res) => void`. A holder `mcp:<credentialId>:<level>` has exactly one granted host; `Authorization: Bearer <access token>` selects it.

- [ ] **Step 1: Write the failing test**

```js
test("GHES-shaped paths map to the API and uploads hosts", () => {
  const dotcom = "https://github.com";
  assert.deepEqual(mcpTarget(dotcom, "/api/v3/repos/o/r/issues?state=open"),
    { origin: "https://api.github.com", path: "/repos/o/r/issues?state=open" });
  assert.deepEqual(mcpTarget(dotcom, "/api/graphql"), { origin: "https://api.github.com", path: "/graphql" });
  assert.deepEqual(mcpTarget(dotcom, "/api/uploads/repos/o/r/releases/1/assets?name=a"),
    { origin: "https://uploads.github.com", path: "/repos/o/r/releases/1/assets?name=a" });
  assert.deepEqual(mcpTarget("https://acme.ghe.com", "/api/v3/user"),
    { origin: "https://api.acme.ghe.com", path: "/user" });
  assert.deepEqual(mcpTarget("https://git.corp.example", "/api/v3/user"),
    { origin: "https://git.corp.example", path: "/api/v3/user" });
  for (const url of ["/", "/api/v3", "/api/v3/../x", "//api/v3/user", "/raw/o/r/main/f", "http://x/api/v3/user"])
    assert.equal(mcpTarget(dotcom, url), null);
});
test("a request with the holder's Bearer token is forwarded with the record of the mapped origin", …);
test("without the token, with a session's token or with a path outside the three prefixes nothing is forwarded (401, 401, 404)", …);
test("GitHub's 401 is passed on and sets no mark", …);
```

- [ ] **Step 2: Run it** — `node --test tests/unit/github-broker-mcp-door.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `mcpTarget` and the handler; only tokens of `mcp:` holders are accepted on this door.
- [ ] **Step 4: Run tests** — Step 2's command. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: MCP door of the GitHub broker" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 9: The server's own GitHub calls

**Files:**

- Modify: `server/features/repositories/repository-store.js` (`checkCredential`, `discover`, `cloneRepository`), `server/features/repositories/repository-clone.js`, `server/features/tickets/ticket-service.js:118-149`, `server/features/tickets/sources/github.js:40-45`, `server/features/tickets/pr-forge.js:29-34`, `server/application/github-vault-wiring.js`
- Test: `tests/integration/github-vault-consumers.test.js` (new), `tests/integration/ticket-source-github.test.js`, `tests/integration/github-token-check.test.js`

**Interfaces:**

- Consumes: `RepositoryStore.credentialAccess(id, origin)` (Task 2), `GithubBroker.issue`, `port`, `caFile` (Task 6), `BrokerRoutes.clearRejected`.
- Produces: `vaultCloneSetup(broker, credential) → { configs: string[], cleanup(): void }` in `repository-clone.js`: issues `server:<credentialId>` for the clone and answers the `-c` values (`http.https://<host>/.proxy`, `.sslCAInfo`, `.proxyAuthMethod=basic`); `cleanup` revokes the holder. `RepositoryStore.broker` (set by the wiring, null in file mode).

- [ ] **Step 1: Write the failing tests** (real daemon and broker, loopback fake GitHub)

```js
test("check, monitor run and discovery reach GitHub with the Basic value and no Bearer header", async (t) => {
  const checked = await store.checkCredential(id);
  assert.equal(checked.tokenCheck.state, "valid");
  assert.equal(checked.tokenCheck.tokenType, "classic"); // from the saved type
  assert.deepEqual(checked.tokenCheck.scopes, ["repo"]); // from the response header
  await store.discover({ credentialId: id });
  assert.ok(fake.authorizations.every((value) => value.startsWith("Basic ")));
});
test("a successful check clears the rejected mark, a failed one keeps it", …);
test("the ticket source and the PR forge work with token null", …);
test("the server-side clone runs through the git door and writes no credential.json", async (t) => {
  await store.clone({ credentialId: id, url, parentDirectory, folderName: "r" });
  assert.equal(fs.existsSync(path.join(parentDirectory, "r", ".git")), true);
  assert.deepEqual(tokens.holders().filter((h) => h.startsWith("server:")), []);
});
test("in file mode all four use the token as before", …);
```

- [ ] **Step 2: Run it** — `node --test tests/integration/github-vault-consumers.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `sources/github.js` and `pr-forge.js` leave `Authorization` out when `access.token` is null. `githubAccess` uses `credentialAccess(id, new URL(githubApiBase(host)).origin)`. The wiring sets `repositories.onChecked` to clear the mark for the states `valid` and `expiring`, and `GithubTokenVault`'s `onSaved` to clear it for a new token.
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/integration/ticket-source-github.test.js tests/integration/github-token-check.test.js && npm run check:structure`. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: the server uses GitHub tokens through the key vault" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 10: Session launch wiring

**Files:**

- Modify: `server/features/repositories/github-vault-launch.js`, `server/features/repositories/github-credentials.js:103-115` (constructor: `broker`), `:155-183` (`write`), `:184-259` (`prepare`), `:428-439` (`discard`), `server/features/nono/nono-launch.js:189`, `server/application/github-vault-wiring.js`
- Test: `tests/unit/github-vault-launch.test.js` (new), `tests/integration/github-credentials.test.js`, `tests/integration/shell-github-credentials.test.js`, the nono launch test that covers `--open-port` for adapters

**Interfaces:**

- Consumes: `GithubBroker.issue/revoke/port/caFile`, `GithubTokenVault.refs(id)`, `ghSocketLocation`.
- Produces: `vaultGitConfig(hosts: string[], { port, token, caFile }) → [key, value][]` (for each host and `gist.<host>`: `http.https://<h>/.proxy` = `http://x:<token>@127.0.0.1:<port>`, `http.https://<h>/.sslCAInfo`, `http.https://<h>/.proxyAuthMethod` = `basic`, and `credential.https://<h>.helper` = `""`); `ghVaultFiles(hosts, { token, socket }) → { hosts: object, config: { version: 1, http_unix_socket: socket } }`; `caBundle({ inherited: string | undefined, caFile, folder }) → string` (the broker CA file, or `<folder>/ca-bundle.pem` holding the inherited file's certificates plus the broker CA); `GithubCredentials` option `broker` (null: file mode); launch member `openPorts: number[]`, which `nono-launch.js` turns into `--open-port <port>` for each.

- [ ] **Step 1: Write the failing tests**

```js
test("a coding session with a connection in the vault gets broker wiring and no token", async (t) => {
  const launch = await github.prepare({ id: "s1", account, cwd, launch: { env: {}, args: [] } });
  const hosts = readJson(path.join(folder, "hosts.yml"));
  assert.equal(hosts["github.com"].oauth_token, tokens.issue("session:s1", grants));
  assert.equal(readJson(path.join(folder, "config.yml")).http_unix_socket, ghSocketLocation(dataDir, "session:s1"));
  const config = gitConfigOf(launch.env);
  assert.equal(config["http.https://github.com/.proxy"], `http://x:${hosts["github.com"].oauth_token}@127.0.0.1:${broker.port}`);
  assert.equal(config["http.https://gist.github.com/.sslCAInfo"], broker.caFile);
  assert.equal(config["http.https://github.com/.proxyAuthMethod"], "basic");
  assert.ok(!Object.values(launch.env).some((value) => String(value).includes("--git-credential")));
  assert.deepEqual(launch.openPorts, [broker.port]);
  assert.ok(launch.sandboxGrants.some((g) => g.access === "socket" && g.path.endsWith(".sock")));
  assert.ok(launch.sandboxGrants.some((g) => g.access === "read" && g.path === broker.caFile));
  assert.ok(!fileTreeText(folder).includes("ghp_abc"));
});
test("an inherited GIT_SSL_CAINFO becomes a bundle with the broker CA, granted for reading", …);
test("a session with one connection in the vault and one as a file wires each host its own way", …);
test("a shell session gets the git part only and keeps the owner's GH_CONFIG_DIR", …);
test("reload keeps the access token and the socket; discard revokes both", …);
test("a sandboxed launch carries --open-port <broker port>; an unsandboxed one does not", …);
test("file mode prepares exactly what it prepared before", …); // existing assertions, unchanged
```

- [ ] **Step 2: Run it** — `node --test tests/unit/github-vault-launch.test.js tests/integration/github-credentials.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `prepare` splits the selections by `repositories.secret(id)`: marker → broker wiring, `{ token }` → today's helper. The grants passed to `issue` name every selected host; `sandboxed` is `Boolean(launch.sandbox?.profile)` if the launch carries the profile at that point, else the caller passes it (check `session-lifecycle.js:278` and `session-reload-lifecycle.js:175-182`; add the member to `input()` there if needed). `write` puts the access token of the folder's holder into `hosts.yml` for vault hosts and `disabledToken` when the folder has no holder. `wireGithubVault` hands the broker to `services.github` and calls `broker.retain` with the holders of existing `github-sessions/*` folders.
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/integration/shell-github-credentials.test.js tests/integration/session-github-status.test.js` and the nono launch tests. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: sessions use GitHub through the broker in vault mode" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 11: Agents: shell and MCP server

**Files:**

- Modify: `server/features/repositories/github-credentials.js:270-317` (`prepareAgent`), `:323-331` (`discardAgent`), `server/features/assistants/agent-github.js:51-56`, `:179-208`, `:210-222`
- Test: `tests/integration/agent-github.test.js`, `tests/integration/agent-github-exec.test.js`, `tests/integration/agent-github-read-only.test.js`, `tests/unit/agent-github.test.js`

**Interfaces:**

- Consumes: `GithubBroker.issue("agent:<id>", …)`, `issue("mcp:<credentialId>:<level>", …)`, `port`; `vaultGitConfig`, `ghVaultFiles`, `caBundle`.
- Produces: `githubServerEnv(host, token, { brokerUrl = null } = {})`: with `brokerUrl` it answers `{ GITHUB_PERSONAL_ACCESS_TOKEN: <access token>, GITHUB_HOST: brokerUrl }` for every host kind.

- [ ] **Step 1: Write the failing tests**

```js
test("an agent's shell-env.sh wires git and gh to the broker and holds no token", (t) => {
  github.prepareAgent("a1", credentialId, "write");
  const text = fs.readFileSync(path.join(folder, "shell-env.sh"), "utf8");
  assert.match(text, /http\.https:\/\/github\.com\/\.proxy/);
  assert.ok(!text.includes("--git-credential"));
  assert.ok(!fileTreeText(folder).includes("ghp_abc"));
});
test("Read access still refuses pushes through pushInsteadOf", …);
test("the MCP inputs name the broker and the pair's access token", () => {
  const inputs = agentGithub.mcpInputs(profiles);
  const env = inputs.secrets[`github:${credentialId}:read`].env;
  assert.equal(env.GITHUB_HOST, `http://127.0.0.1:${broker.port}`);
  assert.equal(env.GITHUB_PERSONAL_ACCESS_TOKEN, tokens.issue(`mcp:${credentialId}:read`, grants));
  assert.ok(inputs.servers[0].args.includes("--read-only"));
});
test("two agents on the same profile and level share one access token", …);
test("sweep and discardAgent revoke the agent's holder; an unused pair's holder goes at refresh", …);
test("a real shell command of an agent sees GH_CONFIG_DIR of its folder", …); // agent-github-exec.test.js, OpenClaw wrapper
test("a Hermes agent's shell command sees GH_CONFIG_DIR of its folder", …);
```

- [ ] **Step 2: Run it** — `node --test tests/integration/agent-github.test.js tests/integration/agent-github-exec.test.js tests/unit/agent-github.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `mcpInputs` uses the broker when `repositories.secret(id)` is a marker and the plaintext token otherwise. The Hermes test settles the spec's open point: no file under `server/features/assistants/runtimes/hermes/` names `shell-env.sh` or `exec-shell.js` today. If the test is red, pass the lines of `shell-env.sh` as variables through `hermesEnvironment({ extra })` (`hermes-environment.js:61-67`; the agent's shell inherits the gateway's environment) for agents with shell and GitHub access, in both modes, and restart that agent's gateway when they change, as `pathPrepend` does (`hermes-runtime.js:319-324`).
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/integration/agent-github-read-only.test.js tests/integration/github-mcp-contract.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "feat: agents use GitHub through the broker in vault mode" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 12: Removing existing copies

**Files:**

- Modify: `server/application/github-vault-wiring.js`, `server/features/repositories/github-token-vault.js` (`moveAll` answers the moved ids)
- Test: `tests/integration/github-vault-copies.test.js` (new)

**Interfaces:**

- Consumes: `GithubCredentials.sync()`, `AgentGithub.refresh()` (under `assistants.admit`), `GithubTokenVault.moveAll()`.
- Produces: after a move, save or rotation into the vault: `github.sync()` rewrites every `github-sessions/*/hosts.yml`, and the agents' MCP configuration is compiled again.

- [ ] **Step 1: Write the failing test**

```js
test("after the move no file under the data directory holds the token or its Basic value", async (t) => {
  // file mode first: a session folder, an agent folder, a Hermes home with the compiled MCP .env
  await startInVaultMode();
  const hits = grepTree(dataDir, ["ghp_abc", basicSecret("ghp_abc")]);
  assert.deepEqual(hits, []);
});
test("a session started before the move has the disabled token until it is reloaded, then works", …);
test("with agents switched off, a stored Hermes .env that names the token is rewritten at the next agent start and the start log says so once", …);
```

- [ ] **Step 2: Run it** — `node --test tests/integration/github-vault-copies.test.js`. Expected: FAIL (the token is still in `hosts.yml` and `.env`).
- [ ] **Step 3: Implement** in `wireGithubVault`: after `move()` call `services.github.sync()`; register the agent refresh to run once the agent feature is connected (the routes' `agents()` helper, `repositories.js:13-17`, shows the call). While agents are off nothing can be compiled: log one line without a token.
- [ ] **Step 4: Run tests** — Step 2's command. Expected: PASS.
- [ ] **Step 5: Commit** — `git add server tests && git commit -m "fix: leave no copy of a GitHub token behind after its move into the key vault" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 13: UI and translations

**Files:**

- Modify: `web/features/repositories/CredentialList.jsx`, the repositories catalogs under `web/lib/i18n/de/` and `web/lib/i18n/en/` (new group `tokenStorage`), `web/lib/i18n/en/ssh.js:200-223` and its German twin (the vault notice names GitHub connections), both `translation-lock.json` files, `server/features/ssh/vault-status.js:180-186` only if a new status reason is needed (none is planned)
- Test: `tests/unit/` catalog parity and translation-lock tests, `tests/browser/github-access.spec.js`, `tests/browser/ssh-vault.spec.js`

**Interfaces:**

- Consumes: `tokenStorage`, `tokenFileReason` on every credential of `GET /api/repositories` (Task 2).
- Produces: keys `tokenStorage.inVault`, `tokenStorage.file(reason)` with reasons `update-needed`, `no-forwarder`, `proxy-or-ca`, `outside-limits`, `host-tls`, `host-unreachable`.

- [ ] **Step 1: Write the failing test** — in `tests/browser/github-access.spec.js`: with a stubbed list holding one credential `tokenStorage: "vault"` and one `tokenStorage: "file", tokenFileReason: "host-tls"`, the first row shows "Token in the key vault" and the second "Token is a readable file: the key vault cannot verify this host's certificate."; in file mode (`tokenStorage: "file"`, reason null, vault status mode `file`) neither line shows. In `ssh-vault.spec.js`: the token line reads "… API tokens (GitHub, Plane, Telegram bots, speech) are in the key vault …".
- [ ] **Step 2: Run it** — `npm run build && npx playwright test tests/browser/github-access.spec.js tests/browser/ssh-vault.spec.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the line in `CredentialList.jsx` with existing primitives and tokens of `docs/ui-guide.md` (no new component, colour or font size); add the German and English texts; `npm run i18n:confirm`. The search index is not affected: no page, tab, settings group or action is added, renamed or removed (`web/app/search-entries.js` stays as it is).
- [ ] **Step 4: Run tests** — Step 2's command plus `node --test tests/unit/ui-guide-rules.test.js tests/unit/search-index.test.js` and the catalog parity and translation-lock tests. Expected: PASS.
- [ ] **Step 5: Commit** — `git add web tests server && git commit -m "feat: show where a GitHub connection's token is kept" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 14: End to end

**Files:**

- Create: `tests/integration/github-vault-e2e.test.js`, `tests/helpers/fake-github.js` (if Tasks 6 to 9 each grew their own fake, move it here and use it in all of them)

**Interfaces:**

- Consumes: everything above; `startTokenVault` (real daemon, unprivileged, temp dir).

- [ ] **Step 1: Write the tests** (each skips with a logged reason when its tool is missing; none needs the network)

```js
test("a session's environment as prepare built it: clone, commit, push, fetch, shallow clone, submodule", …);
test("a pack over 64 MiB is cloned and pushed byte for byte", { timeout: 300_000 }, async (t) => {
  // one 70 MiB file of random bytes in the fake repository
  assert.equal(sha256(clonedFile), sha256(sourceFile));
  assert.equal(sha256(await fake.objectAfterPush()), sha256(pushedFile));
});
test("gh api user, gh api graphql, gh repo clone and gh release download with a redirect to a download host", …); // gh installed
test("the same git and gh calls under nono with the session's grants, with and without a profile that blocks the network", …); // nono installed
test("a restart of the server between two git calls of the same session changes nothing for it", …);
test("a rejected token: a public repository still clones, a private one fails as GitHub answers it, and a new token ends it", …);
test("after everything, no file under the data directory, no log line and no git or gh trace holds the token or its Basic value", …);
```

- [ ] **Step 2: Run them** — `node --test tests/integration/github-vault-e2e.test.js`. Expected: PASS; a failure here is a defect in an earlier task and is fixed there, with a unit test beside the fix.
- [ ] **Step 3: Run the whole suite** — `npm run check`. Expected: PASS. Then look for stray test processes and sockets (`pgrep -fl "vault/main.mjs|git-http-backend"`, `ls ~/.agentpier-gh /tmp/agentpier-gh-* 2>/dev/null`) and end only the ones this run started.
- [ ] **Step 4: Commit** — `git add tests && git commit -m "test: GitHub through the key vault end to end with real git, gh and nono" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`

### Task 15: Documentation and cleanup

**Files:**

- Create: `docs/adr/0012-github-tokens-in-the-vault.md`
- Modify: `docs/github-agents.md` (selection at session start, the helper, private files, permanent agents), `docs/sandbox.md` (grant model: CA file, gh socket, `--open-port` on every sandboxed launch and its Linux meaning), `docs/ssh-access.md:361-512` (vault sections: what is in the vault, HTTP tokens, status, backups, limits), `docs/adr/0011-http-tokens-in-the-vault.md:348` ("Out of scope" no longer lists GitHub tokens; points to ADR 0012), `docs/architecture.md` (the broker), `README.md` and `README.de.md` where they describe the vault
- Delete: `docs/superpowers/specs/2026-12-07-github-tokens-in-vault-design.md`, `docs/superpowers/plans/2026-12-07-github-tokens-in-vault.md`

- [ ] **Step 1: Write ADR 0012** from the spec's sections Intent, Approaches, Design and the non-goals, with what was built where it differs (the "Decisions made while planning" below, the answers to the spec's open points as the tests of Tasks 11 and 14 gave them, what stays unverified: real GHES and ghe.com, LFS push).
- [ ] **Step 2: Update the guides.** State the user-visible facts: run the vault `install` again (protocol 4), reload sessions started before the move, tokens of hosts the vault cannot reach stay files and why, a rejected token leaves public repositories usable, earlier backups still hold the token, downgrade goes through export and one start in file mode. Check every quoted UI label against the English catalog.
- [ ] **Step 3: Check** — `npx prettier --check docs README.md README.de.md && npm run lint`. Expected: PASS. Follow every changed link and anchor by hand (`grep -rn "0011-http-tokens\|github-agents.md\|ssh-access.md#" docs README.md README.de.md`).
- [ ] **Step 4: Delete the spec and this plan, then commit** — `git rm docs/superpowers/specs/2026-12-07-github-tokens-in-vault-design.md docs/superpowers/plans/2026-12-07-github-tokens-in-vault.md && git add docs README.md README.de.md && git commit -m "docs: GitHub tokens in the key vault (ADR 0012)" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"`
- [ ] **Step 5: Note for the pull request and the release notes** (not a file): Upgrade notes "run the key vault's `install` again", "reload running sessions"; docs checked: the files of this task.

---

## Decisions made while planning

Each with what it costs if it is wrong.

1. **GitHub does not use the generic move** (`vault-token-move.js` `moveOne`: one ref per id, no check before the commit). It has its own `moveAll` and is excluded from `moveTokensToVault`. Cost: two move paths to keep in step; a change to the generic guarantees (crash safety) must be mirrored.
2. **Only kind `github` needs protocol 4.** `TOKEN_PROTOCOL` stays 3 and `fileReasonFor(kind)` decides per kind, so a v3 daemon keeps serving the other tokens while the status says "update needed". Cost: none for users; one more rule in the backend.
3. **The marker is keyed by logical origin; the record's origin comes from `originFor`** (identity in production). That is the only seam that lets tests use a real forwarder with a loopback fake GitHub, since the forwarder takes `https` or loopback `http` origins only. Cost: a seam in production code that a wrong caller could misuse; it is a constructor option set in one place.
4. **Rejected marks live in memory.** After a restart the first 401 sets the mark again. Cost: one extra failed request per connection and restart.
5. **Access tokens are stored as plaintext in a 0600 file**, because a holder must get the same token again (reload, agents sharing an MCP pair) and the token is in the holder's environment anyway. Cost: a process of the user can read every access token and use any granted connection through the broker; that is the limit AGENTPIER-531 already names.
6. **A session can hold connections in the vault and as files at once**; the gh door passes a file-mode host on with the caller's own `Authorization` (`mode: "own"`). The spec's "other hosts without any credential" would break such a host, because `http_unix_socket` sends every gh request to the socket. Cost: the door forwards a readable token it was handed; nothing is exposed that the session could not read.
7. **gh sockets live under `~/.agentpier-gh/`, not in the session's GitHub folder**: a data directory under `~/Library/Application Support/` plus `github-sessions/<id>/` is longer than the 104 bytes macOS allows. Cost: one more folder in the home directory, as the SSH agent sockets have.
8. **Download hosts for sandboxed sessions are a fixed list** (`GITHUB_DOWNLOAD_HOSTS`). Cost: a download host GitHub adds later answers 403 in sandboxed sessions until the list is extended; GHES instances serve assets from their own host and are covered by the grant.
9. **The MCP door answers 404 for paths outside `/api/v3`, `/api/graphql` and `/api/uploads`.** The MCP server's raw-content path for github.com has no origin in the spec's list. Cost: a tool that reads raw file content fails for github.com connections until `raw.githubusercontent.com` is added as an origin; the contract test of Task 11 shows whether the pinned 2.0.2 uses it.
10. **`cloneEnvironment` and `runClone` move to `repository-clone.js`** to stay under 600 lines in `repository-store.js`; the `ROOT_ALLOWED` entry in `tests/unit/cli-id-lists.test.js` follows the move. Cost: an allowlist that "may only shrink" gets a renamed entry, which a reviewer must accept as a move.
11. **Wiring happens inside `wireVaultTokens`**, not in `services.js` or `app.js` (599 and 595 lines). `services.githubTokens` and the broker therefore exist only after that call; routes read them per request. Cost: code that runs earlier at start sees no broker; the only early caller would be a session launched before listening, which does not exist.
12. **Hermes agent shells:** if the test of Task 11 shows they never source `shell-env.sh`, the variables go through `hermesEnvironment({ extra })`. Cost: a GitHub change restarts that agent's gateway; `GH_*` and `GIT_*` names pass its refusal pattern (`hermes-environment.js:10-11`), but the variables then reach every process of that gateway, not only shell commands.
