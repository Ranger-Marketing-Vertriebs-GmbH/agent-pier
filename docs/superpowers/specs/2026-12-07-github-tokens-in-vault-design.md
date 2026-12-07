# GitHub tokens in the key vault, used by sessions, agents and the server

Working document for AGENTPIER-526, step 3 (first part). Deleted before the pull request;
the lasting text becomes ADR 0012 and updates to `docs/`.

## Intent

A GitHub token of a GitHub connection is readable today by every process of the AgentPier
user: `<data>/repository-secrets/<id>.json`, a copy in every session's and agent's
`hosts.yml`, the agents' MCP environment (Hermes `.env`). A session or agent that is
tricked can read it and send it anywhere.

After this change, in vault mode, the token lives only in the key vault. Sessions, agents
and the server keep working with `git`, `gh` and the GitHub MCP server, but none of them
can read the token: AgentPier puts a broker between the tool and GitHub, and the vault's
forwarder (ADR 0011) adds the token to the request.

## Goals

- In vault mode every GitHub connection token is stored in the vault, automatically, with
  no switch per kind of secret (owner, 2026-12-07). File mode is unchanged.
- `git` (clone, fetch, push, shallow, submodules, LFS batch), `gh` and the agents' GitHub
  MCP server work as before, in sessions with and without the nono sandbox, on Linux and
  macOS, and in agent shells.
- No copy of the token is left in the data directory after the move.

## Non-goals (later stages)

- Method and path rules per token (owner: possibly a later stage).
- CLI subscription logins (Claude, Codex accounts) (owner: left out).
- A session-wide `HTTPS_PROXY` for arbitrary tools; provider API keys, MCP headers, the
  secrets store.
- Keeping processes of the AgentPier user from _using_ a token through the forwarder
  socket (AGENTPIER-531). This change makes the token unreadable, not unusable.
- Proxy or private CA inside the vault (AGENTPIER-530). Installations where ADR 0011
  keeps tokens as files (`proxy-or-ca`) keep GitHub tokens as files too.

## Anti-goals

- Breaking traffic that is not GitHub. Nothing but requests to the hosts of the session's
  GitHub connections may pass through the broker's token path.
- Touching the user's keychain, system trust store, `~/.gitconfig` or own `gh` login.
- A second way to turn the vault on.

## Constraints

- AGENTS.md: files ≤ 600 lines, de+en UI texts with `npm run i18n:confirm`, docs in the
  same PR, tests never touch an installed vault, port 4380, the user's `~/.ssh` or the
  default tmux server.
- Older releases read `repository-secrets/<id>.json` as `{ token }`; downgrade must stay
  possible by the documented vault path (export, start once in file mode, downgrade).
- The vault daemon is installed by root; a daemon change needs the admin to run `install`
  again. Until then the server reports "update needed" and GitHub tokens stay files (same
  rule as ADR 0011, decision 8).

## What the spikes showed (2026-12-07; code in the session scratchpad, not kept)

- `git` works through a loopback forward proxy that ends TLS with a leaf from its own CA,
  when proxy and CA are set **for the GitHub host only**:
  `http.https://<host>/.proxy`, `.sslCAInfo` (the CA alone suffices), `.proxyAuthMethod=basic`,
  delivered through `GIT_CONFIG_COUNT/KEY_n/VALUE_n`. Other remotes are untouched. If the
  proxy always sets `Authorization`, git needs no credential and no helper. An inherited
  `GIT_SSL_CAINFO` overrides the scoped CA and must not reach the session for that host.
  Verified: macOS (Apple git 2.50.1, Homebrew git 2.56.0), Ubuntu 24.04 (git 2.43.0),
  200 MB push streamed.
- `gh` on macOS trusts no CA from the environment (Go uses the keychain). `gh` works with
  `http_unix_socket` in `$GH_CONFIG_DIR/config.yml`: it sends plain HTTP for every host
  over that socket. Verified with gh 2.100.0 (macOS) and 2.106.1 (Linux), incl.
  `gh repo clone`, `gh release download`, GraphQL.
- The agents' `github-mcp-server` 2.0.2 (Go, stdio) accepts `GITHUB_HOST=http://127.0.0.1:<port>`
  and then uses GHES paths (`/api/v3`, `/api/graphql`, `/api/uploads/`); any token text is
  accepted in stdio mode. Verified with tools list, search, file contents, issues.
- github.com git accepts only `Basic base64("x-access-token:" + token)`; api.github.com
  accepts the same `Basic` value. So one placement style serves both origins.
- Through the real `vault/forwarder.mjs`: everything works except bodies over 64 MiB in
  either direction (`maxBodyBytes`, `vault/forwarder.mjs:33`): a clone of git/git is cut at
  the limit. With the limit raised, 200 MB clones and pushes pass; the forwarder streams.
- nono: with open network nothing extra is needed; with blocked network `--open-port <port>`
  for git and `--allow-unix-socket` for gh (macOS). On Linux a Unix socket is reachable
  without a grant, and `--open-port` opens the port number on every address, not only
  loopback (documented limits, not ours to fix here).

## Approaches

1. **Session-wide HTTPS proxy with own CA** (Infisical's model). Covers every tool, but
   `gh` cannot trust the CA on macOS, WebSocket and pinned clients break, and all traffic
   of the session would depend on it. Rejected for this stage.
2. **Per-tool wiring to one broker: git by proxy + CA scoped to the host, gh by
   `http_unix_socket`, MCP server by a loopback `GITHUB_HOST`.** Chosen by the owner
   (approach A, narrowed after the first spike). Nothing but GitHub traffic is touched.
3. **Rewriting URLs to a loopback endpoint** (`url.<loopback>.insteadOf`). No CA needed,
   but git shows the rewritten URL (`git remote -v`), and gh cannot be pointed at a
   loopback host. Rejected.

## Design

### 1. Storage

- In vault mode a GitHub connection's token is stored as vault records of kind `github`,
  one per origin the connection needs, all with placement
  `{ in: "header", name: "authorization", prefix: "Basic " }` and secret
  `base64("x-access-token:" + token)`:
  - github.com: `https://github.com`, `https://api.github.com`, `https://gist.github.com`,
    `https://uploads.github.com`;
  - `<tenant>.ghe.com`: the tenant host, `api.<tenant>.ghe.com`, `uploads.<tenant>.ghe.com`;
  - GitHub Enterprise Server: the host and `gist.<host>` (today's helper serves both).
- Before a connection's move is committed, the server runs the token check through the
  new records. If the vault cannot reach the host (`tls`, `unreachable`: a certificate or
  proxy only the server or git knows), the records are removed and this connection's token
  stays a file, shown with that reason. The same check runs when a token is saved.
- The token backend holds one ref per id today (`token-backend.js`); GitHub needs a set
  of refs per connection, and export decodes the `Basic` value back to `{ token }`.
- `repository-secrets/<id>.json` then holds no token but the refs (marker), written so
  that an older release sees "no token" rather than a wrong one.
- Token type (classic, fine-grained, …) and the scopes of the last check are stored with
  the connection's metadata at save time, since they can no longer be read off the token.
- Rotation writes new records, switches the marker, then removes the old records.
- Moving existing tokens happens at server start, like the other vault tokens (ADR 0011,
  decision 10); export and the file-mode fallback follow the same rules.

### 2. Vault daemon (needs `install` again; protocol version 4)

- Records of kind `github` have no body limit and a total time limit of 6 h instead of
  30 min; the 60 s idle limit stays. All other kinds keep today's bounds.
- The reflected-secret check also looks for the raw token when the record's secret is a
  `Basic` value (decode, take the part after the first colon).
- Forwards of kind `github` count against their own limit of 64 at once, so long git
  transfers and the other tokens (Telegram long polls) do not starve each other; the
  other kinds keep 32.
- Nothing else changes; token use is still on the forwarder socket only.

### 3. The broker (in the AgentPier server)

One module that knows, per **access token**, which GitHub connections its holder may use.
An access token is random, made per session at launch (for agents: per agent for the
shell, per profile and access level for the MCP server, which agents on the same pair
already share), valid while its holder exists, and is not a GitHub secret. The listener
keeps its port across server restarts where it can (as `runtime-proxy.js` does), and
access tokens survive a restart. Three doors, one rule: a request for a host
of a granted connection is sent through the vault forwarder with that connection's record
for the request's origin, with any `Authorization` of the client dropped.

- **git door:** a loopback TCP forward proxy (one listener per server). `CONNECT` needs
  `Proxy-Authorization: Basic` with the access token. For a granted host it ends TLS with
  a leaf certificate from the instance's broker CA (HTTP/1.1 only) and forwards each
  request. `CONNECT` to any other host is refused (403); the scoped git config never asks
  for one. A rejected token must not
  break what works without one (owner, 2026-12-07): when GitHub answers 401 to a request
  that carried the token, the door marks that connection's token as rejected, repeats a
  request without a body (git's first `info/refs`) without the token, and sends every
  further git request of that connection without it while the mark stands. Public
  repositories keep working as they do today; private ones answer as GitHub answers
  anonymous requests. The mark is cleared by the next successful token check or a new
  token. Requests without the token do not go through the vault (the forwarder
  always adds it); the server sends them to GitHub itself. The gh and MCP doors pass
  GitHub's 401 on, as today.
- **gh door:** one Unix socket per session or agent. `gh` sends
  `Authorization: token <access token>` (the placeholder in `hosts.yml`). Granted hosts go
  through the forwarder. Other hosts (signed download URLs such as
  `release-assets.githubusercontent.com`) are passed on by the server without any
  credential; sessions whose sandbox profile blocks the network get granted hosts only.
- **MCP door:** plain HTTP on the same loopback listener, GHES-shaped paths, authenticated
  by `Authorization: Bearer <access token>`; for github.com and ghe.com connections the
  paths are mapped to the API and uploads hosts. Read-only agents keep `--read-only`.
- **Server's own use:** token check, monitor, repository discovery, ticket source and PR
  forge take `vaultFetch(ref)` as `fetchImpl`; the server-side clone runs git with the git
  door and an internal access token.
- The broker CA (ECDSA P-256) is made on first use and kept in the data directory. Its
  private key signs only leaves that sessions are told to trust for GitHub hosts; a
  session that reads it gains nothing beyond intercepting its own git traffic.
- Forwarder failures are turned into answers the tools show sensibly: `busy` → 503,
  `unknown-token` and a rejected GitHub token → 401 with a short plain-text reason.

### 4. Launch wiring (vault mode)

- Coding sessions: `hosts.yml` with the access token as `oauth_token`, `config.yml` with
  `http_unix_socket`; git config through the environment as above, per granted host, no
  credential helper. An inherited `GIT_SSL_CAINFO` would override the scoped CA: the
  session then gets a bundle file of that variable's certificates plus the broker CA. Sandbox grants: read on the CA
  file and the gh config folder, `socket` on the gh socket, `--open-port` for the proxy
  port on profiles with blocked network (as the adapter does).
- Shell sessions: the git part only, as today.
- Agent shells: the same through `shell-env.sh`; agents' MCP server: `GITHUB_HOST` on the
  loopback listener and the access token as `GITHUB_PERSONAL_ACCESS_TOKEN`.
- File mode: everything as today.

### 5. Existing copies

After the move the server removes the token from every `github-sessions/*/hosts.yml` and
from agents' stored MCP environment. Sessions that were started before the move lose
GitHub access until they are reloaded (their environment still points at the old helper);
the UI's reload does the new wiring. Backups made earlier still contain the token (same
note as ADR 0011).

### 6. UI and docs

- GitHub connections show that the token is in the vault (same wording as the other vault
  tokens); no new setting.
- New ADR 0012; updates to `docs/github-agents.md`, `docs/sandbox.md` (new grants, the
  `--open-port` note), the vault guide and ADR 0011's "out of scope" list; release notes:
  run the vault `install` again, reload running sessions.

## Left to the builder

- Module layout, the leaf-certificate cache, how access tokens are stored and revoked,
  whether the MCP door reuses `model-logins/runtime-proxy.js`.
- Exact error texts and log lines (no secrets, no access tokens in logs).
- Test layout: unit tests for the broker with a fake forwarder; integration tests with
  the real forwarder code run unprivileged in a temp dir (as the ADR 0011 tests do), real
  `git` and, where installed, `gh` against a local fake GitHub.

## Open points to verify while building

- Hermes: that agent shell commands really run through the exec wrapper that sources
  `shell-env.sh`.
- `gist.github.com` and `uploads.github.com` with the `Basic` value; real GHES and ghe.com
  (no test instance at hand).
- Whether the server can tell that a session's nono profile blocks the network; if not,
  the gh door passes only granted hosts and known GitHub download hosts for sandboxed
  sessions. Answer from the code: it cannot (`nono-launch.js:184`), so that rule applies
  and every sandboxed launch gets `--open-port` for the proxy port.
- Git LFS: fetch from a public github.com repository worked through the chain; LFS push
  and LFS on GHES (its own `Authorization` on object transfers) are not verified.
