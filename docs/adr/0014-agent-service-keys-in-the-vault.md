# Agent service keys in the key vault, used through a service door

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-09

---

## Context

[ADR 0011](0011-http-tokens-in-the-vault.md) put the API tokens that only the AgentPier
server uses into the key vault, [ADR 0012](0012-github-tokens-in-the-vault.md) did the
same for GitHub tokens and [ADR 0013](0013-model-keys-in-the-vault.md) for the keys of
model providers, used through a model door. Three keys that agents use were still
plaintext that every process of the AgentPier user could read:

| Key                                 | Stored                                                                      | Copies AgentPier wrote                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Bot token of an agent's own bot     | `assistants/channels.sqlite`, table `native_telegram_credentials`           | `openclaw.json` `channels.telegram.accounts[id].botToken`; Hermes `.env` `TELEGRAM_BOT_TOKEN`                                    |
| Deepgram key (one per instance)     | `speech/connections.sqlite`, table `credentials`                            | `openclaw.json` `models.providers.deepgram.apiKey`; Hermes `.env` `AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY`; server memory per call |
| Brave Search key (one per instance) | `assistants/web-search.sqlite`, table `credentials` (plain text in backups) | `openclaw.json` `plugins.entries.brave.config.webSearch.apiKey`; Hermes `.env` `BRAVE_SEARCH_API_KEY`                            |

The bot token is the one of **Agents › _agent_ › Channels › Telegram for other
people**; the Deepgram and Brave keys are set under **Connections › Services for
agents › Speech recognition** and **› Web search**. The owner's own AgentPier bot
(`telegram-channel`) and the voice keys of talk mode were already in the vault (ADR
0011).

This decision moves the three keys into the vault in vault mode. The runtimes get a
loopback **door URL** and the **access token** they already hold for the model door; a
**service door** in the GitHub broker checks the token and the vault's forwarder adds
the key. The server's own Deepgram calls go through the vault directly, and the vault
gains a **WebSocket pass-through** for the live socket of dictation and talk mode. The
vocabulary (door, holder, grant, marker, record, file reason) is ADR 0013's. This is
part of AGENTPIER-526. It amends ADR 0011's and ADR 0013's out-of-scope lists and two
limits of ADR 0013 (see the end).

The rules carried over from ADR 0011 to 0013 bind: no switch per kind, the move at the
first start in vault mode, no fallback from a marker to a file, markers in backups, a
plain storage line, file mode unchanged byte for byte.

## Alternatives considered

1. **One service door on the broker (`/svc/<service>/…`), table-driven.** A second
   handler on the broker's loopback listener beside the model door, sharing its access
   tokens, holders, admission counter, refusal writer and the exchange through the
   forwarder. A static table says per service where the token arrives, which methods
   and paths pass and which record answers. **Chosen.**
2. **Three more slots of the model door** (`/model/s-telegram/…`). Rejected: the model
   door's rules are provider rules (token only in a header, base paths per slot, an SDK
   error body, a 660-second socket bound). Telegram carries the credential in the path,
   which the model door checks before it knows the caller. Bending those rules risks
   the door that carries all model traffic.
3. **A forward proxy** (the runtimes get `HTTPS_PROXY`, the broker ends TLS with its own
   CA and swaps credentials). Rejected: every runtime process would have to trust that
   CA and send all its traffic through AgentPier, and the Telegram token would still
   have to be rewritten inside the path. All three services accept a base URL instead.

For the server's own live socket the owner chose a WebSocket pass-through in the vault:
keeping the Deepgram key a file wherever dictation is used would leave it readable on
most hosts.

## Decision

1. **Record kinds, bindings and bounds.** One record per key (no slots); the kind names
   the owning store, as in ADR 0011:

   | Kind             | Origin                         | Placement                                                    | Own bounds (`forwarderLimits.kinds` in `vault/forwarder.mjs`)                       |
   | ---------------- | ------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
   | `agent-telegram` | `https://api.telegram.org`     | `{ in: "path", prefix: "bot" }`                              | 128 forwards at once; otherwise the defaults (120 s to the head, 60 s idle, 64 MiB) |
   | `deepgram`       | `https://api.deepgram.com`     | `{ in: "header", name: "authorization", prefix: "Token " }`  | 32 forwards at once, and the WebSocket bounds of decision 2                         |
   | `brave`          | `https://api.search.brave.com` | `{ in: "header", name: "x-subscription-token", prefix: "" }` | 16 forwards at once, 30 s to the head, 4 MiB per body                               |
   - Own budgets keep agents from starving the shared budget of 32 that Plane,
     AgentPier's Telegram channels and text-to-speech use: every agent bot holds one
     long poll at all times, well inside the 120-second head bound. Telegram's 50 MB
     uploads and 20 MB downloads fit 64 MiB.
   - The forwarder socket accepts 608 connections per instance instead of 416 (+128,
     +32, +16 and +16 for the WebSockets).
   - `/file/bot<token>/…` needs no change: the forwarder's `upstreamPath` replaces the
     one segment equal to `bot` + `AGENTPIER_VAULT_TOKEN` wherever it stands.
   - **Shortest key: 8 characters** for the three kinds (`MIN_SERVICE_KEY_LENGTH`,
     `validSecret` in `vault-token-wire.js`), for the reflected-secret check, as for
     `model-key`. A shorter key stays a file with `outside-limits`.

2. **WebSocket pass-through (vault, protocol 6).** The forwarder handles `upgrade`
   (`vault/forwarder-upgrade.mjs`, in the vault's manifest) instead of refusing it.
   - **Accepted only when** the control header names a record, the method is GET, the
     request has `Upgrade: websocket`, `Sec-WebSocket-Version: 13` and a well-formed
     `Sec-WebSocket-Key`, the target passes `upstreamPath`, and the record's kind has an
     upgrade budget (only `deepgram`). Otherwise `bad-request` (400); an unknown ref
     `unknown-token` (404); the budget full `busy` (503).
   - **Handshake.** The vault opens its own connection to the record's origin (TLS 1.2
     or newer with the default trust, as a forward), sends the client's head with the
     headers a forward keeps plus `Connection: Upgrade` and `Upgrade: websocket`, and
     places the secret. This is the only place the key is added. Bytes the client sends
     before the 101 are held (the client is paused beyond 64 KiB) and passed on after
     the 101 was checked.
   - **Answer.** On `101` the vault checks `Upgrade: websocket` and that
     `Sec-WebSocket-Accept` is the RFC 6455 digest of the client's key (else
     `unreachable`), refuses an answer whose headers carry the secret (`reflected`),
     writes the 101 head to the client and pipes the two sockets byte for byte. It
     parses no frame and sends none. Any other status passes on as an ordinary answer
     (status, headers, at most 64 KiB of body, then close; the reflected check covers
     that body too), so the caller still sees Deepgram's 401, 402 and 429.
   - **Bounds** (`upgradeLimits`): 10 s to connect, 10 s from the sent head to the
     answer's head, 60 s without a byte in either direction, 35 minutes per socket (talk
     mode's 30 minutes and a margin), 128 MiB per direction, 16 sockets at once per
     instance (dictation allows 4 for the owner and 2 for users). A bound that hits
     after the 101, or an error on either side, destroys both sockets; the client sees
     an abnormal close (1006), never a close frame from the vault. A side that ends in
     order lets the other finish what it holds, then both are gone. Every end path
     releases the budget once.
   - **Refusals** before the 101 look like every forwarder refusal: the status of
     `VAULT_ERRORS`, `AgentPier-Vault-Error: <code>`, an empty body and
     `Connection: close`. Nothing about sockets reaches the audit log.
   - **Protocol 6.** `protocolVersion` in `vault/agent-server.mjs` and `VAULT_PROTOCOL`
     in `key-backend-vault.js` are 6; `kindProtocol` in `token-backend-vault.js` needs 6
     for the three kinds. A vault of protocol 5 or older keeps serving what it serves,
     the three keys stay files with `update-needed`, the SSH settings ask for the update,
     and the server dials Deepgram itself as in file mode. A vault rolled back to
     protocol 5 afterwards answers the upgrade with 400 `bad-request`; dictation then
     fails with `vaultUpdate` (decision 5).

3. **The service door.** `server/features/github-broker/service-door.js`; the broker's
   listener sends requests whose path starts with `/svc/` to it (`useServiceDoor`),
   `/model/` to the model door and everything else to the MCP door. What the doors share
   lives in `door-rules.js`: the raw-path check (`plainRest`), the admission counter,
   the refusal writer and the log-code filter. The door is mounted only in vault mode
   with a broker (`service-vault-wiring.js`); until then the listener answers `/svc/…`
   with 404.

   | Service  | Door URL (`D` = `http://127.0.0.1:<broker port>`) | Token arrives as                                   | Passes                                                 | Credential name |
   | -------- | ------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------ | --------------- |
   | Telegram | `D/svc/telegram`                                  | path segment `bot<botId>:<token>` (`:` also `%3A`) | GET and POST `/bot…/<method>`; GET `/file/bot…/<path>` | `t-<botId>`     |
   | Deepgram | `D/svc/deepgram`                                  | `Authorization: Token <token>` or `Bearer <token>` | POST `/v1/listen` (any query)                          | `deepgram`      |
   | Brave    | `D/svc/brave`                                     | `X-Subscription-Token: <token>`                    | GET `/res/v1/web/search` and `/res/v1/llm/context`     | `brave`         |
   - **Telegram's token string.** The runtime's bot token is `<botId>:<access token>`:
     the real bot id (not secret; OpenClaw keys its update offsets by it) and the
     holder's access token (43 characters of `[A-Za-z0-9_-]`). The door reads the
     segment with `^bot(\d{1,20})(?::|%3[Aa])([A-Za-z0-9_-]{20,128})$` (the first
     segment, or the second after `file`), takes the credential name from the bot id,
     and sends the path on with that segment replaced by `botAGENTPIER_VAULT_TOKEN`.
     The method must match `^[A-Za-z]{1,64}$` and is not `setWebhook`, `logOut` or
     `close` (any case): a tricked agent could otherwise redirect the bot's updates or
     lock the bot out. A target that repeats the access token anywhere else, as it is
     or percent-decoded, has no route (404).
   - **Headers.** `Authorization`, `x-api-key`, `x-subscription-token` and `Referer`
     never travel on. A Deepgram or Brave target that repeats the header's token has no
     route. Upgrade headers are hop-by-hop and are not forwarded, so the door carries
     no WebSocket.
   - **Check order**, each refusal answered at once:
     1. a browser (`Origin` or `Sec-Fetch-Site` present): 403;
     2. a method other than GET or POST: 404;
     3. the raw target: an unknown service prefix, a path that fails the raw-path rules
        of the model door, the placeholder `AGENTPIER_VAULT_TOKEN` anywhere, or for
        Telegram no well-formed `bot…` segment or a target that repeats its token: 404;
     4. the token: missing, unknown or not a `model:` holder's: 401; then a Deepgram or
        Brave target that repeats the header's token: 404;
     5. the grant: the holder's `services` lacks the credential name: 403;
     6. the route: a method or path the service's row does not pass, or a credential
        no store has (outside vault mode, or no such bot): 404;
     7. the holder's cap of 96 service requests at once: 429 with `retry-after: 2`;
     8. the door's cap of 192 at once: 503;
     9. no marker, a ref the vault does not hold, or a record the vault's last list
        does not show with the store's kind and binding: 502 (record missing); a vault
        that has not listed and does not answer: 502 (vault not reachable);
     10. otherwise through the forwarder with the record (`forwardExchange`).

     The token and the grant are checked before anything stored is looked up, as at the
     model door. The counters are the service door's own, so long polls take no model
     place; a client that leaves while its record is looked up takes no place. The
     listener's 300-second idle bound stays; the vault's 120-second head bound ends a
     poll first.

   - **Answers.** The service's own answers pass unchanged. Every refusal is one JSON
     body that Telegram clients and the others read,
     `{"ok":false,"error_code":<status>,"description":"<text>","type":"error","error":{"type":"<code>","message":"<text>"}}`,
     with `"parameters":{"retry_after":2}` for 429:

     | Condition                                       | Status | `error.type`           | Text                                                                                   |
     | ----------------------------------------------- | ------ | ---------------------- | -------------------------------------------------------------------------------------- |
     | browser                                         | 403    | `permission_error`     | "Browsers may not use AgentPier's service access."                                     |
     | method, prefix, path, route, repeated token     | 404    | `not_found_error`      | "Unknown service route."                                                               |
     | token                                           | 401    | `authentication_error` | "AgentPier service access: invalid access token."                                      |
     | grant                                           | 403    | `permission_error`     | "This agent may not use this service key."                                             |
     | holder over its cap                             | 429    | `rate_limit_error`     | "Too many service requests at once from this agent; retry in a few seconds."           |
     | door full, or the vault's `busy`                | 503    | `overloaded_error`     | "AgentPier's service access is busy; retry shortly."                                   |
     | vault not reachable                             | 502    | `api_error`            | "The key vault is not reachable."                                                      |
     | record missing (or the vault's `unknown-token`) | 502    | `api_error`            | "The key for this service is no longer in the key vault. Enter it again in AgentPier." |
     | vault `timeout`                                 | 504    | `api_error`            | "The service did not answer in time."                                                  |
     | vault `too-large`                               | 413    | `request_too_large`    | "The request is too large for the key vault."                                          |
     | vault `unreachable`, `tls`, `reflected`, other  | 502    | `api_error`            | "The service could not be reached through the key vault."                              |
     | an error of the door itself                     | 502    | `api_error`            | "The service door failed."                                                             |

   - **Logging** as at the model door: one line per refusal with holder kind, service
     and code; never a token, bot id, path, query, header or body.

4. **Holders and grants.** The existing model holders serve both doors: `model:gateway`
   (all OpenClaw agents) and `model:agent:<agentId>` (Hermes). No new holder kind;
   retain and revoke stay ADR 0013's. A holder's grants gain a second list:
   `{ models: [...] }` while it has no service, `{ models: [...], services: [...] }`
   (sorted, unique) otherwise, so existing holders are not rewritten. `ModelAccess`
   writes only `models` and keeps `services`; `ServiceAccess`
   (`server/features/assistants/service-access.js`) writes only `services` and keeps
   `models`; equal grants write nothing, so tokens in a Hermes `.env` stay
   byte-identical. Sessions and the Craft builder never get a service grant.
   - `ServiceAccess.door(holder)` answers the holder's token and door URLs, null while
     the broker does not listen. It changes no grant; a holder without a token gets one
     with `{ models: [] }`.
   - **The Gateway** gets exactly the services its compiled configuration names, at
     every `AssistantProviderSynchronization.prepare()`: `grantCompiled` reads the door
     values in `openclaw.json` (a bot token `<digits>:<the Gateway's token>` grants
     `t-<digits>`, a value that is the Deepgram or Brave door URL, or starts with it and
     a `/`, grants that service).
   - **A Hermes agent** gets its grants per group at its apply. The group "bot" holds
     `t-<botId>` and `deepgram` exactly while its home really runs its bot (`ownBotRuns`
     in `telegram-inputs.js`: a token, the agent eligible, at least one person), each
     only when that key is in the vault; the group "search" holds `brave` only while
     the agent has web search on Brave through the door. An agent made ineligible (shell
     on, a stdio MCP server, SSH) loses its bot grants at its next apply.
   - A grant that cannot be written never fails a compile or apply; the door answers 403
     until the next one.

5. **The server's own Deepgram calls** use the vault directly, outside the door, like
   ADR 0013's endpoint test.
   - **Batch** (voice notes of AgentPier's channels): with a `vaultRef` lease the
     transcriber sends through `tokens.access(ref).fetchImpl` and sends no
     `Authorization`; the vault's `unknown-token` reads as "not configured".
   - **Live** (dictation and talk mode): `access(ref).connect(url, options)`
     (`server/features/ssh/vault-websocket.js`) refuses a URL whose origin is not the
     record's (`wss:` counts as `https:`), then opens a WebSocket over the forwarder
     socket with `AgentPier-Vault-Token: <ref>` and dictation's options (10-second
     handshake, 1 MiB messages, no compression). `DictationService` takes it through its
     existing `connect` seam.
   - `liveFailure` maps the vault's answers: a socket that cannot be opened → `vaultDown`;
     `unknown-token` → `keyMissing`; `busy` → `upstreamBusy`; `bad-request` →
     `vaultUpdate`; other vault codes → `failed`. A lease on a key in the vault without
     an `access` fails with `vaultDown`.

6. **Stores, markers and views.** Each key is one record, so the stores use ADR 0011's
   adapter shape (`markers`, `plaintext`, `commit`, `settle`, `takeIn`) and join
   `tokenAdapters()` in `vault-token-wiring.js` through `storeAdapter`, which also
   opens the database of a switched-off agent feature. Markers are tables of their own,
   never a new column (older releases insert fixed-width rows):

   | Key      | Marker table                                                                                        | Store                                              |
   | -------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
   | Telegram | `native_telegram_vault_refs(assistant_id, ref)` in `channels.sqlite`; orphans dropped when it opens | `NativeTelegramStore` (`native-telegram-store.js`) |
   | Deepgram | `deepgram_vault_ref(id = 1, ref)` in `speech/connections.sqlite`                                    | `SpeechConnections` (`speech-connections.js`)      |
   | Brave    | `brave_vault_ref(id = 1, ref)` in `assistants/web-search.sqlite`                                    | `WebSearchSettings` (`web-search-settings.js`)     |
   - Plaintext or marker, never both. A plaintext row a move, rotation or removal
     replaces goes with `secure_delete` and the settle of `plaintext-erasure.js`.
   - **Readers.** `NativeTelegramStore.compiled()` answers `token` (a file) or
     `vault: true`, and leaves out a bot whose marker the vault does not hold;
     `SpeechConnections.acquire()` answers `apiKey` or `vaultRef`;
     `WebSearchSettings.resolve(holder)` answers `key`, or for a Brave key in the vault
     the holder's door values (`vault: true`), or `unavailable` without a door.
   - **`ServiceKeys`** (`server/features/assistants/service-keys.js`) is the door's
     `routes.target(name)`: it maps `t-<botId>`, `deepgram` and `brave` to the marker's
     ref and proves kind and binding against the vault's last list, answering
     `{ ref, origin }`, `"missing"`, `"no-vault"` or null.
   - **"Has a key"** follows ADR 0011: a marker counts while the vault holds its ref or
     has not answered yet. The bot's record and the speech settings carry `keyStorage`
     (`vault`, `file`, `missing`; `null` outside vault mode or without a key) and
     `keyFileReason`; the web search settings `braveKeyStorage` and `braveKeyFileReason`
     (`key-storage-view.js`).
   - **Save, rotate, remove** (`withToken`, `withKey`, `withBraveKey`). A new key is put
     under a fresh ref before the store's write; the write stores the marker; afterwards
     each ref the stored marker does not name is removed, best effort: the new one after
     a write that failed, the old one once the marker moved away from it. No reach check
     before the write: the three hosts are fixed. A bot token is still checked first by
     the server itself with the typed token (`getMe`). A vault that does not answer, or
     answers a malformed ref, fails the save with 503 before anything is written; it
     never falls back to plaintext. A key the vault would refuse (shorter than 8
     characters, outside its limits) and every key while the backend has a file reason
     stays plaintext with that reason. Backup-key destruction, `tokenRevision`,
     `keyRevision` and their restart prompts are unchanged.

7. **Move at start.** The three adapters move in the generic step of
   `wireVaultTokens`, before the GitHub and provider-key moves. Bot tokens are held
   back while an agent update needs recovery, exactly like `telegram-channel` tokens,
   and their commit destroys the update backup keys first, as a rotation does. When a
   key of the three moved, the agents compile again once (`refreshAgents` of
   `model-vault-wiring.js`, shared with the provider-key move): OpenClaw through the
   deferred Gateway restart, Hermes agents through their apply; with the agent feature
   off, when it starts. A broker that listens only on a later try refreshes them too
   when one of these keys is a marker. A Hermes home compiles only at an apply, so at
   every start in vault mode with the broker listening and a provider or service key in
   the vault the agents are refreshed once as well (the broker's port may be new): each
   Hermes agent that may run (Hermes switched on and accepted, no maintenance, no
   pending update recovery) is applied once, under admission, which starts its set
   with the freshly compiled home; an apply of an unchanged home of a running set
   writes nothing and restarts nothing
   (`hermes-config/home-writer.js`, `hermes-runtime.js`). The OpenClaw Gateway, not yet
   started at that point, compiles at its own start. A move, a new port and a key
   already in the vault together refresh once. The reconciliation of ADR 0011 (records
   no marker names are removed) runs per kind only at start, before the server listens,
   so no save is ever between its put and its marker write when it runs. Export and
   take-in are ADR 0011's: a start in file mode writes each exported record back as a
   plaintext row, and when it took a service key back in, refreshes the agents once, so
   Hermes homes no longer name the door.

8. **Runtime configuration in vault mode.** Door values are written only when the key is
   a marker and the broker listens. A key that is still a file compiles exactly as
   before. `T` is the holder's access token.
   - **OpenClaw** (`model:gateway`; `openclaw-config/telegram-senders.js`,
     `web-tools.js`):
     - per account, so a bot whose token is still a file keeps Telegram's own address:
       `channels.telegram.accounts[id].apiRoot` is `D/svc/telegram` and
       `….botToken = "<botId>:T"`;
     - `models.providers.deepgram`: `apiKey: "T"`, `baseUrl: "D/svc/deepgram/v1"`,
       `request: { allowPrivateNetwork: true }`, `models: []`;
     - `plugins.entries.brave.config.webSearch`: `apiKey: "T"`, `baseUrl: "D/svc/brave"`;
     - the `models.json` scrub (`agent-models-scrub.js`) also drops the provider
       `deepgram` from each agent's `models.json` in vault mode, beside `ap-*`: OpenClaw
       merges provider entries there and would keep an old key.
   - **Hermes** (`model:agent:<agentId>`; `hermes-config/telegram.js`, `web.js`):
     - `.env` `TELEGRAM_BOT_TOKEN=<botId>:T`; in `platforms.telegram.extra`:
       `base_url: "D/svc/telegram/bot"`, `base_file_url: "D/svc/telegram/file/bot"`;
     - `.env` `AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY=T`;
       `stt.agentpier-deepgram.base_url = "D/svc/deepgram/v1"`;
     - **Brave: a backend of AgentPier's own.** Hermes's `brave-free` hard-codes its
       endpoint. AgentPier's profile plugin `agentpier-web` gains `agentpier-brave`: a
       GET of `<base>/res/v1/web/search?q=…&count=<1..20>` with `X-Subscription-Token`,
       15-second timeout, plain urllib, rows shaped as `brave-free` shapes them. The door
       URL is written into the plugin source, and the class is emitted only for a key in
       the vault, so file-mode homes stay byte-identical. In that mode the plugin
       registers `agentpier-brave` in place of `agentpier-perplexity`, so the door token
       can never be sent to OpenRouter. Vault mode writes
       `web.search_backend: agentpier-brave` and
       `AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY=T`, and removes `BRAVE_SEARCH_API_KEY`.
       File mode keeps `brave-free`. A Perplexity key through the model door goes only to
       the door's URL: a door URL the plugin cannot hold selects no backend, never
       OpenRouter's default.
     - `NO_PROXY` lines follow ADR 0013: written only when the `.env` sets a proxy
       itself, and now also for the service door's URLs.
   - **Without a door** (the broker does not listen, or the holder's token cannot be
     issued, which counts as an absent door): a bot in the vault is not compiled, voice
     notes stay untranscribed and Brave search is unavailable. This fails closed; the
     agents compile again when the broker listens.
   - **Copies.** After the move AgentPier has rewritten what it wrote itself: the three
     tables hold no key, `openclaw.json` is compiled with door values at the Gateway's
     next start, each Hermes `.env` at its apply, and `models.json` loses `deepgram`.
     Not touched, as in ADR 0013 decision 16: `openclaw.json.bak*`, `.last-good`, a
     Hermes agent's `backups/`, earlier backups and update snapshots (their sealed bot
     tokens become unreadable, since the move destroys the backup keys), shell history.

9. **Backups and restore.** Nothing changes in the backup code. Bot tokens travel sealed
   as before, and the marker table is in the public configuration copy. The speech
   database is in no backup. `web-search.sqlite` carries the Brave marker instead of
   the key, so ADR 0013's limit "the Brave key travels in plain text" holds only for a
   key that is a file (file mode, or a key that stayed a file in vault mode). A marker
   restored without its record (another vault, file mode) reads as no key: the bot is
   not compiled, voice notes and dictation are off and web search shows as not
   configured until the key is entered again.

10. **UI and live updates.** In vault mode a plain line under the key field says where
    the key is kept (`serviceKeyStorageLine`, `service-key-storage.js`; no badge):

    | Where                                                                         | Lines                                                                                                                                  |
    | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
    | **Telegram for other people**, **Bot token**                                  | "Bot token in the key vault." / "Bot token is a readable file: <reason>." / "Bot token is no longer in the key vault. Enter it again." |
    | **Connections › Services for agents › Speech recognition** and **Web search** | "Key in the key vault." / "Key is a readable file: <reason>." / "Key is no longer in the key vault. Enter it again."                   |

    Dictation names the vault's failures: `vaultDown` "The key vault is not running.
    Start the service dev.agentpier.vault.", `keyMissing` "The Deepgram key is no longer
    in the key vault. Enter it again under Connections › Services for agents › Speech
    recognition.", `vaultUpdate` "The key vault needs an update before dictation
    works." The reasons reuse the GitHub texts. The vault notice counts the three keys
    among the API tokens. A change of the refs the vault holds signals `ssh.vault`, the
    channels, `state` and `agent.senders` (the bot's line); the speech and web search
    settings have no live topic and are read when their page opens and after a save.
    No page, tab or action was added.

### Failure behaviour

| Situation                                     | Agents (through the door)                                                                                           | Server's own calls                       | Saves                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------- |
| Vault down                                    | 502 "The key vault is not reachable."; bots stop receiving, nothing falls back                                      | voice notes fail; dictation `vaultDown`  | 503, nothing stored        |
| Broker not running (vault mode, key a marker) | the service is not compiled: bot skipped, voice notes off, Brave search unavailable; compiled again when it listens | unaffected                               | unaffected                 |
| Record missing                                | 502 "The key for this service is no longer in the key vault. …"; a bot whose marker the vault lacks is not compiled | "not configured"; dictation `keyMissing` | entering it again fixes it |
| Vault older than protocol 6                   | keys stay files (`update-needed`), runtimes configured as in file mode                                              | direct, as in file mode                  | plaintext with reason      |
| Proxy or own CA on the server                 | keys stay files (`proxy-or-ca`, ADR 0011 decision 9)                                                                | direct                                   | plaintext with reason      |

### Changes made during implementation

- The door looks a credential up only after the route check (step 6), and a name no
  store has answers 404 there; the design looked it up with the record (step 9).
- A target that repeats the access token (Telegram: outside its own segment; Deepgram
  and Brave: anywhere) has no route, and `Referer` is dropped. For Deepgram and Brave
  that check runs after the token is resolved, so it answers 404 before the grant's 403.
- The browser refusal, the door's own failure and the texts for 429, 503, 504, 413 and
  the other vault failures were not in the design.
- A client that leaves while the door looks up its record takes no place; the same fix
  applies to the model door.
- A Hermes agent's bot grants follow `ownBotRuns`, the decision its home compiles by;
  the design granted them whenever a bot was stored.
- In Brave door mode the Hermes plugin does not register Perplexity, so the door token
  cannot reach OpenRouter.
- A malformed ref from the vault fails a save with 503 in all three stores.
- A door that cannot be issued counts as an absent door (decision 8), never as a
  reason to keep a running bot.
- The forwarder lets a client that is still sending read a refusal: it half-closes the
  connection and drops it one second later if the request is still incomplete then; a
  complete request's answer is never cut. Before, a client sending a body over a bound
  got EPIPE instead of the 413, and the doors answered 502 "not reachable". The
  WebSocket pass-through likewise stops holding a client's bytes before a refusal or a
  non-101 answer.

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored key
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

## Consequences

- In vault mode, a moved bot token, the Deepgram key and the Brave key are in no file
  AgentPier writes from then on and in no runtime configuration it compiles. No process
  of the AgentPier user can read them from the vault.
- OpenClaw and Hermes agents use their bots, voice-note transcription and Brave search
  through the door; dictation and talk mode run through the vault. The server sees all
  content, only not the key.
- The keys move at the first start in vault mode after the vault's `install` has run
  again for protocol 6. The Gateway restarts and each Hermes agent applies once after
  the move. Renewing keys that were readable before is recommended.
- Hermes agents on Brave switch from `brave-free` to `agentpier-brave` once the Brave
  key is in the vault.
- Backups taken in vault mode hold the Brave marker, not the key.
- Downgrading AgentPier needs the way back first: `export`, one start of this release
  in file mode (it takes the keys in), then the downgrade. A release older than this one
  reads a marker as no key.

## Limits that remain

- **Use is not protected** (ADR 0009, AGENTPIER-531): any unsandboxed process of the
  AgentPier user can read `<data>/github-broker/access.json` and use the door, or use a
  record directly through the forwarder socket, now also for a WebSocket. The door's
  method and path rules bind only runtimes that go through the door. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault
  protocol 10 the forwarder needs the installation's access key, which every unsandboxed process can read, and of the sandboxed sessions only a sandboxed session whose working directory or profile covers the data directory.
- **The server sees all content**, dictation audio and transcripts included; the vault
  now carries that audio too.
- **Bot ids are in configuration and URLs** (`<botId>:T`). A runtime that logs a door
  URL logs an access token, which is useless off the host.
- **Updates pending at the move.** OpenClaw's stored token fingerprint changes once at
  the move; it may then repeat or skip Telegram updates that were pending at that
  moment.
- **`flux-*` speech models** do not work for OpenClaw voice notes in vault mode: they
  need a WebSocket, and the door carries none. Realtime transcription for agents is
  not compiled. The server's own live path speaks only `/v1/listen`.
- **Bounds are chosen, not measured**: 128, 32 and 16 forwards, 16 sockets, 35 minutes
  and 128 MiB per socket, 96 per holder and 192 at the door. About 60 agent bots fit.
- **Each forwarded request opens its own TLS connection**; a bot's long-poll loop adds
  one handshake per poll, and all of it runs in the one vault process.
- **Grants lag in three known places.** Reading the bot page may issue one grant-less
  door token for the Gateway holder (it reaches nothing). A `brave` grant can outlive a
  switch of the search provider until the queued Gateway restart compiles again. In
  file mode, where the door is not mounted, stale service grants stay in
  `access.json`.
- **Storage lines after a reload.** The speech and web search pages show a changed
  storage line only when read again (no live topic).
- **Copies outside AgentPier's rewrite** (decision 8) and sessions' views of earlier
  files, as in ADR 0013. A pending agent update recovery keeps bot tokens as files
  until the next start after it is resolved.
- **Homes after a late Hermes start.** When Hermes is switched on later, or the broker
  listens only later while the agent feature is off, Hermes homes compiled before a
  port change stay as they were until the agent's next apply (a chat, a settings save).
- **The vault status stays "reachable" when only dictation fails**: the WebSocket
  path reports no reachability, so a vault that answers forwards but not upgrades
  shows only in dictation's `vaultDown`.
- **The web search signature holds the door token.** The signature that tells whether
  the Gateway's web search section changed includes the Gateway holder's door token;
  the Telegram section's does not. The two differ only when the token changes while the
  Gateway runs, which happens only if `access.json` is lost.
- **A vault-mode backup restored onto a file-mode machine** shows each agent bot whose
  token was in the vault as inactive, without a hint: outside vault mode the storage
  line is `null` (decision 6), and the marker reads as no key. Enter the token again.
- **The header services' repeat check answers before the grant.** A Deepgram or Brave
  target that repeats the header's token answers 404 even for a holder without the
  grant, which would get 403 otherwise (step 4 of the check order).
- **Keys that stay files.** A key shorter than 8 characters, any key while the backend
  has a file reason (an older vault, no forwarder, a proxy or own CA), and in that case
  the Brave key travels in plain text in agent backups as before.
- **Perplexity on OpenClaw** stays the documented copy of ADR 0013 decision 11.

## Verification

Unit tests cover the kinds, bounds and the 8-character minimum; protocol 6 against a
protocol 5 vault; the upgrade (validation, a kind without a budget, the accept digest,
a reflected key, a non-101 answer, held early bytes, every end path releasing the
budget); every row of the door's check order with all three token carriers;
`ServiceAccess` beside `ModelAccess` on one holder; `ServiceKeys`; the three stores
(marker or plaintext, rotation, a failed write, take-in, secure erase, a malformed
ref); both runtimes' compilers, with file mode byte for byte against the existing
golden fixtures and new ones for door values; the scrub; and the storage lines.

Integration tests run against fake upstreams through a real forwarder:
`tests/integration/service-door-e2e.test.js` (a real broker, the real stores, both
holders' compiled configurations, a Telegram long poll beside sends, a `/file/bot…`
download, an upload at the bound and one byte over it, the full `agent-telegram`
budget, Deepgram batch and Brave for both holders, refusals across holders, a stopped
vault, a removed record, a closed broker, the generated Hermes plugin under Python, and
a sweep of the data directory, the compiled files and the logs for the keys);
`tests/integration/dictation-vault.test.js` (dictation and a talk turn through
`vault-websocket.js`, the vault's refusals as dictation codes, the budget after every
end); `tests/integration/service-vault-wiring.test.js` (the move against the real vault
daemon, the hold-back during a recovery, a switched-off agent feature, an older vault,
the take-in, a marker without its record, the refresh and the reconciliation); and
`tests/integration/service-door-broker.test.js` (the listener's routing).

Hermes 0.23.5 was checked by reading its source for four assumptions: a token of 43
characters after the bot id is accepted; file URLs are built from `base_file_url`;
polling calls only `deleteWebhook`; the rows of `brave-free` have the shape
`agentpier-brave` returns. For OpenClaw 2026.11.13, the per-account `apiRoot`, the
Brave plugin's `webSearch.baseUrl` and the absence of `setWebhook` while polling were
checked while planning.

**Verified by the contract cases in the `Assistant runtime` workflow, against loopback
fakes** (run 48272785381, 2026-12-09, Linux, the pinned OpenClaw and Hermes of that
workflow; not the real service door, vault or upstreams): OpenClaw accepts a bot token
whose part after the id has 43 characters and polls the account's own `apiRoot`
(`assistant-telegram-senders-contract.test.js`); a voice note in that case reaches the
Deepgram loopback address with the door token, so `request.allowPrivateNetwork` is
honoured there; OpenClaw's Brave plugin sends a search to a loopback `http:` base URL
(`assistant-web-tools-compiled-contract.test.js`); and Hermes runs a bot with a
door-shaped token and calls none of `setWebhook`, `logOut` or `close` while polling
(`hermes-telegram-bots-contract.test.js`). That confirms the token format and the
method assumption read in the Hermes source.

**Open assumptions, verified by no run:** OpenClaw copying `models.providers.deepgram`
into the agents' `models.json` (the scrub is harmless if not); the TLS path of the
WebSocket upgrade through the vault (the tests use plain loopback upstreams); and
every turn through the real door and a real vault daemon against the real upstreams.
The real-runtime check list is in
[testing](../testing.md#agent-service-keys-in-the-key-vault).

## Out of scope

Perplexity web search on OpenClaw through the door; MCP header secrets; OAuth logins
(MCP OAuth logins: ADR 0016; the ChatGPT login stays a file);
mail passwords ([ADR 0017](0017-mail-passwords-in-the-vault.md)); vendor account keys; keeping processes of the AgentPier user from using
a key (AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); WebSockets at the service door; and any change to file mode.

This ADR amends [ADR 0011](0011-http-tokens-in-the-vault.md) (its out-of-scope list
named Telegram bots OpenClaw runs natively, Deepgram and web search) and
[ADR 0013](0013-model-keys-in-the-vault.md) (its limits "WebSocket upgrades are
refused", "the Brave Search key travels in plain text in agent backups" and "oversized
requests surface as EPIPE", and its out-of-scope entries "WebSocket forwarding" and
"Brave and Deepgram keys"). MCP header secrets followed in
[ADR 0015](0015-mcp-headers-in-the-vault.md), which raises the vault to protocol 7 and
the forwarder socket to 736 connections; the values for protocol 6 and 608 connections
above are this ADR's.
