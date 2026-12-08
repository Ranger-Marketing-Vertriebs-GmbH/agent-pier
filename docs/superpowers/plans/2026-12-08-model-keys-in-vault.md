# Model keys in the key vault — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In vault mode, provider API keys (provider connections and catalog-provider
accounts) live only in the key vault, and every session, Craft builder, agent and server
call reaches its model through a loopback model door that adds no key itself.

**Architecture:** A new vault record kind `model-key` (protocol 5) holds one record per
credential slot. `ModelKeyVault` moves and saves keys as `GithubTokenVault` does for
GitHub tokens, and `ModelAccess` issues per-holder access tokens through the GitHub
broker's `AccessTokens`. A new `/model/` route on the broker's listener (`model-door.js`)
checks the token and forwards through the vault's forwarder with `forwardExchange`.
Launches, agents and the endpoint test get door URLs and tokens instead of keys.

**Tech Stack:** Node.js ES modules, `node:test` with strict assertions, Express, React
(JSX), Playwright, the vault daemon (`vault/*.mjs`), nono, OpenClaw and Hermes runtimes.

**Spec:** `docs/superpowers/specs/2026-12-07-model-keys-in-vault-design.md`

**Base:** this branch is rebased onto `main` after PR #976 (`fix/github-broker-follow-ups`)
lands. Every name below refers to the post-#976 code: `startBroker` (retain, then start,
with `retryStart`), `validSecret(placement, secret, kind)`, `putAll` answering
`"held" | "refused" | "unproven"`, `takeIn(ref, secret, record)`, `door-rules.js`
(`forwardedMethods`, `holderKind`, `accessTokenOf`), `GithubBroker.close()` setting a
closed state. If a name here does not exist after the rebase, stop and report.

## Global Constraints

- Source and style files stay at most 600 lines (`npm run check:structure`); tests and catalogs are exempt; do not split a file only for the limit.
- `server/app.js` and `server/application/services.js` must not grow by a single line.
- Every UI text in German and English with matching keys and arguments, reactive exports from `web/lib/i18n/messages/`; run `npm run i18n:confirm` and commit the changed `translation-lock.json` files; server messages in `server/lib/i18n/de/` and `server/lib/i18n/en/`.
- Tests never use real logins, real keys, an installed vault, port 4380, the default tmux server or the real HOME; use temp dirs, fake keys (at least 8 characters, e.g. `sk-fake-model-key-0001`) and the vault fixtures in `tests/helpers/`.
- No host name inside `includes()` (or any substring check) in tests (CodeQL); compare parsed `URL` fields or exact strings.
- No key, access token, secret file path, prompt or body in any log line or error message.
- File mode stays byte-for-byte as today: every launch, config and environment in file mode equals the pre-change output.
- File modes unchanged: secret files and markers 0600, their folders 0700.
- Vault bounds for `model-key`: `maxRequests` 256, `idleMs` 300_000, `headersMs` 600_000, `requestMs` 3_600_000, `maxBodyBytes` 134_217_728; instance `maxConnections` 416; protocol 5; shortest key 8 characters.
- Door bounds: 64 concurrent requests per holder (429, `retry-after: 2`), 256 for the door (503), socket timeout 660_000 ms per `/model/` request, `maxListenerConnections` 1024.
- Holders: `model:session:<sessionId>`, `model:craft:<childKey>`, `model:openclaw`, `model:hermes:<agentId>`; grants `{ models: [<sorted credential names>] }`; credential names `c-<connectionId>` and `a-<accountId>`.
- Commit messages in English with a `feat:`, `fix:`, `test:`, `docs:` or `chore:` prefix and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; never push.
- Vendor API keys of managed accounts (Anthropic on Claude, OpenAI on Codex and OpenCode) and Codex `auth.json` are out of scope: never touch their code paths.

## Review Focus

Each reviewer checks these failure modes beyond the task's own tests; each is pinned by
the test named in its owning task.

1. **A plaintext key copy survives in vault mode** (session env, argv, `launch.json`,
   adapter IPC, `openclaw.json`, per-agent `models.json`, Hermes `.env`, logs). Pinned by
   `sweeps the data directory, env and CLI configs for the key` (Task 16) and
   `removes ap- providers with their keys from every agent models.json` (Task 12).
2. **A long or parallel model call is cut by something other than the vault's
   `model-key` bounds** (listener 300 s socket timeout, MCP door per-holder cap, listener
   connection cap, adapter idle). Pinned by `a 4-minute silence inside a 6-minute stream
passes the door` and `256 streams over 4 holders pass, a 65th of one holder gets 429`
   (Task 16).
3. **A holder reaches more than it should, or keeps access after its owner is gone**
   (OpenClaw grants not narrowed at a full compile, a deleted session's token kept, the
   GitHub retain dropping `model:` holders or the model retain dropping GitHub holders).
   Pinned by `the start retain keeps live holders and drops the others of both kinds`
   (Task 8) and `a full compile replaces the openclaw grants` (Task 12).
4. **Vault mode falls back to a file, or file mode changes** (spec §6.8: a down vault
   gives the door's 502 and failed saves, never a key file). Pinned by
   `file mode launches are byte-identical to the pre-change output` (Task 9),
   `a down vault fails the save and writes nothing` (Task 4) and
   `a launch with a moved key never reads a key file, vault down or broker down`
   (Task 10).
5. **Tokens or transport ids churn between compiles** (gateway restart loop). Pinned by
   `two Hermes compiles write a byte-identical .env` (Task 13) and
   `resolve keeps the transport id across compiles in vault mode` (Task 12).

---

### Task 1: Probe OpenClaw's Perplexity search against a loopback base URL

**Files:**

- Create: scratch files only, under the session scratchpad (`perplexity-probe/`).
- Modify: this plan's Task 14 line `**Probe outcome:**` (the only tracked change).

**Interfaces:**

- Consumes: the pinned OpenClaw runtime as AgentPier installs it (read the path from
  `server/features/assistants/runtimes/openclaw/runtime-manifest.js` and the runtime
  install code; install into a temp data dir with the test helpers if no installed copy
  exists; never use the owner's data dir), `@openclaw/perplexity-plugin`.
- Produces: one outcome, `loopback-accepted` or `loopback-refused`, with the evidence
  (plugin source lines and the probe's request log).

- [ ] **Step 1: Read the plugin.** In `@openclaw/perplexity-plugin/dist`, find how
      `webSearch.baseUrl` is read, how the transport is chosen (`isDirectPerplexityBaseUrl`,
      `chat_completions` vs `search_api`), and how `withTrustedWebToolsEndpoint` checks the
      target (private and loopback addresses, `dangerouslyAllowPrivateNetwork`). Note whether
      any config field of the plugin or of `tools.web` lifts the guard for one URL.
- [ ] **Step 2: Run the probe.** In a temp HOME and temp `OPENCLAW_STATE_DIR`, start a
      fake OpenAI-compatible server on `127.0.0.1:<free port>` that answers
      `POST /api/v1/chat/completions` with a fixed completion and logs the request head
      (never print the Authorization value; log only whether it equals the fake token). Run
      the plugin's search once with `webSearch = { apiKey: "ap-fake-token-0001", baseUrl:
"http://127.0.0.1:<port>/api/v1" }` through the runtime's own entry (the same call the
      gateway's web search tool makes). Kill everything you started.
- [ ] **Step 3: Decide.**
  - `loopback-accepted`: the fake saw `POST /api/v1/chat/completions` with model
    `perplexity/sonar-pro` and `Authorization: Bearer ap-fake-token-0001`.
  - `loopback-refused`: the guard refused the URL (record the error code) or the plugin
    ignored `baseUrl`.
- [ ] **Step 4: Record** the outcome in Task 14's `**Probe outcome:**` line and commit:
      `git commit -am "docs: record the Perplexity loopback probe in the model keys plan"`
      (with the trailer).

**Outcome (done, commit 3c14313a8): `loopback-refused`.** Task 14 implements the key
re-entry and the stored copy; Task 13 gives Hermes's web search the door; Task 17
documents the copy as a limit and the follow-up ticket "Perplexity through the model
door". No task grants the Perplexity connection to `model:openclaw`.

---

### Task 2: Vault record kind `model-key` (protocol 5, bounds, shortest key)

**Files:**

- Modify: `vault/forwarder.mjs` (`forwarderLimits`), `vault/agent-server.mjs`
  (`protocolVersion`), `server/features/ssh/token-backend-vault.js` (`kindProtocol`),
  `server/features/ssh/vault-token-wire.js` (`validSecret`).
- Test: `tests/unit/vault-forwarder-bounds.test.js`, `tests/unit/vault-token-wire.test.js`,
  `tests/integration/token-backend-vault.test.js`.

**Interfaces:**

- Produces:
  - `forwarderLimits.kinds["model-key"] = { maxRequests: 256, idleMs: 300_000, headersMs: 600_000, requestMs: 3_600_000, maxBodyBytes: 134_217_728 }`, `forwarderLimits.maxConnections = 416`.
  - `protocolVersion = 5` in `vault/agent-server.mjs`.
  - `kindProtocol = { github: 4, "model-key": 5 }` in `token-backend-vault.js`.
  - `export const MIN_MODEL_KEY_LENGTH = 8` and `validSecret(placement, secret, "model-key")` false for secrets shorter than 8, in `vault-token-wire.js`.
  - `export const MODEL_KEY_KIND = "model-key"` in `vault-token-wire.js` (the one constant every later task imports).

- [ ] **Step 1: Failing tests.**
  ```js
  // tests/unit/vault-forwarder-bounds.test.js
  test("model-key records have their own budget and bounds", () => {
    assert.deepEqual(forwarderLimits.kinds["model-key"], {
      maxRequests: 256,
      idleMs: 300_000,
      headersMs: 600_000,
      requestMs: 3_600_000,
      maxBodyBytes: 134_217_728,
    });
    assert.equal(forwarderLimits.maxConnections, 416);
  });
  test("a model-key record survives a 70 s gap and a 125 s head", async (t) => {
    /* startForwarder with the real limits but idleMs/headersMs scaled by the existing test seam: assert the default budget cuts and the model-key budget passes */
  });
  test("model-key forwards count against their own budget, not the default 32", async (t) => {
    /* 33 parallel model-key forwards all answer 200 */
  });
  // tests/unit/vault-token-wire.test.js
  test("a model key shorter than 8 characters is outside the limits", () => {
    const placement = { in: "header", name: "authorization", prefix: "Bearer " };
    assert.equal(validSecret(placement, "sk-1234", MODEL_KEY_KIND), false);
    assert.equal(validSecret(placement, "sk-12345", MODEL_KEY_KIND), true);
  });
  // tests/integration/token-backend-vault.test.js
  test("a protocol 4 vault leaves model keys files with update-needed", async (t) => {
    // fixture daemon answering protocol 4
    assert.equal(backend.fileReasonFor("model-key"), "update-needed");
    assert.equal(backend.fileReasonFor("github"), null);
  });
  test("a protocol 5 vault takes model keys", async (t) => {
    assert.equal(backend.fileReasonFor("model-key"), null);
  });
  ```
  Follow the existing bounds tests for the time-scaling seam; do not wait real minutes.
- [ ] **Step 2: Run, expect failures** (`undefined` kind bounds, `maxConnections` 128,
      protocol 4):
      `node --test tests/unit/vault-forwarder-bounds.test.js tests/unit/vault-token-wire.test.js tests/integration/token-backend-vault.test.js`
- [ ] **Step 3: Implement** the produced values. Update the comments beside
      `forwarderLimits` (why 416: 32 + 64 + 256 + 64 room) and beside `protocolVersion`
      (5 adds the `model-key` bounds; the reply is unchanged). If the vault daemon fixture
      pins a protocol number, add a way to start it at 4 for the test above.
- [ ] **Step 4: Run** the same command, then `node --test tests/integration/vault-forwarder-daemon.test.js tests/integration/vault-daemon.test.js`; all pass.
- [ ] **Step 5: Commit** `feat: add the model-key vault record kind with its own bounds (protocol 5)`.

---

### Task 3: Credential slots and door URLs (pure module)

**Files:**

- Create: `server/features/providers/model-key-slots.js`.
- Modify: `server/features/providers/provider-definitions.js` (add `endpoints.opencode`
  to `openrouter`, `zai`, `zai-coding-plan`).
- Test: `tests/unit/model-key-slots.test.js`.

**Interfaces:**

- Consumes: `PROVIDERS`, `providerDefinition` (`provider-definitions.js`); endpoint
  records as `validateEndpoint` returns them (`openaiBaseUrl`, `anthropicBaseUrl`,
  `authHeader`).
- Produces (all pure, no I/O):

  ```js
  /** @typedef {{ slot: "main"|"anthropic"|"openai", origin: string,
   *   placement: { in: "header", name: string, prefix: string },
   *   basePaths: string[], reachPath: string }} Slot */
  export const credentialName = (type, id) => // "connection" -> `c-${id}`, "account" -> `a-${id}`
  export function parseCredentialName(name) // -> { type, id } | null; id matches /^[A-Za-z0-9_-]{1,64}$/
  export function connectionSlots(record) // -> Slot[] (provider connection record)
  export function accountSlots(account)    // -> Slot[]: [] unless kind "managed", a catalog provider, no `internal`
  export function urlFileReason(slots)     // -> "plain-http" | null
  export function slotOrigins(slots)       // -> { [slot]: origin }, keys sorted
  export function slotForOrigin(slots, origin) // -> slot name | null
  export function doorUrl(port, name, slot, basePath = "") // -> `http://127.0.0.1:${port}/model/${name}/${slot}${basePath}`
  ```

  Pinned values:
  - Catalog slot `main`: origin `new URL(endpoints.messages).origin`; `basePaths` = the
    sorted unique pathnames of `endpoints.messages`, `endpoints.responses` and
    `endpoints.opencode` (without trailing `/`); placement
    `{ in: "header", name: "authorization", prefix: "Bearer " }`; `reachPath` =
    OpenRouter `/api/v1/models`, Z.ai and Coding Plan `/api/paas/v4/models`.
  - `endpoints.opencode`: `openrouter` `https://openrouter.ai/api/v1`, `zai`
    `https://api.z.ai/api/paas/v4`, `zai-coding-plan` `https://api.z.ai/api/coding/paas/v4`.
    Confirm each against models.dev's provider `api` field when building; if one
    differs, use models.dev's and say so in the commit message. `ZAI_ENDPOINTS` is one
    object shared by `zai` and `zai-coding-plan`: give each provider its own
    `endpoints` copy with its `opencode` URL; never mutate the shared object.
  - `slotForOrigin(slots, origin)` (also exported) → the slot name whose origin equals
    `origin`, or null (Task 11 uses it).
  - Endpoint slot `anthropic` from `anthropicBaseUrl` (reach `<path>/v1/models`), slot
    `openai` from `openaiBaseUrl` (reach `<path>/models`); `basePaths` = `[pathname]`
    (`""` for a bare origin); placement name = `authHeader.toLowerCase()` with prefix
    `""` when `authHeader` is set, else Bearer.
  - `urlFileReason`: `"plain-http"` when any slot origin starts with `http:`.

- [ ] **Step 1: Failing tests.**
  ```js
  test("an OpenRouter connection has one main slot on openrouter.ai", () => {
    const [slot] = connectionSlots({ id: "x", providerId: "openrouter" });
    assert.equal(slot.slot, "main");
    assert.equal(new URL(slot.origin).hostname, "openrouter.ai");
    assert.deepEqual(slot.basePaths, ["/api", "/api/v1"]);
    assert.deepEqual(slot.placement, {
      in: "header",
      name: "authorization",
      prefix: "Bearer ",
    });
  });
  test("an endpoint with its own header has both slots with that header", () => {
    const slots = connectionSlots({
      id: "e",
      providerId: "endpoint",
      endpoint: {
        openaiBaseUrl: "https://llm.example.test/v1",
        anthropicBaseUrl: "https://llm.example.test/anthropic",
        authHeader: "X-Api-Key",
      },
    });
    assert.deepEqual(
      slots.map((s) => s.slot),
      ["anthropic", "openai"],
    );
    assert.deepEqual(slots[1].placement, { in: "header", name: "x-api-key", prefix: "" });
    assert.deepEqual(slots[0].basePaths, ["/anthropic"]);
  });
  test("an http endpoint, loopback included, is plain-http", () => {
    assert.equal(
      urlFileReason(connectionSlots(/* openaiBaseUrl http://127.0.0.1:11434/v1 */)),
      "plain-http",
    );
  });
  test("vendor-key and connection-backed accounts have no slots", () => {
    assert.deepEqual(accountSlots({ kind: "managed", tool: "claude" }), []);
    assert.deepEqual(
      accountSlots({
        kind: "managed",
        tool: "codex",
        provider: { id: "openrouter" },
        internal: { connectionId: "c1" },
      }),
      [],
    );
    assert.equal(
      accountSlots({ kind: "managed", tool: "codex", provider: { id: "zai" } }).length,
      1,
    );
  });
  test("credential names round-trip and refuse other shapes", () => {
    assert.deepEqual(parseCredentialName(credentialName("connection", "abc")), {
      type: "connection",
      id: "abc",
    });
    assert.equal(parseCredentialName("x-abc"), null);
    assert.equal(parseCredentialName("c-a/b"), null);
  });
  test("doorUrl", () =>
    assert.equal(
      doorUrl(4999, "c-x", "main", "/api/v1"),
      "http://127.0.0.1:4999/model/c-x/main/api/v1",
    ));
  ```
- [ ] **Step 2: Run, expect "Cannot find module"**: `node --test tests/unit/model-key-slots.test.js`
- [ ] **Step 3: Implement** the module and the `endpoints.opencode` entries. Nothing
      reads `endpoints.opencode` yet (Task 9 does).
- [ ] **Step 4: Run** the test and `node --test tests/unit/provider-definitions.test.js` (or
      whichever existing test covers `PROVIDERS`; find it with `grep -l PROVIDERS tests/unit`).
- [ ] **Step 5: Commit** `feat: describe provider key slots and model door URLs`.

---

### Task 4: `ModelKeyVault` for provider connections

**Files:**

- Create: `server/features/providers/model-key-vault.js`.
- Modify: `server/features/providers/provider-connections.js`,
  `server/http/routes/provider-connections.js`.
- Test: `tests/integration/model-key-vault.test.js`,
  `tests/integration/model-key-backups.test.js` (create),
  `tests/integration/provider-connections.test.js` (extend; find the existing file with
  `grep -l ProviderConnections tests/integration tests/unit`).

**Interfaces:**

- Consumes: `connectionSlots`, `urlFileReason`, `slotOrigins`, `credentialName` (Task 3);
  `MODEL_KEY_KIND` (Task 2); the token backend (`backend.put/list/remove/probe/holds/access/fileReasonFor/mode`, `ssh/token-backend.js`); `sameBinding` (`vault-token-wire.js`).
- Produces:

  ```js
  // provider-connections.js
  hasKey(secret) // exported helper: !!secret?.apiKey || !!secret?.vaultRefs
  ProviderConnections#input(input, id = null) // -> { key, providerId, endpoint } validated, no write
  ProviderConnections#create(input, { vaultRefs = null, fileReason = null } = {})
  ProviderConnections#update(id, input, { vaultRefs = null, fileReason = null } = {})
  ProviderConnections#view // optional hook: (publicRecord) => publicRecord; public() applies it; Task 8 sets it
  ProviderConnections#modelAccess = null // plain property; Task 8 sets it to the ModelAccess (vault mode with a broker);
                                         // AccountStore and AssistantModels read it through their providerConnections/connections
  // writes: vaultRefs -> { vaultRefs }; fileReason -> { apiKey, fileReason }; else { apiKey } as today

  // model-key-vault.js
  export class ModelKeyVault {
    constructor({ connections, accounts = null, tokens = null, originFor = (o) => o, log = console, moveTimeoutMs = 3000, fetchSeam = null })
    get vaultMode()        // tokens?.mode === "vault"
    get takesKeys()        // vaultMode && !tokens.fileReasonFor(MODEL_KEY_KIND)
    async createConnection(input)        // -> public record
    async updateConnection(id, input)    // -> public record
    async removeConnection(id)
    async moveAll()        // -> { moved, left }; never throws (Task 8 refreshes agents when moved > 0)
    tokenStore()           // adapter, see below
    refs(name)             // -> { [slot]: ref } | null
    access(name, slot)     // -> { ref, origin, basePaths, fetchImpl } | null (vault mode, marker present)
    target(name, slot)     // -> { ref, basePaths } | "missing" | null  (door lookup; "missing": marker names a ref the vault does not hold)
    view(publicRecord, type) // type "connection" | "account" -> { ...publicRecord, keyStorage, keyFileReason }
  }
  ```

  Adapter (`tokenStore()`): `{ kind: MODEL_KEY_KIND, markers(), markerGroups(), plaintext(), settle() {}, takeIn(ref, secret, record) }`, no `commit`. `markers()` throws when a store file cannot be read. `plaintext()` returns one `{ id: name, origin, placement, secret }` per credential with a plaintext key and no `plain-http` reason (first slot). `takeIn` writes `{ apiKey: secret }` for the credential whose marker names `ref`, and answers true for every other ref of that marker with the same secret for the rest of the adapter's life (as `GithubTokenVault.tokenStore`).
  `view(record, "account")` returns `keyStorage: null, keyFileReason: null` in this task (Task 5 fills it), so Task 8 can set the accounts hook whether or not Task 5 lands.
  `view`: `keyStorage` = `null` outside vault mode or without a key; `"missing"` when any marker ref has `tokens.holds(ref) === false`; `"vault"` with `vaultRefs`; else `"file"` with `keyFileReason` = the stored `fileReason` ?? `urlFileReason(slots)` ?? `tokens.fileReasonFor(MODEL_KEY_KIND)` ?? `null`.
  Save algorithm (`withRecords(slots, key, write)`, private): `urlFileReason` → write `{ apiKey, fileReason: "plain-http" }` without puts; else put one record per slot with `{ kind, origin: originFor(origin), placement }`; any `null` put → `"refused"` → `fileReason "outside-limits"` unless the kind has a backend reason; list-prove (`"held"`/`"unproven"`, as `GithubTokenVault.putAll`); reach check per slot (`GET reachPath`, 3 s, any status = reachable, vault error `tls` → `host-tls`, `unreachable` or timeout → `host-unreachable`); then `write({ vaultRefs })` or `write({ fileReason })`; records no marker names are removed; the old refs go after the new marker is written.
  Error: a vault that does not answer throws `SSH_VAULT_UNREACHABLE` from the save (its own status 503, as every vault-backed save answers today; the door's 502 of spec §6.8 is for model requests); nothing is written.

- [ ] **Step 1: Failing tests** (integration, real daemon fixture via `startTokenVault`, fake https destination via `startDestination` and `originFor`):
  ```js
  test("a new OpenRouter connection in vault mode stores only a marker", async (t) => {
    const saved = await vault.createConnection({
      providerId: "openrouter",
      name: "OR",
      apiKey: KEY,
    });
    const file = JSON.parse(fs.readFileSync(secretPath(saved.id), "utf8"));
    assert.deepEqual(Object.keys(file), ["vaultRefs"]);
    assert.deepEqual(Object.keys(file.vaultRefs), ["main"]);
    assert.equal(saved.keyStorage, "vault");
    assert.equal(saved.hasSecret, true);
    assert.equal(fs.statSync(secretPath(saved.id)).mode & 0o777, 0o600);
  });
  test("an http endpoint stays a file with plain-http and no record", async (t) => {
    /* list() is empty; keyStorage "file"; keyFileReason "plain-http" */
  });
  test("a 7-character key stays a file with outside-limits", async (t) => {});
  test("an unreachable host keeps the key a file with host-unreachable", async (t) => {});
  test("rotating a key replaces the records and removes the old ones", async (t) => {});
  test("an origin change without a key is refused for a marker as for a plaintext key", async (t) => {
    await assert.rejects(
      vault.updateConnection(id, {
        endpoint: { ...ep, openaiBaseUrl: "https://other.example.test/v1" },
      }),
      { status: 409 },
    );
  });
  test("moveAll moves plaintext keys, up to 4 at once, and leaves plain-http", async (t) => {
    assert.deepEqual(await vault.moveAll(), { moved: 2, left: 0 });
  });
  test("a down vault fails the save and writes nothing", async (t) => {
    await assert.rejects(
      vault.createConnection({ providerId: "openrouter", name: "x", apiKey: KEY }),
      { code: "SSH_VAULT_UNREACHABLE" },
    );
    assert.equal(connections.list().length, 0);
  });
  test("takeIn writes the key back and accepts the sibling slot", async (t) => {});
  test("a ref the vault does not hold shows missing", async (t) => {});
  test("file mode saves exactly as before", async (t) => {
    /* createConnection with a file backend writes { apiKey }; the record has keyStorage null */
  });
  // tests/integration/model-key-backups.test.js (snapshot helpers of the existing backup tests)
  test("a snapshot with credentials carries the connection marker and restore puts it back", async (t) => {
    /* restored provider-connection-secrets/<id>.json deep-equals { vaultRefs: { main: ref } } */
  });
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/integration/model-key-vault.test.js tests/integration/model-key-backups.test.js`
- [ ] **Step 3: Implement.** Mirror `GithubTokenVault` (`withRecords`, `putAll`, `check`,
      `dropUnnamed`, `drop`, `moveAll` with `MOVE_CONCURRENCY` 4). `ProviderConnections.update`'s
      re-entry check becomes: `hasKey(secret) && !key && !input.removeApiKey &&` the
      `slotOrigins` of old and new records differ. `public()` uses `hasKey`. The
      `provider-connections` routes call `services.modelKeys?.createConnection(body) ??
providerConnections.create(body)` (resolved per request; same for update inside
      `change(...)` and remove). Log lines: `"<n> provider keys stay plaintext (<reason>)."`
      without names, ids or keys.
- [ ] **Step 4: Run** `node --test tests/integration/model-key-vault.test.js` and the
      extended provider-connections tests.
- [ ] **Step 5: Commit** `feat: keep provider connection keys in the key vault`.

---

### Task 5: Catalog-provider account keys in `ModelKeyVault`

Separate so the owner can drop it (estimate: about 150 lines of source and 200 of
tests). If dropped, Tasks 9, 10 and 16 skip their `a-` and catalog-account cases.

**Files:**

- Modify: `server/features/providers/model-key-vault.js`,
  `server/features/accounts/account-store.js`, `server/http/routes/accounts.js`.
- Test: `tests/integration/model-key-vault-accounts.test.js`.

**Interfaces:**

- Consumes: `accountSlots` (Task 3); `ModelKeyVault` internals (Task 4).
- Produces:

  ```js
  AccountStore#create(input, { vaultRefs = null, fileReason = null } = {})
  AccountStore#update(id, input, { vaultRefs = null, fileReason = null } = {})
  AccountStore#view // optional hook (publicAccount) => publicAccount, applied by list()/get()
  ModelKeyVault#createAccount(input)       // vault path only when accountSlots(...) is non-empty, else accounts.create(input)
  ModelKeyVault#updateAccount(id, input)
  ModelKeyVault#removeAccount(id)
  ```

  `markers()`, `markerGroups()`, `plaintext()`, `takeIn` and `moveAll` also span accounts
  with `accountSlots(account).length > 0`; `view(account, "account")` gives
  `keyStorage: null` for every account without slots (vendor keys, local accounts,
  connection-backed accounts).
  `AccountStore.secret(account)` returns the marker as read; `hasSecret` in
  `accounts.json` stays true for a marker. A provider switch on an account with a marker
  needs the key again (as `providerSwitchKeyRequired` does for a plaintext key).

- [ ] **Step 1: Failing tests.**
  ```js
  test("a Codex account with an OpenRouter key keeps only a marker in its profile", async (t) => {
    const a = await vault.createAccount({
      name: "c",
      tool: "codex",
      apiKey: KEY,
      provider: { id: "openrouter", modelId: "m" },
    });
    assert.deepEqual(Object.keys(readSecret(a.id)), ["vaultRefs"]);
    assert.equal(a.keyStorage, "vault");
  });
  test("a Claude account with an Anthropic key is untouched and has no storage line", async (t) => {
    const a = await vault.createAccount({
      name: "k",
      tool: "claude",
      apiKey: "sk-ant-fake-0001",
    });
    assert.deepEqual(readSecret(a.id), { apiKey: "sk-ant-fake-0001" });
    assert.equal(a.keyStorage, null);
  });
  test("moveAll moves catalog-provider account keys and skips vendor keys", async (t) => {});
  test("the vault notice counts no vendor-key account", async (t) => {});
  test("a snapshot with credentials carries the account marker and restore puts it back", async (t) => {
    /* profiles/<id>/secret.json travels sealed via profile-capture.js; restored file deep-equals { vaultRefs: { main: ref } } */
  });
  test("environment() of a moved account carries no key and no token", async (t) => {
    const env = accounts.environment(id);
    assert.equal(env.OPENROUTER_API_KEY ?? "", "");
  });
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/integration/model-key-vault-accounts.test.js`
- [ ] **Step 3: Implement.** The accounts route calls `services.modelKeys?.createAccount(body) ?? accounts.create(body)` (same for update and remove). Keep `account-store.js` under 600 lines.
- [ ] **Step 4: Run** the test and `node --test tests/integration/accounts*.test.js tests/unit/account*.test.js`.
- [ ] **Step 5: Commit** `feat: keep catalog-provider account keys in the key vault`.

---

### Task 6: The model door

**Files:**

- Create: `server/features/github-broker/model-door.js`.
- Modify: `server/features/github-broker/github-broker.js`,
  `server/features/github-broker/mcp-door.js` (`mcpDoorLimits.maxListenerConnections`,
  export `dotSegment`).
- Test: `tests/unit/model-door.test.js`, `tests/integration/model-door-broker.test.js`.

**Interfaces:**

- Consumes: `forwardExchange`, `relayResponse`, `hasBody` (`vault-exchange.js`);
  `accessTokenOf`, `forwardedMethods`, `holderKind` (`door-rules.js`); `dotSegment`
  (`mcp-door.js`); `parseCredentialName` (Task 3).
- Produces:

  ```js
  export const modelDoorLimits = Object.freeze({ maxPerHolder: 64, maxRequests: 256, socketTimeoutMs: 660_000 });
  export function parseModelTarget(url) // -> { name, slot, rest } | null; rest starts with "/" or "?" or is ""
  export function modelDoorError(status, type, message) // -> { status, body: '{"type":"error","error":{...}}' }
  export function createModelDoor({ routes, forwarderSocket, log, limits = modelDoorLimits })
  // routes: { resolve(token) -> { holder, grants } | null, target(name, slot) -> { ref, basePaths } | "missing" | null }
  // returns (req, res) => void
  GithubBroker#useModelDoor(handler) // listener sends /model/ requests to handler; 404 model error body while none is set
  ```

  Pinned behaviour:
  - Prefix regex `^/model/(c|a)-[A-Za-z0-9_-]{1,64}/(main|anthropic|openai)(/|\?|$)`.
  - `rest`'s path must equal a base path or start with `basePath + "/"`; refuse `.`,
    `..`, `%2e`, `%2f` (any case), `//`, `\`, `#` → 404.
  - Token from `accessTokenOf(authorization)` or the `x-api-key` header; the carrying
    header is deleted before `forwardExchange`.
  - `Origin` or `Sec-Fetch-Site` present → 403 `permission_error`.
  - Method not in `forwardedMethods` → 404 `not_found_error`.
  - Status table exactly as spec §6.3, `content-type: application/json`.
  - `req.socket.setTimeout(660_000)` for every `/model/` request.
  - Check order: browser headers → method → prefix and path → token (401) → grant (403)
    → **holder cap (429) before door cap (503)** → record lookup (502 missing) →
    forward. A holder at 64 gets 429 even while the door holds 256.
  - One `log.warn` per refusal or failure: `Model door: <holderKind> <connection|account> <upstream host> <code>.`; nothing on success.
  - `issueToken` accepts `^(mcp|server|model):`.
  - `mcpDoorLimits.maxListenerConnections` = 1024.

- [ ] **Step 1: Failing tests.**
  ```js
  // unit
  test("parseModelTarget", () => {
    assert.deepEqual(parseModelTarget("/model/c-abc/main/api/v1/chat/completions?x=1"), {
      name: "c-abc",
      slot: "main",
      rest: "/api/v1/chat/completions?x=1",
    });
    assert.equal(parseModelTarget("/model/x-abc/main/"), null);
    assert.equal(parseModelTarget("/model/c-abc/other/"), null);
  });
  for (const bad of [
    "/model/c-a/main/api/v1/../x",
    "/model/c-a/main/api/v1/%2E%2E/x",
    "/model/c-a/main/api/v1/a%2Fb",
    "/model/c-a/main/api/v1//x",
    "/model/c-a/main/api/v1/a\\b",
    "/model/c-a/main/other/v1",
  ])
    test(`refuses ${bad} with 404`, async () => {
      /* door with a fake routes and a stub forwarder */
    });
  test("401 for a missing token, with the one error body", async () => {
    assert.deepEqual(JSON.parse(body), {
      type: "error",
      error: {
        type: "authentication_error",
        message: "AgentPier model access: invalid access token.",
      },
    });
  });
  test("403 for a credential not granted, and for a browser Origin", async () => {});
  test("x-api-key carries the token and is not forwarded", async () => {});
  test("a 65th request of one holder gets 429 with retry-after 2", async () => {});
  test("a 257th request gets 503 overloaded_error", async () => {});
  test("a missing record answers 502 with the re-enter text", async () => {});
  test("vault errors map: busy 503, timeout 504, too-large 413, tls 502", async () => {});
  test("an unreachable vault socket answers 502 'The key vault is not reachable.'", async () => {});
  test("with 256 open, a holder's 65th gets 429, another holder's request 503", async () => {});
  test("no log line carries the token, the path or the query", async () => {});
  // integration: real broker listener, stub forwarder socket
  test("the broker sends /model/ to the model door and everything else to the MCP door", async (t) => {});
  test("the listener keeps a /model/ socket past the MCP door's 300 s idle", async (t) => {
    /* assert socket.timeout === 660_000 on the server side */
  });
  test("issueToken takes model: holders", () => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/model-door.test.js tests/integration/model-door-broker.test.js`
- [ ] **Step 3: Implement.** In `#listen`, wrap the request handler:
      `(req, res) => req.url?.startsWith("/model/") ? this.#modelDoor(req, res) : this.#mcpDoor(req, res)`.
      Keep `github-broker.js` under 600 lines.
- [ ] **Step 4: Run** the two tests plus `node --test tests/integration/github-broker-*.test.js tests/unit/mcp-door*.test.js`.
- [ ] **Step 5: Commit** `feat: add the model door to the GitHub broker`.

---

### Task 7: `ModelAccess` — holders, tokens, grants

**Files:**

- Create: `server/features/providers/model-access.js`.
- Test: `tests/unit/model-access.test.js`.

**Interfaces:**

- Consumes: `GithubBroker` (`issueToken`, `token`, `revoke`, `port`, `useModelDoor`),
  `ModelKeyVault` (`refs`, `target`, `vaultMode`), `createModelDoor` (Task 6),
  `credentialName`, `doorUrl` (Task 3); `accessTokens` (`AccessTokens`) and
  `forwarderSocket`, passed in by Task 8.
- Produces:

  ```js
  export const OPENCLAW_HOLDER = "model:openclaw";
  export const sessionHolder = (id) => `model:session:${id}`;
  export const craftHolder = (key) => `model:craft:${key}`;
  export const hermesHolder = (agentId) => `model:hermes:${agentId}`;
  export function keepModelHolders({ sessionIds, hermesAgentIds }) // -> (holder) => boolean
  //   non-model holders: true; model:openclaw: true; model:craft:*: false;
  //   model:session:<id>: sessionIds.has(id); model:hermes:<id>: hermesAgentIds === null || hermesAgentIds.has(id)
  export class ModelAccess {
    constructor({ broker, keys, accessTokens, forwarderSocket, log = console })
    get available()                       // broker listening (port set)
    nameFor(account)                      // -> "c-<connId>" | "a-<id>" | null (null: no marker, file mode, or vendor key)
    connectionName(connectionId)          // -> "c-<id>" | null (null when the connection's key is not a marker)
    launchDoor(account, holder)           // -> null | { port, token, name }; issues holder with grants { models: [name] }
    allow(holder, name)                   // -> token; adds name to the holder's sorted grants
    grantExactly(holder, names)           // -> token; grants { models: sorted unique names }
    agentProvider(connectionId, holder)   // -> null | { token, url: (slot, basePath) => string }; calls allow()
    async revoke(holder)
  }
  // problem: launchDoor/agentProvider throw problem(serverMessages.providers.modelAccessUnavailable, 503)
  // when the credential is a marker but !available.
  ```

  Constructor arguments come from Task 8: `broker`, `accessTokens` and `forwarderSocket`
  are the values `createBroker` in `github-vault-wiring.js` already builds (Task 8 makes
  `wireGithubVault` return them); `keys` is the `ModelKeyVault`. Tokens are issued through
  `broker.issueToken` and current grants read with
  `accessTokens.resolve(accessTokens.token(holder))?.grants`.
  The constructor builds the door's `routes` (`resolve` = `accessTokens.resolve`,
  `target` = `keys.target`) and calls
  `broker.useModelDoor(createModelDoor({ routes, forwarderSocket, log }))`.
  `nameFor(account)`: an account with `internal.connectionId` → `connectionName(that id)`;
  an own catalog-provider key with a marker → `"a-<id>"`; everything else → null.
  New server message `providers.modelAccessUnavailable`: en "AgentPier's model access is
  not available; restart AgentPier.", de "Der Modellzugang von AgentPier ist nicht
  verfügbar; starte AgentPier neu."

- [ ] **Step 1: Failing tests.**
  ```js
  test("launchDoor issues a session holder granted only its credential", () => {
    const door = access.launchDoor(orAccount, sessionHolder("s1"));
    assert.deepEqual(tokens.resolve(door.token), {
      holder: "model:session:s1",
      grants: { models: ["c-or1"] },
    });
  });
  test("launchDoor answers null for a file key and in file mode", () => {});
  test("launchDoor throws modelAccessUnavailable when the broker does not listen", () => {
    assert.throws(() => access.launchDoor(orAccount, sessionHolder("s1")), {
      status: 503,
    });
  });
  test("allow keeps the token and sorts the grants; equal grants write nothing", () => {});
  test("keepModelHolders keeps live holders of both kinds and drops the rest", () => {
    const keep = keepModelHolders({
      sessionIds: new Set(["s1"]),
      hermesAgentIds: new Set(["h1"]),
    });
    assert.deepEqual(
      [
        "session:s9",
        "mcp:x:read",
        "model:openclaw",
        "model:session:s1",
        "model:session:s2",
        "model:craft:k",
        "model:hermes:h1",
        "model:hermes:h2",
      ].filter(keep),
      [
        "session:s9",
        "mcp:x:read",
        "model:openclaw",
        "model:session:s1",
        "model:hermes:h1",
      ],
    );
  });
  test("an unreadable agent store keeps every hermes holder", () => {
    assert.equal(
      keepModelHolders({ sessionIds: new Set(), hermesAgentIds: null })(
        "model:hermes:h2",
      ),
      true,
    );
  });
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/model-access.test.js`
- [ ] **Step 3: Implement** plus the server message in `server/lib/i18n/de/providers.js`
      and `server/lib/i18n/en/providers.js` (find the catalogs holding `providers.*`); run
      `npm run i18n:confirm -- providers` and commit the lock file.
- [ ] **Step 4: Run** the test and `node --test tests/unit/translation-lock*.test.js tests/unit/i18n*.test.js`.
- [ ] **Step 5: Commit** `feat: issue model door access tokens per holder`.

---

### Task 8: Start wiring — move, retain, adapter, live signal

**Files:**

- Create: `server/application/model-vault-wiring.js`.
- Modify: `server/application/vault-token-wiring.js`,
  `server/application/github-vault-wiring.js` (also return `broker`, `accessTokens` and `forwarderSocket`).
- Test: `tests/integration/model-vault-wiring.test.js`,
  `tests/integration/vault-token-wiring.test.js` (extend).

**Interfaces:**

- Consumes: `ModelKeyVault` (Tasks 4–5), `ModelAccess`, `keepModelHolders` (Task 7),
  `wireGithubVault` (now `{ adapter, move, routes, broker, accessTokens, forwarderSocket }`; `createBroker` already builds the last two).
- Produces:

  ```js
  // model-vault-wiring.js
  export async function wireModelVault(services, {
    log = console, broker = null, accessTokens = null, forwarderSocket = null, originFor, moveTimeoutMs,
  } = {})
  // -> { adapter, move, retain } | null (null without services.providerConnections or a token backend)
  // wireVaultTokens calls it right after wireGithubVault with
  //   { log, broker: github?.broker ?? null, accessTokens: github?.accessTokens ?? null,
  //     forwarderSocket: github?.forwarderSocket ?? null, originFor }
  // This function is the ONE owner of every setter:
  //   services.modelKeys = keys                         (ModelKeyVault, also in file mode)
  //   services.modelAccess = access                     (ModelAccess; only in vault mode with a broker, else undefined)
  //   services.providerConnections.modelAccess = access (same value; AccountStore reads it as
  //       this.providerConnections.modelAccess (Task 10), AssistantModels as this.connections.modelAccess (Task 12))
  //   services.providerConnections.view = (r) => keys.view(r, "connection")
  //   services.accounts.view = (r) => keys.view(r, "account")
  //   services.endpointTester.modelKeys = keys          (when services.endpointTester exists; read by Task 11)
  //   services.webSearchSettings / Hermes need no setter: they reach ModelAccess through
  //       providerConnections.modelAccess (Tasks 13, 14)
  // retain(): await broker.retain(keepModelHolders({ sessionIds, hermesAgentIds })); no-op without broker
  // move(): result = await keys.moveAll(); deletes every <dataDir>/sessions/*.launch.json;
  //         when result.moved > 0, refreshes agents (below); resolves result
  ```

  Pinned order inside `wireVaultTokens`' `run()` in vault mode:
  1. `await model?.retain()` (sessions from `await services.sessions.list()`, Hermes ids
     from `services.assistants?.store?.listAssistants()` filtered by runtime `hermes`,
     `null` when that throws or the feature is off);
  2. `moveTokensToVault` (generic kinds);
  3. `await github?.move()` (starts the broker);
  4. `await model?.move()`;
  5. `reconcileTokens` with adapters including `model.adapter`.
     File mode: `takeInExportedTokens` with `model.adapter` in the list.
     `backend.onChange` additionally calls `services.live?.invalidate("state")`.
     Agent refresh, only when `moved > 0` (no connection ids needed): OpenClaw, when its
     gateway runs (`hostOf(runtime).status().availability !== "disabled"`), through
     `services.assistantProviderSynchronization.pending.request("connection")` — the
     deferred restart a saved connection change uses today (`pending-restart.js`); it
     restarts once nothing is busy and the start runs `prepare()`; a stopped gateway needs
     nothing (its next start runs `prepare()`). Hermes through
     `applyOwnProcessAgents(services.assistants)` (`web-tools-changes.js`). When the
     agent feature has not started yet, run the refresh once on
     `services.assistantFeature.events` `"started"`, as `wireGithubVault` does. Never
     throws; a failure logs one line without ids.

- [ ] **Step 1: Failing tests.**
  ```js
  test("vault mode moves model keys after GitHub and before the reconciliation", async (t) => {
    assert.deepEqual(calls, [
      "model.retain",
      "generic.move",
      "github.move",
      "model.move",
      "reconcile",
    ]);
  });
  test("the start retain keeps live holders and drops the others of both kinds", async (t) => {
    // access.json seeded with session:s1 (folder exists), session:gone, model:session:s1 (session exists),
    // model:session:gone, model:craft:k, model:openclaw, model:hermes:h1, mcp:c:read
    assert.deepEqual(holders().sort(), [
      "mcp:c:read",
      "model:hermes:h1",
      "model:openclaw",
      "model:session:s1",
      "session:s1",
    ]);
  });
  test("leftover launch.json files are deleted in vault mode only", async (t) => {});
  test("a vault change signals the state topic", async (t) => {
    await backend.onChange();
    assert.ok(live.invalidated.includes("state"));
  });
  test("file mode takes exported model keys back in", async (t) => {});
  test("wiring sets modelKeys, modelAccess, providerConnections.modelAccess and both view hooks", async (t) => {
    assert.equal(services.providerConnections.modelAccess, services.modelAccess);
  });
  test("a move with moved > 0 requests one deferred gateway restart; moved 0 requests none", async (t) => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/integration/model-vault-wiring.test.js tests/integration/vault-token-wiring.test.js`
- [ ] **Step 3: Implement.** `vault-token-wiring.js` gains only the calls above (it stays
      far under 600 lines); everything else lives in `model-vault-wiring.js`.
- [ ] **Step 4: Run** the two tests plus `node --test tests/integration/github-vault-*.test.js tests/integration/vault-*.test.js`.
- [ ] **Step 5: Commit** `feat: move provider keys into the key vault at start`.

---

### Task 9: Launch inputs through the door (all three CLIs, adapter routes); Codex 0.174.0

**Files:**

- Create: `server/features/providers/vault-launch.js`.
- Modify: `server/features/providers/provider-launch.js`,
  `server/features/clis/opencode/provider.js` (catalog `baseURL` when the description
  has `door`), `server/features/clis/codex/definition.js` (`minVersion`),
  `docs/cli-updates.md` (Codex row and the verified-in sentence).
- Test: `tests/unit/vault-launch.test.js`, `tests/unit/provider-launch-door.test.js`.

**Interfaces:**

- Consumes: `doorUrl`, `connectionSlots`, `accountSlots` (Task 3); `withLoopbackNoProxy`
  (`adapter-launch.js`).
- Produces:

  ```js
  // vault-launch.js
  export function vaultLaunchInputs({ description, endpoint, secret }, door)
  // door: { port, token, name }. Returns { description, endpoint, secret }:
  //  description.endpoints.{messages,responses,chatCompletions,opencode}: each set URL
  //    -> doorUrl(port, name, slot, new URL(url).pathname without trailing "/");
  //    slot = "main" for catalog, "anthropic" for messages and "openai" for the others on an endpoint
  //  description.auth.header = null; description.door = { port }
  //  endpoint (endpoint kind only): openaiBaseUrl/anthropicBaseUrl swapped the same way, authHeader null
  //  secret = { apiKey: door.token }
  //  `description` may also be a launchTarget() value (no selection/model; Task 10's
  //  accountEnvironment passes one): only `kind`, `endpoints` and `auth` are read and
  //  every other field is copied unchanged; `endpoint` may be null/undefined (catalog)
  // prepareProviderLaunch(account, secret, launch, { ..., door = null })
  //  with door: applies vaultLaunchInputs right after launchDescription(), then
  //  withLoopbackNoProxy(env) and launch.openPorts = [...new Set([...(launch.openPorts ?? []), door.port])]
  ```

  OpenCode catalog: `provider.<id>.options.baseURL = description.endpoints.opencode` only
  when `description.door` is set.
  Codex `minVersion` → `"0.174.0"`; `docs/cli-updates.md`: Codex row `0.174.0`, add "model
  door launches (catalog and endpoint providers through the key vault)" to its
  verified list, and the `codex update` sentence names 0.174.0. Remove nothing else (no
  older layout handling exists for this).

- [ ] **Step 1: Failing tests.**
  ```js
  test("Claude on OpenRouter gets the door URL and the token, no key", () => {
    const launch = prepareProviderLaunch(claudeOr, { apiKey: KEY }, base, {
      ...opts,
      door: { port: 4999, token: TOKEN, name: "c-or1" },
    });
    assert.equal(
      launch.env.ANTHROPIC_BASE_URL,
      "http://127.0.0.1:4999/model/c-or1/main/api",
    );
    assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, TOKEN);
    assert.ok(!JSON.stringify(launch).includes(KEY));
    assert.deepEqual(launch.openPorts, [4999]);
  });
  test("Codex on Z.ai: base_url through the door, ZAI_API_KEY is the token", () => {});
  test("Codex endpoint with own header: no env_http_headers, env_key carries the token", () => {});
  test("OpenCode catalog gets options.baseURL through the door; file mode has none", () => {});
  test("OpenCode endpoint with own header: no custom header branch", () => {});
  test("Claude endpoint with own header: no ANTHROPIC_CUSTOM_HEADERS", () => {});
  test("an adapter route's upstream is the door with the token and no auth header", () => {
    assert.equal(
      launch.adapter.upstream.baseUrl,
      "http://127.0.0.1:4999/model/c-ep/openai/v1",
    );
    assert.equal(launch.adapter.upstream.apiKey, TOKEN);
    assert.equal(launch.adapter.upstream.authHeader, null);
  });
  test("file mode launches are byte-identical to the pre-change output", () => {
    // golden JSON per CLI × {openrouter, zai, endpoint, endpoint+header, adapter}, captured
    // from main before this task (commit the fixtures in tests/fixtures/provider-launch-golden/)
  });
  test("codex minVersion is 0.174.0", () =>
    assert.equal(codexDefinition.minVersion, "0.174.0"));
  ```
  Before writing the tests above, capture the golden fixtures by running the
  unchanged `prepareProviderLaunch` over the cases and writing JSON with fake keys.
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/vault-launch.test.js tests/unit/provider-launch-door.test.js`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests plus `node --test tests/unit/*provider*.test.js tests/unit/cli-*.test.js tests/unit/endpoint-launch*.test.js` and the CLI contract tests for Codex (`grep -l minVersion tests` to find them).
- [ ] **Step 5: Commit** `feat: launch provider sessions through the model door` (body names the Codex minimum raise and `docs/cli-updates.md`).

---

### Task 10: Session, reload, Craft builder and deletion wiring

**Files:**

- Modify: `server/features/accounts/account-store.js` (`command`, `accountEnvironment`),
  `server/application/session-lifecycle.js`, `server/application/session-reload-lifecycle.js`,
  `server/application/session-deletion.js`, `server/features/craft/rebuild-children.js`.
- Test: `tests/integration/model-session-holders.test.js`.

**Interfaces:**

- Consumes: `ModelAccess` (`launchDoor`, `revoke`), `sessionHolder`, `craftHolder`
  (Task 7); `providerConnections.modelAccess` and `services.modelAccess` (set by Task 8); `prepareProviderLaunch(..., { door })` (Task 9);
  `vaultLaunchInputs` (Task 9).
- Produces:

  ```js
  AccountStore#command(id, executables, login, launchMode, { modelId, cliVersion, ownSshAgent, modelHolder = null })
  //  provider accounts: door = modelHolder ? this.modelAccess?.launchDoor(account, modelHolder) ?? null : null
  //  passed to prepareProviderLaunch(..., { door })
  AccountStore#environment(id, { ownSshAgent, door = null })
  AccountStore#accountEnvironment(account, { ownSshAgent, door = null }) // door applies vaultLaunchInputs to launchTarget()
  get AccountStore#modelAccess() // add this getter: this.providerConnections?.modelAccess ?? null
                                 // (Task 8 sets providerConnections.modelAccess; nothing sets it on AccountStore)
  ```
  - A provider account whose key is a marker but gets no `door` (no `modelHolder`, or
    `modelAccess` null) fails with `problem(serverMessages.providers.modelAccessUnavailable, 503)`
    before `prepareProviderLaunch`; it never reads or sends a file key. The only
    `command` callers are the two lifecycles below.
  - `session-lifecycle.js`: move `const id = trusted.id || randomUUID()` above
    `accounts.command(...)` and pass `modelHolder: sessionHolder(id)` for non-login
    launches; on a launch failure before the session record exists, `await
services.modelAccess?.revoke(sessionHolder(id))`.
  - `session-reload-lifecycle.js`: pass `modelHolder: sessionHolder(session.id)`.
  - `session-deletion.js`: `await services.modelAccess?.revoke(sessionHolder(id))` next
    to `services.github.discard(id)`.
  - `rebuild-children.js` `spawn`: `door = this.accounts.modelAccess?.launchDoor(account, craftHolder(key)) ?? null`
    (account from `this.accounts.get(accountId)`), `env = { ...this.accounts.environment(accountId, { ownSshAgent, door }), ... }`;
    revoke `craftHolder(key)` in the `onExit` handler and in `close`.

- [ ] **Step 1: Failing tests.**
  ```js
  test("a session launch carries a model:session token for its own id", async (t) => {});
  test("a reload reuses the session's token", async (t) => {});
  test("deleting a session revokes its model holder", async (t) => {});
  test("a Craft child gets a model:craft token and loses it at exit", async (t) => {});
  test("a launch with a moved key never reads a key file, vault down or broker down", async (t) => {
    // marker present, vault daemon stopped: the launch succeeds with door URL + token,
    //   and a model request through it answers 502 "The key vault is not reachable." (spec §6.8);
    // marker present, broker not listening: the launch rejects with status 503 modelAccessUnavailable;
    // in both cases no env, argv or launch.json value equals the key
    // (the save side of a down vault is Task 4's "a down vault fails the save and writes nothing")
  });
  test("other environment() callers get no key and no token", () => {
    for (const env of [
      accounts.environment(id),
      accounts.environment(id, { ownSshAgent: false }),
    ])
      assert.equal(env.OPENROUTER_API_KEY ?? "", "");
  });
  test("a sandboxed launch gets the broker port in openPorts", async (t) => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/integration/model-session-holders.test.js`
- [ ] **Step 3: Implement.** `session-lifecycle.js` is 467 lines; keep the change to the
      moved line and the passed option.
- [ ] **Step 4: Run** the test plus `node --test tests/integration/session-*.test.js tests/integration/craft-*.test.js`.
- [ ] **Step 5: Commit** `feat: give sessions and Craft builders model door tokens`.

---

### Task 11: The endpoint test with a stored key through the vault

**Files:**

- Create: `server/features/providers/vault-endpoint-request.js`.
- Modify: `server/features/providers/endpoint-tester.js`,
  `server/features/providers/endpoint-probe.js` (`runEndpointTest` takes `request`),
  `server/features/providers/endpoint-models.js` (`listEndpointModels` takes `request`),
  `server/features/providers/endpoint-capability-probe.js` (`probeCapabilities` takes `request`).
- Test: `tests/unit/vault-endpoint-request.test.js`, `tests/integration/endpoint-tester-vault.test.js`.

**Interfaces:**

- Consumes: `ModelKeyVault.access(name, slot)` (Task 4), `endpointRequest`'s option and
  result shape (`endpoint-http.js`; read its resolve value and copy it exactly).
- Produces:

  ```js
  export function vaultEndpointRequest(accessFor) // accessFor(origin) -> { fetchImpl } | null
  // -> async ({ url, method, headers, body, timeoutMs, signal }) => same result as endpointRequest
  //    1 MB body cap; refuses (as endpointRequest's tagged error "blocked") a URL whose origin has no slot;
  //    drops Authorization and the endpoint's own header from `headers`
  runEndpointTest({ ..., request = endpointRequest })
  listEndpointModels({ ..., request = endpointRequest })
  probeCapabilities({ ..., request = endpointRequest })
  ```

  `EndpointTester.test`: when `body.apiKey === undefined`, the origins are the same and
  `modelKeys.refs("c-<id>")` exists, it calls `runEndpointTest` with `apiKey: ""` and
  `request: vaultEndpointRequest(accessFor)`; a typed key uses plaintext as today.
  `EndpointTester` owns the origin → slot mapping:
  `accessFor = (origin) => { const slot = slotForOrigin(connectionSlots(record), origin); return slot ? modelKeys.access(name, slot) : null; }`
  (`slotForOrigin`, `connectionSlots` from Task 3). `EndpointTester` declares the
  property `modelKeys = null`; Task 8's `wireModelVault` already sets it.

- [ ] **Step 1: Failing tests.**
  ```js
  test("a stored-key test sends through the vault and the provider sees the vault's key", async (t) => {});
  test("a typed key is used as plaintext, as before", async (t) => {});
  test("a request to an origin without a slot is refused before sending", async () => {});
  test("answers over 1 MB are cut as endpointRequest cuts them", async () => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/vault-endpoint-request.test.js tests/integration/endpoint-tester-vault.test.js`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests plus `node --test tests/unit/endpoint-*.test.js tests/integration/endpoint-*.test.js`.
- [ ] **Step 5: Commit** `feat: test stored endpoint keys through the key vault`.

---

### Task 12: OpenClaw providers through the door; per-agent `models.json` scrub

**Files:**

- Create: `server/features/assistants/runtimes/openclaw/agent-models-scrub.js`.
- Modify: `server/features/assistants/assistant-models.js` (`resolve`),
  `server/features/assistants/assistant-provider-endpoint.js`
  (`assistantEndpointProvider` door form),
  `server/features/assistants/assistant-provider-synchronization.js` (`prepare`).
- Test: `tests/unit/openclaw-models-scrub.test.js`,
  `tests/integration/assistant-models-vault.test.js`.

**Interfaces:**

- Consumes: `ModelAccess.agentProvider`, `grantExactly`, `OPENCLAW_HOLDER` (Task 7);
  `hasKey` (Task 4); `providerConnections.modelAccess` (set by Task 8).
- Produces:

  ```js
  // agent-models-scrub.js
  export function scrubAgentModelFiles(stateDir) // -> number of files rewritten
  // for each <stateDir>/agents/<id>/agent/models.json: drop every providers key starting "ap-";
  // write atomically (temp + rename) only when changed, mode 0600; unreadable or non-JSON files are left
  AssistantModels#resolve({ connectionId, modelId }, { holder = OPENCLAW_HOLDER } = {})
  //  vault mode with a marker: provider.baseUrl = url("main", "/api/v1") (OpenRouter) or the
  //  endpoint's door URL; provider.apiKey = token; no authHeader/headers;
  //  the lease gains `name` ("c-<id>", null when the key is not a marker) so compilers can collect grants
  get AssistantModels#modelAccess() // add this getter: this.connections?.modelAccess ?? null
                                    // (Task 8 sets providerConnections.modelAccess; nothing sets it on AssistantModels)
  ```

  `AssistantProviderSynchronization.prepare()` in vault mode (when
  `a.models.modelAccess` is non-null): first `scrubAgentModelFiles(a.runtime.paths.state)`,
  then, after every lease is resolved (primaries, options, PDF), `grantExactly(OPENCLAW_HOLDER, <names of every lease compiled>)`, before `writePrivate(a.runtime.paths.config, …)`.
  The "OpenRouter needs a key" check uses `hasKey(secret)`.
  The comment in `resolve` about "offline preparation removes stale connection
  providers" is corrected: it names `prepare()` for `openclaw.json` and the scrub for
  `models.json`.

- [ ] **Step 1: Failing tests.**
  ```js
  test("removes ap- providers with their keys from every agent models.json", () => {
    // two agents; models.json with ap-c1-uuid { apiKey: KEY }, "anthropic" {...}, agentpier-unavailable
    assert.equal(scrubAgentModelFiles(stateDir), 2);
    assert.deepEqual(Object.keys(read(a1).providers), [
      "agentpier-unavailable",
      "anthropic",
    ]);
    assert.ok(!fs.readFileSync(a1, "utf8").includes(KEY));
    assert.equal(fs.statSync(a1).mode & 0o777, 0o600);
  });
  test("leaves files without ap- providers byte-identical", () => {});
  test("resolve gives the door URL and the openclaw token in vault mode", () => {});
  test("resolve keeps the transport id across compiles in vault mode", () => {});
  test("a full compile replaces the openclaw grants", async () => {
    // compile with c1 and c2, then with c1 only
    assert.deepEqual(grantsOf(OPENCLAW_HOLDER), { models: ["c-c1"] });
  });
  test("openclaw.json carries no key after prepare in vault mode", async () => {});
  test("Doctor's key withholding treats a door token like a key", () => {
    /* withholdProviderKeys (runtime-doctor.js) removes and restores models.providers.*.apiKey tokens unchanged */
  });
  test("file mode compiles exactly as before and does not scrub", async () => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/openclaw-models-scrub.test.js tests/integration/assistant-models-vault.test.js`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests plus `node --test tests/integration/assistant-provider*.test.js tests/integration/assistant-models*.test.js tests/unit/runtime-doctor*.test.js`.
- [ ] **Step 5: Commit** `feat: compile OpenClaw providers with model door tokens and clean agent models.json`.

---

### Task 13: Hermes through the door

**Files:**

- Modify: `server/features/assistants/runtimes/hermes/hermes-config/model.js`,
  `mixture.js`, `pdf.js`, `web.js`; `server/features/assistants/runtimes/hermes/wiring.js`
  (`hermesPdfFallback`); the Hermes apply path that resolves leases (start from
  `AssistantConfig` `applyOwnProcess` and `ownProcessInputs` in
  `own-process-guidance.js`); `server/features/assistants/agent-deletion.js`.
- Test: `tests/unit/hermes-config-door.test.js`, `tests/integration/hermes-model-vault.test.js`.

**Interfaces:**

- Consumes: `AssistantModels.resolve(selection, { holder })` and the getter
  `AssistantModels#modelAccess` (Task 12; this is where Hermes code gets `modelAccess`),
  `hermesHolder`, `grantExactly`, `connectionName`, `agentProvider`, `revoke` (Task 7);
  `services.modelAccess` in `agent-deletion.js` (Task 8).
- Produces:
  - Every lease a Hermes agent's apply resolves passes `{ holder: hermesHolder(agentId) }`;
    after the apply resolved all leases (model, mixture advisors, PDF fallback, web search
    connection), `grantExactly(hermesHolder(agentId), names)`.
  - The compilers decide "OpenRouter" from `lease.kind === "openrouter"` (pass `kind`
    through to `baseSection`, `slotEntry`, the PDF section) instead of
    `provider.baseUrl === openRouterUrl`.
  - `web.js`: `_URL` from a new argument `searchUrl` (default `openRouterUrl +
"/chat/completions"`). Hermes never calls `WebSearchSettings.keyFor` for Perplexity in
    vault mode: it reads the chosen connection from `WebSearchSettings.get().connectionId`,
    and when `modelAccess.connectionName(connectionId)` is non-null it calls
    `modelAccess.agentProvider(connectionId, hermesHolder(agentId))` and passes
    `url("main", "/api/v1") + "/chat/completions"` as `searchUrl` and the token as
    `perplexityKeyEnv`; that connection's name is in the agent's `grantExactly` set. A
    plaintext connection key (file) keeps today's path through `keyFor`.
  - The agent's `.env` gets `NO_PROXY`/`no_proxy` containing `127.0.0.1` when any door
    URL is compiled (same rule as `withLoopbackNoProxy`).
  - `agent-deletion.js`: `await services.modelAccess?.revoke(hermesHolder(id))` where the
    GitHub discard for agents runs.

- [ ] **Step 1: Failing tests.**
  ```js
  test("OpenRouter Hermes model: provider openrouter, door base_url, token in OPENROUTER_API_KEY", () => {});
  test("endpoint Hermes model: door base_url, no extra_headers", () => {});
  test("mixture and PDF entries use the door and their own env names", () => {});
  test("two Hermes compiles write a byte-identical .env", async () => {});
  test("a deleted Hermes agent loses its holder", async () => {});
  test("Hermes Perplexity search uses the door and the agent's token, not the stored copy", () => {});
  test("file mode Hermes output is byte-identical to before", () => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/hermes-config-door.test.js tests/integration/hermes-model-vault.test.js`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests plus `node --test tests/unit/hermes-*.test.js tests/integration/hermes-*.test.js`.
- [ ] **Step 5: Commit** `feat: compile Hermes model, mixture, PDF and web search through the model door`.

---

### Task 14: Perplexity web search in vault mode

**Probe outcome:** `loopback-refused` (OpenClaw 2026.11.13: the plugin honours
`webSearch.baseUrl`, but `withTrustedWebSearchEndpoint` throws `SsrFBlockedError` for
`127.0.0.1` and `localhost`; no plugin or `tools.web` field lifts it). Without
`baseUrl`, a key that does not start with `sk-or-` goes to `api.perplexity.ai`; the stored
copy below is the OpenRouter key itself, so the plugin config keeps today's shape
(`webSearch: { apiKey }`, no `baseUrl`). OpenClaw's Perplexity therefore never uses the
door: no Perplexity grant for `model:openclaw`, no `keyFor` through a holder.

**Files:**

- Modify: `server/features/assistants/web-search-settings.js`, the web search settings
  route (find it with `grep -rn "webSearch" server/http/routes`), the settings UI
  component that edits the web search provider (find it with
  `grep -rln "perplexity" web/features`), its texts in `web/lib/i18n/en/` and
  `web/lib/i18n/de/` (the catalog holding the existing Perplexity texts).
- Test: `tests/integration/web-search-perplexity-vault.test.js`, the `tests/browser/`
  spec that covers the web search settings (extend).

**Interfaces:**

- Consumes: `hasKey` (Task 4); `WebSearchSettings` reaches the connection's marker
  through its existing `connections` (`ProviderConnections`).
- Produces:
  - `web-search.sqlite` gains a one-row table beside `credentials` (whose `brave_key`
    is `NOT NULL`, so the copy cannot share its row):
    `CREATE TABLE IF NOT EXISTS perplexity_copy(id INTEGER PRIMARY KEY CHECK(id=1), connection_id TEXT NOT NULL, key TEXT NOT NULL)`.
  - `WebSearchSettings.setPerplexityKey(connectionId, value)` (validated with
    `keyPattern`; refuses unless Perplexity is chosen with that connection); the copy is
    deleted when the provider or the connection changes, or the connection is removed.
  - `keyFor("perplexity", id)`: plaintext connection key as today; with a marker, the
    stored copy for that connection or `undefined` (not ready).
  - `get()` adds `perplexityKeyNeeded: true` when Perplexity is chosen with a marker
    connection and no copy (absent otherwise).
  - `web-tools.js` unchanged: it receives the copy through `resolve()` as it receives
    a plaintext key today.
  - UI: a key field under the Perplexity choice while `perplexityKeyNeeded`; texts en
    "This connection's key is in the key vault, which OpenClaw's Perplexity search
    cannot use. Enter the key again; AgentPier keeps this copy for web search only." /
    de "Der Schlüssel dieser Verbindung liegt im Schlüsseltresor, den die
    Perplexity-Suche von OpenClaw nicht nutzen kann. Gib den Schlüssel erneut ein;
    AgentPier behält diese Kopie nur für die Websuche."; label "OpenRouter key for web
    search" / "OpenRouter-Schlüssel für die Websuche".
  - Hermes does not read this copy (Task 13 gives it the door).

- [ ] **Step 1: Failing tests.**
  ```js
  test("Perplexity with a vault connection is not ready until the key is entered", () => {
    assert.equal(settings.get().ready, false);
    assert.equal(settings.get().perplexityKeyNeeded, true);
  });
  test("the entered copy compiles into openclaw.json as webSearch.apiKey without baseUrl, and the connection file stays a marker", () => {});
  test("changing the provider or the connection, or removing the connection, deletes the copy", () => {});
  test("file mode web search compiles exactly as before", () => {});
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/integration/web-search-perplexity-vault.test.js`
- [ ] **Step 3: Implement**; run `npm run i18n:confirm -- <catalog>` and commit the lock
      file; exercise the field in English and German.
- [ ] **Step 4: Run** the test plus `node --test tests/integration/web-search*.test.js tests/unit/web-tools*.test.js` and `npx playwright test <the extended spec>`.
- [ ] **Step 5: Commit** `feat: run Perplexity web search with provider keys in the key vault`.

---

### Task 15: Storage line, vault notice and live updates in the UI

**Files:**

- Create: `web/features/provider-connections/key-storage.js` (pure `keyStorageLine`).
- Modify: `web/features/provider-connections/ConnectionDetail.jsx` and the connection
  row of the provider list (find where `hasSecret` renders),
  `web/features/accounts/AccountDetail.jsx`, `web/lib/i18n/en/providers.js`,
  `web/lib/i18n/de/providers.js`, `web/lib/i18n/messages/providers.js`,
  `server/application/vault-token-wiring.js` (`tokenCounts` only if `plain-http` needs
  exclusion beyond `plaintext()`), `web/features/ssh/SshVaultNotice.jsx` (only if its
  counts need a model-key label).
- Test: `tests/unit/key-storage-line.test.js`,
  `tests/browser/provider-connections.spec.js` (extend), `tests/integration/ssh-vault-status.test.js` (extend).

**Interfaces:**

- Consumes: `keyStorage`, `keyFileReason` on connection and account records (Tasks 4–5),
  the `state` live topic (Task 8).
- Produces:

  ```js
  export function keyStorageLine(record, kind, messages) // kind "connection" | "account"
  // -> string | null; null when keyStorage is null or absent (a record without the field, e.g. accounts if Task 5 was dropped); kind picks missingConnection or missingAccount.
  // The caller knows the kind: ConnectionDetail and the connection row pass "connection",
  // AccountDetail passes "account". Records carry no type field.
  ```

  Texts (en / de), keys under `providers.keyStorage`:
  - `vault`: "Key in the key vault." / "Schlüssel im Schlüsseltresor."
  - `file`: "Key is a readable file: {reason}." / "Schlüssel ist eine lesbare Datei: {reason}."
  - `missingConnection`: "Key is no longer in the key vault. Edit the connection and enter the key again." / "Der Schlüssel ist nicht mehr im Schlüsseltresor. Bearbeite die Verbindung und gib den Schlüssel erneut ein."
  - `missingAccount`: same with "account" / "Konto".
  - reason `plain-http`: spec §6.9 table text; other reasons reuse the GitHub reason
    texts (import them from the repositories catalog rather than copying).
  - Key required on an origin change: no new text. The server rule is Task 4's
    (`ProviderConnections.update` answers 409 `endpointKeyReentryRequired` for a marker
    as for a plaintext key). The form already blocks saving through `keyReentryRequired`
    (`ConnectionDetail.jsx`, `copy.endpoint.keyReentry`), fed by `hasSecret`, which Task 4
    makes true for a marker; this task only adds a test that a marker connection triggers it.
    Rendering: a plain secondary text line (the style `CredentialList.jsx` uses for
    `storageLine`); no badge, no new colour, no font under 11px.

- [ ] **Step 1: Failing tests.**
  ```js
  test("keyStorageLine", () => {
    assert.equal(keyStorageLine({ keyStorage: null }, "account", m), null);
    assert.equal(
      keyStorageLine({ keyStorage: "vault" }, "connection", m),
      "Key in the key vault.",
    );
    assert.equal(
      keyStorageLine(
        { keyStorage: "file", keyFileReason: "plain-http" },
        "connection",
        m,
      ),
      "Key is a readable file: the endpoint uses plain HTTP, which the key vault does not send keys over.",
    );
    assert.match(
      keyStorageLine({ keyStorage: "missing" }, "account", m),
      /Edit the account/,
    );
  });
  test("a marker connection with a changed origin needs the key again", () => {
    // keyReentryRequired({ connection, draft, apiKey, removeApiKey }) from endpoint-draft.js:
    // connection.hasSecret true (a marker), draft with another openaiBaseUrl origin, no apiKey -> true
  });
  // browser (live stub): a vault change pushes "state" and the row switches from "file" to "vault"
  // status: plain-http does not count as left as files; vendor-key accounts never count
  ```
- [ ] **Step 2: Run, expect failures**: `node --test tests/unit/key-storage-line.test.js tests/integration/ssh-vault-status.test.js`
- [ ] **Step 3: Implement**; `npm run i18n:confirm -- providers`; commit the lock files;
      exercise the screens in English and German (`npm run build`, the connections fixture of
      `tests/browser/connections-fixture.js`).
- [ ] **Step 4: Run** the tests, `npx playwright test tests/browser/provider-connections.spec.js tests/browser/endpoint-connections.spec.js`, `node --test tests/unit/ui-guide-rules.test.js tests/unit/translation-lock*.test.js`.
- [ ] **Step 5: Commit** `feat: show where provider keys are stored`.

---

### Task 16: Door under model load and end to end

**Files:**

- Create: `tests/integration/model-door-load.test.js`,
  `tests/integration/model-vault-e2e.test.js`.
- Modify: `tests/helpers/` only for a fake OpenAI/Anthropic-compatible provider helper
  (`tests/helpers/fake-model-provider.js`) if none fits.

**Interfaces:**

- Consumes: everything above; `createVaultDaemonFixture`, `startTokenVault`,
  `startDestination`, `wireGithubVault` + `wireModelVault` with `originFor` and
  `brokerSeams`.
- Produces: tests only. Long-duration cases use the bounds' test seams (scaled limits
  passed to the daemon fixture and the door), and one unscaled run guarded by
  `AGENTPIER_LONG_TESTS=1`.

- [ ] **Step 1: Write the tests.**
  ```js
  // model-door-load.test.js (real daemon, broker, door, fake https provider)
  test("a 4-minute silence inside a 6-minute stream passes the door", async (t) => {});
  test("a non-streamed head at 9 minutes passes", async (t) => {});
  test("100 MiB both ways pass", async (t) => {});
  test("256 streams over 4 holders pass, a 65th of one holder gets 429", async (t) => {
    // relies on Task 6's check order: holder cap (429) before door cap (503)
  });
  test("a client abort reaches the provider; a paused reader holds the provider back", async (t) => {});
  test("a protocol 4 daemon leaves model keys files with update-needed", async (t) => {});
  // model-vault-e2e.test.js (skip each CLI when not installed; never the real HOME)
  for (const cli of ["claude", "codex", "opencode"])
    for (const kind of [
      "openrouter",
      "zai",
      "endpoint-own-header",
      "adapter-route",
      "catalog-account",
    ])
      test(`${cli} ${kind} answers through the door`, async (t) => {});
  test(
    "the same under nono with a network-blocking profile",
    { skip: process.platform !== "darwin" },
    async (t) => {},
  );
  test("vault and server restarts between two calls keep the session working", async (t) => {});
  test("a down vault gives the readable 502", async (t) => {});
  test("sweeps the data directory, env and CLI configs for the key", async (t) => {
    assert.deepEqual(filesContaining(dataDir, KEY), []);
  });
  ```
- [ ] **Step 2: Run**: `node --test tests/integration/model-door-load.test.js tests/integration/model-vault-e2e.test.js`. A failure here is a bug in an earlier task: fix it there (amend nothing; add a `fix:` commit) and say which task in the commit body.
- [ ] **Step 3: Kill stray processes** the tests started (`ps` for the fixture daemons and fake servers).
- [ ] **Step 4: Commit** `test: run model calls through the door under load and end to end`.

---

### Task 17: Docs — ADR 0013 and the guides

**Files:**

- Create: `docs/adr/0013-model-keys-in-the-vault.md`.
- Modify: `docs/adr/0012-github-tokens-in-the-vault.md` (a "Amended by ADR 0013" line
  at decisions 6 and 19), `docs/adr/0011-http-tokens-in-the-vault.md` (out-of-scope
  list points to 0013), `docs/coding-clis.md`, `docs/providers.md`,
  `docs/assistant-model-connections.md`, `docs/agents.md`, `docs/sandbox.md`,
  `docs/ssh-access.md`, `docs/backups.md`, `docs/operations.md`, `docs/architecture.md`
  (key vault, broker, live channel `state` signal), `docs/installation.md` (vault
  update to protocol 5), `README.md`, `README.de.md` (key vault sentences only).

**Interfaces:**

- Consumes: the final names and values of Tasks 2–16 and Task 1's outcome.
- Produces: English docs (German only in `README.de.md`); public heading anchors kept.

- [ ] **Step 1:** Write ADR 0013 (context, decisions numbered like ADR 0012, limits from
      spec §8 in that order, consequences). Decisions to state: kind `model-key` and its
      bounds; protocol 5; shortest key 8; slots and origins; `plain-http`; the model door,
      URL shape, auth, error body, caps; holders and retain; launch swap; agents and the
      `models.json` scrub; the Perplexity copy as a limit (probe: loopback refused); vendor account keys out of scope;
      catalog-provider account keys in scope (unless Task 5 was dropped); move order; copies;
      down vault; mode switch and downgrade; UI and live.
- [ ] **Step 2:** Update each guide with what a user or operator sees: where keys live,
      the storage line and its reasons, that sessions started before the move keep the key
      until reloaded and that renewing keys is recommended, the vault update needed for
      model keys, backups carrying markers, sandbox port, Codex 0.174.0 minimum (already in
      `docs/cli-updates.md` from Task 9; link it from `docs/coding-clis.md` if that guide
      lists minimums).
- [ ] **Step 3:** `npm run format` and `npx prettier --check docs` if docs are formatted;
      check every quoted UI label against the catalogs of Task 15.
- [ ] **Step 4: Commit** `docs: describe provider keys in the key vault (ADR 0013 and guides)`.

---

### Task 18: Clean up and check

**Files:**

- Delete: `docs/superpowers/specs/2026-12-07-model-keys-in-vault-design.md`,
  `docs/superpowers/plans/2026-12-08-model-keys-in-vault.md` (and the folders if empty).

- [ ] **Step 1:** `git rm` both working documents.
- [ ] **Step 2:** `npm run check`; fix what it finds in the owning task's files with
      `fix:` commits.
- [ ] **Step 3:** `npm test` (full Node suites) and `npx playwright test
tests/browser/provider-connections.spec.js tests/browser/endpoint-connections.spec.js`
      after `npm run build`.
- [ ] **Step 4:** `git status` clean, `git log --oneline origin/main..` lists only this
      plan's commits; check for stray test processes you started and kill them by PID.
- [ ] **Step 5: Commit** `chore: remove the model keys spec and plan (working documents)`.
      Do not push; report the branch as PR-ready with the list of docs checked (Task 17) and
      the manual owner checks still open (spec §7.6).
