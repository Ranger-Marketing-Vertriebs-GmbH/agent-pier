# MCP OAuth qualification

> **Scope since AgentPier holds MCP logins.** New OAuth logins of Streamable HTTP
> servers are AgentPier's own and reach both runtimes through AgentPier's MCP proxy
> ([MCP](mcp.md#oauth-logins-held-by-agentpier)); OpenClaw then compiles a plain HTTP
> server and runs no OAuth flow. What this page qualifies, OpenClaw's own login over
> its CLI, still applies to the logins OpenClaw made before (until the owner logs in
> again: their status, logout, removal and rollback) and to removing OpenClaw's old
> login when AgentPier's replaces it. The proxy path is qualified by
> `tests/integration/assistant-mcp-proxy-contract.test.js`,
> `tests/integration/hermes-mcp-proxy-contract.test.js` and
> `tests/integration/mcp-oauth-agentpier.test.js`.

An opt-in contract checks how OpenClaw 2026.9.8 authorizes remote MCP servers with
OAuth (AGENTPIER-37), driven the way AgentPier drives it: the `openclaw` CLI run
against the private state of an isolated Gateway that `RuntimeSupervisor` starts in
a temporary data directory. No external server, account or credential is involved.

`tests/helpers/mcp-oauth-test-server.js` serves, on one `127.0.0.1` origin:

- a Streamable HTTP MCP server at `/mcp` with one tool, `echo`, that accepts only
  unexpired bearer tokens and answers `401` with
  `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"`;
- RFC 9728 protected resource metadata (`resource: <origin>/mcp`), RFC 8414
  authorization server metadata, RFC 7591 dynamic client registration;
- `/authorize` with PKCE S256, auto-approved: it redirects straight to the
  registered redirect URI with `code` and `state` (the test reads the `Location`
  header instead of following it, as the user's browser would);
- `/token` with the authorization code grant (verifier, redirect URI and client
  checked; codes single-use) and the refresh token grant (rotating), configurable
  access token lifetime, refresh token revocation and a mode that refuses every
  token.

`tests/integration/assistant-mcp-oauth-contract.test.js` has three tests:

1. **Login, refresh, revocation, logout.** One server `docs` with `auth: "oauth"`
   and `oauth.redirectUrl` on a loopback port the test holds open (as AgentPier's
   own listener holds its port), bound to one agent on the deterministic model.
2. **Orphaning and environment.** The same server on a Gateway of its own: a
   rename or a new URL orphans the login, a one-server logout clears the orphan,
   and the CLI needs only its state. Split from the first test because each sign-in
   step restarts the Gateway in a maintenance window (since 2026.10.10), and the
   single test came close to its budget on macOS runners.
3. **HTTPS redirect URL.** `oauth.redirectUrl` on an HTTPS origin that does not
   resolve locally.

`tests/integration/assistant-mcp-oauth-compiled-contract.test.js` drives AgentPier's
own path instead of the CLI by hand, in team mode as
`server/application/assistant-graph.js` wires it: the server store, the start
compile and `McpChanges`' live patches, `McpOAuthLogins` with the real CLI wrapper
(`supervisorMcpCli`) on the Gateway's private state, and the HTTP routes
(`mcpServerRoutes`, `mcpOAuthCallbackRoutes`) on a loopback listener whose port is
the compiled redirect, as AgentPier's own listener is. One test, see
[the compiled path](#compiled-path) below.

## Running the contract

```sh
set -a; . /tmp/contracts.env; set +a   # see docs/assistant-mcp-qualification.md
node --test --test-concurrency=1 tests/integration/assistant-mcp-oauth-contract.test.js \
  tests/integration/assistant-mcp-oauth-compiled-contract.test.js
```

Both need `AGENTPIER_MCP_CONTRACT_RUNTIME` and `AGENTPIER_ASSISTANT_CONTRACT_DIR` and
skip without them. The `native-contracts` CI job runs them with the other native
contracts and fails on any skip.

On 2026-10-11 it passed on macOS arm64 (Darwin 25.5) against the
`2026.9.8-node26.7.0-darwin-arm64-lock563cf3904093` runtime: 2 tests in about 60
seconds, 0 skips, 0 failures. Each CLI call took 1.0 to 1.9 seconds.

## Configuration

```json
{
  "url": "https://mcp.example.com/mcp",
  "transport": "streamable-http",
  "auth": "oauth",
  "oauth": { "redirectUrl": "<AgentPier origin>/api/mcp-servers/oauth/callback" }
}
```

`mcp.servers.*.auth` and `mcp.servers.*.oauth` reload hot. OpenClaw registers
itself by DCR as a public client for exactly the configured redirect URL:
`{"application_type":"native","client_name":"OpenClaw MCP","redirect_uris":[<redirectUrl>],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"}`.

## Verified facts

### (a) `openclaw mcp login <name>` with the redirect port taken

Exit code `0`, empty stderr, about 1.1 seconds, no hang. Stdout, exactly:

```
Could not start the local OAuth callback (listen EADDRINUSE: address already in use 127.0.0.1:<port>).
Open this URL to connect the Gateway's shared account for "<name>":
<authorization URL>
After approval, run openclaw mcp login <name> --code <code>.
If the callback URL includes iss, pass its exact value with --issuer <iss> when completing login manually.
```

OpenClaw 2026.11.6 added the last line: it checks a provider's `iss` (RFC 9207)
with the code. AgentPier's OAuth callback passes the `iss` it receives as
`--issuer` (`openclaw-mcp-cli.js` `completeLogin`, an http(s) URL without whitespace
or fragment) to 2026.11.6 and later; 2026.11.3, which declares only `--code` and
refuses other options, gets none.

The authorization URL is the line after `Open this URL to connect the Gateway's shared
account for "<name>":` (up to 2026.12.18 `Open this URL to authorize "<name>":`;
AgentPier reads both, `loginPrompt` in `openclaw-mcp-cli.js`). Its
query carries `response_type=code`, `client_id`, `code_challenge`,
`code_challenge_method=S256`, `redirect_uri` (the configured URL), `state` (a UUID,
36 characters) and `resource` (the server URL). AgentPier reads `state` from that
URL (`new URL(line).searchParams.get("state")`).

**The printed URL can be redacted.** OpenClaw passes every console line through its
secret redaction (`redactSensitiveText`, default patterns), which masks values that
merely look like keys: `code_challenge=uH-5fn…uU68` (six characters, an ellipsis,
the last four) or a value ending in `***`. With the pinned runtime, 494 of 100,000
sampled authorization URLs had their random PKCE challenge masked (about one in 200);
no other parameter was affected. A browser that opens such a URL makes the provider
store the masked challenge, so the `--code` exchange fails (see the verifier mismatch
under (b)). `parseLoginOutput` recognizes a redacted URL (anything outside printable
ASCII, `***`, or an S256 challenge that is not 43 base64url characters) and
`startLogin` runs `login` again (three runs at most) before it fails with
`url-missing`. Every new `login` replaces the session with a fresh verifier,
challenge and state. The contract repeats its logins the same way and compares the
URL by its parameters with the request the authorization server received.

If the CLI can bind the redirect host and port (loopback HTTP only), it does not
exit: it prints `Waiting for the browser to return to OpenClaw...` and waits up to
300 seconds for the callback (from the 2026.9.8 source, `MCP_OAUTH_CALLBACK_TIMEOUT_MS`;
not exercised). A `localhost` redirect binds every address `localhost` resolves to,
and any failed bind counts as taken. AgentPier must therefore always configure a
redirect URL its own listener occupies (or an HTTPS one, see (g)).

### (b) `openclaw mcp login <name> --code <code>`

Exit code `0`, stdout `MCP OAuth credentials saved for "<name>".`. The CLI takes
only the code: **it does not check `state`**, so AgentPier's callback must compare
the callback's `state` with the one from the printed URL before passing the code.
A second `--code` after completion exits `1` with
`Reason: Missing MCP OAuth authorization session. Run the login flow again.` on
stderr (the PKCE verifier is consumed).

Without a config reload, the next agent turn offers `<name>__echo` and calls the
server with the new token, **provided no turn tried to start the server while it
lacked credentials within the startup backoff** (see below).

**Startup backoff.** A turn that starts an OAuth server without usable credentials
fails the start (`[bundle-mcp] failed to start server "<name>" ... requires OAuth
authorization. Run openclaw mcp login <name>.`), runs on without the tools, and
backs that server off: other sessions are offered nothing for 30 seconds, doubling
with every further failed start up to 10 minutes. The key includes the workspace,
agent and server config fingerprint. Valid tokens written by `login --code` do not
lift it: a turn right after a completed re-login was offered nothing. Any hot change
under `mcp` resets the backoff (the reload plan's `disposeMcpRuntimes`); after
`patchConfig` with `mcp.sessionIdleTtlMs` the next turn offered the tool. The
Gateway has no RPC to reset it otherwise (`mcp.*` RPCs: only `mcp.authLogin`).
AgentPier must reset the backoff after a successful login, for example by a
deliberate `mcp` patch.

AgentPier does so once after every successful login (`--code`, or a start that only
refreshed) while a Gateway is ready: `McpOAuthLogins.resetBackoff` patches
`mcp.sessionIdleTtlMs` through `patchConfig` under the assistants' admission lock.
Unset and `0` mean the same to OpenClaw (MCP runtimes live until their session
ends), so the patch toggles between them (`nudgedIdleTtl`: unset to `0`, `0` to
unset; an owner's positive value moves by 1 ms). The contract applies exactly this
patch (unset to `0`); a manual probe on 2026-10-11 confirmed that `0` to unset lifts
the backoff as well. The compiled MCP signature does not include the key, so the
toggle never triggers a re-apply (a unit test applies after the nudge and sees no
patch), and a Gateway start drops it. The reset is not free: the reload disposes the
MCP runtimes of every session (stdio servers restart too), once per login.

**Verifier mismatch from a redacted URL (OpenClaw 2026.9.8).** Rarely,
`login --code` exits `1` with `[openclaw] Reason: InvalidGrantError`. The
authorization server refuses the exchange (`code_verifier mismatch`), OpenClaw's SDK repeats it
with the now-used code, and that is refused as well. The cause is the console
redaction under (a): the URL that `login` printed carried a masked `code_challenge`,
the provider stored that, and no verifier matches it. A local reproduction with the
pinned CLI and the mock authorization server showed exactly this sequence (printed
and stored challenge `gP-lEf6m8…Y0zU`). Both InvalidGrantError failures of the live
contract in CI (2026-10-12 and 2026-10-13) printed a masked challenge; the compiled
contract's earlier reports of the same signature (CI job 114686246612) fit the same
cause. Since AgentPier no longer hands out a redacted URL, the owner no longer sees
this failure. The compiled contract still repeats such a login once and reports it
with a test diagnostic.

Accepted exposure: the CLI takes the code only as an argument (no stdin input), so
for the about one second `login --code=<code>` runs, other local users of the
AgentPier host can see the authorization code in the process list. PKCE (the
verifier stays in OpenClaw's private state) and single use limit what such a code is
worth; AgentPier accepts this and never logs the code itself.

### (c) `openclaw mcp status --json`

```json
{
  "path": "<OPENCLAW_CONFIG_PATH>",
  "servers": [
    {
      "name": "docs",
      "configured": true,
      "enabled": true,
      "ok": true,
      "transport": "streamable-http",
      "launch": "http://127.0.0.1:<port>/mcp",
      "requestTimeoutMs": 60000,
      "connectionTimeoutMs": 30000,
      "supportsParallelToolCalls": false,
      "auth": "oauth",
      "authStatus": {
        "hasTokens": false,
        "requiresAuthorization": false,
        "hasClientInformation": false,
        "hasCodeVerifier": false,
        "hasDiscoveryState": false,
        "hasLastAuthorizationUrl": false,
        "state": "unauthenticated"
      }
    }
  ]
}
```

`authStatus` by situation (flags in the order above, `expiresAt` in epoch ms):

| Situation                             | tokens | reqAuth | client | verifier | discovery | lastUrl | `state`                  |
| ------------------------------------- | ------ | ------- | ------ | -------- | --------- | ------- | ------------------------ |
| never logged in, or after logout      | no     | no      | no     | no       | no        | no      | `unauthenticated`        |
| login printed the URL                 | no     | no      | yes    | yes      | yes       | yes     | `pending-authorization`  |
| `--code` completed                    | yes    | no      | yes    | no       | yes       | no      | `authorized` + expiresAt |
| refresh token revoked (invalid_grant) | no     | no      | yes    | no       | yes       | no      | `pending-authorization`  |
| a turn tried it without any login     | no     | no      | no     | –        | –         | –       | `unauthenticated`        |
| a Gateway request after logout        | no     | no      | no     | no       | no        | no      | `unauthenticated`        |
| token still refused after a refresh   | yes    | yes     | yes    | no       | yes       | no      | `requires-authorization` |

A revoked refresh token does **not** yield `requires-authorization`: the MCP SDK
drops the tokens on `invalid_grant`, which leaves `pending-authorization` without
tokens. AgentPier must treat "`pending-authorization` and `hasTokens: false` with no
login in progress" as needing a login, like `requires-authorization`, but only when
OpenClaw holds a client registration (`hasClientInformation`) or AgentPier connected
the server before: up to 2026.12.18 an agent turn that tries a server never logged in
left `pending-authorization` without a client, and that server still reads "Not
connected". Since 2026.12.21 it reads `unauthenticated` (the compiled contract reads the
flags the wrapper keeps; `–` was not recorded).
The contract asserts the top-level keys of `status --json` (`path`, `servers`) and of
each server entry (the fields above), and the full `authStatus` of every state in
the table.
`requires-authorization` arises when the server refuses the token again after one
refresh (or answers 403 `insufficient_scope`). `expiresAt` follows the token's
`expires_in`; it moves forward after each refresh.

### (d) Refresh

- Proactive: a token within 30 seconds of `expiresAt` is refreshed on the next
  request (`refresh_token` grant), unattended; the turn is offered and calls the
  tool.
- Reactive: when the server answers 401 to a token OpenClaw believes valid, it
  refreshes once and retries; the call succeeds.
- Revoked refresh token: the turn still completes (`agent.wait` status `ok`),
  without the server's tools; status as in (c); the start enters the backoff.
- `openclaw mcp login <name>` on a server that still holds a refresh token
  refreshes and prints `MCP OAuth credentials saved for "<name>".` without a URL.

### (e) Logout, rename, URL change

- `openclaw mcp logout <name>`: exit `0`, stdout
  `MCP OAuth credentials cleared for "<name>".`; every flag false (the DCR client is
  dropped too; the row becomes `{ credentialState: "cleared" }`). Since 2026.12.21 the
  state then stays `unauthenticated`, and the contract asserts exactly that, also after
  a turn. Up to 2026.12.18 it was `unauthenticated` only while no Gateway MCP request reaches the server: any such
  request after the logout is answered 401, and OpenClaw records the server's
  `WWW-Authenticate` challenge on the cleared row (`authorizationChallenge` without
  `requiresAuthorization`), which `projectMcpOAuthCredentialsStatus` reports as
  `pending-authorization` with every flag false, as for a server never logged in.
  This happened once on macOS CI (2026-10-12), between the logout and the next
  status read, after the `requires-authorization` step. AgentPier
  needs no change: that state without a client and without an AgentPier login reads
  "not-connected" (or "login-required" for a server connected before).
- Renaming the server (same URL) shows the new name `unauthenticated`; changing the
  URL (here `127.0.0.1` to `localhost`) shows `unauthenticated`; restoring the
  original name and URL shows `authorized` again up to 2026.11.6 (2026.11.13 drops
  the orphan, see [OpenClaw 2026.11.13](#openclaw-20261113)). The row stays in
  `<state>/state/openclaw.sqlite` as an orphan, keyed by name and URL. AgentPier must
  run `logout` under the old name and URL before renaming or changing it.
- `logout` also works when the Gateway's config no longer names the server: with
  `OPENCLAW_CONFIG_PATH` pointing at a private one-server config (`{ mcp: { servers:
{ <name>: <compiled entry> } } }`) and the Gateway's state directory, the login for
  that name and URL is cleared. The contract renames the server away, clears the
  orphan this way, and finds it `unauthenticated` when the name returns.

AgentPier therefore always logs out through such a config, written to a 0700
directory with a 0600 file inside the Gateway's private state directory and removed
afterwards (leftovers of a killed run are swept when the assistant services start).
A logout that fails anyway (runtime unavailable, timeout, CLI error) never blocks the
owner's edit or delete. It is recorded in `oauth_logouts` (name, URL, transport; no
secret beyond the URL the store already holds) and:

- an OAuth server with that same name and URL is not compiled (left out like an
  unbound server, status "login-required" with reason `logout-pending`) until the
  logout went through, so OpenClaw cannot reuse the old tokens;
- the entries drain in the background, outside the admission lock, one at a time,
  retried from one second up to ten minutes; a drain that frees a current server
  applies the store so it compiles again. Entries that match no server never make
  an apply pending;
- one bounded pass runs before a Gateway start compiles; it stops at the first
  timeout or missing runtime, so a broken CLI delays a start by one timeout at most;
- a login of a server with that name and URL clears its entry first and is refused
  while that fails.

### (f) Environment

The CLI needs `HOME`, `OPENCLAW_STATE_DIR` and `OPENCLAW_CONFIG_PATH` of the
Gateway (`runtimeEnvironment(paths, …)`; plus a `PATH`). It needs neither
`OPENCLAW_GATEWAY_TOKEN` nor a running Gateway: `status`, `login` and `logout`
worked the same after `runtime.close()`. With `HOME` alone it reads
`<HOME>/.openclaw/openclaw.json` and lists no servers. The Gateway picks up tokens
written by the CLI on its next request; no restart happened.

The CLI and the Gateway share the state database (`state/openclaw.sqlite`). OpenClaw
2026.9.8 takes the per-server OAuth lease (`core:mcp-oauth/<server>`) in write
transactions with `busyTimeoutMs=0`: while another process writes, `login` and
`logout` exit `1` at once with `[openclaw] Reason: database is locked`
(`failureKind=lock-contention`, `step=begin`), and the Gateway fails an MCP server
start the same way (`State lease operation and cleanup failed | ... database is
locked`). CI saw the CLI case on macOS (2026-10-12); a second process holding short
write transactions failed 2 of 10 sequential logouts. A failed release can leave
the lease held until it expires (60 s): the next call waits up to 30 s and fails
with `state lease ... is held by ...`. The wrapper repeats a call (after 250 ms and
1 s) only when the lease's own transaction could not start: `store unavailable
(sqlite-busy)`, or `database is locked` from `operation=state.lease ... step=begin`.
Before the lease nothing has happened, so a `--code` keeps its code unused. The same
signature can come from the lease's release after a completed `--code`. The dead CLI
then still holds the lease, so the repeat usually ends in `cli-timeout` after about
22 s. Otherwise it ends in `session-missing`. Either way it never exchanges again,
and the saved tokens stay. When `--code` fails, AgentPier reads `mcp status` once.
If OpenClaw reads `authorized` with tokens, the login counts as connected: it is
recorded, the backoff is lifted and the callback reports success. A lock
anywhere else may come after the code exchange. Repeating `--code` with the used
code would make the SDK invalidate the tokens it had just saved, so such a failure
is reported as it is. Each repeat puts `--code=<code>` in the process list once more,
within the exposure accepted in (b).

### (g) HTTPS redirect URL

With `oauth.redirectUrl: "https://agentpier.invalid/api/mcp-servers/oauth/callback"`
`login` exits `0` at once and prints:

```
Could not start the local OAuth callback (OAuth callback redirect must use HTTP on a loopback address).
Open this URL to connect the Gateway's shared account for "<name>":
<authorization URL>
After approval, run openclaw mcp login <name> --code <code>.
If the callback URL includes iss, pass its exact value with --issuer <iss> when completing login manually.
```

The URL carries that `redirect_uri`; the authorization server redirects there, and
`--code` with that code completes (`authorized`).

## OpenClaw 2026.9.9

2026.9.9 changes the OAuth client without changing the CLI output, the
`mcp status --json` shape, the configuration schema or the redaction module:

- `@modelcontextprotocol/sdk` 1.31.0 (GHSA-6qxp-vccf-f47h) binds stored client
  information and tokens to the authorization server (`issuer`). A login saved by
  2026.9.8 has no `issuer`; the first refresh on 2026.9.9 prints
  `[mcp-sdk] stored OAuth tokens have no 'issuer' property…` once to the Gateway
  console and saves stamped tokens.
- Every OAuth request (discovery, registration, token) now refuses to replay a
  request body across a cross-origin redirect (`rejectCrossOriginUnsafeRedirectReplay`).
  An authorization server that answers a token request with a 307/308 to another
  origin now fails the login or refresh (read from the package; no contract covers
  it). Resource requests keep the previous redirect behaviour.
- Without tokens, stored client information whose `redirect_uris` lack the current
  redirect URL is ignored, so a changed redirect URL registers a new client.

`tests/integration/assistant-mcp-oauth-cross-version.test.js` logs in on the previous
runtime, activates the candidate through `RuntimeUpdates` and refreshes the login on
it twice. Since its predecessor pins 2026.10.10 or later, it signs in through
AgentPier's own CLI wrapper in [maintenance windows](#openclaw-20261010-and-later-login-and-logout-offline-only)
and finally signs out on the candidate in a window as well. It passed 2026.9.8 → 2026.9.9 on 2026-10-14 (one SDK warning, no new
registration or authorization) and runs with the cross-version variables, manually
or in the nightly `cross-version` CI job
(see [release qualification](assistant-release-qualification.md)). Both MCP OAuth
contracts passed against 2026.9.9 with the other native contracts.

## OpenClaw 2026.10.3

2026.10.3 hides the `[openclaw] Reason:` line of a failed CLI command unless
`OPENCLAW_DEBUG` is set; without it, stderr carries only a generic "The CLI command
failed." and a `doctor` hint, which leaves nothing to classify. The `Reason:` lines
quoted in this document (`Missing MCP OAuth authorization session`,
`InvalidGrantError`, `database is locked`) therefore reach AgentPier only because
`createMcpCli` (`server/features/assistants/runtimes/openclaw/openclaw-mcp-cli.js`) runs every
`openclaw` command with `OPENCLAW_DEBUG=1`. OpenClaw reads the variable only when it
formats a failure; as a side effect it adds a stack trace to stderr, which
AgentPier ignores. The CLI contract runs its commands the same way and asserts that
a failure without the variable prints no `Reason:` line.

Two failures of `openclaw mcp login` against a real provider, reproduced on
2026.10.3 with a disposable state on 2026-10-18 (hosted ElevenLabs MCP), map to their
own codes:

- `Reason: Protected resource <resource> does not match expected <server URL> (or origin)`:
  the MCP SDK's RFC 9728 check (`selectResourceURL`) requires the metadata's
  `resource` to share the server URL's origin and contain its path. ElevenLabs
  answers `https://api.elevenlabs.io/v1/mcp` with the resource
  `https://api.us.elevenlabs.io/v1/mcp`. OpenClaw sets no `validateResourceURL`, so
  the login fails before any registration. AgentPier maps it to `resource-mismatch`
  and names the resource: its origin and its path, redacted like a reason, never its
  query or fragment.
- `Reason: Incompatible auth server: does not support dynamic client registration`:
  an authorization server without `registration_endpoint`, such as ElevenLabs on its
  `us` host. AgentPier maps it to `no-dynamic-registration`. OpenClaw's
  `mcp.servers.*.oauth` schema is strict (`identity`, `authProfileId`, `scope`,
  `redirectUrl`, `clientMetadataUrl`), so a pre-registered client ID or secret cannot
  be configured. OpenClaw does support Client ID Metadata Documents through
  `oauth.clientMetadataUrl` when the authorization server advertises
  `client_id_metadata_document_supported`: with one set, the disposable run printed a
  valid ElevenLabs authorization URL. That needs a public HTTPS document listing the
  owner's redirect URL, which AgentPier does not provide.

Both MCP OAuth contracts passed against 2026.10.3 on 2026-10-14 with the other
native contracts. `assistant-mcp-oauth-cross-version.test.js` passed 2026.9.9 →
2026.10.3 on the same day, with no SDK missing-issuer warning after the update. The
skip update 2026.9.8 → 2026.10.3 passed on 2026-10-19 with one missing-issuer
warning after the update, as for 2026.9.8 → 2026.9.9.

## OpenClaw 2026.10.7

2026.10.7 moves `@modelcontextprotocol/sdk` from 1.31.0 to 1.32.0. The facts above
still hold: on 2026-10-24 both MCP OAuth contracts passed against 2026.10.7 on macOS
arm64 (OpenClaw CLI 2 of 2, compiled 1 of 1, no skips), so the printed login output,
the `status --json` shape and the `Reason:` lines under `OPENCLAW_DEBUG` are
unchanged. `assistant-mcp-oauth-cross-version.test.js` passed from each
predecessor a release still pins, 2026.10.3, 2026.9.9 and 2026.9.8 → 2026.10.7: the
login made on the previous runtime refreshes twice after the activation, which now
includes OpenClaw's Doctor migration, without a new registration or authorization.
See the
[release qualification](assistant-release-qualification.md#openclaw-2026103--2026107-2026-10-24).

## OpenClaw 2026.10.10 and later: login and logout offline only

Since 2026.10.10 (upstream #168135) `openclaw mcp login` (also with `--code`),
`mcp logout` and `mcp probe` refuse while a Gateway owns the state: exit `1` with
`Cannot admit … This operation requires exclusive offline state ownership. No local
mutation was attempted.` (`src/cli/local-state-owner.ts`, `onForeignOwner:
"refuse"`, unchanged in 2026.11.5-beta.3). `mcp status` is not guarded. The
Gateway's `mcp.authLogin` RPC needs a browser-origin Control UI client, which
AgentPier's backend connection is not, so AgentPier runs each step in a
[maintenance window](assistant-gateway.md#offline-only-commands): the supervisor
stops the Gateway, the CLI runs on its private state, and the Gateway starts again.

The two-step flow keeps working across that restart:

1. **Start.** `mcp login <name>` runs in a window. AgentPier's listener still holds
   the redirect port, so the CLI prints the URL and exits as in (a); the pending
   authorization (verifier, client, state) is stored in `state/openclaw.sqlite` and
   survives the Gateway's restart. The request answers with the URL while the
   Gateway starts again in the background.
2. **Browser.** The owner authorizes at the provider; this needs no Gateway.
3. **Callback.** `mcp login <name> --code=<code>` runs in a second window, then the
   Gateway starts with the new tokens. That start also lifts the failed-start backoff
   of (b), so the post-login nudge is no longer needed (it is skipped while the
   Gateway is not ready yet).

A logout (owner, rename, URL change, delete, AgentPier's own login replacing
OpenClaw's) runs in a window too; a deferred logout retried in the background asks for
the pending restart instead, and the start drains it before it compiles, as before.

The hand-run contract asserts the refusal beside the running Gateway once, then runs
every login and logout in a window (the harness patches the live `mcp` section and
tool lists back after each start, which its non-native start does not compile), and
groups steps into one window where the flow allows. The startup-backoff check after a
re-login only holds without a window. The compiled contract wires `OfflineCommands`
as the application does; each route call waits for the window's start.

Once a release ships the Gateway's `mcp.authLogout` (upstream #188824, on upstream
`main`, not in 2026.11.3 or 2026.11.5-beta.3), the logout can use that RPC
(`operator.admin`) without a window; the login keeps the window.

## OpenClaw 2026.12.26

Requalified on 2027-01-01 (macOS arm64) against the pinned 2026.12.26 runtime with the
plain and the compiled contract. The flow, the `status --json` shape and the
maintenance windows are unchanged. What differs from 2026.12.18:

- **The sign-in prompt is reworded.** The line before the link names "the
  Gateway's shared account" now, see (a). AgentPier finds the link by that line, so every sign-in failed
  on the new runtime until `loginPrompt` (`openclaw-mcp-cli.js`) read both wordings;
  the old one is the rollback target's.
- **`pending-authorization` only for a sign-in that can still complete.** A server a
  turn tried without any login, and a server after a logout, now stay
  `unauthenticated`. AgentPier showed both as "Not connected" before and still does.

## OpenClaw 2026.12.18

Requalified on 2026-12-23 (macOS arm64) against the pinned 2026.12.18 runtime
(`assistant-mcp-oauth-contract.test.js`, 3 of 3). AgentPier's flow, the `status
--json` shape and the maintenance windows work unchanged. What differs from
2026.11.13:

- **A login beside the running Gateway is no longer refused.** Since 2026.12.1
  `openclaw mcp login <name>` and `mcp logout <name>` work while the Gateway runs:
  the Gateway creates the sign-in link, and the provider redirects to the Gateway's
  own route (`http://127.0.0.1:<gateway-port>/oauth/mcp/callback`, or
  `<gateway.publicOrigin>/oauth/mcp/callback`), not to the server's
  `oauth.redirectUrl`. AgentPier keeps its own redirect and listener and therefore
  keeps signing in and out in a maintenance window, where the CLI still runs the
  offline flow with the configured redirect URL. Moving to the Gateway's flow would
  save the restart but needs the owner's browser to reach the Gateway's callback; it
  is not adopted. A link created beside the Gateway registers a client of its own
  and does not disturb a later sign-in in a window (the contract creates one and
  never opens it).
- **Client registration.** The dynamic registration now also sends
  `client_uri: "https://openclaw.ai"` and `logo_uri`, which a provider may show on
  its consent screen.
- **Sign-in from a chat.** While a server has no usable shared login, OpenClaw
  withholds its account tools and lets the owner ask the agent in a direct chat to
  connect; the reply carries a sign-in button for OpenClaw's own clients (Control UI,
  channels). AgentPier's chat does not show that button: the owner signs in under the
  agent's MCP settings as before. Per-requester OAuth (`oauth.identity`) is not
  compiled.
- **Stdio servers.** A session that only discovers a stdio server's tools no longer
  keeps a process of that server; the process starts with the session's first call
  and stays up (`assistant-mcp-contract.test.js`).

## OpenClaw 2026.11.13

Requalified on 2026-12-01 (macOS arm64) against the pinned 2026.11.13 runtime; the
CLI facts above, the `status --json` shape and the maintenance windows are unchanged.
Three behaviours differ from 2026.11.6:

- **Orphaned logins are dropped.** After a rename away and back, or a URL change and
  back, the server reads `unauthenticated` under its old name and URL: OpenClaw no
  longer keeps the orphaned row of (e). AgentPier's logout before a rename or URL
  change and its one-server logout of an orphan still succeed (there is nothing left
  to clear), so no product change was needed; the contract pins the new outcome.
- **Known catalogs.** A server without a usable login (refresh token revoked, a token
  the server keeps refusing, or after logout) may still list its tools in a new
  turn, from the server's known catalog (openclaw#202902, "Stop known MCP catalogs
  from delaying new chats"). A call then reaches no server and the agent gets an
  error; 2026.11.6 offered no tool. The contract now calls the tool in those states
  and checks that it never answers.
- **Revoked refresh token.** The Gateway still logs the refusal ("MCP OAuth refresh
  failed (400): invalid_grant …"), but a later call logs `bundle-mcp server "docs" is
not connected` after it, so the contract looks for the refusal anywhere in the log.

## Compiled path

The compiled contract runs one server `docs` (logged in) and one server `spare`
(never logged in), both `auth: "oauth"`, created through `POST /api/mcp-servers` and
bound to one agent. It verifies, against the pinned Gateway and the mock
authorization server:

- **Compile.** The start compiles both with
  `oauth: { redirectUrl: "http://127.0.0.1:<listener port>/api/mcp-servers/oauth/callback" }`,
  `auth: "oauth"` and no headers; the list reads "not-connected".
- **Backoff and nudge.** A turn before any login runs (`agent.wait` `ok`), is
  offered no MCP tool and backs the servers off; OpenClaw then reports
  `unauthenticated` (up to 2026.12.18 `pending-authorization` without a client), which
  reads "not-connected".
- **Login.** `POST /api/mcp-servers/<id>/oauth/login` (origin `http://127.0.0.1:<port>`)
  answers `authorize` with a URL for the compiled redirect; the list reads
  "login-pending". The mock authorization server auto-approves; the callback route
  with `code` and `state` answers `303` to `/accounts?oauth=connected&server=<id>` (the client opens it as **Connections › MCP servers**),
  and replaying it answers `400 state-invalid`. The list reads "connected" with
  `oauthExpiresAt`, OpenClaw `authorized`, and the post-login nudge set
  `mcp.sessionIdleTtlMs` to `0` (since 2026.10.10 the login's window restarted the
  Gateway instead, which lifts the backoff too). The next turn, inside the backoff window of the
  failed one, is offered `docs__echo` and calls it.
- **Refresh.** The first token is stale at once (31 s lifetime against the 30 s
  skew); the turn after the login refreshes it unattended. After a server-side
  expiry the call refreshes once and succeeds.
- **Unauthenticated server.** `spare` is bound throughout and never offered; no
  turn fails because of it and it never reaches its token endpoint.
- **Logout.** `POST .../oauth/logout` answers `204`; OpenClaw holds no login
  (`unauthenticated`, see (e)), the list reads "not-connected", and the next
  turn has no tools.
- **Rename.** After a second login, `PUT` renames `docs` to `renamed`: the logout
  under the old name runs first, `renamed` holds no login, and renaming back finds
  none for `docs` either (OpenClaw alone keeps the orphan, see (e)). Before
  2026.10.10 no Gateway restart happened up to here; since then each login step and
  logout had its window.
- **Deferred logout drained at the start.** After a third login the Gateway stops
  and the wrapper's logouts fail as a timed-out CLI would. A rename answers with
  `oauthWarning.code: "oauth-logout-deferred"`; after renaming back, `docs` (same
  name and URL as the deferred entry) reads "login-required" with reason
  `logout-pending`. The next start drains the entry with the real CLI before it
  compiles: no deferred logout remains, `docs` is compiled again and
  `unauthenticated`, and a fourth login offers the tool again.

On 2026-10-11 it passed on macOS arm64 against the same runtime in about 65
seconds.

## AgentPier's own flow: addresses (2026-11-10)

Logins AgentPier holds itself (`mcp-oauth-agentpier.js`, see
[MCP](mcp.md#oauth-logins-held-by-agentpier)) run the MCP SDK's `auth()` with the
checked fetch of `oauth-fetch.js`. Verified by `tests/unit/mcp-oauth-fetch.test.js`
with an injected DNS table, and by the suites above against the mock authorization
server on `127.0.0.1`:

- The mock server and its authorization server share one loopback origin, so every
  earlier case (login, renewal, rotation, revocation, the proxy contracts) passes
  unchanged through the checked fetch and its pinned connection.
- A server on a public address whose metadata names an authorization server or a
  registration endpoint on a private or loopback address: the login fails
  (`oauth-failed`, cause `OAuthAddressRefused`) and no request reaches that address.
- The same on a renewal: a private authorization server fails the renewal and keeps
  the login (`REFRESH_FAILED`); a private token endpoint is not asked and, like any
  token endpoint that does not answer, leaves **Login required**.
- A server on a private address may name private addresses, not loopback or
  link-local ones; a host name resolving to loopback counts as private; a server
  entered as `localhost` or a loopback address may name any routable address.
- The request connects to the checked address even when only the injected lookup
  knows the name; a redirect is returned unfollowed (the SDK follows within one
  origin and asks again), a 1 MB answer limit and a compressed answer are handled.

Not exercised: a real authorization server on a second public origin, and DNS answers
that change between two requests (each request resolves and pins anew by design).

## The proxy: redirects of the server (2026-11-11)

The MCP proxy sends every request through `upstream-request.js`, which uses the
address rule and the pinned connection of `oauth-fetch.js`. Verified by
`tests/unit/mcp-proxy-redirects.test.js` against HTTP servers on `127.0.0.1` with an
injected DNS table, and by the proxy cases above (Streamable HTTP and SSE through the
MCP SDK's client), which now run over the pinned connection:

- A `307` on the server's own origin is followed with method, body, access token and
  `Mcp-Session-Id`; the request reaches a host name only the injected lookup knows.
- A `308` to another origin the rule allows (a server entered with a loopback address,
  another port) is followed with method, body and protocol headers and without
  `Authorization`, `Cookie` and `Mcp-Session-Id`; a `401` from there is passed on and
  does not renew the token.
- A redirect of a named server to a loopback or link-local address, to plain HTTP on a
  public address or to another scheme is answered with `502`
  `upstream_redirect_refused`; nothing is sent to the target, no `Location` reaches the
  runtime and the refusal is logged once.
- A redirect loop ends after 5 followed redirects; `301`, `302` and `303` after a
  `POST` continue as a `GET` without body.
- An event stream behind a redirect arrives event by event while the server holds it
  open; an answer the server compressed unasked is decoded; a `401` of the server
  itself renews the token once and replays the request.

Not exercised: a redirect between two real public origins over HTTPS, and the two
runtimes' own clients against a redirecting server (the contract tests use a server
that does not redirect).
