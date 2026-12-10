# Email passwords in the key vault, used through a mail login relay

---

Status: accepted; implemented (part of vault mode, no switch of its own).

Date: 2026-12-10

---

## Context

[ADR 0009](0009-ssh-key-vault.md) to [ADR 0016](0016-oauth-logins-in-the-vault.md) put
SSH keys, SFTP passwords, the server's API tokens, GitHub tokens, provider keys, the
agents' service keys and the header values and OAuth logins of remote MCP servers into
the key vault. The passwords of the agents' email accounts
([Email for agents](../mail.md)) were still plaintext in vault mode:

| Place                                          | What it held                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `<data>/mail/passwords/<accountId>/<revision>` | the password of an account revision, one owner-only file, used for both IMAP and SMTP                            |
| The AgentPier server process                   | the password at every IMAP connection and every SMTP send (`imapflow`, `nodemailer`), and at **Test connection** |
| A credential backup                            | the password, sealed in the passphrase capsule (`mail/accounts.json`)                                            |

The file is owner-only, but every process of the AgentPier user, sessions and agents
included, could read it. No runtime ever held the password: agents reach a mailbox only
through the `agentpier_mail` tool, which runs in the AgentPier server.

The owner wants mail to go through the vault so that the password cannot be read and
only the mailbox it was saved for is reachable with it, with every mail function as
before (list, read, search, send, move, drafts, attachments, forward).

This is Block D of AGENTPIER-526. It amends the out-of-scope lists of ADR 0010, 0011 and
0014 (see the end). The rules carried over from ADR 0010 to 0016 bind: no switch per
kind, the move at the first start in vault mode, no fallback from the vault to a file, a
plain storage line, file mode unchanged.

## Alternatives considered

1. **Login relay.** The vault opens the connection to the mail server, does TLS and the
   sign-in, then hands the signed-in byte stream to AgentPier's existing mail code
   (`imapflow`, `nodemailer`) over a Unix socket. The vault speaks only the first lines
   of IMAP and SMTP; everything after the sign-in is piped. **Chosen by the owner**
   (2026-12-10).
2. **A mail client in the vault**: the vault lists, reads and sends. Rejected: a full
   mail stack inside the privileged daemon, and every mail feature built twice.
3. **Hand the password to the server per connection.** Rejected: it is what the vault
   exists to prevent.

## Decision

1. **Record.** A mail password is one record per account and revision, stored by the
   daemon as `mail/<accountId>/<revision>.json` (version 1, 0600 in 0700 folders) below
   the instance's key folder (`MailFiles`, `vault/mail-files.mjs`, on the shared
   `RecordFiles` of `vault/record-files.mjs`, which the SFTP passwords use as well).
   - The **binding**, write-once: `imap { host, port, security }`,
     `smtp { host, port, security }`, `imapUser`, `smtpUser`. A host is an IP address
     or DNS labels, a port 1 to 65535, `security` is `tls` or `starttls`, a user name 1
     to 320 characters without control characters. AgentPier binds
     `smtpUser = smtp.username || imap.username` (`mailBinding`,
     `mail-password-backend.js`).
   - The **secret**: the password, 1 to 1024 bytes of UTF-8 without NUL, CR or LF (the
     rule the form already had).
   - A put of an existing revision with the same binding answers `same` whatever the
     password; another binding is a conflict (`VAULT_MAIL_CONFLICT`). A changed binding
     therefore needs a new revision and the password entered again.
   - **Bounds**: 1000 mail records per instance (`maxMailRecords`, counted apart from
     the SFTP passwords), 8 revisions per account (`maxMailRevisions`); a full vault
     refuses the put (`VAULT_MAIL_LIMIT`).

2. **Management on the agent socket** (`vault/agent-server.mjs`):
   `mail-put@agentpier.dev` (account id, revision, the binding, the password),
   `mail-remove@agentpier.dev` (one revision, every revision but one, or all) and
   `mail-list@agentpier.dev` (the revisions and bindings of one account, never a
   password). No message returns a password.

3. **Protocol 9.** `protocolVersion` in `vault/agent-server.mjs` and `VAULT_PROTOCOL` in
   `key-backend-vault.js` are 9. The `version@agentpier.dev` reply gains two fields
   after the token count: the mail socket and the number of mail records. An older
   AgentPier reads only the fields it knows. `vault/manifest.json` gained
   `mail-files.mjs`, `mail-imap.mjs`, `mail-lines.mjs`, `mail-relay.mjs`,
   `mail-smtp.mjs`, `mail-transport.mjs`, `record-files.mjs` and
   `server/features/ssh/vault-mail-wire.js`.

4. **Mail socket.** A fourth socket per instance,
   `/var/run/agentpier-vault/<uid>-<instanceId>.mail.sock` (`mailSocketFor` in
   `vault-mail-wire.js`, beside the agent socket), bound by `vault/main.mjs` like the
   relay and forwarder sockets: owned by the instance's user, 0600. An instance whose
   mail socket path would exceed 103 bytes, is taken or cannot be bound, or whose mail
   folder cannot be used, gets no mail relay (one log line); its other sockets are
   served. One connection is one mail session.

5. **Request line.** AgentPier writes `<accountId>.<revision> imap` or
   `<accountId>.<revision> smtp`, ended by `\n` (`mailRelayRequest`). A line that is
   not of this shape, or holds no `\n` within 128 bytes, is audited as `refused` and the
   connection is closed without an answer.

6. **Sign-in** (`vault/mail-imap.mjs`, `vault/mail-smtp.mjs`; hand-written, no mail
   library in the daemon). The relay reads the record again for each connection,
   connects to the bound host and port (`vault/mail-transport.mjs`: TLS 1.2 or newer
   from the first byte for `tls`, a plain socket upgraded after STARTTLS for
   `starttls`; the certificate checked against the bound host name, with SNI for a
   name; the default certificate authorities of the vault's Node, no `ca` option) and
   signs in:
   - **IMAP.** The server greeting must be `* OK`. `A1 CAPABILITY`; for `starttls` the
     list must name `STARTTLS`, then `A2 STARTTLS` and the TLS upgrade, then
     `A3 CAPABILITY`: no capability from before the upgrade is kept. With `AUTH=PLAIN`
     the relay sends `A4 AUTHENTICATE PLAIN` and, on the `+`, the base64 of
     `\0<user>\0<password>`; otherwise, unless the list names `LOGINDISABLED` (then
     `refused`), `A4 LOGIN` with user and password as synchronizing literals, so
     nothing is quoted and every byte arrives as stored. Untagged lines other than
     `BYE` are ignored while `A4` is pending. `A4 OK` is followed by `A5 CAPABILITY`;
     `NO` or `BYE` is `auth-failed`, `BAD` is `refused`.
   - **SMTP.** The greeting must be `220`. `EHLO [127.0.0.1]`; for `starttls` the
     answer must name `STARTTLS`, then `STARTTLS`, the upgrade and `EHLO` again, and
     only the mechanisms of that second answer count. With `PLAIN` offered,
     `AUTH PLAIN <base64>`; else with `LOGIN`, `AUTH LOGIN` and user and password as
     base64 on the two `334` prompts; else `refused`. `235` is followed by a last
     `EHLO`; a `5xx` answer is `auth-failed`, anything else `refused`.
   - A STARTTLS that is not offered or not accepted is `tls-failed`, and so is any
     byte the server sends between its STARTTLS answer and the finished handshake: it
     is never read.
   - Before the sign-in is done, a line may be at most 8 KiB (`LineReader`,
     `vault/mail-lines.mjs`, which never holds more) and a sign-in at most 256 lines;
     past either the connection is `refused`.

7. **Handover.**
   - **IMAP.** The relay writes `* PREAUTH [CAPABILITY …] agentpier` with the list read
     after the sign-in (`A5`), without `STARTTLS` and `COMPRESS=…`, at most 128 tokens
     of plain characters; an empty list is `refused`. `imapflow` reads `PREAUTH` as
     signed in and never asks for a password.
   - **SMTP.** The relay writes `220 agentpier ESMTP`, waits for the client's first
     line, which must be `EHLO` or `HELO` (else the connection is closed), and answers
     it itself from the server's last `EHLO` answer: a line that names `STARTTLS` or
     `AUTH` anywhere, holds bytes outside printable ASCII or is longer than 512 bytes is
     dropped, and the first line is replaced by `agentpier` then. No second `EHLO`
     reaches the server; `nodemailer` runs without `auth`.
   - Bytes the server sent right after its last sign-in answer reach the client after
     the greeting, in order; then both directions are piped.

8. **Failure lines and codes.** A connection that does not get there receives one line
   and is closed: IMAP `* BYE [ALERT] agentpier <code>`, SMTP `554 agentpier <code>`,
   each ended by `\r\n` (`mailRelayFailureLine`). The server maps the code
   (`relayMailCode`, `mail-relay-client.js`) to the existing mail codes, so every UI
   text stays:

   | Relay code       | Meaning                                                                       | Mail code                |
   | ---------------- | ----------------------------------------------------------------------------- | ------------------------ |
   | `auth-failed`    | the server refused the user or password                                       | `MAIL_AUTH_FAILED`       |
   | `unknown-record` | the vault holds no record of that account and revision                        | `MAIL_AUTH_FAILED`       |
   | `tls-failed`     | certificate, handshake, or STARTTLS not offered or refused                    | `MAIL_TLS_FAILED`        |
   | `unreachable`    | the server cannot be reached or closed during the sign-in                     | `MAIL_UNREACHABLE`       |
   | `timeout`        | no sign-in within 15 s                                                        | `MAIL_TIMEOUT`           |
   | `busy`           | the instance already has 32 mail connections                                  | `MAIL_BUSY`              |
   | `refused`        | no usable sign-in, an unexpected answer, a limit exceeded                     | `MAIL_PROTOCOL`          |
   | (none)           | the mail socket cannot be reached (IMAP: also a close without a failure line) | `MAIL_VAULT_UNREACHABLE` |

   `MAIL_VAULT_UNREACHABLE` is new (503, "The key vault holding this account's password
   does not answer. Email works again once it runs."; the form says "The key vault does
   not answer."). For agent mail delivery it counts as "not sent", and so does
   `MAIL_BUSY`.

9. **Limits** (`mailRelayLimits`, `vault/mail-relay.mjs`): 32 mail sessions per
   instance (a slot is held from the request line until both sockets have closed; one
   send may use several connections in a row; the socket accepts 64, and connections
   past 32 sessions get `busy`); 15 s from the connection to the finished sign-in,
   including the request line and the connect (`timeout`; before the request line the
   connection is just closed, without a failure line and without an audit line); from
   the greeting on, 2
   minutes without a byte in either direction closes the session; 15 minutes at most
   per connection. A mail server connection that is still opening is destroyed at the
   timeout or when the client leaves. On the server side `imapflow` and `nodemailer`
   wait 20 s for the greeting in relay mode, so the vault's own 15 s answer comes first.

10. **Audit.** One `mail-relay` line per connection that named a record: account id,
    revision, protocol and `outcome` (`ok`, `aborted` for a client that left before the
    greeting, or the failure code); a request line that names none is `refused` without
    ids. `mail-put` (with the revision and `outcome` `stored` or `refused`; a put that
    changes nothing is not audited) and `mail-remove` (with the number of records
    removed). No line names a host, a user or the password. The vault's log names the
    instance and the code of a failed connection, except `busy` and `unknown-record`,
    which any local client can cause at any rate.

11. **Server backend** (`createMailPasswordBackend`, `mail-password-backend.js`): the
    vault backend exactly when the key backend is the vault's. `MailAccountStore`
    (`mail-account-store.js`) asks it, and `create`, `update` and `remove` became
    asynchronous.
    - **Save in vault mode** (`saveMailPassword`, `mail-vault-passwords.js`): queue the
      account id in `passwordRemovals` of `mail/accounts.json`, `offer` the password
      under a fresh revision (put, then the vault's list must show that revision with
      exactly this binding; otherwise the record is removed again and the offer fails),
      write a file instead where the vault cannot take it, commit the row, then drain
      the queue. A vault that does not answer rejects the save with
      `MAIL_VAULT_UNREACHABLE` before the password is written anywhere.
    - **Removal queue.** The drain decides from the catalog as it is when it runs: an
      account that exists keeps its current revision, any other loses every record and
      file. An id leaves the queue once the vault confirmed. It runs after each save and
      removal and at start; vault-mode saves, removals, drains and the start's move run
      one at a time per store (`exclusive`).
    - **Connections** (`mail-connection.js`, `mail-relay-client.js`): for an account
      whose current revision has no file, the store hands the connection a relay
      credential (socket, account id, revision) instead of a password. `imapflow` gets a
      `transport` that opens the mail socket and writes the request line
      (`secure: false`, `doSTARTTLS: false`, `disableCompression`, `disableAutoIdle`,
      no `auth`); `nodemailer` gets a `getSocket` doing the same (`secure: false`,
      `ignoreTLS`, no `auth`). File mode is unchanged.
    - **Test connection.** A password typed into the form is tried by the server, as
      before (it holds that password at entry anyway); a saved one goes through the
      relay.
    - **User names.** In vault mode a changed IMAP or SMTP user name needs the password
      again (API: "Enter the password again when you change a user name: the key vault
      binds the password to it."; form: "Enter the password again: the key vault binds a
      saved password to its servers and user names."). Changing a server, port or
      security needed it before.

12. **What stays a file.** The account view carries `passwordStorage` (`vault`, `file`,
    `missing`; null in file mode) and `passwordFileReason`. In vault mode a password
    stays a file with a reason shown for:
    - `insecure`: the IMAP or SMTP security is **None** ("the account uses an
      unencrypted connection"); the relay speaks TLS only;
    - `proxy-or-ca`: AgentPier runs with `NODE_EXTRA_CA_CERTS` ("AgentPier runs with its
      own certificate authority, which the key vault does not support yet"); the vault
      uses only its Node's default roots. Proxy variables do not count: mail does not
      use them;
    - `update-needed`: the vault answers a protocol below 9 ("the installed key vault
      is too old and must be set up again").

    A vault without a mail socket for the instance, a full vault, values outside the
    vault's bounds and a put the vault's list does not prove keep the password a file
    with "Password stays a file." and no reason.

13. **No fallback.** An account whose password is in the vault is never read from a
    file: a vault that does not answer, or serves no mail socket, is
    `MAIL_VAULT_UNREACHABLE`.

14. **First start in vault mode** (`moveMailPasswords`, run by `MailAccountStore#ready`
    inside a lease of the mutation barrier, so no backup snapshot interleaves): drain,
    move, drain, remove empty password folders. The move takes each account whose
    current revision is a file and that has no file reason: read the file (unreadable:
    kept), queue the id, offer the password under a fresh revision, commit that
    revision. The old file goes with the drain that follows, so the catalog always names
    a password that exists. A vault that does not answer ends the run with "Mail
    password files stay on disk until the next start: the key vault is not reachable.";
    accounts that could not move are counted in one line ("<n> mail password files could
    not be moved into the key vault and stay on disk."). No log line names an address,
    host or password.

15. **Status.** `ssh.vault` gains `mailPasswordsInVault`, the number of accounts whose
    password is in the vault; the vault notice shows "1 email password is in the key
    vault. AgentPier can use it but cannot read it." (or the plural). A save, removal or
    move signals the topic (`changed()`); no new topic. The notice's enumerations (file
    mode, setup, vault down, update needed, export) name email passwords.

16. **Backups** (`mail-backup.js`). A password file that exists is read in both modes,
    so accounts that stay files keep their password in a credential backup. An account
    without a file in vault mode (its password is in the vault) and an account without a
    revision travel in a separate list `accountsWithoutPassword` of the capsule member,
    with `credentialRevision: null` and without an omission. A restored account from
    that list has no revision and cannot be used ("The saved email password is
    unavailable."; an agent gets `MAIL_AUTH_FAILED`); the form requires the password,
    and in both modes its view reads "No password is saved. Enter it again."

17. **Export and removal of the vault** (`scripts/vault-export-mail.mjs`). `export`
    reads the instance's mail records as root and writes, as the instance's user, the
    catalog's current revision of each known account to
    `mail/passwords/<accountId>/<revision>`, the file AgentPier reads in file mode (0600,
    folders 0700; an identical file is kept, a different one is moved to
    `mail/vault-export-orphans/` first). Records of older revisions of a known account
    are dropped; records of accounts the catalog does not know or has without a
    revision (restored without the password) go as plaintext JSON to
    `mail/vault-export-orphans/<accountId>.<revision>.json`; an account whose current
    password is in neither the vault nor a file is reported ("password missing: email
    account <accountId> (revision <revision>) is neither in the vault nor a file; enter
    its password again in AgentPier."). It prints `Exported <n> email password(s).` with
    one line per file, never a password. `remove` refuses while mail records remain.
    `vault.mjs status` prints `mail relay <socket> (<n> stored passwords)`, or
    `mail relay: none (<n> stored passwords)` when the vault serves no mail relay for the
    instance (its log says why), or `mail relay: none (email passwords stay in files)` for a vault older than
    protocol 9.

### Failure behaviour

| Situation                                    | Mail of an account in the vault                                                        | Saving and the storage line                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Vault down                                   | `MAIL_VAULT_UNREACHABLE`; never a file                                                 | a save that would go to the vault fails with `MAIL_VAULT_UNREACHABLE`; the start moves nothing |
| Vault stops during a session                 | the running call rejects with a `MAIL_*` code; the next is `MAIL_VAULT_UNREACHABLE`    | as above                                                                                       |
| Vault older than protocol 9                  | no account moves into the vault                                                        | passwords stay files, "update-needed"; nothing breaks                                          |
| No mail socket for the instance              | `MAIL_VAULT_UNREACHABLE`                                                               | new passwords stay files, "Password stays a file."                                             |
| Record removed or lost                       | `MAIL_AUTH_FAILED` (`unknown-record`); the account's test fails                        | the line still reads "Password in the key vault."; entering the password again fixes it        |
| Account edited while a session is open       | the open session goes on; a new connection with the old revision is `MAIL_AUTH_FAILED` | the old record goes with the drain                                                             |
| 32 sessions open                             | `MAIL_BUSY`                                                                            | unchanged                                                                                      |
| AgentPier with `NODE_EXTRA_CA_CERTS`         | still through the vault, with the vault's default roots (may fail `MAIL_TLS_FAILED`)   | new passwords stay files, "proxy-or-ca"                                                        |
| File mode with an account still in the vault | "The saved email password is unavailable."                                             | enter the password again (a file), or export first                                             |

### Changes made during implementation

- **`BYE` reason.** `imapflow` does not put a `BYE` text on the rejected error; the server
  reads the relay's failure line from `client.byeReason`.
- **Code mapping.** `unknown-record` maps to `MAIL_AUTH_FAILED` (it leads the owner to
  enter the password again), `refused` to `MAIL_PROTOCOL`, `busy` to `MAIL_BUSY`; a relay
  socket that cannot be reached is the new `MAIL_VAULT_UNREACHABLE`. No other new code.
- **`LOGINDISABLED`** bars only `LOGIN` (RFC 3501): `AUTHENTICATE PLAIN` is used when
  offered. The design read as "refuse whenever `LOGINDISABLED` is announced".
- **Untagged lines during the IMAP sign-in** other than `BYE` are ignored instead of
  refused: real servers (Gmail) send `* CAPABILITY` before the tagged `OK`. The list is
  read again after the sign-in, and nothing from before the upgrade or from the sign-in
  is kept.
- **Clear text after STARTTLS** (any byte between the STARTTLS answer and the finished
  handshake, also a partial SMTP continuation line) fails `tls-failed` in both
  protocols.
- **The relay's `EHLO` answer** drops every line naming `STARTTLS` or `AUTH` anywhere,
  the first line included (replaced by `agentpier`), and every line with bytes outside
  printable ASCII or over 512 bytes.
- **Opening connections are tracked** from the first moment: the relay destroys a mail
  server connection that is still opening at the timeout or when the client leaves, and
  frees the session's slot only when both sockets have closed. `busy` and
  `unknown-record` are audited but not logged.
- **Reasons beyond the three.** The design named an older vault, no mail socket, a full
  vault and values outside the bounds as reasons; only `insecure`, `proxy-or-ca` and
  `update-needed` are shown, the others read "Password stays a file." without a reason.
  Adding a reason later is one catalog entry.
- **`proxy-or-ca`** holds with `NODE_EXTRA_CA_CERTS` (or a CA given to the store, which
  only tests do); there is no per-account CA, and proxy variables do not count, unlike
  for HTTP tokens.
- **Backups read password files in both modes.** The design said `mail-backup.js` "stops
  reading password files in vault mode"; that would have dropped the passwords of
  accounts that stay files. Only an account without a file travels without its password,
  and it travels in the separate list `accountsWithoutPassword`, so that releases since
  2.10.0 (the first with email accounts) still restore everything else.
- **No start-up reconciliation of the whole vault.** The design said "reconciliation
  removes records no account names". The vault lists mail records per account only, and
  the server drains only queued ids: records of an account the catalog lost without a
  queue entry (a replaced or restored `mail/accounts.json`) stay in the vault until the
  vault's `export` writes them to `mail/vault-export-orphans/`.
- **A lost record is not detected at start.** The account fails with `MAIL_AUTH_FAILED`
  when used and shows a failed test; there is no "needs attention" count as for SFTP.
- **Asynchronous store.** `create`, `update` and `remove` of `MailAccountStore` are
  asynchronous; vault-mode writes, the drain and the move run one at a time per store.
- **The agent tool description is unchanged** (`team-plugin/mail-tool.js`; Hermes golden
  fixtures pin it). `MAIL_VAULT_UNREACHABLE` reaches an agent with its sentence from
  `tool-errors.js`.
- **Export of older revisions.** Records of older revisions of a known account are
  dropped (SFTP keeps them when the current password is lost): they exist only between a
  save and its drain.
- **`vault.mjs status`** shows the mail socket and the mail record count, which the
  design left out, in the style of the relay and forwarder lines: a missing mail relay
  is visible there, not only in the daemon's log.
- **User names are bound.** In vault mode a changed user name needs the password again,
  in the form, the API and **Test connection** alike; before, only a changed server,
  port or security did.
- **Additions the design did not state**: the audit lines `mail-put` and `mail-remove`;
  the 128-byte request line closed without an answer; at most 256 lines per sign-in; the
  20 s greeting timeout of `imapflow` and `nodemailer` in relay mode; `MAIL_BUSY` and
  `MAIL_VAULT_UNREACHABLE` count as "not sent" for agent mail delivery; the IMAP server
  greeting must be `* OK` (a server's own `PREAUTH` is refused).
- **Certificate authorities.** The design said "system roots"; the vault's TLS uses the
  bundled roots of the vault's own Node copy (no `ca` option, not the OS store); by
  default the same set AgentPier's Node uses, though the two Node versions can differ.
- **Test seam.** The `transport` option of `serveMailRelay`; `vault/main.mjs` never
  passes it. The spawned daemon cannot be given a test CA, so its test covers binding,
  records, `unknown-record` and `unreachable` only.

## Trust boundary

Unchanged from ADR 0009: the vault protects the **confidentiality** of a stored value
against processes of the AgentPier user. It does not protect its **use**. Root, and
anyone who can become root without a password, are on the vault's side.

**Use is not protected** (AGENTPIER-531). Any process of the AgentPier user can connect
to the mail socket, name an account id and revision (both are in `mail/accounts.json`,
which that user can read) and receive a signed-in IMAP or SMTP session for that
mailbox: read, change and delete mail, and send as the account, past every agent grant,
recipient rule and approval. It never obtains the password, and every connection is in
the vault's audit log. No session is granted the mail socket, but that does not keep a
sandboxed session from connecting to it, as with the forwarder socket
([sandbox limitation 7](../sandbox.md#known-limitations)). _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ from vault protocol 10
the mail relay and the agent socket's mail records need the installation's access key,
which no sandboxed session can read unless its working directory or profile covers the data directory; every unsandboxed process of the AgentPier user can read it and still do all of the above.

The server sees a password when the owner enters it (save and **Test connection** of
typed values) and, once, when the first start moves an existing file. The vault sends
the password only to the host and port and only with the user name it was saved for:
the binding is write-once, and a changed server or user name needs a new revision with
the password entered again. The relay sees every mail in plaintext, as the server does.

## Consequences

- In vault mode a moved or newly saved password is in no file AgentPier writes, no log,
  no backup and not in the server's memory after it was saved. The server still sees
  every mail it reads or sends.
- `agentpier_mail` and the settings behave as before; each account shows where its
  password is kept, and the vault notice counts email passwords.
- The owner reruns the vault's `install` (protocol 9) and restarts AgentPier. Until
  then email passwords stay files with the reason "update-needed", and nothing breaks.
- A credential backup taken in vault mode holds such accounts without their password; a
  restore asks for it.
- Downgrading AgentPier:
  - an older AgentPier with a protocol-9 vault keeps working; it ignores the mail fields
    of the version reply and the mail records;
  - an account whose password is in the vault has no file, so an older release reads it
    as "The saved email password is unavailable." until the vault's `export` wrote the
    password back. Export with this release before installing an older one: an older
    release's `export` does not know mail records and deletes them with the instance's
    key folder;
  - an older release rewrites `mail/accounts.json` without `passwordRemovals`; records
    queued there stay in the vault until the account's next save or the export;
  - a backup with `accountsWithoutPassword`, restored on a release from 2.10.0 up to the
    one before this change, restores everything else and loses only those accounts;
  - a vault put back to an older protocol serves no mail socket: accounts in the vault
    fail with `MAIL_VAULT_UNREACHABLE`; the record files stay.

## Limits that remain

- **Use is not protected** (above; AGENTPIER-531). _Amended 2026-12-10 ([ADR 0018](0018-vault-use-protection.md)):_ against sandboxed sessions it is, from vault protocol 10, except for a sandboxed session whose working directory or profile covers the data directory; against unsandboxed processes it is not.
- **Plain-text accounts and installations with their own certificate authority** keep
  their passwords as files. An account already in the vault when `NODE_EXTRA_CA_CERTS`
  is set later goes on through the vault, which does not trust that CA.
- **No OAuth mail logins** (Gmail API, Microsoft 365), **no IMAP IDLE** and **no
  pooling**: one relay connection per tool call, as one IMAP connection per call before.
- **A record the vault no longer holds** reads "Password in the key vault." until a
  connection fails with `MAIL_AUTH_FAILED`.
- **Records the catalog no longer names** without a queued id stay in the vault until
  `export` (above). A restored account that asks for its password leaves the old record
  of its account in the vault until a new password is saved.
- **The relay sees all mail in plaintext**, and every IMAP and SMTP session of an
  instance runs in the one vault process.
- **No address rule inside the vault**: it connects to the bound host name wherever it
  resolves (ADR 0013 limit).
- **Earlier copies.** Passwords that were files before the move may persist in earlier
  backups, snapshots or copies of the data directory; change them at the provider if
  that matters.
- **On macOS** the vault flushes records with `fsync`, which does not flush the drive's
  cache: a power loss right after a save can lose the record.

## Verification

Unit tests: `vault-mail-files.test.js` (the record, bounds, `same` and conflict, 8
revisions, the record limit, removal, broken files), `vault-mail-wire.test.js` (socket
path, request line, failure lines and codes), `vault-mail-imap.test.js` and
`vault-mail-smtp.test.js` (both sign-ins: `AUTHENTICATE PLAIN`, `LOGIN` literals,
`AUTH PLAIN`, `AUTH LOGIN`, STARTTLS with capabilities read again, refusals, exact tags,
the `PREAUTH` greeting and the filtered `EHLO` answer, the line reader's 8 KiB bound, no
step holding the password outside the sign-in command), `vault-mail-relay.test.js` (the
relay with real TLS against `startFakeImap` and `startFakeSmtp` with the fakes' CA: both
protocols and both security modes, wrong password, untrusted and foreign certificates,
unknown record, closed port, bad request line, the 128-byte request bound, 8 KiB lines
and the 15 s timeout, clear text after STARTTLS, bytes right after the sign-in, a
non-`EHLO` first line, a record removed during a session, the 33rd connection, idle and
hard limits, a server that never finishes the handshake, a client leaving early, no
host, user or password in audit or log lines), `mail-password-backend.test.js` (binding,
file reasons, offer and its proof, removal order, an unreachable vault, no password in
errors), `mail-storage-line.test.js` (the storage lines, the form and notice copy in
English and German), `vault-export-mail.test.js` (current revision, dropped and orphaned
records, a foreign file in the mail folder, identical and different files, a linked
folder, missing passwords), and the extended `mail-connection-options.test.js`,
`mail-account-form.test.js`, `vault-agent-server.test.js`, `vault-command.test.js`,
`vault-command-export.test.js`, `vault-status.test.js`, `vault-manifest.test.js` and
`assistant-tool-errors.test.js`.

Integration tests, with the vault's agent server and mail relay in-process and real TLS
against the fakes (only `vault-mail-daemon.test.js` spawns the daemon):
`mail-vault-store.test.js` (saves, new
revisions, bound user names, plain-text accounts, a stopped vault, a failed commit, an
account edited during an open connection, removal with the vault down, an account
without a revision, **Test connection**), `mail-vault-move.test.js` (the first start's
move, accounts that stay files, an unreadable file, a vault down or stopping during the
move, a crash between put and commit, records of a removed account, the wiring, no
secret in log lines), `mail-relay-connection.test.js` (list, send and test through the
relay without a password in the server, STARTTLS, every failure code, `MAIL_BUSY`, a
vault missing or stopping mid-session), `vault-mail-daemon.test.js` (the daemon binds
and serves the mail socket; `unknown-record` and `unreachable`), and the extended
`mail-backup.test.js` and `mail-account-store.test.js`.

**Not verifiable without real services**, for the release test in
[testing](../testing.md#email-passwords-in-the-key-vault):

- real providers' sign-in quirks: Gmail and Microsoft 365 app passwords, Exchange
  `LOGIN`, Dovecot, Postfix, Exim;
- servers that change their capabilities after the sign-in in unusual ways;
- a real send through SMTP with the relay answering `EHLO`;
- large attachments through the pipe;
- an installed vault after `install` was run again (protocol 9);
- the move of existing password files on a real installation;
- `export` and `remove` on a real installation.

## Out of scope

OAuth mail logins, IMAP IDLE and connection pooling; plain-text mail through the vault;
a certificate authority of AgentPier's own inside the vault; keeping processes of the
AgentPier user from using a record (AGENTPIER-531; _amended 2026-12-10:_ [ADR 0018](0018-vault-use-protection.md) keeps sandboxed sessions off the vault's sockets, not off AgentPier's doors and proxies); a "needs attention" count for lost
mail records; and any change to file mode.

This ADR amends [ADR 0010](0010-sftp-passwords-in-the-vault.md),
[ADR 0011](0011-http-tokens-in-the-vault.md) and
[ADR 0014](0014-agent-service-keys-in-the-vault.md): their out-of-scope lists named mail
passwords. The current protocol (9) is this ADR's.
