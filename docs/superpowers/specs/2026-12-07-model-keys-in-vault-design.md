# Model API keys in the key vault, used through a model door — design

Date: 2026-12-07. Status: approved approach (owner), design for planning; revised after a
builder check. Part of AGENTPIER-526. Builds on
[ADR 0011](../../adr/0011-http-tokens-in-the-vault.md) (HTTPS forwarder, token records,
move at start) and [ADR 0012](../../adr/0012-github-tokens-in-the-vault.md) (GitHub
broker, access tokens, holders).

The resulting ADR 0013:
- amends ADR 0012 decision 6 (the broker also serves model holders) and decision 19 (the
  model door has its own error answers);
- overrides ADR 0011's out-of-scope list for "provider and account keys".

Items marked **Call:** are the author's decisions, not the owner's; the owner should check
them.

## Open questions (owner), each with a recommendation

1. **Anthropic account API keys behind a loopback `ANTHROPIC_BASE_URL`.**
   - Claude Code treats a non-Anthropic base URL as a third-party gateway.
   - Seen in the spike: with `ANTHROPIC_BASE_URL=http://127.0.0.1:…` Claude Code 2.1.337
     still sent its full beta set (`claude-code-20250219`, `interleaved-thinking`,
     `context-management`, `advanced-tool-use-2025-11-20`, `effort`, …) and worked.
   - **Unverified**:
     - whether MCP tool search, 1M-context selection and server tools (web search, web
       fetch) behave as with the first-party host;
     - whether Claude Code's own calls to `api.anthropic.com` (telemetry; 5–6 CONNECTs per
       run in the spike) carried the key.
   - The spike did not inspect request bodies for tool definitions.
   - Options:
     - (a) verify with a real Anthropic test key before these keys move;
     - (b) move them now;
     - (c) keep them files with their own reason (`anthropic-account`) until verified.
   - **Recommendation: (a).** The plan's second task, after the Perplexity probe, is a
     short owner-run check with a test key. If it shows a loss, fall back to (c).
2. **Codex with an OpenAI account API key.** It stays a file in this step (reason
   `codex-account`, §6.2).
   - Option: a custom provider with `requires_openai_auth=true`. It worked against the fake
     with no WebSocket attempt; feature parity with the built-in provider is unproven.
   - **Recommendation:** a follow-up ticket with an owner-run real-OpenAI check.
3. **Perplexity web search** (OpenClaw).
   - The plan's first task probes OpenClaw's Perplexity search against loopback. If the
     runtime's SSRF guard refuses it, Perplexity keeps an OpenRouter key in the runtime
     config, as a documented limit.
   - Open: does that connection then stay a file as a whole? The flow problem: selecting
     Perplexity with a connection whose key is already in the vault. The server cannot
     read the key back to write it into the config, so the owner would have to enter the
     key again.
   - **Recommendation:** the settings page asks for the key once more when Perplexity is
     selected in vault mode, and stores that copy only in the runtime config. The
     connection itself stays in the vault, so sessions and other agents stay covered.
4. **Request total time and body limit for model records.**
   - Evidence: the spike measured streaming, idle and head deadlines (§3), not total
     durations. The current bounds are 30 min (default) and 6 h (github). No model turn
     longer than a few minutes was observed.
   - **Recommendation:** 1 h total and 128 MiB per direction. 3 h is also defensible for
     long agentic outputs on slow providers. Revisit after the owner-run checks.

Accepted without asking, as a Call: a network-blocking sandbox profile reaches its model
through the door (§6.4).

## 1. Intent

In vault mode, model API keys are still plaintext that every process of the AgentPier user
can read, sessions and agents included:

- **Provider connection keys** (OpenRouter, Z.ai, Z.ai Coding Plan, custom endpoints):
  `<data>/provider-connection-secrets/<id>.json = { apiKey }`
  (`providers/provider-connections.js:67,184,222`).
- **Managed account API keys** in `<data>/profiles/<id>/secret.json = { apiKey }`
  (`accounts/account-store.js:222,262`). These are either the CLI vendor's key, or an
  OpenRouter/Z.ai key on an account with a catalog provider (`account-store.js:211,
  251-264`).
  - This folder is **granted read/write to the account's sandboxed sessions**
    (`account-store.js:476-477`).
  - Codex also keeps `<profile>/codex/auth.json` (`clis/codex/profile.js:39-52`).

The keys reach session environments, the adapter, `openclaw.json`, OpenClaw's per-agent
`models.json`, and Hermes `.env` files. A tricked session or agent can read a key and spend
on it from anywhere.

After this step, in vault mode:
- no session, agent or CLI holds a model key;
- each gets a loopback base URL and a per-holder **access token**;
- a **model door** in the broker checks the token and forwards through the vault's
  forwarder, and the vault adds the key.

## 2. Goals, non-goals, anti-goals

**Goals.** All in one step:
- sessions of Claude Code, Codex and OpenCode, for provider-connection keys and managed
  account keys (vendor and catalog-provider keys);
- adapter routes;
- the Craft builder;
- agents: OpenClaw providers; Hermes model, mixture, PDF and web search;
- the server's own calls with these keys.

The only exceptions:
- **Codex + OpenAI account API key**;
- Anthropic account keys, pending open question 1;
- the OpenClaw Perplexity copy, pending open question 3.

Owner rules:
- one vault mode for every kind it can hold, with no switch per kind;
- keys move at server start;
- sessions started before the move keep their environment key until reloaded (the docs
  recommend renewing the key);
- a down vault gives a clear error and never a fallback to a file;
- the PR merges only on the owner's word.

**Non-goals:** OAuth logins; CLI subscription logins; MCP header secrets; the secrets store;
method/path rules per key; protecting use against same-user processes (AGENTPIER-531);
WebSocket forwarding; budgets per holder beyond a fixed cap; Brave and Deepgram keys.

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
  - Claude Code: `ANTHROPIC_BASE_URL` (base path kept), with `ANTHROPIC_AUTH_TOKEN` (Bearer)
    or `ANTHROPIC_API_KEY` (`x-api-key`); also gateway model discovery (`GET <base>/v1/models`).
  - Codex: `model_providers.<id>.base_url` with `env_key`, `auth.command` or `env_http_headers`.
  - OpenCode: `provider.<id>.options.baseURL` for built-in (`openai`, `openrouter`,
    `zai-coding-plan`) and custom (`@ai-sdk/openai-compatible`, `@ai-sdk/anthropic`) providers.
- **Refusing other hosts broke nothing**: `api.anthropic.com` (Claude telemetry);
  `github.com`, `chatgpt.com`, `ab.chatgpt.com` (Codex); `models.opencode.ai`,
  `registry.npmjs.org` (OpenCode).
- **Codex built-in `openai` provider**:
  - `OPENAI_BASE_URL` is ignored and `-c openai_base_url` works.
  - It always tries a Responses WebSocket first (7 attempts, about 8 s), then falls back
    to HTTP.
  - No config switch stops this.
  - A custom provider with `requires_openai_auth=true` reads `auth.json` and never tries
    WebSocket.
- **End to end**: CLI → prototype door → `forwardExchange` → real vault daemon → fake
  provider worked for all three CLIs. The provider saw only the vault-added key; a wrong
  token got 401.
- **Forwarder under model load** (real daemon, default bounds):

  | Test | Result |
  |---|---|
  | SSE, 30 s | 1 ms lag |
  | Gap of 55 s | survived |
  | Gap of 70 s | cut at 60 s |
  | Non-streamed answer, head at 125 s | 504 at 120 s |
  | 20 MiB POST | passed |
  | 70 MiB POST | refused (client saw EPIPE) |
  | Response body | cut at 64 MiB |
  | Client abort | propagated |
  | Paused reader | backpressure reached upstream |
  | 40 parallel streams | 32 OK, 8 `busy` |
  | Upgrade request | 400 |
- **Agents (source only)**:
  - OpenClaw `models.providers.<id>.baseUrl`/`apiKey` take any URL; loopback endpoints
    already work (`assistants/assistant-provider-endpoint.js:8-19`).
  - OpenClaw's Perplexity call goes through `withTrustedWebToolsEndpoint` (SSRF guard
    without `dangerouslyAllowPrivateNetwork`), so loopback is likely refused.
  - Hermes `provider: openrouter` + `base_url` is a documented mirror path that keeps the
    OpenRouter key selection (Hermes 0.23.5 `hermes_cli/runtime_provider_backends.py:
    134-150`).

## 4. Constraints that bite

- **File size**: at most 600 lines per file. `server/app.js` (595) and
  `application/services.js` (599) must not grow. New wiring lives in its own module,
  called from `application/vault-token-wiring.js` (252).
- **Translations**: German and English with matching keys; `npm run i18n:confirm`; commit
  the `translation-lock.json` files; reactive messages from `web/lib/i18n/messages/`.
  Exercise the changed UI in both languages.
- **Docs in the same PR**:
  - ADR 0013;
  - `docs/coding-clis.md`, `docs/providers.md`, `docs/assistant-model-connections.md`,
    `docs/agents.md`, `docs/sandbox.md`, `docs/ssh-access.md`, `docs/backups.md`,
    `docs/operations.md`, `docs/architecture.md` (key vault and live channel),
    `docs/installation.md`;
  - README and README.de where they mention the key vault;
  - delete this spec before the PR.
- **CLI versions**: raise Codex `minVersion` from 0.173.0 to **0.174.0**, the version the
  wiring was verified with (`clis/codex/definition.js:15`; table in `docs/cli-updates.md`),
  unless the plan verifies 0.173.0. Claude Code (2.1.337) and OpenCode (1.19.6) already
  sit at the verified versions.
- **Tests**: never real logins, keys, an installed vault, the default tmux server or port
  4380. Use `tests/helpers/vault-daemon-fixture.js` and `vault-forwarder-fixture.js`.
- **Live updates**: per AGENTS.md (§6.9).

## 5. Approaches

1. **Model door in the existing broker — chosen by the owner.** It reuses:
   - `AccessTokens` (`github-broker/access-tokens.js`): `issue` 69-78, `resolve` 80-85,
     `revoke` 92, `retain` 102;
   - `forwardExchange` (`github-broker/vault-exchange.js:191-221`);
   - the persisted loopback port (`github-broker/github-broker.js:107-201`);
   - the nono `openPorts` grant (`nono/nono-launch.js:132-192`).

   One more route; it covers sessions, adapters, the Craft builder and agents.
2. **The agents' runtime proxy** (`model-logins/runtime-proxy.js`). Rejected: `apx1`
   credentials can only be revoked all at once (`rotate`, 121-124); its HMAC master key is
   itself a file (`model-logins/proxy.json`, 74-86); it buffers bodies (`readBody`,
   33-42).
3. **The per-session adapter process.** Rejected: the key sits in its memory (it arrives in
   the IPC start message, `adapter-supervisor.js`); one more process per session; it does
   not cover agents or native routes.

## 6. Design

### 6.1 Vault: one record kind `model-key` (protocol 5)

- **One kind** for both stores. One token-store adapter spans provider connections and
  accounts (§6.7). Its `markers()` throws when either store cannot be read, so the
  ADR 0011 reconciliation then keeps every `model-key` record.
- **Bounds** in `limits.kinds["model-key"]` (`vault/forwarder.mjs:40-46`; the kind is its
  own budget, `:409-413`):

  | Bound | Today (default) | `model-key` | Why |
  |---|---|---|---|
  | `maxRequests` | 32 shared | **256** | 40 streams already hit `busy`; sub-agents × sessions × agents each hold a slot for minutes. |
  | `idleMs` | 60 s | **300 s** | A 70 s gap was cut. Reasoning models can be silent for minutes. The adapter allows 240 s upstream idle (`adapter-runtime/adapter-server.js:68`). |
  | `headersMs` | 120 s | **600 s** | A head at 125 s got a 504. Non-streamed calls (compaction, Hermes auxiliary and mixture) and Anthropic non-streaming run up to 10 min. |
  | `requestMs` | 30 min | **open question 4** (recommend 1 h) | Not measured. |
  | `maxBodyBytes` | 64 MiB | **open question 4** (recommend 128 MiB) | 20 MiB passed; 64 MiB was the response cut. Anthropic caps requests at 32 MB. |
  | `maxConnections` (instance) | 128 | **416** | 32 + 64 (github) + 256 + 64 room for management and refusals. |
  | connect, client head | 10 s | unchanged | |

- **Protocol 5.** Bump `protocolVersion` (`vault/agent-server.mjs:31`) and add
  `kindProtocol["model-key"] = 5` (`ssh/token-backend-vault.js:24-26`). A protocol 3 or 4
  vault keeps serving the other kinds; model keys stay files with `update-needed`
  (`fileReasonFor`, `:109-115`).
- **Placement**: header placement (ADR 0011 §2), one record per origin.

  | Key | Header name | Prefix |
  |---|---|---|
  | Anthropic | `x-api-key` | `""` |
  | OpenAI, OpenRouter, Z.ai, endpoint without own header | `authorization` | `"Bearer "` |
  | Endpoint with its own header (`endpoint.authHeader`, the only one an endpoint has; `providers/launch-description.js:24`) | that header, lowercased | `""` |

  The vault drops any client header of the placement's name (`forwarder.mjs:371-374`).
- **Binding**: origin only. Base paths travel in the request path; endpoint URLs carry no
  query, hash or user info (`providers/endpoint-config.js:89-92`).

### 6.2 What moves, origins, what stays a file

**Moves.** Every slot has an origin and placement:

| Credential | Slot | Origin | Placement |
|---|---|---|---|
| Provider connection, OpenRouter | `main` | `https://openrouter.ai` | Bearer |
| Provider connection, Z.ai / Coding Plan | `main` | `https://api.z.ai` | Bearer (`provider-definitions.js:7-51`) |
| Provider connection, endpoint | `anthropic` | origin of `anthropicBaseUrl` | own header or Bearer |
| Provider connection, endpoint | `openai` | origin of `openaiBaseUrl` | own header or Bearer |
| Account with a catalog provider (any CLI) | `main` | that provider's origin | Bearer |
| Claude account, Anthropic key | `main` | `https://api.anthropic.com` | `x-api-key` (open question 1) |
| OpenCode account, OpenAI key | `main` | `https://api.openai.com` | Bearer |

- Each endpoint slot exists only when that base URL is set.
- Accounts that use a connection (`account.internal.connectionId`, `account-store.js:
  171-175`) use the connection's records.

**Stays a file**, with a reason shown per connection or account (§6.9):

| Reason | When |
|---|---|
| `update-needed` | vault older than protocol 5 |
| `no-forwarder` | the vault serves no forwarder |
| `proxy-or-ca` | the server routes through a proxy or trusts its own CA (`ownNetworkSettings`, `token-backend-vault.js:28-34`) |
| `outside-limits` | key outside the vault's secret limits |
| `plain-http` (new) | **any** `http:` endpoint origin, loopback included. A session could listen on a free loopback port and receive the key from the vault; decided from the URL before any put. |
| `host-tls` | the reach check (§6.7) finds a private CA |
| `host-unreachable` | the reach check cannot reach the host |
| `codex-account` (new) | Codex account with an OpenAI API key: the built-in provider is WebSocket-first and the vault refuses upgrades |
| `anthropic-account` (new, only if open question 1 ends with (c)) | |

Codex accounts with a catalog-provider key are **not** in `codex-account`. They launch
through a custom provider today and move normally.

### 6.3 The model door

**Where.** A request handler on the broker's listener, `127.0.0.1:<port>`
(`github-broker.js:159-201`), which today hands every plain request to the MCP door
(`:161-168`). **Call:** dispatch by path prefix: `/model/` to the new
`github-broker/model-door.js`, everything else unchanged.

**Socket timeout.** The listener's `server.timeout` is the MCP door's 300 s
(`github-broker.js:169`; `mcp-door.js:25-31`). For a `/model/` request the door sets
`req.socket.setTimeout(660_000)`: the vault's 600 s head deadline plus a margin. A late
head or a silent stream is thus ended by the vault's bounds, not the listener's.
**Call:** 660 s.

**URL shape.** `http://127.0.0.1:<port>/model/<c|a>-<id>/<slot>` followed by the upstream
base path.
- The prefix must match
  `^/model/(c|a)-[A-Za-z0-9_-]{1,64}/(main|anthropic|openai)(/|\?|$)`.
- The door strips the prefix and checks the rest:
  - It must start with the slot's configured base path (for example `/api/v1` for
    OpenRouter on Codex), compared per path segment. **Call:** the base path of every
    launch form of that slot is allowed, e.g. `/api` and `/api/v1` for OpenRouter.
  - It must contain no `.` or `..` segment (also `%2e`), no `%2f`, no `//`, no backslash
    and no `#`. Reuse `dotSegment` and the target checks of `mcp-door.js:41-60`, and add
    `%2f`, which that code does not check.
- Then the request goes to the slot's record with that path and query.
- **Call:** stable slot names rather than refs, so rotating a key changes no URL a running
  session holds.

**Auth.**
- The access token arrives as `Authorization: Bearer <t>` or as `x-api-key: <t>` (Claude
  with `ANTHROPIC_API_KEY`).
- The door resolves it (`AccessTokens.resolve`, `access-tokens.js:80-85`) and deletes
  **whichever header carried it** before forwarding. `forwardExchange` already drops
  `authorization`, `cookie` and `proxy-*` (`vault-exchange.js:22-31, 79`).
- `grants.models` lists the `<c|a>-<id>` values a holder may use.
- It refuses browsers (`Origin` or `Sec-Fetch-Site` present, as
  `model-logins/runtime-proxy.js:166-168` does).
- Methods: GET, HEAD, POST, PUT, PATCH, DELETE.

**Holders.** Prefix `model:`, so the GitHub gh-socket logic (`ghHolder`,
`github-broker.js:29`) and the GitHub retain (`repositories/github-vault-launch.js:
120-131`) never touch them.

| Holder | For | Issued | Revoked / retained |
|---|---|---|---|
| `model:session:<sessionId>` | the CLI and its adapter (the adapter runs in the session's launcher, same trust) | at launch and reload | at session end, where GitHub revokes (`repositories/github-credentials.js:457,565`) |
| `model:craft:<childId>` | the Craft builder child (`craft/rebuild-children.js:107`) | at spawn | at its exit |
| `model:openclaw` | the one OpenClaw gateway, granted every connection compiled into `openclaw.json` | at compile | at compile, when grants change |
| `model:hermes:<agentId>` | one Hermes agent | at compile | when the agent goes |

- **Why one OpenClaw holder is acceptable:** every OpenClaw agent runs in one gateway
  process with one `openclaw.json`, and providers are shared per connection and model
  (`assistant-models.js:135-147`). Any agent there can already read the whole config, so
  per-agent tokens would separate nothing.
- `issueToken` (`github-broker.js:220-224`) is widened to `^model:`.
- At start, a retain keeps `model:session:*`, `model:craft:*` and `model:hermes:*` only
  for sessions, children and agents that exist.

**Forwarding and answers.**
- The door calls `forwardExchange({ socket, ref, req, res: null, path })`. It relays the
  head with `relayResponse`, or writes its own error (**not** the GitHub texts of
  `vault-exchange.js:34-43`).
- **One error body for every client:**
  `{"type":"error","error":{"type":"<code>","message":"<text>"}}`. OpenAI-style SDKs read
  `error.message`/`error.type`, Anthropic-style SDKs read `type:"error"` plus `error.*`.

| Condition | Status | `error.type` | Message (English, server-side) |
|---|---|---|---|
| missing or unknown token | 401 | `authentication_error` | "AgentPier model access: invalid access token." |
| credential not granted | 403 | `permission_error` | "This session may not use this connection." |
| bad prefix, slot or path | 404 | `not_found_error` | "Unknown model route." |
| holder over its cap | 429 | `rate_limit_error` | "Too many model requests at once from this session; retry in a few seconds." (+ `retry-after: 2`) |
| door full | 503 | `overloaded_error` | "AgentPier's model access is busy; retry shortly." |
| vault unreachable | 502 | `api_error` | "The key vault is not reachable." |
| record missing (`unknown-token`) | **502** | `api_error` | "The key for this connection is no longer in the key vault. Enter it again in AgentPier." |
| `busy` | 503 | `overloaded_error` | as door full |
| `timeout` | 504 | `api_error` | "The provider did not answer in time." |
| `too-large` | 413 | `request_too_large` | "The request is too large for the key vault." |
| `unreachable`, `tls`, `reflected`, other | 502 | `api_error` | "The provider could not be reached through the key vault." |

  The provider's own answers pass on unchanged. A failure after the answer head cuts the
  connection.

**Limits.**
- At most **64** concurrent model requests per holder (429) and **256** for the door
  (503), matching the vault budget.
- The listener's `maxListenerConnections` goes from 512 to **1024** (`mcp-door.js:30`).
- The server's own calls (§6.6) go straight to the vault and share its 256 budget, outside
  the door's counts.

**Logging.** One line per refusal or failure: holder kind, credential kind (`connection`
or `account`), upstream host and code. Never a token, key, path, query, header or body.
Successful requests are not logged.

### 6.4 Wiring per CLI (vault mode, key in the vault)

**Call:** vault mode changes the launch inputs, not the CLI drivers:
- `launchDescription` gets door URLs in `endpoints.*` and `auth.header = null`;
- `secret.apiKey` becomes the holder's token `T`.

Then `providerEnvironment` (`providers/provider-environment.js:24`), `adapterBlock`
(`providers/adapter-launch.js:44`), `endpointCodexLaunch` (`endpoint-launch.js:19`) and
`endpointOpenCodeLaunch` (`:129`) produce the right output unchanged:
- `ANTHROPIC_CUSTOM_HEADERS` disappears (`clis/claude/provider.js:34-35`);
- Codex `env_http_headers` disappears (`endpoint-launch.js:33-35`);
- OpenCode's custom-header branch disappears (`:138-148`).

New code is needed only for two cases: accounts without a provider, and OpenCode catalog
base URLs. All loopback launches get `withLoopbackNoProxy` (`adapter-launch.js:26-33`).
`D` = door base for the credential and slot.

| CLI and case | Before | After |
|---|---|---|
| Claude, Anthropic account | `ANTHROPIC_API_KEY=<key>` (`account-store.js:320`) | `ANTHROPIC_BASE_URL=D`, `ANTHROPIC_AUTH_TOKEN=T`, `ANTHROPIC_API_KEY=""` (if open question 1 allows) |
| Claude, catalog / endpoint | base URL = provider; `ANTHROPIC_AUTH_TOKEN=<key>` or custom header | base URL = `D` + base path, `ANTHROPIC_AUTH_TOKEN=T` |
| Codex, catalog | `OPENROUTER_API_KEY`/`ZAI_API_KEY=<key>`, `base_url` provider | same env = `T`, `base_url = D/api/v1` |
| Codex, endpoint | `AGENTPIER_ENDPOINT_API_KEY=<key>` | same env = `T`, `base_url` = door, `env_key` |
| Codex, OpenAI account | `auth.json` | unchanged (`codex-account`) |
| OpenCode, catalog | env key; base URL from models.dev | env = `T`, `provider.<id>.options.baseURL = D + path` |
| OpenCode, endpoint | `{env:AGENTPIER_ENDPOINT_API_KEY}` | same reference = `T`, `baseURL` = door |
| OpenCode, OpenAI account | `OPENAI_API_KEY=<key>` | `OPENAI_API_KEY=T`, `OPENCODE_CONFIG_CONTENT` with `provider.openai.options.baseURL = D/v1` and the model entry |

- **Call: Bearer for Claude accounts.** AgentPier detects Claude's "Detected a custom API
  key" dialog (`requests/claude-startup-prompts.js:66-84`), which appears for a new
  `ANTHROPIC_API_KEY`. With a per-session token it would appear on every new session;
  `ANTHROPIC_AUTH_TOKEN` avoids it.
- **Call:** add the OpenCode catalog base paths to `providers/provider-definitions.js`:
  `openrouter` `/api/v1`, `zai` `/api/paas/v4`, `zai-coding-plan` `/api/coding/paas/v4`.
  Confirm them against models.dev when building.
- **Call:** do not set `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. Unless open question 1
  shows that Claude's direct `api.anthropic.com` calls need the key, they get at most a
  token that is useless elsewhere.
- **Call:** the OpenCode account launch writes its model entry. Without it a
  network-blocked OpenCode hangs before its first request when models.dev is unreachable
  (seen in the spike).
- **Adapter routes**: `upstream.baseUrl` = door URL, `upstream.apiKey = T`,
  `authHeader = null`. `policyLookup` allows loopback http (`endpoint-address.js:73,
  83-90`), so the key leaves the adapter's IPC config and `launch.json`.

**Other consumers of `accounts.environment()`.** Verified per caller:
- **Craft builder** (`craft/rebuild-children.js:107`): runs a model client, so it gets the
  vault-mode environment with the `model:craft:<childId>` token.
- **No model call, so no token.** In vault mode they get the environment without any key
  or token (key variables empty):
  - slash-command discovery (`chat/slash-command-service.js:69`, scans files);
  - history readers (`chat/provider-history.js:59`, `chat/chat-source-watch.js:24`);
  - native-session process checks (`sessions/native-session-runtime.js:15`,
    `native-session-process.js:160`);
  - plugin and extension stores (`plugins/plugin-store.js:84`,
    `extensions/extension-store.js:52`);
  - `cli-profiles/configuration.js:12`;
  - MCP login and status runs (`mcp-servers/cli-oauth-status.js:132`,
    `codex-mcp-logins.js:215`);
  - account transfer (`application/session-account-transfer.js:109-110`, home paths);
  - create-time (`providers/connection-profile.js:32`, `account-store.js:231`);
  - auth status (`accounts/auth-status.js:83`), which skips accounts with a key or
    provider anyway (`:28`).

**Sandbox.** Every sandboxed launch with a model grant gets the broker port in
`openPorts` (`nono/nono-launch.js:191`); the server cannot tell whether a profile blocks
the network (ADR 0012 §16). **Call** (accepted): a network-blocking profile then reaches
its model through the door.

### 6.5 Agents

**OpenClaw** (`assistants/assistant-models.js:98-160`, `assistant-provider-endpoint.js:
99-135`):
- `baseUrl` = door URL; `apiKey` = token of `model:openclaw`; no `authHeader`/`headers`.
- The marker counts as a key for the "OpenRouter needs a key" check (`:112-114`).
- Recompiled at start after the move (as ADR 0012 §20). The Doctor key withholding
  (`runtimes/openclaw/runtime-doctor.js:58-120`) then handles tokens.

**OpenClaw Perplexity**: open question 3. First plan task: probe it against loopback.

**Hermes** (`runtimes/hermes/hermes-config/`), holder `model:hermes:<id>`:
- OpenRouter: `provider: openrouter` + `base_url: D/api/v1`, `OPENROUTER_API_KEY=T`.
- Endpoint (`model.js:139-171`): door `base_url`, no `extra_headers`,
  `AUXILIARY_AGENTPIER_API_KEY=T`.
- Mixture (`mixture.js:120-140`), PDF (`pdf.js:110-123`), and web plugin `_URL` =
  door URL + `/chat/completions` (`web.js:57-62`): the same, each with its existing env
  name.
- **No restart loop:** `AccessTokens.issue` keeps a holder's token when only the grants
  change (`access-tokens.js:69-78`). The token in `.env` is therefore byte-identical
  across starts and recompiles, and a gateway restarts only when the config really
  changes.
  - **Call:** grants are written in sorted order, so equal grants write nothing.

### 6.6 The server's own calls and "has a key"

**Server calls with a stored key** use
`createVaultFetch({ socket, ref, origin, onReachability })` (`ssh/vault-fetch.js:57`). It
sits behind an `endpointRequest` variant with the same `{ status, json }` result and 1 MB
cap: model list (`endpoint-models.js:54-56`), probes (`endpoint-probe.js:111-117`,
`endpoint-capability-probe.js:192-201`), and a stored-key connection test
(`endpoint-tester.js:62`). A test with a key typed into the form uses that plaintext, as
today. The public catalogs are unchanged.

**"Has a key"**: a marker counts while the vault holds its records or has not answered.

| Reader | Vault-mode behaviour |
|---|---|
| `provider-connections.js:107` `hasSecret` | marker or plaintext; drives `launchable`, which `provider-access.js:32` checks |
| `provider-connections.js:202-209` key re-entry | fires when **either** a plaintext or a marker exists and any slot's origin changes. Today it compares `endpointOrigins` (`endpoint-config.js:258-266`); it becomes a slot → origin comparison. |
| `assistant-models.js:112` | token instead of key; the marker satisfies the OpenRouter key check |
| `web-search-settings.js:26,43` | depends on open question 3; the marker satisfies `ready` only if Perplexity can use the door |
| `endpoint-tester.js:62` | stored key → vault fetch (above) |
| `provider-environment.js:24`, `adapter-launch.js:44`, `endpoint-launch.js:19,129` | receive the token (§6.4) |
| `account-store.js:320` | vault-mode branch (§6.4); `hasSecret` is stored in `accounts.json` and stays true for a marker |
| `operations/doctor.js:283` | already counts any secret file, a marker included |

### 6.7 Move at start, markers, saving

**Markers.** Either plaintext or marker, never both; no `apiKey`, so an older release
reads "no key".
- Connection: `{ "vaultRefs": { "<slot>": "<ref>" } }`.
- Account: `{ "vaultRefs": { "main": "<ref>" } }`. **Call:** the same shape for both.

**Adapter.** One adapter for kind `model-key` over both stores, per
`ssh/token-backend.js:37-52`:
- `markers()`, `markerGroups()` (one group per credential), `plaintext()`, `settle()`
  (no-op for files), `takeIn(ref, secret)`;
- **no `commit`**: the move is grouped, like GitHub's (`GithubTokenVault.moveAll`).
- `takeIn` writes `{ apiKey }` back and accepts any record of the credential as the same
  key.

**Move.** In `wireVaultTokens` (`application/vault-token-wiring.js:188-235`), under the
same barrier lease, after the generic move and beside the GitHub move, before
reconciliation. Up to four credentials at once. For each plaintext key that has no
URL-decided reason (`plain-http`, `codex-account`):
1. put one record per slot;
2. prove the records by the vault's list;
3. run a **reach check**;
4. commit the marker, or remove the records on failure.

A vault that stops answering ends the run.

- **The reach check.** **Call:** one `GET` through the record, 3 s, on the model-list path
  (`/v1/models`, OpenRouter `/api/v1/models`, endpoint `<base>/models`). Any HTTP status
  counts as reachable; `tls` and `unreachable` give `host-tls` and `host-unreachable`. No
  validity check: providers bill or rate-limit, and validity does not decide storage.

**Save, rotate, edit.**
- New records, proof, reach check, marker switch, then the old records go; a failed write
  removes the new ones.
- An origin change needs the key again (§6.6).
- A vault that does not answer fails the save.

**Earlier plaintext copies** AgentPier wrote, handled at every start in vault mode after
the move:

| Copy | Handling |
|---|---|
| The two secret files | become markers |
| `<sessions>/<id>.launch.json` | Holds env and the adapter block (`sessions/session-creation.js:165-185`); the launcher deletes it once read (`server/terminal-launcher.js:41-42`). **Call:** delete leftovers of sessions not running. Snapshots already skip them (`operations/snapshot.js:308`). |
| Codex `auth.json` | Untouched for the OpenAI accounts that stay files. Accounts with a provider never had the key there (`profile.js:44`). |
| `openclaw.json` | recompiled with tokens |
| OpenClaw per-agent `<state>/agents/<id>/agent/models.json` | OpenClaw merges provider entries into it, and its own doctor reads `providers.*.apiKey` there (runtime `doctor-model-catalog-credentials`), so it **can hold keys**. `assistant-models.js:134-138` says offline preparation removes stale connection providers. The plan must find that code, confirm it also drops `apiKey` from current entries (or rewrite them with tokens), and test it against a real runtime. |
| Hermes `.env` | recompiled; the gateway restarts once |
| Runtimes' own backups (`openclaw.json.bak*`, Hermes `backups/`), earlier snapshots | not touched (limit) |

### 6.8 Down, restart, mode switch

- **Vault down**: 502 "The key vault is not reachable." Saves fail. No file fallback.
- **Broker not running in vault mode**: setup failed (`github-vault-wiring.js:120-126`).
  **Call:** a launch, Craft build or agent compile that needs a moved key fails with
  "AgentPier's model access is not available; restart AgentPier." (German and English).
- **Broker port**: kept across restarts. A new port logs that running sessions need a
  reload; agents recompile at start.
- **Vault → file mode** (export, then a start in file mode): keys return as plaintext;
  running sessions keep door URLs that no longer work and need a reload (as ADR 0012 §23).
- **Downgrade**: needs export plus one start in file mode first.

### 6.9 UI and live updates

- **Storage line** per row in **Connections › Provider connections** and on accounts,
  mirroring GitHub's (`web/features/repositories/CredentialList.jsx:12-18`;
  `web/lib/i18n/en/repositories.js:47-60`):
  - "Key in the key vault."
  - "Key is a readable file: <reason>."
  - "Key is no longer in the key vault. Edit the connection (account) and enter the key
    again."
  - Fields `keyStorage` and `keyFileReason` on the public records.
- **New reason texts.** The other reasons reuse GitHub's wording.

  | Reason | English | German |
  |---|---|---|
  | `plain-http` | "the endpoint uses plain HTTP, which the key vault does not send keys over" | "der Endpunkt nutzt unverschlüsseltes HTTP, über das der Schlüsseltresor keine Schlüssel sendet" |
  | `codex-account` | "Codex uses OpenAI API keys only as a file for now" | "Codex nutzt OpenAI-API-Schlüssel vorerst nur als Datei" |
- **Live updates.** Provider connections and accounts reach the browser through the
  `state` topic, which `watchStateWrites` signals on their `save()`
  (`sessions/live-state-topic.js:104-116`). The storage line changes on vault changes too,
  so the backend's `onChange` in `vault-token-wiring.js:243-251` adds
  `services.live?.invalidate("state")` beside `vaultStatusChanged`.
- **Vault notice** (`web/features/ssh/SshVaultNotice.jsx:93-117`): counts include model
  keys. **Call:** `plain-http` and `codex-account` do not count as "left as files" (no
  restart fixes them).
- **Edit form**: an origin change makes the key required, with a hint.

### 6.10 Backups and restore

- Snapshots carry `provider-connection-secrets` as they are (`operations/snapshot.js:
  344-345`; restore allow-list `restore.js:53`), so markers in vault mode. They work on
  the same vault; elsewhere they read "no longer in the key vault".
- The plan checks how `profiles/<id>/secret.json` travels.

## 7. Verification plan

1. **Probes first**:
   - (a) OpenClaw Perplexity against a loopback fake (open question 3);
   - (b) owner-run real-Anthropic check with a test key (open question 1).
2. **Unit tests**:
   - door: prefix regex; base-path and dot/`%2e`/`%2f`/`//`/backslash refusals; auth from
     Bearer and `x-api-key`, and removal of that header; grants; caps (429/503); every
     error body;
   - markers and move ordering;
   - reasons;
   - per-CLI wiring: no key in any env, argv or config;
   - every `environment()` caller gets the stated environment;
   - OpenClaw and Hermes output, including byte-stable Hermes tokens across two compiles.
3. **Through the door, not only the forwarder.** Real vault daemon (unprivileged) +
   broker + door + loopback fake provider:
   - a 6-minute SSE with a 4-minute silence;
   - a non-streamed head at 9 minutes;
   - 100 MiB both ways;
   - 256 parallel streams over 4 holders (64 each), and a 65th stream of one holder → 429;
   - client abort; backpressure;
   - a protocol 4 daemon → `update-needed`.
4. **End to end** (`tests/integration/model-vault-e2e.test.js`, after
   `github-vault-e2e.test.js`, with an `originFor` seam as ADR 0012 §21):
   - real Claude Code `-p`, Codex `exec` and OpenCode `run` where installed, each prepared
     as AgentPier prepares it, for: account key, OpenRouter, Z.ai, endpoint with its own
     header, adapter route;
   - the same under nono with a network-blocking profile (macOS);
   - vault and server restarts between two calls;
   - vault down → readable error;
   - a sweep of the data directory, logs, env and CLI config files for the key.
5. **Agents**: compile tests always. When the pinned runtimes are installed, one OpenClaw
   and one Hermes turn through the door, plus the `models.json` key check.
6. **Manual (owner)**: one real turn per provider kind, including long reasoning turns to
   confirm the §6.1 bounds.

## 8. Limits and unknowns (ranked), and how to settle them

1. **Use is not protected.** A non-sandboxed process of the same user can still:
   - read `<data>/github-broker/access.json` and use every holder's grants through the door;
   - read the markers' refs and send requests with any record through the vault's
     forwarder socket (ADR 0011/0012 Limits);
   - on Linux, a sandboxed one can too, for the socket.

   What this step prevents is **reading the key**: it can no longer be copied out and used
   elsewhere or after AgentPier stops. AGENTPIER-531 tracks the rest. Document in ADR 0013.
2. **Real silence and head times** are unmeasured: owner check (§7.6); raise bounds if
   anything is cut.
3. **Claude Code behind a non-first-party base URL** (open question 1): settled by §7.1b.
   Re-check at each `minVersion` bump.
4. **OpenClaw `models.json` copies** (§6.7): settled by the plan's code search and a
   runtime test.
5. **Perplexity** (open question 3): settled by §7.1a.
6. **One vault process carries all model streams**, and every request opens a new TLS
   connection: measure the added latency in §7.6 (expect about 50–150 ms); document.
7. **Copies outside AgentPier's rewrite**: runtime backups, old snapshots, shell history,
   Claude's earlier API-key approvals in `.claude.json`. Document; recommend renewing
   keys.
8. **Linux nono**: `--open-port` opens the port on every address (ADR 0012 Limits).
   Document.
9. **Oversized requests** surface as EPIPE in Node clients, not a readable 413. Rare at
   128 MiB; accept.

## 9. Left to the builder

- Module boundaries:
  - `github-broker/model-door.js`;
  - a model-key vault store (like `repositories/github-token-vault.js`, ≤ 600 lines);
  - `application/model-vault-wiring.js`, called from `vault-token-wiring.js`;
  - the `endpointRequest` vault variant.
- How vault mode swaps the launch description (one helper next to `launchDescription`).
- Exact retain predicates.
- The move's order relative to the GitHub move.
- The ADR 0013 text and the docs updates.
- Follow-up tickets:
  - Codex OpenAI account key;
  - Perplexity, if it stays in the runtime config;
  - Anthropic accounts, if open question 1 ends with (c).
