# Provider keys in the key vault, used through a model door

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-08

---

## Context

[ADR 0011](0011-http-tokens-in-the-vault.md) put the API tokens that only the AgentPier
server uses into the key vault, and [ADR 0012](0012-github-tokens-in-the-vault.md) did
the same for GitHub tokens, which sessions and agents use through a broker in the
server. The API keys of model providers were still plaintext that every process of the
AgentPier user could read, sessions and agents included:

- **Provider connection keys** (**Connections › Model access**: OpenRouter, Z.ai, Z.ai
  Coding Plan, custom endpoints) in `<data>/provider-connection-secrets/<id>.json`.
- **Catalog-provider account keys**: an OpenRouter or Z.ai key on a managed account in
  `<data>/profiles/<id>/secret.json`. That folder is granted read and write to the
  account's sandboxed sessions.

From there the keys reached the environment of sessions, the adapter's configuration
and the terminal launch file (`<data>/sessions/<id>.launch.json`), OpenClaw's
`openclaw.json` and each OpenClaw agent's `models.json`, and Hermes agents' `.env`
files. A session or agent that was tricked could read a key and spend on it from
anywhere, also after AgentPier stopped.

This decision moves these keys into the vault in vault mode. Sessions, agents, the Craft
builder and the server keep calling their providers, but none of them holds a key: each
gets a loopback **door URL** and an **access token** of its own, a **model door** in the
GitHub broker checks the token, and the vault's forwarder adds the key to the request.
This is part of AGENTPIER-526. It amends ADR 0012 decisions 5, 6, 18 and 19 and replaces
the "provider and account keys" entry of ADR 0011's out-of-scope list.

## Alternatives considered

1. **A model door in the existing broker.** It reuses the broker's loopback port (kept
   across restarts), its access tokens and holders, the streaming exchange through the
   vault's forwarder and the sandbox's `--open-port` grant. One route covers sessions,
   adapter routes, the Craft builder and agents. **Chosen by the owner** (2026-12-07).
2. **The agents' runtime proxy** (`model-logins/runtime-proxy.js`). Rejected: its
   credentials can only be revoked all at once, its signing key is itself a file, and it
   buffers bodies.
3. **The per-session adapter process.** Rejected: the key would sit in its memory, it
   adds a process per session, and it covers neither agents nor native routes.

Before the design was fixed, a spike ran Claude Code 2.1.337, Codex 0.174.0 and
OpenCode 1.19.6 against a loopback plain-HTTP fake provider with a placeholder key:

- All three accept an `http://127.0.0.1` base URL and a placeholder key: Claude Code
  through `ANTHROPIC_BASE_URL` with `ANTHROPIC_AUTH_TOKEN` (the base path is kept),
  Codex through `model_providers.<id>.base_url` with `env_key`, OpenCode through
  `provider.<id>.options.baseURL`, for its built-in and its custom providers.
- Refusing every other host broke nothing (Claude's telemetry, Codex's and OpenCode's
  own hosts).
- The chain CLI → door → forwarder → vault daemon → provider worked for all three; the
  provider saw only the key the vault added, and a wrong token got 401.
- Through the forwarder's defaults of ADR 0011, a 70-second gap in a stream was cut at
  60 seconds, an answer head at 125 seconds got a 504, a 70 MiB body was refused and of
  40 parallel streams 8 got `busy`. These numbers set the bounds of decision 2.
- OpenClaw 2026.11.13 writes each agent's `models.json` in merge mode and keeps every
  provider entry already in it, key included, after `openclaw.json` drops it.
- OpenClaw's Perplexity plugin sends its calls through an SSRF guard that refuses
  `127.0.0.1` and `localhost`; no configuration lifts it (probe, 2026-12-08).

## Decision

1. **Same mode, no switch.** In vault mode the keys of provider connections and the
   catalog-provider keys of accounts go into the vault, automatically, like the tokens
   of ADR 0011 and ADR 0012. File mode is unchanged, byte for byte.
2. **Record kind `model-key` and its bounds.** A key is stored as records of kind
   `model-key`. The forwarder gives the kind bounds of its own
   (`forwarderLimits.kinds["model-key"]` in `vault/forwarder.mjs`), with its own budget:
   - 256 forwarded requests at once per instance;
   - 300 seconds without traffic (idle) instead of 60;
   - 600 seconds from the end of the request body to the answer's head instead of 120;
   - 1 hour per request instead of 30 minutes (owner);
   - 128 MiB per body in each direction instead of 64 MiB (owner).

   The 10-second connect limit and the 10 seconds for the client's request head apply
   as before. The forwarder socket accepts 416 connections per instance instead of 128
   (32 + 64 + 256 for the three budgets and 64 for management requests and refusals).
   **Amends ADR 0012 decision 5.**

3. **Protocol 5.** The vault daemon reports protocol 5 and the server requires it
   (`VAULT_PROTOCOL`). Only kind `model-key` needs it (`kindProtocol` in
   `token-backend-vault.js`): a vault of protocol 3 or 4 keeps serving the kinds it
   already serves, while model keys stay files with the reason `update-needed` and the
   SSH settings say the vault needs an update.
4. **Shortest key: 8 characters.** The forwarder's reflected-secret check looks for the
   key in every answer header; a very short key (the dummy key of a local endpoint)
   would match by chance and fail every answer. A key shorter than 8 characters stays a
   file with `outside-limits`, like every key outside the vault's secret limits.
5. **Slots and origins.** A credential has one record per **slot**, each bound to one
   origin (scheme, host and port; base paths travel in the request path):

   | Credential                                       | Slot        | Origin                  | Placement                      |
   | ------------------------------------------------ | ----------- | ----------------------- | ------------------------------ |
   | Connection, OpenRouter                           | `main`      | `https://openrouter.ai` | `authorization: Bearer …`      |
   | Connection, Z.ai or Z.ai Coding Plan             | `main`      | `https://api.z.ai`      | `authorization: Bearer …`      |
   | Connection, endpoint with an Anthropic base URL  | `anthropic` | that URL's origin       | the auth header, else `Bearer` |
   | Connection, endpoint with an OpenAI base URL     | `openai`    | that URL's origin       | the auth header, else `Bearer` |
   | Managed account with its own OpenRouter/Z.ai key | `main`      | that provider's origin  | `authorization: Bearer …`      |

   An endpoint's own auth header (for example `api-key`) is placed as that header,
   lowercased, with no prefix. The vault drops any client header of the placement's
   name. An account that uses a connection has no key of its own and uses the
   connection's records. Credentials are named `c-<id>` (connections) and `a-<id>`
   (accounts).

   The secret file then holds a **marker**, `{ "vaultRefs": { "<slot>": "<ref>" } }`,
   the same shape for connections and accounts, and no `apiKey` member, so a release
   before this decision reads it as "no key". A key that stays a file for a reason the
   save or the start found keeps that reason beside it:
   `{ "apiKey": "…", "fileReason": "…" }`.

6. **`plain-http`.** An endpoint with any `http:` base URL, loopback included, keeps its
   key as a file with the reason `plain-http`, decided from the URL before anything is
   put. A session could listen on a free loopback port and receive the key from the
   vault. No restart changes that, so the start's move skips such a connection and the
   vault notice does not count it among the keys left as files.
7. **The model door.** A request handler on the broker's loopback listener
   (`server/features/github-broker/model-door.js`): requests whose path starts with
   `/model/` go to it, every other request to the MCP door as before. **Amends ADR 0012
   decision 6** (the broker also serves model holders).
   - **URL shape**:
     `http://127.0.0.1:<broker port>/model/<c|a>-<id>/<main|anthropic|openai>` followed
     by the upstream base path, for example `…/model/c-<id>/main/api/v1` for OpenRouter.
     Slot names, not refs, so a rotated key changes no URL a running session holds.
   - **Auth**: the access token arrives as `Authorization: Bearer <token>` or as
     `x-api-key: <token>`. Neither header travels on. The broker's exchange
     (`vault-exchange.js`) also drops `Authorization`, `Cookie` and `Proxy-*`; the
     vault's forwarder drops hop-by-hop headers, `Host`, `Expect`, `Content-Length`,
     `Accept-Encoding` and its own control header, and replaces any header of the
     placement's name with the key. The holder's grant `models` lists the
     credential names it may use.
   - **Check order**, each refusal answered at once:
     1. a browser (`Origin` or `Sec-Fetch-Site` present): 403;
     2. a method other than GET, HEAD, POST, PUT, PATCH or DELETE: 404;
     3. the raw request target: the prefix must match
        `^/model/(c|a)-[A-Za-z0-9_-]{1,64}/(main|anthropic|openai)(/|\?|$)`, and the
        rest's path may hold no `.` segment and no segment that starts with `..` (also
        percent-encoded), no `;` or `%3b` (no provider API uses path parameters, and
        `..;/` climbs on some servers), no `%2f`, `%5c`, `//`, backslash or `#`: else
        404;
     4. the token: missing, unknown, or not a `model:` holder's: 401;
     5. the grant: a credential name the holder is not granted: 403;
     6. the route: a slot the credential does not have, or a path outside the slot's
        base paths (compared per segment; every launch form of the slot is allowed, for
        example `/api` and `/api/v1` for OpenRouter): 404;
     7. the holder's cap of 64 requests at once: 429 with `retry-after: 2`;
     8. the door's cap of 256 requests at once: 503;
     9. a marker that names no ref for the slot, a ref the vault does not hold, or a
        record the vault's last list does not show as kind `model-key` bound to the
        slot's origin and placement: 502 (record missing). The vault daemon forwards a
        record to its own origin with its own secret whatever its kind; only the marker
        ties a record to a slot, and an account's marker sits in a folder its sandboxed
        sessions may write. A vault that has not listed its records yet is asked once;
        when it does not answer: 502 (vault not reachable);
     10. otherwise the request goes through the vault's forwarder with the slot's record.

     A caller without a valid token, or without a grant for a name, cannot learn whether
     a credential or a slot exists: the token and the grant are checked before anything
     stored is looked up.

   - **Answers.** The provider's own answers pass on unchanged; a failure after the
     answer head cuts the connection. Every refusal has one JSON body that OpenAI- and
     Anthropic-style SDKs both read,
     `{"type":"error","error":{"type":"<code>","message":"<text>"}}`:

     | Condition                                       | Status | `error.type`           | Message                                                                                   |
     | ----------------------------------------------- | ------ | ---------------------- | ----------------------------------------------------------------------------------------- |
     | browser                                         | 403    | `permission_error`     | "Browsers may not use AgentPier's model access."                                          |
     | method, prefix, path, slot or base path         | 404    | `not_found_error`      | "Unknown model route."                                                                    |
     | token                                           | 401    | `authentication_error` | "AgentPier model access: invalid access token."                                           |
     | grant                                           | 403    | `permission_error`     | "This session may not use this connection."                                               |
     | holder over its cap                             | 429    | `rate_limit_error`     | "Too many model requests at once from this session; retry in a few seconds."              |
     | door full, or the vault's `busy`                | 503    | `overloaded_error`     | "AgentPier's model access is busy; retry shortly."                                        |
     | vault not reachable                             | 502    | `api_error`            | "The key vault is not reachable."                                                         |
     | record missing (or the vault's `unknown-token`) | 502    | `api_error`            | "The key for this connection is no longer in the key vault. Enter it again in AgentPier." |
     | vault `timeout`                                 | 504    | `api_error`            | "The provider did not answer in time."                                                    |
     | vault `too-large`                               | 413    | `request_too_large`    | "The request is too large for the key vault."                                             |
     | vault `unreachable`, `tls`, `reflected`, other  | 502    | `api_error`            | "The provider could not be reached through the key vault."                                |
     | an error of the door itself                     | 502    | `api_error`            | "The model door failed."                                                                  |

     These are the door's own answers, not the GitHub texts of ADR 0012 decision 19.
     **Amends ADR 0012 decision 19.**

   - **Timeouts.** A `/model/` request's socket gets a 660-second idle timeout (the
     vault's 600-second head bound plus a margin), so the vault's bounds, not the
     listener's 300 seconds, end a late head or a silent stream. The listener takes at
     most 1024 connections instead of 512. **Amends ADR 0012 decision 18.**
   - **Logging.** One line per refusal or failure: holder kind, credential kind
     (`connection` or `account`), upstream host and code. Never a token, key, path,
     query, header or body. Successful requests are not logged.

8. **Holders and retain.** Model holders are broker holders with the prefix `model:`,
   issued without a gh socket, so the GitHub logic never touches them:

   | Holder                      | For                                                      | Issued               | Revoked                                                         |
   | --------------------------- | -------------------------------------------------------- | -------------------- | --------------------------------------------------------------- |
   | `model:session:<sessionId>` | a coding session's CLI and its adapter                   | at launch and reload | when the session is deleted, or a launch fails before it exists |
   | `model:craft:<key>`         | one Craft builder child                                  | at spawn             | when the child exits or closes                                  |
   | `model:gateway`             | the one OpenClaw Gateway                                 | at compile           | never; its grants are replaced at every full compile            |
   | `model:agent:<agentId>`     | one agent on a runtime with its own process set (Hermes) | at compile           | when the agent is deleted                                       |

   All OpenClaw agents share `model:gateway`: they run in one Gateway process with one
   `openclaw.json` that any of them can read, so tokens per agent would separate
   nothing. Its grants are replaced at each full compile by exactly the connections
   compiled into `openclaw.json`. A per-agent holder is granted exactly the connections
   that agent uses. The holder names carry no runtime id (ADR 0007). Granting a holder
   keeps its token when only the grants change, and equal grants write nothing, so a
   token in a Hermes `.env` stays byte-identical across compiles and no restart loop
   follows. At every start in vault mode, before anything moves, the broker keeps
   `model:session:*` only for sessions that exist, `model:agent:*` only for agents that
   exist (all of them when the agent store cannot be read), keeps `model:gateway` and
   drops every `model:craft:*`.

9. **Launch swap.** Vault mode changes the launch inputs, not the CLI drivers: when the
   key is a marker, the launch description gets door URLs in place of the upstream URLs
   and no auth header, and the secret handed on is the holder's access token. Claude
   Code then gets `ANTHROPIC_BASE_URL` = door + base path and
   `ANTHROPIC_AUTH_TOKEN` = token (no `ANTHROPIC_CUSTOM_HEADERS`); Codex keeps its key
   variable (`OPENROUTER_API_KEY`, `ZAI_API_KEY`, `AGENTPIER_ENDPOINT_API_KEY`), now
   holding the token, with `base_url` = door (no `env_http_headers`); OpenCode keeps its
   key reference with the token and gets `options.baseURL` = door, also for its built-in
   `openrouter`, `zai` and `zai-coding-plan` providers (base paths `/api/v1`,
   `/api/paas/v4`, `/api/coding/paas/v4`). Adapter routes get the door as upstream with
   the token, so the key leaves the adapter's configuration and the launch file. Every
   door launch keeps loopback outside proxies (`NO_PROXY`) and adds the broker port to
   the sandbox's `openPorts` (`--open-port`), because the server cannot tell whether a
   profile blocks the network; a network-blocking profile then reaches its model through
   the door. The door wiring was verified with Codex 0.174.0, so Codex's `minVersion`
   rises from 0.173.0 to 0.174.0. Other callers of the account environment that run no
   model (slash-command discovery, history readers, auth status, MCP logins and others)
   get the key variables empty. A key that is still a file launches as before.
10. **Agents.**
    - **OpenClaw**: a connection in the vault compiles to the door URL with the
      `model:gateway` token as `apiKey` and no `authHeader` or `headers`. The marker
      satisfies the "OpenRouter needs a key" check.
    - **`models.json` scrub**: in vault mode, while the Gateway is stopped before a
      start, every `ap-*` provider entry is removed from `openclaw.json` and from each
      agent's `<state>/agents/<agentId>/agent/models.json`, also when the broker is
      down; the start compiles the providers agents still use again, and OpenClaw writes
      them into `models.json` at its start. So a key that moved at this start leaves no
      copy behind in the provider of a connection no agent uses any more. A file that cannot be rewritten is left as it is,
      with one warning that names how many files and their error codes, and the Gateway
      still starts. A link or a linked agent folder is skipped.
    - **Hermes** (holder `model:agent:<agentId>`): OpenRouter compiles to
      `provider: openrouter` with `base_url` = door + `/api/v1` and the token as
      `OPENROUTER_API_KEY`; an endpoint to the door `base_url` with the token as
      `AUXILIARY_AGENTPIER_API_KEY` and no `extra_headers`; the mixture, PDF and
      Perplexity web search parts the same, each with its existing variable. Whether a
      connection is OpenRouter is read from the connection's kind, since its URL is now
      the door. `NO_PROXY` and `no_proxy` lines are written into the agent's `.env` only
      when that `.env` itself sets a proxy (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, in
      either case); the agent's process otherwise already keeps loopback outside the
      host's proxy.
    - **Checks.** A model checked without being compiled (chosen, changed, named or
      given to a team member, on any runtime) grants no holder anything; the compile or
      apply that runs it resolves it again for its own holder.
11. **Perplexity web search on OpenClaw.** The plugin refuses loopback URLs, so it
    cannot use the door. In vault mode, when Perplexity is chosen with an OpenRouter
    connection whose key is in the vault, **Connections › Services for agents › Web
    search** asks for the key again ("OpenRouter key for web search"). AgentPier keeps
    that copy in `assistants/web-search.sqlite`, in a table of its own
    (`perplexity_copy`), and compiles it into `openclaw.json` as before; it never goes
    to the connection's file, and the connection stays in the vault. The copy is
    plaintext by design (see Limits). It must be at least 8 characters after trimming.
    It is deleted when the provider or connection choice changes, when the connection is
    deleted, when its key is replaced or removed, and when its key is a file again. It
    travels in agent backups only sealed, or not at all. Until the copy is entered,
    Perplexity search shows as not configured. Agents on a runtime with their own process
    set (Hermes) use the door for Perplexity and never read the copy.
12. **Vendor account keys are out of scope** (owner, 2026-12-08). Accounts whose key is
    the CLI vendor's own (Anthropic on Claude Code, OpenAI on Codex and OpenCode),
    Codex's `auth.json` and CLI subscription logins stay as they are, in vault mode as
    in file mode. They get no storage line and never count in the vault notice.
13. **Catalog-provider account keys are in scope.** A managed
    account with its own OpenRouter or Z.ai key holds a provider key in a folder its
    sandboxed sessions may write, so it moves like a connection's key and is saved,
    rotated and removed through the vault.
14. **Saving, rotating, editing.** In vault mode a new or replaced key is put as one
    record per slot, proven by the vault's list (ref, kind and binding), and reached:
    one `GET` through each record on the slot's model-list path (`/api/v1/models` for
    OpenRouter, `/api/paas/v4/models` for Z.ai, `<base>/models` and `<base>/v1/models`
    for an endpoint's OpenAI and Anthropic slots), 3 seconds each. Any HTTP status
    counts as reached: validity does not decide storage, and providers bill or rate
    limit. Then the store writes the marker. `tls` and `unreachable` (or a timeout) keep
    the key a file with `host-tls` or `host-unreachable`; a key the vault refuses for
    its limits stays a file with `outside-limits`; a record the list does not prove
    leaves the key a file without a reason. A rotation writes the new records, switches
    the marker, then removes the old ones. A failed store write puts the key file back
    as it was just before that write (a new connection or account is taken out again,
    key file and profile included, and the store's records in memory are restored) and
    then removes every new or old record no marker names, so as a rule neither an
    orphaned record nor a marker without its records stays. This is best effort: when
    putting the key file back fails too (a full disk), the new marker keeps its records
    and the key can show as missing until it is entered again.
    Key files of accounts are
    read without following links, as connection key files are. A vault
    that does not answer fails the save (503). A key in the vault must be entered again
    when a slot's origin or key header changes or a slot is added or removed, because
    its records are bound to them; a plaintext key keeps the previous rule (any origin
    change). The edit form says so: "The address or the auth header changed. Enter the
    API key again or remove it."
15. **Move at start.** At every start in vault mode the steps run in this order under
    the start's barrier: the model holders are retained (8); the generic token move of
    ADR 0011; the GitHub move of ADR 0012, which starts the broker; every leftover
    `<data>/sessions/*.launch.json` is deleted (the launcher deletes its file once read,
    so one left is a crash's and may hold a key; no launch runs yet); the provider key
    move; the reconciliation of ADR 0011. The move treats each plaintext key as a save
    does, up to four credentials at once, skips `plain-http` and unreadable files, keeps
    a key the vault cannot reach as a file with its reason (tried again at every start),
    and ends when the vault stops answering. When a key moved, the agents compile their
    providers again: OpenClaw through the deferred Gateway restart a connection change
    uses (a stopped Gateway compiles at its next start), Hermes agents through their own
    apply, which restarts each changed process set once. While the agent feature is
    off, that happens when it starts. With the broker listening, a start refreshes them
    once also when a key is already in the vault (ADR 0014 decision 7).
16. **Copies.** After the move AgentPier has rewritten every copy it wrote itself: the
    two secret files hold markers, leftover launch files are deleted, `openclaw.json` and
    the Hermes `.env` files are compiled with tokens (`openclaw.json` keeps no provider
    of a connection no agent uses), and each OpenClaw agent's `models.json` loses its
    `ap-*` entries. It does not touch the runtimes' own recovery
    copies (`openclaw.json.bak*`, `.last-good`, a Hermes agent's `backups/`), earlier
    backups and snapshots, or shell history.
17. **Down vault and missing broker.** A vault that does not answer gives model
    requests the door's 502 "The key vault is not reachable."; saves fail with the
    vault's 503; nothing falls back to a file. Launches still start (the door is
    reached, the vault is not). Keys that moved need the broker: while it is not running
    (its setup failed or it is still being retried, ADR 0012 decision 19), a session
    launch or a Craft build that needs a moved key fails with "AgentPier's model access
    is not available; restart AgentPier." (503); an agent whose model uses such a key is
    blocked ("This model connection is not available for agents.") until the broker runs:
    a broker that listens on a later try has the agents compile again at once
    (OpenClaw through the deferred Gateway restart, Hermes agents through their apply);
    and a marker whose file cannot be
    read fails it with "This provider API key cannot be read. Enter it again in
    AgentPier." (500). The broker port is kept across restarts, so running
    sessions keep working; a new port is logged and sessions then need a reload. The
    OpenClaw Gateway compiles the port at its own start. A Hermes home compiles only at
    an apply, so at every start in vault mode with the broker listening and a key in
    the vault each Hermes agent that may run (Hermes switched on and accepted, no
    maintenance, no pending update recovery) is applied once, which starts its set
    with the freshly compiled home (ADR 0014 decision 7); an apply of an
    unchanged home of a running set writes nothing and restarts nothing. When Hermes is
    switched on later, or the broker listens only later while the agent feature is off,
    homes compiled before a port change stay as they were until the agent's next apply
    (a chat, a settings save).
18. **The endpoint test.** **Test connection** with the stored key of a connection in
    the vault sends its requests through the vault (the vault's `fetch` look-alike of
    ADR 0011, with the same result shape and 1 MB cap). If the form changes a slot's
    origin or key header, the stored key is not used and the test warns as before. A
    vault that does not answer fails the test with "The key vault is not running. Start
    the service dev.agentpier.vault." (503); a marker in file mode fails it with "This
    provider API key is no longer available: it is only in a key vault this AgentPier
    does not use. Enter it again in AgentPier." (409); a marker that names no usable
    record for a slot (7, step 9) fails it with "This provider API key cannot be read.
    Enter it again in AgentPier." (409). Nothing falls back to a file. A
    key typed into the form is sent as plaintext, as before. This is
    the server's only own call with a stored provider key; it uses the vault directly
    and shares the vault's budget, outside the door's counts.
19. **Mode switch and downgrade.** `export` writes each model-key record to
    `vault-export/http-tokens/<ref>.json` like any token record; a start in file mode
    takes each back into its secret file as `{ apiKey }`. Running sessions keep door
    URLs that no longer work and need a reload. A release older than this one reads a
    marker as "no key", so a downgrade needs an export and one start of this release in
    file mode first.
20. **UI and live updates.** In vault mode each provider connection (in the list and its
    detail under **Connections › Model access**) and each account with its own
    catalog-provider key shows where its key is kept, as a plain line (no badge):
    "Key in the key vault.", "Key is a readable file: <reason>." or "Key is no longer in
    the key vault. Edit the connection and enter the key again." ("… Edit the account …"
    for an account). The reasons reuse the GitHub texts; `plain-http` reads "the
    endpoint uses plain HTTP, which the key vault does not send keys over". The public
    records carry `keyStorage` (`vault`, `file`, `missing` or `null`) and
    `keyFileReason`; `null` outside vault mode and for accounts without a
    catalog-provider key of their own. The vault notice counts model keys among the API
    tokens. Provider connections and accounts reach the browser through the live `state`
    topic; a change of the refs the vault holds now also signals `state`, beside the
    `ssh.vault` topic.

### Changes made during implementation

- The holder of an agent with its own process set is `model:agent:<agentId>`, not one
  named after the runtime: ADR 0007 forbids runtime ids in shared code.
- The door checks the token and the grant before it looks up a stored route, so a
  caller without them cannot probe for credentials; the design checked the route first.
- The browser refusal (403) and the door's own failure (502 "The model door failed.")
  were not in the design's table.
- Key re-entry for a key in the vault follows each slot's origin and key header; the
  design said "origin". A plaintext key keeps the old rule, so file mode is unchanged.
- The Perplexity copy is deleted on more changes than a new choice (11), is sealed in
  agent backups, and Hermes agents never read it.
- `NO_PROXY` lines go into a Hermes `.env` only when it sets a proxy itself; the design
  wrote them always.
- The `models.json` scrub tolerates files it cannot rewrite instead of failing the
  Gateway start.
- Leftover launch files are deleted before the move, not after it, so a move that fails
  leaves no launch file with a key.
- Review follow-ups (AGENTPIER-537): the door and the endpoint test use a marker's
  record only when the vault's list shows it as kind `model-key` bound to the slot (7,
  step 9); an empty marker counts as missing; a failed store write leaves no orphaned
  record or marker (14); account key files are read without following links; a marker
  in file mode counts as no key and is not offered for a launch (Limits), and the
  endpoint test says to enter it again (18). A vault record names no owner, so the
  door also refuses a record a provider connection names to any other credential
  (`missing`): connection key files are written only by the server, so such a record
  is the connection's, and an account, whose key file sits in a folder its sessions
  may write, can neither use it nor take it away. Accounts are not checked against
  each other (Limits).

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored key
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

## Consequences

- In vault mode, a moved provider key is in no file AgentPier writes from then on, in no
  session's environment, adapter configuration or launch file it sets up, and in no
  agent configuration it compiles, except the Perplexity copy (11). No process of the
  AgentPier user can read it from the vault.
- Claude Code, Codex and OpenCode sessions, adapter routes, the Craft builder, OpenClaw
  and Hermes agents call their providers as before, through the door. The server sees
  every request and answer, only not the key.
- Keys move at the first start in vault mode after the update. Sessions started before
  the move keep the key in their environment until they are reloaded; renewing the keys
  after the move is recommended.
- Running sessions keep working across a server restart and a vault restart (the port
  and their tokens are kept). Rotating a key that stays in the vault reaches running
  sessions at once.
- A vault older than protocol 5 keeps its keys, passwords and other tokens; the SSH
  settings say an update is needed, and provider keys stay files (`update-needed`) until
  the administrator runs `install` again and AgentPier restarts.
- After a connection's key moves into the vault, Perplexity web search on OpenClaw shows
  as not configured until the key is entered once for web search.
- Downgrading AgentPier needs the way back first: `export`, start this release once in
  file mode (it takes the keys in), then downgrade. A release older than this one reads
  a marker as "no key".
- Backups taken in vault mode carry markers. Restored onto the same vault instance they
  keep working; anywhere else the storage line says "Key is no longer in the key vault."
  and the key must be entered again.
- Codex sessions need Codex 0.174.0 or later.

## Limits

- **Use is not protected.** The key becomes unreadable, not unusable. Any process of
  the AgentPier user that is not sandboxed can read `<data>/github-broker/access.json`
  and use every holder's grants through the door, or read the markers' refs and send
  requests with any record through the vault's forwarder socket, with any of the six
  forwarded methods and any path under the record's origin; on Linux a sandboxed
  process can reach the socket too (ADR 0011, ADR 0012 Limits). What this step prevents
  is reading the key: it can no longer be copied out and used elsewhere or after
  AgentPier stops. AGENTPIER-531 tracks the rest. No method or path rules per key.
  _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10 the forwarder needs the installation's access key, so a sandboxed process no longer reaches the records, except a sandboxed session whose working directory or profile covers the data directory; unsandboxed processes still can.
- **Vendor keys stay readable.** Anthropic keys on Claude Code accounts, OpenAI keys on
  Codex and OpenCode accounts, Codex's `auth.json` and CLI subscription logins are files
  as before (12).
- **The bounds are chosen, not measured** against long real turns: 64 requests per
  holder and 256 for the door and the vault, 1 hour per request, 128 MiB per direction,
  300 seconds of silence, 600 seconds to the answer head. A real turn that exceeds one
  of them is cut; raise the bound if that happens.
- **The Perplexity copy** (11) is one readable copy of the OpenRouter key in
  `web-search.sqlite` and `openclaw.json`. A copy restored from a backup can be stale
  against the key in the vault.
- **One vault process carries all model streams** of an instance, and every forwarded
  request opens its own TLS connection to the provider (no connection reuse), which adds
  latency to each call. Heavy model traffic can slow signing and SFTP for other
  enrolled instances.
- **Copies outside AgentPier's rewrite** (16): the runtimes' recovery copies, earlier
  backups and update snapshots, `*.before-export-*` files and shell history may still
  hold a key that existed before the move. Sessions started before the move keep the key
  in their environment until reloaded. Renew keys if that matters.
- **Linux nono** opens `--open-port` on every address, not only on loopback (Landlock's
  network rules know ports, not addresses).
- **Oversized requests** surfaced in Node clients as a broken connection (EPIPE), not a
  readable 413. Since [ADR 0014](0014-agent-service-keys-in-the-vault.md) the forwarder
  half-closes a refused connection and drops it one second later, so a client that is
  still sending reads the 413.
- **Plain-HTTP endpoints**, loopback included, keep their key as a readable file (6), and
  so do keys shorter than 8 characters (4), keys of hosts the vault cannot reach or
  verify, and every key while AgentPier runs with a proxy or its own CA or the vault
  serves no forwarder (ADR 0011 decision 9).
- **No address policy in the forwarder.** The vault connects to the origin of a stored
  record without the endpoint address checks AgentPier applies when testing and
  launching; an `https:` endpoint on a private or loopback address is allowed by both.
- **No WebSockets through the model door**: it forwards no upgrade, so a provider API
  that needs one does not work through it. The forwarder passes WebSockets only for kinds with an
  upgrade budget, today only `deepgram`
  ([ADR 0014](0014-agent-service-keys-in-the-vault.md)).
- **A marker in file mode.** A marker restored into an instance in file mode (or left
  when the vault was removed without an export) shows the key as no longer in the key
  vault; the connection or account reports no key (`hasSecret` false), a connection is
  not launchable and not offered for a launch or to agents, and a session launch, a
  Craft build or **Test connection** with it fails with "This provider API key is no
  longer available: it is only in a key vault this AgentPier does not use. Enter it
  again in AgentPier." (409) until the key is entered again; the restart message is
  only for vault mode while the broker does not run.
- **A marker naming another credential's record.** The door refuses only a record a
  provider connection names. A marker an account's sessions write can still name
  another account's record of the same origin and use that key through the door
  (use is not protected, see above; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) does not change this, since the door is used with the holder's own access token); telling two accounts apart would need an owner on
  the record. **Test connection** and the key's storage line do not check the
  connections, so an account whose marker names a connection's record shows a working
  key that the door refuses. Each door request reads the connections' key files for
  this check.
- **The Brave Search key travels in plain text in agent backups** (owner decision,
  2026-12-08). It stays in `assistants/web-search.sqlite`, table `credentials`, which
  is not a sealed credential table, so every backup that includes the agents holds it
  readable, with or without encrypted credentials. Keep backups as protected as the
  data directory ([backups](../backups.md)). Since
  [ADR 0014](0014-agent-service-keys-in-the-vault.md) this holds only for a Brave key
  that is a file: in vault mode the table holds the key's marker instead.

## Verification

Unit and integration tests cover the record kind and its bounds, protocol 5 and a
protocol 4 vault, the slots and markers, saving, rotation, re-entry, the move and its
order, the door (prefix, path refusals, both token headers and their removal, grants,
caps, every error body, the check order), the holders and their retain, the launch of
every CLI and kind with door URLs and no key in any environment, argument or
configuration, the file-mode launches byte for byte against golden fixtures, the
Craft builder, the endpoint test through the vault, the OpenClaw and Hermes compilers
(byte-identical Hermes tokens across compiles), the `models.json` scrub, the Perplexity
copy, backups with markers, and the storage line in the browser.

`tests/integration/model-door-load.test.js` runs the broker's listener and the door
against a loopback fake provider through the vault's forwarder: a 4-minute silence in a
6-minute stream and an answer head at 9 minutes (scaled 1:50, with control cases the
bounds cut; unscaled against the real daemon with `AGENTPIER_LONG_TESTS=1`), 100 MiB in
each direction, 256 streams over 4 holders with a 65th of one holder answered 429 and a
fifth holder 503, a client abort and backpressure. The 256 streams arrive at once, which
overflows the accept queue of the forwarder socket on macOS (128 places): the door tries
a refused connect again within a bound (`tests/integration/vault-exchange-connect.test.js`).

`tests/integration/model-vault-e2e.test.js` runs a real vault daemon, unprivileged, with
connections moved at a start, and with `AGENTPIER_CLI_MODEL_DOOR_CONTRACT=1` the real
Claude Code, Codex and OpenCode for OpenRouter, Z.ai, an
endpoint with its own key header, an adapter route and a catalog-provider account;
under nono with a network-blocking profile on macOS; server and vault restarts
between two calls; the readable 502 of a down vault; and a sweep of the data directory,
HOME, the project, the launch records and the logs, which held no key. The opt-in run
of 2026-12-08 was run against Claude Code 2.1.339, Codex 0.174.0, OpenCode 1.19.6 and
nono 0.79.0.

Not verified: real OpenClaw and Hermes turns through the door (only their compiled
configuration is tested); real long reasoning turns against the bounds; nono on Linux;
latency added by the vault per request.

## Out of scope

Vendor API keys of managed accounts and Codex's `auth.json`; CLI subscription logins and
OAuth logins (MCP OAuth logins: ADR 0016; the ChatGPT login stays a file); MCP header secrets and the secrets store; method and path rules per key;
keeping processes of the AgentPier user from using a key (AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); WebSocket
forwarding; budgets per holder beyond the fixed cap; Brave and Deepgram keys; Perplexity
web search on OpenClaw through the door; and any change to file mode. WebSocket
forwarding for the Deepgram key and the Brave and Deepgram keys themselves followed in
[ADR 0014](0014-agent-service-keys-in-the-vault.md), MCP header secrets in
[ADR 0015](0015-mcp-headers-in-the-vault.md).
