<a id="github-zugänge-für-agenten"></a>

# GitHub connections for agents

Under **Connections › GitHub connections** (the old address `/settings/github` leads there) each token is saved with its HTTPS host, for example `github.com`, `company.ghe.com` or your own GitHub Enterprise Server host. Several profiles may use the same host. Exactly one profile per host is marked **Default for agents**; the first profile on a host takes that role automatically. Each profile's details show **Used by**: the agents with their level (an agent has at most one GitHub access, so adding it there replaces the one it has), the projects cloned with it and the running coding sessions. A failed token check, an expired token or missing scopes count as a problem in the list and in the **Connections** hint of the sidebar **Menu**.

<a id="auswahl-beim-sitzungsstart"></a>

## Selection at session start

New Codex, Claude Code and OpenCode sessions receive the default connection of every supported host. When the working directory lies in a project cloned with AgentPier, the connection chosen at clone time wins for the repository's original host. With nested projects the nearest project applies. A token profile that has since moved to another host does not override a different host's assignment. Login sessions only sign a CLI in and receive no GitHub access.

<a id="shell-sessions"></a>

Shell sessions are the owner's own terminal and change less. `gh`, `GH_CONFIG_DIR` and token variables such as `GH_TOKEN` stay as the owner set them, so `gh` in a shell keeps the owner's own login. Only git gets the AgentPier helper, and only for the hosts with a selected profile (and their gist hosts); it finds the session's files through a `--session <folder>` argument instead of `GH_CONFIG_DIR`. Every other host keeps the owner's own git helpers, `gh auth git-credential` included. A shell without a selected profile gets no changes at all.

The selected profile IDs stay with the session. A changed default applies to new sessions; token rotation and deletion also update the configuration of sessions that already run. A deleted profile, or one moved to another host, is disabled there: AgentPier writes a fixed invalid placeholder for that host so that `gh` cannot silently fall back to another login from the system keychain, and the git credential helper answers with an explanation instead of a token (see [Helper messages](#helper-messages)). A profile added afterwards has a new ID, so a running session uses it only after a reload.

Without a selected connection — no default for agents and no project assignment — `GH_CONFIG_DIR` still points to the session configuration with an empty `hosts.yml`: `gh` is signed out in the session and does not use the owner's own login. git then gets no AgentPier helper and keeps asking the owner's own helpers for every host.

<a id="stable-helper"></a>

### The helper across updates

git starts the helper through the `GIT_CONFIG_*` values a session received at its start, and a running process keeps those values. An installed AgentPier therefore starts the helper through the install root's `current` link, for example `~/.local/share/agentpier-app/current/bin/node ~/.local/share/agentpier-app/current/server/github-credentials.js --git-credential`. Every update moves `current` to the release it activates, and release cleanup never removes the active release, so the helper and its Node runtime always come from the active release; the session files it reads keep their format across releases. A source checkout keeps its own Node and repository paths, because no update replaces them.

Rolling back to a release from before this change keeps running sessions working, but sessions started under that release again name their own release directory and get no `gist.<host>` helper entries; `gist.<host>` then falls back to the owner's own git helpers.

Sessions started by an earlier release still name their own release directory. While such a session runs, its terminal launcher runs from that release, so release cleanup lists the release as in use and keeps it. Reloading the session — also the reload that moves sessions off an old release before cleanup — switches it to the stable path. If such a release is removed anyway, git stops with `told us to quit` for that host; reload the session.

<a id="verwendung"></a>

## Usage

In the project the agent can for example run:

```sh
gh pr list
gh issue list
git fetch
git push
```

For an explicitly chosen Enterprise host:

```sh
gh api --hostname company.ghe.com user
gh repo view company.ghe.com/team/project
```

What is actually possible depends on the permissions of the saved token. AgentPier does not extend them. It sets no shared `GH_TOKEN` or `GH_ENTERPRISE_TOKEN` variables that could mask different host connections, and no forced `GH_HOST` or `GH_REPO`. git gets its own helper only for the configured HTTPS hosts and their gist hosts; the global git configuration is kept.

For a selected host, AgentPier replaces the helper list of `credential.https://<host>.helper` and `credential.https://gist.<host>.helper` through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`. The owner's own helpers such as `osxkeychain` or `gh auth git-credential` are deliberately not asked for these hosts, so no other account steps in, and `gh auth git-credential` from a global `~/.gitconfig` cannot fail silently against the session's gh folder. `gist.<host>` uses the token of the host's selected profile. After the AgentPier helper follows a second entry that only reports `quit=1`. git asks it only when the AgentPier helper returned no token or could not start, and then stops at once instead of waiting for a user name in the agent's terminal. A global `credential.interactive=false` or `GIT_TERMINAL_PROMPT=0` would also switch off prompts for other hosts, and git ignores the URL-scoped `credential.<url>.interactive`.

The helper reads the git credential protocol as git 2.46 and later sends it: multi-valued attributes such as `capability[]` and `wwwauth[]` are skipped and no capabilities are announced; duplicate single attributes such as `host` or `protocol` reject the request. The helper starts through `server/github-credentials.js` and loads only Node built-ins and small local modules, no npm packages.

### Tickets

A project's **Tickets** tab reads the repository's open issues with the token profile selected for the host of its `origin` remote, and on a start adds the project's "in progress" label and a comment that names AgentPier but carries no address. Listing needs **Issues: read**; the write-back needs **Issues: write** (fine-grained token) or the `repo` scope (classic token; `public_repo` for public repositories). Without write access the start still succeeds and the ticket shows **Write-back failed**. [Ticket sequences](ticket-sources.md#ticket-sequences) use the same profile to find, watch and merge pull requests and to close the issue when its pull request merged; they also need **Pull requests: read and write**, **Contents: write** (merge and push) and **Checks** and **Commit statuses: read** (fine-grained), or `repo` (classic); see [GitHub permissions](ticket-sources.md#github-permissions). [Label rules](ticket-sources.md#label-rules) read the open issues with the same profile on the server, every 10 minutes, and add labelled ones to the sequence. See [Ticket sources](ticket-sources.md).

<a id="ssh-remotes"></a>

### SSH remotes

Tokens apply to HTTPS only. A project whose `origin` is an SSH remote (`git@github.com:owner/repo.git` or `ssh://…`) authenticates with the owner's SSH keys, and the session's GitHub profile does not take part. The session footer names the session's GitHub profiles and shows a hint when the project remote uses SSH. To use the token, switch the remote to HTTPS, for example `git remote set-url origin https://github.com/owner/repo.git`. `gh` itself uses the token for API calls either way.

<a id="helper-messages"></a>

### Helper messages

When the helper has no token for a request, it writes one line to git's error output before git stops, in the form `AgentPier GitHub access: <cause> — <fix>`. The messages are diagnostic output and stay in English:

| Cause                                                                       | Fix                                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| the process is not an AgentPier session (`GH_CONFIG_DIR` is not set)        | start or reload the session in AgentPier                                       |
| the session folder is missing, or its `selection.json` is unreadable        | reload the session                                                             |
| no GitHub profile is selected for the host in this session                  | mark a profile as default for agents or assign one to the project, then reload |
| the session's `hosts.yml` cannot be read                                    | reload the session                                                             |
| the profile for the host was removed, moved to another host or has no token | save a token for the host, then reload the session                             |

git never prompts for a user name in these cases.

For a connection whose token is in the [key vault](#github-tokens-in-the-key-vault), git does not use this helper; when the broker answers 401, git stops with `told us to quit` instead, and the quit helper's comment names this guide.

<a id="commit-identität-pro-token"></a>

### Commit identity per token

A token profile can optionally save a **commit name** and a **commit email**. Fill in or clear both fields together. They are git's author and committer details; the GitHub account and its permissions are still determined by the token alone.

When a coding session starts or reloads, AgentPier uses the identity of the connection assigned to the project. Without a project assignment it is used only when exactly one host connection is selected. With several hosts the existing git identity is kept instead of picking a connection arbitrarily. Empty identity fields also leave the existing git settings unchanged.

Each profile in the list shows its commit identity, or **Not set · git keeps its own identity** when the fields are empty.

The identity applies to git processes inside this session, also after a directory change. To work under another identity, start a session in the project assigned to it. Global and local git configuration files are not changed. Changes to the name or email apply at the next session start or reload; plain token rotation keeps the saved identity.

<a id="token-check"></a>

## Token check

**Check** next to a profile calls the host's API with the saved token from the AgentPier server: `GET https://api.github.com/user` for github.com, `https://api.<tenant>.ghe.com/user` for GitHub Enterprise Cloud with data residency and `https://<host>/api/v3/user` for GitHub Enterprise Server. The list then shows:

- the state: **Token valid**, **Token expires soon** (within seven days), **Token expired**, **Token rejected** or **Check failed** with the reason (unreachable host, rate limit, denied access);
- the GitHub login the token belongs to;
- the token type by its documented prefix: classic (`ghp_`), fine-grained (`github_pat_`), OAuth (`gho_`) or GitHub App (`ghu_`, `ghs_`);
- the scopes of a classic token from GitHub's `X-OAuth-Scopes` header, folded behind their count (for example **20 scopes**) until opened; fine-grained tokens have per-repository permissions that GitHub does not report here;
- the expiry date from the `github-authentication-token-expiration` header, or **No expiry date**;
- SAML SSO: for up to five projects cloned with this profile, AgentPier asks GitHub for the repository. When an organization answers with `X-GitHub-SSO: required`, the list names the organization and links to GitHub's authorization page for the token.

The token never appears in the response, the list or logs; only these results are saved with the profile. A new token or host clears the last result.

Once a day the server checks every saved token whose last check is older than a day, beginning a few minutes after start. When a token turns invalid, expires or comes within seven days of expiry, the list shows it and the owner receives the **Check GitHub token** [notification](notifications.md); an unchanged state is not announced again. Opening the notification opens **GitHub connections**.

<a id="private-dateien"></a>

## Private files

The generated files live under `github-sessions/<AgentPier session ID>/` in the data directory:

- `config.yml`: native schema with `version: 1`, so `gh` migrates no old configuration and asks no extra questions for it. When the server's own copy of the selection (see below) is damaged, or missing for a folder without a session record, AgentPier replaces the file with a value without an object root, which every `gh` version rejects as an invalid configuration, and then removes every token from `hosts.yml`.
- `hosts.yml`: host assignment and token; JSON-compatible YAML, mode 0600. For a connection whose token is in the [key vault](#github-tokens-in-the-key-vault) it holds the session's access token for the broker instead.
- `selection.json`: selected profile IDs and hosts, without tokens. Only the session's git helper reads it.

The selection the server acts on is kept outside that folder, in `github-selections/<AgentPier session ID>.json`, which no session is granted. When a connection is created, rotated or removed, and at every start, AgentPier writes each folder's `hosts.yml` from that copy only, never from the folder's `selection.json`: a sandboxed session may write its own folder, and a selection written there cannot make it receive another connection's token. A damaged copy is never rebuilt. Only a session folder without any copy, from before this copy existed, gets the selection a launch in its session's folder would get now, taken from the session record and kept from then on; a folder without a session record has its tokens removed until it is prepared again (an agent's shell folder is prepared again when its configuration is compiled, a session with a reload).

The folders are 0700. Tokens do not appear in process arguments, session metadata or API responses. A web service restart keeps the assignment and synchronizes the saved tokens again. The helper only reads these files and writes to no credential manager.

`GH_CONFIG_DIR` separates the configuration files. It is no operating-system isolation: programs of the same user keep that user's file permissions, and native `gh` calls for entirely different, unconfigured hosts can still use an existing keychain login.

The GitHub CLI supports only hosts without their own port here. API aliases of `github.com` or `ghe.com` are not passed on as independent hosts, because `gh` normalizes them. Such existing profiles stay available for direct HTTPS clones.

Sandboxed sessions get read access to the install root's `current` link and its `releases/` directory, so the helper still starts after an update; see [sandbox grants](sandbox.md#the-grant-model).

<a id="github-tokens-in-the-key-vault"></a>

## GitHub tokens in the key vault

With the [SSH key vault](ssh-access.md#ssh-key-vault) set up, AgentPier moves each connection's token into the vault at its next start ([GitHub tokens in the vault](ssh-access.md#github-tokens-in-the-vault)). Sessions, agents and the server then use the token through a **broker** in the AgentPier server, and the vault adds the token to every request that needs it. No session, agent or other process of your user can read the token from AgentPier's files or the vault any more; copies made before the move may persist ([earlier copies](#earlier-copies)). Under **Connections › GitHub connections** each connection then says "Token in the key vault.", or, when the vault names one, why its token is still a readable file, or "Token is no longer in the key vault. Edit the connection and enter the token again." when the vault does not hold its records. The design is recorded in [ADR 0012](adr/0012-github-tokens-in-the-vault.md).

Each session or agent proves itself to the broker with an **access token**, a random value AgentPier makes for it that is no GitHub secret. It is valid only for the connections selected for that session or agent.

- **git.** For each host whose token is in the vault and its `gist.<host>`, the session's git configuration sends HTTPS through the broker as a proxy on `127.0.0.1` (`http.https://<host>/.proxy`, with the access token as the proxy password), trusts the broker's own certificate authority for that host (`http.https://<host>/.sslCAInfo`), clears the owner's credential helpers and adds only the quit helper. It also clears the helpers for the proxy's address (`credential.http://127.0.0.1:<port>.helper`), because git would otherwise hand the access token to the owner's global helper (keychain or `~/.git-credentials`). Other remotes keep the owner's setup. When the session inherits `GIT_SSL_CAINFO`, which git prefers to the host-scoped setting, the session gets `ca-bundle.pem` in its folder with the inherited certificates and the broker's (written under a fresh temporary name and renamed into place, so a link left in the folder is replaced, never followed), and the variable names that bundle; git then trusts the broker's authority for every host. The broker speaks HTTP/1.1 only and allows at most 32 open connections per session; `git fetch --jobs` or `submodule.fetchJobs` above about 16 can hit that limit, and git does not retry.
- **`NO_PROXY`.** A session that inherits `NO_PROXY` or `no_proxy` naming a GitHub host sends git for that host past the broker, and git then fails the certificate check, also for public repositories. Do not list GitHub hosts in `NO_PROXY` for AgentPier; AgentPier's own clone ignores the variable, sessions keep it for their other tools.
- **gh.** `config.yml` sets `http_unix_socket` to the session's own socket (under `~/.agentpier-gh/`), and `hosts.yml` holds the access token. `gh` sends every request over that socket; the broker adds the token for the session's hosts in the vault, passes the session's hosts whose token is a file on with that token, and sends requests for other hosts (download links and the like) on without any credential. A sandboxed session reaches only its own hosts and GitHub's download hosts that way. A shell session keeps the owner's `gh`.
- **A rejected token.** When GitHub answers 401 to a git request with the token (the token expired or was revoked), AgentPier marks the connection and sends its git requests on without the token: public repositories keep working, and a private one fails at once with git's `told us to quit` instead of asking for a password. A successful **Check** (or the daily check) or a new token ends this. The mark is kept in memory only: after a restart the first 401 sets it again. `gh` and the MCP server get GitHub's 401 as it is.
- **Running sessions.** A session started before its connection moved has no GitHub access until it is reloaded, and so does a session whose connection changes between file and vault while it runs. A new token for a connection in the vault reaches running sessions at once. Sessions keep working across an AgentPier restart, unless the broker's port is taken by then; the log then says that running sessions need a reload.
- **Vault down.** git and `gh` get "The key vault is not reachable." for hosts in the vault; nothing falls back to a file.
- **Broker not running.** A broker that cannot start with AgentPier is tried again after 5 seconds, 30 seconds, 2 minutes and 10 minutes. Until it runs, cloning with a connection in the vault fails with "The key vault's GitHub access is not available right now. Please try again later." and sessions start without their connections in the vault; reload them once it runs. Agents get their access again when it starts.
- **Sandboxed sessions** are granted read access to the certificate authority file (or the bundle), their own gh socket and, with `--open-port`, the broker's port ([sandbox grants](sandbox.md#github-connections-in-the-key-vault)).
- **Agents.** An agent shell gets the same git and `gh` wiring through its `shell-env.sh`. A Hermes agent gets these variables in its gateway's environment instead, so every process of that gateway has them, the access token in the proxy URL included ([Hermes work folder](hermes-runtime.md#work-folder)). The agents' GitHub MCP server talks to the broker as if it were a GitHub Enterprise Server (`GITHUB_HOST=http://127.0.0.1:<port>`) with its access token, one per connection and level. The **Read** level keeps its push refusal and the MCP server's `--read-only`; the broker itself does not limit what a token may do.
- **The server's own calls** (the token check, repository search, tickets and pull requests, cloning a project) use the token through the vault as well.

A token stays a file when the vault cannot reach the host or verify its certificate, when the host is not a full host name on port 443 (a port of its own, an IP address, a single-label name, a trailing dot or `localhost`; the connection then says "Token is a readable file: the key vault's GitHub access serves only a full host name on port 443." and works as in file mode), and for the other reasons the [vault guide](ssh-access.md#github-tokens-in-the-vault) lists. Any process of your user can still use the connections through the broker; the token becomes unreadable, not unusable ([ADR 0012, limits](adr/0012-github-tokens-in-the-vault.md#limits)).

<a id="restore-onto-another-vault"></a>

**Restore onto another vault.** A backup carries a moved connection's references, not its token. Restored onto another computer, another vault instance or into file mode, the connection shows "Token is no longer in the key vault. Edit the connection and enter the token again."; edit the connection and enter the token again ([backups](backups.md#tokens-in-the-key-vault)).

<a id="earlier-copies"></a>

**Earlier copies.** The token was readable before the move. It may still be in earlier backups, update snapshots, the agent runtimes' own recovery copies and shell history, which AgentPier does not rewrite ([the list](ssh-access.md#github-tokens-in-the-vault)). Renew the token on GitHub after the move if that matters.

<a id="installation-und-prüfung"></a>

## Installation and tests

Under **Your tools → GitHub CLI** the official `cli/cli` release for macOS or Linux on x64/ARM64 can be installed. AgentPier verifies the release checksum, limits the download and unpacked size and takes over only the binary and the license. A version check and atomic activation in the private `clis/gh/` directory follow. Existing installations take precedence; npm and sudo are not needed for `gh`.

Installer tests use temporary release archives. Credential tests cover host and project selection, rotation and removal, file permissions and symlinks, helper messages, gist hosts and a session that keeps its credentials after a simulated release switch and cleanup. A real `gh auth token` and `git credential fill` additionally check the generated configuration with an isolated HOME, test tokens and blocked network; no real GitHub account is contacted. `git credential fill` receives the `capability[]` and `wwwauth[]` lines of current git versions, and a recorded `GIT_ASKPASS` proves that git requests no input for revoked connections or a helper that cannot start. The token check runs against a local fake GitHub API.

Sources: [GitHub CLI environment](https://cli.github.com/manual/gh_help_environment), [GitHub CLI login](https://cli.github.com/manual/gh_auth_login), [git credential protocol](https://git-scm.com/docs/gitcredentials), [GitHub REST API authentication](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api), [SAML SSO and the REST API](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api#using-personal-access-tokens), [official release configuration](https://github.com/cli/cli/blob/trunk/.goreleaser.yml).

<a id="permanent-agents"></a>

## Permanent agents

Permanent agents use these token profiles too (in vault mode through the broker, see [GitHub tokens in the key vault](#github-tokens-in-the-key-vault)): in an agent's **Access** tab, **GitHub** chooses the level (**Read** or **Read and write**) and a profile, preselected with the **Default for agents**. The agent then gets the official GitHub MCP server with that profile and, with shell access, its own folder `github-sessions/agent-<agent-id>/` in the same layout as a session, so `gh` and `git` in its commands use this profile instead of the owner's login. Its git helper is started with `--session` and that folder, like an owner shell's. Rotation and deletion work there the same way. At the **Read** level, `git push` to the profile's host is refused with a message naming the level; fetch, clone and pull keep working. This is best effort: the agent runs as the owner, other git configuration can bypass it, and `gh` keeps everything the token allows. Only a token without write permissions enforces **Read** on GitHub itself. Details are in [GitHub for agents](assistant-gateway.md#github-for-agents).
