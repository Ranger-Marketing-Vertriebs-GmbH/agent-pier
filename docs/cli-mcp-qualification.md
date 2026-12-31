# Central MCP servers in the coding CLIs: qualification

What AgentPier relies on when it writes central MCP servers into the native
configuration of Claude Code, Codex and OpenCode, and how to re-establish it after a
CLI update. Contracts: `tests/integration/cli-mcp-contract.test.js`,
`tests/integration/codex-mcp-login-contract.test.js` (any Codex from its
minimum version on) and `tests/integration/cli-mcp-login-probe.test.js`; all run the installed
CLIs only in a temporary HOME. The [CLI canary](testing.md#cli-canary) runs all three daily
against the newest releases. To run them by hand:

```sh
AGENTPIER_CLI_MCP_CONTRACT=1 AGENTPIER_CLI_CONTRACT_DATA_DIR=<AgentPier data dir> \
  node --test tests/integration/cli-mcp-contract.test.js \
  tests/integration/codex-mcp-login-contract.test.js
AGENTPIER_CLI_MCP_LOGIN_PROBE=1 AGENTPIER_CLI_CONTRACT_DATA_DIR=<AgentPier data dir> \
  node --test tests/integration/cli-mcp-login-probe.test.js
```

Qualified versions: Claude Code 2.1.340, Codex 0.180.0, OpenCode 2.7.0, the minimum versions of [CLI updates](cli-updates.md#minimum-cli-versions). On 2026-12-25 the native-entry contract, the login probe and the brokered Codex login passed with Codex 0.180.0, run beside Claude Code 2.1.358 and OpenCode 1.19.6; on 2026-12-12 the Codex cases of the three passed with Codex 0.177.3; on 2026-12-09 all three passed with Claude Code 2.1.340, Codex 0.175.0 and OpenCode 1.19.6. Earlier runs: on 2026-12-03 with Claude Code 2.1.335, Codex 0.173.0 and OpenCode 1.19.6; on 2026-11-20 with Claude Code 2.1.329, Codex 0.169.1 and OpenCode 1.19.6; on 2026-11-29 the native-entry contract with Claude Code 2.1.332, Codex 0.172.0 and OpenCode 1.19.6, and the brokered Codex login with Codex 0.172.0. On 2026-12-29 the OpenCode cases of the native-entry contract passed with OpenCode 2.7.0 (OpenCode 1 is no longer supported). On 2026-12-30 the native-entry contract and the brokered Codex login passed with Claude Code 2.1.358, Codex 0.180.0 and OpenCode 2.7.0 (Claude Code 2.1.340 was not installed, and the login probe was not run). They were first qualified with Claude Code 2.1.296, Codex 0.160.1 and OpenCode 1.18.35.

The temporary HOME (`tests/helpers/cli-contract.js` `isolatedHome()`) also holds
`CODEX_HOME`, the XDG directories and Claude Code's `CLAUDE_CONFIG_DIR` and
`CLAUDE_SECURESTORAGE_CONFIG_DIR`. `CLAUDE_SECURESTORAGE_CONFIG_DIR` does not keep
Claude Code off the macOS keychain: it only changes the hashed service name of its
items (`Claude Code-credentials-<hash>`). The tests keep the keychain and any browser
out with stubs for `security`, `open`, `xdg-open` and `$BROWSER` first on PATH:
Claude Code runs `security` through PATH, the stub fails, and Claude Code keeps
credentials in `$CLAUDE_CONFIG_DIR/.credentials.json`. Managed accounts rely on the
same fallback in production, with a stand-in that fails only Claude Code's own
credential items ([sandbox.md](sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). Codex runs with
`mcp_oauth_credentials_store="file"`; OpenCode keeps tokens in its XDG data
directory.

## Native entries

`tests/fixtures/cli-mcp-shapes.js` is the source of truth; `nativeMcp()` produces it.

| Server             | Claude Code (`~/.claude.json` `mcpServers`) | Codex (`~/.codex/config.toml` `mcp_servers`) | OpenCode (`opencode.json(c)` `mcp.servers`)                       |
| ------------------ | ------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| stdio              | `{type:"stdio",command,args,env}`           | `{command,args,env[,cwd]}`                   | `{type:"local",command:[cmd,...args],environment[,cwd],disabled}` |
| HTTP, headers      | `{type:"http",url,headers}`                 | `{url,http_headers}`                         | `{type:"remote",url,headers,disabled}`                            |
| SSE, headers       | `{type:"sse",url,headers}`                  | none (no SSE)                                | none (no SSE)                                                     |
| HTTP or SSE, OAuth | `{type:"http"\|"sse",url}`                  | `{url[,scopes:[...]]}` (HTTP only)           | `{type:"remote",url,oauth:{[scope]},disabled}`                    |
| Timeouts (any)     | `+{timeout}` (tool, ms)                     | `+{startup_timeout_sec,tool_timeout_sec}`    | `+{timeout:{startup,execution}}` (ms)                             |

A server whose header values are in the key vault is written in the "HTTP, headers" or
"SSE, headers" form with AgentPier's MCP proxy as its URL
(`http://127.0.0.1:<port>/mcp/<id>`) and a proxy credential as its only header,
`Authorization: Bearer apx1.…` ([ADR 0015](adr/0015-mcp-headers-in-the-vault.md)). The
native-entry contract writes such an entry (`ap-proxy`, a loopback `/mcp/srv-proxy`
URL served by the live HTTP server in place of the proxy) for each CLI: Claude Code and
OpenCode list it as connected and Codex as `streamable_http` with the `Authorization`
header. It calls no tool through AgentPier's proxy.

## Support

- Claude Code: stdio, HTTP, SSE. A stdio `cwd` is not in its schema (`claude mcp add-json` drops it), so a server with a working directory cannot be bound.
- Codex: stdio (with `cwd`) and streamable HTTP. There is no SSE form; an SSE endpoint written as `url` is treated as streamable HTTP. SSE servers cannot be bound.
- OpenCode: stdio (`local`) and `remote`; `remote` is Streamable HTTP only: 2.7.0 sends an SSE endpoint the `POST` of Streamable HTTP and reports it as failed, without falling back to SSE, so SSE servers cannot be bound. A `local` entry's `cwd` is honoured: OpenCode starts the command in that directory (the contract compares real paths, since `/tmp` is `/private/tmp` on macOS).
- Timeouts: Codex reads `startup_timeout_sec` and `tool_timeout_sec` as seconds (floats; `codex mcp list --json` reports them, `null` when unset; `startup_timeout_ms` is an alias AgentPier does not manage). Claude Code's per-server `timeout` is the tool-call limit in milliseconds (values below 1000 are ignored; startup has only the global `MCP_TIMEOUT`). This was tried with Claude Code 2.1.302; Claude Code 2.1.335 describes the field the same way in its settings schema. The native-entry contract only checks that Claude Code keeps and lists an entry with a `timeout`, not that a tool call stops at it. OpenCode 2's per-server `timeout.execution` (milliseconds) bounds tool calls; `timeout.startup` bounds connecting and initializing, `timeout.catalog` listing tools and prompts (descriptions in the 2.7.0 binary). AgentPier writes the first two and leaves `catalog` at its default.
- Claude Code rewrites `~/.claude.json` on every start but keeps `mcpServers` entries as written; the TOML and JSONC files keep entries as written. Entry hashes therefore stay stable.

## Session tools door over HTTPS

The [session tools door](mcp.md#session-tools-door) is reached by URL with a bearer and
a self-signed certificate that each CLI trusts through its extra-CA variable
(`NODE_EXTRA_CA_CERTS` for Claude Code and OpenCode, `CODEX_CA_CERTIFICATE` for Codex).
On 2026-12-13 the contract passed with Claude Code 2.1.346, Codex 0.177.4 and OpenCode
1.19.6:

- Each CLI, given the launch as AgentPier builds it (the URL form of `addMcpServer` and
  the door's certificate in the launch environment), calls a tool through the HTTPS door
  in one turn of a stand-in model (`tests/helpers/tool-calling-model.js`: Anthropic
  Messages, Codex's code-mode `exec` over Responses, Chat Completions for OpenCode).
- With the same launch pointed at a server that presents a certificate of the same shape
  but another key (what a program that took the port would serve), each CLI opens TCP
  connections and sends no HTTP request: its bearer never leaves it.
- `claude mcp list` and `opencode mcp list` (against a running server) connect with the right bearer and fail with
  a wrong one; `codex mcp list --json` reads the URL and `bearer_token_env_var`.
- Codex 0.177.4 adds `CODEX_CA_CERTIFICATE` to the roots `SSL_CERT_FILE` names: by hand,
  a model behind a test CA in `SSL_CERT_FILE` and the door's certificate in
  `CODEX_CA_CERTIFICATE` were both reached. No contract covers that, so a launch that
  already names `SSL_CERT_FILE` for Codex keeps the stdio relays rather than rely on it.

## Listing and OAuth status

- `claude mcp list` (text, health-checks each server): `<name>: <url> (HTTP|SSE) - <status>`; an OAuth server without a login shows a status asking for authentication (`! Needs authentication`), a connected one `✔ Connected`. `claude mcp get <name>` prints a `Status:` line with the same values. No machine-readable output: AgentPier shows the login hint "run `/mcp`".
- `codex mcp list --json`: one object per server with `transport.type` (`stdio`, `streamable_http`) and `auth_status` (`o_auth` logged in, `not_logged_in`, `bearer_token`, `unsupported`, `unknown`). AgentPier reads OAuth status from here, for the owner's own profile (`local-codex`, `~/.codex`) and, with the account's `-c` store overrides, for each AgentPier-managed Codex account (its own `CODEX_HOME`, `mcp_oauth_credentials_store="file"`). `o_auth` means stored credentials, not valid ones: the command does no network I/O once credentials exist. Observed: `bearer_token` for an entry with an `Authorization` header, `unsupported` for stdio, `unknown` for a URL that does not announce OAuth.
- `opencode mcp list` (text): status per server; an OAuth server without a login shows `needs authentication`. 2.7.0 has no `mcp auth list` (it reads `list` as a server name). It lists what its server has connected: a one-shot with `--standalone` asks its private server before that and prints `No MCP servers configured`, so the contract asks a running server (`--server`). No machine-readable output: AgentPier runs none of these commands. It shows the hint `opencode mcp auth <name> --standalone`, which completes a login on its private server (verified with 2.7.0). `mcp logout` with `--standalone` answers `MCP server not found`, so the setup screen keeps the plain `list` and `logout`. Both were measured with 2.7.0 in an isolated home: they start the per-user service, their first run is too early, `logout` removes the stored credential, and a running service sees a new login only after `opencode service restart` ([MCP](mcp.md)).

## OAuth login brokering

AgentPier brokers agent logins by receiving the provider's callback on its own origin.
For the CLIs the probe starts each login with the authorization URL printed instead of
a browser, approves it, and hands the callback URL back to the CLI, once directly and
once rewritten to AgentPier's origin (with the CLI's custom-redirect setting where one
exists: Codex `mcp_oauth_callback_url`, OpenCode `oauth.redirectUri`; Claude Code has
only `--callback-port`).

| CLI         | Redirect URIs requested                                                                                     | Status after the brokered login                                                               | Brokering     |
| ----------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------- |
| Claude Code | `http://localhost:<random port>/callback`                                                                   | `Status: ✔ Connected` from a pasted callback, but the redirect never names AgentPier's origin | does not work |
| Codex       | `https://agentpier.example.test/api/mcp-servers/cli-oauth/callback/<suffix>` (configured URL plus a suffix) | `o_auth`                                                                                      | works         |
| OpenCode    | `http://127.0.0.1:<random port>/callback`, also with an `https` `oauth.redirect_uri` set                    | `needs authentication`                                                                        | does not work |

Details from the probe:

- Codex appends a per-server path segment (the same in each login of one server, for
  example `/CfF3l-D9FucJ`) to `mcp_oauth_callback_url`, also to its default loopback
  callback. A broker must accept `<callback>/<segment>` and hand the full callback URL,
  path included, to `codex mcp login --no-browser`; the query alone is refused.
- Claude Code's `--no-browser` login accepts a pasted callback URL of any origin (it
  reads `code` and `state`), but the authorization server always redirects the browser
  to `http://localhost:<port>/callback`, which has no setting.
- OpenCode has no prompt for a pasted callback. It listens for the callback itself on a
  loopback port; a callback delivered to that listener completes the login
  (`connected`). Probed with OpenCode 2.7.0 on 2026-12-29 against a private server.

Built for Codex in AgentPier-managed accounts (docs/mcp.md, "Codex accounts";
`server/features/mcp-servers/codex-mcp-logins.js`). What it relies on in Codex 0.180.0 (first established with 0.160.1),
established by `codex-mcp-login-contract.test.js`:

- `codex -c mcp_oauth_credentials_store="file" -c mcp_oauth_callback_url="<base>" mcp
login <name> --no-browser` with plain pipes (no terminal) prints the authorization URL
  (with `state` and `redirect_uri = <base>/<segment>`) and then waits for the full
  callback URL as one line on stdin; it exits 0 after storing the tokens in
  `$CODEX_HOME/.credentials.json`, and 1 for a provider error, a forged or foreign
  callback or closed input, storing nothing. A process serves one attempt and gives up
  after 300 s; SIGTERM ends it without a stale lock.
- The segment depends only on the server URL, so two accounts logging in to the same
  server share it: AgentPier routes callbacks by `state`.
- Codex registers a client (DCR) at every login.

Claude Code and OpenCode keep showing their own login command.
