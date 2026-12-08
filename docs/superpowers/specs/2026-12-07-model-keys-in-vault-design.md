# Model API keys in the key vault, used through a model door — design

Date: 2026-12-07, revised 2026-12-08. Status: approved by the owner, with the decisions
below; ready for planning. Part of AGENTPIER-526. Builds on
[ADR 0011](../../adr/0011-http-tokens-in-the-vault.md) (HTTPS forwarder, token records,
move at start) and [ADR 0012](../../adr/0012-github-tokens-in-the-vault.md) (GitHub
broker, access tokens, holders).

The resulting ADR 0013:

- amends ADR 0012 decision 6 (the broker also serves model holders) and decision 19 (the
  model door has its own error answers);
- overrides ADR 0011's out-of-scope list for "provider keys".

Items marked **Call:** are the author's or the coordinator's decisions; the owner accepted
every Call written before 2026-12-08 and is told about the later ones.

## Owner decisions (2026-12-08)

1. **Scope: provider keys only.** The vendor API keys of managed CLI accounts stay as
   they are, in vault mode as in file mode: Anthropic keys on Claude accounts, OpenAI
   keys on Codex and OpenCode accounts, and Codex's `auth.json`. They are a non-goal
   (§2), get no storage line and never count in the vault notice, like subscription
   logins.
   - **Call (coordinator):** an account that carries a **catalog-provider key**
     (OpenRouter or Z.ai key in `profiles/<id>/secret.json`) still moves: it is a
     provider key, and that folder is read/write for the account's sandboxed sessions.
     Its plan task is separate, so the owner can drop it.
2. **Perplexity web search** (OpenClaw): probe loopback first. If the runtime refuses
   it, the settings page asks for the key again when Perplexity is chosen with a
   connection whose key is in the vault, and keeps that copy for the runtime config
   only; the connection stays in the vault (§6.5). **Probe outcome (2026-12-08):
   loopback refused** (`withTrustedWebSearchEndpoint` blocks 127.0.0.1 and localhost),
   so the re-entry path applies; the copy lives in `web-search.sqlite` (approved).
3. **Bounds for `model-key` records:** `requestMs` 1 h, `maxBodyBytes` 128 MiB per
   direction (§6.1).
4. **Storage line stays subtle:** "Key is a readable file: …" is a plain line, no badge
   (§6.9).
5. All "Call:" items of the 2026-12-07 revision are accepted as written.

Consequence for CLI versions: the door wiring for Codex (catalog and endpoint launches)
was verified only with Codex 0.174.0, so its `minVersion` rises from 0.173.0 to
**0.174.0** (§4). No Anthropic differential probe is needed: every Claude Code launch the
door serves already uses a non-first-party `ANTHROPIC_BASE_URL` today (OpenRouter, Z.ai,
endpoints); only the host changes.

## 1. Intent

In vault mode, provider API keys are still plaintext that every process of the
AgentPier user can read, sessions and agents included:

- **Provider connection keys** (OpenRouter, Z.ai, Z.ai Coding Plan, custom endpoints):
  `<data>/provider-connection-secrets/<id>.json = { apiKey }` (`ProviderConnections`,
  `providers/provider-connections.js`).
- **Catalog-provider account keys**: an OpenRouter or Z.ai key on a managed account with
  a catalog provider, in `<data>/profiles/<id>/secret.json = { apiKey }`
  (`AccountStore.create/update`, `accounts/account-store.js`). This folder is granted
  read/write to the account's sandboxed sessions (`AccountStore.command`, the
  `addGrant(… "allow", this.profile(id))` step).

The keys reach session environments, the adapter's IPC config and `launch.json`,
`openclaw.json`, OpenClaw's per-agent `models.json`, and Hermes `.env` files. A tricked
session or agent can read a key and spend on it from anywhere.

After this step, in vault mode:

- no session, agent or CLI holds a provider key;
- each gets a loopback base URL and a per-holder **access token**;
- a **model door** in the broker checks the token and forwards through the vault's
  forwarder, and the vault adds the key.

## 2. Goals, non-goals, anti-goals

**Goals.** All in one step, for provider connection keys and catalog-provider account
keys:

- sessions of Claude Code, Codex and OpenCode;
- adapter routes;
- the Craft builder;
- agents: OpenClaw providers; Hermes model, mixture, PDF and web search;
- the server's own calls with these keys.

The only exception: the OpenClaw Perplexity copy (decision 2; the probe refused loopback).

Owner rules:

- one vault mode for every kind it can hold, with no switch per kind;
- keys move at server start;
- sessions started before the move keep their environment key until reloaded (the docs
  recommend renewing the key);
- a down vault gives a clear error and never a fallback to a file;
- the PR merges only on the owner's word.

**Non-goals:**

- vendor API keys of managed accounts (Anthropic on Claude, OpenAI on Codex and
  OpenCode) and Codex `auth.json`;
- OAuth logins; CLI subscription logins; MCP header secrets; the secrets store;
- method/path rules per key; protecting use against same-user processes (AGENTPIER-531);
- WebSocket forwarding; budgets per holder beyond a fixed cap; Brave and Deepgram keys.

**Anti-goals:**

- A model call that worked before must not be cut or slowed noticeably. That covers
  streams, minutes of reasoning silence, large bodies and many parallel sub-agents.
- No key, access token, prompt or response content in any log.
- File mode stays exactly as today.

## 3. Evidence (spike 2026-12-07)

The spike ran Claude Code 2.1.337, Codex 0.174.0 and OpenCode 1.19.6 against a loopback
plain-HTTP fake provider, with a temporary HOME, fake keys, and a logging proxy that
refused every other host.

- **All three take `http://127.0.0.1` with a placeholder key**, and none needs TLS:
  - Claude Code: `ANTHROPIC_BASE_URL` (base path kept) with `ANTHROPIC_AUTH_TOKEN`
    (Bearer); also gateway model discovery (`GET <base>/v1/models`).
  - Codex: `model_providers.<id>.base_url` with `env_key`, `auth.command` or
    `env_http_headers`.
  - OpenCode: `provider.<id>.options.baseURL` for built-in (`openrouter`,
    `zai-coding-plan`) and custom (`@ai-sdk/openai-compatible`, `@ai-sdk/anthropic`)
    providers.
- **Refusing other hosts broke nothing**: `api.anthropic.com` (Claude telemetry);
  `github.com`, `chatgpt.com`, `ab.chatgpt.com` (Codex); `models.opencode.ai`,
  `registry.npmjs.org` (OpenCode). OpenCode with a provider whose models it must fetch
  from models.dev hung while that was unreachable; with the model defined in its config
  (or `OPENCODE_DISABLE_MODELS_FETCH=1`) it did not.
- **End to end**: CLI → prototype door → `forwardExchange` → real vault daemon → fake
  provider worked for all three CLIs. The provider saw only the vault-added key; a wrong
  token got 401.
- **Forwarder under model load** (real daemon, default bounds):

  | Test                               | Result                        |
  | ---------------------------------- | ----------------------------- |
  | SSE, 30 s                          | 1 ms lag                      |
  | Gap of 55 s                        | survived                      |
  | Gap of 70 s                        | cut at 60 s                   |
  | Non-streamed answer, head at 125 s | 504 at 120 s                  |
  | 20 MiB POST                        | passed                        |
  | 70 MiB POST                        | refused (client saw EPIPE)    |
  | Response body                      | cut at 64 MiB                 |
  | Client abort                       | propagated                    |
  | Paused reader                      | backpressure reached upstream |
  | 40 parallel streams                | 32 OK, 8 `busy`               |
  | Upgrade request                    | 400                           |

- **Agents (source only)**:
  - OpenClaw `models.providers.<id>.baseUrl`/`apiKey` take any URL; loopback endpoints
    already work (`assistant-provider-endpoint.js`).
  - OpenClaw's Perplexity plugin (`@openclaw/perplexity-plugin`) takes
    `webSearch.baseUrl`, but its call goes through `withTrustedWebToolsEndpoint` (SSRF
    guard without `dangerouslyAllowPrivateNetwork`), so loopback is likely refused. With
    no `baseUrl` it infers OpenRouter from the key's form, which a token does not have.
  - OpenClaw 2026.11.13 writes each agent's `models.json` in `merge` mode
    (`models-config.core`, `mergeWithExistingProviderSecrets`): every provider entry
    already in the file stays, `apiKey` included, even after `openclaw.json` drops it.
  - Hermes `provider: openrouter` + `base_url` is a documented mirror path that keeps
    the OpenRouter key selection (Hermes 0.23.5 `runtime_provider_backends.py`).

## 4. Constraints that bite

- **File size**: at most 600 lines per file. `server/app.js` and
  `application/services.js` must not grow. New wiring lives in its own module, called
  from `application/vault-token-wiring.js`.
- **Translations**: German and English with matching keys; `npm run i18n:confirm`; commit
  the `translation-lock.json` files; reactive messages from `web/lib/i18n/messages/`.
  Exercise the changed UI in both languages.
- **Docs in the same PR**:
  - ADR 0013;
  - `docs/coding-clis.md`, `docs/providers.md`, `docs/assistant-model-connections.md`,
    `docs/agents.md`, `docs/sandbox.md`, `docs/ssh-access.md`, `docs/backups.md`,
    `docs/operations.md`, `docs/architecture.md` (key vault and live channel),
    `docs/installation.md`, `docs/cli-updates.md`;
  - README and README.de where they mention the key vault;
  - delete this spec before the PR.
- **CLI versions**: raise Codex `minVersion` from 0.173.0 to **0.174.0**
  (`server/features/clis/codex/definition.js`; table in `docs/cli-updates.md`). Claude
  Code (2.1.337) and OpenCode (1.19.6) already sit at the verified versions.
- **Tests**: never real logins, keys, an installed vault, the default tmux server or port 4380. Use `tests/helpers/vault-daemon-fixture.js` and `vault-forwarder-fixture.js`.
- **Live updates**: per AGENTS.md (§6.9).

## 5. Approaches

1. **Model door in the existing broker — chosen by the owner.** It reuses
   `AccessTokens` (`issue`, `resolve`, `revoke`, `retain`), `forwardExchange`
   (`github-broker/vault-exchange.js`), the persisted loopback port of `GithubBroker`,
   and the nono `openPorts` grant. One more route covers sessions, adapters, the Craft
   builder and agents.
2. **The agents' runtime proxy** (`model-logins/runtime-proxy.js`). Rejected: `apx1`
   credentials can only be revoked all at once; its HMAC master key is itself a file;
   it buffers bodies.
3. **The per-session adapter process.** Rejected: the key sits in its memory; one more
   process per session; it covers neither agents nor native routes.

## 6. Design

### 6.1 Vault: one record kind `model-key` (protocol 5)

- **One kind** for both stores. One token-store adapter spans provider connections and
  catalog-provider accounts (§6.7). Its `markers()` throws when either store cannot be
  read, so the ADR 0011 reconciliation then keeps every `model-key` record.
- **Bounds** in `forwarderLimits.kinds["model-key"]` (`vault/forwarder.mjs`; the kind is
  its own budget):

  | Bound                       | Today (default) | `model-key`                       | Why                                                                                                        |
  | --------------------------- | --------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
  | `maxRequests`               | 32 shared       | **256**                           | 40 streams already hit `busy`; sub-agents × sessions × agents each hold a slot for minutes.                |
  | `idleMs`                    | 60 s            | **300 s**                         | A 70 s gap was cut. Reasoning models can be silent for minutes. The adapter allows 240 s upstream idle.    |
  | `headersMs`                 | 120 s           | **600 s**                         | A head at 125 s got a 504. Non-streamed calls (compaction, Hermes auxiliary and mixture) run up to 10 min. |
  | `requestMs`                 | 30 min          | **1 h** (owner)                   |                                                                                                            |
  | `maxBodyBytes`              | 64 MiB          | **128 MiB** per direction (owner) | 20 MiB passed; 64 MiB was the response cut.                                                                |
  | `maxConnections` (instance) | 128             | **416**                           | 32 + 64 (github) + 256 + 64 room for management and refusals.                                              |
  | connect, client head        | 10 s            | unchanged                         |                                                                                                            |

- **Protocol 5.** Bump `protocolVersion` (`vault/agent-server.mjs`) and add
  `kindProtocol["model-key"] = 5` (`ssh/token-backend-vault.js`). A protocol 3 or 4
  vault keeps serving the other kinds; model keys stay files with `update-needed`
  (`fileReasonFor`).
- **Shortest key: 8 characters. Call (2026-12-08):** the forwarder's `reflects` check
  looks for the secret in every answer header; a very short key (a dummy key of a local
  endpoint) would match by chance and fail every answer with `reflected`.
  `validSecret(placement, secret, "model-key")` refuses keys under 8 characters, so they
  stay files with `outside-limits` (as #976 does for GitHub with 4).
- **Placement**: header placement (ADR 0011 §2), one record per origin.

  | Key                                                  | Header name             | Prefix      |
  | ---------------------------------------------------- | ----------------------- | ----------- |
  | OpenRouter, Z.ai, endpoint without own header        | `authorization`         | `"Bearer "` |
  | Endpoint with its own header (`endpoint.authHeader`) | that header, lowercased | `""`        |

  The vault drops any client header of the placement's name.

- **Binding**: origin only. Base paths travel in the request path; endpoint URLs carry no
  query, hash or user info (`validateEndpoint`).

### 6.2 What moves, origins, what stays a file

**Moves.** Every slot has an origin and placement:

| Credential                                         | Slot        | Origin                       | Placement            |
| -------------------------------------------------- | ----------- | ---------------------------- | -------------------- |
| Provider connection, OpenRouter                    | `main`      | `https://openrouter.ai`      | Bearer               |
| Provider connection, Z.ai / Coding Plan            | `main`      | `https://api.z.ai`           | Bearer               |
| Provider connection, endpoint                      | `anthropic` | origin of `anthropicBaseUrl` | own header or Bearer |
| Provider connection, endpoint                      | `openai`    | origin of `openaiBaseUrl`    | own header or Bearer |
| Account with a catalog provider (any CLI), own key | `main`      | that provider's origin       | Bearer               |

- Each endpoint slot exists only when that base URL is set.
- Accounts that use a connection (`account.internal.connectionId`) use the connection's
  records; they own no key.
- Accounts without a provider (vendor keys) are not credentials of this design at all.

**Stays a file**, with a reason shown per connection or catalog-provider account (§6.9):

| Reason             | When                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update-needed`    | vault older than protocol 5                                                                                                                                                 |
| `no-forwarder`     | the vault serves no forwarder                                                                                                                                               |
| `proxy-or-ca`      | the server routes through a proxy or trusts its own CA (`ownNetworkSettings`)                                                                                               |
| `outside-limits`   | key outside the vault's secret limits (including shorter than 8)                                                                                                            |
| `plain-http` (new) | **any** `http:` endpoint origin, loopback included. A session could listen on a free loopback port and receive the key from the vault; decided from the URL before any put. |
| `host-tls`         | the reach check (§6.7) finds a private CA                                                                                                                                   |
| `host-unreachable` | the reach check cannot reach the host                                                                                                                                       |

### 6.3 The model door

**Where.** A request handler on the broker's listener, `127.0.0.1:<port>`, which today
hands every plain request to the MCP door. **Call:** dispatch by path prefix: `/model/`
to the new `github-broker/model-door.js`, everything else unchanged.

**Socket timeout.** The listener's `server.timeout` is the MCP door's 300 s
(`mcpDoorLimits.idleMs`). For a `/model/` request the door sets
`req.socket.setTimeout(660_000)`: the vault's 600 s head deadline plus a margin. A late
head or a silent stream is thus ended by the vault's bounds, not the listener's.
**Call:** 660 s.

**URL shape.** `http://127.0.0.1:<port>/model/<c|a>-<id>/<slot>` followed by the upstream
base path.

- The prefix must match
  `^/model/(c|a)-[A-Za-z0-9_-]{1,64}/(main|anthropic|openai)(/|\?|$)`.
- The door strips the prefix and checks the rest:
  - It must start with one of the slot's base paths, compared per path segment.
    **Call:** the base path of every launch form of that slot is allowed, e.g. `/api`
    and `/api/v1` for OpenRouter.
  - It must contain no `.` or `..` segment (also `%2e`), no `%2f`, no `//`, no
    backslash and no `#`. Reuse the checks of `mcp-door.js` (`dotSegment`, the target
    checks of `mcpTarget`), and add `%2f`, which that code does not check.
- Then the request goes to the slot's record with that path and query.
- **Call:** stable slot names rather than refs, so rotating a key changes no URL a running
  session holds.

**Auth.**

- The access token arrives as `Authorization: Bearer <t>` (`accessTokenOf`,
  `door-rules.js`) or as `x-api-key: <t>`.
- The door resolves it (`AccessTokens.resolve`) and deletes **whichever header carried
  it** before forwarding. `forwardExchange` already drops `authorization`, `cookie` and
  `proxy-*`.
- `grants.models` lists the `<c|a>-<id>` values a holder may use.
- It refuses browsers (`Origin` or `Sec-Fetch-Site` present, as `runtime-proxy.js`
  does).
- Methods: `forwardedMethods` (`door-rules.js`).

**Holders.** Prefix `model:`, so the GitHub gh-socket logic (`ghHolder`) and the GitHub
retain (`keepFolderHolders`) never touch them.

| Holder                      | For                                                                              | Issued               | Revoked / retained                                 |
| --------------------------- | -------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------- |
| `model:session:<sessionId>` | the CLI and its adapter (the adapter runs in the session's launcher, same trust) | at launch and reload | at session deletion, where GitHub's `discard` runs |
| `model:craft:<childKey>`    | a Craft builder child                                                            | at spawn             | at its exit                                        |
| `model:openclaw`            | the one OpenClaw gateway, granted every connection compiled into `openclaw.json` | at compile           | grants replaced at each full compile               |
| `model:hermes:<agentId>`    | one Hermes agent                                                                 | at compile           | when the agent is deleted                          |

- **Why one OpenClaw holder is acceptable:** every OpenClaw agent runs in one gateway
  process with one `openclaw.json`, and providers are shared per connection and model.
  Any agent there can already read the whole config, so per-agent tokens would separate
  nothing.
- `issueToken` is widened from `^(mcp|server):` to `^(mcp|server|model):`.
- At start, a retain keeps `model:session:*` only for sessions that exist, drops every
  `model:craft:*`, keeps `model:hermes:*` for agents that exist, and keeps
  `model:openclaw`.

**Forwarding and answers.**

- The door calls `forwardExchange({ socket, ref, req, res: null, path })`. It relays the
  head with `relayResponse`, or writes its own error (**not** the GitHub texts of
  `vault-exchange.js`).
- **One error body for every client:**
  `{"type":"error","error":{"type":"<code>","message":"<text>"}}`. OpenAI-style SDKs read
  `error.message`/`error.type`, Anthropic-style SDKs read `type:"error"` plus `error.*`.

| Condition                                                    | Status | `error.type`           | Message (English, server-side)                                                                    |
| ------------------------------------------------------------ | ------ | ---------------------- | ------------------------------------------------------------------------------------------------- |
| missing or unknown token                                     | 401    | `authentication_error` | "AgentPier model access: invalid access token."                                                   |
| credential not granted                                       | 403    | `permission_error`     | "This session may not use this connection."                                                       |
| bad prefix, slot or path                                     | 404    | `not_found_error`      | "Unknown model route."                                                                            |
| holder over its cap                                          | 429    | `rate_limit_error`     | "Too many model requests at once from this session; retry in a few seconds." (+ `retry-after: 2`) |
| door full                                                    | 503    | `overloaded_error`     | "AgentPier's model access is busy; retry shortly."                                                |
| vault unreachable                                            | 502    | `api_error`            | "The key vault is not reachable."                                                                 |
| record missing (`unknown-token`) or credential has no record | 502    | `api_error`            | "The key for this connection is no longer in the key vault. Enter it again in AgentPier."         |
| `busy`                                                       | 503    | `overloaded_error`     | as door full                                                                                      |
| `timeout`                                                    | 504    | `api_error`            | "The provider did not answer in time."                                                            |
| `too-large`                                                  | 413    | `request_too_large`    | "The request is too large for the key vault."                                                     |
| `unreachable`, `tls`, `reflected`, other                     | 502    | `api_error`            | "The provider could not be reached through the key vault."                                        |

The provider's own answers pass on unchanged. A failure after the answer head cuts the
connection.

**Limits.**

- At most **64** concurrent model requests per holder (429) and **256** for the door
  (503), matching the vault budget.
- `mcpDoorLimits.maxListenerConnections` goes from 512 to **1024**.
- The server's own calls (§6.6) go straight to the vault and share its 256 budget,
  outside the door's counts.

**Logging.** One line per refusal or failure: holder kind, credential kind (`connection`
or `account`), upstream host and code. Never a token, key, path, query, header or body.
Successful requests are not logged.

### 6.4 Wiring per CLI (vault mode, key in the vault)

**Call:** vault mode changes the launch inputs, not the CLI drivers:

- the launch description gets door URLs in `endpoints.*` and `auth.header = null`;
- `secret.apiKey` becomes the holder's token `T`.

Then `providerEnvironment`, `adapterBlock`, `endpointCodexLaunch` and
`endpointOpenCodeLaunch` produce the right output unchanged:

- `ANTHROPIC_CUSTOM_HEADERS` disappears (`clis/claude/provider.js`);
- Codex `env_http_headers` disappears;
- OpenCode's custom-header branch disappears.

New code is needed only for OpenCode catalog base URLs. All door launches get
`withLoopbackNoProxy` and the broker port in `openPorts`. `D` = door base for the
credential and slot.

| CLI and case                | Before                                                             | After                                                      |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| Claude, catalog / endpoint  | base URL = provider; `ANTHROPIC_AUTH_TOKEN=<key>` or custom header | base URL = `D` + base path, `ANTHROPIC_AUTH_TOKEN=T`       |
| Codex, catalog              | `OPENROUTER_API_KEY`/`ZAI_API_KEY=<key>`, `base_url` provider      | same env = `T`, `base_url = D` + base path                 |
| Codex, endpoint             | `AGENTPIER_ENDPOINT_API_KEY=<key>`                                 | same env = `T`, `base_url` = door, `env_key`               |
| OpenCode, catalog           | env key; base URL from models.dev                                  | env = `T`, `provider.<id>.options.baseURL = D` + base path |
| OpenCode, endpoint          | `{env:AGENTPIER_ENDPOINT_API_KEY}`                                 | same reference = `T`, `baseURL` = door                     |
| Any CLI, vendor-key account | vendor key                                                         | unchanged (non-goal)                                       |

- **Call:** add the OpenCode catalog base paths to `providers/provider-definitions.js`:
  `openrouter` `/api/v1`, `zai` `/api/paas/v4`, `zai-coding-plan`
  `/api/coding/paas/v4`. Confirm them against models.dev when building.
- **Call:** do not set `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. Claude's direct
  `api.anthropic.com` calls carry no provider key today and get at most a token that is
  useless elsewhere.
- **Adapter routes**: `upstream.baseUrl` = door URL, `upstream.apiKey = T`,
  `authHeader = null`. `policyLookup` allows loopback http, so the key leaves the
  adapter's IPC config and `launch.json`.

**Other consumers of `accounts.environment()`.** Verified per caller:

- **Craft builder** (`craft/rebuild-children.js`, `spawn`): runs a model client, so it
  gets the vault-mode environment with the `model:craft:<childKey>` token.
- **No model call, so no token.** With a marker the stored secret has no `apiKey`, so
  they get the environment with the key variables empty, without any change: slash-command
  discovery, history readers, native-session process checks, plugin and extension
  stores, `cli-profiles/configuration.js`, MCP login and status runs, account transfer,
  create-time environments, auth status (which skips accounts with a provider).

**Sandbox.** Every sandboxed launch with a model grant gets the broker port in
`openPorts`; the server cannot tell whether a profile blocks the network (ADR 0012 §16).
**Call** (accepted): a network-blocking profile then reaches its model through the door.

### 6.5 Agents

**OpenClaw** (`AssistantModels.resolve`, `assistantEndpointProvider`):

- `baseUrl` = door URL; `apiKey` = token of `model:openclaw`; no `authHeader`/`headers`.
- The marker counts as a key for the "OpenRouter needs a key" check.
- Recompiled at start after the move (as ADR 0012 §20). The Doctor key withholding
  (`runtime-doctor.js`) then handles tokens.
- **Per-agent `models.json`.** No AgentPier code cleans it today: the comment in
  `AssistantModels.resolve` refers to `AssistantProviderSynchronization.prepare`, which
  only drops stale `ap-<connectionId>-*` entries from `openclaw.json`. Because OpenClaw
  merges, old `ap-*` entries with their keys stay in
  `<state>/agents/<agentId>/agent/models.json`. In vault mode, `prepare()` (gateway
  stopped) removes every `ap-*` provider from each agent's `models.json`; OpenClaw writes
  the current ones from `openclaw.json` at its next start.

**OpenClaw Perplexity** (decision 2). The probe found loopback refused (OpenClaw
2026.11.13 throws `SsrFBlockedError` for 127.0.0.1 and localhost; no config lifts it).
So when Perplexity is chosen with a connection whose key is in the vault, the agents'
web search settings ask for the key once more. The copy is kept beside the Brave key in
`web-search.sqlite` (approved), because each recompile writes it into `openclaw.json` in
today's shape (`webSearch.apiKey`, no `baseUrl`; an `sk-or-` key selects OpenRouter); it
is never written to the connection's file, and the connection stays in the vault.
Without the copy, search is not ready. OpenClaw's Perplexity never uses the door; Hermes
always does.

**Hermes** (`runtimes/hermes/hermes-config/`), holder `model:hermes:<agentId>`:

- OpenRouter: `provider: openrouter` + `base_url: D/api/v1`, `OPENROUTER_API_KEY=T`.
- Endpoint (`model.js`): door `base_url`, no `extra_headers`,
  `AUXILIARY_AGENTPIER_API_KEY=T`.
- Mixture (`mixture.js`), PDF (`pdf.js`), and the web plugin's `_URL` (`web.js`): the
  same, each with its existing env name.
- The compilers decide "OpenRouter or endpoint" from `provider.baseUrl ===
openRouterUrl` today (`model.js`, `mixture.js`, `pdf.js`); behind the door they decide
  from the lease's `kind`.
- **No restart loop:** `AccessTokens.issue` keeps a holder's token when only the grants
  change. The token in `.env` is therefore byte-identical across starts and recompiles,
  and a gateway restarts only when the config really changes.
  - **Call:** grants are written in sorted order, so equal grants write nothing.

### 6.6 The server's own calls and "has a key"

**Server calls with a stored key.** Only one exists: the endpoint test with the stored
key (`EndpointTester.test` → `runEndpointTest` → `listEndpointModels`,
`probeCapabilities`, `endpointRequest`). In vault mode it uses
`createVaultFetch({ socket, ref, origin, onReachability })` behind an `endpointRequest`
variant with the same result and 1 MB cap. A test with a key typed into the form uses
that plaintext, as today. The public catalogs are unchanged.

**"Has a key"**: a marker counts while the vault holds its records or has not answered.

| Reader                                            | Vault-mode behaviour                                                                                                                                            |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProviderConnections.public` `hasSecret`          | marker or plaintext; drives `launchable`                                                                                                                        |
| `ProviderConnections.update` key re-entry         | fires when **either** a plaintext or a marker exists and any slot's origin changes. Today it compares `endpointOrigins`; it becomes a slot → origin comparison. |
| `AssistantModels.resolve`                         | token instead of key; the marker satisfies the OpenRouter key check                                                                                             |
| `WebSearchSettings.perplexityKey` / `get().ready` | per §6.5                                                                                                                                                        |
| `EndpointTester.test`                             | stored key → vault fetch (above)                                                                                                                                |
| `prepareProviderLaunch`                           | receives the token (§6.4)                                                                                                                                       |
| `AccountStore` `hasSecret`                        | stored in `accounts.json`; stays true for a marker                                                                                                              |
| `operations/doctor.js`                            | already counts any secret file, a marker included                                                                                                               |

### 6.7 Move at start, markers, saving

**Markers.** Either plaintext or marker, never both; no `apiKey`, so an older release
reads "no key".

- Connection: `{ "vaultRefs": { "<slot>": "<ref>" } }`.
- Catalog-provider account: `{ "vaultRefs": { "main": "<ref>" } }`. **Call:** the same
  shape for both.
- A key that stays a file for a reason the start found (`host-tls`, `host-unreachable`,
  `outside-limits`) keeps it beside the key: `{ "apiKey": "…", "fileReason": "…" }`.

**Adapter.** One adapter for kind `model-key` over both stores, per the contract in
`ssh/token-backend.js`:

- `markers()`, `markerGroups()` (one group per credential), `plaintext()`, `settle()`
  (no-op for files), `takeIn(ref, secret, record)`;
- **no `commit`**: the move is grouped, like GitHub's (`GithubTokenVault.moveAll`).
- `takeIn` writes `{ apiKey }` back and accepts any record of the credential as the same
  key.
- `plaintext()` leaves out `plain-http` credentials, so they do not count as "left as
  files" (no restart fixes them).

**Move.** In `wireVaultTokens`, under the same barrier lease, after the GitHub move and
before reconciliation. Up to four credentials at once. For each plaintext key that has
no URL-decided reason (`plain-http`):

1. put one record per slot;
2. prove the records by the vault's list (`held`, `refused`, `unproven`, as
   `GithubTokenVault.putAll`);
3. run a **reach check**;
4. commit the marker, or remove the records on failure.

A vault that stops answering ends the run.

- **The reach check.** **Call:** one `GET` through each record, 3 s, on the model-list
  path (OpenRouter `/api/v1/models`, Z.ai `/api/paas/v4/models`, endpoint openai
  `<base>/models`, endpoint anthropic `<base>/v1/models`). Any HTTP status counts as
  reachable; `tls` and `unreachable` give `host-tls` and `host-unreachable`. No validity
  check: providers bill or rate-limit, and validity does not decide storage.

**Save, rotate, edit.**

- New records, proof, reach check, marker switch, then the old records go; a failed write
  removes the new ones.
- An origin change needs the key again (§6.6).
- A vault that does not answer fails the save.

**Earlier plaintext copies** AgentPier wrote, handled at every start in vault mode after
the move:

| Copy                                                                               | Handling                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The two secret files                                                               | become markers                                                                                                                                                                                   |
| `<data>/sessions/<id>.launch.json`                                                 | holds env and the adapter block; the launcher deletes it once read. **Call:** the start's token step deletes every leftover (no launch runs yet under the barrier). Snapshots already skip them. |
| `openclaw.json`                                                                    | recompiled with tokens                                                                                                                                                                           |
| OpenClaw per-agent `models.json`                                                   | `ap-*` entries removed while the gateway is stopped (§6.5)                                                                                                                                       |
| Hermes `.env`                                                                      | recompiled; the gateway restarts once                                                                                                                                                            |
| Runtimes' own backups (`openclaw.json.bak*`, Hermes `backups/`), earlier snapshots | not touched (limit)                                                                                                                                                                              |

### 6.8 Down, restart, mode switch

- **Vault down**: model requests get the door's 502 "The key vault is not reachable."; saves fail with the vault's own 503. No file fallback.
- **Broker not running in vault mode**: setup failed or still retrying
  (`wireGithubVault` `retryStart`). **Call:** a launch, Craft build or agent compile
  that needs a moved key fails with "AgentPier's model access is not available; restart
  AgentPier." (German and English).
- **Broker port**: kept across restarts. A new port logs that running sessions need a
  reload; agents recompile at start.
- **Vault → file mode** (export, then a start in file mode): keys return as plaintext;
  running sessions keep door URLs that no longer work and need a reload (as ADR 0012
  §23).
- **Downgrade**: needs export plus one start in file mode first.

### 6.9 UI and live updates

- **Storage line** per row in **Connections › Provider connections** and on
  catalog-provider accounts, mirroring GitHub's (`CredentialList.jsx` `storageLine`;
  `tokenStorage` texts). A plain line, no badge (decision 4):
  - "Key in the key vault."
  - "Key is a readable file: <reason>."
  - "Key is no longer in the key vault. Edit the connection (account) and enter the key
    again."
  - Fields `keyStorage` (`"vault" | "file" | "missing" | null`) and `keyFileReason` on
    the public records; `null` outside vault mode and for accounts without a
    catalog-provider key.
- **New reason text.** The other reasons reuse GitHub's wording.

  | Reason       | English                                                                     | German                                                                                           |
  | ------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
  | `plain-http` | "the endpoint uses plain HTTP, which the key vault does not send keys over" | "der Endpunkt nutzt unverschlüsseltes HTTP, über das der Schlüsseltresor keine Schlüssel sendet" |

- **Live updates.** Provider connections and accounts reach the browser through the
  `state` topic, which `watchStateWrites` signals on their `save()`. The storage line
  changes on vault changes too, so the backend's `onChange` in `wireVaultTokens` adds
  `services.live?.invalidate("state")` beside `vaultStatusChanged`.
- **Vault notice** (`SshVaultNotice.jsx`): counts include model keys; `plain-http` does
  not count as "left as files".
- **Edit form**: an origin change makes the key required, with a hint.
- **Perplexity** (the probe refused loopback): the web search settings show a
  key field when Perplexity is chosen with a connection whose key is in the vault.

### 6.10 Backups and restore

- Snapshots carry `provider-connection-secrets` as they are, and
  `profiles/<id>/secret.json` sealed through `profile-capture.js`, so markers in vault
  mode. Restore takes both back unchanged (`restore.js` allow-list and
  `profile-allowlist.js`). They work on the same vault; elsewhere they read "no longer
  in the key vault", and the owner enters the key again.
- Restore's "needs a login" list counts a restored marker file as a key, as it does for
  connections. **Call:** no change; the storage line names the missing key.

## 7. Verification plan

1. **Probe first** (done 2026-12-08: loopback refused): OpenClaw Perplexity against a loopback fake.
2. **Unit tests**:
   - door: prefix regex; base-path and dot/`%2e`/`%2f`/`//`/backslash refusals; auth from
     Bearer and `x-api-key`, and removal of that header; grants; caps (429/503); every
     error body;
   - markers and move ordering;
   - reasons;
   - per-CLI wiring: no key in any env, argv or config;
   - every `environment()` caller gets the stated environment;
   - OpenClaw and Hermes output, including byte-stable Hermes tokens across two compiles;
   - the `models.json` scrub.
3. **Through the door, not only the forwarder.** Real vault daemon (unprivileged) +
   broker + door + loopback fake provider:
   - a 6-minute SSE with a 4-minute silence;
   - a non-streamed head at 9 minutes;
   - 100 MiB both ways;
   - 256 parallel streams over 4 holders (64 each), and a 65th stream of one holder → 429;
   - client abort; backpressure;
   - a protocol 4 daemon → `update-needed`.
4. **End to end** (`tests/integration/model-vault-e2e.test.js`, with an `originFor` seam
   as `github-vault-e2e.test.js`):
   - real Claude Code `-p`, Codex `exec` and OpenCode `run` where installed, each
     prepared as AgentPier prepares it, for: OpenRouter, Z.ai, endpoint with its own
     header, adapter route, a catalog-provider account;
   - the same under nono with a network-blocking profile (macOS);
   - vault and server restarts between two calls;
   - vault down → readable error;
   - a sweep of the data directory, logs, env and CLI config files for the key.
5. **Agents**: compile tests always. When the pinned runtimes are installed, one OpenClaw
   and one Hermes turn through the door, plus the `models.json` key check.
6. **Manual (owner)**: one real turn per provider kind, including long reasoning turns to
   confirm the §6.1 bounds.

## 8. Limits and unknowns (ranked)

1. **Use is not protected.** A non-sandboxed process of the same user can still:
   - read `<data>/github-broker/access.json` and use every holder's grants through the
     door;
   - read the markers' refs and send requests with any record through the vault's
     forwarder socket (ADR 0011/0012 Limits);
   - on Linux, a sandboxed one can too, for the socket.

   What this step prevents is **reading the key**: it can no longer be copied out and
   used elsewhere or after AgentPier stops. AGENTPIER-531 tracks the rest. Document in
   ADR 0013.

2. **Vendor keys of managed accounts stay readable** (decision 1). Document as a limit.
3. **Real silence and head times** are unmeasured: owner check (§7.6); raise bounds if
   anything is cut.
4. **Perplexity copy** (the probe refused loopback): one readable copy in the web
   search settings and `openclaw.json`. Document.
5. **One vault process carries all model streams**, and every request opens a new TLS
   connection: measure the added latency in §7.6 (expect about 50–150 ms); document.
6. **Copies outside AgentPier's rewrite**: runtime backups, old snapshots, shell
   history. Document; recommend renewing keys.
7. **Linux nono**: `--open-port` opens the port on every address (ADR 0012 Limits).
   Document.
8. **Oversized requests** surface as EPIPE in Node clients, not a readable 413. Rare at
   128 MiB; accept.

## 9. Settled by the plan

Module boundaries, the launch-description swap helper, retain predicates, the move order
relative to the GitHub move, the `models.json` cleanup site and the snapshot handling are
fixed in `docs/superpowers/plans/2026-12-08-model-keys-in-vault.md`. Follow-up ticket:
Perplexity through the door (OpenClaw keeps a copy for now).
