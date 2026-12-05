# HTTP tokens in the key vault: forwarder and the first three tokens

Ticket: AGENTPIER-526, step 2 (first part). Builds on ADR 0009 (key vault) and ADR 0010
(SFTP passwords in the vault). Working document; the lasting text becomes ADR 0011.

## Intent

Three kinds of tokens are used by the AgentPier server alone and sent over HTTPS, yet
they sit as plaintext in the data directory, readable by every process of the AgentPier
user:

- Plane API keys of ticket connections (`ticket-source-secrets/<id>.json`)
- the owner's Telegram channel bot tokens (`assistants/channels.sqlite`,
  `channel_credentials`)
- text-to-speech keys for OpenAI and ElevenLabs (`speech/connections.sqlite`,
  `voice_credentials`)

In vault mode these tokens move into the vault daemon. The server hands a token over
once and never gets it back; for each request the vault inserts the token and opens the
connection to the destination itself. A token can then be **used** by a process of the
AgentPier user, but not **read or taken away**, and only towards the destination it was
stored for.

The forwarder is also the base for later steps (OAuth logins, then tokens handed to
sessions), so it is general; only the three tokens above use it in this change.

## Goals

- A general HTTPS forwarder in the vault daemon, one Unix socket per instance.
- Token records bound to a destination and to the place the token goes in a request.
- The three tokens stored and used through the vault in vault mode, with a move at start.
- File mode behaves exactly as today.
- Honest status: where tokens are, and which need entering again.
- A way back: the admin command's `export` returns the tokens.

## Non-goals

- OAuth logins (ChatGPT, MCP), mail passwords, the VAPID key: later steps.
- Tokens handed to sessions, CLIs or agents (GitHub, provider keys, account keys, MCP
  headers, the secrets store, native Telegram bots, Deepgram, web search).
- Proxy or private-CA support inside the vault (see Constraints).
- Hiding request or response content from the server. The server still sees everything
  except the token.

## Anti-goals

- A reply, log line, audit entry or error that carries a token, or a URL path of a
  record whose token sits in the path.
- A way to make the vault send a token to another destination than its record names.
- Falling back to plaintext files while the instance is enrolled and the vault holds the
  token.
- A session being granted the forwarder socket, or token management being reachable
  over a socket sessions are granted (the agent socket).

## Constraints

- Vault protocol becomes 3. A vault at protocol 2 keeps working for keys and passwords;
  tokens then stay where they are and the status says the vault needs its update
  (`install` again, then restart AgentPier), as with passwords.
- The daemon's manifest gains files only, no new npm module: Node's built-in
  `node:http`, `node:https` and `node:tls` are enough.
- The daemon's service environment stays `PATH` only. It knows no proxy and no extra CA.
  **Rule:** when the server runs with a proxy (`proxyRouted`) or its own CA settings
  (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`), tokens that are files stay
  files and new tokens are stored as today; the vault status names the reason. Tokens
  already in the vault stay there and are used through it (they never fall back to a
  file), so they may fail until the setting is gone or the owner exports; the status
  says so. A follow-up ticket covers proxy and CA support in the vault.
- Destinations are `https:`; `http:` only for loopback hosts (`localhost`, `127.0.0.1`,
  `::1`), the rule ticket connections have today. Tests use loopback HTTP.
- No test touches an installed vault, port 4380, the default tmux server or real
  services with real tokens.
- Source files stay at or below 600 lines.

## Approaches

1. **Forwarder with the three simple tokens first (chosen by the owner, 2026-12-05).**
   Small first change that proves the mechanism; OAuth follows.
2. Forwarder with all five server-only tokens, OAuth refresh inside the vault. Larger:
   the vault would have to run the refresh flows itself.
3. Aim at GitHub and provider tokens directly. Largest benefit and largest rebuild,
   because sessions receive those tokens today.

For the transport between server and vault, three ways were weighed:

- **A second Unix socket per instance that speaks HTTP/1.1 (chosen).** Streams in both
  directions, carries 50 MB uploads and long polls, and the server side is a `fetch`
  look-alike that the three features already accept as `fetchImpl`.
- Extensions of the agent protocol. Its frames are capped at 256 KiB and answered one at
  a time: no streaming, no long poll beside other requests.
- A loopback TCP port. Reachable by every local user; a Unix socket with owner and mode
  is not.

## Design

### Token records (vault)

One file per record under `<state>/<uid>/<instanceId>/tokens/<ref>.json`, mode 0600 in
0700 folders, written like password records (temp file, fsync, rename).

```
{ version: 1, ref, kind, origin, placement, secret }
```

- `kind`: which store owns the record: `plane`, `telegram-channel` or `speech` in this
  change (lowercase letters, digits and hyphens, at most 32). Later steps add kinds. It
  is not part of the binding.

- `ref`: a UUID the server makes for every stored token. Records are write-once: a new
  token is a new `ref`. No revisions.
- `origin`: scheme, host and port, e.g. `https://api.telegram.org`. No path, no user
  info.
- `placement`: where the token goes.
  - `{ in: "header", name, prefix }`: the request header `name` is set to
    `prefix + secret`. `name` is an HTTP token and never one of `host`,
    `content-length`, `transfer-encoding`, `connection`, `upgrade`, `te`, `trailer`,
    `expect`, `proxy-authorization`. `prefix` is at most 32 printable ASCII characters
    (`"Bearer "`, `""`).
  - `{ in: "path", prefix }`: the request path carries exactly one segment equal to
    `prefix + "AGENTPIER_VAULT_TOKEN"`; the vault replaces it with `prefix + secret`.
    The placeholder must not appear anywhere else in the request line. `prefix` is at
    most 32 characters of `[A-Za-z0-9._-]` (`"bot"`).
- `secret`: for a header placement 1 to 16384 bytes of printable ASCII, inner spaces
  allowed (what ticket connections accept today, minus non-ASCII); for a path placement
  1 to 4096 characters of `[A-Za-z0-9._~:-]`. A stored token outside these limits stays
  a file and is counted in the status (see Status and UI).

The binding is `origin` plus `placement`. A put for an existing `ref` with the same
binding answers "same" and changes nothing, whatever secret it carries; another binding
is a conflict. At most 500 records per instance.

### Agent protocol 3

`version@agentpier.dev` appends the forwarder socket path (empty when not served) and
the number of token records. Nothing else about tokens is on the agent socket: sessions
with the SSH tools are granted that socket, also inside the sandbox, and must not be
able to list, add or remove tokens through it.

### Token management

On the forwarder socket, as requests without `AgentPier-Vault-Token` under the reserved
path `/.vault/tokens`: put a record (ref, kind, origin, placement, secret), remove a
ref, list every ref with kind and binding (never a secret).

Puts (stored and refused) and removals are audited with the ref and the origin's host,
never the secret. Single forwarded requests are **not** audited: a Telegram long poll
alone would add thousands of lines a day to a log that has no bound yet (AGENTPIER-528).

### Forwarder socket

`<uid>-<instanceId>.http.sock` beside the agent socket, bound by root before the drop,
owned by the instance's user, mode 0600, like the relay socket. Not served when the path
is too long or the token folder cannot be used; keys and passwords are served anyway.

It speaks HTTP/1.1. A request names its record in the header
`AgentPier-Vault-Token: <ref>`; its path and query are the destination's. The vault:

1. looks the record up, refuses an unknown ref;
2. builds the destination URL from the record's `origin` and the request's path and
   query, never from a request header;
3. drops hop-by-hop headers, `Host`, the control header and any header the placement
   sets, sets `Accept-Encoding: identity`, applies the placement;
4. connects itself (TLS with Node's default trust, certificate checked against the
   record's host, TLS 1.2 or newer), streams the request body up and the answer back;
5. never follows a redirect: a 3xx goes back as it is.

Answers of the destination pass through with status, headers (hop-by-hop removed) and
body. The vault's own failures answer with a status of their own and the header
`AgentPier-Vault-Error: <code>`, which is stripped from destination answers so it cannot
be forged: `unknown-token`, `bad-request`, `unreachable`, `tls`, `timeout`, `too-large`,
`busy`, `reflected`.

If the secret appears in a response header of the destination, the answer is replaced by
`reflected`. Response bodies are not searched (documented limit: a destination that
echoes the request reveals the token to whoever could use it).

Bounds per instance: 32 requests at once; 10 s to connect and finish TLS; 120 s until
the destination's response headers; 60 s without a byte in either direction once the
body flows; 30 min per request; 64 MiB per body in each direction. A client that closes
its connection ends the upstream request at once.

### Server side

- **`vaultFetch(ref)`** returns a function with the shape of `fetch` that the features
  receive as `fetchImpl`. It sends the request over the forwarder socket with
  `node:http`, lets `Request` serialise the body (JSON, multipart), honours `signal`,
  returns a `Response` with a streaming body, and rejects on a 3xx (as
  `redirect: "error"` does) and on `AgentPier-Vault-Error`. The URL a feature passes
  must have the record's origin; in path placement it carries the placeholder.
- **Token backend seam** (`file` | `vault`), beside the key and password backends and
  decided by the same enrollment: `put(binding, secret) → ref`, `remove(ref)`,
  `list()`, `probe()`. The vault backend keeps the set of refs the vault holds, renewed
  at start, after each put and remove, and with each status probe.
- **The three stores** keep a marker instead of the token in vault mode (the `ref`; for
  ticket connections in the secret file, for the two SQLite tables in a new column) and
  hand out an access instead of a token:
  - Plane: header `X-API-Key`, no prefix, origin of the connection's base URL.
  - Telegram: path placement with prefix `bot`, origin of the API root. `TelegramClient`
    takes either a token (file mode, native bots) or a vault access.
  - Speech: `Authorization` with `Bearer ` for OpenAI, `xi-api-key` for ElevenLabs.
- **"Has a token"** stays the one thing the UI knows: in vault mode it is true when the
  marker exists and the vault holds its ref, or the vault did not answer (an unreachable
  vault must not ask for every token again). A marker whose ref the vault lacks reads as
  "no token", so each feature's existing prompt asks for it again. No new per-feature UI.
- **Replacing a token**: put the new ref, commit the marker, remove the old ref. A crash
  in between leaves a record no marker names.
- **Reconciliation at start** (vault mode): for each kind this release knows, refs in
  the vault that its store does not name are removed, but only when that store reported
  its markers; a store that cannot be read keeps its kind's records. Records of unknown
  kinds are never touched. Stores of switched-off features still report.
- **Move at start** (vault mode, protocol 3, forwarder served, no proxy or extra CA):
  each plaintext token is put under a fresh ref, confirmed by `token-list`, then the
  marker replaces the plaintext. For the SQLite tables the plaintext must not survive in
  the database file or its WAL. The Telegram table is also sealed into runtime-update
  snapshots: the move voids their credentials exactly as a token rotation does today
  (`destroyBackupKeys`), so earlier runtime snapshots lose their credential rollback. A
  rollback to a snapshot from before the move leaves the channel without a token, which
  is then asked for again. All rows of `channel_credentials` move, the owner's bots and
  users' own. The move runs before the
  HTTP server listens, under the mutation barrier like the password move. A token that
  cannot be moved stays where it is and is tried again at the next start.
- **Unreachable vault**: requests fail with each feature's existing "unavailable" error;
  nothing falls back to a file. The vault status hears every outcome
  (`onReachability`).
- **Sandbox**: the forwarder socket is never granted to a session. On Linux a sandboxed
  session therefore cannot use or manage these tokens. On macOS a sandboxed session
  with network access can connect to any Unix socket (the limit ADR 0009 documents) and
  so can reach the forwarder; this change cannot close that. Unsandboxed processes of
  the user can use the tokens on both systems (see Limits).

### Status and UI

`vaultStatus` gains `tokensInVault`, `tokensNeedingAttention` (markers whose ref the
vault lacks), `tokensLeftAsFiles` (plaintext tokens that did not move) and the reason
they stay files (`update needed`, `no forwarder`, `proxy or own CA`, `outside the
vault's limits`). The existing vault notice (SSH settings) names tokens beside
passwords in German and English. Texts state the restart where one is needed.

### Backups

For each store that credential backups cover today (the plan verifies this per store;
speech keys may not be covered), as with passwords: a credential backup taken in vault mode carries the markers, not the
tokens. After a restore on the same machine a marker whose record still exists works; any
other reads as "no token" and is asked for again. A file-mode backup restored into a
vault-mode instance brings plaintext tokens that move at the next start.

### Admin command

- `status` shows the forwarder socket and the number of token records.
- `export` writes each token record to
  `<data>/vault-export/http-tokens/<ref>.json` (0600, the instance's user) and removes
  it from the vault. A server starting in file mode takes these files in: each store
  that names the ref writes the token back as plaintext and deletes the file; files no
  store names are left and logged.
- `remove` refuses while token records remain, as with password records.

Downgrading to an older AgentPier: export, start this release once in file mode, then
downgrade. Documented in the upgrade notes.

### Documentation

ADR 0011 (new), ADR 0009 and 0010 (scope lines), `SECURITY.md`, `docs/ssh-access.md`
(vault section), `docs/ticket-sources.md`, the assistant channel and speech guides,
`docs/backups.md`, `docs/sandbox.md`, `docs/operations.md`, `docs/architecture.md`,
installation and Linux guides where they describe the vault, both READMEs where they
list what the vault covers.

## Limits to document

- Every unsandboxed process of the AgentPier user can use a token through the forwarder
  while the vault runs. For an API token that is close to full power over the service;
  only taking the token away is prevented.
- A destination that echoes requests in its response body reveals the token.
- The server sees all request and response content.
- No proxy and no private CA in the vault: such installations keep these tokens as files.
- On macOS a sandboxed session with network access can reach the forwarder socket.
- The move voids the credential rollback of earlier runtime-update snapshots.
- Single forwarded requests are not audited.
- Tokens already present in older backups, shell history or the destination's own
  settings are untouched; after the move the owner may want to renew a token.

## Testing

- Unit and integration tests against a daemon started with `--no-drop` in a temporary
  folder and local fake destinations: placement in header and path, origin binding,
  redirect not followed, forged error header, reflection, every bound, client abort,
  streaming both ways, a 50 MB upload, a long poll beside other requests, protocol 2
  vault, missing forwarder, unreachable vault, move and reconciliation with crashes
  between the steps, export and take-in, backups and restores.
- The three features end to end against fake Plane, Bot API and speech servers in both
  modes.
- Afterwards, as the owner asked, a broad run on a Linux test VM with the vault
  installed as a real service: install and update from protocol 2, move, use, restart
  and reboot, export, remove, a real TLS destination with a made-up token, and the
  failure cases. Results go into the pull request.

## Left to the builder

File and function names, whether token records share code with password records, the
exact status codes of the vault's own failures, the SQLite column names, the wording of
log lines and UI texts (within the rules above).
