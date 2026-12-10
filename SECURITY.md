# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's
[Report a vulnerability](https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/security/advisories/new)
form. Do not disclose an unpatched vulnerability in a public issue or pull request.

Include the affected version, platform, a minimal reproduction using synthetic
data, the expected boundary and the observed impact. Never send live tokens,
passwords, private keys or a copy of your real AgentPier data directory. Redact
logs and screenshots. Coordinate public disclosure through the private report.

This is a community-maintained project without a guaranteed response-time SLA.

## Supported versions

Security fixes target the latest released version on the main development line,
currently 2.x. After 2.0.0, the 1.x line receives no further fixes, including
security fixes. Older releases do not have a separate long-term support commitment. Update before
testing whether an issue is still present, when doing so is safe for your setup.

## Deployment model

AgentPier is a trusted local workspace for coding tools. Its CLIs execute as the
server's OS user. The web login, host/origin validation, account-scoped credentials
and private runtime files protect specific boundaries; they do not isolate
mutually untrusted operating-system users or malicious local software.

Optional agents run a pinned OpenClaw Gateway as the same OS user. An agent with
shell access runs commands unconfined, with that user's logins, files and keys; the
nono sandbox applies to CLI sessions only, and it confines against accident, not
against intent ([what a sandboxed session can still reach](docs/sandbox.md#known-limitations)). Of the folders all sessions share in the data
directory, a sandboxed session is granted only its own part, and AgentPier's own git
calls run no hook for a read and run a repository's own filter programs inside the
sandbox of the session that works there; a repository a sandboxed session may write
is still trusted by every other git that uses it (the owner's terminal, unsandboxed
sessions, the hooks of a pipeline's commit). A sandboxed session of a managed Claude
account reads the extension folders that account shares with `~/.claude` and writes
`~/.claude/plugins/data`, which unsandboxed sessions use as well; one of a managed
Codex or OpenCode account reads the extension folders shared with `~/.codex` or
`~/.config/opencode`, and nothing else of those profiles
([details](docs/sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). Local (stdio) MCP servers run host
commands for every agent or CLI they are bound to; a server installed from an npm
or PyPI package runs the package's program with the same rights, and install scripts and
source builds run only after the owner allows them for that package (a PyPI build
already runs its code while the package is checked). An agent's own Telegram bot
accepts messages from the people the owner allows. A lead agent's questions and
tasks run on its members without approval, with each member's own capabilities;
a lead grants its temporary team members tools and access only within its own
capabilities, shell and SSH only when the owner allows that explicitly, and later
shell or SSH grants wait for the owner's approval. See
[agents](docs/agents.md#security-notes).

Complete initial user setup before sharing permitted network access; in network mode
the setup form asks for a one-time code from the AgentPier computer. Use the
documented private remote-access configuration and protect the machine and its
backups. Credentials are stored in private files and are not automatically
encrypted at rest. That includes the logins of managed coding CLI accounts: Codex's
`auth.json` and, on macOS since 2.18, Claude Code's `.credentials.json` in the
account's profile folder (mode 0600) instead of a keychain item, so that sandboxed
sessions can use the account without the keychain being opened to them
([details](docs/sandbox.md#what-claude-code-and-codex-need-in-a-sandbox)). A local
account, the CLI's own profile, keeps its keychain login. AgentPier holds the agents' ChatGPT and MCP OAuth logins itself
(`<data>/model-logins/`, owner-only) and is their only refresher; the agent runtimes
get an access token (OpenClaw's ChatGPT profile) or a credential for AgentPier's
loopback proxy, never a refresh token. During an MCP OAuth login or renewal, and when
its MCP proxy follows a redirect of such a server, AgentPier
connects only to the server's own origin and to addresses no more internal than that
server; the server's access token is sent to its own origin only ([details](docs/mcp.md#oauth-logins-held-by-agentpier)). See [login](docs/login.md) and [remote access](docs/remote-access.md). Backups seal or leave out credentials, with one documented exception: a backup that includes the agents contains the Brave Search key of their web search in plain text, even without encrypted credentials, unless the key vault below holds that key; keep backups as protected as the data directory ([details](docs/backups.md)).

Managed SSH private keys, SFTP passwords, the passwords of agents' email accounts and
the HTTP tokens named below are files in the data directory by default, readable by every process of the AgentPier user, including sessions and
agents. The optional [SSH key vault](docs/ssh-access.md#ssh-key-vault) narrows exactly
one thing: a process of that user can no longer read a managed SSH private key, an
SFTP password, the password of an agent's email account or an HTTP token the vault
holds; a service under its own system user holds them, only signs with the keys, and
signs in to SFTP and mail servers itself through a local SFTP-only relay and a local
mail relay. SFTP passwords move into the vault only once the vault serves that relay
(protocol 2; an older installed vault needs `install` run again and AgentPier restarted);
until then, and for a password that could not be moved, they stay readable files, and
the SSH settings say so. From protocol 3 the vault also holds the API keys of Plane
ticket connections, the bot tokens of AgentPier's Telegram channels and the OpenAI and
ElevenLabs voice keys, and sends the requests that need them itself through a local
HTTP forwarder socket that no session is granted; such a token is no longer readable
by a process of the AgentPier user. With a vault older than protocol 10, any process
of that user that can reach the forwarder socket can still make requests with a stored
token to that token's origin: on Linux this includes sandboxed sessions, because the
Linux sandbox restricts file access by path but not connecting to a Unix socket the
user may open; on macOS, sandboxed sessions on a profile with network access; not
granting the socket is defence in depth, not a boundary (protocol 10 changes this, see
below). From protocol 4 the vault also holds GitHub tokens, and
from protocol 5 the API keys of provider connections (OpenRouter, Z.ai, endpoints and an
account's own OpenRouter or Z.ai key); sessions and agents use them through AgentPier's
broker on a loopback port, GitHub through its git and `gh` doors and provider keys
through its model door, each holder with its own access token and only for the
connections granted to it. From protocol 6 the vault also holds the bot tokens of
agents' own Telegram bots, the Deepgram key and the Brave Search key; agents use them
through the broker's service door with the same access tokens, each only for the
services granted to it, and AgentPier's own dictation and talk mode reach Deepgram
through a WebSocket the vault opens itself. From protocol 7 the vault also holds the
header values of remote MCP servers; the coding CLIs and agents reach such a server
through AgentPier's MCP proxy on a loopback port with a proxy credential of their own
(also in the owner's home CLI files, so a CLI started outside AgentPier reaches it only
while AgentPier runs), and any process of the AgentPier user that can read such a CLI
file can use that server through the proxy. From protocol 8 the vault also holds the
OAuth logins AgentPier makes for remote MCP servers and renews them itself; agents
reach such a server through the same proxy, and the ChatGPT login stays a file. From
protocol 9 the vault also holds the passwords of agents' email accounts and signs in to
IMAP and SMTP servers itself through a local mail relay socket that no session is
granted; email passwords of accounts with security None, or while AgentPier runs with
`NODE_EXTRA_CA_CERTS`, stay readable files, as do passwords the vault cannot take (no
mail relay for the instance, a full vault, or values outside its limits). Any unsandboxed process of the AgentPier user can read the
broker's access tokens file (`<data directory>/github-broker/access.json`) and use every
holder's grants. Tokens stay readable files while the vault is
older, serves no forwarder, or the server runs with a proxy or its own certificate
authority, which the vault does not use, and when a token is outside the vault's
limits. It changes nothing else. An unsandboxed process of the AgentPier user (and,
with a vault older than protocol 10, any process that can connect to the vault's
sockets) can still ask the vault to sign with any of its instance's keys, bypassing AgentPier's host policy, can add or delete vault
keys, can use every SFTP password in the vault through the relay, past session
assignments and allowed remote folders, can use every email password in the vault
through the mail relay and get a signed-in IMAP or SMTP session for that mailbox, past
agent grants, recipient rules and approvals, can list the vault's email password
records (account ids, revisions, servers and user names, never a password), remove
them and store records bound to any server and port through the vault socket (by
removing an account's record and storing one under the same revision it can make
AgentPier's own IMAP and SMTP connections for that account go to a server of its
choice, with a password of its choice; the saved password is lost), and can
use, add and remove every token in the vault through the forwarder, towards the token's destination, which for an API token
is close to full power over that service; the relay sees the transferred data in
plaintext, and the server sees every request and answer sent with a token. A
destination that echoes a request in its response body reveals the token. The vault's audit log records every signature, every key generated,
imported or removed (time, action, the socket's user id, instance, key fingerprint),
every password stored, refused or removed and every sign-in to the relay with `none`
(with the access id, never the server or the password; attempts with other methods are
not logged), every token stored, refused or removed (with its reference and the
destination's host name, never the token; requests sent with a token are not logged),
and every email password stored, refused or removed (`mail-put`, `mail-remove`) and
every mail relay request (`mail-relay`: account id, revision, protocol and outcome; a
malformed request only as `refused`; a connection closed before its request line is not
recorded), never the server, user or password, and, from protocol 10, refused access
keys (`access-denied` with the socket kind and a count, at most one line a minute per
socket, never what was sent). Root, and an agent whose user can run `sudo`
without a password, can read the vault; keys, passwords and tokens that existed before
the vault may persist in backups and snapshots; a hostile process of that user could alter
AgentPier and intercept a key while it is imported or a password while it is saved. The administrator command and the
vault service it installs come from the AgentPier installation, which belongs to that
user: a process that changes those files beforehand runs as root the next time an
administrator runs `install`, `export` or `remove`, and can then read every vault key,
generated ones included, and every password. Set the vault up on a fresh installation
before agents run on the machine, and run the command only from a release you trust. No
session is granted the vault socket, the relay socket or the enrollment: the SSH tools
of a session read neither the SSH store nor the session records; they ask the AgentPier
server over its management socket and relay door, which check the session's capability
and assignments. The server does not enforce an access's allowed remote folder or bind
its signatures to a host; the relay door admits only an access assigned to the
session, and from protocol 10 the vault's relay accepts only that access's login (an
older vault does not check the login); the session's own tools enforce the rest. With a
signature or a password the server hands it for an assigned access, a session can sign
in to that host for a shell, commands or tunnels, not only SFTP. With a vault older
than protocol 10, a sandboxed session on Linux, and on macOS one with network access,
can still connect to the vault socket and the relay socket and use, not read, every vault key and SFTP password of its instance;
through the vault socket it can also, given an account's id, list, remove and add its
email password records, never read a password, and so redirect that account's
connections as described above. Such a session can also
reach the forwarder socket and use, not read, every token in the vault, and the mail
relay socket (not verified for that socket) and, given an account's id and revision,
use, not read, that account's email password.

From vault protocol 10 the vault answers only callers that present the installation's access key. Every request on
any of its four sockets must carry the installation's access key: 32 random bytes the
server keeps in `<data directory>/vault-access/key` (folder 0700, file 0600), of which
`install` gives the vault only the SHA-256 digest. A connection without the key is
refused (on the agent socket it may still ask the vault's version); refusals are
audited as above. No session is granted
the key folder or the data directory, so a sandboxed session gets nothing from the
vault even where it can connect to its sockets. That is the boundary, and it is no
wider: every unsandboxed process of the AgentPier user (shell sessions without a
sandbox profile, the agents' runtimes such as OpenClaw and Hermes, MCP servers of
unsandboxed CLIs, anything else the user runs) can read the key and use the vault
exactly as the server does, with every key, password and token it holds, and so can a
sandboxed session whose working directory or sandbox profile covers the data directory
(a session in the home folder; in a source checkout the development default
`<checkout>/.data`). The key is as protected as the data directory. A process that can
connect to a vault socket without the key can still hold its connections and keep
AgentPier from the vault while it does. After updating AgentPier, run the vault's
`install` again: until then the vault stays on its older protocol and everything above
about older vaults holds ([access key](docs/ssh-access.md#the-vault-access-key),
[ADR 0018](docs/adr/0018-vault-use-protection.md)).

Email passwords of plain-text accounts or while AgentPier runs with its own
certificate authority, the CLI vendors' own API keys on accounts (Anthropic, OpenAI), Codex's
`auth.json`, the ChatGPT login, OAuth logins a CLI or OpenClaw holds, the secrets store
and CLI logins are not covered by the vault and stay as described above. See
[ADR 0009](docs/adr/0009-ssh-key-vault.md),
[ADR 0010](docs/adr/0010-sftp-passwords-in-the-vault.md),
[ADR 0011](docs/adr/0011-http-tokens-in-the-vault.md),
[ADR 0012](docs/adr/0012-github-tokens-in-the-vault.md),
[ADR 0013](docs/adr/0013-model-keys-in-the-vault.md),
[ADR 0014](docs/adr/0014-agent-service-keys-in-the-vault.md),
[ADR 0015](docs/adr/0015-mcp-headers-in-the-vault.md),
[ADR 0016](docs/adr/0016-oauth-logins-in-the-vault.md),
[ADR 0017](docs/adr/0017-mail-passwords-in-the-vault.md) and
[ADR 0018](docs/adr/0018-vault-use-protection.md) for the trust boundary and the
full list of limits.
