# HTTP tokens in the key vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In vault mode the Plane API keys, the Telegram channel bot tokens and the text-to-speech keys live in the vault daemon, which inserts them into HTTPS requests it sends itself, so a process of the AgentPier user can use them but never read them.

**Architecture:** The vault daemon gains token records (`tokens/<ref>.json`) and a second Unix socket per instance that speaks HTTP/1.1: token management under `/.vault/tokens`, and forwarding of any other request to the record's origin with the token placed in a header or a path segment. The server gains a token backend seam (`file` | `vault`) with `vaultFetch(ref)`, a `fetch` look-alike the three features receive as `fetchImpl`; each of the three stores keeps a marker (the `ref`) instead of the token and offers one small adapter that the start-up move, the reconciliation and the take-in of exported tokens drive. File mode is untouched until the wiring task.

**Tech Stack:** Node.js ES modules, `node:http` / `node:https` / `node:tls` / `node:net` / `node:sqlite` only (no new npm module), `node:test` with `node:assert/strict`, React for the one notice, existing vault daemon and admin command.

**Spec:** `docs/superpowers/specs/2026-12-05-vault-http-tokens-design.md` (binding). Background: `docs/adr/0009-ssh-key-vault.md`, `docs/adr/0010-sftp-passwords-in-the-vault.md`.

## Global Constraints

Spec values, verbatim. Every task uses these exact values and names.

- **Record:** `{ version: 1, ref, kind, origin, placement, secret }`, one file `<state>/<uid>/<instanceId>/tokens/<ref>.json`, mode 0600 in 0700 folders, written temp file → fsync → rename. Write-once: a new token is a new `ref`. No revisions. At most **500** records per instance.
- **`kind`:** `plane`, `telegram-channel`, `speech`. Lowercase letters, digits and hyphens, at most 32. Not part of the binding.
- **`ref`:** a UUID the server makes (`crypto.randomUUID()`).
- **`origin`:** scheme, host and port, no path, no user info. `https:` only; `http:` only for the loopback hosts `localhost`, `127.0.0.1`, `::1`.
- **Placement `{ in: "header", name, prefix }`:** header `name` is set to `prefix + secret`. `name` is an HTTP token and never one of `host`, `content-length`, `transfer-encoding`, `connection`, `upgrade`, `te`, `trailer`, `expect`, `proxy-authorization`. `prefix` is at most 32 printable ASCII characters. Secret: 1 to 16384 bytes of printable ASCII, inner spaces allowed.
- **Placement `{ in: "path", prefix }`:** the request path carries exactly one segment equal to `prefix + "AGENTPIER_VAULT_TOKEN"`; the vault replaces it with `prefix + secret`. The placeholder must not appear anywhere else in the request line. `prefix` is at most 32 characters of `[A-Za-z0-9._-]`. Secret: 1 to 4096 characters of `[A-Za-z0-9._~:-]`.
- **Binding** = `origin` + `placement`. A put for an existing `ref` with the same binding answers "same" and changes nothing, whatever secret it carries; another binding is a conflict.
- **Forwarder socket:** `<uid>-<instanceId>.http.sock` beside the agent socket, bound by root before the drop, owned by the instance's user, mode 0600.
- **Headers:** request control header `AgentPier-Vault-Token: <ref>`; failure header `AgentPier-Vault-Error: <code>` with codes `unknown-token`, `bad-request`, `unreachable`, `tls`, `timeout`, `too-large`, `busy`, `reflected`. Reserved management path `/.vault/tokens`.
- **Bounds per instance:** 32 requests at once; 10 s to connect and finish TLS; 120 s until the destination's response headers; 60 s without a byte in either direction once the body flows; 30 min per request; 64 MiB per body in each direction. A client that closes its connection ends the upstream request at once.
- **Upstream:** TLS 1.2 or newer, Node's default trust, certificate checked against the record's host; `Accept-Encoding: identity`; a 3xx goes back as it is, never followed.
- **Protocol:** vault protocol 3. `version@agentpier.dev` appends the forwarder socket path (empty when not served) and the number of token records. Nothing else about tokens is on the agent socket.
- **Stores:** Plane: header `X-API-Key`, no prefix, origin of the connection's base URL. Telegram: path placement with prefix `bot`, origin of the API root. Speech: `Authorization` with `Bearer ` for OpenAI, `xi-api-key` for ElevenLabs.
- **Status fields:** `tokensInVault`, `tokensNeedingAttention`, `tokensLeftAsFiles`, and the reason (`update needed`, `no forwarder`, `proxy or own CA`, `outside the vault's limits`).
- **Export folder:** `<data>/vault-export/http-tokens/<ref>.json` (0600, the instance's user).
- **Proxy / own-CA rule:** when the server runs with a proxy (`proxyRouted`) or `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` or `SSL_CERT_DIR`, tokens that are files stay files and new tokens are stored as today; tokens already in the vault stay there and are used through it.

Plan decisions that hold for every task (marked **plan decision** where they first appear):

- Header placement names are stored and compared **lowercase** (`x-api-key`, `authorization`, `xi-api-key`); an uppercase name is invalid. `agentpier-vault-token` and `agentpier-vault-error` are refused as placement names as well.
- Status codes of the vault's own failures: `unknown-token` 404, `bad-request` 400, `unreachable` 502, `tls` 502, `timeout` 504, `too-large` 413, `busy` 503, `reflected` 502.
- SQLite marker column: `vault_ref TEXT` on `channel_credentials` and `voice_credentials`; a marker row keeps `''` in the existing `NOT NULL` token column. Plane marker: the secret file holds `{ "vaultRef": "<ref>" }`.
- Status reason codes on the wire: `"update-needed"`, `"no-forwarder"`, `"proxy-or-ca"`, `"outside-limits"`, or `null`.
- Stores stay **synchronous**. The vault put is an async step before the store's synchronous write, which then takes the `ref` instead of the token.

Repository rules:

- Source files ≤ 600 lines (`npm run check:structure`). `server/application/services.js` and `server/application/assistant-graph.js` have 599 lines: **do not add a line to either**.
- `node:test` with strict assertions. Backend tests `*.test.js`.
- Tests never touch an installed vault, port 4380, the default tmux server, the user's `~/.ssh` or real services. Vault tests use `createVaultDaemonFixture()` (`tests/helpers/vault-daemon-fixture.js`, `--no-drop`, `/tmp/apv-…`) and loopback HTTP fakes with made-up tokens.
- No secret, and no request path of a path-placement record, in any log line, reply, audit entry or error. Tests prove it by collecting those outputs and asserting `!text.includes(secret)`.
- Code, comments and docs in English. UI texts in German and English with matching keys; run `npm run i18n:confirm` and commit the `translation-lock.json` files.
- `npx eslint <files>` and `npx prettier --check <files>` clean before each commit.
- Each commit ends with the trailer `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Each task leaves `npm test` green. File mode behaves exactly as today in every task.

## Review Focus

1. **The token leaves the vault.** Reflection in a response header (also a `Location` of a 3xx for a path placement), a destination that forges `AgentPier-Vault-Error`, and any vault error, log line or audit entry that carries the secret or the rewritten path. Tests: Task 2 (`reflected`, forged header, log and audit collectors).
2. **The token goes to another destination.** The upstream target must come from the record alone: a `Host` header, an absolute-form request target (`GET http://evil/`), `//evil` paths, the placeholder twice / in the query / inside a longer segment / percent-encoded, and a redirect. Tests: Task 2 (binding and placement), Task 4 (`vaultFetch` origin check and 3xx).
3. **Crash windows and wrong deletions.** A crash between put, confirm and marker commit; a replaced token; reconciliation with a store that cannot be read or a kind this release does not know; plaintext surviving in the SQLite file or its WAL. Tests: Task 8 (move and reconciliation), Tasks 6 and 7 (database bytes).
4. **Silent fallback to plaintext or a false "no token".** Unreachable vault, protocol 2 vault, missing forwarder, proxy or own CA: tokens in the vault must never become files, and an unreachable vault must not ask for every token again, while a marker whose ref the vault lacks must read as "no token". Tests: Task 4 (backend), Tasks 5 to 7 (`hasSecret` in each state).
5. **Reach of the management and the bounds.** Token operations on the agent socket, the forwarder socket in a session's sandbox grants, a request under `/.vault/tokens` that carries the control header, 33 requests at once, a 64 MiB + 1 body in each direction, each timer, a client that goes away. Tests: Task 2 (bounds, routing), Task 3 (agent socket), Task 8 (sandbox grants).

---

### Task 1: Vault: token records

**Files:**

- Create: `server/features/ssh/vault-token-wire.js` (shared by daemon and server, like `vault-relay-wire.js`; imports `node:path` only)
- Create: `vault/token-files.mjs`
- Test: `tests/unit/vault-token-wire.test.js`, `tests/unit/vault-token-files.test.js`

The wire file is created here and not in Task 3, because the record validation must be one piece of code for the daemon (which enforces it) and the server (which decides "outside the vault's limits" with it).

**Interfaces:**

- Consumes: nothing.
- Produces (`vault-token-wire.js`):
  - `VAULT_TOKEN_PLACEHOLDER = "AGENTPIER_VAULT_TOKEN"`, `VAULT_TOKEN_HEADER = "AgentPier-Vault-Token"`, `VAULT_ERROR_HEADER = "AgentPier-Vault-Error"`, `VAULT_TOKEN_PATH = "/.vault/tokens"`
  - `VAULT_ERRORS`: frozen `{ "unknown-token": 404, "bad-request": 400, unreachable: 502, tls: 502, timeout: 504, "too-large": 413, busy: 503, reflected: 502 }` (**plan decision**)
  - `tokenLimits`: frozen `{ maxTokens: 500, maxKindLength: 32, maxPrefixLength: 32, maxHeaderSecretBytes: 16384, maxPathSecretLength: 4096, maxHeaderNameLength: 64, maxOriginLength: 300 }` (the last two are **plan decisions**)
  - `forwarderSocketFor(agentSocket) → string | null`: `…​.sock` → `…​.http.sock`; null for a non-absolute path, a path not ending in `.sock`, or a result over `MAX_SOCKET_PATH_BYTES` (import the constant's value by re-declaring `103`; do not import `vault-relay-wire.js`)
  - `validRef(value) → boolean`: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/` (**plan decision**: lowercase, as `randomUUID()` writes)
  - `validKind(value) → boolean`: `/^[a-z0-9-]{1,32}$/`
  - `tokenOrigin(value) → string | null`: the value when it is a string of at most 300 characters, parses as a URL, equals `new URL(value).origin` exactly, and is `https:` or `http:` with hostname `localhost`, `127.0.0.1` or `[::1]`; else null
  - `tokenPlacement(value) → { in: "header", name, prefix } | { in: "path", prefix } | null`: a fresh object with exactly those members, or null
  - `validSecret(placement, secret) → boolean`
  - `tokenBinding(value) → { origin, placement } | null`, `sameBinding(a, b) → boolean`
  - `tokenRecord(value) → { ref, kind, origin, placement, secret } | null`: all of the above on one object
- Produces (`token-files.mjs`):
  - `class TokenFiles { constructor({ root, maxTokens = tokenLimits.maxTokens }) }`
  - `put(record) → "stored" | "same"`; throws an `Error` with `code` `VAULT_TOKEN_INVALID`, `VAULT_TOKEN_CONFLICT` or `VAULT_TOKEN_LIMIT` (messages name no field value)
  - `get(ref) → { ref, kind, origin, placement, secret } | null`
  - `list() → [{ ref, kind, origin, placement }]` sorted by `ref`, never a secret
  - `remove(ref) → boolean` (true when a file was removed; an invalid ref throws `VAULT_TOKEN_INVALID`)
  - `count() → number` (record files by name, as `PasswordFiles.count()`)
  - `parseTokenRecord(text, ref) → record | null` (requires `version === 1` and the file's `ref`)

- [ ] **Step 1: write the failing tests**

`tests/unit/vault-token-wire.test.js`:

```js
test("forwarderSocketFor derives the socket beside the agent socket", () => {
  assert.equal(forwarderSocketFor("/run/v/501-a.sock"), "/run/v/501-a.http.sock");
  assert.equal(forwarderSocketFor("run/501-a.sock"), null);
  assert.equal(forwarderSocketFor("/run/v/501-a.socket"), null);
  assert.equal(forwarderSocketFor(`/${"x".repeat(96)}.sock`), null); // 107 bytes with .http.sock
});
test("tokenOrigin accepts https and loopback http origins only", () => {
  for (const ok of [
    "https://api.telegram.org",
    "https://plane.example.com:8443",
    "http://127.0.0.1:8080",
    "http://localhost:3000",
    "http://[::1]:9",
  ])
    assert.equal(tokenOrigin(ok), ok);
  for (const bad of [
    "https://api.telegram.org/",
    "https://user@example.com",
    "https://EXAMPLE.com",
    "https://example.com:443",
    "http://example.com",
    "http://127.0.0.2",
    "ftp://example.com",
    "https://example.com/x",
    "",
    null,
    `https://${"a".repeat(300)}.com`,
  ])
    assert.equal(tokenOrigin(bad), null);
});
test("tokenPlacement: header names and prefixes", () => {
  assert.deepEqual(
    tokenPlacement({ in: "header", name: "authorization", prefix: "Bearer ", extra: 1 }),
    { in: "header", name: "authorization", prefix: "Bearer " },
  );
  assert.deepEqual(tokenPlacement({ in: "header", name: "x-api-key", prefix: "" }), {
    in: "header",
    name: "x-api-key",
    prefix: "",
  });
  for (const name of [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "te",
    "trailer",
    "expect",
    "proxy-authorization",
    "agentpier-vault-token",
    "agentpier-vault-error",
    "X-API-Key",
    "bad name",
    "",
    "a".repeat(65),
  ])
    assert.equal(tokenPlacement({ in: "header", name, prefix: "" }), null);
  assert.equal(
    tokenPlacement({ in: "header", name: "x-a", prefix: "p".repeat(33) }),
    null,
  );
  assert.equal(tokenPlacement({ in: "header", name: "x-a", prefix: "a\tb" }), null);
});
test("tokenPlacement: path prefixes", () => {
  assert.deepEqual(tokenPlacement({ in: "path", prefix: "bot" }), {
    in: "path",
    prefix: "bot",
  });
  assert.deepEqual(tokenPlacement({ in: "path", prefix: "" }), {
    in: "path",
    prefix: "",
  });
  for (const prefix of ["a/b", "a b", "~", "p".repeat(33), 5])
    assert.equal(tokenPlacement({ in: "path", prefix }), null);
  assert.equal(tokenPlacement({ in: "query", prefix: "" }), null);
});
test("validSecret follows the placement", () => {
  const header = { in: "header", name: "x-a", prefix: "" };
  const path = { in: "path", prefix: "bot" };
  assert.equal(validSecret(header, "a b"), true);
  assert.equal(validSecret(header, "x".repeat(16384)), true);
  for (const bad of ["", " a", "a ", "ä", "a\nb", "x".repeat(16385), 5])
    assert.equal(validSecret(header, bad), false);
  assert.equal(validSecret(path, "123:AA_b-c.d~e"), true);
  assert.equal(validSecret(path, "x".repeat(4096)), true);
  for (const bad of ["", "a/b", "a b", "a?b", "a%2F", "x".repeat(4097)])
    assert.equal(validSecret(path, bad), false);
});
test("validRef and validKind", () => {
  assert.equal(validRef("0f8fad5b-d9cb-469f-a165-70867728950e"), true);
  assert.equal(validRef("0F8FAD5B-D9CB-469F-A165-70867728950E"), false);
  assert.equal(validKind("telegram-channel"), true);
  for (const bad of ["Plane", "a_b", "", "k".repeat(33)])
    assert.equal(validKind(bad), false);
});
test("sameBinding compares origin and placement, not kind or secret", () => {
  /* … */
});
```

`tests/unit/vault-token-files.test.js` (each test makes its own `fs.mkdtempSync(path.join(os.tmpdir(), "tok-"))` root; `record(overrides)` builds a valid header record with a fresh `randomUUID()` ref):

```js
test("put writes a 0600 record in a 0700 folder and get returns it", …);
//   assert.equal(files.put(r), "stored"); mode of root === 0o700; mode of `${ref}.json` === 0o600;
//   JSON.parse(file) deepEqual { version: 1, ...r }; no ".tmp-" file left
test("a put with the same binding answers same and keeps the first secret", …);
//   files.put({ ...r, secret: "other", kind: "speech" }) === "same"; files.get(r.ref).secret === r.secret
test("a put with another origin or placement is a conflict", …);
//   assert.throws(() => files.put({ ...r, origin: "https://b.example" }), { code: "VAULT_TOKEN_CONFLICT" })
test("records outside the limits are invalid and name no value", …);
//   for each bad field (secret "ä", origin with path, kind "X", ref "nope", placement null):
//   assert.throws(…, (e) => e.code === "VAULT_TOKEN_INVALID" && !e.message.includes(r.secret))
test("the 501st record is refused, a same put at the limit is not", …);
//   new TokenFiles({ root, maxTokens: 3 }); 4th put throws { code: "VAULT_TOKEN_LIMIT" }; re-put of the 1st === "same"
test("list is sorted by ref and carries no secret", …);
//   assert.deepEqual(files.list(), sortedRecords.map(({ secret, ...rest }) => rest))
test("remove deletes one record and count follows", …);
//   remove(ref) === true; remove(ref) === false; count() back to 0; get(ref) === null
test("a broken record file counts, is not listed, and is replaced by a put", …);
test("count is read from the folder at construction", …);
test("parseTokenRecord refuses another ref, another version and bad JSON", …);
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/vault-token-wire.test.js tests/unit/vault-token-files.test.js` (modules not found).
- [ ] **Step 3: implement** `vault-token-wire.js` and `token-files.mjs` with the signatures above. `TokenFiles` follows `PasswordFiles` (`vault/password-files.mjs`) for the temp-file write, folder fsync, name-based count and "a broken file is replaced"; the folder is flat (`<root>/<ref>.json`). Printable ASCII is `0x20`–`0x7e`; an HTTP token is ``/^[!#$%&'*+.^_`|~0-9a-z-]+$/`` (lowercase).
- [ ] **Step 4: run, expect pass**; `npx eslint` and `npx prettier --check` on the four files.
- [ ] **Step 5: commit** — `feat: token records for the key vault`

---

### Task 2: Vault: forwarder module

**Files:**

- Create: `vault/forwarder.mjs`
- Modify: `vault/audit.mjs:1-6` (header comment: add the two token actions)
- Create: `tests/helpers/vault-forwarder-fixture.js`
- Test: `tests/unit/vault-forwarder.test.js`, `tests/unit/vault-forwarder-bounds.test.js`

**Interfaces:**

- Consumes: `TokenFiles` (`put`, `get`, `list`, `remove`), everything exported by `vault-token-wire.js`, `appendAudit(file, { action, uid, instanceId, ...details })`.
- Produces:
  - `forwarderLimits`: frozen `{ maxRequests: 32, maxConnections: 64, clientHeadersMs: 10_000, connectMs: 10_000, headersMs: 120_000, idleMs: 60_000, requestMs: 1_800_000, maxBodyBytes: 67_108_864, maxManagementBytes: 65_536 }` (`maxConnections`, `clientHeadersMs`, `maxManagementBytes` are **plan decisions**)
  - `serveForwarder({ server, tokens, auditFile, uid, instanceId, log = () => {}, limits = forwarderLimits }) → void`: attaches an `http.Server` (never listening itself) to the given, already bound `net.Server` by re-emitting its `connection` events; sets `server.maxConnections`; installs a permanent `error` listener that logs the code only.
  - Fixture: `startForwarder(t, { limits, maxTokens } = {}) → { socket, tokens, auditLines(), logLines }`, `startDestination(t, handler?) → { origin, port, requests }` (loopback `http`; records `{ method, url, headers, rawHeaders, body: Buffer }`; default handler answers 200 `ok`), `forwarderRequest(socket, { method = "GET", path, headers = {}, body }) → Promise<{ status, headers, body: Buffer }>` (raw `http.request({ socketPath })`).

**Decisions** (all **plan decisions** unless the spec states them):

- _Routing._ A request with the header `AgentPier-Vault-Token` is forwarded, whatever its path. Without it, only `GET /.vault/tokens`, `PUT /.vault/tokens/<ref>` and `DELETE /.vault/tokens/<ref>` exist; anything else answers `bad-request`.
- _One request per connection._ Every answer carries `Connection: close`. `httpServer.requestTimeout = 0`, `httpServer.headersTimeout = limits.clientHeadersMs`. `CONNECT` and `Upgrade` requests answer `bad-request`.
- _Management._ Bodies are JSON, at most `maxManagementBytes`. `PUT` body `{ kind, origin, placement, secret }` → 201 `{ "result": "stored" }` or 200 `{ "result": "same" }`; 400 `{ "error": "invalid" }`, 409 `{ "error": "conflict" }`, 507 `{ "error": "limit" }`, 413 `{ "error": "invalid" }` for an oversized body. `DELETE` → 204, also for an unknown ref; 400 for an invalid ref. `GET` → 200 `{ "tokens": [{ ref, kind, origin, placement }] }`. No answer echoes a request field. Management does not count towards `maxRequests`.
- _Audit._ `{ action: "token-put", ref?, host?, outcome: "stored" | "refused" }` for every put that stored or was refused (`ref` only when it is a ref, `host` only when the origin is valid: `new URL(origin).hostname`); a "same" put is not audited. `{ action: "token-remove", ref, host }` when a record was removed. Forwarded requests are never audited.
- _Forwarding._
  1. `tokens.get(ref)`; an invalid or unknown ref → `unknown-token`.
  2. The request target must start with `/`, else `bad-request`. Path placement: split the part before `?` on `/`; exactly one segment must equal `prefix + VAULT_TOKEN_PLACEHOLDER` and the whole target must contain the placeholder exactly once, else `bad-request`; that segment becomes `prefix + secret`. Header placement: the target passes unchanged.
  3. Upstream options come from the record's origin only: `protocol`, `hostname`, `port`, `servername` (hostname), `path` (the target), `agent: false`, `minVersion: "TLSv1.2"`, `rejectUnauthorized: true`. No request header influences them.
  4. Dropped request headers: `host`, `connection`, `keep-alive`, `proxy-authenticate`, `proxy-authorization`, `te`, `trailer`, `transfer-encoding`, `upgrade`, `expect`, every header named in `Connection`, `agentpier-vault-token`, `accept-encoding`, and for a header placement the placement's `name`. Set: `accept-encoding: identity`, and for a header placement `name: prefix + secret`. `content-length` passes; without it the body goes up chunked.
  5. Dropped response headers: the hop-by-hop set above and `agentpier-vault-error`. Status, the other headers and the body pass through as they are, also a 3xx.
  6. Reflection: when any response header name or value contains the secret, the destination's answer is discarded and `reflected` is answered.
- _Failures._ Before the response head is written: status `VAULT_ERRORS[code]`, header `AgentPier-Vault-Error: code`, empty body. After it: both connections are destroyed (the client sees a truncated body). Mapping: no room (`maxRequests` forwarded requests in flight) → `busy`; a socket error before `connect` → `unreachable`; an error after `connect` and before `secureConnect` → `tls`; `connectMs` → `timeout`; no response head within `headersMs` → `timeout`; `idleMs` without a byte in either direction (request body up or response body down) → `timeout` or destroy; `requestMs` → `timeout` or destroy; a request `content-length` over `maxBodyBytes`, a request body that grows past it, a response `content-length` over it → `too-large`; a response body that grows past it → destroy.
- _Client abort._ The client connection's `close` destroys the upstream request at once.
- _Logging._ `log()` gets the failure code and the ref only, never the target, a header or the secret.

- [ ] **Step 1: write the failing tests**

`tests/unit/vault-forwarder.test.js` (helpers from the fixture; `SECRET = "tok-" + randomUUID()`; `put(f, record)` writes through `f.tokens.put`):

```js
test("header placement: the destination receives prefix + secret and the path as sent", …);
//   record { origin: d.origin, placement: { in: "header", name: "authorization", prefix: "Bearer " } }
//   forwarderRequest(f.socket, { path: "/v1/x?y=1", headers: { [VAULT_TOKEN_HEADER]: ref, authorization: "mine", "x-keep": "1" } })
//   d.requests[0]: url "/v1/x?y=1", headers.authorization `Bearer ${SECRET}`, headers["x-keep"] "1",
//   headers["accept-encoding"] "identity", headers.host `127.0.0.1:${d.port}`, no "agentpier-vault-token"
test("path placement: the one placeholder segment is replaced", …);
//   placement { in: "path", prefix: "bot" }; path `/bot${VAULT_TOKEN_PLACEHOLDER}/getMe`
//   d.requests[0].url === `/bot${SECRET}/getMe`
test("path placement refuses a missing, doubled, embedded, query or encoded placeholder", …);
//   for path of ["/getMe", `/bot${P}/x/bot${P}`, `/xbot${P}/getMe`, `/bot${P}x/getMe`,
//     `/bot${P}/getMe?t=${P}`, "/botAGENTPIER%5FVAULT_TOKEN/getMe"]:
//   res.status 400, res.headers["agentpier-vault-error"] "bad-request", d.requests.length 0
test("the destination is the record's origin whatever the request says", …);
//   two destinations a, b; record bound to a; requests with headers { host: `127.0.0.1:${b.port}` } → reaches a;
//   raw request line `GET http://127.0.0.1:${b.port}/x HTTP/1.1` → 400 bad-request, b.requests.length 0;
//   path `//127.0.0.1:${b.port}/x` → reaches a with url starting "//"
test("an unknown or malformed ref answers unknown-token", …);  // 404, header "unknown-token"
test("a 3xx goes back as it is and is not followed", …);
//   a answers 302 Location: b.origin + "/next"; res.status 302; res.headers.location kept; b.requests.length 0
test("a forged AgentPier-Vault-Error of the destination is stripped", …);
//   destination sets "AgentPier-Vault-Error: busy" with 200 → res.status 200, header absent
test("a secret reflected in a response header answers reflected", …);
//   destination echoes req.headers.authorization as "x-echo" → 502, "reflected", !JSON.stringify(res.headers).includes(SECRET), body empty
test("a path secret reflected in a redirect Location answers reflected", …);
test("hop-by-hop headers are dropped in both directions", …);
//   request { connection: "x-drop", "x-drop": "1", te: "trailers" } → destination sees neither "x-drop" nor "te";
//   destination answers "Keep-Alive: timeout=5" → absent in res.headers
test("request and response bodies stream through unchanged", …);
//   chunked POST of 3 chunks → destination body equals; destination writes 3 chunks 50 ms apart →
//   the client has received the first chunk before the destination ends
test("management: put, same, conflict, invalid, list, remove", …);
//   PUT → 201 { result: "stored" }; same again with another secret → 200 { result: "same" }, tokens.get(ref).secret unchanged;
//   another origin → 409 { error: "conflict" }; secret "ä" → 400 { error: "invalid" };
//   GET → 200 { tokens: [{ ref, kind, origin, placement }] } and !body.includes(SECRET);
//   DELETE → 204 twice; GET → { tokens: [] }
test("management: the limit answers 507", …);                  // startForwarder(t, { maxTokens: 1 })
test("management: an oversized body answers 413 and stores nothing", …);
test("a management path with the control header is forwarded, not managed", …);
//   headers { [VAULT_TOKEN_HEADER]: ref }, path "/.vault/tokens" → destination receives url "/.vault/tokens"
test("other paths without the control header answer bad-request", …);
test("audit: puts stored and refused and removals, never a forwarded request or a secret", …);
//   after stored put, refused put, same put, forward, DELETE:
//   f.auditLines().map(l => [l.action, l.outcome]) deepEqual
//     [["token-put","stored"],["token-put","refused"],["token-remove",undefined]]
//   every line: ref === the ref, host === "127.0.0.1"; !JSON.stringify(lines).includes(SECRET)
test("no log line carries the secret or the request path", …);
//   run one failure of each code; f.logLines.join("\n") includes neither SECRET nor "getMe"
```

`tests/unit/vault-forwarder-bounds.test.js` (small limits through `startForwarder(t, { limits: { ...forwarderLimits, … } })`):

```js
test("an unreachable destination answers unreachable", …);     // origin of a closed port → 502
test("an untrusted certificate answers tls", …);
//   https server on 127.0.0.1 with a self-signed certificate made in a before() hook with openssl,
//   as tests/helpers/repositories.js does; record origin `https://127.0.0.1:${port}` → 502 "tls"
test("a destination that accepts and never answers TLS times out after connectMs", …); // connectMs: 200 → 504
test("no response head within headersMs answers timeout", …);  // headersMs: 200 → 504 "timeout"
test("a response body that stalls for idleMs is cut", …);      // idleMs: 200 → the client request errors or ends short
test("a request body that stalls for idleMs answers timeout", …);
test("a request ends after requestMs", …);                      // requestMs: 300, destination drips bytes
test("a declared request body over the limit answers too-large before connecting", …);
//   maxBodyBytes: 1024, content-length 1025 → 413 "too-large", d.requests.length 0
test("a chunked request body that grows past the limit answers too-large", …);
test("a declared response body over the limit answers too-large", …);
test("the 33rd request at once answers busy and management still answers", …);
//   maxRequests: 2; two held requests; third → 503 "busy"; GET /.vault/tokens → 200; release → a new one passes
test("a client that goes away ends the upstream request at once", …);
//   destination resolves a promise on req "close"; client.destroy() → that promise settles within 1 s
test("a long poll stays open beside other requests", …);
//   destination holds /poll for 1500 ms; meanwhile 5 other requests complete; then /poll answers 200
test("a 50 MB upload arrives byte for byte", { timeout: 60_000 }, …);
//   default limits; body = Buffer.alloc(50 * 1024 * 1024, 7); destination's sha256 equals the body's
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/vault-forwarder.test.js tests/unit/vault-forwarder-bounds.test.js`.
- [ ] **Step 3: implement** `vault/forwarder.mjs` (`serveForwarder`, `forwarderLimits`) per the decisions; update the comment of `vault/audit.mjs`. Imports: `node:http`, `node:https`, `./audit.mjs`, `../server/features/ssh/vault-token-wire.js`.
- [ ] **Step 4: run, expect pass**; eslint and prettier on the new files.
- [ ] **Step 5: commit** — `feat: HTTPS forwarder of the key vault`

---

### Task 3: Vault: daemon wiring and protocol 3

**Files:**

- Modify: `vault/main.mjs` (`validInstances` 81-116, the bind loop 404-411, the serve loop 430-470, `socketsOf` 380)
- Modify: `vault/agent-server.mjs:27-29` (protocol and comment), `74-84` (parameters), `186-196` (version reply)
- Modify: `vault/manifest.json`
- Test: create `tests/integration/vault-forwarder-daemon.test.js`; modify `tests/unit/vault-agent-server.test.js`, `tests/integration/vault-daemon.test.js`, `tests/unit/vault-main.test.js` where they assert protocol 2 or the version reply's shape (`grep -n "version@" tests`)

**Interfaces:**

- Consumes: `forwarderSocketFor`, `TokenFiles`, `serveForwarder`.
- Produces:
  - `serveVault({ …, tokens = null, forwarder = null })`: `tokens` is a `TokenFiles` or null, `forwarder` is `{ socket }` or null.
  - `version@agentpier.dev` reply: `u32 3`, `string relay socket`, `string relay host key`, `u32 password records`, `string forwarder socket` (`""` when not served), `u32 token records` (`tokens?.count() ?? 0`).
  - Daemon behaviour: each instance gets `httpSocket = forwarderSocketFor(socket)`; bound like the relay socket (stale socket removed, mode 0600, chown to the instance's uid, connections held until the drop); after the drop `new TokenFiles({ root: path.join(keyRoot, "tokens") })` and `serveForwarder(…)`. When the path is too long or taken, the socket cannot be bound, or the token folder cannot be used: one log line (`instance <id>: no forwarder, <reason>`), the socket is closed and removed, `forwarder: null`; keys, passwords and the relay are served anyway.
  - `vault/manifest.json` `files` gains `vault/forwarder.mjs`, `vault/token-files.mjs`, `server/features/ssh/vault-token-wire.js` (kept sorted as today); `modules` unchanged.

- [ ] **Step 1: write the failing tests**

`tests/integration/vault-forwarder-daemon.test.js` (daemon fixture; `startDestination` and `forwarderRequest` from Task 2's fixture; `exchange`/`extension` from `tests/helpers/vault-agent-client.js`):

```js
test("the daemon serves the forwarder socket beside the agent socket, mode 0600", …);
//   const http = forwarderSocketFor(layout.entries[0].socket);
//   fs.statSync(http).isSocket(); (fs.statSync(http).mode & 0o777) === 0o600
test("version reports protocol 3, the forwarder socket and the token count", …);
//   reply fields in order: 3, relay socket, relay host key, 0, http, 0; after one PUT the last field is 1
test("a token put over the socket is used for a forwarded request and survives a restart", …);
//   PUT → 201; forward → destination sees the header; stop, start; forward again → same
test("records are files 0600 below <state>/<uid>/<instanceId>/tokens", …);
test("the agent socket knows no token extension", …);
//   for name of ["token-put@agentpier.dev", "token-list@agentpier.dev", "token-remove@agentpier.dev"]:
//   the reply to extension(name, ref) is the agent FAILURE byte
test("instances cannot use each other's tokens", …);
//   two instances a, b; a's ref on b's forwarder socket → 404 "unknown-token"
test("without a usable token folder the instance serves keys and no forwarder", …);
//   a regular file at <state>/501/a/tokens before the start → version: forwarder "" ; identities still answer;
//   stderr includes "no forwarder"
test("a forwarder socket path that is too long is not served", …);
//   instance socket path of exactly 103 bytes → no .http.sock file, version: forwarder ""
```

Update the existing assertions of protocol `2` to `3` and of the reply's length in the three existing test files.

- [ ] **Step 2: run, expect failure** — `node --test tests/integration/vault-forwarder-daemon.test.js tests/unit/vault-agent-server.test.js tests/integration/vault-daemon.test.js tests/unit/vault-main.test.js tests/unit/vault-manifest.test.js`.
- [ ] **Step 3: implement** per the interfaces. In `main.mjs` the forwarder is one more extra of an instance, set up after the relay and before `serveVault`; `socketsOf` and `cleanup` include it.
- [ ] **Step 4: run, expect pass** (also `tests/integration/vault-relay-daemon.test.js`, `tests/unit/password-backend.test.js`, `tests/integration/password-backend-vault.test.js`); eslint and prettier.
- [ ] **Step 5: commit** — `feat: bind the vault's forwarder socket and report it in protocol 3`

---

### Task 4: Server: token client, `vaultFetch`, token backend seam

**Files:**

- Create: `server/features/ssh/vault-token-client.js`, `server/features/ssh/vault-fetch.js`, `server/features/ssh/token-backend.js`, `server/features/ssh/token-backend-vault.js`
- Modify: `server/features/ssh/vault-client.js:158-185` (`versionInfo`), `server/features/ssh/key-backend-vault.js:8-13` (`VAULT_PROTOCOL = 3`, comment)
- Create: `tests/helpers/vault-token-backend-fixture.js`, `tests/helpers/token-store-contract.js`
- Test: create `tests/unit/vault-fetch.test.js`, `tests/unit/token-backend.test.js`, `tests/integration/token-backend-vault.test.js`; modify `tests/unit/vault-status.test.js` and any fake vault that answers version `2` where the test expects `updateNeeded: false` (`grep -rn "updateNeeded" tests`)

**Interfaces:**

- Consumes: the forwarder's HTTP contract (Task 2), `forwarderSocketFor`, `tokenBinding`, `validSecret`, `VAULT_*` constants, `proxyRouted` (`server/lib/proxy-environment.js`), `vaultUnreachable` (`ssh-errors.js`), `codedError` (`ssh-agent-shared.js`).
- Produces:
  - `VaultClient#versionInfo() → { version, relaySocket, relayHostKey, passwords, forwarderSocket, tokens }`; `forwarderSocket` and `tokens` are null when the reply ends after the password count (protocol 2) and `forwarderSocket` is null for `""`.
  - `VAULT_PROTOCOL = 3`.
  - `class VaultTokenClient { constructor({ socket, timeoutMs = 5000 }) }` (`socket`: the forwarder socket) with `put({ ref, kind, origin, placement, secret }) → "stored" | "same"`, `remove(ref) → void`, `list() → [{ ref, kind, origin, placement }]`. No answer → error code `SSH_VAULT_UNREACHABLE`; 400/409/507/any other status → code `SSH_VAULT_REFUSED` with `reason` `"invalid" | "conflict" | "limit" | "unexpected"`. Errors carry no request field. A `list` reply is validated with `validRef`, `validKind`, `tokenBinding` and capped at 500 entries.
  - `createVaultFetch({ socket, ref, origin = () => null, onReachability = null }) → (input, init) => Promise<Response>`:
    - builds `new Request(input, init)`; its method, headers and **buffered** body (`Buffer.from(await request.arrayBuffer())`, sent with `Content-Length`) go to `http.request({ socketPath: socket, path: url.pathname + url.search })` with the header `AgentPier-Vault-Token: ref` (**plan decision**: the three features hold their bodies in memory already; the response streams);
    - when `origin()` answers a string and `new URL(request.url).origin` differs, rejects with a `TypeError` whose `code` is `VAULT_FETCH_ORIGIN` before anything is sent;
    - `init.signal`: an abort destroys the request and rejects with the signal's reason;
    - no answer from the socket → rejects with code `SSH_VAULT_UNREACHABLE`, `onReachability?.(false)`; any HTTP answer → `onReachability?.(true)`;
    - an answer with `AgentPier-Vault-Error` → rejects with an `Error` whose `code` is `VAULT_FORWARD_FAILED` and `reason` is the header's value when it is a key of `VAULT_ERRORS`, else `"unknown"`;
    - a 3xx → rejects with `TypeError("fetch failed")` (as `redirect: "error"`), body discarded;
    - otherwise resolves with `new Response(status 204/205/304 ? null : Readable.toWeb(res), { status, statusText, headers })`; destroying or cancelling the body closes the socket.
    - No rejection message contains the URL.
  - Token backend seam, documented in the header of `token-backend.js`:

    ```
    backend.mode              "file" | "vault"
    backend.fileReason        null | "update-needed" | "no-forwarder" | "proxy-or-ca": why new
                              tokens stay files, as the last probe saw it (always null for files)
    backend.onReachability    (reachable) => void | null
    backend.onChange          () => void | null; held refs or fileReason changed
    await backend.probe()     { version, forwarder, tokens }; renews the held refs when the vault
                              serves the forwarder; the file backend answers
                              { version: 0, forwarder: null, tokens: null }
    await backend.put({ kind, origin, placement }, secret)
                              the new ref, or null when the token is to stay with the store as
                              plaintext (file mode, a fileReason, or outside the vault's limits)
    await backend.remove(ref) void; an unknown ref is fine
    await backend.list()      [{ ref, kind, origin, placement }]; renews the held refs
    backend.holds(ref)        true | false | null (null: the vault has not answered yet)
    backend.access(ref)       { ref, fetchImpl }: fetchImpl is vaultFetch(ref)
    ```

  - `createFileTokenBackend() → backend` (`put` → null, `holds` → false, `list` → `[]`, `access` throws a `TypeError`).
  - `ownNetworkSettings(env = process.env) → boolean`: `proxyRouted(env)` or any of `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR` is a non-empty string.
  - `createTokenBackend({ keyBackend, env = process.env }) → backend`: the vault backend exactly when `keyBackend?.mode === "vault"`.
  - `createVaultTokenBackend({ socket, env = process.env }) → backend` (`socket`: the agent socket). Rules:
    - The forwarder socket is always `forwarderSocketFor(socket)`; the vault's reply is only compared with it.
    - `fileReason` after a probe, first match: `version < 3` → `"update-needed"`; no forwarder socket in the reply, or another one than derived → `"no-forwarder"`; `ownNetworkSettings(env)` → `"proxy-or-ca"`; else null.
    - `put` probes first. A `fileReason`, an invalid binding or `!validSecret(placement, secret)` → null. Otherwise `ref = randomUUID()`, `client.put(…)`, the ref joins the held refs, resolves `ref`. A vault that does not answer rejects with `vaultUnreachable()`; a refusal rejects with the client's error. Never writes a file.
    - Held refs: `null` until the first successful `list`; renewed by `probe` (when the forwarder is served), `list`, `put`, `remove`; a probe or list the vault did not answer leaves them as they were. `holds(ref)` is `null` while they are `null`.
    - `access(ref).fetchImpl` is `createVaultFetch({ socket: forwarder socket, ref, origin: () => held origin of ref ?? null, onReachability: (r) => backend.onReachability?.(r) })`.
    - `probe`, `put`, `remove`, `list` report reachability as `password-backend-vault.js` does.
    - `onChange` fires when the set of held refs or `fileReason` differs after an operation; a throwing listener is swallowed.
  - Store adapter contract, documented in the same header; Tasks 5 to 7 implement it, Task 8 drives it:

    ```
    adapter.kind                     "plane" | "telegram-channel" | "speech"
    adapter.markers()                string[]: every ref the store names; throws when the store
                                     cannot be read
    adapter.plaintext()              [{ id, origin, placement, secret }]: tokens the store still
                                     holds as plaintext
    adapter.commit(id, ref, secret)  boolean: replaces the plaintext of `id` with the marker `ref`,
                                     only while the store still holds exactly `secret` for `id`
    adapter.settle()                 void: after a run's commits, removes what a database keeps of
                                     the plaintext (no-op for files)
    adapter.takeIn(ref, secret)      boolean: file mode; when an entry names `ref`, writes `secret`
                                     back as its plaintext and drops the marker
    ```

  - `tests/helpers/vault-token-backend-fixture.js`: `startTokenVault(t, vault, { instanceId = "a", env = {} } = {}) → { backend, agentSocket, forwarderSocket, layout, tokenFile(ref), stop(), restart() }` (`vault`: a `createVaultDaemonFixture()`; `backend` from `createVaultTokenBackend`).
  - `tests/helpers/token-store-contract.js`: `checkTokenStoreAdapter(adapter, { kind, id, origin, placement, secret }) → Promise<void>` asserting, in order: `adapter.kind === kind`; `plaintext()` deep-equals `[{ id, origin, placement, secret }]`; `markers()` is `[]`; `commit(id, ref, secret + "x") === false` and `plaintext()` unchanged; `commit(id, ref, secret) === true`; `plaintext()` is `[]`; `markers()` is `[ref]`; `settle()` returns; `takeIn(otherRef, secret) === false`; `takeIn(ref, secret) === true`; `plaintext()` is the first value again and `markers()` is `[]`.

- [ ] **Step 1: write the failing tests**

`tests/unit/vault-fetch.test.js` (in-process `startForwarder` and `startDestination` from Task 2's fixture):

```js
test("a JSON POST arrives with its body, content type and the token", …);
//   fetchImpl(`${d.origin}/api?x=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"a":1}' })
//   → Response ok; d.requests[0]: url "/api?x=1", body '{"a":1}', headers["x-api-key"] === SECRET
test("a FormData body arrives as multipart with its boundary", …);
test("the response body streams", …);       // first chunk readable before the destination ends
test("a URL of another origin is rejected before anything is sent", …);
//   await assert.rejects(fetchImpl("https://evil.example/x"), { code: "VAULT_FETCH_ORIGIN" }); d.requests.length 0
test("a 3xx rejects like redirect: error", …);                // assert.rejects(…, TypeError)
test("a vault failure rejects with its reason", …);
//   unknown ref → { code: "VAULT_FORWARD_FAILED", reason: "unknown-token" }
test("an aborted signal ends the request and rejects with its reason", …);
test("a socket nobody serves rejects as unreachable and reports it", …);
//   { code: "SSH_VAULT_UNREACHABLE" }; observed deepEqual [false]
test("no rejection carries the URL", …);    // path "/bot" + placeholder + "/secret-path"
```

`tests/unit/token-backend.test.js`:

```js
test("the file backend keeps every token with its store", …);
//   mode "file"; await put(binding, "s") === null; holds(ref) === false; await list() deepEqual []
test("createTokenBackend follows the key backend's mode", …);
test("ownNetworkSettings sees a proxy and each CA variable", …);
//   {} → false; { HTTPS_PROXY: "http://p" } → true; { NODE_EXTRA_CA_CERTS: "/x" } → true;
//   { SSL_CERT_FILE: "/x" } → true; { SSL_CERT_DIR: "/x" } → true; { NO_PROXY: "x" } → false; { SSL_CERT_DIR: "" } → false
test("versionInfo reads a protocol 2 reply without forwarder fields", …);
//   fake agent socket answering u32 2, "", "", u32 0 → forwarderSocket null, tokens null
```

`tests/integration/token-backend-vault.test.js` (`startTokenVault`; `startDestination`):

```js
test("put stores a record, answers its ref, and the access uses it", …);
//   ref matches validRef; backend.holds(ref) === true; fs.existsSync(v.tokenFile(ref));
//   (await backend.access(ref).fetchImpl(`${d.origin}/x`)).status === 200; destination saw the header
test("a secret outside the limits stays with the store", …);  // put(binding, "ä") === null; no record written
test("with a proxy or an own CA new tokens stay files and held tokens keep working", …);
//   put with env {} → ref; second backend on the same vault with env { HTTPS_PROXY: "http://p" }:
//   await probe(); fileReason "proxy-or-ca"; put → null; holds(ref) true; access(ref) forwards
test("holds is null before the first answer and false for a ref the vault lacks", …);
test("a stopped vault: put rejects 503, holds keeps its last answer, nothing is written", …);
//   await assert.rejects(backend.put(…), { code: "SSH_VAULT_UNREACHABLE", status: 503 }); holds(ref) still true
test("remove deletes the record and an unknown ref is fine", …);
test("list renews the held refs", …);        // delete the record file by hand, list() → holds(ref) false
test("every operation reports reachability", …);
test("onChange fires when a ref comes or goes and when the reason changes", …);
test("a vault without a token folder reports no-forwarder", …);
test("no error or log line carries the secret", …);
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/vault-fetch.test.js tests/unit/token-backend.test.js tests/integration/token-backend-vault.test.js`.
- [ ] **Step 3: implement** the four modules, `versionInfo`, `VAULT_PROTOCOL = 3`, the two helpers; adjust the existing tests named above (a fake vault that answers version 2 is now "update needed").
- [ ] **Step 4: run, expect pass** (also `tests/unit/vault-status.test.js`, `tests/integration/ssh-vault-status.test.js`, `tests/unit/password-backend.test.js`, `tests/unit/vault-command.test.js`); eslint and prettier.
- [ ] **Step 5: commit** — `feat: token backend seam and vaultFetch for the key vault`

---

### Task 5: Plane: ticket store and ticket service on the seam

**Files:**

- Modify: `server/features/tickets/ticket-store.js` (constructor 114-136, `publicConnection` 151-161, `createConnection`/`updateConnection` 170-207, `removeConnection` 212-223, `token` 225-229)
- Modify: `server/features/tickets/ticket-service.js` (`connectionAccess` 151-162, `createConnection`/`updateConnection`/`removeConnection` 467-484, `createTicketServices` 500-516)
- Modify: `server/features/tickets/sources/plane.js:14-21` (`call`)
- Modify: `server/http/routes/tickets.js:10-19` (await the three service calls in `async` handlers)
- Test: create `tests/integration/ticket-vault-tokens.test.js`; modify `tests/integration/ticket-store.test.js` (adapter contract) and add `await` to every test call of `tickets.createConnection`, `updateConnection`, `removeConnection` on a `TicketService` (`grep -rn "Connection(" tests | grep -v "store\."`)

**Interfaces:**

- Consumes: the backend seam and adapter contract (Task 4), `checkTokenStoreAdapter`, `startTokenVault`.
- Produces:
  - `new TicketStore({ dataDir, now, tokens = createFileTokenBackend() })`; `store.tokens` is assignable.
  - `store.checkConnection(input, current = null) → { name, baseUrl, workspaceSlug, secret }`: today's validation of create (`current` null: `secret` required) and update (`current`: missing fields keep their value, `secret` is `""` when no token was sent, the "new origin needs the key again" rule applies). `createConnection` and `updateConnection` call it first, so their errors are unchanged.
  - `store.planeBinding(baseUrl) → { kind: "plane", origin: new URL(baseUrl).origin, placement: { in: "header", name: "x-api-key", prefix: "" } }`
  - `store.createConnection(input, { vaultRef = null } = {})`, `store.updateConnection(id, input, { vaultRef = null } = {})`: with a `vaultRef` the secret file is written as `{ vaultRef }` instead of `{ token }`; everything else as today.
  - `store.marker(id) → string | null` (the secret file's `vaultRef`), `store.token(id)` unchanged (plaintext or null).
  - `store.credential(id) → { token } | { ref } | null`: plaintext first; a marker only while `tokens.holds(ref) !== false`.
  - `publicConnection(item).hasSecret = this.credential(item.id) !== null`.
  - `store.tokenStore() → adapter` (`kind: "plane"`, `id`: the connection id; `markers()` throws when `ticket-sources.json` or a secret file cannot be read; `plaintext()` lists connections whose secret file holds a token; `commit` rewrites the secret file through `writePrivate`; `takeIn` writes `{ token }`).
  - `TicketService#createConnection(input)`, `#updateConnection(id, input)`, `#removeConnection(id)` are `async`:
    - create: `checked = store.checkConnection(input)` → `ref = await store.tokens.put(store.planeBinding(checked.baseUrl), checked.secret)` → `store.createConnection(input, { vaultRef: ref })`; when that throws, `await store.tokens.remove(ref)` (best effort) and rethrow.
    - update with a new token: the same with `store.checkConnection(input, store.find(id))`; `old = store.marker(id)` is read before and removed from the vault after the store's write (best effort: a failure leaves a record the reconciliation removes). Without a new token nothing touches the vault.
    - remove: `old = store.marker(id)`, the store's removal, then `tokens.remove(old)` (best effort).
  - `connectionAccess(connectionId)`: `credential = store.credential(id)`; null → `TicketSourceError("notConnected")`; else `{ connection, baseUrl, workspaceSlug, token: credential.token ?? null, fetchImpl: credential.ref ? store.tokens.access(credential.ref).fetchImpl : this.fetchImpl }`.
  - `plane.js` `call`: sends `X-API-Key` only when `access.token` is a string.
  - `createTicketServices`: `new TicketStore({ dataDir: config.dataDir })` stays as it is in this task (the backend is bound in Task 8).

- [ ] **Step 1: write the failing tests**

`tests/integration/ticket-vault-tokens.test.js` (fake Plane: `startDestination` answering `/api/v1/workspaces/acme/projects/` with `{ results: [] }`; `KEY = "plane_api_" + randomUUID()`):

```js
test("file mode: the key is a file and travels as X-API-Key", …);
//   secret file deepEqual { token: KEY }; plane.requests[0].headers["x-api-key"] === KEY; hasSecret true
test("vault mode: create stores a marker, no plaintext, and requests pass through the vault", …);
//   JSON.parse(secret file) deepEqual { vaultRef: ref }; validRef(ref);
//   !fs.readFileSync(secretFile, "utf8").includes(KEY); !fs.readFileSync(ticket-sources.json).includes(KEY);
//   await service.planeProjects(id) → []; plane.requests[0].headers["x-api-key"] === KEY
//   vault record: kind "plane", origin plane.origin, placement { in: "header", name: "x-api-key", prefix: "" }
test("vault mode: a replaced key gets a new ref and the old record goes", …);
//   after updateConnection(id, { token: KEY2 }): marker !== old; !fs.existsSync(v.tokenFile(old)); requests carry KEY2
test("vault mode: a new origin without a key is refused and the vault is untouched", …);
test("vault mode: removing a connection removes its record", …);
test("vault mode: a failed store write removes the record it put", …);
//   make ticket-sources.json unwritable (chmod its folder 0500 for the call) → rejects; (await backend.list()) deepEqual []
test("a marker whose ref the vault lacks reads as no key", …);
//   delete the record file, await backend.list(); connection.hasSecret === false;
//   await assert.rejects(service.planeProjects(id), { code: "notConnected" })
test("an unreachable vault keeps hasSecret and fails as unreachable", …);
//   await v.stop(); store.connection(id).hasSecret === true;
//   await assert.rejects(service.planeProjects(id), { code: "unreachable" }); secret file still { vaultRef }
test("a key outside the vault's limits stays a file in vault mode", …);
//   token "schlüssel" → secret file deepEqual { token: "schlüssel" }; (await backend.list()) deepEqual []
test("a redirect of the tracker is an error in vault mode", …);
test("no error of the service carries the key", …);
```

`tests/integration/ticket-store.test.js`:

```js
test("the token store adapter follows the contract", async () => {
  // file-backed store with one connection
  await checkTokenStoreAdapter(store.tokenStore(), {
    kind: "plane", id: connection.id, origin: "https://plane.example.com",
    placement: { in: "header", name: "x-api-key", prefix: "" }, secret: "key-1",
  });
});
test("markers() throws when a secret file cannot be read", …);
```

- [ ] **Step 2: run, expect failure** — `node --test tests/integration/ticket-vault-tokens.test.js tests/integration/ticket-store.test.js`.
- [ ] **Step 3: implement** per the interfaces.
- [ ] **Step 4: run, expect pass** — also `node --test tests/integration/ticket-service.test.js tests/integration/ticket-source-plane.test.js tests/integration/ticket-sources-backup.test.js tests/integration/ticket-rule-monitor.test.js tests/unit/ticket-live-topics.test.js`; eslint and prettier.
- [ ] **Step 5: commit** — `feat: Plane API keys through the token backend`

---

### Task 6: Telegram channels: channel store, `TelegramClient` and callers on the seam

**Files:**

- Modify: `server/features/assistant-channels/telegram-client.js:40-46` (constructor)
- Modify: `server/features/assistant-channels/channel-store.js` (constructor 39-57, `secret` 92-97, `create` 98-158, `rotate` 206-220, new methods)
- Modify: `server/features/assistant-channels/channel-service.js` (constructor 17-27, `create` 177-206, `update` 207-229, `disconnect` 245-255, `forget` 260-266, `tick` 432-451)
- Test: create `tests/integration/telegram-vault-tokens.test.js`; modify `tests/unit/assistant-telegram-client.test.js`, `tests/unit/assistant-channel-store.test.js`

No other caller changes: `telegram-ingress.js`, `telegram-delivery.js`, `telegram-outbox.js`, `telegram-feedback.js`, `telegram-media.js`, `telegram-team-actions.js` and `speech-service.js` pass `store.secret(id)` to `clientFactory` and test it for truthiness only; both keep working with the credential below. Native bots (`native-telegram-store.js`, `telegram-senders.js`) are out of scope and untouched.

**Interfaces:**

- Consumes: the backend seam and adapter contract (Task 4), `VAULT_TOKEN_PLACEHOLDER`, `destroyBackupKeys`.
- Produces:
  - `new TelegramClient({ token, access, fetchImpl = fetch, apiRoot = telegramApiRoot })`: exactly one of `token` (validated as today) and `access` (`{ ref, fetchImpl }`); with an access, `this.token = VAULT_TOKEN_PLACEHOLDER` and `this.fetchImpl = access.fetchImpl`. Neither or both throws `channelError("TELEGRAM_TOKEN", 400)`. The two URL templates are unchanged, so in vault mode they read `…/botAGENTPIER_VAULT_TOKEN/<method>` and `…/file/botAGENTPIER_VAULT_TOKEN/<folder>/<name>`.
  - `new ChannelStore({ dataDir, tokens = createFileTokenBackend(), apiRoot = telegramApiRoot })`; `store.tokens` is assignable. The constructor adds the column `vault_ref TEXT` to `channel_credentials` when `PRAGMA table_info` does not list it.
  - `store.telegramBinding() → { kind: "telegram-channel", origin: new URL(apiRoot).origin, placement: { in: "path", prefix: "bot" } }`
  - `store.secret(id) → string | { ref } | null`: the plaintext token; else, for a marker row, `{ ref }` while `tokens.holds(ref) !== false`; else null. `get(id).hasSecret` stays `!!this.secret(id)`.
  - `store.marker(id) → string | null`
  - `store.create({ …, token, vaultRef = null })` and `store.rotate(id, token, revision, { vaultRef = null } = {})`: `token` is validated as today; with a `vaultRef` the row is `(id, '', vaultRef)`, else `(id, token, NULL)`.
  - `store.tokenStore() → adapter` (`kind: "telegram-channel"`, `id`: the channel id, every row of `channel_credentials`):
    - `commit` calls `destroyBackupKeys(this.root)` first (as `rotate`), then, with `PRAGMA secure_delete=ON`, updates the row in a transaction guarded by `WHERE id=? AND token=?`;
    - `settle` runs `PRAGMA wal_checkpoint(TRUNCATE)`, `VACUUM`, `PRAGMA wal_checkpoint(TRUNCATE)`;
    - `takeIn` sets `token=?, vault_ref=NULL WHERE vault_ref=?`;
    - `markers()` and `plaintext()` propagate a database error.
  - `new ChannelService({ …, tokens, apiRoot })`: both go to the store; the default `clientFactory` is `(credential) => new TelegramClient(typeof credential === "string" ? { token: credential, apiRoot } : { access: this.store.tokens.access(credential.ref), apiRoot })`.
  - `ChannelService` flows:
    - `create`: after the identity check with the entered token, `ref = await store.tokens.put(store.telegramBinding(), input.token)`, then `store.create({ …, token: input.token, vaultRef: ref })`; a throw removes `ref` (best effort).
    - token rotation in `update`: `old = store.marker(id)`, put, `store.rotate(id, patch.token, revision, { vaultRef: ref })`, then `tokens.remove(old)` (best effort); a throw of `rotate` removes the new `ref`.
    - `disconnect` and `forget`: read `store.marker(id)` before, remove it from the vault after the store's write (best effort).
    - `tick`: the validation cache compares `typeof credential === "string" ? credential : credential.ref`.

- [ ] **Step 1: write the failing tests**

`tests/unit/assistant-telegram-client.test.js`:

```js
test("a vault access sends the placeholder in place of the token", async () => {
  const urls = [];
  const access = { ref: "r", fetchImpl: async (url) => (urls.push(String(url)), Response.json({ ok: true, result: {} })) };
  await new TelegramClient({ access }).call("getMe");
  assert.deepEqual(urls, ["https://api.telegram.org/botAGENTPIER_VAULT_TOKEN/getMe"]);
});
test("a download with a vault access names the placeholder once", …);
//   urls[1] === "https://api.telegram.org/file/botAGENTPIER_VAULT_TOKEN/photos/a.jpg"
test("neither or both of token and access is refused", …);     // { code: "TELEGRAM_TOKEN" }
```

`tests/unit/assistant-channel-store.test.js`:

```js
test("an existing database gains the vault_ref column once", …);
//   create the old two-column table by hand with one row, open the store twice; the row is unchanged, secret(id) is its token
test("the token store adapter follows the contract", …);
//   checkTokenStoreAdapter(store.tokenStore(), { kind: "telegram-channel", id, origin: "https://api.telegram.org",
//     placement: { in: "path", prefix: "bot" }, secret: TOKEN })
test("after commit and settle the token is in neither the database file nor its WAL", …);
//   for file of ["channels.sqlite", "channels.sqlite-wal"]: !exists || !fs.readFileSync(file).includes(TOKEN)
test("commit destroys the update backup keys", …);
//   a file assistants/<key folder>/x.key written through createBackupKey(root, "x") is gone after commit
test("secret() answers a ref for a marker, and null once the vault lacks it", …);
//   tokens = { holds: () => true } → { ref }; holds → null → { ref }; holds → false → null and get(id).hasSecret false
test("markers() throws on a closed database", …);
```

`tests/integration/telegram-vault-tokens.test.js` (fake Bot API: `startDestination` routing on `/bot<token>/<method>` and `/file/bot<token>/…`, answering `getMe`, `getWebhookInfo`, `getUpdates`, `sendMessage`, `sendDocument`, `getFile`; `TOKEN = "123456:" + "A".repeat(35)`; a `ChannelService` built as `tests/integration/assistant-telegram-pairing.test.js` builds one, with `apiRoot: bot.origin` and the fixture's backend):

```js
test("file mode: unchanged row and URL", …);
//   row { token: TOKEN, vault_ref: null }; bot.requests[0].url === `/bot${TOKEN}/getMe`
test("vault mode: create stores a marker row and the vault holds the token", …);
//   row { token: "", vault_ref: ref }; record kind "telegram-channel", origin bot.origin, placement { in: "path", prefix: "bot" };
//   database bytes and WAL do not include TOKEN
test("vault mode: polling, sending, an upload and a download reach the Bot API with the token", …);
//   bot.requests urls include `/bot${TOKEN}/getUpdates`, `/bot${TOKEN}/sendMessage`, `/bot${TOKEN}/sendDocument`,
//   `/file/bot${TOKEN}/documents/f.bin`; the multipart upload body arrives intact
test("vault mode: a long poll runs beside a send", …);
test("vault mode: rotation puts a new ref, removes the old record and destroys the backup keys", …);
test("vault mode: disconnect and forget remove the record", …);
test("vault mode: a failed store write removes the record it put", …);
test("a marker whose ref the vault lacks reads as no token and stops polling", …);
//   channel.hasSecret false; no getUpdates after a tick
test("an unreachable vault keeps hasSecret and fails as TELEGRAM_UNAVAILABLE / DELIVERY_UNCERTAIN", …);
test("no diagnostic, error or log line carries the token", …);
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/assistant-telegram-client.test.js tests/unit/assistant-channel-store.test.js tests/integration/telegram-vault-tokens.test.js`.
- [ ] **Step 3: implement** per the interfaces.
- [ ] **Step 4: run, expect pass** — also `node scripts/test.mjs integration` filtered to the Telegram suites (`node --test tests/integration/assistant-telegram-*.test.js tests/integration/assistant-channels-contract.test.js tests/integration/assistant-runtime-snapshot.test.js`); eslint and prettier.
- [ ] **Step 5: commit** — `feat: Telegram channel bot tokens through the token backend`

---

### Task 7: Speech: voice connections and speech output on the seam

**Files:**

- Modify: `server/features/speech/voice-connections.js` (constructor 46-55, `keys` 56-59, `save` 80-136, `acquire` 138-150, new methods)
- Modify: `server/features/speech/speech-connections.js:5-19` (constructor passes `tokens` and `voiceEndpoints` on)
- Modify: `server/features/speech/speech-output.js:40-68` (`request`), `149-156` (the fetch call)
- Modify: `server/http/routes/assistant-talk.js:50-52` (`await assistantSpeech.voice.saveKeys(req.body)` in an `async` handler)
- Test: create `tests/integration/speech-vault-tokens.test.js`; modify `tests/unit/speech-voice.test.js`

The Deepgram key (`credentials` table, `SpeechConnections`) is out of scope and untouched.

**Interfaces:**

- Consumes: the backend seam and adapter contract (Task 4), `speechEndpoints` (`speech-output.js`).
- Produces:
  - `new VoiceConnections(db, { tokens = createFileTokenBackend(), endpoints = speechEndpoints } = {})`; `voice.tokens` is assignable. The constructor adds `vault_ref TEXT` to `voice_credentials` when missing.
  - `new SpeechConnections({ dataDir, tokens, voiceEndpoints })` passes both to `VoiceConnections`.
  - `voice.speechBinding(provider) → { kind: "speech", origin: new URL(endpoints[provider]).origin, placement }` with `{ in: "header", name: "authorization", prefix: "Bearer " }` for `openai` and `{ in: "header", name: "xi-api-key", prefix: "" }` for `elevenlabs`.
  - `voice.keys() → Set<provider>`: providers with a plaintext key, or a marker while `tokens.holds(ref) !== false`.
  - `voice.marker(provider) → string | null`
  - `voice.save(input, { vaultRefs = {} } = {})` stays synchronous; for a provider with `vaultRefs[provider]` and a new key, the row is `(provider, '', ref)`.
  - `await voice.saveKeys(input)`: runs `save`'s validation first (extract it as `voice.check(input)`, which throws exactly what `save` throws today, the revision conflict included), puts each new key (`tokens.put(speechBinding(provider), key)`), calls `save(input, { vaultRefs })`, then removes from the vault the markers that were replaced or removed (read before the save; best effort). When `save` throws, the refs just put are removed (best effort) and the error is rethrown. The route uses only this.
  - `voice.acquire() → { provider, voice, apiKey } | { provider, voice, access } | null`: `access` is `tokens.access(ref)` for a marker the vault does not lack.
  - `voice.tokenStore() → adapter` (`kind: "speech"`, `id`: the provider; `commit` with `secure_delete` and the `WHERE provider=? AND api_key=?` guard; `settle` as the channel store's).
  - `SpeechOutput#synthesize`: with `lease.access` no key header is built and the request goes through `lease.access.fetchImpl`; else as today.

- [ ] **Step 1: write the failing tests**

`tests/unit/speech-voice.test.js`:

```js
test("the token store adapter follows the contract for each provider", …);
//   openai: origin "https://api.openai.com", placement { in: "header", name: "authorization", prefix: "Bearer " }
//   elevenlabs: origin "https://api.elevenlabs.io", placement { in: "header", name: "xi-api-key", prefix: "" }
test("after commit and settle the key is in neither the database file nor its WAL", …);
test("an existing database gains the vault_ref column once", …);
test("saveKeys in file mode equals save", …);                  // row { api_key: KEY, vault_ref: null }
test("saveKeys refuses what save refuses before any put", …);
//   stale revision → rejects { status: 409 }; puts deepEqual []
test("keys() and acquire() treat a marker the vault lacks as no key", …);
```

`tests/integration/speech-vault-tokens.test.js` (fake speech server: `startDestination` answering `/v1/audio/speech` and `/v1/text-to-speech/<voice>/stream` with a few MP3-like chunks; `endpoints = { openai: `${d.origin}/v1/audio/speech`, elevenlabs: `${d.origin}/v1/text-to-speech` }`; a `SpeechConnections` on a temp folder with `voiceEndpoints: endpoints` and a `SpeechOutput({ voices: () => speech.voice, endpoints })`):

```js
test("file mode: OpenAI gets Authorization: Bearer <key>, ElevenLabs xi-api-key", …);
test("vault mode: saveKeys stores marker rows and the vault holds both keys", …);
//   rows { api_key: "", vault_ref }; records kind "speech" with the two placements; database bytes lack both keys
test("vault mode: a reading streams audio and the provider saw the key", …);
//   d.requests[0].headers.authorization === `Bearer ${KEY}`; the stream's bytes equal the fake's
//   then provider elevenlabs: headers["xi-api-key"] === KEY2 and no authorization header
test("vault mode: replacing and removing a key removes its record", …);
test("vault mode: a failed save removes the record it put", …);
test("a marker whose ref the vault lacks reads as voiceMissing", …);
//   voice.get().hasOpenaiKey false; await assert.rejects(output.synthesize(…), { code: "voiceMissing" })
test("an unreachable vault keeps the key flag and fails as failed", …);
test("no error carries the key", …);
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/speech-voice.test.js tests/integration/speech-vault-tokens.test.js`.
- [ ] **Step 3: implement** per the interfaces.
- [ ] **Step 4: run, expect pass** — also `node --test tests/unit/speech-connections-migration.test.js tests/integration/assistant-voice-ingress.test.js` and the talk route's test (`grep -rln "assistant-speech/voice" tests`); eslint and prettier.
- [ ] **Step 5: commit** — `feat: text-to-speech keys through the token backend`

---

### Task 8: Server wiring: move, reconciliation, take-in, status, live topic

**Files:**

- Create: `server/features/ssh/vault-token-move.js`, `server/application/vault-token-wiring.js`
- Modify: `server/features/ssh/vault-status.js` (`createVaultStatus` 83-170, `wireSshVault` 203-268)
- Modify: `server/features/tickets/ticket-service.js:502` (`new TicketStore({ dataDir: config.dataDir, tokens: services.sshVault?.tokenBackend })`)
- Modify: `server/application/assistants.js:83-84` (bind the backend after the graph is connected)
- Modify: `server/app.js:285` (one line after `await services.assistantFeature.connect();`)
- Test: create `tests/integration/vault-token-move.test.js`, `tests/integration/vault-token-wiring.test.js`; modify `tests/unit/vault-status.test.js`, `tests/integration/ssh-vault-status.test.js`

`server/application/services.js` and `server/application/assistant-graph.js` are not touched (599 lines each).

**Interfaces:**

- Consumes: `createTokenBackend`, the adapter contract, `tokenRecord`, `validSecret`, `tokenBinding`, `sameBinding`, `store.tokenStore()` of Tasks 5 to 7, `vaultStatusChanged`, `ticketConnectionsChanged` (`tickets/live-topics.js`), `agentChannelsChanged` (`assistants/live-topics.js`), `MutationBarrier#run`.
- Produces (`vault-token-move.js`; none of the three ever throws, no log line carries a secret):
  - `await reconcileTokens({ backend, adapters, log = console }) → { removed: number, skipped: string[] }`: vault mode only (else `{ removed: 0, skipped: [] }`). `records = await backend.list()`; for each adapter: `markers()`; when it throws, the kind joins `skipped`, one line is logged and its records are kept; else every record of that kind whose ref is not among the markers is removed. Records of a kind no adapter has are never touched. A vault that does not answer ends the run.
  - `await moveTokensToVault({ backend, adapters, log = console }) → { moved: number, left: number }`: vault mode only. `await backend.probe()` (a failure ends the run). With a `backend.fileReason` nothing is tried. Per adapter and per entry of `plaintext()`:
    1. `ref = await backend.put({ kind: adapter.kind, origin, placement }, secret)`; `null` → left.
    2. confirm: `(await backend.list())` holds `ref` with the same binding and kind; else `backend.remove(ref)` (best effort) → left.
    3. `adapter.commit(id, ref, secret)`; `false` or a throw → `backend.remove(ref)` (best effort) → left.
       After an adapter's entries, `adapter.settle()` when one was committed. A vault that does not answer ends the run; what was not tried is left. One summary line per run when anything was left.
  - `await takeInExportedTokens({ dataDir, adapters, log = console }) → { taken: number, left: string[] }`: reads `<dataDir>/vault-export/http-tokens/`. A file is used only when it is a regular file named `<ref>.json`, owned by the process's user, without group or other bits, at most 64 KiB, and `tokenRecord(JSON.parse(text))` answers a record with that ref. For a usable file: the adapter of the record's kind is asked `takeIn(ref, secret)`; `true` → the file is deleted; `false`, no such adapter, or an unusable file → the file stays and its name is logged (`left`). The folders are removed when empty.
- Produces (`vault-token-wiring.js`):
  - `tokenAdapters(services) → adapter[]` in the order plane, telegram-channel, speech:
    - plane: `services.ticketStore.tokenStore()`.
    - telegram-channel: an adapter whose every method resolves its store per call: `services.assistantChannels?.store`, else, when `<dataDir>/assistants/channels.sqlite` exists, a `new ChannelStore({ dataDir, tokens })` opened for that call and closed after it; else an empty answer (`markers()` → `[]`, `plaintext()` → `[]`, `commit`/`takeIn` → `false`). An open that throws propagates, so `markers()` throws.
    - speech: the same with `services.assistantSpeech?.voice`, `<dataDir>/speech/connections.sqlite` and `new SpeechConnections({ dataDir, tokens })`.
  - `await wireVaultTokens(services, { log = console } = {}) → void`: `backend = services.sshVault.tokenBackend`. Under `services.mutationBarrier.run`: vault mode → `reconcileTokens`, then `moveTokensToVault`; file mode → `takeInExportedTokens`. Then `services.sshVault.setTokenCounts(counts)` with

    ```
    counts() → { inVault, needingAttention, leftAsFiles, fileReason }
      markers       = all adapters' markers (an adapter that throws counts nothing)
      inVault       = markers with backend.holds(ref) === true
      needingAttention = markers with backend.holds(ref) === false   (0 in file mode)
      leftAsFiles   = vault mode: all adapters' plaintext().length; file mode: 0
      fileReason    = leftAsFiles === 0 ? null
                      : backend.fileReason
                        ?? (any plaintext entry with !validSecret(placement, secret) ? "outside-limits" : null)
    ```

    and `backend.onChange = () => { vaultStatusChanged(live); ticketConnectionsChanged(live); agentChannelsChanged(live); }` with `live = services.live` read per call. Never throws.
- Produces (`vault-status.js`):
  - `wireSshVault` creates `tokenBackend = createTokenBackend({ keyBackend })`, sets `tokenBackend.onReachability = status.observe` in vault mode, includes `tokenBackend.probe()` in the status probe (after the relay probe, errors swallowed), and returns the status with `status.tokenBackend` and `status.setTokenCounts(fn)`.
  - `read()` gains `tokensInVault`, `tokensNeedingAttention`, `tokensLeftAsFiles` (numbers, `0` until `setTokenCounts` was called or when the counts throw) and `tokensFileReason` (`null | "update-needed" | "no-forwarder" | "proxy-or-ca" | "outside-limits"`).
- `assistants.js`: after `connectAssistantServices(…)`, when `options.sshVault?.tokenBackend` exists: `graph.assistantChannels.store.tokens = …; graph.assistantSpeech.voice.tokens = …`.
- `app.js`: `await wireVaultTokens(services);` directly after `await services.assistantFeature.connect();` (before anything listens; after a runtime recovery may have replaced `channels.sqlite`).

- [ ] **Step 1: write the failing tests**

`tests/integration/vault-token-move.test.js` (`startTokenVault`; real stores of Tasks 5 to 7 on temp folders, seeded in file mode, then given the vault backend; `collector()` log as in `vault-password-move.test.js`):

```js
test("the move puts each plaintext token under a fresh ref and leaves markers only", …);
//   one Plane connection, one channel, both speech keys → { moved: 4, left: 0 };
//   every adapter: plaintext() deepEqual [], markers().length as seeded; vault holds 4 records with the expected kinds
//   no data file (secret file, both sqlite files, their WALs) includes a token; log lines include no token
test("a second run moves nothing", …);
test("a crash after the put leaves a stray record that the next start removes and the token moves again", …);
//   backend.put by hand without commit; reconcileTokens → removed 1; move → moved 1; exactly one record of the kind
test("a crash after the commit is complete: nothing to do", …);
test("a commit that fails removes the record and keeps the plaintext", …);
//   adapter wrapped so commit throws → left 1; (await backend.list()) has no record of the kind; plaintext() unchanged
test("a put the vault does not confirm keeps the plaintext", …);
//   backend wrapped so list() omits the new ref → left 1; plaintext() unchanged
test("a token outside the limits stays a file and is counted", …);          // Plane token "schlüssel"
test("with a fileReason nothing is tried", …);
//   env { HTTPS_PROXY } → { moved: 0, left: n }; vault holds no record
test("a protocol 2 vault and a vault without forwarder leave every token where it is", …);
//   fake agent socket answering version 2 → fileReason "update-needed"; regular file at …/tokens → "no-forwarder"
test("an unreachable vault leaves every token and logs one line", …);
test("reconciliation removes records a readable store does not name", …);
test("reconciliation keeps the records of a store that cannot be read", …);
//   adapter.markers throws → skipped ["telegram-channel"]; its records still listed
test("reconciliation never touches records of an unknown kind", …);
//   a record of kind "oauth" put through the client by hand survives
test("take-in writes an exported token back and deletes its file", …);
//   file mode stores that hold markers; export files per ref (0600) → taken n; plaintext() back; folder gone
test("take-in leaves files no store names, of unknown kinds, with group bits or that are links", …);
//   left deepEqual the file names, sorted; the files still exist; log includes the names and no secret
test("the Telegram move destroys the update backup keys", …);
```

`tests/integration/vault-token-wiring.test.js`:

```js
test("tokenAdapters reads the channel and speech databases of a switched-off agent feature", …);
//   services without assistantChannels/assistantSpeech, databases seeded on disk →
//   adapters[1].plaintext().length 1; adapters[2].plaintext().length 2; no handle stays open (the file can be renamed)
test("tokenAdapters answers empty for databases that do not exist", …);
test("wireVaultTokens moves at start and the status counts follow", …);
//   read(): tokensInVault 4, tokensNeedingAttention 0, tokensLeftAsFiles 0, tokensFileReason null
test("a marker whose record is gone counts as needing attention", …);
test("the status names why tokens stay files", …);
//   proxy env → tokensLeftAsFiles n, tokensFileReason "proxy-or-ca"; non-ASCII Plane key → "outside-limits"
test("file mode: counts are zero and exported tokens are taken in", …);
test("a change of the held refs invalidates ssh.vault, the ticket connections and the channels", …);
//   live stub recording invalidate(); backend.onChange() → names include "ssh.vault"
test("the forwarder socket is in no session's sandbox grants", …);
//   the grants built in server/features/ssh/ssh-integration.js for a vault key backend
//   contain no path ending in ".http.sock"
test("the token backend reports reachability to the vault status", …);
test("wireVaultTokens never throws", …);                         // adapters that throw everywhere
```

`tests/unit/vault-status.test.js`: `read()` carries the four fields with `0`/`null` defaults; `setTokenCounts` values pass through; a throwing counts function answers the defaults.

- [ ] **Step 2: run, expect failure** — `node --test tests/integration/vault-token-move.test.js tests/integration/vault-token-wiring.test.js tests/unit/vault-status.test.js`.
- [ ] **Step 3: implement** per the interfaces.
- [ ] **Step 4: run, expect pass** — also `node --test tests/integration/ssh-vault-status.test.js tests/integration/vault-password-move.test.js tests/integration/ticket-service.test.js`; `npm run check:structure`; eslint and prettier.
- [ ] **Step 5: commit** — `feat: move HTTP tokens into the key vault at start and report them`

---

### Task 9: Backups and restore in vault mode

Coverage found in the code (verified, per the spec's request):

- **Plane:** covered. `ticket-source-secrets/` travels in the passphrase capsule (`operations/snapshot.js:357-364`, allowlist `operations/restore.js:53`). The file is copied as it is, so a vault-mode backup carries `{ vaultRef }`.
- **Telegram channels:** covered twice. `channel_credentials` is a sealed credential table (`assistants/backup-credentials.js:36`): runtime-update snapshots (`runtime-update-snapshot.js`) and host backups with agent data (`operations/assistant-backup.js`) dump its rows whole, so the `vault_ref` column travels with them.
- **Speech:** **not covered.** `speech/connections.sqlite` is in no backup; `assistantOmissions` (`operations/assistant-backup.js:116-119`) lists "Speech connection (Deepgram key and settings)". Nothing to change; one test pins it.

**Files:**

- Test: create `tests/integration/vault-token-backups.test.js`
- Modify only if a test below fails: `server/features/operations/snapshot.js`, `server/features/operations/restore.js`, `server/features/assistants/backup-credentials.js`

**Interfaces:**

- Consumes: the stores and adapters of Tasks 5 to 8, `startTokenVault`, the backup harnesses of `tests/integration/ticket-sources-backup.test.js`, `tests/integration/assistant-runtime-snapshot.test.js` and `tests/integration/assistant-host-backup.test.js`.
- Produces: no new interface. These are characterisation tests: with Tasks 5 to 8 right they pass without a product change, and a failure is a defect to fix in the files above.

- [ ] **Step 1: write the tests**

```js
test("a credential backup taken in vault mode carries the Plane marker, not the key", …);
//   capsule member ticket-source-secrets/<id>.json deepEqual { vaultRef: ref }; the archive bytes do not include KEY
test("restored onto the same vault, the Plane marker works", …);
//   restore into a fresh data folder, store with the same backend → hasSecret true; a request carries KEY
test("restored where the vault lacks the ref, the connection asks for its key", …);
//   backend of another instance → hasSecret false; planeProjects rejects notConnected
test("a file-mode backup restored into a vault-mode instance moves at the next start", …);
//   restored secret file { token: KEY } → moveTokensToVault → { vaultRef }
test("a runtime-update snapshot taken in vault mode seals marker rows", …);
//   the unsealed dump's channel_credentials rows deepEqual [{ id, token: "", vault_ref: ref }]; snapshot files lack TOKEN
test("a rollback to a snapshot from before the move leaves the channel without a token", …);
//   snapshot in file mode, then move (keys destroyed), then restore → channel_credentials is empty, hasSecret false
test("a rollback to a snapshot from after the move restores the marker", …);
test("a host backup with agent data taken in vault mode holds no bot token", …);
test("the speech database is in no backup", …);
//   no member path of the plan starts with "speech/"; omissions include "Speech connection (Deepgram key and settings)"
```

- [ ] **Step 2: run** — `node --test tests/integration/vault-token-backups.test.js`. Expected: pass. For each failing test, fix the product file it points to, keeping file-mode output byte for byte.
- [ ] **Step 3: run** `node --test tests/integration/ticket-sources-backup.test.js tests/integration/assistant-runtime-snapshot.test.js tests/integration/assistant-host-backup.test.js tests/integration/backup-restore-v2.test.js`; eslint and prettier on touched files.
- [ ] **Step 4: commit** — `test: backups and restores with HTTP tokens in the key vault`

---

### Task 10: Admin command: `status`, `export`, `remove`

**Files:**

- Create: `scripts/vault-export-tokens.mjs`
- Modify: `scripts/vault-export-passwords.mjs:84-99` and `110-162` (export `ownFolder` and `writeSecret`; `ownFolder` gains a fifth parameter)
- Modify: `scripts/vault-export.mjs` (`moveKeys` 268-338, `removeSockets` 343-352, `secretFilesBelow` 354-374, the two messages at 395-397)
- Modify: `scripts/vault-setup.mjs` (status object 505-513, `formatStatus` 544-549; the file has 554 lines, keep it ≤ 600)
- Test: create `tests/unit/vault-export-tokens.test.js`; modify `tests/unit/vault-command-export.test.js`, `tests/unit/vault-command.test.js`

**Interfaces:**

- Consumes: `parseTokenRecord` (`vault/token-files.mjs`), `forwarderSocketFor`, `validRef`, `VaultClient#versionInfo` (`forwarderSocket`, `tokens`), `takeInExportedTokens`' file rules (Task 8).
- Produces:
  - `ownFolder(fsImpl, base, parts, owner, privateFrom = 1)`: parts from index `privateFrom` on are chowned to the owner and set to 0700 (today's behaviour is `1`).
  - `readVaultTokens(fsImpl, keyFolder) → record[]` sorted by ref: reads `tokens/<ref>.json` as root without following a link; `.tmp-` leftovers are skipped; anything else that is not a usable record stops the export (`<file> is not a vault token record.`), as `readVaultPasswords` does.
  - `writeVaultTokens(options, { real, owner, records }) → { written: [{ ref, kind, file, aside }] }`: inside `asUser`; each record goes to `<real>/vault-export/http-tokens/<ref>.json` as `JSON.stringify({ version: 1, ref, kind, origin, placement, secret }) + "\n"` through `writeSecret` (0600, the owner's); folders through `ownFolder(fsImpl, real, ["vault-export", "http-tokens"], owner, 0)`; a different file already there is set aside as `<ref>.json.before-export-<stamp>`.
  - `tokenLines({ written }) → string[]`: `Exported <n> HTTP token(s).`, one line `  <kind> token <ref>: <file>` each, then, when `n > 0`: `Start AgentPier once: it takes these files in and deletes them. Files it leaves name no saved connection; delete them once they are not needed (they hold the token in plain text).` Never a secret.
  - `exportVault`: token records are read before any write (with keys and passwords) and written in the same `asUser` call; the key folder's removal removes them from the vault; `removeSockets` also removes `forwarderSocketFor(entry.socket)`.
  - `removeVault`: `secretFilesBelow` also lists `<ref>.json` files directly in a folder named `tokens`; the refusal reads "…still holds keys, SFTP passwords or HTTP tokens…".
  - `vaultStatus` instances gain `forwarderSocket` and `tokens` (null unless reachable); `formatStatus` adds one line per instance: `    forwarder <socket> (<n> stored token(s))`, `    forwarder: none (<n> stored token(s))`, or `    forwarder: none (HTTP tokens stay in files)` when the vault reported no count.

- [ ] **Step 1: write the failing tests**

`tests/unit/vault-export-tokens.test.js`:

```js
test("readVaultTokens reads sorted records and skips temp leftovers", …);
test("readVaultTokens stops at a link, a foreign file or a broken record", …);
//   assert.throws(…, /is not a vault token record\./) and the message includes no secret
test("writeVaultTokens writes 0600 files in 0700 folders the server's take-in accepts", …);
//   mode of vault-export and http-tokens 0o700, of the file 0o600; content parses to the record with version 1;
//   takeInExportedTokens with a matching adapter takes it (round trip)
test("a different file at the target is set aside, an identical one is kept", …);
test("tokenLines names refs, kinds and paths, never a secret", …);
```

`tests/unit/vault-command-export.test.js` and `tests/unit/vault-command.test.js` (`vaultCommandFixture`):

```js
test("export writes the instance's tokens and removes them from the vault", …);
//   install, start, PUT two records over the forwarder socket, export:
//   both files exist under <data>/vault-export/http-tokens; the state's tokens folder is gone;
//   the forwarder socket file is gone; output includes "Exported 2 HTTP token(s)." and no secret
test("export stops before writing anything when a token record is unusable", …);
test("remove refuses while token records remain", …);
//   a record file left under <state>/<uid>/<id>/tokens → exit code 1, output lists the file, state dir still exists
test("status shows the forwarder socket and the number of token records", …);
//   --json: instances[0].forwarderSocket ends with ".http.sock", tokens === 2; text includes "(2 stored tokens)"
```

- [ ] **Step 2: run, expect failure** — `node --test tests/unit/vault-export-tokens.test.js tests/unit/vault-command-export.test.js tests/unit/vault-command.test.js`.
- [ ] **Step 3: implement** per the interfaces.
- [ ] **Step 4: run, expect pass** — also `node --test tests/unit/vault-offer.test.js tests/unit/vault-runtime.test.js`; `npm run check:structure`; eslint and prettier.
- [ ] **Step 5: commit** — `feat: vault status, export and remove know HTTP tokens`

---

### Task 11: UI: vault notice texts

**Files:**

- Modify: `web/features/ssh/SshVaultNotice.jsx:63-90`
- Modify: `web/lib/i18n/en/ssh.js` and `web/lib/i18n/de/ssh.js` (`vault` group, 165-213), then the `translation-lock.json` files `npm run i18n:confirm -- ssh` updates
- Test: modify `tests/browser/ssh-vault.spec.js` (or the unit test that renders the notice, `grep -rln "SshVaultNotice" tests`), plus the catalog parity and translation-lock tests that already run

Search index: this change adds, renames or removes no page, tab, settings group or action, so `web/app/search-entries.js` and `web/features/users/user-search-entries.js` stay as they are. No new component, colour, font size or breakpoint.

**Interfaces:**

- Consumes: the `ssh.vault` value's `tokensInVault`, `tokensNeedingAttention`, `tokensLeftAsFiles`, `tokensFileReason` (Task 8).
- Produces: new keys in `sshCopy.vault`, both languages, same arguments:

  | key                             | English                                                                                                                                                                                                                               | German                                                                                                                                                                                                                                                                           |
  | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `tokensActive(count)`           | `1 API token (Plane, Telegram bot or speech) is in the key vault. AgentPier can use it but cannot read it.` / `${count} API tokens (Plane, Telegram bots, speech) are in the key vault. AgentPier can use them but cannot read them.` | `1 API-Token (Plane, Telegram-Bot oder Sprachausgabe) liegt im Schlüsseltresor. AgentPier kann es verwenden, aber nicht lesen.` / `${count} API-Tokens (Plane, Telegram-Bots, Sprachausgabe) liegen im Schlüsseltresor. AgentPier kann sie verwenden, aber nicht lesen.`         |
  | `tokensNeedingAttention(count)` | `1 API token is no longer in the key vault. Enter it again where it is used (ticket connection, Telegram channel or speech settings).` / plural                                                                                       | `1 API-Token ist nicht mehr im Schlüsseltresor. Gib es dort neu ein, wo es verwendet wird (Ticket-Verbindung, Telegram-Kanal oder Spracheinstellungen).` / plural                                                                                                                |
  | `tokensLeftAsFiles(count)`      | `1 API token is still a readable file.` / `${count} API tokens are still readable files.`                                                                                                                                             | `1 API-Token ist noch eine lesbare Datei.` / `${count} API-Tokens sind noch lesbare Dateien.`                                                                                                                                                                                    |
  | `tokensReason.updateNeeded`     | `The installed key vault is too old for API tokens. Run the setup command again, then restart AgentPier.`                                                                                                                             | `Der installierte Schlüsseltresor ist für API-Tokens zu alt. Führe den Einrichtungsbefehl erneut aus und starte AgentPier danach neu.`                                                                                                                                           |
  | `tokensReason.noForwarder`      | `The key vault does not serve its connection for API tokens (see its log). After fixing that, restart AgentPier.`                                                                                                                     | `Der Schlüsseltresor stellt seine Verbindung für API-Tokens nicht bereit (siehe sein Protokoll). Starte AgentPier neu, sobald das behoben ist.`                                                                                                                                  |
  | `tokensReason.proxyOrCa`        | `AgentPier runs with a proxy or its own certificate authority, which the key vault does not support yet. API tokens stay files; tokens already in the vault may fail until the setting is removed or the vault is exported.`          | `AgentPier läuft mit einem Proxy oder einer eigenen Zertifizierungsstelle; beides unterstützt der Schlüsseltresor noch nicht. API-Tokens bleiben Dateien; Tokens, die schon im Tresor liegen, können fehlschlagen, bis die Einstellung entfernt oder der Tresor exportiert ist.` |
  | `tokensReason.outsideLimits`    | `A token is longer than the key vault accepts or contains characters it does not take, so it stays a file.`                                                                                                                           | `Ein Token ist länger, als der Schlüsseltresor annimmt, oder enthält Zeichen, die er nicht nimmt; es bleibt eine Datei.`                                                                                                                                                         |
  | `tokensReason.retry`            | `Restart AgentPier to move them into the key vault.`                                                                                                                                                                                  | `Starte AgentPier neu, um sie in den Schlüsseltresor zu verschieben.`                                                                                                                                                                                                            |

  Existing keys `fileNotice`, `setupRestart`, `unreachable`, `updateNeeded`, `passwordlessSudo`, `exportIntro` and the export disclosure's title: add API tokens to what they list ("keys, SFTP passwords and API tokens" / "Schlüssel, SFTP-Passwörter und API-Tokens"), nothing else.

- Rendering in vault mode: below the first line a second quiet `<p>` with `tokensActive(n)` when `tokensInVault > 0`. Warnings, inside the existing `role="status"` container, after the password warning: `tokensNeedingAttention(n)` when `> 0` and the vault is reachable; when `tokensLeftAsFiles > 0` one `<p>` with `tokensLeftAsFiles(n)` followed by the reason text (`update-needed` → `updateNeeded`, `no-forwarder` → `noForwarder`, `proxy-or-ca` → `proxyOrCa`, `outside-limits` → `outsideLimits`, `null` → `retry`).

- [ ] **Step 1: write the failing tests** — in the notice's existing test file:

```js
test("vault mode names the tokens in the vault", …);            // value { …, tokensInVault: 3 } → text of tokensActive(3)
test("a token the vault lacks is a warning, but not while the vault is unreachable", …);
test("tokens left as files show their count and the reason", …);
//   for [reason, key] of [["update-needed","updateNeeded"],["no-forwarder","noForwarder"],
//     ["proxy-or-ca","proxyOrCa"],["outside-limits","outsideLimits"],[null,"retry"]]
test("without tokens the notice is as before", …);              // all three counts 0 → no token text
test("the notice renders in English", …);
```

- [ ] **Step 2: run, expect failure** — the file's own command (`node --test <file>` for a unit test, `npx playwright test tests/browser/ssh-vault.spec.js` for the browser spec).
- [ ] **Step 3: implement**; then review each German and English pair and run `npm run i18n:confirm -- ssh`.
- [ ] **Step 4: run, expect pass** — also `node --test tests/unit/ui-guide-rules.test.js tests/unit/search-index.test.js` and the catalog parity and translation-lock tests (`grep -rln "translation-lock" tests/unit`); eslint and prettier.
- [ ] **Step 5: commit** — `feat: the vault notice names API tokens` (with the updated `translation-lock.json` files)

---

### Task 12: Docs

**Files:**

- Create: `docs/adr/0011-http-tokens-in-the-vault.md`
- Modify: `docs/adr/0009-ssh-key-vault.md`, `docs/adr/0010-sftp-passwords-in-the-vault.md` (scope lines: tokens are covered by ADR 0011), `SECURITY.md`, `docs/ssh-access.md` (vault section), `docs/ticket-sources.md`, `docs/agents.md` and `docs/assistant-gateway.md` (Telegram channel and speech sections), `docs/backups.md`, `docs/sandbox.md`, `docs/operations.md`, `docs/architecture.md` (vault, `ssh.vault` topic fields), `docs/installation.md`, `docs/linux.md`, `README.md`, `README.de.md`
- Delete before the pull request opens (repository rule): `docs/superpowers/specs/2026-12-05-vault-http-tokens-design.md` and this plan

**Interfaces:** consumes the behaviour of Tasks 1 to 11; produces documentation only.

- [ ] **Step 1: write ADR 0011** in the form of ADR 0010, in English, with: context and the three tokens; the decision (records, binding, placements, forwarder socket, protocol 3, management on the forwarder socket only, the bounds, the status codes of this plan); the server side (`vaultFetch`, token backend, markers, "has a token", replacing, reconciliation, move, take-in); the proxy / own-CA rule; backups per store (Plane covered by the capsule, Telegram by sealed tables, speech in no backup); the admin command; the downgrade path ("export, start this release once in file mode, then downgrade"); the alternatives weighed (the spec's Approaches); and every item of the spec's "Limits to document" as its own bullet.
- [ ] **Step 2: update each listed document** where it names what the vault covers, the vault's sockets, `status` / `export` / `remove`, the vault notice, backups, or the sandbox's socket grants. Keep heading anchors. German documents stay German (`README.de.md`). In `docs/backups.md` state that the move voids the credential rollback of earlier runtime-update snapshots and of the sealed agent credentials in earlier host backups (both use the same backup keys).
- [ ] **Step 3: verify** — `grep -rn "SFTP passwords" docs README.md README.de.md SECURITY.md` and read each hit: it names tokens where the sentence lists what the vault holds. `npx prettier --check docs README.md README.de.md SECURITY.md`. Run the doc link test if one exists (`grep -rln "docs/" tests/unit | head`).
- [ ] **Step 4: commit** — `docs: HTTP tokens in the key vault (ADR 0011)`
- [ ] **Step 5: before the pull request** — delete the spec and this plan in one commit `chore: remove the working documents of the vault token change`; run `npm run check`; list the checked documents in the pull request description, together with the upgrade note (downgrade path, snapshot rollback) for the release notes.

---

## Self-review against the spec

| Spec section                                                           | Task                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Token records (vault)                                                  | 1                                                                        |
| Agent protocol 3                                                       | 3 (daemon), 4 (client, `VAULT_PROTOCOL`)                                 |
| Token management                                                       | 2                                                                        |
| Forwarder socket, steps 1 to 5, error header, reflection, bounds       | 2 (logic), 3 (socket)                                                    |
| `vaultFetch(ref)`                                                      | 4                                                                        |
| Token backend seam                                                     | 4                                                                        |
| The three stores, "has a token", replacing a token                     | 5, 6, 7                                                                  |
| Reconciliation at start, move at start                                 | 8 (drivers), 5 to 7 (adapters)                                           |
| Unreachable vault, `onReachability`                                    | 4, 8; per feature 5 to 7                                                 |
| Sandbox                                                                | 8 (grant test), 12 (docs)                                                |
| Status and UI                                                          | 8 (fields), 11 (notice)                                                  |
| Backups                                                                | 9                                                                        |
| Admin command                                                          | 10                                                                       |
| Documentation, Limits to document                                      | 12                                                                       |
| Constraints: protocol 2 vault, manifest, proxy / own CA, loopback HTTP | 3, 4, 8                                                                  |
| Testing: 50 MB upload, long poll, crashes, export and take-in          | 2, 6, 8, 10                                                              |
| The Linux VM run with a real service                                   | after Task 12, by the owner's workflow; results go into the pull request |

Names used across tasks: `forwarderSocketFor`, `tokenRecord`, `tokenBinding`, `sameBinding`, `validSecret`, `validRef`, `TokenFiles`, `parseTokenRecord`, `serveForwarder`, `forwarderLimits`, `VaultTokenClient`, `createVaultFetch`, `createFileTokenBackend`, `createTokenBackend`, `createVaultTokenBackend`, `ownNetworkSettings`, `tokenStore()`, `checkTokenStoreAdapter`, `startTokenVault`, `startForwarder`, `startDestination`, `forwarderRequest`, `reconcileTokens`, `moveTokensToVault`, `takeInExportedTokens`, `tokenAdapters`, `wireVaultTokens`, `status.tokenBackend`, `status.setTokenCounts`.
