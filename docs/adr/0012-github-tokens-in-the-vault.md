# GitHub tokens in the key vault, used through a broker

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-07

---

## Context

[ADR 0011](0011-http-tokens-in-the-vault.md) put three kinds of API tokens that only
the AgentPier server uses into the key vault and had the vault's HTTPS forwarder send
the requests that carry them. The token of a GitHub connection (**Connections › GitHub
connections**) was left out, because sessions and agents use it themselves and it was
readable by every process of the AgentPier user:

- `<data>/repository-secrets/<id>.json`, the connection's secret file;
- `hosts.yml` in every session's and agent shell's folder under
  `<data>/github-sessions/`, which `gh` and AgentPier's git credential helper read;
- the environment of the agents' GitHub MCP server, compiled into the runtime's
  configuration (OpenClaw's `openclaw.json`, a Hermes agent's `.env`).

A session or agent that was tricked could read the token and send it anywhere. This
decision moves the token into the vault in vault mode. Sessions, agents and the server
keep working with `git`, `gh` and the GitHub MCP server, but none of them can read the
token: a **broker** in the AgentPier server stands between the tool and GitHub, and the
vault's forwarder adds the token to each request. This is part of AGENTPIER-526.

## Alternatives considered

1. **A session-wide HTTPS proxy with its own CA.** It would cover every tool, but `gh`
   on macOS trusts no CA from the environment (Go uses the keychain), WebSocket and
   pinned clients break, and all traffic of a session would depend on the proxy.
   Rejected for this step.
2. **One broker, wired per tool: git through a proxy and a CA scoped to the GitHub
   hosts, `gh` through its `http_unix_socket` setting, the MCP server through a
   loopback `GITHUB_HOST`.** Nothing but GitHub traffic is touched. **Chosen by the
   owner** (2026-12-07).
3. **Rewriting URLs to a loopback endpoint** (`url.<loopback>.insteadOf`). No CA
   needed, but git shows the rewritten URL (`git remote -v`), and `gh` cannot be
   pointed at a loopback host. Rejected.

Before the design was fixed, short experiments checked the parts it relies on: git
through a loopback proxy that ends TLS with a certificate of its own CA, configured for
the GitHub host only (Apple git 2.50.1, Homebrew git 2.56.0, git 2.43.0 on Ubuntu
24.04, a 200 MB push streamed); `gh` 2.100.0 (macOS) and 2.106.1 (Linux) over
`http_unix_socket`, including `gh repo clone`, `gh release download` and GraphQL;
`github-mcp-server` 2.0.2 with `GITHUB_HOST=http://127.0.0.1:<port>`; and github.com
accepting `Basic base64("x-access-token:" + token)` for git and for its API. Through the
forwarder of ADR 0011 everything worked except bodies over its 64 MiB limit, which cut a
clone of a large repository short.

## Decision

1. **Same mode, no switch.** In vault mode every GitHub connection's token goes into
   the vault, automatically, like the tokens of ADR 0011. File mode is unchanged.
2. **Records.** A connection's token is stored as vault records of kind `github`, one
   per origin the connection needs, all with the placement
   `{ in: "header", name: "authorization", prefix: "Basic " }` and the secret
   `base64("x-access-token:" + token)`:
   - `github.com`: `https://github.com`, `https://api.github.com`,
     `https://gist.github.com`, `https://uploads.github.com`;
   - `<tenant>.ghe.com`: the tenant's origin, `https://api.<tenant>.ghe.com` and
     `https://uploads.<tenant>.ghe.com`;
   - any other host (GitHub Enterprise Server): the host's origin and
     `https://gist.<host>`.

   Only a host the broker serves gets records: a full host name on port 443, by one
   rule shared with the gh door (`brokerServes` in
   `server/features/github-broker/broker-host.js`). A host with a port of its own, an
   IPv4 or IPv6 address, a single-label name, a name with a trailing dot, `localhost` or
   a name under `.localhost` keeps its token as a file with the reason
   `host-unsupported` ("Token is a readable file: the key vault's GitHub access serves
   only a full host name on port 443."), worked out from the host; such a connection
   works as in file mode (decision 22).

   The connection's secret file then holds a **marker**,
   `{ "vaultRefs": { "<origin>": "<ref>", … } }`, and no `token` member, so a release
   before this decision reads it as "no token" rather than as a wrong one. Because the
   token type (classic, fine-grained, …) can no longer be read off the token, it is
   stored with the connection when the token is saved.

3. **Saving a token.** In vault mode a new or replaced token is put as all of its
   records, proven by the vault's list (ref, kind and binding), and checked through the
   record of the API origin (the token check of the **Check** button) before the store
   writes the marker. When the check fails because the vault cannot reach the host
   (`tls`: it cannot verify the host's certificate; `unreachable`), the records are
   removed and the token stays a file with that reason (`host-tls`, `host-unreachable`).
   A rotation writes the new records, switches the marker, then removes the old ones.
   Changing a connection's host needs the token again, because the records are bound to
   the old host's origins. A token the check finds invalid is still stored in the
   vault, with its check result. A host the broker does not serve (decision 2) is saved
   as a file with `host-unsupported`, before any record is put. A token the vault
   refuses for its limits, a token shorter than 4 characters among them (the
   reflected-secret check of 5 looks for it in every answer header), is saved as a file
   with `outside-limits`; a token whose records the vault's list does not prove (a
   record missing or bound otherwise) stays a file without a reason; while the vault
   takes no GitHub tokens at all, the token is saved as a file and the connection shows
   the vault's reason (`update-needed`, `no-forwarder`, `proxy-or-ca`). A vault that does
   not answer fails the save. The connection list shows where each token is kept:
   "Token in the key vault.", "Token is a readable file: <reason>." for a file with a
   reason, and "Token is no longer in the key vault. Edit the connection and enter the token again." for a marker that
   names a record the vault does not hold (after a restore onto another vault, a record
   removed by hand, or a marker left in file mode); the vault notice counts such a
   connection among the tokens to enter again.
4. **Move at start.** The generic move of ADR 0011 (one ref per marker, no check before
   the commit) does not fit a set of records with a check, so GitHub tokens have their
   own move, which runs after the other tokens and before the reconciliation. Each
   plaintext token is moved as a save does it (records, proof, check, marker), up to
   four connections at once. A check that takes longer than 3 seconds counts as
   `unreachable`. A connection the vault cannot serve keeps its token as a file with its
   reason (`host-tls`, `host-unreachable`, `outside-limits`) and is tried again at every
   start. A connection to a host the broker does not serve is skipped: the move does
   not touch or log it, and the vault status does not count it among the tokens left as
   files, so the key vault notice asks for no restart for it; a secret file that cannot be read stays
   as it is; a vault that stops answering ends the run. Records no marker names are
   removed by the reconciliation of ADR 0011. The reconciliation, the status counts
   (one count per connection), `export` and the take-in in file mode use the same
   adapter; the take-in writes the token of an exported record back as `{ token }` and
   accepts the connection's other exported records as the same token.
5. **Protocol version 4.** The vault daemon gives records of kind `github` bounds of
   their own: no body size limit, at most 6 hours per request instead of 30 minutes,
   and their own budget of 64 forwarded requests at once, so that long git transfers and
   the other tokens (Telegram long polls) do not starve each other. The 60-second idle
   limit, the 10-second connect limit and the 120 seconds from the end of the request
   body to the answer's head apply as before. The forwarder socket accepts 128
   connections per instance instead of 64, room for every budget at once. The
   reflected-secret check also looks for the raw token inside a `Basic` value. Only kind
   `github` needs protocol 4: a vault of protocol 3 keeps serving the tokens of ADR 0011,
   while GitHub tokens stay files with the reason `update-needed` (`fileReasonFor(kind)`
   decides per kind) and the SSH settings say the vault needs an update.
   Amended by [ADR 0013](0013-model-keys-in-the-vault.md): protocol 5 adds kind
   `model-key` with its own bounds and budget, and the forwarder socket accepts 416
   connections per instance.
6. **The broker.** One loopback listener (`127.0.0.1`) of the AgentPier server, through
   which sessions, agents and the server itself use connections whose token is in the
   vault. Its state lives in `<data>/github-broker/`: `state.json` (the port, kept
   across restarts so that running sessions' configuration stays valid; a saved port
   that cannot be had means a new port, a warning, and running sessions need a reload), `access.json` (the
   access tokens, mode 0600) and the broker CA. Every request it sends to GitHub with a
   token from the vault goes through the vault's forwarder with the record of the
   request's origin. The client's `Authorization`, `Cookie` and `Proxy-*` headers do
   not travel on, except the `Authorization` of a file-mode host on the gh door (9).
   Amended by [ADR 0013](0013-model-keys-in-the-vault.md): the listener also serves the
   model door (`/model/…`) for `model:` holders, which use provider keys in the vault.
7. **Access tokens.** The broker knows each caller, the **holder**, by a random
   **access token**. A holder is a session, an agent's shell, an MCP server for one
   connection and access level (shared by the agents on that pair), or one clone the
   server runs. Each access token carries its **grants**: the connections its holder
   may use, by host, and whether the holder runs sandboxed. An access token is not a
   GitHub secret; it reaches its holder through the session's or agent's folder
   (`hosts.yml`, 0600), the session's environment (the git proxy URL) or, for Hermes,
   the gateway's environment, and it is stored in plaintext in `access.json`, because a
   holder must get the same token again (reload, agents sharing an MCP pair) and the
   token is in the holder's environment anyway. Ending a session or removing an agent's
   GitHub access revokes its token; at start the broker keeps session and agent tokens
   only while their `github-sessions` folder exists, never a clone's token, and the MCP
   tokens of pairs no agent uses any more go at the next agent refresh.
8. **The git door.** git reaches the hosts of a connection in the vault through the
   broker as its HTTPS proxy, configured for those hosts only:
   `http.https://<host>/.proxy` with the access token as the proxy password,
   `.sslCAInfo` with the broker CA and `.proxyAuthMethod=basic`, for the host and, where
   it has one, `gist.<host>`. A `CONNECT` without a valid access token answers 407, a
   target other than port 443 or a host the token is not granted answers 403. For a
   granted host the door ends TLS with a certificate of the broker CA for that host
   (HTTP/1.1 only, no HTTP/2), checks every request's `Host` and TLS server name
   against the `CONNECT` target, and forwards each request through the vault. Only
   GET, HEAD, POST, PUT, PATCH and DELETE pass.
9. **The gh door.** Each session and agent shell gets one Unix socket, named in its
   `config.yml` as `http_unix_socket`; `gh` then sends every request over it as plain
   HTTP, with the access token from `hosts.yml` as `Authorization: token …`. The
   sockets are not in the session's GitHub folder, because a path in the data directory
   would exceed the 104 bytes macOS allows: they live under
   `~/.agentpier-gh/<hash of the data directory>/<hash of the holder>.sock` (folders
   0700, socket 0600), or under `/tmp/agentpier-gh-<uid>-<hash>/` when that path would
   exceed 100 bytes.
   - A granted host whose token is in the vault needs the holder's access token (else
     401, nothing sent) and goes through the vault.
   - A granted host whose token is a file (a session may hold connections of both
     kinds) goes to GitHub directly with the caller's own `Authorization`: `hosts.yml`
     holds that token, as before.
   - A granted host the vault holds no record for answers 502; it is never sent on
     without its token.
   - Any other host (signed download URLs and the like) goes to GitHub directly on
     port 443, without the client's `Authorization` and `Cookie`. A sandboxed holder
     reaches only its granted hosts and a fixed list of GitHub download hosts there:
     `objects.githubusercontent.com`, `release-assets.githubusercontent.com`,
     `codeload.github.com`, `raw.githubusercontent.com` and
     `gist.githubusercontent.com`. The design said "other hosts without any
     credential"; that would have broken file-mode hosts, because `http_unix_socket`
     sends every `gh` request to the socket.
   - The door never connects to an IP literal, `localhost` or a port other than 443.
10. **The MCP door.** The agents' `github-mcp-server` runs with
    `GITHUB_HOST=http://127.0.0.1:<broker port>` and the pair's access token as
    `GITHUB_PERSONAL_ACCESS_TOKEN`, so it treats the broker like a GitHub Enterprise
    Server and sends `/api/v3/…`, `/api/graphql` and `/api/uploads/…` with
    `Authorization: Bearer <access token>`. Only the tokens of MCP holders are accepted
    (else 401). The door maps these paths to the connection's API or uploads origin
    (for github.com and ghe.com tenants their own hosts; a GitHub Enterprise Server
    keeps the path) and answers 404 for any other path. Version 2.0.2 reads file
    contents through `/api/v3`, not through `raw.githubusercontent.com`, so no raw
    origin is needed. The read level keeps `--read-only`.
11. **The server's own calls.** The token check, the daily token monitor, repository
    search, the ticket source and the pull request forge use the vault's `fetch`
    look-alike of ADR 0011 for the right origin. The server's clone of a new project
    runs git with the git door and an access token of its own per clone
    (`server:<connection>:<uuid>`), which is revoked when the clone ends.
12. **A rejected token.** A rejected token must not break what works without one (owner,
    2026-12-07). When GitHub answers 401 to a git request that carried the token, the
    broker marks that connection as rejected. A request without a body (git's first
    `info/refs`) is repeated without the token; a 401 to a request with a body is
    passed on. While the **rejected mark** stands, every git request for that
    connection goes to GitHub from the server itself (the forwarder always adds the
    token), without any credential: public repositories keep working, and a private one
    fails at once with git's "told us to quit" instead of a prompt (see 13). The mark is
    cleared by a successful token check (**Check** or the daily monitor) or a new
    token. Marks live in memory only; after a restart the first 401 sets the mark again.
    The gh and MCP doors pass GitHub's 401 on as it is and ignore the mark.
13. **Session launch.** A coding session (Codex, Claude Code, OpenCode) whose selected
    connections include one in the vault gets an access token with a grant for every
    selected host. Its git configuration (through `GIT_CONFIG_COUNT/KEY_n/VALUE_n`, as
    before) holds, for each host in the vault and its gist host, the proxy settings
    above, an empty `credential.https://<host>.helper` that clears the owner's helpers,
    and the quit helper that reports `quit=1`, so git fails at once when the door
    answers 401. It also clears the helpers for the proxy's own URL
    (`credential.http://127.0.0.1:<port>.helper`): after a successful request git hands
    the proxy credential to the configured helpers to store, which would put the access
    token into the owner's keychain or `~/.git-credentials`. Hosts whose token is a
    file keep AgentPier's credential helper as before. `hosts.yml` holds the access
    token for hosts in the vault and `config.yml` names the session's gh socket. A
    shell session gets the git part only; its `gh` stays the owner's.
14. **An inherited `GIT_SSL_CAINFO`.** git prefers this variable to the host-scoped
    `http.sslCAInfo`, so a session that inherits it gets, in its own folder,
    `ca-bundle.pem` with the inherited file's certificates and the broker CA, and the
    variable then names that bundle. Agent shells get the same through `shell-env.sh`
    (Hermes through the gateway's environment). The server's own clone removes the
    variable instead.
15. **Agents.** An agent shell with a connection in the vault gets the same git and gh
    wiring through its `shell-env.sh` (holder `agent:<id>`, never sandboxed). OpenClaw
    sources that file through its exec wrapper as before. Hermes runs its commands
    with the gateway's environment and never sourced the file, so its variables now
    join the gateway's environment, in both modes: before this decision a Hermes
    agent's shell never had its GitHub connection, now its `git` and `gh` use it. Every
    process of that gateway has these variables, and a change restarts the agent's
    gateway. The agents' MCP server gets the environment of decision 10 while the broker
    runs, and no server while it does not. The read level keeps its
    `pushInsteadOf` refusal and `--read-only` as before; the broker enforces no
    read-only (method and path rules per token were left out).
16. **Sandbox.** A sandboxed session with a connection in the vault is granted read
    access to the CA file (or its bundle), its own gh socket file (never its folder),
    and `--open-port <broker port>`, because a profile that blocks the network blocks
    loopback as well. The server cannot tell whether a sandbox profile blocks the
    network (it knows only the profile's name), so every sandboxed launch with a
    connection in the vault gets the flag, and the gh door treats every sandboxed
    holder as described in 9.
17. **The broker CA.** An ECDSA P-256 CA made on first use (valid for ten years;
    `ca.pem` 0644, `ca-key.pem` 0600 in `<data>/github-broker/`), and leaf certificates
    per host name valid for seven days, made only for a granted host. The CA has no
    name constraints.
18. **Bounds.** The broker's listener takes at most 512 connections of any caller, the
    git door's tunnels included. The git door allows at most 32 open tunnels per
    holder; git does not retry a refused `CONNECT`, so `git fetch --jobs` or
    `submodule.fetchJobs` above about 16 can hit it. Each gh socket and each MCP holder
    take at most 32 connections. A TLS handshake and a request head must complete
    within 10 seconds; in a git tunnel the handshake and the first request head
    together within 10 seconds of the `200`, and a later head within 10 seconds of its
    first byte, else the door answers 408 and closes the tunnel. 300 seconds without
    traffic close a connection. A kept-alive
    connection on a gh socket, in a git tunnel or on the listener (the MCP door) waits
    120 seconds for its next request. A request the server sends to
    GitHub itself (the anonymous git path, the gh door's direct path) waits at most 30
    seconds for the answer's head. No door limits a transfer's total time; the vault
    bounds a forwarded GitHub request as in 5. Amended by
    [ADR 0013](0013-model-keys-in-the-vault.md): the listener takes at most 1024
    connections, and a model door request's socket waits up to 660 seconds.
19. **Failures.** A vault that does not answer gives git and `gh` a 502 "The key
    vault is not reachable."; nothing falls back to a file. The vault's failure codes
    reach the tools as short plain-text answers: `busy` 503, `unknown-token` 401, `timeout` 504, `too-large` 413,
    `bad-request` 400, `unreachable`, `tls` and `reflected` 502. Log lines name the
    holder kind, the host and the code, never a token or an access token. A broker
    that cannot start at the server's start is tried again after 5 seconds, 30 seconds,
    2 minutes and 10 minutes, then not before the next start; once it listens, the
    GitHub folders are written again and the agents' GitHub access is compiled again.
    While it does not run, the server's clone of a connection in the vault fails with
    503 "The key vault's GitHub access is not available right now. Please try again
    later." Amended by [ADR 0013](0013-model-keys-in-the-vault.md): the model door
    answers with its own JSON error bodies, not these texts.
20. **Existing copies.** At every start in vault mode, once the broker listens and the
    move has run, AgentPier writes every session's and agent's GitHub folder again,
    removes what an interrupted write or clone of file mode may have left (temporary
    secret files, temporary files in the GitHub folders, `.clone-*` scratch folders, a
    broker CA's `.broker-ca-*` staging folder)
    and compiles the agents' GitHub access again, so the compiled MCP configuration
    names the broker; while the agent feature is switched off or its runtime is not
    available, that happens at its next start.
21. **Tests.** `originFor` maps a record's logical origin to the origin it is stored
    with (identity in production), so that tests can run the real forwarder against a
    loopback fake GitHub.
22. **Hosts the broker does not serve.** A connection with `host-unsupported` is used
    as in file mode: the server's clone and sessions use AgentPier's credential helper
    and `hosts.yml` (a host with a port is not selected for sessions at all, because
    `gh` cannot address it), and the agents' MCP server gets the token itself with
    `GITHUB_HOST` naming the host.
23. **Running sessions and changes.** The broker reads a connection's records for every
    request, so a rotation that stays in the vault reaches running sessions at once. A
    connection that changes between file and vault (moved at a start, saved as a file
    while the vault cannot take it, back in file mode after an export) changes the
    session's git and gh configuration, which a running session keeps until it is
    reloaded.

### Where the build differs from the design

- The gh door passes file-mode hosts on with the caller's own `Authorization` (9).
- gh sockets live under `~/.agentpier-gh/`, not in the session's GitHub folder (9).
- git gets the quit helper and the cleared proxy-URL helpers; the design said "no
  credential helper" (13).
- Hermes gets the shell variables through the gateway's environment, not through
  `shell-env.sh` (15).
- `--open-port` is added to every sandboxed launch with a vault connection, not only
  to profiles that block the network (16).
- The design said a session that reads the CA key gains nothing beyond its own git
  traffic; with a CA bundle the CA is trusted for every host in that git (see Limits).
- The design wanted the token removed from the agents' stored MCP environment at the
  move; the build compiles it again at the next refresh or start (20).
- Hosts the broker does not serve (a port, an IP address, a single label, a trailing
  dot, `localhost`) were not considered in the design; they stay files (2, 22).

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored token
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

## Consequences

- In vault mode, a moved GitHub token is in no file AgentPier writes from then on, no
  session's or agent's folder and no process environment AgentPier sets; the runtimes'
  own recovery copies and other earlier copies listed under Limits may still hold it.
  No process of the AgentPier user can read it from the vault.
- `git`, `gh` and the MCP server work as before for hosts in the vault, in sessions
  with and without the sandbox and in agent shells. The server sees every request and
  answer, only not the token.
- Running sessions keep working across a server restart: the port and the CA are kept,
  and the files are written again once the broker has started. If the saved port is
  taken by then, the broker gets a new one and logs that running sessions need a
  reload. Sessions started before
  their connection moved into the vault have no GitHub access until they are reloaded.
- A session started while the broker was not running has no access to the connections
  in the vault until it is reloaded, also after a later start attempt succeeds; agents
  get theirs with that start.
- A vault older than protocol 4 keeps its keys, SFTP passwords and other tokens; the
  SSH settings say an update is needed, and GitHub tokens stay files until the
  administrator runs `install` again and AgentPier restarts.
- Downgrading AgentPier needs the way back first: `export`, start this release once in
  file mode (it takes the tokens in), then downgrade.
- Hermes agents with shell access now have their GitHub connection in the shell, in
  both modes.

## Limits

- **Use is not protected.** The token becomes unreadable, not unusable. Any process of
  the AgentPier user can read `access.json` and use every granted connection through
  the broker, or use the records directly through the vault's forwarder socket (their
  refs are in the secret files), with any of the six forwarded methods and any path.
  AGENTPIER-531 tracks this. The broker enforces no read-only level and no method or
  path rules. _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10 the records need the installation's access
  key, which no sandboxed session can read except a sandboxed session whose working directory or profile covers the data directory; unsandboxed processes still can use both ways.
- **The broker CA.** `ca-key.pem` is readable by every process of the user. A git that
  trusts a CA bundle (decision 14) trusts the broker CA for every host, not only
  GitHub hosts, so whoever holds the key and can intercept that git's traffic can
  impersonate any HTTPS host to it.
- **Hermes.** The GitHub variables, the access token in the proxy URL among them, are
  in the environment of every process of the agent's gateway, not only its shell
  commands.
- **The sandbox and sockets.** On Linux the sandbox (Landlock) does not restrict
  connecting to a Unix socket, so the socket grant confines nothing there: a sandboxed
  session can connect to any holder's gh socket whose path it knows, and on macOS one
  on a profile with network access can as well
  ([sandbox limitation 7](../sandbox.md#known-limitations)). Through the socket of a
  holder that is not sandboxed it reaches any host on port 443 without credentials,
  which a profile that blocks the network would otherwise deny; requests with a token
  need that holder's access token. `--open-port` opens a port number: on Linux
  (Landlock's network rules know ports, not addresses) the session can then reach that
  port on every address, not only on loopback. Both Linux statements follow from
  Landlock's design and were not verified with nono on Linux for the broker.
- **Copies that stay.** AgentPier rewrites every copy it wrote itself. It does not
  touch the runtimes' own recovery copies (`assistants/state/openclaw.json.bak` to
  `.bak.4` and `.last-good`, a Hermes agent's
  `assistants/hermes/state/<id>/backups/`), the compiled configuration of a runtime that
  is switched off or unavailable (until its next start), earlier backups, update
  snapshots and the `*.before-export-*` files of an export. Tokens that existed before
  the move were readable and may persist there or in shell history; renew a token if
  that matters.
- **Hosts that stay files.** A connection whose host the vault cannot reach or whose
  certificate it cannot verify (a proxy or a private CA only the server or git knows),
  whose host is not a full host name on port 443, every connection while the
  server runs with a proxy or its own CA (`proxy-or-ca` of ADR 0011, decision 9) or the
  vault serves no forwarder, while the vault is older than protocol 4, and a token
  outside the vault's limits keep the token as a readable file.
- **Inherited `NO_PROXY`.** A session that inherits `NO_PROXY` or `no_proxy` naming a
  GitHub host makes git bypass the broker's proxy for that host; git then fails the TLS
  check, because the host-scoped CA is the broker's, also for public repositories. The
  server's own clone removes these variables; sessions keep them, because removing
  them would change other tools. Do not list GitHub hosts in `NO_PROXY`.
- **A restored connection.** A connection restored onto another vault, or whose records
  were removed, has no usable token until it is saved again; the list says so.
- The rejected mark is per connection and in memory: one extra failed request per
  connection and restart.
- A GitHub download host added later answers 403 to sandboxed sessions until the list
  in decision 9 is extended.
- git through the door speaks HTTP/1.1 only.
- The limits of ADR 0011 apply to the forwarder unchanged, except for the bounds of
  decision 5.

## Verification

Unit and integration tests cover the records and the move, the three doors with the
real forwarder code run unprivileged against a loopback fake GitHub, real `git` and,
where installed, `gh` and `nono`, session and agent wiring, and that no token is left in
the data directory after the move.

`tests/integration/github-vault-e2e.test.js` runs the whole chain on macOS with git
2.56.0, gh 2.100.0, nono 0.79.0, a real vault daemon run unprivileged and a loopback
fake GitHub Enterprise Server, with a session prepared as AgentPier prepares one:

- git clone, commit, push, fetch, a shallow clone and a submodule through the broker;
- a pack over 64 MiB in each direction, compared byte for byte;
- `gh api`, GraphQL, `gh repo clone` and `gh release download` with a redirect to a
  download host, which received no credential;
- the same git and gh calls in two sessions under nono, one on a profile that blocks
  the network and one that does not; a direct connection to another loopback port
  failed under the blocking profile;
- a server restart, and a restart of the vault daemon, between two git calls of the
  same session, with the same port, CA and access token afterwards;
- the rejected-token path: a public repository still cloned, a private one failed with
  "told us to quit" and no prompt, and a new token cleared the mark;
- a sweep of every file in the data directory, the logs and git's and gh's traces for
  the token and its `Basic` value, which appeared nowhere.

Not verified: a real GitHub Enterprise Server and `<tenant>.ghe.com`; `gist.github.com`
and `uploads.github.com` with the `Basic` value against the real service; Git LFS push
and LFS on GitHub Enterprise Server (LFS fetch from a public github.com repository
worked in the experiments); nono on Linux (the test skips there); the web interface in
WebKit.

## Out of scope

Method and path rules per token; CLI subscription logins; OAuth logins (MCP OAuth
logins: ADR 0016; the ChatGPT login stays a file) and the other
tokens handed to sessions, CLIs or agents (provider and account keys, MCP headers, the
secrets store; AGENTPIER-526 continues); a proxy or private CA inside the vault
(AGENTPIER-530); keeping processes of the AgentPier user from using a token
(AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); nono's own proxy, which was not evaluated; and any change to file
mode. Provider keys moved into the vault later
([ADR 0013](0013-model-keys-in-the-vault.md)), and so did MCP header values
([ADR 0015](0015-mcp-headers-in-the-vault.md)).
