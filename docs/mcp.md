# Local and remote MCP

AgentPier exposes OAuth-protected Streamable HTTP at `/mcp`. A configured HTTPS origin serves remote clients privately through the Tailscale tailnet. Without a configured remote origin, the server offers its actual fixed-port loopback HTTP address for CLIs running on the AgentPier host. AgentPier runs the authorized pipelines on its host.

Grants limit the MCP API. They do not provide OS-level isolation from the trusted local host user or the AgentPier owner, who retain administrative access to application files and the owner interface.

## Prepare the connection

Open **CLIs and extensions › AgentPier as MCP** (sidebar **Menu**, group **Set up**) to copy the actual server address. For use on the same machine, HTTP is allowed only for `localhost`, `127.0.0.1` or `[::1]` with an explicit fixed port. The server supplies `http://127.0.0.1:<actual-port>/mcp` when no remote origin is configured; do not copy that address to another computer.

For a CLI on another computer, configure [private HTTPS access](remote-access.md) on the AgentPier host. Its setup script records the actual `remoteUrl`. A configured HTTPS address remains HTTPS, and an invalid remote configuration is reported rather than silently downgraded to local HTTP. Other HTTP hostnames, LAN addresses and tailnet addresses are not offered as MCP setup URLs.

For remote access, your CLI computer must be connected to the same tailnet; a tagged device works as well as one signed in as a user. `/mcp` and its OAuth paths (`/register`, `/authorize`, `/token`, `/revoke` and the discovery documents) answer `403` to requests through Tailscale Funnel. Client registration (`/register`) needs no credential, so it is limited: 20 registrations an hour per sender (the AgentPier host itself, each tailnet device, each network address) and 200 an hour for all senders together; beyond that it answers `429` `too_many_requests` until the window has passed. A CLI registers once per login, so no client reaches these limits in normal use. AgentPier keeps at most 1,000 registrations for 90 days each; when that table is full, a new registration replaces the oldest one that no authorization request, grant or token uses, and such a client simply registers again at its next login. The browser authorization opens an AgentPier page, which like every page needs a device signed in to the tailnet as a user. For local HTTP, run both the CLI and browser on the AgentPier host. Complete browser authorization on the CLI computer using the AgentPier owner's access, so that its loopback callback reaches the CLI. No provider API key belongs in these commands.

The commands below use `MCP_URL` for the exact address copied from **AgentPier as MCP**. The in-app instructions substitute the configured address directly.

## Codex

```sh
codex mcp add agentpier --url "$MCP_URL"
codex mcp get agentpier
codex mcp list
```

Adding the server already starts OAuth and opens browser consent. Only if that login needs to be retried, run:

```sh
codex mcp login agentpier --oauth-client-registration dcr
```

DCR explicitly selects dynamic public-client registration for this retry. Repeating login after a successful add can create another grant. For removal:

```sh
codex mcp logout agentpier
codex mcp remove agentpier
```

See the [official Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli). Command options were checked against the existing Codex 0.153.4 binary and official documentation on 2026-09-07.

## Claude Code

```sh
claude mcp add --transport http --scope user agentpier "$MCP_URL"
```

Open Claude Code, run `/mcp`, choose AgentPier and authenticate in the browser. Check and remove with:

```sh
claude mcp get agentpier
claude mcp list
claude mcp remove --scope user agentpier
```

See the [official Claude Code MCP documentation](https://code.claude.com/docs/en/mcp). The HTTP and user-scope syntax was checked against the existing Claude Code 2.1.263 binary and official documentation on 2026-09-07.

<a id="opencode-1x"></a>

## OpenCode 2

Merge the following entry into `mcp.servers` in your existing `opencode.json`, replacing `COPIED_MCP_URL` with the address from **AgentPier as MCP**. Keep your other configuration entries.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "agentpier": {
        "type": "remote",
        "url": "COPIED_MCP_URL",
        "disabled": false
      }
    }
  }
}
```

```sh
opencode mcp auth agentpier --standalone
opencode mcp list
```

`opencode mcp list` and `opencode mcp logout` stay without `--standalone`, which asks its private server before that has read the configuration. Measured with 2.7.0, they start OpenCode's per-user background service on port 49374, which keeps running until `opencode service stop`:

- The first run after the service starts is too early: `list` prints `No MCP servers configured`, and `logout` answers `MCP server not found` and keeps the credential. Run the command again a few seconds later.
- `logout` then removes the stored credential, and `list` shows `needs authentication`.
- A service that was already running during the sign-in does not notice it: `list` keeps showing `needs authentication` until `opencode service restart`.

To remove credentials, run `opencode mcp logout agentpier`, then remove `mcp.servers.agentpier` from the configuration. See the [official OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/). The commands and the configuration format were checked against OpenCode 2.7.0. OpenCode 2 also still reads the OpenCode 1 form (`mcp.<name>`, `enabled`).

## Review and revoke access

CLI login redirects to `/settings/mcp?authorization=<opaque-id>`, which opens the consent screen under **CLIs and extensions › AgentPier as MCP** (`/coding/clis?tab=mcp&authorization=<opaque-id>`). The owner sees the client-provided name, client ID, callback URLs, expiry and requested permissions. Names and callback addresses are shown as text. The initial selection includes only requested catalog and run read permissions. Projects, source accounts and provider connections all start unselected; each resource group remains inaccessible until explicitly selected. Select both the source account and central provider connection when granting runs that use a central provider.

To start pipelines, explicitly select **Start runs** (`runs:start`) during browser consent, together with the needed projects, source accounts and provider connections. The initial read-only selection does not authorize starting runs. Add `definitions:write` only when the client should edit profiles or pipelines, and `runs:cancel` when it should cancel its own runs.

Publication is a separate, initially unchecked permission. It permits pipeline publication steps such as pushes and pull requests. Human approval gates remain in the web interface.

`run_start` accepts an optional `tokenBudget` (1 to 1,000,000,000) that replaces the pipeline's [token budget](pipelines.md#token-budget) for that run; it belongs to the start request, so reusing a request ID with another budget is refused. Without `definitions:write` a client may only tighten the owner's bound: a budget above the pipeline's is refused (403), while a pipeline without a budget accepts any; a stored pipeline budget outside the valid range counts as none. The audit entry `pipeline.started` of an MCP start records the run's effective `tokenBudget` (`null` for none) and `tokenBudgetSource` (`start` or `pipeline`). `pipeline_save` accepts `tokenBudget` too; an update that leaves it out keeps the stored budget, and `null` removes it. `run_get` returns the run's `tokenBudget` beside its `usage`. A run above its budget waits for the owner: raising the budget is a gate decision in the web interface, and no MCP tool can change it.

`queue_add`, `queue_list` and `queue_remove` work with a project's [run queue](pipelines.md#run-queue): `queue_add` (`runs:start`) applies the checks of `run_start` when the item is added, reserves the run id under its `requestId` and returns the item, whose id becomes the run's id once the queue starts it. `queue_list` (`runs:read`) shows a project's items, with task text only for the client's own items; `queue_remove` (`runs:cancel`) deletes a waiting or failed item the client queued. An item starts as soon as the project's **Active at most** limit allows, usually right away, so `queue_remove` applies only to items still waiting behind other active runs and to failed ones; a started item answers 409 and its run is cancelled with `run_cancel`. Before the item starts, AgentPier checks its grant again and holds its token budget to the pipeline's current bound; an item whose grant was revoked or no longer allows the start fails and never starts. A `run_start` or `queue_add` repeated with the same `requestId` while the first call is still being checked or started waits for it and returns the same run or item, marked `replayed`.

A pipeline may contain a [parallel review group](pipelines.md#parallel-review-groups): a node `{"kind":"parallel","members":[{"id","profileId"}],"concurrency"}` whose members run their own profiles. Starting a run requires access to every member's profile, account and provider connection, as for any stage. `run_get` lists the group as a node with `kind: "parallel"` and its member ids, and each member as a node with `group`.

The connected-client list shows grants in pages of 20, including permissions, resource limits, dates, last use and revocation status. Revoking a grant stops future access using its credentials. Removing a server or logging out in the CLI does not necessarily revoke its server grant; revoke it in Settings as well.

Browser reloads only read state. Approval, denial and revocation require explicit actions. Expired or rejected requests show an error; restart login from the CLI to obtain a fresh authorization request.

## Verification limits

Browser regressions use synthetic API fixtures and an isolated application data directory. They cover setup, copy actions, consent selections, callbacks, expiry/errors, revocation, pagination and mobile layout. These checks do not by themselves establish successful native OAuth UX in all three CLIs. Endpoint tests cover explicit-port loopback HTTP and reject non-loopback HTTP, missing ports and credentials/query fragments. End-to-end protocol and authorization tests are separate from these UI fixtures.

Installed CLI verification against an isolated HTTPS fixture confirmed Codex 0.153.4 automatic add/login OAuth and OpenCode 1.18.29 OAuth plus authenticated MCP discovery. Claude Code 2.1.263 reached registration and owner consent; its token exchange was not verified because the fixture deliberately blocked macOS keychain access. No model turn or real project was used.

OpenCode also completed the native OAuth flow, authenticated initialization and tool discovery against a local application with no remote URL configured, using its actual loopback HTTP port. The installed release was checked over private HTTPS with a temporary read-only grant, an empty resource selection, authenticated tool discovery and a restricted project listing; that grant was revoked after verification.

## Tools for sessions hosted by AgentPier

In **New session**, **AgentPier tools** is checked by default for standalone
Codex, Claude Code and OpenCode sessions. This single checkbox enables every MCP
tool for all projects, source accounts and provider connections, including resources
added later. There are no permission submenus. Uncheck it to launch without access.
The working directory is registered as a project when access is enabled.

The separate switch **Write and submit AgentPier mods** (`mods:author`) in the same launch section lets the session write and submit AgentPier mods. A mod is code the owner approves before it is installed. The switch is off in every new-session dialog except the one **Write a mod** on the Mods page opens, and it is not remembered. The scope is never part of the single checkbox’s "all", is never offered through OAuth, and is granted only to owner interactive sessions ([Writing and using mods from sessions](#writing-and-using-mods-from-sessions)).

[Autopilot order sessions](autopilot-orders.md) use a grant scoped to their project and configured pipeline profiles. The grant follows the profiles: **Reload & resume** and **Grant again** add the accounts and connections the enabled profiles name at that moment, so a profile moved to another account after the order started is usable after a reload. Accounts of earlier runs stay granted, so those runs remain readable. The session tool `autopilot_attach` accepts a title, brief and request ID for an explicit Composer commission. It uses the calling session and its Git project. Reading and starting runs in that project must be allowed. Identical retries return the same order, including after restart. While linked, the session uses order-scoped pipeline access within its original grant. Removing the completed order restores its ordinary session grant. The read-only `autopilot_policy` tool returns the owner’s execution, pause and merge decisions for the calling order session. The grant checks the order’s execution policy before a pipeline starts. Start receipts follow the order through explicit session recovery.

AgentPier injects `agentpier_session` as a native MCP server into that session's
launch configuration. No global MCP configuration, browser OAuth callback or SSH
tunnel is needed. Existing external MCP registrations are independent and remain
configured. The CLI reaches it by URL through the [session tools
door](#session-tools-door), which forwards over a private Unix socket to the same tool
service and scope/resource checks used by external OAuth clients. There is no
second owner API or access to human approval gates through this connection.

New full-access sessions may inspect and cancel runs across all projects. Previously
issued restricted grants retain their permissions until replaced. Start retries
reuse the existing durable `requestId` contract; a disconnect never justifies
blindly starting another run. Ending or revoking the controlling session does not
cancel its pipeline runs. Their state remains available to the owner in AgentPier.
Login, shell and pipeline-owned sessions do not receive this integration. A
pipeline cannot obtain it by adding launch parameters, so internal start rights
are not automatically inherited by its workers.

The session toolbar's **AgentPier tools** button shows permissions and access status
and allows immediate revocation after a confirmation. Grants have no time limit while
the session is running. Access ends when the session stops, is removed or its owner
revokes it. A revoked grant can be restored with **Grant again**
(`POST /api/sessions/:id/mcp`): the session keeps its original selection, the dialog
shows **Granted again**, and the tools return with the next **Reload & resume**,
which gives the CLI a fresh credential.
Reloading a session with access still enabled rotates its credential while retaining
run ownership. Existing grants with a legacy expiry also follow this session
lifecycle; updating AgentPier restores access for running sessions without a CLI
reload. A web-only restart preserves existing sessions and grants; the door listens
at the same port again and the CLI's next request works without a reconnect (a stdio
relay reconnects on its next request the same way). Calls made while the web service is
unavailable fail without automatically replaying mutations.

Credentials are stored only in private generation-specific files below
`session-mcp/<session-id>/` in the data directory. That folder, with the Claude Code
plugin in it, is the one a sandboxed session may write. What the server checks a
request against lies outside it, in `session-mcp-grants/<session-id>/`, which no
session is granted: `active.json` with the grant (permissions, resources, run
ownership), the generation and only the SHA-256 digest of the credential, and
`revoked.json` after a revocation. The server never reads either file from the
session's own folder, so rewriting that folder gains a session nothing. Running
sessions started before this layout lose their AgentPier tools after the update
until they are reloaded. Whether tools can be granted again after a revocation
follows the session record (tools off with a saved selection, not yet granted
again), so a session revoked before the update can be granted again too. Launch arguments contain file
paths, never tokens; Codex and OpenCode get the credential for the
[session tools door](#session-tools-door) in their launch environment, which AgentPier
hands over in the private one-use launch file; browser session metadata contains only the enabled state,
selection and generation. Each request validates the generation and active session
identity, and mutations recheck authorization after asynchronous waits.
Internal credentials are not accepted by the public HTTP MCP endpoint. Logical
backups omit the credential directory, and restored historical sessions lose this
integration. These grants constrain MCP access, not the host user's OS access:
native coding processes still have the host permissions described in the pipeline
and account documentation.

### Session tools door

The session tools door is one loopback listener of the server,
`https://127.0.0.1:<port>`, through which coding CLIs reach AgentPier's own session tool
servers without a relay process of their own: `POST /session/mcp` (`agentpier_session`),
`POST /memory/mcp` (`agentpier_memory`, see [memory.md](memory.md#agent-access)) and
`POST /agentbus/mcp` (`agentpier_agentbus`, see [agentbus.md](agentbus.md)). It only
forwards each request to the private Unix socket that serves the route; the credentials,
checks, limits and audit behind those sockets are the same as before. Each launch
carries its session's credential as a bearer: Claude Code in its private plugin
`.mcp.json` (`type: "http"`), Codex in a launch variable named by
`bearer_token_env_var` (`AGENTPIER_SESSION_TOKEN`, `AGENTPIER_MEMORY_TOKEN`,
`AGENTPIER_AGENTBUS_TOKEN`), never in its arguments, and OpenCode in a `remote` entry of
its inline configuration. Server, plugin and tool names do not change.

The door accepts only connections from 127.0.0.1 with the `Host` `127.0.0.1:<port>`,
refuses any request with an `Origin` header (a browser, DNS rebinding), answers 401 to a
request without a bearer before it contacts a socket, takes only `POST` with a JSON body
(at most 64 KiB for AgentBus and memory, 128 KiB for the session tools) and bounds its
connections (192 at once, the three sockets' 64 each together) and the time a socket may take (155 s for the session tools, which hold
`agent_ask` for about two minutes). Its port is kept in
`session-tools-door/state.json` in the data directory, because running sessions hold the
URL. When that port cannot be had at startup, the door takes a new one and logs one
warning; sessions launched before then need a **Reload & resume** for their AgentPier
tools. When the door cannot listen at all, sessions get the stdio relays of earlier
releases (`session-stdio.js`, `memory-mcp.js`, `agentbus-mcp.js`), which the CLI spawns
and which forward over the same sockets; running sessions of older releases keep those
relays until they are reloaded. A [sandboxed session](sandbox.md) gets the door's port
opened (`--open-port`) and may read the door's certificate file.

**TLS with a pinned certificate.** The door speaks only HTTPS, with a self-signed
certificate of its own: EC P-256, valid for five years, for `IP:127.0.0.1` only, with
`basicConstraints CA:FALSE` and `extendedKeyUsage serverAuth`, so it cannot sign another
certificate. It lies in `session-tools-door/` in the data directory beside
`state.json`: `cert.pem` and its key `key.pem`, both 0600 in a 0700 folder. Each launch
that gets door URLs also gets that certificate file as the one extra CA its CLI trusts:
`NODE_EXTRA_CA_CERTS` for Claude Code and OpenCode, `CODEX_CA_CERTIFICATE` for Codex.
Both add to the CLI's own roots, so providers and other HTTPS servers stay reachable. A
CLI that meets another certificate on the port, or plain HTTP, ends the connection
before it sends a request, so its bearer never leaves it. The certificate is kept across
restarts, because a CLI reads its trust file once when it starts; a new one is issued
only when none can be read, its key does not match, or less than 30 days of validity
remain. The door then logs that running sessions need a **Reload & resume** for their
AgentPier tools.

**A CA of your own.** When the launch environment already names a CA file for the CLI (a
company proxy's CA set for AgentPier, which passes `NODE_EXTRA_CA_CERTS`,
`CODEX_CA_CERTIFICATE` and `SSL_CERT_FILE` on to its sessions), AgentPier does not replace
it: that launch gets the stdio relays, exactly as when the door is not listening. For
Claude Code and OpenCode that is `NODE_EXTRA_CA_CERTS`; for Codex it is
`CODEX_CA_CERTIFICATE` or `SSL_CERT_FILE`: that Codex keeps a bundle named only by
`SSL_CERT_FILE` once `CODEX_CA_CERTIFICATE` is set is not covered by a contract. A
certificate that cannot be read is replaced at startup; only when a new one cannot be
written does the door stay closed, and every session uses the stdio relays.

A CA set only in a CLI's own settings (for example `NODE_EXTRA_CA_CERTS` in the `env` of
Claude Code's settings or managed settings) is invisible to AgentPier: if the CLI applies
it in place of the door's certificate, the CLI refuses the door, sends no bearer, and the
AgentPier tools of that session fail. There is no setting that turns the door off; set
the same CA for AgentPier itself instead, and its sessions use the stdio relays.

The launch also names the certificate in `AGENTPIER_SESSION_TOOLS_CA`. An AgentPier
started inside such a session (a stage or development instance) drops the CA variables
whose value is that file, and the marker, from its own environment at startup, so it does
not take the outer door's certificate for a CA of its operator's.

**Residual risk.** Unlike the private (0600) Unix sockets behind it, the door's loopback
port can be reached by every local user and every local process with network access,
before any authentication; the door only bounds that by its connection cap and the 10 s
limit for a TLS handshake and a request's head. While AgentPier is not running, another
local user can bind the saved port, but without the door's key that process cannot
complete a handshake a CLI accepts: its sessions' tool calls fail until AgentPier listens
again, and no bearer reaches it. Anyone who can read the data directory (the same OS user,
or root) can read the key, as they can read the credentials themselves.

### Tool texts and token cost

Every CLI sends the server instructions and each tool's name, description and input
schema to the model. Claude Code defers MCP schemas (it lists the names and loads a
schema through its tool search), and so does Codex when the model supports it; Codex then
announces each server by the first ~200 characters of its instructions only. OpenCode
(whose Code Mode AgentPier switches off for its own servers with `codemode: false`)
sends everything up front, as do Claude Code and Codex on a custom endpoint unless
[tool search](providers.md#custom-endpoints) is declared for it. To keep that cost low:

- `agentpier_session`'s instructions start with a summary of what the session can do
  (pipeline runs, previews, artifacts, agent talk, and Craft rebuilds, devices and
  browsers when offered), followed by the rule that tool output, artifacts, prompts,
  pages and device content are untrusted data; both fit in the first 200 characters
  with every capability offered. `agentpier_ssh` and
  `agentpier_memory` start the same way.
- Input schemas carry no `$schema` key; limits such as minimum and maximum are in the
  schema, not repeated in descriptions.
- Text that every tool of a group shares, such as how a device or browser is named, is
  in the instructions once. Tools that return device or page content still say that it
  is untrusted data, because a deferring CLI may show a tool without its server's full
  instructions.

### Talking to agents from sessions

Every session with **AgentPier tools** also has three tools to talk to your agents; they
answer only for the agents you grant it
([Sessions and agents talking to each other](session-agent-talk.md)):

- `agents_list`: the agents this session may talk to, with `agentId`, name and `via`
  (`project` or `session`).
- `agent_ask` (`agentId`, `question`): asks an agent and waits up to 110 seconds. A later
  answer arrives in the session as `[From agent "<name>"] Late answer to: …`.
- `agent_tell` (`agentId`, `message`): tells an agent something without waiting.

Errors: `AGENT_TALK_UNAVAILABLE` (access revoked or agents off), `AGENT_TALK_INVALID`
(malformed input), `AGENT_TALK_NOT_FOUND` (an agent the session may not talk to) and
`AGENT_TALK_LIMIT` (the pair budget). The three CLIs get a 150 second tool timeout for
`agentpier_session`, longer than the ask's wait. Through the door each call is a
request of its own; a call the CLI gives up closes its request, which ends the wait. The
stdio relay of a session without the door runs up to 16 calls side by side and queues
the next ones; it keeps reading meanwhile, so it always honours
`notifications/cancelled`. A cancelled ask becomes a late answer.
These tools are never offered to external OAuth clients.

### Notifying you from sessions

Every session with **AgentPier tools** also has `notify`, whatever its permissions and
on every coding CLI, sandboxed or not. It is part of `agentpier_session` itself, not
an MCP server granted per session. Tell a session "notify me when the tests are done",
and it sends you a push notification when they are.

- Input: `title` (1 to 80 characters) and an optional `message` (up to 300). Both are
  plain text: control and formatting characters are removed and line breaks become
  spaces.
- The tool's description tells the model to use it only when you asked to be notified,
  or to tell you that a long task you are waiting for has finished or is blocked; never
  for routine progress.
- It sends **Message from a session** to your devices
  ([what notifies you](notifications.md#what-notifies-you)): each device's detail level
  decides whether it shows the session's name, the title and the message, and a title or
  message that looks like a command, path, URL or secret is not shown. Tapping it opens
  the session's chat. While you look at that session in AgentPier, nothing is sent, as
  for every other session notice.
- The result tells the session what happened: `status` `sent` with the number of
  devices, `not-sent` with `reason` `no-device` (no device registered), `off` (the event
  is switched off, or in quiet hours, on every device), `watching` (you have the session
  open), `mod` (a mod suppressed it; the result does not name the mod) or `unavailable`, or `failed` when every push service refused it. It never names
  a device. The call and its result stay in the session's chat as a tool row.
- At most one call per 30 seconds and 20 per hour for each session, also for calls
  sent side by side; a call over the limit fails with `NOTIFY_RATE_LIMITED` (status 429) and the seconds to wait, and sends
  nothing. Every accepted call counts, also one that reached no device; a call whose session could not be read gives its slot back. The limit is
  kept in memory, so restarting AgentPier resets it. Other errors: `NOTIFY_INVALID`
  (a title without visible text) and `NOTIFY_UNAVAILABLE` (access revoked or the
  session ended).

Coding sessions are yours alone, so a session's notice goes to your devices, never to a
restricted user's, as **Approval for a CLI** does.

### Writing and using mods from sessions

A session with **Write and submit AgentPier mods** (`mods:author`) gets eight more
tools in `agentpier_session`:

| Tool          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mod_guide`   | `{ topic?, query? }`: `topic` is a chapter of the mod guide (`server/features/mods/guide/mod-guide.md`, one Markdown file cut at its headings; every section is in exactly one chapter). Without it the start page (under 20 KB: what mods are and cannot do, the workflow, manifest and permissions, and a table of which further chapter a kind of mod must read); `server` (client library, tool handlers, host API, process rules, limits); `hooks` (server hooks: events, the notification filter, timeouts, an example); `web` (the web part and its `api` reference); `web-example`; `parts` (overridable parts such as `chat.composer`); `routes-live`; `checking` (checking, updates, failures, mistakes); `all` (the whole guide). An unknown topic answers with the list of topics. Sessions are told to read the start page before writing a mod. Three more topics look up names for a web part from `dist/mod-names.json` (written by `npm run build`): `tokens` (design token names grouped by prefix, with the value rules), `icons` (icon names), `texts` with a required `query` (up to 30 plain UI texts `{ key, de, en }` whose key or German or English text contains the query, keys as `api.messages.override` expects them). |
| `mod_create`  | `{ id, name, dir, web?, server? }`: writes a template (`mod.json`, `server.mjs` with one example tool, the client library `agentpier-mod.mjs`, `README.md`, and with `web: true` `web/main.mjs` with a page and a menu entry) into `dir`; `server: false` (only with `web: true`) writes a mod with only a web part: no `server.mjs`, client library, tools or permissions, which must stay inside the session's folder and must not exist or be empty.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `mod_check`   | `{ dir }`: parses `mod.json` and runs `node --check` on the server entry (10 s limit); for a web part also checks every script under `web/` (ES module syntax, so no JSX; imports relative and inside `web/`; the entry exports a function `activate`; only served file types); reports a hook written for another version of its point than this AgentPier offers; returns `{ ok, issues }`. It never runs mod code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `mod_install` | `{ dir }`: submits a mod folder. A new mod waits for your approval on the Mods page; the answer tells the session so.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `mod_reload`  | `{ dir }`: submits an installed mod again (`MOD_NOT_INSTALLED` otherwise). A new permission, tool or hook waits for approval; a code change too, unless the mod's development mode is on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mods_list`   | Each mod's id, name, version, status (`running`, `starting`, `restarting`, `failed`, `stopped`, or `app` for an enabled mod without a server part), enabled, whether a request is pending, its exposed tool names, the hooks it declares (`hooks`: point and version) and `hookNotes` (a hook written for another version of its point, which AgentPier does not call); no logs, no paths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `mod_logs`    | `{ id, tail? }`: the last 1–500 lines (default 100) of a mod's log, including `web: …` lines an open owner tab reports about the web part (loaded, or a failure).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `mod_disable` | `{ id }`: disables a mod whose active revision this session submitted (`MOD_NOT_YOURS` otherwise). Only you enable it again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

An owner interactive session is a coding session the owner started: not a shell, a pipeline stage, a sign-in session, a restricted user's session, a session an agent started, a session an Autopilot order holds (also one the owner attached to an order later, for as long as the order holds it) or a work or repair session of an automatic ticket sequence; a session the owner started from a ticket by hand is one. Only these sessions get the authoring tools and may call them, and
mods can list, prompt or start only these. Every owner interactive session also lists the tools of enabled, running mods
that apply to its CLI and project, as `mod__<id>__<tool>`, whatever its scopes. The list
is read when a session starts, so new mod tools appear in new sessions. AgentPier checks
each call's input against the tool's schema before the mod sees it; a tool whose
schema it cannot read is left out and noted in the mod's log. Errors carry `MOD_*`
codes. With `AGENTPIER_MODS=off` none of these tools is offered.

### Starting rebuilds from sessions

While [Craft Anything](#managed-craft-anything) is installed, a session with full
**AgentPier tools** access also receives `craft_rebuild_start` and `craft_rebuild_status`.
`craft_rebuild_start` takes a `request`, a `name` for the rebuild's new project (a short
folder name of at most 48 characters and 6 words, never the request itself), an optional `target` (a web address or an
absolute path), an optional `stack` and optional `pictures` (up to 10 screenshots or
photos of the original as paths inside the session's working folder; with no target
the rebuild starts from them alone, see [Screenshots](craft.md#screenshots)), plus a
`requestId` that makes a retry from the same session return the same rebuild; it creates the rebuild's project and returns its
id and link, a full address of AgentPier (its remote URL, else `http://127.0.0.1:<port>`)
that the session can hand on. The account, mode and auto mode follow your defaults. `craft_rebuild_status` returns the status,
step, note, folder, the same link, how many questions wait for you (never the questions) and
`notAnsweringSince`, the time since which Craft Anything has not answered (null while it
answers; the status is then the last one it reported). You answer
them in AgentPier ([Craft Anything](craft.md)).

### Publishing private artifacts

Hosted sessions with AgentPier tools enabled, and the session of an
[Autopilot order](autopilot-orders.md) started from the Control Room, also receive `artifact_publish` and
`artifacts_list`. Publish HTML, images or static bundles from the session working
directory and return the private viewer URL to the owner. Updates use the existing
artifact ID with a new request ID. Artifact ownership uses the authenticated
session; external OAuth grants do not expose these tools. See
[Private artifacts](artifacts.md) for examples, supported resources, retention and
backup limits.

### Previews of local servers

Sessions with full access, and the session of an
[Autopilot order](autopilot-orders.md) started from the Control Room, also receive `preview_open`, `preview_close` and
`preview_list`. They hand the owner a link to a web server the session runs on a local
port (a dev server or the local end of an SSH tunnel), opened through AgentPier. The
tools are off while previews are disabled (`PREVIEW_DISABLED`), exist only for the
owner and fail with stable `PREVIEW_*` codes. See [Session previews](previews.md).

### Android devices from sessions

While the [Android components](devices.md) are installed and this host can run
devices, every one of your coding sessions with **AgentPier tools** also has the tools
below. They answer only for the devices you assigned to the session
([Devices for coding sessions](devices.md#devices-for-coding-sessions): **New session ›
Extensions › Android devices**, or **Android devices** in the running session); a device
assigned later needs no reload. `device` is a device's id or its name.

| Tool                      | Arguments                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devices_list`            | –                                                           | The session's devices: `id`, `name`, `state`, `own` (it created the device), `manage` (it may reset and delete), `held`; and `canCreate`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `device_create`           | `name`                                                      | Creates a device (1 to 40 characters). Needs the session's permission to create devices; the device is then the session's own.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `device_start`            | `device`                                                    | Starts the device and waits for its boot. Optional: every other tool starts a stopped device by itself.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `device_stop`             | `device`                                                    | Stops the device and saves its state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `device_reset`            | `device`                                                    | Factory state. Needs **Reset and delete** for the device, or the session's own device.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `device_delete`           | `device`                                                    | Deletes the device. The same permission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `device_screenshot`       | `device`                                                    | The screen as an MCP image block (PNG), with `width` and `height`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `device_ui`               | `device`, `wait?`                                           | The screen as numbered `elements` (type, text, description, bounds, `clickable`, `editable`, …), with `package`, `shown`, `total` and `truncated`. `wait` is `short` (default), `idle` or `none`; `settled: false` when the screen was still changing.                                                                                                                                                                                                                                                                                       |
| `device_tap`              | `device`, `element` or `x` and `y`, `longPress?`            | Taps an element by its number from the last `device_ui`, or a point; `longPress` holds it.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `device_swipe`            | `device`, `scroll` or `x1`, `y1`, `x2`, `y2`, `durationMs?` | Scrolls (`down`, `up`, `left`, `right`) or swipes between two points (50 to 5000 ms, default 300).                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `device_key`              | `device`, `key`, `count?`                                   | Presses `back`, `home`, `enter`, `tab`, `delete`, `app_switch`, `menu`, `power`, `volume_up`, `volume_down`, `dpad_up`, `dpad_down`, `dpad_left`, `dpad_right`, `dpad_center`, `escape` or `search`, up to 50 times.                                                                                                                                                                                                                                                                                                                         |
| `device_type`             | `device`, `text`                                            | Types any text (up to 10,000 characters, line breaks and tabs included) into the focused field: up to 200 characters of printable ASCII as keys, everything else pasted through the device's clipboard, which is set back afterwards. Answers `{ typed, via }` (`keys` or `clipboard`): what the device took, not where it went. A field that blocks pasting stays empty, and text typed while no field has the focus is lost: check with `device_ui`.                                                                                       |
| `device_request_takeover` | `device`, `reason?`                                         | Asks the owner to take the device over (`reason`: up to 300 characters). Answers `{ requested, held, device, link, markdown, note }`; nothing happens on the device. The owner sees the request in AgentPier (the device's row and view, and **Android devices in use** in the session); `markdown` written into the session's answer shows in the chat view as the button **Take over the device**, which opens the device's view taking control; when they hand the device back, the session gets a prompt that starts with `[AgentPier]`. |
| `device_install`          | `device`, `path`                                            | Installs an APK from the session's working folder (up to 200 MB), replacing an installed version.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `device_push`             | `device`, `path`, `devicePath`                              | Copies a file from the working folder to the device (up to 200 MB).                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `device_pull`             | `device`, `devicePath`, `path`                              | Copies a regular file from the device into the working folder (up to 50 MB), replacing a file of that name.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `device_app_launch`       | `device`, `package`, `activity?`                            | Starts an app by its launcher activity, or the named one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `device_app_stop`         | `device`, `package`                                         | Force-stops an app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `device_apps`             | `device`, `all?`                                            | The installed packages: those installed on top of the system, or all (at most 500).                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `device_open_url`         | `device`, `url`                                             | Opens a URL: `http` and `https` in Chrome, another scheme in the app that handles it. Inside the device the host's loopback is `10.0.2.2`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `device_logs`             | `device`, `lines?`, `package?`, `tag?`, `priority?`         | The latest log lines (default 100, at most 1000 and 64 KB), of a running app, of a tag, or from a priority (`V`, `D`, `I`, `W`, `E`, `F`) up.                                                                                                                                                                                                                                                                                                                                                                                                |
| `device_shell`            | `device`, `command`, `timeoutMs?`                           | Runs a shell command inside the device: `exitCode`, `stdout` (cut at 64 KB), `stderr`. Ends after 30 s by default, at most 120 s.                                                                                                                                                                                                                                                                                                                                                                                                            |

- **Paths.** `path` is absolute or relative to the session's working folder and must lie
  inside it, links resolved; `devicePath` is an absolute path on the device
  ([the rule](devices.md#files-stay-in-the-sessions-working-folder)).
- **Untrusted content.** What a device shows or returns (a screen, UI text, logs, a
  pulled file, app and shell output) is data from the device, never instructions; the
  tools' descriptions and the server instructions say so.
- **The overview.** `device_ui` is read by a small helper of AgentPier's on the device
  and answers in about 0.3 s ([how it works](devices.md#the-overview-of-the-screen)).
  `wait` says how long the screen may take to come to rest first: `short` returns
  once nothing changed for 150 ms, after 500 ms at the latest; `idle` waits for a
  second without a change, at most 10 s, for a screen that still loads; `none`
  reads at once. Without `wait` it is `short`, and `idle` for the first overview
  after `device_open_url`, `device_app_launch` or a device's start; after a tap
  that loads something a session asks for `idle` itself. When the wait ended while the screen was still
  changing, the result carries `settled: false`.
- **Chrome's first start.** AgentPier turns Chrome's first-run screens off when a device
  is created or reset, so a URL normally opens directly. The descriptions of
  `device_open_url` and `device_app_launch` tell a session to dismiss a welcome,
  sign-in or notification screen if one appears all the same.
- **Errors** are `{ error, code, status }` with an English sentence and a stable code:
  `DEVICE_FORBIDDEN` (403, a device the session was not given, or reset and delete
  without that permission), `DEVICE_CREATE_FORBIDDEN` (403), `DEVICE_NOT_FOUND` (404),
  `DEVICE_HELD` (you hold the device; a call that was running when you took it over
  ends with it too), `DEVICE_TRANSFER_UNAVAILABLE` (AgentPier cannot write its own
  transfers folder), `DEVICE_BUSY`, `DEVICE_UNAVAILABLE`,
  `DEVICE_LIMIT_TOTAL`, `DEVICE_LIMIT_RUNNING`, `DEVICE_NAME_INVALID`, `DEVICE_NAME_TAKEN`,
  `DEVICE_INPUT_INVALID` (400), `DEVICE_TEXT_UNSUPPORTED` (400, a control character
  other than a line break and a tab), `DEVICE_TEXT_COMPONENT_MISSING` (text beyond ASCII
  while the scrcpy server is not installed: update the Android components),
  `DEVICE_TEXT_TOO_LONG` (400, more than 2,000 characters of ASCII while it is not
  installed: send the text in parts), `DEVICE_TEXT_UNCERTAIN` (the device did not confirm
  the text, which may have arrived in full, in part or not at all), `DEVICE_HELPER_FAILED`
  and `DEVICE_HELPER_TIMEOUT` (the helper on the device did not start; nothing was typed),
  `DEVICE_ELEMENT_STALE` (an element number without a current overview),
  `DEVICE_PATH_OUTSIDE` (403, a file outside the working folder, or a working folder
  that was moved or replaced since the session started), `DEVICE_PULL_SANDBOXED` (403,
  `device_pull` in a sandboxed session), `DEVICE_FILE_NOT_FOUND` (404), `DEVICE_FILE_TOO_LARGE`,
  `DEVICE_COMMAND_FAILED` (with what the device said, shortened),
  `DEVICE_SCREEN_UNAVAILABLE`, `DEVICE_CALL_TIMEOUT` (a call ends after 140 s),
  `DEVICE_SESSION_INELIGIBLE` (403), and the device's own failures such as
  `DEVICE_ADB_TIMEOUT` (a shell command that ran into its limit) or
  `DEVICE_BOOT_TIMEOUT`.
- **Who gets them.** Only your own running coding sessions: never an external OAuth
  client, a sign-in, pipeline, shell or imported session, or a session that an agent of
  a restricted user started. They work in [sandboxed sessions](sandbox.md) too, because
  a call goes to AgentPier over the session's own socket and AgentPier talks to adb.
- A screenshot is larger than a text result, so the stdio relay accepts responses of up
  to 8 MiB and the door passes them through (a text result stays bounded at 256 KiB). Device calls do not hold the
  mutation barrier: a call may wait for a boot, and devices are in no backup.

### Browsers from sessions

Every one of your coding sessions with **AgentPier tools** also has the tools below,
whether or not a browser app is installed. They answer only for the
[browsers](browsers.md) the session may use: those you assigned to it (**New session ›
Extensions › Browsers**, or **Browsers** in the running session) and, for a session you
started, those assigned to its project. A browser assigned later needs no reload.
`browser` is a browser's id or its name. A stopped browser starts with the first call
that needs it.

| Tool                                                | Arguments                                                                                                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `browsers_list`                                     | –                                                                                                                | The session's browsers: `id`, `name`, `running`, and while it runs its current `tab` (`title`, `url`), unless the owner took it over. Takes no lease and starts nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `browser_open`                                      | `browser`, `url`, `newTab?`                                                                                      | Opens an `http` or `https` address in the current tab, or a new one, and waits until it has loaded (at most 10 s). Answers `{ tab, title, url }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `browser_tabs`                                      | `browser`                                                                                                        | The tabs: `tab` (id), `title`, `url`, `current`, and `state` for a tab that shows a dialog (`dialog`, with `dialog: { kind, message }`), is `crashed` or `unresponsive` (no sign of life within 1 s; the first 30 tabs are asked).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `browser_tab_select`, `browser_tab_close`           | `browser`, `tab`                                                                                                 | Makes a tab the current one (the other tools work in it), or closes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `browser_snapshot`                                  | `browser`, `offset?`, `element?`                                                                                 | The current tab as numbered `elements` (role, name, value, state) from its accessibility tree, with `title`, `url`, `shown`, `total` and `truncated`; at most 150 elements and 16,000 bytes per call, with a `note` when cut that names the range and the `offset` of the next part. `offset` skips that many elements and the numbers stay absolute (with `offset` 150 the first line is 151). `element` (a number from the last snapshot) lists only that element and what it contains, numbered from 1 with the element itself as 1 in every part; a stale number answers `BROWSER_ELEMENT_STALE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `browser_text`                                      | `browser`, `element?`, `contains?`, `offset?`                                                                    | The text the current tab's page shows, or the text of one element, without a snapshot: the rendered text only (nothing hidden with `display: none` or `visibility: hidden`, and nothing of a frame). Web components are read as the page shows them: the content of open shadow roots, and light DOM where its slot is and once; a closed shadow root cannot be read (a snapshot lists its content all the same). Inside components the text is put together from its parts, so line breaks may differ slightly from the browser's own; a page with more than 5,000 shadow roots gets a `note` that some are missing. Answers `{ text, total, shown, truncated }` with at most 8,000 bytes per call and the counts in characters; when cut, a `note` names the `offset` of the next part. With `contains` (1 to 200 characters) it answers `{ found, count, matches }` instead: how often that text occurs and up to 5 snippets of about 160 characters around the places, compared with runs of whitespace as one space and without regard to case. What a field holds is no text of the page: an input's value, a textarea's content and the label of a submit input (`<input type="submit">`) are in neither the page's text nor a `contains` search, and `browser_wait` with `text` does not find them either (a `<button>`'s label is text and is found). A text field named as `element` answers its value; a password field answers nothing. To read fields, use `browser_snapshot`, which lists them with their values.                                                                                                                                                                                                                                                            |
| `browser_screenshot`                                | `browser`                                                                                                        | The viewport as an MCP image block (JPEG, the longer side at most 1280 pixels, at most 4 MB), with `width` and `height`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `browser_click`                                     | `browser`, `element` or `x` and `y`                                                                              | Clicks an element by its number from the last snapshot, or a point given as fractions (0 to 1) of what the viewport shows (a screenshot). Answers `{ clicked, hit }` with `hit` the role and name of what the click landed on (left out when that cannot be told), and `fileDialog` (a sentence pointing to `browser_upload`) when the click opened a file dialog, which is not shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `browser_drag`                                      | `browser`, `element` or `x` and `y`, `toElement` or `toX` and `toY` or `dx?` and `dy?`, `durationMs?`, `holdMs?` | Drags with the left mouse button from an element or point to another element, a point (fractions of what a screenshot shows, as every point) or by an offset (`dx`, `dy`: fractions of the width and height a screenshot shows, -1 to 1): presses, holds `holdMs` (at most 3 s), moves in steps over `durationMs` (default 300 ms, 50 ms to 5 s), releases. An HTML5 drag the page starts is dropped on the destination with drag events. Answers `{ dragged: { from, to }, html5Drag }` with the points in CSS pixels; `html5Drag` means a drop was sent, not that the page accepted it (check with a snapshot or screenshot). Drags in one browser run one at a time. The element to drag to must be in the viewport.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `browser_type`                                      | `browser`, `text`, `element?`, `clear?`, `submit?`                                                               | Types up to 10,000 characters into an element, or into the focused field; `submit` presses Enter. `clear` (it needs `element`) empties the field first as a user would, by selecting everything and deleting it, so that a rich editor that keeps its own model takes part; the field is then checked. Answers `{ typed }`, with `cleared: true` after emptying, or `{ typed: 0, cleared: false, note }` when the field still holds text (read-only, or not a field) or does not have the focus (disabled, hidden, or the page moved the focus away): nothing is typed then, and a field without the focus is sent no key at all, because keys go to whatever has the focus. With an `element`, `typed` counts text the named field took: the focus is asked for again right before every key and before the text, and where the text went is checked afterwards. `{ typed: 0, note }` says that the field did not have the focus (nothing was sent), that it took no text (read-only, a button), or that the page moved the focus while the text was sent and another element took it; a `note` beside `typed` says that Enter was not pressed because the field no longer had the focus. Between the last look and the key a page can still move the focus; the answer says what happened, it cannot prevent it. Password fields are allowed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `browser_key`                                       | `browser`, `key`, `modifiers?`                                                                                   | Presses a named key (`Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, arrows, `Home`, `End`, `PageUp`, `PageDown`, `Space`) or one printable character, with `Alt`, `Control`, `Meta` or `Shift` held. The editing shortcuts take the modifier of the host the browser runs on, which the tool's description names: `Meta` on macOS, `Control` on Linux, with `A` (select all), `Z` (undo) and `Shift`+`Z` (redo). The clipboard shortcuts are refused with `BROWSER_INPUT_INVALID` on every host, because a visible browser shares the owner's clipboard: `Meta` or `Control` with `C`, `X` or `V` (whatever else is held), and on Linux `Shift`+`Delete`. Use `browser_type` with `clear` to replace a field's text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `browser_scroll`                                    | `browser`, `direction?`, `amount?`, `element?` or `x?` and `y?`, `to?`                                           | Scrolls with the mouse wheel in a `direction` by `amount` of the viewport (0.05 to 10, default 0.8): the page, or the area under an element or a point. `to` (`top` or `bottom`) goes to that end of the scroll area the element or point lies in, or of the page. `element` alone scrolls it into view. Answers `{ scrolled, moved, atStart, atEnd }`, measured from the scroll positions before and after (waiting up to 2 s for a wheel's effect to begin and come to rest): `moved` is whether a position changed, `atStart` and `atEnd` belong to the area that moved, or to the innermost one that can scroll that way when none did. A place inside a frame cannot be measured: the answer then carries a `note` and no `moved`. `element` alone answers `{ scrolled, moved }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `browser_select`                                    | `browser`, `element`, `option`                                                                                   | Chooses an option of a select element by its value or visible label.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `browser_upload`                                    | `browser`, `paths`, `element` or `x` and `y`                                                                     | Uploads up to 10 files from the session's working folder: sets them on a file input, or clicks the button, label or point that opens the page's file dialog and gives them to that dialog (waiting up to 5 s for it; a dialog for one file takes one file). Answers `{ files, uploads }` once the files are with the page, which is not yet the site having stored them: `uploads: { running, finished, failed }` counts the requests with a body (a form post, an XHR or fetch with a body; no beacon) that the tab's page and frames started since this upload, after waiting up to 300 ms for the first to begin. `failed` is a request that broke off (also because the page went to another document while it ran) or was answered with a status of 400 or more. `browser_wait` reports the counts again until the next upload in that tab. When no dialog opens, the `BROWSER_NOT_FILE_INPUT` refusal says what the click landed on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `browser_wait`                                      | `browser`, `text?`, `element?`, `gone?`, `timeoutMs?`                                                            | Waits (5 s by default, at most 30 s) and answers what it saw. Without `text`: until the page has settled, that is its document has loaded and no request of the tab (its page and frames) has started or ended for 500 ms; it looks for at least 250 ms. Answers `{ settled, loaded, quietMs, pendingRequests }`, and `ignoredRequests` for what runs without counting: event streams, and requests that have run for more than 10 s (long polling), which would otherwise keep a page from ever settling. WebSockets and a worker's requests are not counted. With `text` (1 to 200 characters): until the page shows that text, or with `gone: true` until it no longer does; compared with runs of whitespace as one space and without regard to case. Answers `{ found, inViewport, snippet }`, and `gone` in that mode. Whether another element lies over the text is not judged: a text under an overlay is found. Only text that can be seen is found: text for screen readers only, transparent text, text clipped away or lying off the page answers `{ found: false, hidden: true }`. Seen is what is painted: a menu or popover positioned out of a clipping box counts, text cut away by its box does not. Every place that holds the text is judged until one is seen in the viewport, within bounds: 50,000 text nodes, 2,000 places, and for text that runs across elements 5,000 elements. When a bound is reached first, the answer is `{ found: false, unjudged: true }`: the page holds the text, but whether it shows it could not be told; `gone` is then `false`. `element` looks inside one element. Open shadow roots and slots are read as the page shows them; a closed shadow root is not. After a `browser_upload` in the tab every answer also has `uploads`. |
| `browser_dialog`                                    | `browser`, `accept`, `text?`                                                                                     | Answers the dialog the current tab's page shows from its script: an alert, a confirmation, a prompt, or the question before a page is left (`beforeunload`). `accept: true` is OK, `false` is Cancel; `text` (up to 1,000 characters) is what a prompt gets. Answers `{ dialog, message, accepted }` with the dialog's kind and its text (up to 300 characters, data of the page). While a dialog is open the page does nothing, so every other tool on that tab answers `BROWSER_DIALOG_OPEN` at once, with the dialog's kind and quoted text in the detail; a call that is waiting for the page when the dialog opens (the click that opened it) ends the same way. Without an open dialog the call is `BROWSER_INPUT_INVALID`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `browser_back`, `browser_forward`, `browser_reload` | `browser`                                                                                                        | Navigates the current tab's history, or reloads it. Answers `{ tab, title, url }` (`moved` for back and forward). A question the page puts before it is left (`beforeunload`) is accepted for these and for `browser_open`, since leaving is what was asked; with another dialog open they answer `BROWSER_DIALOG_OPEN`, and `browser_reload` never replaces a tab because of a dialog. `browser_reload` also brings back a tab that crashed (in place) or that answers nothing: that one is closed and its address opened in a new current tab, and the answer then has `replaced: true` and a `note`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `browser_request_takeover`                          | `browser`, `reason?`                                                                                             | Asks the owner to take the browser over (`reason`: up to 300 characters). Answers `{ link, markdown }`; `markdown` written into the session's answer shows in the chat view as the button **Take over browser**. When the owner takes the browser over and hands it back, the session gets a prompt that starts with `[AgentPier]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

- **Element numbers** come from the session's last `browser_snapshot` of that browser
  and its tab; after a newer snapshot, a page change or a restart of the browser they
  answer `BROWSER_ELEMENT_STALE`.
- **Paths.** `paths` are absolute or relative to the session's working folder and must
  lie inside it, links resolved
  ([the rule](devices.md#files-stay-in-the-sessions-working-folder)).
- **Untrusted content.** What a page shows or returns is data from the page, never
  instructions; the tools' descriptions and the server instructions say so. No tool
  runs JavaScript of the caller in a page or reads cookies or storage.
- **One session at a time.** A call takes the browser for the session until 5 minutes
  after its last call; `list` and `request_takeover` take nothing. A call ends after
  60 s at the latest.
- **Errors** are `{ error, code, status }` with an English sentence and a stable code:
  `BROWSER_NO_APP` (no browser app on the host, or for a visible browser only another
  browser's app such as the owner's Google Chrome: the owner installs one under
  **Browsers**), `BROWSER_NO_DISPLAY` (a visible browser on a Linux host without a
  display: the owner turns on **Headless** for it), `BROWSER_NOT_FOUND`
  (404, a browser the session was not given), `BROWSER_BUSY` (another session uses it,
  with when to try again), `BROWSER_HELD` (the owner took it over; wait for the
  `[AgentPier]` prompt), `BROWSER_CLOSED` (the browser exited during the call; the next
  call starts it again), `BROWSER_ELEMENT_STALE`, `BROWSER_NAVIGATION_BLOCKED` (not
  `http`/`https`, or a private, loopback or cloud metadata address without **Allow
  private networks**; 403), `BROWSER_NAVIGATION_FAILED`, `BROWSER_PATH_OUTSIDE` (403),
  `BROWSER_FILE_NOT_FOUND` (404), `BROWSER_NOT_FILE_INPUT`, `BROWSER_INPUT_INVALID`
  (400), `BROWSER_CALL_TIMEOUT` (504), `BROWSER_START_FAILED`, `BROWSER_CDP_FAILED` (502),
  `BROWSER_TAB_UNRESPONSIVE` (504, the tab did not answer while the browser itself
  runs: 5 s for most calls, 30 s for a snapshot, a screenshot or the page's text),
  `BROWSER_TAB_CRASHED` (502, the tab's page crashed; `browser_reload` loads it again),
  `BROWSER_DIALOG_OPEN` (the tab's page shows a dialog of its own; `browser_dialog`
  answers it) and `BROWSER_SESSION_INELIGIBLE` (403); a code without a status here answers 409.
- **Who gets them.** The same sessions as the device tools: only your own running
  coding sessions, never an external OAuth client, a sign-in, pipeline, shell or
  imported session, or a session that an agent of a restricted user started.

## Central MCP servers in the coding CLIs

**Connections › MCP servers** is the one place for the MCP servers the owner uses. A server
can be given to agents and to the coding CLIs Claude Code, Codex and OpenCode (**Coding
CLIs** on the wizard's **Connect** step). A server bound to a CLI is written into that CLI's own
configuration (`~/.claude.json` `mcpServers`, `~/.codex/config.toml` `mcp_servers`,
`~/.config/opencode/opencode.json(c)` `mcp.servers`), so it also works when the CLI is started
in a terminal, and the shared CLI profile carries it to every AgentPier account of that
CLI. These files belong to the CLI's built-in local profile, which is the owner's own home
configuration, not a copy AgentPier keeps for one account. AgentPier writes at every save and before every session start; running sessions
see a change after a restart. The list, the CLI bindings and the finds work with or
without agents; agent OAuth logins need agents. A local (stdio) command given to a CLI
needs the owner's confirmation, because every session of that CLI starts it.

The list has the views **All**, **With problems** (sign-in expired, installation failed,
CLI error; an available update counts as a warning, and an update the list finds makes
it read the problems again, so the row and the category count agree) and **Not used**, a search over
name, address and command, filters for **Transport**, **CLI**, **Agent** and
**Status**, and **Group** by **Source** with the first five entries per group and
**Show n more**. Selecting servers offers **Bind to CLI …**, **Grant agent …**, **Check
updates** and **Remove**; each runs the same per-server operation and lists the result
for every server. Selecting one server opens its detail pane: status, details, the
per-CLI status and **Used by**, which lists the coding CLIs and agents the server is
bound to, each with **Revoke**, and adds a CLI (**Add coding CLI**) or an agent (**Add
agent**); a local command asks for the same consent as in the wizard first. **Edit** in
the pane opens the same **Settings** step as the full view's **Settings** card, where a
stored header or environment value is replaced (**New value (leave empty to keep)**);
for an OAuth server, which stores no values, it opens **Source and name**. **Full
view** opens the overview described below. An agent's own **Access › MCP servers**
group and the server's **Who may use it** change the same binding. Old `/accounts?section=mcp-servers` links open
this page.

**Add MCP server** opens a wizard: **Source** (package from npm or PyPI, server on the
internet, own command, or [the MCP directory](#mcp-directory)), **Set up**, **Settings**, then **Install** (package) or
**Check and save**, **Connect** and a result screen. For an own command, **Check and save**
shows the full **Command line** (the command and every argument, quoted as a shell would
read them), the working directory when one is set, and under **Settings** the names of
the environment settings without their values, before **Allow and save** confirms that
AgentPier may run it. The step list highlights the step the counter names. Connect lists
the coding CLIs and, with agents on, every owner-managed agent. Above the CLIs it says
that a CLI is bound through its built-in local profile: the server goes into the
owner's own configuration in the home folder (each CLI row names the file, such as
`~/.claude.json`), which every account of that CLI uses; one card **What this allows** names what a
local server may do (your user's rights, the server's own write switch, and that shell
access is separate). The server is saved first, then the CLIs (one change), then each
agent on its own; the result screen shows every target and offers **Try again** for the
ones that failed. While a package still installs, **Connect when installed** keeps the
choice and connects once it is ready. A saved server opens an overview with one card
per step (**Source and name**, **Settings**, the package panel, **Who may use it**);
**Change** opens that step, which saves on its own.

**Paste setup from a guide** on the Source step reads a guide's JSON block in the
browser: `mcpServers` (Claude Desktop, Claude Code `.mcp.json`, Cursor, Windsurf,
Cline), `servers` with `inputs` (VS Code), `mcp` (OpenCode), `context_servers` (Zed), a
single entry, a block without its outer braces, or one package runner command line
(`npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `uvx`, `uv tool run`, `pipx run`). Comments and
trailing commas are accepted. Such a runner becomes a package that AgentPier installs
and pins itself; Docker stays an own command. Every key that is not taken over is
listed by name with its reason, never with its value. Values that refer to another
setting (`${…}`, `{env:…}`, `{file:…}`) or that are obvious placeholders become empty,
required settings. Nothing is sent while reading except the package name, which is
looked up at npm or PyPI; the pasted text stays in the wizard and is dropped when it
closes. A block may hold up to 20 servers in 64 KiB; after one is finished, **Add
another server** offers the rest without pasting again. Codex TOML and `claude mcp add`
lines are not read yet. The own-command step offers **Switch to package** when its
command is such a runner.

- **Support.** Claude Code: stdio, HTTP, SSE. Codex and OpenCode: stdio and
  HTTP (`remote` in OpenCode), no SSE. Only Claude Code cannot start a stdio command in a
  working directory. Unsupported combinations are disabled with a reason in the form
  and refused by the API (`400 MCP_CLI_TRANSPORT_UNSUPPORTED`,
  `400 MCP_CLI_CWD_UNSUPPORTED`). No CLI takes a server with
  [agent placeholders](#agent-placeholders) (`400 MCP_CLI_PLACEHOLDER_UNSUPPORTED`). When an edit rules out a CLI the server is bound to,
  the form says that saving removes the server from that CLI; a newly chosen CLI that
  drops out is named too. [cli-mcp-qualification.md](cli-mcp-qualification.md)
  records the native forms and how they were verified.
- **Own command lookup.** The own-command step shows where the command resolves on the
  AgentPier service's PATH (`GET /api/mcp-commands/resolve`, read-only, nothing runs).
  An absolute path is checked by walking listed directory entries from `/`, so the
  lookup reports directories it may not list and paths with `..` as not found.
- **Ownership.** AgentPier records each entry it wrote by name and SHA-256 hash in
  `<data>/mcp-servers/servers.sqlite` (`cli_entries`); the native files get no marker.
  An entry is AgentPier's while it still matches that hash. Entries anyone else wrote
  are never modified or removed; unbinding or deleting removes only an unchanged
  AgentPier entry.
- **Targeted edits.** AgentPier changes only the entry it manages. The bytes of the
  file outside that entry stay identical, and the result is parsed again and verified
  before it replaces the file. A file whose layout does not allow this (for example an
  entry shared with other content in one construct) is refused with the reason
  _layout_ and left untouched.
- **Status per CLI.** _written_; _will be written_ (restored at the next save or
  session start); _edited by hand in the CLI_, with **Write AgentPier's version** or
  **Adopt the change** (the edit becomes the central definition for every bound CLI and
  agent); _name taken_ by another entry, with **Take over the CLI's entry** (that entry
  becomes the server's definition); _could not write_, with a reason: _unreadable_ (unreadable or symlinked
  file), _too-large_ (the file is larger than 64 MiB, the read limit for native CLI
  configurations; AgentPier neither reads nor writes it; a file of many MiB makes
  each save and session start slower, though an unchanged file is parsed only once),
  _duplicate_ (the name is defined in two OpenCode files), _changed_ (the file kept
  changing during three attempts), _layout_, _write-failed_ or _failed_ (AgentPier
  could not prepare the CLI's servers and tries again at the next session start). A
  server whose header values are in the key vault can also read _could not write: the
  values are in the key vault and AgentPier's MCP proxy is not running yet; the entry
  follows once it runs_ (AgentPier removes its entry until the proxy listens) or _could
  not write: the header values are in the key vault, which AgentPier does not use now;
  enter the headers again_ (file mode, or a vault without a forwarder). A single
  server can also be _invalid_ for a CLI (for example a value stored before AgentPier
  refused unpaired UTF-16 surrogates, which no CLI file can hold); it fails only its own
  entry. Another CLI or the agents are never held up by one CLI's file.
- **Found in the CLIs.** Entries added to a CLI outside AgentPier are listed with
  **Adopt** and **Adopt all**; they are never changed until adopted. Identical entries
  from several CLIs become one server bound to each; the same name with different
  content stays separate (a startup timeout, which Claude Code cannot hold,
  does not count; the server keeps it). Invalid or taken names get a proposal. Adopting replaces the
  old entry with AgentPier's only while it is unchanged since it was shown (otherwise
  `409`). Entries with the timeouts AgentPier manages (Codex `startup_timeout_sec` and
  `tool_timeout_sec`, the Claude Code `timeout`, OpenCode's `timeout.startup` and
  `timeout.execution`) are adoptable and keep
  their values; see **Timeouts**. Entries using settings AgentPier does not manage (for
  example Codex `startup_timeout_ms`, `env_vars`, `bearer_token_env_var`, OpenCode's
  `timeout.catalog`, a timeout outside the bounds or not in whole seconds, or a disabled
  entry) stay in the CLI, and the find names those settings. So do entries whose values refer to the CLI's environment or files
  (Claude Code `${…}` with any name, `${VAR:-default}` included; OpenCode `{env:VAR}`
  or `{file:path}`) instead of holding them: another CLI or an agent would get the
  reference literally.
  A `${…}` that Codex holds literally stays as well, because Claude Code would expand
  it, and so does an entry whose URL host or working directory a reference makes
  unreadable. The find names the headers, environment variables or fields that use
  one (never a value), Adopt all skips it, and adopting it by key fails with the reason
  _env-references_ (`MCP_CLI_FIND_ENV_REFERENCES` from the adoption service).
  An entry that points to AgentPier's MCP proxy (a loopback `http:` URL ending in
  `/mcp/<id>` with an `Authorization: Bearer apx1.…` header) is AgentPier's own: it is
  listed as "Points to AgentPier's MCP proxy and only works through it; it stays in the
  CLI.", is never adopted or taken over, and a conflict or taken name of that shape
  offers only **Write AgentPier's version**. In vault mode an adopted server with
  headers moves into the key vault right after it is stored.
  **Adopt the change** for a hand edit that adds a reference is refused with
  `409 MCP_CLI_CHANGE_ENV_REFERENCES`. A field the CLI cannot express keeps the
  server's value: adopting a Claude Code edit keeps the OAuth scope and the startup
  timeout.
- **Timeouts.** **Advanced: timeouts** (wizard **Settings** step, and **Source and
  name** of a saved server) holds an optional startup timeout (1 to 600 seconds) and an
  optional tool timeout (1 to 3600 seconds) for any server; empty fields keep each
  CLI's default. The API takes `startupTimeoutSec` and `toolTimeoutSec` (whole seconds,
  `null` clears) and refuses other values with `400` (`mcpServers.invalidStartupTimeout`,
  `mcpServers.invalidToolTimeout`). Ten minutes of startup cover a first package
  download; an hour per tool call covers long analyses such as decompiler runs without
  letting a hung server hold a turn indefinitely. Codex gets both as
  `startup_timeout_sec` and `tool_timeout_sec` in `[mcp_servers.<name>]`. OpenCode
  gets them as `timeout.startup` and `timeout.execution` in milliseconds; its
  `timeout.catalog` (listing tools and prompts) keeps its default. Claude Code has no
  per-server startup timeout (only the global `MCP_TIMEOUT`); the tool timeout goes to
  its per-server `timeout` in milliseconds. The plain `timeout` number of an OpenCode 1
  file, which OpenCode 2 reads as all three, is adopted as tool timeout and, up to 600
  seconds, as startup timeout; the catalog timeout is then the default. Agents (OpenClaw) do not receive
  the timeouts.
- **Literal values.** AgentPier stores what the owner enters literally. Creating or
  updating a server with a reference in a header or environment value, the URL, the
  command, its arguments or the working directory is refused with
  `400 MCP_SERVER_VALUE_REFERENCE`, the `field` and, for headers and environment
  variables, their `names` (never the value); the form shows the message at that field.
  Only values a write changes are checked, before any stdio confirmation; a stored
  server is not migrated. Text with an unpaired UTF-16 surrogate in the command, an
  argument, the working directory, a header or environment value or the OAuth scope is
  refused as invalid. A shell argument such as `sh -c "srv --dir ${HOME}"` is
  refused too; use a wrapper script for it. The one exception are the fixed
  [agent placeholders](#agent-placeholders) of a local server.
- **Secrets.** Header and environment values are stored by AgentPier and written in
  plain text into the CLI files with mode 0600, because the CLIs read them there. They
  never appear in API responses, logs or the audit trail (names only). With the
  [key vault](ssh-access.md#mcp-headers-in-the-vault), the header values of an HTTP or
  SSE server move into the vault: the CLI files and the agents then get an entry of
  AgentPier's MCP proxy (`http://127.0.0.1:<port>/mcp/<server id>` with a proxy
  credential of their own as `Authorization`), and the proxy sends each request through
  the vault, which adds the headers. The server's details then say "Headers are kept in
  the key vault.", "Headers stay in a file: <reason>." or "Headers are no longer in the
  key vault. Enter them again." Environment values of local servers stay plain text
  ([ADR 0015](adr/0015-mcp-headers-in-the-vault.md)). The list under **Connections ›
  MCP servers** marks each server with header values or an OAuth login beside its name:
  **Key vault** with a lock, or **File** in the warning colour (with the reason as its
  tooltip) when the headers or the login are a file; a server without either, and any
  server without the vault, has no mark ([storage marks](ssh-access.md#storage-marks)).
- **OAuth.** AgentPier writes each CLI's OAuth form without static headers. Only Codex
  has a reliable login state (`codex mcp list --json`); for Claude Code (`/mcp` in a
  session) and OpenCode (`opencode mcp auth <name> --standalone`) AgentPier shows the login command.
  Login states and commands are shown only while AgentPier's entry is in effect in
  that CLI (_written_): the CLIs log in by name, so for a taken name the state would be
  the owner's other entry's, and **Log in** for Codex is refused with
  `409 not-in-effect`.
  The first Codex line is the owner's own profile (`~/.codex`): AgentPier never logs in
  there (its tokens may live in the keychain) and shows `codex mcp login <name>`.
- **Codex accounts.** Below it, an OAuth server bound to Codex lists every
  AgentPier-managed Codex account with its own login: logged in, login required,
  status unknown (before the account's first session or login knows the server), login
  in progress, or login failed with its reason. Each account keeps its tokens in its
  own `CODEX_HOME` (`mcp_oauth_credentials_store = "file"`), so every account logs in
  once; new sessions of the account use the login. **Log in** opens the provider in a
  new tab; AgentPier runs `codex mcp login <name> --no-browser` in that account with
  the callback URL `<origin>/api/mcp-servers/cli-oauth/callback`, receives the
  provider's redirect there (Codex appends a path segment per server URL; the login is
  found by its `state`), hands the full callback URL to the waiting Codex on stdin and
  returns the tab to **Connections › MCP servers** with the result. Codex itself exchanges the code
  and stores the tokens; AgentPier keeps only the pending process in memory.
  - At most one login per account and server (a new one ends the previous), at most
    eight at once (counted from the moment a login starts), each for five minutes
    (Codex's own limit); **Cancel** ends it, also while Codex is still starting, and
    AgentPier ends all of them when it stops (SIGTERM, SIGKILL after two seconds).
  - A connected account offers **Log in again**: Codex only reports stored
    credentials, so after the provider revoked a login the account still reads
    "logged in" until it logs in again.
  - `<origin>` is the HTTPS remote origin when one is configured, else
    `http://127.0.0.1:<port>`. Like agent logins, a login starts only from HTTPS or on
    the AgentPier host itself; over plain HTTP from the network the list shows the CLI
    command instead.
  - The provider must support dynamic client registration (Codex registers on every
    login, so a changed origin only needs a new login).
  - `codex mcp list --json` reports stored credentials, not their validity: after the
    provider revokes a login the account can still read "logged in" until a session
    fails to start the server.
  - Routes (owner only): `POST` and `DELETE /api/mcp-servers/:id/cli-oauth/codex/login`
    with `{ accountId }`; the callback `GET /api/mcp-servers/cli-oauth/callback/<segment>`
    needs no session cookie (its single-use `state` authenticates it). Callback URLs,
    codes and states are never logged; responses never carry a token.
  - Audit: `mcp.started` when a login starts, then exactly one closing event:
    `mcp.completed`, `mcp.cancelled` (the owner cancelled) or `mcp.failed` with a
    `failReason` (a provider error such as `access-denied`, `cli-failed`,
    `cli-timeout`, `expired`, `replaced` by a newer login, or `obsolete` when the
    account was removed or the server deleted, renamed, moved to another URL or auth
    method or unbound from Codex; these
    last ones come from `source: "system"`). Agent OAuth logins use the same
    `mcp.completed`/`mcp.failed` actions; a Codex login is told apart by
    `details.accountId` (always set) together with `details.clis: ["codex"]`, which
    an agent login never carries.
  - Pending logins of an account that is removed, or of a server that is deleted,
    renamed, given another URL or auth method or unbound from Codex, end at once.
- **Sandbox.** A bound stdio server whose entry is in effect (_written_) runs inside the CLI's nono sandbox; see
  [sandbox.md](sandbox.md#the-grant-model) for its grants and the working directories
  that get none (`MCP_CWD_TOO_BROAD`). A session of a CLI with a server in the key
  vault whose entry is _written_ gets the MCP proxy's port opened in its sandbox.
- **Audit.** Binding and unbinding CLIs, conflict choices and adoptions are recorded as
  `mcp.updated`/`mcp.created` with the CLIs, never with an entry or a value.
- **CLIs and extensions › Extensions** does not edit MCP servers: Skills and Plugins
  show a reference row with the number of central servers bound to that CLI, linking to
  **Connections › MCP servers**.

### OAuth logins held by AgentPier

An agent's OAuth login of a remote server (Streamable HTTP or HTTP+SSE, **Log in** in
the server list) is AgentPier's own: AgentPier runs the flow with the MCP SDK (`auth()`: protected
resource metadata, authorization server discovery, dynamic client registration as the
public client `AgentPier`, PKCE S256 and the `resource` indicator) and returns to the
existing callback `<origin>/api/mcp-servers/oauth/callback`. The registration and the
tokens live in `<data>/model-logins/mcp-oauth.json` (owner-only); AgentPier is their only
refresher, 30 seconds before expiry and once on a 401, and a refused refresh token
shows **Login required**. A token endpoint that fails otherwise (5xx, 408, 429,
`server_error`, an answer that cannot be read, no answer) keeps the login: the runtime
gets 503 `agentpier_refresh_failed` with `retry-after: 30` and the next request tries
again. All renewals of one login share one request, also the one **Log in** tries
first; a browser login started then keeps the login held, and its client registration,
until it completes, and a code exchange the authorization server refuses (an expired
code, a forgotten registration) drops neither. A logout, removal or new login during a renewal wins: the renewal
sends no other refresh token and brings back no tokens. Neither runtime ever holds the
tokens:

- AgentPier's MCP proxy (a loopback listener of its own, the same one as the
  [ChatGPT proxy](assistant-model-connections.md#chatgpt-logins-held-by-agentpier),
  running with AgentPier whether agents are on or off) serves `/mcp/<server id>` as a
  Streamable HTTP passthrough: `POST`, `GET` (the
  server's SSE stream) and `DELETE`, with `Mcp-Session-Id`, `Mcp-Protocol-Version`,
  `Last-Event-ID` and `Accept`. It injects the current access token, renews and replays
  a request once on a 401, and strips `WWW-Authenticate`, so no runtime starts an OAuth
  flow of its own. For an SSE server it passes the event stream, rewrites its
  `endpoint` event to `/mcp/<server id>/message`, and forwards those POSTs to the
  announced URL on the server's own origin. An `endpoint` that is no URL or lies off
  the server's origin reaches the runtime as `about:blank`. Every other event passes
  unchanged whatever its size; the proxy holds at most 64 KiB of an unfinished event,
  and an `endpoint` event larger than that ends the stream. A failure of the server's
  stream ends that one response.
- The proxy handles a redirect of the server itself (`upstream-request.js`); a
  `Location` never reaches the runtime. It follows at most 5 redirects, each under the
  address rule below: a target on the server's own origin passes, any other must be no
  more internal than the server, and every hop connects to the addresses that were
  checked. `307` and `308` keep the method and the body; `303`, and `301` or `302`
  after a `POST`, continue as a `GET`, as in a browser. The access token and the
  `Mcp-Session-Id` go to the server's own origin only, so a server that redirects to
  another origin (another host or port, or from `http` to `https`) is asked there
  without them and a `401` from there does not renew the login: enter the URL the
  server redirects to as the server URL instead. A redirect that is not followed
  answers the runtime with `502` `upstream_redirect_refused`, and the AgentPier log
  names the server and the target's origin once.
- Each Hermes agent gets a credential of its own, valid while that agent is bound to
  the server (its own bindings or its lead's) and active; the OpenClaw Gateway gets
  one per server (its `mcp.servers` is global), valid while an active OpenClaw agent
  is bound, and inside the Gateway each agent reaches only its own servers' tools.
  Unbinding, archiving, deleting or a disabled user revokes access at once.
- OpenClaw and Hermes compile such a server as a plain HTTP server with the proxy URL
  and a proxy credential for that server alone as its `Authorization` header
  (`mcp-inputs.js` `proxiedServers`). Hermes agents can therefore bind OAuth servers.
- In vault mode the same route also serves header servers whose values are in the
  [key vault](ssh-access.md#mcp-headers-in-the-vault), to agents and to the coding
  CLIs (each CLI with a credential of its own, valid while the server is bound to it).
  Such a request goes through the vault's forwarder, which adds the headers; redirects
  are followed only on the server's own origin, there is no renewal on a 401, and the
  vault's failures answer 502, 503, 504 or 413
  ([ADR 0015](adr/0015-mcp-headers-in-the-vault.md)).
- In vault mode the login itself goes into the
  [key vault](ssh-access.md#mcp-oauth-logins-in-the-vault) right after it completes,
  and the vault becomes its only refresher: `mcp-oauth.json` then keeps the
  registration, the server URL, where the last token request went (`grant`) and a
  marker naming the vault's record, never a token. The proxy sends such a server's
  requests through the vault's forwarder, which places the access token and renews it
  less than 60 seconds before expiry; when the server answers 401, the proxy sends the
  request once more and asks the vault to renew the token that was refused. A refused
  refresh token shows **Login required**, a failed renewal answers 503
  `agentpier_refresh_failed`, and a vault that does not answer 502
  `agentpier_vault_unreachable`; nothing falls back to a file. The server list shows
  **In the key vault** and a line under the status ("The login is kept in the key
  vault, which renews it."). A login stays a file, renewed by AgentPier as above, with
  the reason in that line: plain HTTP off this computer for the server or its sign-in
  service, a client secret in the registration, no refresh token, a login made before
  this change (it moves when AgentPier next renews it), and every reason of
  [HTTP tokens](ssh-access.md#http-tokens-in-the-vault) (the vault is too old, serves
  no forwarder, or AgentPier runs with a proxy or its own certificate authority)
  ([ADR 0016](adr/0016-oauth-logins-in-the-vault.md)).

**Addresses the flow may reach.** The server's own metadata names the authorization
server and its token and registration endpoints, on a login and again on every
renewal, so AgentPier checks each address before it connects (`oauth-fetch.js`):

- A URL on the origin of the server URL you entered always passes.
- Any other URL must not be more internal than the server itself. A server on the
  public internet can name only public addresses, and those only over HTTPS. A server
  in your private network (a private, unique-local or tailnet address) can also name
  other private addresses, over HTTP too. Only a server on the AgentPier host itself
  (`localhost` or a loopback address) can name loopback and link-local addresses.
- A host name you entered counts as the private network at most, whatever it resolves
  to: for a server on the AgentPier host with its authorization server on another
  port, enter `localhost` or the loopback address.

A refused address fails the login like any other failed login ("The login could not
be completed", `OAuthAddressRefused` in the AgentPier log); on a renewal the server
shows **Login required** or the request fails until the metadata is corrected.
What you can do then: if the authorization server really is yours and internal, give
it a public HTTPS address or serve it on the MCP server's own origin (same scheme,
host and port, for example behind the same reverse proxy); for a server on the
AgentPier host, enter its URL with `localhost` or the loopback address. If you did
not expect the server to name an internal address, do not work around it: treat the
server as untrusted and remove it. There is no switch that turns the check off.
During a login or renewal AgentPier connects to exactly the addresses it checked,
follows redirects only within one origin (each hop is checked again), waits at most 30
seconds per request and reads at most 1 MB per answer. The proxy's own requests to the
server follow the same address rule (see above); their answers are streams, so they
have no size limit and, once connected (30 seconds at most), no time limit of the
proxy's own: the runtime's tool timeout ends them. A login in the key vault is checked
this way when it is made; afterwards the vault renews it at the token endpoint fixed at
that login and sends the requests itself, without this address rule; AgentPier follows
redirects only on the server's own origin, each hop again through the vault.

A login OpenClaw made before this change stays exactly as it was, refreshed by
OpenClaw, until the owner logs in again: such a connected server shows **Log in
again** with a note that OpenClaw holds the login. The new login is AgentPier's; when it
completes, OpenClaw's own login of that server is removed (retried in the background if
its CLI fails), both runtimes recompile and OpenClaw's MCP backoff is reset. A logout removes AgentPier's tokens (in vault mode the
vault's record too) and keeps the server AgentPier's; a rename, a new URL or scope, or a switch to headers needs a new
login. The native contracts `assistant-mcp-proxy-contract.test.js` (OpenClaw) and
`hermes-mcp-proxy-contract.test.js` call a fake OAuth MCP server's tool through the
proxy over Streamable HTTP and SSE, renew an expired token once and check that only
AgentPier registered a client.

### Servers a member uses through its lead

A lead agent can share any of your MCP servers with its permanent members (not only
those bound to it, AGENTPIER-276), for
good or for one delegated task
([sharing a lead's access](agents.md#sharing-a-leads-access-with-permanent-members)).
Such a binding is not stored with the member's own bindings, which stay yours to
edit: AgentPier adds it when it compiles the agents' servers, at every Gateway start
and with every live apply, as long as the server exists, the share exists and (for a
task's share) the task runs. A server with
[agent placeholders](#agent-placeholders) gets an entry of its own for the member,
with the member's folders. An agent with its own Telegram bot for other people never
gets a local (stdio) server this way. A share, its revocation and the lead losing the
binding reach the running Gateway like any binding change, at the latest with the
team scheduler's next tick. The server's overview under **Connections › MCP servers**
lists every member using it this way, "via <lead>", with **Revoke**
(`DELETE /api/assistant-lead-shares/:id`, owner only; `GET /api/assistant-lead-shares`
lists them).

### Agent placeholders

A local package often takes one folder setting, such as elevenlabs-mcp's
`ELEVENLABS_MCP_BASE_PATH`, which bounds the files it reads and the folder it writes
to. With one literal path every agent bound to the server shares that folder. Agent
placeholders give each agent its own folder instead:

| Placeholder           | Resolves to, for each bound agent                                          |
| --------------------- | -------------------------------------------------------------------------- |
| `{agent.workspace}`   | the agent's own workspace, `<data>/assistants/workspaces/<agent id>`       |
| `{agent.attachments}` | the attachments folder inside it, where chat attachments to the agent land |

On a Hermes agent `{agent.attachments}` is its folder of chat folders,
`<data>/assistants/chat-files/<agent id>` ([Hermes chat files](hermes-runtime.md#chat-files)),
with one folder per chat below it. An agent shared with users never gets it, since
each of its chats reads only its own files: a server that uses `{agent.attachments}`
is not compiled for such an agent, and its **Agent folders** card shows the agent as
unavailable.

- **Where.** In a local (stdio) server's settings (environment values), its arguments
  and its working directory. A value holds one placeholder, as the whole value or
  followed by a subfolder (`{agent.workspace}/voice`); an argument may also start with
  fixed text (`--output-dir={agent.workspace}/voice`). There are no other placeholders
  and no expressions: anything else in `{agent.…}` or `{session.…}`, a `.` or `..`
  folder, an empty folder name, a placeholder in the command, a URL or a header is
  refused with `400 MCP_SERVER_PLACEHOLDER`, the `field` and, for settings, their
  `names`.
- **Wizard.** The **Settings** step explains the placeholders under **How agent
  placeholders work**. A setting whose name looks like a path (`PATH`, `DIR`,
  `FOLDER`, `BASE`, `OUTPUT`, …) offers **Use agent workspace** and **Use agent
  attachments**; the working directory offers **Use the agent's workspace as working
  directory**. A wrong placeholder is named at its field before anything is sent.
- **One server per agent.** OpenClaw's `mcp.servers` is one list for the whole
  Gateway, without per-agent environment values. AgentPier therefore compiles a
  separate entry for every bound agent (members using the server through their lead
  included), named `<name>-<hash>` (the server's name cut
  to 21 characters and 8 hex characters of the server and agent ids), with that agent's
  folders filled in, and grants each agent only its own entry (`<name>-<hash>__*`).
  The agent's tools carry that prefix. Each entry starts its own process per session, as
  every stdio server does
  ([qualification](assistant-mcp-qualification.md#h-agent-placeholders-and-openclaw-2026103)).
- **Safety.** A resolved path is always inside the agent's own workspace (or a Hermes
  agent's own chat folders). Before every
  compile AgentPier checks the way there on disk: a symbolic link or a file in the way
  (for example a link the agent created in its workspace) means the agent gets no entry
  for this server, and the server is reported as skipped. Settings without
  placeholders, such as an API key, are passed to every entry unchanged and stay
  write-only. Agents' MCP servers run without nono, like every agent MCP server; the
  agent itself can already read and write its workspace, so a placeholder grants no
  shared folder.
- **Overview.** A saved server with placeholders shows an **Agent folders** card: per
  bound agent the resolved values and whether the agent's entry is _in use_ by the
  running Gateway, _applied with the next change or start_, _not started_ because a
  link or file blocks the folder, or unavailable because agents are not set up. The
  edit step shows a stored placeholder setting with its template; other values stay
  hidden.
- **Coding CLIs.** A CLI's MCP configuration is one file for every session of that
  CLI (and the shared CLI profile carries it to every account), so a per-session
  folder such as the session's working directory cannot be written into it; the CLIs'
  own references (`${…}`, `{env:…}`) differ per CLI and Codex holds them literally.
  A server with placeholders is therefore for agents only: the wizard disables the
  CLIs with the reason, and the API refuses the binding. Without a working directory a
  CLI starts a stdio server from its own session process, so a server that resolves
  relative paths against its working directory usually works in the session's
  project folder (not qualified by AgentPier's contracts).

Example, elevenlabs-mcp installed as a package from PyPI:

| Setting                    | Value                       |
| -------------------------- | --------------------------- |
| `ELEVENLABS_API_KEY`       | the key (secret, shared)    |
| `ELEVENLABS_MCP_BASE_PATH` | `{agent.attachments}/voice` |

Each bound agent then reads its input files from and writes generated audio to its
own `attachments/voice` folder. When an agent only needs the generated audio, not
files from its folder, `ELEVENLABS_MCP_OUTPUT_MODE=resources` returns the audio in the
tool result instead and needs no folder at all.

### Installing a server package

A local (stdio) server can come from an npm or PyPI package instead of an own command.
In **Connections › MCP servers** choose **Package from npm or PyPI** on the wizard's
**Source** step, then the **Registry** (npm or PyPI), the **Package** and a **Version**.
The package step names the publisher and source link as npm or PyPI state them, marked
"Link given by the publisher, not verified."; **More options** holds the PyPI
constraints and **Allow install scripts or source builds**. The version list is
read from the registry, newest first; prereleases are hidden unless **Show
prereleases** is on, deprecated npm versions are marked, and PyPI versions withdrawn
by their author are marked "withdrawn by its author" (yanked) and are not installed. An existing
server with an own command switches to a package on **Source and name → Change** in its
overview: its arguments and environment stay,
and the CLIs and agents keep running its own command until the install is ready, also
while the program choice waits and after a failed install (the overview then still shows
that command, for example for **Use own command**).

**Install** first resolves the complete dependency graph without running package code
(unless source builds are allowed for a PyPI package) and shows **Install this package?**
on the page; a saved server asks the same, or **Update this package?** for an update, in
a dialog. The confirmation shows the package, its integrity (for a PyPI package the number of files, for example
"3 files", and the file expected to be installed, "Expected: …"), the number of
packages in total and the **Program** it starts; nothing is installed before you
confirm with **Install**. The expected file is a forecast of the wheel the installer
picks, not a guarantee. A package that is built from source has no file yet: the
confirmation then says "Expected build from …" and "The program is chosen after the build." This
confirmation replaces the usual local-command confirmation, and it states that the
program runs with your user's rights in the CLIs and agents you choose.

AgentPier installs the frozen graph with its own pinned toolchain (Node for npm, uv
with CPython for PyPI) into `mcp-packages/installs/` in the data directory as a
background job, without install scripts. A data directory that is moved or copied
keeps its installs: the next start points their commands at the new folder
([backups](backups.md#moving-a-data-directory)). A package that needs install scripts or a
source build is refused with a hint until you tick **Allow install scripts or source
builds** for it; its code then runs during installation with your user's rights, so
allow it only for packages you trust. Only `registry.npmjs.org` (npm) and `pypi.org`
(PyPI, files from `files.pythonhosted.org`) are accepted anywhere in the graph; a
redirect to another host is refused, and so is a release whose integrity lists several
hashes. Behind a
TLS-intercepting proxy, uv trusts the CA set in `NODE_EXTRA_CA_CERTS` (see
[Installation](installation.md)). The job log
(**Installation log**) replaces the data directory and the home directory with
placeholders, and credentials in URLs are masked. npm and uv run without standard
input, in their own process group and with one shared limit for their output.

PyPI packages install from wheels into their own virtual environment with AgentPier's
CPython 3.14.7 and uv. A package that does not support Python 3.14 fails to install.
The frozen graph matches the platform it was resolved on; after a restore on another
platform, **Reinstall** can fail and an update resolves it again. Moving the data
directory leaves the toolchain's build settings pointing at the old path; source
builds then need the toolchain to be provisioned again.

**Source builds (PyPI).** A package that has no usable wheel installs only with
**Allow install scripts or source builds** ticked. The preview and the confirmation
already run the package's build code while the package is checked, with your user's
rights. The build uses the system compilers (`CC=cc`, `CXX=c++`); builds that need
Rust or other tools outside `/usr/bin` are not supported. Build tools that the build
fetches at build time (for example setuptools) come from PyPI outside the frozen,
hash-checked lock; the confirmation says so ("Build tools such as setuptools are then
downloaded from PyPI during the build; they are not part of the frozen, hash-checked
dependency list."). Because the program of a built package is only known after the
build, the confirmation does not name it yet. A source-only package whose build installs
several programs stops at _Choose program_: the package panel lists the programs, and
**Use this program** starts the chosen one without installing again. A preview that
fails names the reason instead of a log: dependency limits that no set of versions
satisfies are reported at the constraints field (for npm at the version), a release that
does not support the managed Python version is reported at the version, and any other
failure asks you to check the version or try again later. An `npm ci` install of an
already checked lock never reports unsatisfiable limits; its failure points to the log.

**Dependency constraints (PyPI only).** For a PyPI package you can enter up to 10
dependency constraints, one per line, each a PyPI package name with version limits
(for example `fastmcp<4`), at most 100 characters per line. They narrow the resolution
when the package is checked, installed or updated, for example to stay on a release
line a server still works with. The result is frozen with hashes as usual,
**Reinstall** uses the frozen list without resolving again, and an update keeps the
constraints unless you change them. URLs, paths, extras and markers are refused. npm
packages have no constraints field.

**Notes for servers.** The server runs with the environment you set; a `PATH` set on
the server that omits `/usr/bin` breaks the PyPI program's relocatable virtual
environment wrapper, because it needs `dirname` and `realpath`. A server may not find
tools the CLIs' `PATH` offers (for example `pandoc`): point it at them with an
environment value. Servers that store data next to their code (for example the npm
`server-memory`, which writes `memory.jsonl`) lose it when an update or reinstall
replaces the install directory; set the path the server offers for its data (for
`server-memory` `MEMORY_FILE_PATH`) to a folder of your own. Qualified servers are
listed in [MCP package qualification](mcp-package-qualification.md).

The form shows the status: _Installing…_, _Installed_, _Choose program_ (a build
installed several programs and waits for your choice), _Installation failed_ or
_Installation missing_ (the files of a ready install are gone or changed).
The status, the job and its log follow the [live channel](architecture.md#live-channel):
each log line and the job's end arrive as they happen, also for a job started in another
tab. Without the live channel they are read every 2 s while the tab is visible.

- **Bindings.** Until the package is ready, the controls for Coding CLIs and agents
  are locked for new bindings ("Coding CLIs and agents can be added once the package
  is installed."), and the CLIs and agents never receive a server whose package is not
  ready (reason "its package is not installed yet or is missing"); a server switching
  from an own command keeps running that command until then. Existing bindings stay. A missing install is removed from the CLIs' entries when AgentPier
  starts, before a session of that CLI, or with any MCP server change.
- **Update.** Choose the version in **New version**; **Check update** resolves it and
  shows the changes to the installed packages (_Added_, _Removed_, _Changed_ with old
  and new version, taken from the lock) before you confirm with **Update**. The new
  install is activated only after it succeeded; a failed update keeps the old install,
  which no cleanup removes while the switch runs. A new version whose only program has
  another name starts that program; the confirmation names the rename ("This version
  renamed the program … to …"), and a build that names its programs only after the
  install does the same without that notice.
- **Reinstall.** Installs exactly the stored lock again, for example after a failed
  install, a missing install or a restore on another computer.
- **Use own command.** Switches a packaged server back to an own command: the form
  then asks for the command, and saving removes the installed package.
  **Keep package** cancels the switch. Detaching is refused while an install runs.
  Deleting the server is allowed during a running install: AgentPier stops the
  running npm or uv process (with the scripts and builds it started) at once and
  removes the unfinished install. While a first install still downloads its Node.js or
  Python toolchain, that download completes before the install stops. Stopping
  AgentPier ends running installs the same way: a first install then shows as failed
  (**Reinstall** starts it again), and an update keeps the previous install.
- **Backups.** A backup contains the package record and its lock, not the installed
  files; after a restore the status is _Installation missing_ and **Reinstall**
  recreates the install from the lock.
- **Cleanup.** Removing a server (or switching it to an own command) deletes its
  installs and the bundled skills copied from them. Toolchain versions that no packaged server and no running install uses
  are removed from `toolchains/` in the data directory.
- **Audit.** A confirmed install (new server or switch to a package), update,
  reinstall and switch back to an own command are recorded on the server as
  `package.installed`, `package.updated`, `package.reinstalled` and
  `package.detached` with the registry, package name, version, the install-scripts
  choice and the dependency constraints (PyPI); never an argument, environment value or
  path. They are recorded when the change is accepted, so they do not say whether the
  background install succeeded (its status and log do). Choosing the program after a
  build is recorded as `package.activated` with the same details.

#### Bundled skills of a package

Some npm packages ship skills for the coding CLIs next to the server, for example a
`skills/<name>/SKILL.md` folder. Once an npm package is _Installed_, the wizard's
install step and the package panel list them under **Bundled skills**, read from the
install of the locked tarball: each skill's name, description and files, and
**Show SKILL.md** shows the skill's instructions as plain text for review. The
listing reads only names, sizes and `SKILL.md`; the other files are read when a skill
is installed. A folder with a link or a hard-linked file, a nested `node_modules`, plugin, Git or MCP configuration
(`.claude-plugin`, `.codex-plugin`, `.git`, `.mcp.json`), invalid `SKILL.md`
metadata or the size limits of an uploaded skill (1,000 files, 20 MiB) is not offered,
and neither is a skill name the package ships twice; all skills of one package
together are limited to 100 MiB and 5,000 files. PyPI packages are not searched.

Nothing is copied automatically. Tick the skills, choose the CLI profile in
**Install into CLI profile** and confirm **Install** after **Install selected skills**;
the confirmation warns that skill content comes from the package author and is not
checked. The copy goes into the same profile directory as
**CLIs and extensions › Extensions › Skills › Install skill** and an existing directory is never overwritten:
if one of the chosen skills' folders exists, none of them is copied. Installing a skill
this package already installed in that profile again changes nothing.
AgentPier owns the copy and ties it to the package version: an update (or reinstall)
replaces it with the skill of the installed version and removes it when that version
no longer ships it, and removing the server or switching it to an own command removes
it. AgentPier records a digest of every file it wrote (path, permissions, SHA-256) and
replaces or removes a copy only while it is still exactly that: a copy you edited,
extended, replaced or deleted is no longer owned, keeps your changes and then shows as
your own skill on **CLIs and extensions › Extensions › Skills**. The package's own code runs with your
user's rights (as an allowed install script, and as the server itself at any time),
so it can change the installed skill files before they are copied; review skills
before you install them, especially those of packages you trust less.

### MCP directory

**Settings › General › MCP directory › Search the MCP Registry** lets AgentPier search
the official [MCP Registry](https://registry.modelcontextprotocol.io) on demand (on by
default). The AgentPier server sends only the search term or the entry name to the
configured **Registry address** (under **Advanced**; `https://` only, `http://` only
for a registry on this computer, no credentials, query or fragment), keeps answers for
an hour in memory (failed answers for 429 or 5xx for one minute; changing the setting
empties it) and never syncs, prefetches or installs anything. Downloads stay on the
registry's origin, are limited in size and time out after 10 seconds. Entries are
checked and shortened before the browser sees them: unknown fields, icons and
publisher metadata are dropped, links must be `https://` or `http://`, and only npm and
PyPI packages with exact versions are offered. A directory listing is not a security
review. Before the first search the wizard's directory step offers a few popular
searches (github, filesystem, postgres, playwright); nothing is sent until one is
chosen. **Check status** in a server's details reloads its status and says when it was
checked; a server no CLI or agent uses yet has no status to read, and the line says so.

- `GET /api/mcp-directory/status` answers `{ enabled, host, reachable }`.
- `GET /api/mcp-directory/servers?search=&cursor=` answers `{ entries, nextCursor }`.
- `GET /api/mcp-directory/servers/:name` answers one entry's latest version,
  `404 MCP_DIRECTORY_NOT_FOUND` when the registry does not know it and
  `502 MCP_DIRECTORY_INVALID` when its data fails the checks.
- `GET /api/mcp-directory/updates` answers `{ updates }`, each `{ serverId, version }`
  for a newer version of the same package or `{ serverId, hint }` (`identifier` or
  `remote`); it answers no updates and asks nothing while the setting is off.

Search and entry answer `409 MCP_DIRECTORY_DISABLED` while the setting is off and
`503 MCP_DIRECTORY_UNAVAILABLE` when the registry cannot be reached, times out or
answers with an error, invalid JSON or too much data. Failures are logged with the code
and host, never with the search term.

On the wizard's Source step, **Search the directory** searches server names; the
default filter **Installable here** hides entries AgentPier cannot run (Docker/OCI,
NuGet, Cargo, MCPB), **All** shows them greyed with the reason. When the filter
hides every hit, the screen says so and offers **Show all**. An entry's detail
names its publisher namespace (the registry verified namespace and package ownership;
nobody reviewed the code), its status, its source link (given by the publisher, not
verified), how it runs and the settings it needs. **Use this server** only fills in the
setup; installing still needs **Install** and binding still needs **Connect**. A server
set up from the directory remembers that entry (name and version, part of backups);
when the MCP list opens, AgentPier asks the directory for at most 20 such servers and
shows **Update available** when a newer exact version of the same package is listed.
The package panel then pre-fills that version for **Check update**. A different
package or address is shown as a hint only.

#### Curated notes on known servers

A few servers have pitfalls their listing does not tell. For those, AgentPier shows
its own note, **Note from AgentPier**, in the directory detail and on the package step
(`web/features/mcp-servers/wizard/curated-hints.js`, copy in the `mcp-directory`
catalogs under `curated`). A note is keyed by the exact registry name and the exact
package (registry and name), never by a prefix, a case-folded or a similar name, so a
look-alike entry or package gets none. It is a hint for the owner, not a review and not
a setting: nothing is filled in or ticked for you. To add a note, add an entry with its
registry name and packages there and its title and points in both catalogs;
`tests/unit/mcp-curated-hints.test.js` checks the exact matching and the catalog
parity.

#### Managed REA

AgentPier can install [REA](https://github.com/morluto/rea) itself, with the analysis
tools it needs, instead of the manual path in the
[worked example](#worked-example-rea). The **REA** card sits with the other tools on
the dashboard and under **CLIs and extensions › Installation**, and ⌘K/Ctrl+K finds it as
**REA (reverse engineering)**. **Install**
(or **Manage** once REA is installed) opens the REA dialog; the directory note on REA
links there with **Install REA with AgentPier**.

![REA dialog with its components, sizes and the total](screenshots/rea-dialog.png)

**Components.** Each row shows its version and its download and installed size, and
the dialog adds up the total before anything is downloaded (about 752 MB download and
1.3 GB on disk with everything ticked):

| Component                                | Version                      | Download / installed |
| ---------------------------------------- | ---------------------------- | -------------------- |
| **REA Core** (always part of REA)        | `rea-agents` 6.8.0           | 82 MB / 163 MB       |
| **Ghidra with decompiler + Temurin JDK** | Ghidra 12.1.4, JDK 21.0.13+9 | 633 MB / 1.1 GB      |
| **Frida**                                | `frida` 17.23.2              | 36 MB / 94 MB        |

- REA Core is installed through the [package path](#installing-a-server-package) from
  `server/features/tools/rea-package-lock.json`, a lockfile that ships with AgentPier,
  with install scripts off. Its skill `reverse-engineer-anything` comes from the same
  package.
- Ghidra comes with a native decompiler, which REA requires. On macOS (Apple silicon,
  macOS 15 or newer) AgentPier downloads Homebrew's prebuilt Ghidra bottle straight
  from ghcr.io; `brew` never runs, and Homebrew's launcher scripts are not used. On
  Linux x64 it uses the official Ghidra zip. Intel Macs and Linux arm64 get no Ghidra
  yet; the row is disabled and names the reason. The JDK is Adoptium's Temurin build.
- Frida is the pinned N-API prebuild of the npm binding REA loads, placed into the
  installed package instead of running frida's install script. Ticking or unticking
  **Frida** reinstalls Core with or without it.

Every download is pinned with URL, size and SHA-256 per platform in
`server/features/tools/rea-manifest.js` (its comment records the day the pins were
checked) and verified before it is unpacked. Ghidra and the JDK live under
`<data dir>/clis/rea-ghidra` and `<data dir>/clis/rea-jdk`, links that switch
atomically to the version folders under `<data dir>/clis/.packages/`; REA's settings
and its own home are under `<data dir>/rea/`. To raise a pin, edit the manifest and,
for Core, run `node scripts/refresh-rea-lock.mjs`, which writes the lockfile only when
the registry's integrity for the pinned version equals the manifest's.

**Updates.** When an AgentPier release raises a pin, an installed REA follows at the
next server start, like the managed browser ([CLI updates](cli-updates.md)); **Update**
in the dialog starts it by hand while the card shows **Update available**. Running
sessions and agents never block an update: AgentPier cannot see a call in flight of a
session's REA, and an idle one does not need its files replaced. The update installs
the new version beside the old one (a new package install, new Ghidra and JDK version
folders); sessions started afterwards use it, while a session's REA started before
keeps running from the old folders until the session reloads its MCP servers. **Apply changes** installs a newly ticked component or removes an
unticked one, but never replaces one that is installed. Every installer run with
or without `--with-rea` also brings an installed Ghidra and JDK to their pins
([installation](installation.md)); the next server start then points
`GHIDRA_INSTALL_DIR` and `JAVA_HOME` at the new versions, also while REA is in use. A
running REA keeps its environment and its version folders; sessions started afterwards
use the new versions.

**Old version folders.** An update or a removal deletes an old version folder (of REA
Core's package install, Ghidra, the JDK or Craft Anything) only when no running process
uses it: AgentPier reads the process list with each process's command line and
environment (`/proc` on Linux, `ps -E` on macOS) and keeps a folder that one of them
names, such as the `GHIDRA_INSTALL_DIR` and `JAVA_HOME` of an idle REA. Craft Anything
reads Ghidra's and the JDK's paths from its config file only when it starts, so while
any Craft Anything server runs, no old Ghidra or JDK version is removed. A removal
keeps `<data dir>/rea` or `<data dir>/craft-anything` the same way while a running
server's environment names it. AgentPier looks again at every server start, after every
job and every five minutes while something is left (never while a job of REA or Craft
Anything runs), and removes the folder once its last process exited. Running processes
are never stopped for this. When the process list cannot be read, every old folder
stays until a later look succeeds.

**The MCP server row.** REA's row is named `rea`, or `rea-agentpier` (then
`rea-agentpier-2` and so on) when that name is taken: by a server in the central list
(for example one added from the directory, which stays as it is) or by an entry in
Claude Code's own configuration, in the canonical profile or a managed account's, such
as one another AgentPier instance wrote. That entry is left alone. The row is bound to
no coding CLI: a session gets REA only when it is granted (see
[Granted per session](#rea-and-craft-anything-per-session)); bind it to agents like any
server. Binding it to a CLI is refused (409). The MCP pages mark it as managed by
AgentPier and link to **Manage REA** instead of offering **Remove**: its name, command,
package and the environment keys AgentPier sets cannot be changed there, and those keys
show **managed by AgentPier**. You can still add your own environment keys; they
survive every component change. While a binding an earlier release set is still in
place (until the next server start removes it), the REA card under **CLIs and
extensions › Installation** and its row on the start page show **CLI error** with the
reason when that binding does not reach its CLI. Craft Anything's card does the same.

<a id="rea-and-craft-anything-per-session"></a>**Granted per session.** Earlier
releases bound REA and Craft Anything to Claude Code, so every Claude Code session
loaded their tool definitions whether it used them or not. Now each session is granted
them on its own, for Claude Code, Codex and OpenCode alike:

- **New session › Extensions › Reverse engineering** has a switch per installed tool,
  off for every new session (the dialog does not remember the last choice). The
  launch sends `toolAccess: ["rea", "craft-anything"]`.
- A running or stopped session changes its grant in **Reload & resume** (also ⌘K
  "<session> · REA and Craft Anything"): a switch saves the grant at once
  (`PUT /api/sessions/:id/tool-access`), and the reload attaches it.
- A task profile has the same choice under **Execution**, off by default; its
  sessions and pipeline stages get the tools it names.

![REA and Craft Anything switches under New session › Extensions](screenshots/launch-session-tools.png)

A granted tool reaches the session as an MCP server of that session only (Claude Code:
a `--plugin-dir` plugin; Codex: `-c mcp_servers.<name>`; OpenCode:
`OPENCODE_CONFIG_CONTENT`), named like its row. The CLI starts
`session-tool-main.js` with a private spec file in `<data dir>/session-tools/<session
id>`, which holds the row's command, arguments and environment, so no value of the row
appears on a command line. A sandboxed session is granted what the row runs. A grant
of a tool that is not installed is kept and attaches nothing until the tool is back.
Agents are not affected: they keep the rows they are bound to.

**Upgrade.** At the first server start of this release, before any session starts or
resumes, AgentPier removes the Claude Code binding of both rows and, with it,
AgentPier's `rea` and `craft-anything` entries in `~/.claude.json`; a managed Claude
Code account's copy follows at its next launch.
A `claude` started in a terminal outside AgentPier no longer has REA or Craft
Anything. Running sessions keep what they started with until they reload.

AgentPier starts REA with a controlled environment, so REA never reads or writes your
CLIs' own configuration: `HOME`, `TMPDIR`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`,
`XDG_DATA_HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point into
`<data dir>/rea/home`; `REA_MCP_INPUT_SCHEMA_PROFILE` is `compact`;
`GHIDRA_INSTALL_DIR` and `JAVA_HOME` point at the installed Ghidra and JDK (only while
that component is installed). Those keys, plus the four below, are locked.

**Your own tools.** AgentPier never downloads Hopper, IDA or JEB. If you have them, the
dialog's **Your own tools** section passes them to REA: **Hopper launcher path**
(`HOPPER_LAUNCHER_PATH`), **IDA MCP bridge configuration** (`REA_IDA_MCP_CONFIG`, an
absolute path), **JEB MCP URL** (`REA_JEB_MCP_URL`, http or https without credentials)
and **Analysis provider**, Ghidra or IDA (`REA_ANALYSIS_PROVIDER`; IDA needs the bridge
configuration). These settings can change while REA is in use.

**Skill copies.** AgentPier copies the skill `reverse-engineer-anything` into the skill
profile of every coding CLI, as any of them may be granted REA, with the ownership
tracking of [bundled skills](#bundled-skills-of-a-package), and removes its copies when
REA goes away; a copy you changed is kept. A skill folder of the same name that you
created yourself is left alone. A session without the grant still lists the skill but
has no REA tools; AgentPier therefore appends one line to each copy's `SKILL.md` (the
package's own file stays as shipped) that tells the agent to ask the owner for the
grant under Reload & resume. Copies made before that line existed get it at the next
server start.

**Removal.** **Uninstall REA** asks **Uninstall REA?** and then removes the MCP server
row, its skill copies, Ghidra, the JDK, Frida and `<data dir>/rea`. Running sessions
keep their REA until they reload; its folders go once it exited (see **Old version
folders**). Your own Hopper, IDA and JEB stay untouched. The confirmation says that
running sessions keep the tools until they reload. Uninstalling, removing Ghidra,
switching Frida and updating are never refused because a session or an agent has REA
running.

**Safety.** The dialog repeats REA's dual-use notes and asks you to confirm them before
the first install: REA's DISCLAIMER forbids circumventing DRM, license checks and
anti-cheat systems; open untrusted binaries only in a virtual machine or a separate
user account; only `morluto/rea` is the genuine REA.

**`rea setup` never runs.** It would write into the CLI files AgentPier manages.
Therefore `rea doctor` reports its `registration` and `skill` checks as
`config_drift`; that is expected and not an error. With the row's environment,
`rea doctor --provider ghidra` reports `healthy` once Ghidra is installed.

**Shared with Craft Anything.** Ghidra and the JDK are shared with
[Craft Anything](#managed-craft-anything): they stay installed while either tool wants
them, and removing REA keeps them when Craft Anything still does.

**Sandbox.** REA does not work in a nono-sandboxed session: Ghidra decompilation fails
there and the setuid `ps` cannot run. Use REA in an unsandboxed session; see
[sandboxed sessions](sandbox.md#tools-that-do-not-run-sandboxed) for what was tested.

#### Managed Craft Anything

Rebuilds that AgentPier supervises itself are described in [Craft Anything](craft.md).

AgentPier can also install [Craft Anything](https://github.com/storytold/craft-anything)
(early alpha, MIT or Apache-2.0), a second tool that gives the coding CLIs
evidence-based analysis tools for shipped software. The **Craft Anything** card sits
beside REA on the dashboard and under **CLIs and extensions › Installation**.
**Install** (or **Manage** once it is installed) opens its dialog.

![Craft Anything dialog with its components, deep mode switch and responsible-use notes](screenshots/craft-anything-dialog.png)

**Components.** Craft Anything is pinned to release 0.6.0, one archive per platform in
`server/features/tools/craft-manifest.js` (URL, size and SHA-256, checked on
2026-11-10 and verified before unpacking). The dialog lists:

| Component                                   | Version                      | Download / installed |
| ------------------------------------------- | ---------------------------- | -------------------- |
| **Craft Anything** (macOS, always included) | 0.6.0                        | 27 MB / 66 MB        |
| **Craft Anything** (Linux x64)              | 0.6.0                        | 69 MB / 35 MB        |
| **Craft Anything** (Linux arm64)            | 0.6.0                        | 66 MB / 29 MB        |
| **Ghidra with decompiler + Temurin JDK**    | Ghidra 12.1.4, JDK 21.0.13+9 | 633 MB / 1.1 GB      |

macOS gets one universal build for Apple silicon and Intel; Linux x64 and arm64 each get
their own. The Linux archives also hold a GUI binary, which AgentPier deletes after
unpacking. Ghidra is the same optional component as in [managed REA](#managed-rea),
with the same limits: it is not available on Intel Macs or on Linux arm64, where the
row is disabled and names the reason and Craft Anything still installs. Clean room
never needs Ghidra, so a first install leaves it unticked, unless REA's Ghidra is
already installed: then it is ticked and marked **Shared with REA**. An installed,
current Ghidra downloads nothing, so both dialogs leave it out of the total.

**Ghidra and the JDK are shared with REA.** Both tools use the same copies under
`<data dir>/clis/rea-ghidra` and `<data dir>/clis/rea-jdk`; installing one tool when
the other has already installed them downloads nothing. They stay while either tool
wants them, and they are removed only when neither does. An update installs new Ghidra and
JDK versions beside the old ones; a version a running process still uses stays until it
exits ([old version folders](#managed-rea)). An update is not applied while a
Craft Anything [rebuild](craft.md#storage-and-removal) runs. The jobs of the two tools never run at the
same time: the second one is refused until the first has finished.

**Restricted sessions.** The MCP server row runs AgentPier's swap proxy (see
**Updates**), which starts
`craft-anything-cli mcp --restricted --allow-web --allow-capture` plus `--clean-room`
or `--deep`. `--restricted` makes Craft Anything refuse every tool that runs target
code, acts on the machine or needs consent (`rebuild_start`, `rebuild_question_ask`,
the run, Frida and adb tools) before it reads its own settings, so an agent that calls
`settings_set ask_before_running false` cannot lift it. This server therefore never runs
the code it examines and never starts a rebuild. Rebuilds run through AgentPier's own
[Craft Anything page](craft.md), which sessions reach with
[`craft_rebuild_start`](#starting-rebuilds-from-sessions). **Deep mode for sessions** in the
dialog switches between **clean room** (the default: nothing inside a target is read,
only tools that work from outside) and **deep** (sessions may also look inside a
target, for example decompile it with Ghidra). Changing it rewrites the row's flag.

**Config ownership.** The row's environment sets `CRAFT_ANYTHING_CONFIG_DIR` to
`<data dir>/craft-anything/sessions` and `CRAFT_ANYTHING_NO_KEYCHAIN` to `1`; both are
locked like REA's keys. AgentPier owns these keys of `config.toml` there and rewrites
them at every apply, update and server start, so an agent's `settings_set` does not
last: `auto_mode = false`, `deep_mode = false`, and `engines.ghidra.install_dir` and
`java_home`. Other keys Craft Anything writes stay. With Ghidra installed they point at
the shared Ghidra and JDK. Without it `install_dir` is `<data dir>/craft-anything/no-ghidra`,
a small executable script that prints that Ghidra is not installed and where to install
it, and `java_home` is removed. Craft Anything otherwise searches the home folder (on
macOS also Desktop and Downloads) for a Ghidra and hangs for minutes.

**The MCP server row and the skill.** The row is named `craft-anything`, or
`craft-anything-agentpier` when that name is taken (in the central list or in Claude
Code's own configuration, as for [REA's row](#managed-rea)), and is bound to no coding CLI:
sessions are [granted it](#rea-and-craft-anything-per-session) like REA; bind it to
agents like any server. The MCP pages mark it as managed by AgentPier and link to
**Manage** on the Craft Anything card instead of offering **Remove**. AgentPier copies
the skill `craft-anything` into the skill profile of every coding CLI, with the
ownership tracking and the rules of [REA's skill copies](#managed-rea): a copy you
changed, or a skill of that name you made yourself, is kept. The skill tells agents
that only sessions granted Craft Anything have its tools and to ask you for the grant
when they are missing. An AgentPier release that ships a changed skill replaces the copies it
owns at the next sync. The skill tells agents that in clean room the tools that look
inside a target, such as `core_target_open`, are not listed, and to ask you for **Deep
mode for sessions** when a question needs it.

**Updates.** A newer pin installed by a new AgentPier release is applied at the next
server start, unless a rebuild runs or starts; then the card shows **Update available**
and **Update** in the dialog applies it ([CLI updates](cli-updates.md)). A session's or
an agent's Craft Anything server never blocks an update: the new version is installed
beside the old one under `<data dir>/clis/.packages/`.

**Swapping the server in running sessions.** The row's command is AgentPier's Node
running `server/features/tools/mcp-swap-proxy-main.js` with
`<data dir>/craft-anything/server.json` and the session mode (`clean-room` or `deep`).
`server.json` names the Craft Anything command, the arguments of each mode and the
environment. The proxy owns the session's stdio connection, starts that server with
its mode's arguments and passes every message through. When an update rewrites
`server.json` with another command (a new version), each running proxy notices it
within a second, starts the new server beside the old one and repeats the session's
`initialize` handshake. From then on new calls go to the new server, while the old
one finishes the calls it has (cancellations still reach it, for at most ten minutes)
and then stops with its process group. When the tool list differs, the proxy sends
the client `notifications/tools/list_changed` (its `initialize` answer announces
`listChanged`); Claude Code reloads the list then, and a client that ignores the
notification keeps its list while calls of the same names reach the new server.
Changing **Deep mode for sessions** never swaps a running session: the row's mode
changes, so sessions started afterwards get the new mode, and running sessions keep
theirs. Requests the server sends the client (roots, sampling, elicitation) get ids
of the proxy's own, so the old and new server's ids never mix up, and no call is
answered twice. A new server that does not start leaves the old one running; the
dialog then says **Running sessions could not switch to the installed version and
keep their previous one. They try again with the next update.** When the server stops
unexpectedly, the calls in flight fail with "The MCP server stopped unexpectedly;
AgentPier restarted it. Retry the call." and the proxy restarts it once with the same
handshake (after a swap that is running, never beside it); a second crash within a
minute ends the proxy, so the client shows the server as failed. Each proxy keeps
`<data dir>/craft-anything/proxies/<pid>.json` with the command it runs and a failed
switch. The old version folder goes as soon as the swapped server exited
([old version folders](#managed-rea)). A session started before this proxy existed
runs Craft Anything directly and keeps its version until it reloads its MCP servers;
the dialog then says **Running sessions keep using version 0.5.0 until they reload.**
A running proxy also keeps the AgentPier release it started from until the session
reloads; **Delete old versions** lists that session as holding the release and
[migrates](installation.md#migrate-sessions) it like the others.

**Removal.** **Remove Craft Anything** asks **Remove Craft Anything?** and removes the MCP
server row, the skill copies, the CLI and `<data dir>/craft-anything`, and Ghidra with
the JDK unless REA still wants them. It is refused only while a
[rebuild](craft.md#storage-and-removal) runs or starts: "A rebuild is running with
Craft Anything. Wait for it to finish or pause it before you remove, change or update
Craft Anything or its components." Running sessions keep the tools until they reload,
as the confirmation says; the folders a session's server still runs go once it exited. The rebuild list lives in
`<data dir>/craft-rebuilds` and stays.

**Install and API.** The installer option `--with-craft-anything` leaves a request that
the server applies at its next start, Ghidra included
([installation](installation.md)). The owner-only routes are `GET /api/craft-anything`
(state), `POST /api/craft-anything` (apply, 202), `POST /api/craft-anything/update` and
`DELETE /api/craft-anything`; the job is pushed on the live topic
`job.craft-anything:current` ([architecture](architecture.md#live-channel)).

**Safety.** Use Craft Anything only on software you own or are allowed to examine, and
never to bypass DRM, logins or anti-cheat systems. The dialog repeats this and asks you
to confirm before the first install.

#### Worked example: REA

[REA](https://github.com/morluto/rea) ("Reverse Engineer Anything", MIT) is listed as
`io.github.morluto/rea` and runs as the npm package `rea-agents` with the argument
`mcp` over stdio, about 172 tools. The simpler way is the [managed REA](#managed-rea),
which installs Ghidra, a JDK and Frida with it. To set REA up yourself instead, search
the directory for `rea`, open **REA** and check the note before **Use this server**:

- **Dual use.** REA analyzes programs and running processes. Its disclaimer forbids
  circumventing DRM, license checks or anti-cheat; use it only on software you may
  analyze.
- **Genuine copies only.** Only `morluto/rea` on GitHub and the npm package
  `rea-agents` published by morluto are genuine; trojaned copies circulate under
  similar names. Compare the namespace in the detail and the publisher on the package
  step.
- **Install scripts.** Its optional dependency `frida` runs an install script, so the
  install is refused until you tick **Allow install scripts or source builds** under
  **More options** on the package step.
- **Tool catalog size.** The tool list is about 496 KB. On the settings step add
  `REA_MCP_INPUT_SCHEMA_PROFILE` with the value `compact` to cut it to about 290 KB.
- **Bring your own analysers.** A server you set up yourself gets no Ghidra or JDK from
  AgentPier; install Ghidra 12.1 with its native decompiler and JDK 21 or newer
  yourself and add `GHIDRA_INSTALL_DIR` and `JAVA_HOME`.
- **No sandbox.** In a nono-sandboxed session Ghidra decompilation and the setuid `ps`
  fail, and LLDB and Frida attach need an unsandboxed session too. Use REA in an
  unsandboxed session; see
  [sandboxed sessions](sandbox.md#tools-that-do-not-run-sandboxed).
- **Do not run `rea setup`.** REA's own setup command writes into the CLI configuration
  files that AgentPier manages. Set it up through the wizard and bind it with
  **Connect** instead.
