# MCP OAuth logins in the key vault, renewed by the vault itself

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-09

---

## Context

[ADR 0011](0011-http-tokens-in-the-vault.md) to
[ADR 0015](0015-mcp-headers-in-the-vault.md) put the API tokens of the AgentPier server,
GitHub tokens, provider keys, the agents' service keys and the header values of remote
MCP servers into the key vault. The OAuth logins that AgentPier holds for remote MCP
servers (transport `http` or `sse`, authentication **OAuth**, **Log in** in the server
list; [MCP](../mcp.md#oauth-logins-held-by-agentpier)) were still plaintext:

| Place                                | What it held                                                                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<data>/model-logins/mcp-oauth.json` | per server id: the server's name and URL, the client registration (`client_id`, redirect URL), the access and refresh token and `obtainedAt`       |
| The AgentPier server process         | both tokens at every login and every renewal (`AgentPierMcpOAuth.token`, `#refresh`: the MCP SDK's `auth()`, 30 s before expiry and once on a 401) |
| AgentPier's MCP proxy, path (a)      | the access token, placed on each request of an agent to `/mcp/<server id>` (`mcp-proxy.js`)                                                        |

The file is owner-only, but every process of the AgentPier user, sessions and agents
included, could read it. No runtime ever held the tokens: OpenClaw and Hermes reach such
a server only through the proxy with a proxy credential, and a coding CLI never reaches
it (403).

A login differs from every token moved so far: it changes. The access token expires
within minutes or hours, and many authorization servers rotate the refresh token at
every renewal, so a second refresher signs both out. Keeping the tokens secret therefore
means that the vault must not only send the requests that carry the access token but
also renew it.

This is Block C of AGENTPIER-526. It amends the out-of-scope lists of ADR 0011 to 0015
(see the end). The vocabulary (record, marker, file reason, take-in) is ADR 0011's.

The rules carried over from ADR 0011 to 0015 bind: no switch per kind, the move at the
first start in vault mode (here with an exception, decision 8), no fallback from a
marker to a file, a plain storage line, file mode unchanged.

## Alternatives considered

1. **The vault renews.** A new record kind holds both tokens and the token endpoint
   pinned at login; the forwarder renews the access token itself before it is used and
   places it on the request. The server sees the tokens once, at login, and never gets
   a token back. **Chosen by the owner** (2026-12-09).
2. **The server renews and only stores the tokens in the vault.** Protects the file,
   not the process: the server would hold both tokens at every renewal. Rejected.
3. **The vault renews on a timer and hands the server short-lived access tokens.** The
   server would hold access tokens again, and logins nobody uses would be renewed.
   Rejected.

## Decision

1. **Record kind `oauth`, record version 2.** A login is one record of kind `oauth`
   (`OAUTH_KIND`, `vault-token-wire.js`), stored as `tokens/<ref>.json` with
   `version: 2` (`OAUTH_RECORD_VERSION`; a version 1 record of this kind does not exist
   and is refused). Its members:
   - the **binding**, write-once: `origin` (where the access token may go: https, or
     http on a loopback host), `tokenEndpoint` (an absolute URL under the same rule,
     possibly on another origin), `clientId` (1 to 512 printable characters), optional
     `resource` (an absolute URL under the same rule) and optional `scope` (at most 2048
     printable characters). URLs are at most 2048 characters, without whitespace,
     control characters, credentials or fragment;
   - the **state**, which only the daemon rewrites: `access` (at least 8 characters, a
     valid `authorization` value), `refresh` (8 to 16384 characters without control
     characters), `expiresAt` (ms), `generation` (1 at the put) and `state` (`ok` or
     `relogin`).

   The placement is fixed and not stored: header `authorization`, prefix `Bearer `
   (`OAUTH_PLACEMENT`). Public clients only: there is no client secret field
   (AgentPier registers with `token_endpoint_auth_method: none`). The daemon's rewrite
   (`TokenFiles.rewrite`) keeps the stored binding, refuses a lower generation and uses
   the vault's write (temp file, fsync, rename, fsync of the folder). An `oauth` record
   counts against the 2000 records of an instance like any other.

2. **Management on the forwarder socket** (`vault/forwarder.mjs`, `token-files.mjs`).
   `PUT /.vault/tokens/<ref>` takes kind `oauth` with the binding, `access`, `refresh`
   and `expiresAt`, and stores generation 1 and state `ok` (a given generation or state
   is ignored). The same binding under a ref that
   exists answers `same` and keeps what the vault has; another binding, or `oauth` over
   another kind and the reverse, is a conflict. `GET /.vault/tokens` lists the binding,
   the placement, `expiresAt`, `generation` and `state` of such a record, never a
   token. `DELETE` and the audit lines `token-put` and `token-remove` are unchanged.

3. **Renewal inside the forwarder** (`vault/forwarder-renew.mjs`, `renewLimits`).
   - **When.** Before a forward with an `oauth` record, when `expiresAt` is less than
     **60 000 ms** away (`renewBeforeMs`), or when the request asks for the record's
     current generation to be renewed (decision 4). One renewal per ref at a time;
     other forwards of that ref wait for it. At most **8** renewals at once per
     instance (`maxRenewals`); a ninth answers `busy` (503).
   - **Request.** `POST <tokenEndpoint>` with a form body `grant_type=refresh_token`,
     `refresh_token`, `client_id`, and `resource` when the record has one (no `scope`),
     `Accept: application/json` and `Accept-Encoding: identity`. The TLS rules of every
     vault request (TLS 1.2 or newer, the certificate checked, SNI, no shared
     connection); no redirect is followed. Only a 200, 400 or 401 is read, at most
     **65 536** bytes (declared or streamed), and the whole exchange ends after
     **15 000 ms** (`timeoutMs`).
   - **A 200 with a JSON object** whose `access_token` passes the wire rules: the new
     access token; the new refresh token, or the old one when `refresh_token` is
     missing, null or empty; `expiresAt` from `expires_in` (a positive number, or a
     numeric string of up to nine digits, cut to one year), or **3 600 000 ms** from
     now when it is missing or unusable (`defaultLifetimeMs`); `generation + 1`; state
     `ok`. `token_type` is not checked. The record is written to disk before the new
     token is used.
   - **A 400 or 401** whose JSON `error` is `invalid_grant`, `invalid_client` or
     `unauthorized_client` (`terminalErrors`): state `relogin`, the tokens unchanged.
     This forward and every later one of the ref answer `relogin` until a new login
     replaces the record.
   - **Anything else** (network, TLS, a redirect, another status, a body over the cap,
     no end in time, JSON that is no object or no usable token): `refresh-failed`, the
     record unchanged; the next forward tries again.
   - **A record that changed meanwhile.** The answer is stored only while the record is
     still exactly the one the renewal started from: a record removed meanwhile
     answers `unknown-token`, one replaced or rewritten answers `refresh-failed`. A 200
     whose pair cannot be written answers `refresh-failed` and is noted and audited as
     `renew-not-stored`: the rotated refresh token is lost.
   - Both vault codes are new in `VAULT_ERRORS`: `relogin` and `refresh-failed`, both
     502 on the wire. Each renewal writes the audit line `token-renew` with the ref, the
     token endpoint's host name and an `outcome` (`renewed`, `relogin`,
     `refresh-failed`, `renew-not-stored` or `unknown-token`), and the vault's log one
     line with the same code and the ref; neither ever holds a token.
   - **No timer.** A login nobody uses is not renewed.

4. **Generation and renew headers.**
   - Every answer passed on from the destination for an `oauth` record carries
     `AgentPier-Vault-Generation: <n>`, the generation of the record the forward used.
     The vault's own refusals carry none; a destination's own header of that name is
     dropped.
   - `AgentPier-Vault-Renew: <n>` on a forward asks the vault to renew generation `n`:
     it renews only while `n` is the current generation, then forwards. A smaller `n`
     (someone renewed meanwhile) forwards with the current record without renewing; a
     larger or malformed one is `bad-request` (400). The header is ignored for every
     other kind. Both headers are never sent on to the destination.
   - The vault does not replay bodies. The caller, which buffers the body anyway,
     sends a request again once with the renew header (decision 9). This is the file
     path's "refresh once on a stale 401" without a race between callers.
   - The reflected-secret check covers the access and the refresh token, also
     percent-encoded.

5. **Forward bounds.** Kind `oauth` has the bounds of `mcp-header`
   (`forwarderLimits.kinds`) with its own count: **128** forwards at once, **600 000
   ms** to the answer's head, **900 000 ms** without traffic, **21 600 000 ms** per
   request, **67 108 864** bytes per body. A forward waiting for its renewal holds a
   place of the 128, and its wait is bounded by the head bound (then `timeout`). The
   forwarder socket accepts **864** connections per instance (`maxConnections`, before
   736). A forward that names several refs including an `oauth` one is `bad-request`;
   so is a WebSocket upgrade naming an `oauth` ref (MCP's transports need none).

6. **Protocol 8.** `protocolVersion` in `vault/agent-server.mjs` and `VAULT_PROTOCOL` in
   `key-backend-vault.js` are 8; `kindProtocol` in `token-backend-vault.js` needs 8 for
   `oauth`, and `vault/forwarder-renew.mjs` joined `vault/manifest.json`. A vault of
   protocol 7 or older keeps serving what it serves; logins stay files with
   `update-needed`, and the SSH settings ask for the update (the vault's `install`
   run again).

7. **Marker in `mcp-oauth.json`** (`McpOAuthVault`, `mcp-oauth-agentpier.js`). A login
   in the vault is the server's record without `tokens` and `obtainedAt`, with
   `vault: { ref }`: name, URL, `held: true`, the client registration and `grant` stay.
   `grant` is new in every mode: the token endpoint and the `resource` of the last token
   request of the login (`grantOf`, read from the request the SDK sends through the
   checked fetch), recorded at every login and every server-side renewal. A record with
   tokens is a file login even when it still names a vault record (an older
   AgentPier's new login after a downgrade): its stale ref is dropped at its next write
   and its record removed once the login is sealed anew, or by the start's
   reconciliation. A marker never falls back to a file: the server never renews it
   (`token()` and `#refresh` throw `IN_VAULT`), never reads it as logged out, and
   `VaultProvider.tokens()` gives the SDK no tokens for it.

8. **Put after login and at start** (`McpLoginVault`, `mcp-login-vault.js`; rules in
   `mcp-login-rules.js`).
   - **Seal.** After a completed login, after `start()` finished without a browser, and
     after every server-side renewal, `seal(serverId)` (one per server at a time):
     `putLogin` with the binding and the tokens (a missing `expires_in` gives now plus
     3 600 000 ms), one vault list proves the record (kind `oauth`, state `ok`, the same
     binding), then `store.seal` writes the marker, but only while the record still
     holds exactly the tokens, URL, client id and grant that were put and no
     server-side renewal of that server runs (`store.renewal`); otherwise the new
     record is removed again and the login stays a file. The ref the login replaced,
     and a stale ref, go afterwards unless a marker names them.
   - **Move at start** (`moveAll`, wired in `server/application/mcp-vault-wiring.js`
     `wireMcpLogins`, called from `vault-token-wiring.js` right after the MCP header
     values): `seal` for every file login with tokens, each whole or not at all, with
     the agent feature on or off. A vault that does not answer ends the run with one
     warning ("MCP OAuth logins stay in files until the next start: the key vault is
     not reachable."). The CLIs and agents are not written again: what they compile
     for such a server (the proxy URL and credential) stays the same. The stores are
     created once on the host object (`services.mcpLoginVault ??=`); the agent graph
     uses the same ones.
   - **Existing logins.** A login made before this change has no `grant` and stays a
     file (`endpoint-unknown`): the start makes no network request to find its token
     endpoint. Its next renewal by the server records `grant` and seals it, and the
     request that triggered the renewal is answered through the vault path
     (decision 9).
   - **File reasons** (`kindReason`, then `loginFileReason`, then the last failed put):
     `insecure-url` (the server URL or the recorded token endpoint is neither https
     nor http on loopback; such servers may be allowed by the login flow's address
     rule on a private network), `endpoint-unknown`, `confidential-client` (the
     registration carries a `client_secret`), `no-refresh` (no refresh token),
     `outside-limits` (a value the wire rules refuse); `update-needed`, `no-forwarder`
     and `proxy-or-ca` as for every token; `vault-unreachable`, `vault-full` and
     `vault-refused` after a failed put, remembered in memory until the next try. Such
     a login works as before: the server renews it and path (a) serves it.
   - **Removal.** A logout, deleting the server, a change of its name, URL or
     scope and a switch away from OAuth remove the marker (or tokens) and delete the
     vault record, best effort: a record left behind goes with the start's
     reconciliation. A new login replaces the record under a new ref.

9. **The proxy route (c)** (`mcp-proxy.js` `throughLogin`, `vault-upstream.js`). An
   OAuth server held by AgentPier whose record is a marker (`McpLoginVault.vaulted`)
   passes through the vault's forwarder, for agents only (a `cli:<id>` credential is
   refused with 403, as for every OAuth server).
   - `McpLoginVault.target(server)` answers the forward target (the one ref, the
     origin and the forwarder socket) after checking the vault's last list;
     `"missing"` when the vault lacks the record, the record's kind or origin differs,
     or the login was made for another URL; `"update-needed"` or `"no-vault"` when no
     vault serves it.
   - The client's `Authorization`, `Cookie`, `Accept-Encoding` and the vault's control,
     renew and generation headers never travel on; the vault sets the access token.
     Bodies are buffered (at most 32 MiB), answers stream, an SSE server's `endpoint`
     event is rewritten as before, and redirects are followed on the record's origin
     only (at most 5; the renew header goes with the first hop only).
   - **Retry.** An answer 401 that carries a generation is dropped, and the request is
     sent once more with `AgentPier-Vault-Renew: <that generation>` and the buffered
     body; the second answer passes, whatever it is. `WWW-Authenticate`, `Set-Cookie`,
     `Location` and `AgentPier-Vault-Generation` never reach the runtime.
   - **A file login moved by its own renewal.** When path (a)'s renewal ends sealed
     (`IN_VAULT`, also on the stale-token retry), that request and its waiters are
     served through path (c) at once.
   - **Answers** of the proxy itself (the runtimes' language, not UI copy):

     | Condition                                                                  | Status | `error.code`                  | Text                                                            |
     | -------------------------------------------------------------------------- | ------ | ----------------------------- | --------------------------------------------------------------- |
     | record missing (`"missing"`, or the vault's `unknown-token`)               | 401    | `agentpier_login_required`    | "Sign in to this MCP server in AgentPier."                      |
     | the vault's `relogin` (the next status read asks the vault again)          | 401    | `agentpier_login_required`    | "Sign in to this MCP server in AgentPier."                      |
     | the vault's `refresh-failed`                                               | 503    | `agentpier_refresh_failed`    | "Login renewal failed." (`retry-after: 30`)                     |
     | no vault serves it (`"no-vault"`, `"update-needed"`), socket failure       | 502    | `agentpier_vault_unreachable` | "The key vault is not reachable."                               |
     | the vault's `busy`                                                         | 503    | `agentpier_vault_busy`        | "The key vault is busy; retry shortly." (`retry-after: 2`)      |
     | the vault's `too-large`, or a body over 32 MiB                             | 413    | `request_too_large`           | "The request is too large for the key vault."                   |
     | the vault's `timeout`                                                      | 504    | `upstream_timeout`            | "The MCP server did not answer in time."                        |
     | a redirect not followed                                                    | 502    | `upstream_redirect_refused`   | "The MCP server redirected to a URL AgentPier does not follow." |
     | any other vault code (`bad-request`, `unreachable`, `tls`, `reflected`, …) | 502    | `upstream_unreachable`        | "MCP server unreachable."                                       |

     Each refusal logs one line per server and code, "AgentPier's MCP proxy refused a
     request for server <id> (<code>).": never a token, URL or path.

10. **Status from the list** (`McpLoginVault.status`, through `AgentPierMcpOAuth.status`
    and `McpOAuthHolders.decorate`). A marker reads from the vault's list, asked at most
    every 5 s and at once after the proxy saw `relogin`: **connected** with the
    record's expiry (`oauthStorage: "vault"`); **login required** when its state is
    `relogin` (storage `vault`), or when the vault lacks the record or the URL changed
    (storage `missing`); **unknown** with storage `missing` and the reason
    (`no-vault`, `no-forwarder`, `update-needed`) while no vault serves it, and
    `vault-unreachable` while the vault's last list failed or it has not answered one
    since the start: the vault may only be stopped. A marker never reads connected or
    logged out from a list the vault did not answer; the next list that succeeds (at
    most 5 s later) reads it again. A file login keeps today's status, with
    storage `file` and its reason in vault mode. The server list shows the badge
    **In the key vault** and one line: "The login is kept in the key vault, which
    renews it.", "The login stays in a file: <reason>.", "The login is in the key
    vault, which is not available: <reason>." or "The login is no longer in the key
    vault. Log in again." (German "Key-Vault"). No page, tab or action was added, so
    the search index is unchanged.

11. **Reconciliation, counts, export and take-in.** `McpLoginVault.tokenStore()` joins
    the adapters of `vault-token-wiring.js`:
    - at start, `oauth` records no marker names are removed. The adapter's markers are
      read only after the seals in flight settled (the runtime proxy listens by then,
      and a server-side renewal may seal meanwhile). Without the login file the
      markers are unknown (`TOKEN_STORE_ABSENT`) and the records stay. A login file
      that cannot be read (invalid JSON, no access) leaves the logins out of the token
      step with one warning ("MCP OAuth logins could not be read at start (<code>).");
      the other kinds go on, and the `oauth` records stay;
    - the vault notice counts a marker as one token; a file login counts as left in a
      file. One the vault cannot take carries its own reason and does not count as
      outside the limits: when only such logins are left, the notice's reason is
      `login-renewal` if each waits for its next renewal (`endpoint-unknown`), else
      `login-own-reason`, and the server's own line names the true reason;
    - `export` (`scripts/vault-export-tokens.mjs`) writes an `oauth` record as the
      vault stores it, version 2 with both tokens, to
      `vault-export/http-tokens/<ref>.json`; in file mode the start takes it in: the
      marker naming the ref becomes a file login with those tokens (the remaining
      lifetime as `expires_in`), or a logged-out login when the record's state was
      `relogin`. The export reads the record with the vault stopped and deletes it in
      the same run, and only a start in file mode takes the file in, so the vault never
      renews a login after its export: the exported refresh token is the current one.

### Failure behaviour

| Situation                                                    | Agents through the proxy                                                               | Logins and status                                                                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vault down                                                   | 502 `agentpier_vault_unreachable`; nothing falls back to a file or a direct connection | "unknown", storage missing, `vault-unreachable` from the first list the vault does not answer; a new login stays a file with `vault-unreachable` |
| Vault older than protocol 8                                  | logins in files as before; a marker answers 502 `agentpier_vault_unreachable`          | logins stay files (`update-needed`); a marker reads missing (`update-needed`)                                                                    |
| Vault mode without a forwarder socket                        | as above                                                                               | `no-forwarder`                                                                                                                                   |
| Proxy or own CA on the server                                | a marker is still forwarded (the vault uses neither) and may fail                      | new logins stay files (`proxy-or-ca`)                                                                                                            |
| Record missing                                               | 401 `agentpier_login_required`                                                         | **Login required**, storage missing; a new login fixes it                                                                                        |
| Token endpoint refuses (`invalid_grant`, …)                  | 401 `agentpier_login_required` for every request                                       | **Login required**, storage vault; a new login replaces the record                                                                               |
| Token endpoint fails otherwise (5xx, network, slow, too big) | 503 `agentpier_refresh_failed`, `retry-after: 30`; the next request tries again        | unchanged                                                                                                                                        |
| Eight renewals running                                       | 503 `agentpier_vault_busy`                                                             | unchanged                                                                                                                                        |
| Crash between the token answer and the write                 | a rotated refresh token is lost: the next renewal fails, then **Login required**       | new login                                                                                                                                        |
| File mode with markers left                                  | 502 `agentpier_vault_unreachable`                                                      | "unknown", storage missing (`no-vault`); a new login is a file login; `export` first avoids it                                                   |
| Login file absent                                            | no AgentPier login                                                                     | records kept; servers need a new login                                                                                                           |
| Login file unreadable                                        | AgentPier cannot read its logins, as before this change                                | the start's token step leaves the logins out with a warning; records kept                                                                        |
| AgentPier downgraded                                         | the older release reads a marker as held and logged out (**Login required**)           | see Consequences                                                                                                                                 |

### Changes made during implementation

- **Existing logins move after their next renewal, not at the first start.** The SDK
  discovers the token endpoint at every call and the file never stored it, so the
  design's "existing logins move at the first start" could not be met from the file.
  `grant` is now recorded at every login and server-side renewal; a login without it
  stays a file (`endpoint-unknown`) and moves right after its next renewal by the
  server, no network at start (and the endpoint and `resource` are those the
  authorization server really accepted). A login nobody uses does not move.
- **The token endpoint follows the origin rule** (https, or http on a loopback host),
  not "a full https URL": the test authorization server is loopback HTTP and the real
  daemon cannot be given a test CA.
- **More file reasons**: `insecure-url` (plain HTTP to a private network, which the
  login flow's address rule allows but the vault's origin rule does not),
  `confidential-client`, `no-refresh`, `endpoint-unknown`, `outside-limits`, and the
  put failures `vault-unreachable`, `vault-full` and `vault-refused`.
- **Export and take-in** of `oauth` records (the design was silent): exported as
  version 2 with both tokens, taken back as a file login.
- **Header details**: the generation header only on answers passed on from the
  destination; a renew number above the current generation or malformed is
  `bad-request`, one below it forwards without renewing; the renew header is ignored for
  other kinds and sent with the first hop of a redirect chain only.
- **Budgets**: a full renewal budget answers `busy` (503); a forward waiting for a
  renewal counts against the kind's 128 and waits at most the head bound;
  `maxConnections` grew by 128 to 864.
- **The renewal checks the record it started from** before it writes: a record removed
  meanwhile is `unknown-token`, one replaced is `refresh-failed`; a 200 that cannot be
  stored is audited as `renew-not-stored`. `expires_in` is cut to one year and may be a
  numeric string; an empty `refresh_token` keeps the stored one; `token_type` is not
  checked (MCP requires Bearer; another type fails at the server anyway).
- **Missing `expires_in` at login** counts as one hour in the vault record (the file
  path treats such a token as never expiring), so such a server is asked for a renewal
  once an hour while in use.
- **No seal while the server renews a login**, and the seal compares tokens, URL,
  client id and grant: otherwise a seal could land during a renewal and leave a marker
  next to tokens the SDK was about to write, or a login renewed by the start's
  `auth()` could be sealed with old tokens. The server's own renewal holds the mark
  only around `auth()`, so the seal that follows it lands.
- **Tokens win over a vault member.** A record with tokens and a `vault` ref (an older
  AgentPier's new login after a downgrade) is a file login; its stale record goes.
- **A request whose file login its renewal sealed** (`IN_VAULT`) is served through path
  (c) within the same request instead of failing.
- **Proxy answers.** The vault's `relogin` and `unknown-token` answer the runtime 401
  `agentpier_login_required` and `refresh-failed` 503 `agentpier_refresh_failed`, the
  same answers as path (a), instead of passing the vault's 502.
- **A marker without a serving vault** reads "unknown" with storage missing and the
  reason, not "login required": the vault may only be stopped.
- **Reconciliation**: the logins' adapter waits for seals in flight; a missing login
  file keeps the records (`TOKEN_STORE_ABSENT`, as the databases do); an unreadable one
  skips only the logins' part of the token step with a warning, not the whole step.
- **The aggregate status** first counted a login the vault cannot take (also
  `endpoint-unknown`, which moves later) as `outside-limits`; that told the owner the
  token was too long or too short. It now reads `login-renewal` when only logins that
  wait for their next renewal are left, else `login-own-reason`; the server's line
  gives the true reason.
- **Stores on the host object**: the move must run with the agent feature off, so the
  single `McpOAuthVault` and `McpLoginVault` are created lazily on the services
  (`mcpLoginVaultFor`) and the agent graph uses them.
- **The audit action `token-renew`** was added; the design named management lines only.

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored value
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

The server sees the tokens once, at login, as it sees any other key once when the owner
enters it, and for a login that stays a file as before. A login made before this change
is renewed once more by the server before it moves. The token endpoint is pinned at
login, as part of the write-once binding: nothing after the login can make the vault
send the refresh token elsewhere. The token endpoint's address was checked by the login
flow's address rule (`oauth-fetch.js`) when the login was made, not at each renewal.

## Consequences

- In vault mode, a moved login's tokens are in no file AgentPier writes from then on:
  `mcp-oauth.json` keeps the registration, the URL, the grant and the marker. No
  process of the AgentPier user can read the tokens from the vault.
- Agents keep using such a server under its name, with the same proxy URL and
  credential; nothing is compiled again at the move.
- The vault is the only refresher of a moved login. A rotated refresh token is stored
  before the new access token is used.
- The logins move after the vault's `install` has run again for protocol 8: logins
  made from then on at once, logins made before this change after their next renewal
  by the server.
- Backups never held these logins (`model-logins/` is in no backup); a restored
  installation signs in again ([backups](../backups.md#tokens-in-the-key-vault)).
- Downgrading AgentPier: an older release reads a marker as held and logged out
  (**Login required**); a login made there is a file login again (its vault record goes
  at the next start of this release). A sign-out made on the older release can be
  undone by the upgrade (see Limits). `export`, one start of this release in file mode
  (it takes the logins in), then the downgrade, keeps the logins.

## Limits that remain

- **Use is not protected** (ADR 0009, AGENTPIER-531): any process of the user can use a
  login's record through the forwarder socket (the vault renews it for that process,
  too), and an agent's proxy credential while AgentPier runs. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol
  10 the forwarder needs the installation's access key: only unsandboxed processes, and a sandboxed session whose working directory or profile covers the data directory, can still use the records directly.
- **A crash between the token endpoint's answer and the write** loses a rotated refresh
  token: the next renewal fails and the login needs a new sign-in. A hard kill
  (SIGKILL) in the middle of a renewal was not run.
- **No timer**: a login nobody uses is not renewed; a refresh token that expires from
  disuse needs a new login, as before.
- **No address rule inside the vault**: neither the forward nor the renewal checks the
  address a host name resolves to (ADR 0013 limit); redirects are followed on the
  record's origin only, a redirect from the token endpoint not at all.
- **Logins that stay files**: plain HTTP off loopback, confidential clients, logins
  without a refresh token, values outside the wire rules, logins made before this
  change until their next renewal, and every login while the vault is older, serves no
  forwarder, or AgentPier runs with a proxy or its own CA. The server renews those, as
  before, in one flight per login (also the renewal **Log in** tries first). A passing
  failure of the token endpoint (5xx, 408, 429, `server_error`, an answer that cannot
  be read, no answer) keeps the tokens and answers 503 `agentpier_refresh_failed` like
  the vault, and a logout, removal or new login during a renewal wins: the renewal
  sends no other refresh token, registers no client and brings back no tokens. A
  browser login keeps a new client registration until it completes, completes with the
  client it started with, and a refused code exchange drops neither the tokens nor the
  client held (AGENTPIER-545).
- **A vault put back to protocol 7** no longer reads version 2 records: the logins read
  missing (`update-needed`) until the vault is updated again; the record files stay.
- **Status is as fresh as the last list** (at most 5 s old when the list is read, at
  once after a `relogin`); a vault that stops reads as not available from the first
  list it does not answer, and the MCP list has no live topic.
- **The old file content is replaced, not overwritten in place**: the login file is
  written by temp file and rename, so the blocks that held the tokens are not erased.
  Each write syncs the file and its folder (`fsync`), so a marker outlives a power cut
  as the vault's record does; on macOS `fsync` does not flush the drive's cache
  (`F_FULLFSYNC` would), the same limit as the vault's own files.
- **A login made before this change without `expires_in`** in its token answer never
  falls due on the server side (the file path reads such a token as never expiring),
  so it records no `grant` and moves only after a 401 from its server or a new
  **Log in**.
- **A sign-out on an older release can be undone by the upgrade**: the older code keeps
  the `vault` member, so after the upgrade the record is a marker again and the vault
  still holds its record.
- **One new TLS connection per request and per renewal**, all in the one vault process.

## Verification

Unit tests cover the wire rules (`vault-token-wire.test.js`), the record files and the
rewrite (`vault-token-files.test.js`), the renewal with every outcome, the limits, the
record check before the write and the log and audit lines (`vault-forwarder-renew.test.js`),
the forwarder for the kind (`vault-forwarder-oauth.test.js`: placement, generation
header, waiting forwards, renew header, budgets, reflected refresh token, a client
leaving during a renewal), the bounds and connections (`vault-forwarder.test.js`,
`vault-forwarder-upgrade.test.js`, `vault-agent-server.test.js`, `vault-manifest.test.js`),
the rules (`mcp-login-rules.test.js`), the proxy's path (c)
(`mcp-proxy-login-vault.test.js`: the retry, two clients renewing once, every answer,
CLI refusal, dropped headers, log lines, `IN_VAULT`), the export
(`vault-export-tokens.test.js`), the status lines (`mcp-login-storage-line.test.js`,
`mcp-oauth-status-render.test.js`) and `vault-status.test.js`.

Integration tests against the real vault daemon, unprivileged: `mcp-login-vault.test.js`
(seals, failed and unproven puts, renewals racing a seal, stale markers, reasons,
status, logout, removal, a changed URL, the adapter), `mcp-login-vault-wiring.test.js`
(the start's move, agents off, the reconciliation waiting for a seal, a missing and an
unreadable login file, an older vault, take-in), `token-backend-vault.test.js`,
`vault-forwarder-daemon.test.js` and `vault-token-move.test.js`; and
`mcp-oauth-agentpier.test.js` (the recorded grant, the seal's checks, a login file of
the previous version, tokens over a stale marker, no server renewal of a marker).
`mcp-login-vault-e2e.test.js` runs a login made in AgentPier
through the real daemon against a fake MCP and authorization server
(`tests/helpers/mcp-oauth-test-server.js`): rotation, one shared renewal, a stale token
after a 401, a transient and a terminal failure, a daemon restart keeping the rotated
token, a login made before this change moving at its next renewal with that request
answered, and a sweep that finds no token outside the vault.

**Open assumptions, verified by no run**, for the release test in
[testing](../testing.md#mcp-oauth-logins-in-the-key-vault): real OAuth MCP servers
(their rotation behaviour, their handling of `resource`, the error bodies of their
token endpoints) and a hard kill (SIGKILL) of the vault in the middle of a renewal.

## Out of scope

The ChatGPT login: it stays the file `<data>/model-logins/chatgpt.json` in vault mode
too, because OpenClaw needs the real access token in its own store (it reads the
account id from it and calls chatgpt.com directly for the usage display, realtime voice
and model discovery); AGENTPIER-544. Logins a CLI or OpenClaw holds itself (Codex's
`.credentials.json`, OpenClaw's own MCP logins); confidential clients; a renewal timer;
an address rule inside the vault; keeping processes of the AgentPier user from using a
record (AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); and any change to file mode.

This ADR amends [ADR 0011](0011-http-tokens-in-the-vault.md),
[ADR 0012](0012-github-tokens-in-the-vault.md),
[ADR 0013](0013-model-keys-in-the-vault.md),
[ADR 0014](0014-agent-service-keys-in-the-vault.md) and
[ADR 0015](0015-mcp-headers-in-the-vault.md): their out-of-scope lists named OAuth
logins, and the current protocol (8) and forwarder connection limit (864) are this
ADR's.
