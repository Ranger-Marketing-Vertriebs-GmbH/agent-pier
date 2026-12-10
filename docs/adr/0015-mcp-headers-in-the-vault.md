# MCP header secrets in the key vault, used through AgentPier's MCP proxy

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-09

---

## Context

[ADR 0011](0011-http-tokens-in-the-vault.md) to
[ADR 0014](0014-agent-service-keys-in-the-vault.md) put the API tokens of the AgentPier
server, GitHub tokens, provider keys and the agents' service keys into the key vault.
The header values of remote MCP servers (transport `http` or `sse`, authentication
**Headers (token)**) were still plaintext that every process of the AgentPier user
could read, and AgentPier copied them into every place that runs such a server:

| Place                                                       | What it held                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `<data>/mcp-servers/servers.sqlite`, table `server_secrets` | one row per header (kind `header`), the value in plain text                    |
| Claude Code `~/.claude.json` `mcpServers`                   | the server URL and every header value                                          |
| Codex `~/.codex/config.toml` `mcp_servers`                  | the server URL and every value in `http_headers`                               |
| OpenCode `opencode.json(c)` `mcp`                           | the server URL and every header value                                          |
| Managed accounts' profiles                                  | the same entries, copied by the shared CLI profile projection                  |
| OpenClaw `openclaw.json` `mcp.servers`                      | the server URL and every header value                                          |
| Hermes agent `.env` (and `config.yaml`)                     | the server URL and every header value in `.env`, referenced from `mcp_servers` |
| Backups with credentials                                    | the rows sealed in the passphrase capsule (`mcp-server-secrets/servers.json`)  |

This decision moves the header values of such servers into the vault in vault mode.
CLIs and agents get an entry of **AgentPier's MCP proxy** (the `/mcp/<server id>` route
of the runtime proxy, which already carried OAuth servers for agents) with a proxy
credential of their own; the proxy sends each request through the vault's forwarder,
which adds the headers. The vocabulary (record, marker, file reason, take-in) is ADR
0011's. This is Block B of AGENTPIER-526. It amends the out-of-scope lists of ADR 0009
and ADRs 0011 to 0014 (see the end).

Owner decision (2026-12-09): the proxy entry replaces the header in the owner's own
home CLI files too. A CLI started outside AgentPier reaches these servers only while
AgentPier runs.

The rules carried over from ADR 0011 to 0014 bind: no switch per kind, the move at the
first start in vault mode, no fallback from a marker to a file, markers in backups, a
plain storage line, file mode unchanged byte for byte.

## Alternatives considered

1. **Extend AgentPier's MCP proxy.** `RuntimeProxy` (`model-logins/runtime-proxy.js`)
   with its `/mcp/<serverId>` route (`mcp-servers/mcp-proxy.js`) already was a
   Streamable HTTP and SSE pass-through with scoped credentials (`apx1.<scope>.<mac>`),
   a stable loopback port, SSE `endpoint` rewriting and a compile seam for both agent
   runtimes (`proxiedServers`). It gains a second way to reach a server: through the
   vault's forwarder with the server's records. CLIs become consumers too. **Chosen.**
2. **A new door in the GitHub broker** (like `/svc/…`). Rejected: it would duplicate
   the SSE rewriting, redirect handling and credential scheme the proxy already has,
   and OAuth logins held by AgentPier (Block C) live in the same proxy.
3. **Each runtime reads the header from an environment variable or a helper that asks
   the vault.** Rejected: the value would still reach the runtime's process and logs,
   and the three CLIs and two agent runtimes share no such mechanism.

## Decision

1. **Record kind and bounds (vault protocol 7).** One record per header row, kind
   `mcp-header` (`MCP_HEADER_KIND` in `vault-token-wire.js`), bound to the server URL's
   origin and the placement `{ in: "header", name: <lower-case name>, prefix: "" }`; a
   record of this kind with another placement is refused. Its own bounds in
   `forwarderLimits.kinds` (`vault/forwarder.mjs`): 128 forwards at once, 10 minutes to
   the answer's head, 15 minutes without traffic, 6 hours per request, 64 MiB per body.
   The forwarder socket accepts 736 connections per instance (608 + 128). The vault
   holds at most **2000** token records per instance (`tokenLimits.maxTokens`, before
   500); the server reads a list reply of up to 4 MiB (`vault-token-client.js`). The
   kind has no WebSocket budget, so an upgrade naming it is `bad-request`.

2. **Several refs per forward.** `AgentPier-Vault-Token` may name up to 16 refs,
   comma-separated (`MAX_FORWARD_REFS`, `forwardRefs`; `vault/forwarder-records.mjs`
   `resolveForward`). Several refs are accepted only when every one is stored, every
   record is of kind `mcp-header`, all share one origin and their header names are
   distinct; otherwise `bad-request` (400), and a ref the vault does not hold
   `unknown-token` (404). The forwarder removes the client's header of each record's
   name and sets the record's value; the reflected-secret check covers every record. A
   single ref behaves as before for every kind; a path placement is honoured only for a
   one-record forward. The reflected-secret check skips an `mcp-header` secret of **at
   most 16 characters** (`MAX_UNCHECKED_MCP_HEADER_LENGTH`): values such as `2` or
   `application/json` are no secrets and would fail ordinary answers.
   - **Protocol 7.** `protocolVersion` in `vault/agent-server.mjs` and `VAULT_PROTOCOL`
     in `key-backend-vault.js` are 7; `kindProtocol` in `token-backend-vault.js` needs
     7 for `mcp-header`. A vault of protocol 6 or older keeps serving what it serves;
     header values stay files with `update-needed`, and the SSH settings ask for the
     update.

3. **Which servers move.** A server with transport `http` or `sse` and header
   authentication moves as a whole, at the start and at every save, when all of this
   holds (`headerFileReason`, `mcp-header-rules.js`); otherwise every value stays
   plaintext with a reason:
   - the URL is `https:`, or `http:` on loopback (else `insecure-url`);
   - 1 to 16 header rows; every name, lower-cased, is a valid placement for the vault
     (not one it reserves, at most 64 characters) and distinct after lower-casing;
     every value printable ASCII without leading or trailing spaces, at most 16384
     bytes (else `outside-limits`);
   - the backend takes the kind (else `update-needed`, `no-forwarder` or `proxy-or-ca`,
     as for every token), and the instance has a forwarder socket (else
     `no-forwarder`, `McpHeaderVault.kindReason()`);
   - the vault has room (else `vault-full`, remembered in memory until the next try).

   A server whose rows hold only some markers is never served with part of its
   headers (decision 6).

4. **Markers in `server_secrets.value`.** A moved row's value is the marker
   `"\x1f" + "agentpier-vault:" + <ref>` (`mcp-header-markers.js`), not a column or
   table of its own: the backup code is unchanged (the public copy drops
   `server_secrets`; the capsule carries the rows as they are), and the restore's value
   check accepts U+001F. `McpServerStore.secrets()` leaves markers out, so no compile
   ever sees one. An owner value that starts with the marker prefix is refused (400
   `headerValueReserved`) in every mode, and a CLI entry with such a value is not
   adoptable (`invalid`).
   - **Move at start** (`mcp-header-move.js`): per server, put one record per row,
     prove all through one vault list, then write every marker in one transaction while
     the rows still hold exactly those values, with `secure_delete` and the settle of
     `plaintext-erasure.js`. A refused put, a failed proof or a changed row removes the
     new records again; a full vault marks the server `vault-full`; an unreachable
     vault ends the run (its records go with the reconciliation).
   - **Saves** (`McpHeaderVault.seal`/`settle`, `central-changes.js`): the records of
     new values are put and proven first; the store then writes the complete header map
     with the markers; afterwards each ref that no marker names any more is removed,
     best effort. A save that changes the server's origin, or makes the server leave
     the vault's rules, while a stored marker would stay answers 409
     `MCP_HEADERS_REENTER` ("Enter every header value again: …"); with every header
     given again it proceeds. A full vault answers 409 `MCP_HEADERS_VAULT_FULL` for a
     server already in the vault and leaves any other server a file (`vault-full`). A
     vault that does not answer fails a save that puts records with 503 before anything
     is stored. Deleting a server or a header removes its records; switching to OAuth
     drops them. Outside vault mode a save that would leave a stored marker beside
     plaintext (new or stored) answers the same 409 `MCP_HEADERS_REENTER`; one that
     gives every header stores them as plaintext.
   - **No plaintext residue.** Every store write that replaces or deletes a plaintext
     header row of a server that holds a marker before the write, or gets one with it
     (a save that seals stored values, a delete, a switch to OAuth), runs with
     `secure_delete` and the settle of `plaintext-erasure.js`, as the move does
     (`eraseHeaderRows`, `mcp-header-markers.js`).
   - **Reconciliation, take-in.** `McpHeaderVault.tokenStore()` joins the adapters of
     `vault-token-wiring.js`: at start, records no marker names are removed; in file
     mode, values `export` wrote are taken back into their rows. The vault notice counts
     a server once (`markerGroups`).

5. **The proxy route (b).** `/mcp/<serverId>` accepts a server when (a) it is an OAuth
   server whose login AgentPier holds (unchanged), or (b) its authentication is
   headers and a row holds a marker (`McpHeaderVault.vaulted`). For (b)
   (`mcp-proxy.js` `throughVault`, `vault-upstream.js`):
   - `McpHeaderVault.target(id)` answers `{ refs, names, origin, socket }` after
     proving every record's kind and binding against the vault's last list;
     `"missing"` for a marker the vault does not hold, a malformed one, a record of
     another kind or binding, or a server whose other rows are plaintext;
     `"no-vault"` outside vault mode, without a forwarder socket, or when the vault has
     not listed and does not answer.
   - The request goes as plain HTTP over the forwarder socket with the refs. The
     client's `Authorization`, `Cookie`, `Accept-Encoding`, the vault's own control
     headers and every header a record sets never travel on.
   - Request bodies are buffered (at most 32 MiB, as for OAuth servers); answers
     stream; an SSE server's `endpoint` event is rewritten to
     `/mcp/<id>/message?target=<path>` as before, and the POSTs there go through the
     vault too. `WWW-Authenticate`, `Set-Cookie` and `Location` are dropped, so no
     client starts an OAuth flow or follows a redirect itself.
   - **Redirects.** 301, 302, 303, 307 and 308 to the records' own origin are followed
     through the vault, at most 5 hops, with fetch's method rules (shared with the OAuth
     path, `redirectedRequest`); any other origin, a sixth hop or an unreadable
     `Location` ends as 502. The OAuth path's address rule does not apply: the vault
     connects, and it has no address policy (ADR 0013 limit). No 401 replay: there is
     nothing to renew.
   - **Answers** of the proxy itself (the runtimes' language, not UI copy):

     | Condition                                                    | Status | `error.code`                  | Text                                                                                              |
     | ------------------------------------------------------------ | ------ | ----------------------------- | ------------------------------------------------------------------------------------------------- |
     | record missing (`"missing"`, or the vault's `unknown-token`) | 502    | `agentpier_header_missing`    | "A header of this MCP server is no longer in the key vault. Enter the header again in AgentPier." |
     | vault not reachable (`"no-vault"`, socket failure)           | 502    | `agentpier_vault_unreachable` | "The key vault is not reachable."                                                                 |
     | the vault's `busy`                                           | 503    | `agentpier_vault_busy`        | "The key vault is busy; retry shortly." (`retry-after: 2`)                                        |
     | the vault's `too-large`, or a body over 32 MiB               | 413    | `request_too_large`           | "The request is too large for the key vault."                                                     |
     | the vault's `timeout`                                        | 504    | `upstream_timeout`            | "The MCP server did not answer in time."                                                          |
     | a redirect not followed                                      | 502    | `upstream_redirect_refused`   | "The MCP server redirected to a URL AgentPier does not follow."                                   |
     | any other vault code (`unreachable`, `tls`, `reflected`, …)  | 502    | `upstream_unreachable`        | "MCP server unreachable."                                                                         |

     Each refusal logs one line per server and code, "AgentPier's MCP proxy refused a
     request for server <id> (<code>).": never a value, URL, path or header name.

6. **Consumers and credentials.** The credential scope stays `["mcp", serverId,
consumer]`. Agents are as before (`openclaw` for the Gateway, a Hermes agent's
   runtime id; `proxy-access.js`). New: `cli:<cliId>` for `claude`, `codex` and
   `opencode`, valid while the server is bound to that CLI and a row holds a marker
   (`mcpConsumerAccess` in `runtime-proxy-wiring.js`); a CLI credential never reaches
   an OAuth server (403). One credential per server and CLI; the owner's home files and
   the managed accounts share it through the profile projection. After the start's
   move, a save or adoption that moves a server, and a take-in in file mode, each CLI
   bound to such a server carries its canonical profile to every managed account that
   already shares it at once (`CliMcpBindings.reconcileAll(moved)`,
   `SharedCliProfiles.project`), so a dormant account keeps no old entry.

7. **What gets compiled.** A server with markers is served only where the proxy can
   reach the vault (`McpHeaderVault.serves`: vault mode with a forwarder socket):

   | Place                                        | Header server in the vault, proxy listening                                                                                  | Proxy not listening (`proxy`) or nothing serves it (`vault`: file mode, no token backend, no forwarder) |
   | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
   | CLI entry (3 CLIs), owner files and profiles | `http://127.0.0.1:<port>/mcp/<id>` and `Authorization: Bearer <credential of cli:<id>>` (`cli-reconciler.js` `throughProxy`) | AgentPier's entry removed; status _could not write_ with the reason                                     |
   | OpenClaw `mcp.servers`                       | the same URL and the Gateway's credential (`mcp-inputs.js` `proxiedServers`)                                                 | skipped (`null` secrets), never the real URL without headers                                            |
   | Hermes `config.yaml` / `.env`                | the proxy URL and the agent's credential in `.env`                                                                           | skipped                                                                                                 |

   The transport stays the server's own (`http` or `sse`); Codex still takes no SSE.
   A server that is a file compiles exactly as before.

8. **The runtime proxy is a host service.** It and its `/mcp` route moved from the
   agent graph into the host services (`hostRuntimeProxy`,
   `server/application/runtime-proxy-wiring.js`): same `model-logins/proxy.json` (port
   and key), so compiled credentials stay valid. It listens on its saved loopback port
   with or without agents and closes only at shutdown. It never listens inside the
   instance's own ports (the web port and, with a leased dev block, `AGENTPIER_PORT` to
   `AGENTPIER_PORT + AGENTPIER_PORT_COUNT − 1`; `ownPorts` in `dev-ports.js`): a saved
   or assigned port there is given up for another, which is saved. When the proxy gave
   up its saved port (taken, or inside that block), the Hermes agents apply again once
   the server listens, or when the agent feature is switched on: their homes name the
   proxy URL and compile only at an apply (`applyAgentsAfterProxyMove`,
   AGENTPIER-543). Switching agents off removes
   only the ChatGPT route (also when the agent graph cannot be built). A start that
   cannot listen warns once ("AgentPier's runtime proxy could not listen yet.") and is
   tried again at the next start's token step, not by a timer.

9. **Start wiring** (`server/application/mcp-vault-wiring.js`, called from
   `vault-token-wiring.js` after the GitHub tokens and before the provider keys).
   `McpHeaderVault` exists whenever the MCP store does, in every mode, so marker-shaped
   input is refused and a server with markers is recognised everywhere. In vault mode
   the step starts the proxy (a second start is the same listen), moves every eligible
   server, then reconciles the CLIs whenever a server moved or any server is in the
   vault (no write when nothing changed), and requests the agents' refresh when a
   server moved or a server in the vault is bound to an agent, directly or through a
   lead: an earlier start may have skipped them while the proxy did not listen, the
   port may be new, and Hermes homes compile only at an apply. The move is not held
   back by an agent recovery or a switched-off agent feature; the refresh goes through
   the same gates as the provider and service keys. In file mode the CLIs are
   reconciled when values were taken back in or markers are left (the servers are then
   skipped), and the agents refreshed when values were taken back in or a server with
   markers is bound to an agent.

10. **Proxy entries are never adopted.** An entry whose URL is `http:` on a loopback
    host (`127.0.0.1`, `localhost` or `[::1]`) with the path `/mcp/<id>` and an
    `Authorization` header `Bearer apx1.…` (header name and scheme in any case;
    `isProxyEntry`, `cli-native.js`) is AgentPier's own: a find of this shape is listed as not adoptable
    ("Points to AgentPier's MCP proxy and only works through it; it stays in the
    CLI."), and a conflict or taken name of this shape offers only **Write AgentPier's
    version** (no **Adopt the change**, no **Take over the CLI's entry**; `claim`
    answers 409). Adopting a find that carries plaintext headers stores the values
    first (as before) and moves the server into the vault right after
    (`mcp-cli.js` `moveAdopted`), then reconciles the CLIs once.

11. **Sandboxed sessions.** The session start of a CLI with a server in the vault whose
    entry is _written_ opens the proxy's port in the sandbox (`--open-port`,
    `cli-bindings.js` `prepare`), as the GitHub and model doors do.

12. **UI.** In vault mode the server's details show one line under **Headers**:
    "Headers are kept in the key vault.", "Headers stay in a file: <reason>." or
    "Headers are no longer in the key vault. Enter them again." (German "Key-Vault";
    the reasons are GitHub's plus `insecure-url`, `outside-limits` and `vault-full` in
    MCP wording). A server with markers outside vault mode reads "missing". The CLI
    status gains the reasons `proxy` ("the values are in the key vault and AgentPier's
    MCP proxy is not running yet; the entry follows once it runs") and `vault` ("the
    header values are in the key vault, which AgentPier does not use now; enter the
    headers again"). The vault notice counts MCP server headers among the API tokens.
    No page, tab or action was added, so the search index is unchanged.

### Failure behaviour

| Situation                                         | CLIs and agents                                                                                                  | Saves                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Vault down                                        | 502 `agentpier_vault_unreachable`; nothing falls back to a direct connection                                     | 503 for a save with values to put, nothing stored                                           |
| AgentPier not running, or its proxy not listening | the CLI cannot connect; at the next start entries are removed (`proxy`) until it listens, agents skip the server | unaffected                                                                                  |
| Record missing                                    | 502 `agentpier_header_missing`; storage line "missing"                                                           | entering every header again fixes it                                                        |
| Some rows markers, some plaintext                 | "missing" everywhere; never forwarded with part of its headers                                                   | vault mode: a save seals the plaintext; file mode: 409 re-enter until every header is given |
| Vault older than protocol 7                       | values stay files (`update-needed`), compiled as in file mode                                                    | plaintext with reason                                                                       |
| Vault mode without a forwarder socket             | values stay files (`no-forwarder`); a server with markers is skipped (`vault`)                                   | plaintext; a kept marker → 409 re-enter                                                     |
| Proxy or own CA on the server                     | values stay files (`proxy-or-ca`)                                                                                | plaintext with reason                                                                       |
| File mode with markers left                       | skipped: CLI entries removed (`vault`), agents skip it                                                           | 409 re-enter while a marker would stay beside plaintext; every header given → plaintext     |

### Changes made during implementation

- **Short values.** The design skipped the reflected check for secrets "shorter than
  16 characters" so that `application/json` passes; it has exactly 16, so the rule is
  "at most 16".
- **Marker shape.** The design left the marker open; it is the row's value itself
  (decision 4), so that backups need no change, and marker-shaped owner input is
  refused.
- **Re-entering headers and a full vault.** The 409 answers of decision 4 were not in
  the design.
- **Recognition and serving are separate.** `vaulted(id)` (any marker row) decides
  that a server never compiles with its real URL; `serves` (vault mode with a
  forwarder socket) decides whether it compiles through the proxy. Outside it the
  server is skipped with the CLI reason `vault`; without a listening proxy the reason
  is `proxy`. Vault mode without a forwarder socket keeps values as files
  (`no-forwarder`).
- **Half-moved servers.** A server with some markers and some plaintext rows (an
  interrupted take-in) answers "missing" in every mode and is never forwarded with part
  of its headers.
- **Every start reconciles.** The design reconciled once after the move; every start
  with a server in the vault now reconciles the CLIs (no write when nothing changed),
  so a start whose proxy failed earlier writes the entries again, and refreshes the
  agents when a server moved or one in the vault is bound to an agent (directly or
  through a lead). File mode with markers left does the same.
- **Managed profiles follow at once.** The projection to managed accounts ran only at
  each account's session start, so a dormant account kept the plaintext entry; a move
  (or a take-in) now projects to every managed account that already shares the CLI.
  An account added since the last import is left out: the projection runs no
  first-sharing import (AGENTPIER-543).
- **The proxy stays out of the instance's own ports.** As a host service it listens
  at the first start; on port 0 the OS could hand it a port of a leased dev block.
- **Redirect replay** needs a buffered body, so the proxy sends through
  `vault-upstream.js`, not the broker's one-ref `forwardExchange`.
- **The proxy drops the vault's control headers** a client sends, besides the record
  names, `Authorization`, `Cookie` and `Accept-Encoding`.
- **A full vault** is remembered per server in memory only (`fullIds`), not stored.
- **The ChatGPT route** is removed also when the agent graph fails to build after it
  was registered, since the proxy now outlives the graph.

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored value
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

## Consequences

- In vault mode, a moved server's header values are in no file AgentPier writes from
  then on: not in SQLite, a CLI file, a managed profile, `openclaw.json`, a Hermes home
  or a log. No process of the AgentPier user can read them from the vault.
- CLIs and agents keep using the server under its name, with the same tools, over
  Streamable HTTP or legacy SSE. AgentPier sees all content, only not the values.
- A CLI started outside AgentPier, in a terminal, reaches these servers only while
  AgentPier runs.
- The values move at the first start in vault mode after the vault's `install` has run
  again for protocol 7. The CLI files are rewritten, the Gateway restarts and each
  Hermes agent applies once. Renewing values that were readable before is recommended.
- Every vault-mode start with a server in the vault bound to an agent (directly or
  through a lead) requests one Gateway restart and one apply of each runnable Hermes
  agent, as for the service keys; a server bound only to CLIs requests none after its
  move.
- Backups taken in vault mode hold markers, not values.
- Downgrading AgentPier needs the way back first: `export`, one start of this release
  in file mode (it takes the values in), then the downgrade. A release older than this
  one treats a marker as the header value itself, which the server refuses.

## Limits that remain

- **Use is not protected** (ADR 0009, AGENTPIER-531): a proxy credential in a CLI file
  can be used by any process of that user while AgentPier runs, and any process can
  use the records directly through the forwarder socket. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10
  the forwarder needs the installation's access key: only unsandboxed processes, and a sandboxed session whose working directory or profile covers the data directory, can still use the records directly.
- **AgentPier must run** for a CLI started outside it to reach a moved server.
- **One new TLS connection per request** from the vault; no connection reuse, and all
  of it runs in the one vault process.
- **Cross-origin redirects are not followed**; a quiet event stream is cut after 15
  minutes without traffic (MCP clients reconnect).
- **Servers that stay files**: plain `http:` off loopback, non-ASCII values, more than
  16 headers, a reserved name, and every server while the vault is older, serves no
  forwarder, or AgentPier runs with a proxy or its own CA. Secrets in a server URL's
  query stay in SQLite; the proxy entry hides them from CLIs and agents as a side
  effect only.
- **No reachability report from the proxy path**: the vault status stays "reachable"
  when only MCP requests fail.
- **Owner-edited conflicting CLI entries** keep what the owner wrote: AgentPier never
  overwrites an entry that is not its own, so a hand edit of a proxy entry, or an
  older entry with the plaintext value, stays until **Write AgentPier's version**.
- **Adoption stores plaintext before its move**: a find adopted in vault mode is
  written with its values first and moved right after; an interrupted move leaves it a
  file until the next start.
- **Proxy entries are recognised by shape**: an entry on another loopback spelling
  (such as `127.0.0.2` or a name the hosts file maps there) is not recognised as a
  proxy entry and could be adopted with the proxy credential as its header value.
- **The MCP list has no live topic**: a changed storage line shows when the list is
  read again.
- **Bounds are chosen, not measured**: 128 forwards, 16 headers, 10 minutes to the
  head, 15 minutes idle, 6 hours and 64 MiB.
- **Copies outside AgentPier's rewrite**: earlier backups, update snapshots, OpenClaw's
  `openclaw.json.bak*` and `.last-good`, a Hermes agent's `backups/`, profiles of
  CLI accounts removed earlier, a managed profile's `.before-sharing` copies (taken
  when the account first shared; since AGENTPIER-542 never of a file AgentPier
  created; an account shared earlier that has none takes one at its next start,
  never at a header move; a file that appears after the first share gets none; a
  value that moves into the vault at a start or a save from this version on is
  replaced by `moved-to-key-vault` in every managed account's copies wherever it
  stands as a whole quoted string value of at least 8 characters, found in one
  forward pass over the copy (never inside a longer string, a path, a key name, a
  comment or a TOML multi-line string; a hard-linked copy is skipped with a warning),
  and nothing else in a copy changes; a value
  that moved at an earlier start is no longer known to the server, so its copies stay
  until the server is saved with the value again or the copies are deleted by hand),
  a managed profile a CLI rewrites from memory while its session runs (the next start
  replaces it), shell history.

## Verification

Unit tests cover the kind, its placement rule, the bounds, the 2000-record limit and
multi-ref forwards with every refusal (`vault-forwarder-multi.test.js`,
`vault-token-wire.test.js`, `vault-token-files.test.js`); the rules
(`mcp-header-rules.test.js`); the marker and the store (`mcp-header-markers.test.js`);
the proxy route through an in-process forwarder (`mcp-proxy-vault.test.js`: three
headers, SSE, redirects, every failure answer, dropped client credentials, log lines);
both compilers (`mcp-inputs-vault.test.js`); the storage line
(`mcp-header-storage-line.test.js`); and `runtime-proxy.test.js`, `proxy-access.test.js`.

Integration tests: `mcp-header-vault.test.js`, `mcp-header-save.test.js` and
`mcp-header-vault-wiring.test.js` run the move, saves, protocol 6, take-in, a full
vault, a missing record and the start wiring against the real vault daemon,
unprivileged; `cli-mcp-vault.test.js` (proxy entries in temporary homes, refusals of
adoption, the sandbox port); `runtime-proxy-host.test.js` (the host service);
`mcp-server-backup-crafted.test.js` (a marker survives a backup and restore byte for
byte); and `mcp-header-door-e2e.test.js`: the real store, `McpHeaderVault`, the start's
move, the host proxy, the CLI reconciler, dormant managed accounts of each CLI and
both agent compilers with an in-process forwarder and fake MCP servers, where the
managed profiles lose the plaintext entries at the move, all three CLIs, the Gateway
and a Hermes agent
reach a Streamable HTTP server with three headers and an SSE server, a same-origin
redirect is followed and a foreign one refused, a stopped forwarder and a removed
record answer 502, and a sweep of the data directory, the home, the compiled files,
the managed profiles and the logs finds no value. `mcp-header-save.test.js` also
checks that a sealing save, a delete and an OAuth switch leave no copy of a long value
in the database file or WAL.

`cli-mcp-contract.test.js` (opt-in, against the installed CLIs) checks that each CLI
accepts and lists a proxy-shaped entry; it calls no tool through the proxy.

**Open assumptions, verified by no run**, for the release test in
[testing](../testing.md#mcp-headers-in-the-key-vault): real remote MCP servers
(Streamable HTTP and legacy SSE) through a real vault daemon and TLS; the three real
CLIs calling a tool through the proxy against a real server; OpenClaw and Hermes
calling a tool through the proxy for a header server; long quiet event streams against
the 15-minute idle bound; and sandboxed sessions on Linux reaching the proxy port.

## Out of scope

stdio servers' environment values (the process needs them); OAuth logins of MCP
servers (MCP OAuth logins: ADR 0016; the ChatGPT login stays a file); CLI-held OAuth tokens; secrets in a server URL's query; the secrets
store; a test-connection or tool-listing call by the server; keeping processes of the
AgentPier user from using a proxy credential (AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); and any change to file
mode.

This ADR amends [ADR 0009](0009-ssh-key-vault.md),
[ADR 0011](0011-http-tokens-in-the-vault.md),
[ADR 0012](0012-github-tokens-in-the-vault.md),
[ADR 0013](0013-model-keys-in-the-vault.md) and
[ADR 0014](0014-agent-service-keys-in-the-vault.md): their out-of-scope lists named MCP
headers, and the current protocol (7), record limit (2000) and forwarder connection
limit (736) are this ADR's.
