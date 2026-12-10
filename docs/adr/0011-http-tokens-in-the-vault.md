# HTTP tokens in the key vault, used through an HTTPS forwarder

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-05

---

## Context

[ADR 0009](0009-ssh-key-vault.md) moved managed SSH private keys into a vault daemon
under its own system user, and [ADR 0010](0010-sftp-passwords-in-the-vault.md) added
SFTP passwords, used through a relay. Three kinds of tokens are used by the AgentPier
server alone and sent over HTTPS, yet stayed plaintext in the data directory, readable
by every process of the AgentPier user, sessions and agents included:

- the API keys of Plane ticket connections (`ticket-source-secrets/<id>.json`);
- the bot tokens of AgentPier's Telegram channels (`assistants/channels.sqlite`, table
  `channel_credentials`);
- the text-to-speech keys for OpenAI and ElevenLabs (`speech/connections.sqlite`,
  table `voice_credentials`).

A token cannot be used without being sent. As with passwords, storing it elsewhere and
handing it out on request protects nothing: it stays secret only if the vault itself
sends the request that carries it. The mechanism is meant as the base for later steps
(OAuth logins, then tokens that sessions use), so it is general; only these three
tokens use it now.

## Alternatives considered

Scope:

1. **A forwarder with the three simple tokens first.** A small change that proves the
   mechanism; OAuth logins follow. **Chosen by the owner** (2026-12-05).
2. A forwarder with all five server-only tokens, OAuth refresh inside the vault.
   Larger: the vault would have to run the refresh flows itself.
3. GitHub and provider tokens first. The largest benefit and the largest rebuild,
   because sessions receive those tokens today.

Transport between server and vault:

1. **A second Unix socket per instance that speaks HTTP/1.1.** Streams in both
   directions, carries large uploads and long polls, and the server side is a `fetch`
   look-alike the three features already accept as `fetchImpl`. **Chosen.**
2. Extensions of the agent protocol. Its frames are capped at 256 KiB and answered one
   at a time: no streaming, no long poll beside other requests. Rejected.
3. A loopback TCP port. Reachable by every local user; a Unix socket with owner and
   mode is not. Rejected.

Marker storage in the two SQLite stores:

1. A `vault_ref` column on `channel_credentials` and `voice_credentials`. Rejected: older
   releases insert two-column rows (`VALUES (?,?)`), which a third column breaks for
   every user after a downgrade, with or without a vault.
2. **Marker tables of their own** (see Decision 7). **Chosen.**

## Decision

1. **Same mode, same enrollment.** Vault mode of ADR 0009 now covers these tokens as
   well. One enrollment chooses the key, password and token backends
   (`server/features/ssh/token-backend.js`: `put`, `remove`, `list`, `probe`, `holds`,
   `access`). File mode is unchanged.
2. **Token records.** The vault keeps one record per token,
   `<state>/<uid>/<instanceId>/tokens/<ref>.json` (mode 0600 in 0700 folders, written
   as a temp file, fsynced and renamed): `{ version: 1, ref, kind, origin, placement,
secret }`.
   - `ref` is a UUID the server makes for every stored token. Records are write-once:
     a new token is a new ref.
   - `kind` names the store that owns the record (`plane`, `telegram-channel`,
     `speech`; lowercase letters, digits and hyphens, at most 32). It is not part of
     the binding.
   - `origin` is scheme, host and port, without path or user info: `https:`, or
     `http:` for `localhost`, `127.0.0.1` and `[::1]` only (the rule ticket
     connections already had).
   - `placement` says where the token goes. `{ in: "header", name, prefix }` sets the
     request header `name` to `prefix + secret`; `name` is a lowercase HTTP token of at
     most 64 characters and never one the forwarder sets or drops itself (`host`,
     `content-length`, `transfer-encoding`, `connection`, `upgrade`, `te`, `trailer`,
     `expect`, `proxy-authorization`, `accept-encoding`, `keep-alive` and the two vault
     headers); `prefix` is at most 32 printable ASCII characters. `{ in: "path",
prefix }` replaces the one path segment equal to `prefix + "AGENTPIER_VAULT_TOKEN"`
     with `prefix + secret`; `prefix` is at most 32 characters of `[A-Za-z0-9._-]`.
   - `secret`: for a header placement 1 to 16384 printable ASCII characters without
     leading or trailing spaces; for a path placement 1 to 4096 characters of
     `[A-Za-z0-9._~:-]`, and never a segment `.` or `..`.
   - The binding is `origin` plus `placement`. A put for an existing ref compares only
     the binding: the same binding answers "same" and changes nothing, whatever secret
     it carries; another binding is a conflict. At most 500 records per instance.
3. **Protocol version 3.** `version@agentpier.dev` on the agent socket appends the
   forwarder socket (empty when not served) and the number of token records. A server
   that reads fewer fields still works with it. Nothing else about tokens is on the
   agent socket: sessions with the SSH tools are granted that socket, also inside the
   sandbox. (_Amended 2026-12-10 (AGENTPIER-531):_ they no longer are.)
4. **The forwarder socket.** The daemon serves, in its own process, a third Unix socket
   per enrolled instance, `<uid>-<instanceId>.http.sock` beside the agent socket, bound
   as root before the privilege drop, owned by the instance's user, mode 0600. It is not
   served when its path is longer than 103 bytes or taken, when it cannot be bound, or
   when the token folder cannot be used; keys and passwords are served anyway. It speaks
   HTTP/1.1, one request per connection. A request that names a record in the header
   `AgentPier-Vault-Token: <ref>` is forwarded:
   1. a method other than GET, HEAD, POST, PUT, PATCH and DELETE is refused with
      `bad-request` before anything else (TRACE would make a destination echo the
      request head with the token), and does not take one of the 32 places;
   2. an unknown ref is refused;
   3. the destination is the record's origin plus the request's path and query, never
      a request header; the target must be in origin form, without a fragment, and in
      path placement carry the placeholder exactly once, as the segment above;
   4. hop-by-hop headers, headers a `Connection` header names, `Host`, `Expect`, the
      control header and any header of the placement's name are dropped;
      `Accept-Encoding: identity` is set; the placement is applied;
   5. the vault connects itself (TLS 1.2 or newer with the default trust of its own
      Node, certificate checked against the record's host) and streams the request
      body up and the answer back;
   6. a redirect is never followed: a 3xx goes back as it is.

   Answers of the destination pass with status, headers (hop-by-hop removed) and body.
   The vault's own failures answer an empty body with the header
   `AgentPier-Vault-Error: <code>`, which is stripped from destination answers so it
   cannot be forged: `unknown-token` (404), `bad-request` (400), `unreachable` (502),
   `tls` (502), `timeout` (504), `too-large` (413), `busy` (503), `reflected` (502).
   After the answer's head has gone out, a failure cuts both connections instead. When
   a response header of the destination carries the secret (also percent-encoded), the
   answer is replaced by `reflected`; response bodies are not searched. A client that
   closes its connection ends the upstream request at once. A client that half-closes
   its connection after sending is not supported and gets no answer (Node's HTTP
   clients, `fetch` and curl do not half-close).

5. **Token management on the forwarder socket only.** Requests without the control
   header are served under `/.vault/tokens` only: `PUT /.vault/tokens/<ref>` with
   `{ kind, origin, placement, secret }` (201 stored, 200 same, 400 invalid, 409
   conflict, 507 limit, 413 for a body over 64 KiB, 500 `failed` for a put that fails
   for another reason), `DELETE /.vault/tokens/<ref>` (204,
   also for an unknown ref) and `GET /.vault/tokens` (every record with ref, kind and
   binding, never a secret). Sessions are never granted the forwarder socket, which
   keeps no sandboxed session from it (see 15).
6. **Bounds.** Per instance 32 forwarded requests at once and 64 connections; 10 s for
   a client's request head (and a management body); 10 s to connect and finish TLS;
   120 s from the end of the request body to the destination's response head; 60 s
   without a byte in either direction while a body flows; 30 min per request; 64 MiB per
   body in each direction.
7. **The server.** `vaultFetch(ref)` (`vault-fetch.js`) is a function with the shape of
   `fetch` that the features receive as `fetchImpl`: once the vault has listed the
   record, it refuses a URL of another origin before anything is sent
   (`VAULT_FETCH_ORIGIN`; the vault would send the request to the record's origin in
   any case), buffers the
   request body, sends it over the forwarder socket with the control header, honours
   `signal`, returns a `Response` with a streaming body (not decompressed), and rejects
   on a 3xx other than 304 (as `redirect: "error"` does), on `AgentPier-Vault-Error`
   (`VAULT_FORWARD_FAILED` with the code as `reason`) and on a socket that does not
   answer (`SSH_VAULT_UNREACHABLE`). The vault token backend keeps the set of refs the
   vault holds: each operation (probe, put, remove, list; one at a time) first renews
   it from the vault's list, then a put adds its new ref and a remove drops its ref.
   The start and every status probe run such an operation. The three stores keep a **marker** instead of the token: either the plaintext
   or the marker, never both.
   - Plane: the secret file holds `{ "vaultRef": "<ref>" }` instead of `{ "token": … }`;
     header `x-api-key` without prefix, the origin of the connection's API URL.
   - Telegram: a row of `channel_vault_refs(id, ref)`; the token goes into the path
     after `bot` at `https://api.telegram.org`. The table has no foreign key, so an
     older release can still delete a channel; the marker rows such a release leaves
     behind are dropped when the store opens and never count as markers.
   - Speech: a row of `voice_vault_refs(provider, ref)`; `authorization` with
     `Bearer ` for OpenAI, `xi-api-key` for ElevenLabs.
   - **"Has a token"** stays the one thing the UI knows: a marker counts while the
     vault holds its ref or has not answered yet; a marker whose ref the vault does not
     list reads as "no token", so each feature's existing prompt asks for it again.
   - **Saving or replacing a token** puts it under a new ref before the store's write,
     which keeps the marker, and removes the old ref afterwards; a failed write removes
     the new ref again. A crash in between leaves a record no marker names.
   - **Unreachable vault:** requests fail; nothing falls back to a file.
   - **Plaintext removed at runtime.** A plaintext token that a rotation, a disconnect,
     a removal or a new voice key replaces is deleted with `secure_delete`, and the
     database is then settled like after the move (TRUNCATE checkpoint, `VACUUM`,
     checkpoint), so no copy stays in the file or its WAL. Changes that remove no
     plaintext token skip the settle.
8. **New tokens stay plaintext** while the vault cannot take them, and the status
   names why (`tokensFileReason`): `update-needed` (a vault older than protocol 3),
   `no-forwarder` (the vault serves no forwarder, or another one than the socket beside
   the agent socket), `proxy-or-ca` (see 9), `outside-limits` (a stored token outside
   the secret limits above), `update-recovery` (only Telegram bot tokens the start held
   back for a pending agent update recovery, see 10, and no other reason). The first
   three are the backend's and are reported whenever tokens are in the vault or left as
   files, since `proxy-or-ca` also concerns the tokens in the vault; the other two only
   for tokens left as files. While the reason is `update-needed` or `no-forwarder`, a
   failed forwarded request does not mark the vault unreachable: the reason names that
   problem. A token already in the vault never falls back to a file.
9. **Proxy and own CA.** The vault's service environment is `PATH` only: it uses no
   proxy and no private CA. When the server routes through a proxy (`proxyRouted`) or
   sets `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` or `SSL_CERT_DIR`, tokens that are files
   stay files and new tokens are stored as plaintext. Tokens already in the vault stay
   there and are used through it, so they may fail until the setting is gone or the
   vault is exported.
10. **Start.** Once every token store is open and before the HTTP server listens, under
    a lease of the mutation barrier, vault mode first moves and then reconciles:
    - **Move.** Without a file reason, each plaintext token is put under a fresh ref,
      proven by the vault's list (ref, kind and binding), and only then the store
      replaces the plaintext with the marker; the plaintext is never dropped before
      the vault confirmed the record. For the two databases the commit runs with
      `secure_delete`, and a run that committed ends with a TRUNCATE checkpoint and
      `VACUUM`, so no copy stays in the database file or its WAL. A Telegram commit
      destroys every backup key of the agent runtime first, as a token rotation does.
      Every non-empty token row of `channel_credentials` moves. A token that cannot move stays where it
      is and is tried again at the next start; a vault that does not answer ends the
      run. While an agent runtime update still needs recovery, Telegram channel tokens
      do not move, so the backup keys its snapshot needs stay intact; with the agent
      feature switched off the server reads the update state from disk
      (`runtime-update-pending.js`), and a state file that exists but cannot be read
      or holds no object counts as pending.
      The stores of a switched-off agent feature are opened for the step, so their
      tokens move as well.
    - **Reconciliation.** For each kind this release knows, the records whose ref its
      store does not name are removed, but only when that store could be read. A store
      that cannot be read keeps its kind's records; a missing channel or speech
      database (the agent feature never used, a partial restore) counts as unreadable.
      Records of unknown kinds are never touched.
    - **Take-in (file mode).** Each `<data>/vault-export/http-tokens/<ref>.json` that
      `export` wrote (a regular file of the server's user without group or other bits,
      at most 64 KiB, holding a valid record of its ref) is written back to the store
      whose marker names the ref, and deleted. An existing plaintext wins over the
      exported copy. Files that are not taken in stay, and each start logs them by
      name. Empty export folders are removed.

    The status counts (`tokensInVault`, `tokensNeedingAttention`, `tokensLeftAsFiles`
    and `tokensFileReason` in the `ssh.vault` topic) are taken after this step, at once
    when the refs the vault holds change, and otherwise at most every 15 seconds on a
    status read.

11. **Audit.** The vault's audit log gains `token-put` (ref and the origin's host when
    valid, `outcome` `stored` or `refused`; a put that changed nothing is not logged)
    and `token-remove` (ref and host, only when a record was removed). Forwarded
    requests are not logged. No line holds a token.
12. **Backups.** Nothing in the backup code changed; each store keeps its existing
    rules, now with markers:
    - Plane: a credential backup's capsule carries the secret file as it is, so in
      vault mode the marker; without credentials the connection is listed as needing
      its key, as before.
    - Telegram: the channel database's credential tables travel only sealed (host
      backups and runtime-update snapshots); the marker table is not secret and stays in
      the public configuration copy.
    - Speech: the speech database is in no backup, in either mode.

    Restored onto the same vault instance, a marker whose record still exists works.
    Elsewhere it reads as "no token". A file-mode backup restored into a vault-mode
    instance brings plaintext tokens, which move at the next start.

13. **Administrator command.** `install`, also as an update, brings protocol 3; after
    it AgentPier needs a restart to move the tokens. `status` shows the forwarder socket
    and the number of token records per instance. `export` writes each record to
    `<data>/vault-export/http-tokens/<ref>.json` (0600, the instance's user, folders
    0700), a different file already there set aside as
    `<ref>.json.before-export-<time>`, and prints count, kind, ref and path, never a
    token. `remove` refuses while token records remain, like key files and password
    records.
14. **Network.** The daemon opens outbound HTTPS connections, only to the origin of a
    stored record. The systemd unit and the LaunchDaemon do not restrict the network.
15. **Sandbox.** The forwarder socket is in no sandbox grant. That is defence in depth,
    not a boundary: the sandbox does not keep a session from connecting to it (see
    Limits).

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of the stored
tokens against processes of the AgentPier user. It does not protect their **use**.
Root, and anyone who can become root without a password, are on the vault's side.

## Consequences

- In vault mode, every token the move took is neither in a file nor in a database of
  the data directory, and no process of the AgentPier user can read it from the vault.
- Plane, Telegram channels and talk mode's voice work as before; the server sees every
  request and answer, only not the token.
- A vault older than protocol 3 keeps signing and keeps its SFTP passwords; the SSH
  settings show the update command, and the tokens stay files until the vault is
  updated and AgentPier restarted.
- Downgrading AgentPier needs the way back first: `export`, start this release once in
  file mode (it takes the tokens in), then downgrade.

## Limits

- **Use is not protected.** No process of the AgentPier user can read a token from the
  vault, but any process of that user that can reach the forwarder socket can make
  requests with a stored token to that token's origin: on Linux this includes sandboxed
  sessions, because the Linux sandbox restricts file access by path but not connecting
  to a Unix socket the user may open; on macOS, sandboxed sessions on a profile with
  network access. That no session is granted the socket is defence in depth, not a
  boundary. Such a process can use any token through the forwarder while the vault runs,
  towards the token's origin, with any of the six forwarded methods and any path; the
  refs are in the data directory. For an API token that is close to full power over the
  service; only taking the token away is prevented. The same process can list, add and
  remove records on the forwarder socket; additions, removals and refused puts are in
  the audit log. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10 the forwarder serves only requests that
  carry the installation's access key; every unsandboxed process of the AgentPier user can read it, and of the sandboxed sessions only a sandboxed session whose working directory or profile covers the data directory.
- Single forwarded requests are not audited: a Telegram long poll alone would add
  thousands of lines a day, and since the log is bounded (ADR 0009) they would push
  the management lines out of it within days.
- A destination that echoes the request in its response body reveals the token to
  whoever used it. Only response headers are checked.
- The server sees all request and response content.
- No proxy and no private CA in the vault: installations whose server needs either
  keep these tokens as files, and tokens already in the vault may fail there.
- The forwarder socket is in no sandbox grant; sessions with the SSH tools are handed
  the agent socket only (since 2026-12-10, AGENTPIER-531, not even that). A sandboxed session can connect to the forwarder anyway: on
  Linux on every profile, because the sandbox (Landlock) restricts file access by path
  but not connecting to a Unix socket the user may open (seen on Ubuntu 24.04, kernel
  6.8, nono 0.83.0, also with `--block-net`: the session listed the records and sent
  requests with a stored token, while reading files outside its grants was denied); on
  macOS on a profile with network access, because macOS does not check Unix-socket
  connections there ([sandbox limitation 7](../sandbox.md#known-limitations)). _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_
  from protocol 10 such a session is refused without the access key, unless its working directory or profile covers the data directory, and can otherwise only hold the forwarder's connections.
- The vault is an outbound HTTPS path: a process that can reach the forwarder can store
  a record for any `https:` origin or loopback `http:` origin and have the vault
  connect there.
- The Telegram move voids the credential rollback of earlier runtime-update snapshots
  and the sealed agent credentials in earlier host backups: both use the agent
  runtime's backup keys, which the move destroys, exactly as a token rotation does. A
  rollback or restore from before the move leaves the affected credentials absent;
  restored host backups list the agents as needing their login.
- Speech keys are in no backup, in either mode.
- A backup restored onto a vault that lacks the refs (another machine, another vault
  instance, file mode) leaves those Plane connections, channels and voice keys without
  a token until they are entered again. The restore report names a Plane connection
  whose ref the restoring instance's own vault does not hold (or every Plane marker
  when that instance is in file mode); it cannot know where the restored folder will
  start, so a ref that vault holds goes unnamed, and channels are not listed. After the
  first start in vault mode the vault notice counts them as tokens no longer in the
  vault.
- Tokens that existed before the move were readable and may persist in older backups,
  snapshots, shell history or the destination's own settings. The vault cannot undo
  that; renew a token if that matters.
- A release before this decision reads these tokens only as plaintext and sees a marker
  as "no token". Downgrading without the way back leaves every moved connection,
  channel and voice without a token until it is entered again.
- Records whose store was deleted by hand (a channel or speech database removed while
  its records stay) are kept, because a missing database counts as unreadable. They
  stay in the vault until `export`, which writes them out; the take-in then leaves
  their files, logs them at every start, and the administrator deletes them by hand
  (they hold the token in plaintext). `remove` refuses while records remain.
- A file `export` set aside (`<ref>.json.before-export-<time>`) is never taken in: each
  start logs it until the administrator deletes it.
- A token outside the secret limits stays a file.
- Any process of the AgentPier user can fill the record limit (500 per instance),
  after which storing a new token fails.
- The vault never follows redirects: a destination that answers with one fails the
  request.
- Every forwarded request opens its own connection to the destination; there is no
  connection reuse.
- The forwarder runs in the daemon's process: heavy traffic of one instance can slow
  signing and SFTP for the other enrolled instances.
- On macOS the vault flushes token records with `fsync`, which does not flush the
  drive's cache: a power loss right after a token was stored can lose it.
- The installation-trust limits of ADR 0009 apply unchanged.

Out of scope: OAuth logins (MCP OAuth logins: ADR 0016; the ChatGPT login stays a
file), mail passwords ([ADR 0017](0017-mail-passwords-in-the-vault.md)), the VAPID key, and every
token handed to sessions, CLIs or agents (provider and account keys, MCP headers, the
secrets store, Telegram bots OpenClaw runs natively, Hermes agents' `.env`, Deepgram,
web search); proxy and private-CA support inside the vault; and any change to file
mode. GitHub connection tokens, out of scope here, moved into the vault later
([ADR 0012](0012-github-tokens-in-the-vault.md)), and so did the keys of provider
connections and the OpenRouter and Z.ai keys of accounts
([ADR 0013](0013-model-keys-in-the-vault.md)), including the provider keys in Hermes
agents' `.env`; the vendor keys of CLI accounts stay out of scope. The bot tokens of
agents' own Telegram bots (the ones OpenClaw and Hermes run natively), the Deepgram key
and the Brave Search key of web search followed
([ADR 0014](0014-agent-service-keys-in-the-vault.md)), with a service door for agents,
and then the header values of remote MCP servers
([ADR 0015](0015-mcp-headers-in-the-vault.md)), used through AgentPier's MCP proxy. The
record limit of decision 2 is 2000 since ADR 0015 (protocol 7).
