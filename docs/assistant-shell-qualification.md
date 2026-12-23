# Assistant shell qualification

This qualification records how OpenClaw 2026.9.8 runs the `exec` tool. Agent shell
access (AGENTPIER-25) builds on these facts. Four contracts provide the evidence:

- `tests/integration/assistant-shell-contract.test.js` covers approvals, the
  allowlist, AgentPier's program entries, inline evaluation, restarts, per-agent
  modes and team mode, with the exec configuration patched by hand.
- `tests/integration/assistant-shell-environment-contract.test.js` covers the
  environment of exec children.
- `tests/integration/assistant-shell-changes-contract.test.js` changes levels and
  deletes an allowlist entry through `AssistantService`.
- `tests/integration/assistant-shell-compiled-contract.test.js` drives AgentPier's
  own path end to end (section (g)).

A fifth contract, `tests/integration/assistant-shell-auto-review-contract.test.js`,
covers exec mode `auto` and the shell level **Automatic review** built on it
(section (i), OpenClaw 2026.11.6). In it the deterministic model also answers the
review requests.

All of them run real isolated Gateways started by `RuntimeSupervisor` against
the deterministic model in `tests/helpers/assistant-model-server.js`. The model calls
`exec` once per turn. A second client declares the handshake cap `exec-approvals`
and answers the approval requests. The shared fixture lives in
`tests/helpers/assistant-shell-gateway.js`; the compiled contract instead uses the
supervisor's own client and AgentPier's services
(`tests/helpers/assistant-shell-compiled.js`).

Each command touches only the test's own temporary directory. The "owner" home and
login `PATH` are simulated there too:

- `owner-home` holds a marker file, a fake `.config/gh/hosts.yml` and login
  profiles that put `owner-bin` on `PATH`;
- `owner-bin` holds a fake `gh` and a `homeprobe` script.

The contracts never use the developer's real home directory.

In the first three contracts the exec configuration is test-only and bypasses
`prepareRuntimeConfig`; the compiled contract uses the start compile and
`AssistantConfig.apply`.

## Running the contracts

```sh
AGENTPIER_SHELL_CONTRACT_RUNTIME=/absolute/path/to/2026.9.8-node26.7.0-darwin-arm64-lock… \
  node --test --test-concurrency=1 \
  tests/integration/assistant-shell-contract.test.js \
  tests/integration/assistant-shell-environment-contract.test.js \
  tests/integration/assistant-shell-changes-contract.test.js \
  tests/integration/assistant-shell-compiled-contract.test.js \
  tests/integration/assistant-shell-auto-review-contract.test.js
```

`scripts/provision-assistant-contracts.mjs` writes the variable alongside the other
runtime variables. The `native-contracts` job of `assistant-runtime.yml` runs all
five files and fails on any skip. Without the variable, they skip.

The contracts quote the runtime's Node path in the commands they send. A local
runtime lives under `~/Library/Application Support`; unquoted, the shell would split
that path, and OpenClaw denies the unresolvable program outright with
`SYSTEM_RUN_DENIED: approval cannot safely bind this interpreter/runtime command`
instead of asking. Nothing runs in that case.

Verified on macOS arm64 against lock `563cf3904093` on 2026-10-12: 15 tests passed,
none skipped, in about 5 minutes. Linux is covered by CI only.

## (a) Allow-once, allow-always, deny and the allowlist

Configuration: global `tools.allow` includes `exec` and `process`, and
`tools.exec.mode` is `ask`.

- **allow-once** (`exec.approval.resolve { id, decision: "allow-once" }`) runs the
  command once. Nothing is recorded, and the same command asks again.
- **deny** never runs the command. The tool result reads
  `Exec denied (gateway id=<id>, user-denied): <command>`.
- **allow-always** runs the command and adds an entry for the agent, keyed by the
  runtime agent id: `agents.<agentId>.allowlist[]`. It adds two entries:
  - `{ id, pattern: "<resolved executable path>", source: "allow-always",
argPattern: "sha256:cwd-argv:v1:<64 hex>", lastUsedAt }`. The `argPattern` binds
    the exact argv and working directory. The same command then runs without asking;
    the same executable with other arguments asks again.
  - a companion `{ id, pattern: "=node-command:<16 hex>", source: "allow-always",
lastUsedAt }`. Deleting only the companion leaves the command allowed; deleting
    the path entry makes it ask again. The path entry is load-bearing.
  - Neither entry carries the command text. `lastUsedCommand` is absent. To show
    "what was allowed", AgentPier must keep the command text itself, keyed by entry
    `id`, from the approval request. Otherwise the UI can show only the executable
    path.
- `exec.approvals.get {}` returns:
  - `path`: `<OPENCLAW_STATE_DIR>/state/openclaw.sqlite#exec_approvals_config`;
  - `exists`;
  - `file`: `{ version: 1, socket: { path }, defaults: {}, agents: {} }`;
  - `hash`;
  - `resolvedDefaults`: `{ security: "full", ask: "off", askFallback: "deny",
autoAllowSkills: false, allowAlways: true }` (`allowAlways` since 2026.12.18).

  The approvals live in the private state directory.

- `exec.approvals.set { baseHash, file }` writes the whole document and returns the
  same shape as `get`. The `baseHash` must be current. Every allowlisted run updates
  `lastUsedAt` and therefore the hash. A stale hash answers `INVALID_REQUEST`, so a
  delete must read, filter by entry `id` and write immediately, retrying on
  `INVALID_REQUEST`.
- An entry written through `set` without `argPattern` (`{ pattern: "<path>" }`)
  allows that executable with any arguments. A pipeline (`touch x | cat`) still asks
  unless every segment is allowlisted.
- **allow-always is not offered for executables outside system directories.** For
  these, the request carries `allowedDecisions: ["allow-once", "deny"]` and
  `unavailableDecisions: ["allow-always"]`. Resolving such a request with
  `allow-always` answers `INVALID_REQUEST`. This was observed for:
  - a script in a user-owned directory, including a read-only `0555` directory;
  - a copied binary in a user-owned directory;
  - `/opt/homebrew/bin/age`, which resolves to
    `/opt/homebrew/Cellar/age/1.3.2/bin/age`.

  The Homebrew request was denied and the executable never ran. By contrast,
  `/usr/bin/touch`, `/bin/ls`, `/usr/bin/git`, `/usr/bin/env true` and a symlink in
  a user directory pointing to `/usr/bin/touch` were offered allow-always.

  **Consequence:** on macOS with Homebrew, and for tools in `~/.local/bin` or npm
  global bins, the owner can only "allow once". A manual entry written through
  `exec.approvals.set` does work for such executables: a user-owned script then ran
  without asking.

- **AgentPier's answer to a withheld allow-always** (`exec-decisions.js`,
  `runtimes/openclaw/exec-allowlist-policy.js`). AgentPier writes one
  `{ id, pattern: <real path> }` entry per program of the command, in a single
  `exec.approvals.set`, then resolves allow-once. Each entry allows its program
  with any arguments. The write comes first: on 2026.11.13 a write still in flight
  when the approved run reads its policy denies that run ("Exec approval policy is
  unavailable or changing before execution"), which the order allow-once, then
  write hit on loaded runners. Adding entries keeps the approval's policy snapshot
  current; an answer that does not end allowed removes the entries this decision
  added. The
  contract "AgentPier's program entries cover pipelines but never interpreters"
  verifies the following:
  - After allow-always on `mark x | sink y`, two user-owned scripts, the same
    pipeline and each program alone with other arguments run unasked.
  - The entries keep AgentPier's `id`. OpenClaw drops a `commandText` field, so
    AgentPier keeps the command text on the action, keyed by entry id.
  - For an interpreter (`node script.js`), or a pipeline with an interpreter
    segment, AgentPier writes no entry, and the next run asks again.

  The plan is computed once when the request arrives, stored with the action,
  shown to the owner, and written unchanged. It allows the command once only in
  these cases:
  - a program is an interpreter, shell, launcher or wrapper. This is a superset of
    OpenClaw's own lists: inline-evaluation specs, interpreter-like safe bins,
    command carriers, shell and dispatch wrappers, package managers and script
    runners. The contract "AgentPier's interpreter list covers OpenClaw's own
    lists" reads these lists from the installed dist. The one exception is `git`,
    which OpenClaw's inline-evaluation list names since 2026.12.9 for single
    options only (`-c alias.x=!…`, `-c core.pager=…`, `core.sshCommand`,
    `core.editor`, `core.fsmonitor`, `core.hooksPath`, `--config-env`, `--exec`,
    `--upload-pack`, `--receive-pack`): strict inline evaluation asks for such a
    command even when Git is allowlisted, without allow-always, so Git is not
    excluded by name (contract "inline evaluation and strictInlineEval"). Known
    limit, unchanged since 2026.11.13: OpenClaw resolves `git` to its `agent-git`
    shim in the state directory (`state/tmp/agent-git/git`), which AgentPier does
    not pin, so **Always allow** for a command that starts with `git` is answered
    once (`unresolved`);
  - the command contains an inline script;
  - the command uses substitutions, subshells, control structures, background
    jobs, environment assignments, variables, or redirection-only segments;
  - a program cannot be pinned to a real path;
  - the first program does not match `request.resolvedPath`.

  The notice names, as owner-writable, only the programs the owner can change
  (the file or its folder is writable).

- **OpenClaw's exact-command entry does not help here.** The entry is
  `{ pattern: "=command:<sha256(command.trim()) hex[0,16]>", source: "allow-always" }`.
  For an executable in an owner-writable path, OpenClaw still asks:
  `durableApprovalRequiresBinding` plus a `mutable` file operand require a one-shot
  approval. A strict inline evaluation also asks again, even for `/usr/bin/perl -e`.
- **Redirections with an owner-writable program are denied outright, without a
  request.** `mark x > out` gives `SYSTEM_RUN_DENIED: approval cannot safely bind
this command` both before and after the program's entry. `sink y < /dev/null`
  gives the same with the entry present.
- **A variable next to a `{...}` argument inside a nested shell script is denied
  outright too** (analyzer reason `dynamic-argument`, the same
  `SYSTEM_RUN_DENIED: approval cannot safely bind this command`). The trigger is a
  shell variable (`$VAR`, `${VAR}`), `$(...)` or a backtick substitution combined
  with a non-empty `{...}` argument (for example a JSON body) in the same
  single-quoted `bash -c`/`bash -lc` script. Either alone passes, and no heredoc,
  pipe or redirection is needed. Refused:
  `ssh h 'bash -lc '\''curl -H "A $X" -d "{\"h\":\"s\"}" u'\'''`. Accepted: the same
  script double-quoted with the dollar sign escaped,
  `ssh h 'bash -lc "curl -H \"A \$X\" -d \"{\\\"h\\\":\\\"s\\\"}\" u"'`, or reading the
  variable inside the program (`python3 -c` with `os.environ`). Verified against
  OpenClaw 2026.10.9 (runtime lock `c4e4b69d557d`); the agent's Shell guidance names
  this form. Re-check the analyzer on lock bumps.

- Request payload fields used for cards: `request.command`, `cwd`, `agentId`,
  `sessionKey`, `runId`, `resolvedPath`, `allowedDecisions`,
  `unavailableDecisions` (when present), `warningText`,
  `commandAnalysis.riskKinds`, and `expiresAtMs` at the top level (30 minutes).

## (b) Mode `full` and per-agent modes

Configuration: global `tools.exec.mode: "deny"`, and global `tools.allow` includes
`exec` and `process`. The agents were created with `agents.create`, as
`AssistantConfig` does.

| Agent entry                                          | exec offered | asked | ran                                           |
| ---------------------------------------------------- | ------------ | ----- | --------------------------------------------- |
| `tools: { allow: [..exec], exec: { mode: "full" } }` | yes          | no    | yes                                           |
| `tools: { allow: [..exec] }` (no `exec` override)    | yes          | no    | no: `exec denied: host=gateway security=deny` |
| `tools: { allow: [..exec], exec: { mode: "ask" } }`  | yes          | yes   | yes, after allow-once                         |
| `tools: { allow: ["session_status"] }`               | no           | –     | –                                             |

The per-agent mode replaces the global one, so a per-agent `full` or `ask` lifts the
global `deny`. The global `deny` is a default, not a ceiling. An agent without shell
must therefore keep `exec` and `process` out of its own `tools.allow`, as the "off"
row shows, because global `deny` alone still offers the tool.

## (c) Global `tools.allow` in team mode

The team configuration is real: the `agentpier-teams` plugin, `TeamBridge`, native
memory, and `plugins.allow: ["agentpier-teams", "memory-core"]`.

- `config.schema.lookup` reports `reloadKind: "hot"` for `tools.allow`,
  `tools.exec` and `agents.entries.*.tools.exec`.
- A live `config.patch` that adds `exec` and `process` to the global `tools.allow`
  and sets the agent's `tools.exec.mode: "full"` applies without a restart:
  - `RuntimeSupervisor.generation` is unchanged;
  - the next `config.patch` succeeds;
  - the agent is offered `exec` and `process`, and the command runs.

Unlike the browser sections in `assistant-web-tools-qualification.md`, the shell
needs no owner-confirmed restart. Because `compileOpenClawConfig` rewrites
`tools.allow` at every start, the compiler must still include `exec` and `process`
whenever an eligible agent has shell.

## (d) Environment of exec children

What OpenClaw offers (from the live Gateway and the 2026.9.8 sources):

- **Inherited environment.** The child inherits the Gateway's process environment,
  sanitized by OpenClaw's host-env policy. `HOME` is an "allowed inherited" key, so
  the child's `HOME` is the Gateway's `HOME`. The shell is `$SHELL` from the Gateway
  environment, with `/bin/sh` as the fallback.
- **No exec env setting.**
  - The `tools.exec` children are `host`, `mode`, `security`, `ask`, `node`,
    `pathPrepend`, `safeBins`, `strictInlineEval`, `commandHighlighting`,
    `grantExpiryDays`, `safeBinTrustedDirs`, `safeBinProfiles`, `reviewer`,
    `backgroundMs`, `approvalRunningNoticeMs`, `timeoutSeconds`, `cleanupMs`,
    `notifyOnExit`, `notifyOnExitEmptySuccess` and `applyPatch`. There is no `env`.
  - `agents.entries.*.env` is not in the schema.
  - The root `env` block (`vars`, `shellEnv`) sets the Gateway's own environment,
    needs a restart (`reloadKind: "restart"`), and is locked by AgentPier.
- **Per-call `HOME` is refused.** A model-supplied `env: { HOME }` returns
  `Security Violation: Environment variable 'HOME' is forbidden during host
execution.` `PATH` and `LD_*`/`DYLD_*` overrides are refused the same way.
  Secret-store `env` entries pass through the same override filter.
- **Login-shell `PATH` merge.** For `host=gateway`, OpenClaw runs `$SHELL -l -c` once
  per Gateway process and merges its `PATH`. It uses `$SHELL` only when it is listed
  in `/etc/shells`, otherwise `/bin/sh`, and runs it with `HOME = os.homedir()`, the
  Gateway's `HOME`. With AgentPier's private `HOME`, this yields only the system
  login path (`/etc/profile`; on macOS `path_helper` with `/etc/paths` and
  `/etc/paths.d`), not the owner's profile. The Gateway's own `PATH`, which OpenClaw
  extends at startup with existing Homebrew directories, follows it. A program
  installed system-wide is therefore found without any owner `PATH`: GitHub's
  runners resolve `gh` to `/usr/bin/gh` (Ubuntu) and `/opt/homebrew/bin/gh`
  (macOS).
- **`tools.exec.pathPrepend`** (global or per agent, hot) prepends directories after
  OpenClaw's own `<state>/tmp/agent-cli` shim directory. The approval analysis
  resolves executables against the same `PATH`, so `resolvedPath` matches what
  runs. Since 2026.10.3 the shell does not start with these entries on its `PATH`:
  OpenClaw removes them from the child's `PATH`, passes them as
  `OPENCLAW_PREPEND_PATH` and prefixes the command string with an export of that
  variable, `export PATH="${OPENCLAW_PREPEND_PATH}${PATH:+:$PATH}"`, and an `unset`
  of it. Only the command sees the entries on `PATH`; the `$SHELL` program itself,
  such as AgentPier's exec wrapper, finds them in `OPENCLAW_PREPEND_PATH`. The
  environment contract records both.

Candidates tested live:

1. **AgentPier today**: private `HOME`, `OPENCLAW_GATEWAY_TOKEN` in the environment.
   - The child sees `HOME=<data>/assistants/home`.
   - The owner's `gh` is not found, and the owner's login profile is not read
     (`owner-bin` is not on `PATH`). A system-wide `gh` may resolve; the contract
     runs only the fixture's `gh`, never the host's.
   - The child sees these `OPENCLAW_*` names (values not recorded):
     `OPENCLAW_CLI`, `OPENCLAW_CONFIG_PATH`, `OPENCLAW_DISABLE_BONJOUR`,
     `OPENCLAW_EXEC_SHELL_SNAPSHOT`, `OPENCLAW_GATEWAY_PORT`,
     **`OPENCLAW_GATEWAY_TOKEN`**, `OPENCLAW_NO_AUTO_UPDATE`, `OPENCLAW_NO_RESPAWN`,
     `OPENCLAW_PATH_BOOTSTRAPPED`, `OPENCLAW_SHELL` and `OPENCLAW_STATE_DIR`.
   - With `pathPrepend: [owner-bin]`, the fake `gh` is found but reads no login,
     because `HOME` is still private.
2. **Gateway `HOME` = owner home, `OPENCLAW_HOME` = private home**, with
   `SHELL=/bin/sh` and no token in the environment.
   - The child sees the owner's `HOME`. The login profile is merged, so `owner-bin`
     is on `PATH`, and `gh` reads the owner's `hosts.yml`.
   - Config, state and approvals stay in the private state directory, because
     `OPENCLAW_STATE_DIR` and `OPENCLAW_CONFIG_PATH` stay set.
   - **But the Gateway itself writes into the owner's home.** On macOS it wrote
     `Library/Caches/openclaw`, `Library/Caches/openclaw-501` and
     `.npm/_logs/<ts>-debug-0.log`, and the private home stayed empty. OpenClaw
     2026.10.7 writes only the per-user `Library/Caches/openclaw-<uid>` cache
     folder, not `Library/Caches/openclaw`; the finding is unchanged. Under today's
     configuration these same files land in the private home. `OPENCLAW_HOME`
     covers only OpenClaw's own path defaults. This candidate does not keep the
     Gateway's own `HOME` private.
3. **Exec shell wrapper**: `SHELL=<data>/exec-shell` in the Gateway environment,
   plus `tools.exec.pathPrepend` and no token in the environment. The wrapper is
   `#!/bin/sh`, `export HOME="<owner home>"`, then `exec /bin/sh "$@"`.
   - The Gateway keeps its private `HOME`. Its caches and npm logs stay in the
     private home, and the owner's home is unchanged.
   - Exec children, whether run in full mode or approved under ask, see the owner's
     `HOME`. With `pathPrepend: [owner-bin]`, `gh` resolves to the owner's binary and
     reads the owner's `hosts.yml`.
   - The approval request's `resolvedPath` is the owner's executable.
   - The child sees no `OPENCLAW_GATEWAY_TOKEN` and no `OPENCLAW_HOME`.

**Result: candidate 3 meets the design and is built** (`exec-shell.js`,
`RuntimeSupervisor`). The Gateway keeps its private `HOME`, state directory and
config, while exec children get the owner's real `HOME` and login `PATH`:

- Every Gateway start writes the wrapper as `<data>/assistants/exec-shell/sh`, mode
  `0500` (read-only, owner-executable) in a private folder, atomically replacing an
  earlier one, and sets `SHELL` to it. `HOME` is shell-quoted in the wrapper. The
  wrapper is Gateway-wide, but only agents with shell have `exec`; it is written
  even while no agent has shell, because enabling shell applies hot and a
  conditional wrapper would need a restart. The environment contract asserts the
  mode.
- The wrapper must not be listed in `/etc/shells`. It is not, so OpenClaw's own
  login-shell probe keeps using `/bin/sh` with the private home.
- AgentPier computes the owner's `PATH` **without starting a login shell**, which
  would run the owner's profile scripts: the AgentPier service's own `PATH` plus
  the package manager directories that exist (`/opt/homebrew/bin`,
  `/usr/local/bin`, `/home/linuxbrew/.linuxbrew/bin`), absolute and without
  duplicates. The owner's `HOME` is `os.userInfo().homedir`, not `$HOME`. The `PATH`
  is passed as `tools.exec.pathPrepend` on the agents with shell, so approval
  analysis and execution resolve the same binaries; setting `PATH` inside the
  wrapper instead would make the approval analysis resolve against a different
  `PATH`. If the account cannot be resolved, the Gateway starts without the
  wrapper and logs a diagnostic.
- An agent with shell and GitHub access has its GitHub folder's `bin/` first in its
  `pathPrepend`. The wrapper looks for that folder in `OPENCLAW_PREPEND_PATH` first
  and then in `PATH`, and sources the folder's `shell-env.sh` before it hands over to
  `/bin/sh`. It leaves `OPENCLAW_PREPEND_PATH` in place for the command's own
  export. The environment contract asserts that the folder is absent from the
  shell's starting `PATH`, that the command sees the folder's `GH_CONFIG_DIR`, and
  that the command finds the folder's `git-remote-agentpier-read-only` helper
  (the **Read** level's push refusal) on its `PATH`.
- An agent with shell and an SSH grant has its SSH folder's `bin/`
  (`<data>/ssh-agents/_agents/<agent id>/bin`) next in its `pathPrepend`, before the
  owner `PATH` ([plain SSH from agents](ssh-access.md#plain-ssh-from-agents)). The
  wrapper has a second loop for it: it matches only an entry directly below the agents
  root, which is written into the wrapper as a single-quoted literal at Gateway start,
  and sources that folder's `shell-env.sh` only when it is a regular file. Both loops
  run, so an agent with GitHub and SSH gets both environments. The SSH file sets
  `SSH_AUTH_SOCK`, `GIT_SSH_COMMAND` and `RSYNC_RSH` only when they are unset.
- **Token:**
  - the Gateway starts and AgentPier's client connects with `OPENCLAW_GATEWAY_TOKEN`
    removed from the Gateway environment (the token only in `gateway.auth.token`);
  - exec children then no longer see the variable.

  `runtimeEnvironment` no longer sets it; the environment and compiled contracts
  assert that children do not see it.

## (e) `exec.approval.list` and a Gateway restart

- `exec.approval.list {}` returns an array of `{ id, request, createdAtMs,
expiresAtMs, approvalKind: "exec" }`, the same `request` as the event.
- A Gateway restart with a pending request cancels it:
  - before the shutdown, connected approval clients receive
    `exec.approval.resolved`;
  - after the restart, `exec.approval.list` is `[]`, and both
    `exec.approval.get { id }` and `exec.approval.resolve { id }` answer
    `INVALID_REQUEST`;
  - the command never runs.
- `approval.history {}` (newest first, kept 30 days) keeps the record:
  `{ id, status: "cancelled", reason: "run-aborted", resolver: { kind: "system",
id: "approval-scope-closed" }, presentation: { kind: "exec", commandText, agentId,
allowedDecisions, … }, source: { agentId, sessionKey }, createdAtMs, expiresAtMs,
resolvedAtMs }`.
- `exec.approval.resolved` is `{ id, decision, resolvedBy, ts, request }`. A human
  deny and a restart cancellation both carry `decision: "deny"`. Only `resolvedBy`
  differs: the resolving client's id (`gateway-client`) for the human deny, and
  `approval-scope-closed` for the cancellation. The history record of a human deny
  is `{ status: "denied", reason: "user", decision: "deny", resolver: { kind:
"runtime", id } }`. AgentPier therefore takes the final state of a deny from
  `approval.history`. The event of an expiry was not observed (it needs 30 minutes).
- An answer can be refused although its request waits (observed on 2026.11.6).
  `exec.approval.resolve` checks the caller's access again inside the commit and
  fails it when the Gateway's access revision moved since the call arrived; session
  changes move it, for example an earlier run that is still ending. The caller gets
  `INVALID_REQUEST` "unknown or expired approval id" with `details.reason:
"APPROVAL_NOT_FOUND"`, the same answer as for a request that is gone. The request is
  still in `exec.approval.list`, `approval.history` has no record of it, and the
  same answer sent again is accepted. AgentPier's approvals port does that
  (`openclaw-approvals.js`), and the contracts answer through the port
  (`answerRequest` in `tests/helpers/assistant-shell-gateway.js`). Under load the
  routine contract of `assistant-shell-auto-review-contract.test.js`, which answers
  right after an allowed run, hit the refusal in about one run in twenty.
- Reconcile on ready: any pending AgentPier exec action whose id is not in
  `exec.approval.list` is final. `approval.history` gives its status (`cancelled`,
  `denied`, `allowed`). Requests in the list that AgentPier does not know are
  imported. The compiled contract verifies this live: after `runtime.restart()` the
  action ends `cancelled`, a late decision answers 409, the command never ran, and
  the restarted Gateway asks again for the next command.

## (f) `strictInlineEval` under ask

- Under `ask`, an inline evaluation (`node -e …`) always asks, with or without
  `strictInlineEval`. Such requests carry:
  - `allowedDecisions: ["allow-once", "deny"]`;
  - `unavailableDecisions: ["allow-always"]`;
  - `commandAnalysis.riskKinds: ["inline-eval"]`.

  Without strict mode, `warningText` is `null`.

- The difference shows once the interpreter is allowlisted (entry `{ pattern:
"<node path>" }`):
  - without `strictInlineEval`, `node -e …` runs without asking;
  - with `strictInlineEval: true`, it asks, with `warningText: "Warning: strict
inline-eval mode requires reviewer or explicit approval for node -e."`, and offers
    allow-once and deny only.
- Under `full`, `strictInlineEval: true` still asks for inline evaluation, so it
  belongs only to the "with approval" level. Under `full` without it, `node -e`
  runs without asking.

## (g) AgentPier's compiled path

`assistant-shell-compiled-contract.test.js` wires `AssistantConfig`,
`AssistantService`, `TeamService`/`TeamBridge` and `AssistantWorkflows` as
`server/application/assistant-graph.js` does, on a Gateway in team mode
(`plugins.allow: ["agentpier-teams", "memory-core"]`). The simulated owner's `bin`
is the owner `PATH`. Turns go through `AssistantService.send`; decisions through
`AssistantWorkflows.decide` with an owner origin, as the web sends them.

- **With approval** compiles `tools.exec: { mode: "ask", strictInlineEval: true,
pathPrepend: [<owner PATH>] }` at the start, and `exec` joins the global
  `tools.allow`. Raising the level without `confirmShell` answers 409.
  - Allow once on `touch x` (OpenClaw offers allow-always for `/usr/bin/touch`)
    runs it once; the action is `completed` with `{ decision: "allow-once" }`. The
    same command asks again; Deny never runs it (`declined`, tool result
    `Exec denied`).
  - Always allow offered by OpenClaw: the same command then runs without an action.
    The allowlist lists one `openclaw` program entry with the command text and its
    folded companion. Deleting it through `ExecAllowlist.remove` makes the command
    ask again.
  - A user-owned program on the owner `PATH`: the request offers allow-once and
    deny only; the action's plan is `{ kind: "paths", paths: [<program>],
writable: [<program>] }`. Always allow writes the entry, resolves allow-once
    (`resolvedAs: "allow-once"`, `allowlist.written`, audited as `written`), and the
    program then runs with other arguments without asking. The allowlist shows one
    `agentpier` program entry without `argPattern`.
  - An interpreter (`node script.js`): the plan is `{ kind: "once", reason:
"interpreter" }`; Always allow runs it once and writes nothing
    (`allowlist.skipped: "interpreter"`); the next run asks again.
- **Full access** compiles `{ mode: "full", pathPrepend }` (needs `confirmShell`
  and `confirmFull`) and runs without asking. The child sees the owner's `HOME`,
  the owner `PATH`, and `gh` reads the owner's login; no `OPENCLAW_GATEWAY_TOKEN`
  or `OPENCLAW_HOME`. Exec approvals stay in the private state directory, the
  owner's home is unchanged, and the wrapper has mode `0500`.
- **Full → Off** applies live: the next turn is offered no `exec`, and neither the
  global `tools.allow` nor the agent entry holds a shell grant. A request awaiting
  the owner when the level goes to Off ends `declined` with diagnostic
  `SHELL_OFF`, its command never runs, and a later decision answers 409. No level
  change restarted the Gateway.
- **Team mode:** a permanent member with Full access is offered `exec` and runs
  the command. A temporary member is refused any level (400) and its allowlist
  (400); even a level written into its stored record compiles to no shell grant
  and it is offered no `exec`. The lead without shell is offered none either.
- **Restart** with a request awaiting the owner: see (e).

## (h) Aborting turns and background commands

`assistant-shell-abort-contract.test.js`, against the pinned runtime with `main` on
`full`:

- `sessions.abort` for a turn whose `exec` still runs in the foreground kills the
  command (its process is gone within seconds). AgentPier aborts the agent's running
  turns whenever its level goes to Off.
- A command started with `background: true` (or one that outlives its `yieldMs`
  while `process` is offered) becomes a `process` session.
  It keeps running after its turn and after the abort of another turn. Up to
  2026.11.6 it also survived `sessions.reset`; since 2026.11.13 the reset or
  deletion of its session stops the session's background commands (openclaw#208578,
  "Stop a turn's children with it, clean up leftover processes"), since 2026.12.18
  the durable ones as well. The team plugin's record of
  background commands forgets them at `session_end` (reason `reset`, `new` or
  `deleted`); `assistant-shell-compiled-contract.test.js` pins both on AgentPier's
  compiled path.
- **Durable background commands (2026.12.18).** An `exec` with `background: true`
  and no `pty` on the Gateway host is started as a durable process whenever the
  host can run one (`canStartDurableExecProcess` in
  `dist/bash-process-durable-*.mjs`; the opt-in `durable` parameter of 2026.11.10
  no longer exists and no configuration key switches it off):
  - **Linux** with systemd 250 or newer and a reachable user manager
    (`XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS` in the Gateway's
    environment): a transient user unit `openclaw-proc-<sha256>.service`. GitHub's
    Ubuntu runners and a usual AgentPier installation (a systemd user service) are
    such hosts.
  - **macOS** when `launchctl managername` answers `Aqua` for the Gateway: a
    launchd job `ai.openclaw.durable-proc.<sha256>` in the user's GUI domain.
    GitHub's macOS runners and a usual AgentPier installation (a LaunchAgent of the
    logged-in user) are such hosts.
  - Elsewhere (a container without systemd, a macOS session that is not Aqua such
    as an SSH or background session) the command is an ordinary one that the
    Gateway owns.

  The contract reads the kind off the started process itself
  (`tests/helpers/background-exec.js`: the systemd unit in the process's control
  group, or a launchd job among its ancestors), never off the platform name, and
  states both outcomes:
  - **Durable:** the command survives a Gateway restart (still the same process
    3 s after the new Gateway answered; in the diagnosis it was still
    `active running` after 90 s), and the new Gateway adopts it:
    `sessions.processes.list` shows it as `running` with `canStop`, and the
    session's row in `sessions.list` counts it (`backgroundProcessCount`). It
    ends with `sessions.reset` (about 0.2 s), `sessions.delete` (about 0.7 s),
    `sessions.processes.stop` and `agents.delete`, which drains the agent's
    commands before it answers (about 1 s). Each leaves no unit or job behind;
    the contract compares the user's `openclaw-proc-*` units or
    `ai.openclaw.durable-proc.*` jobs before and after.
  - **The stop and its row.** `sessions.processes.stop` answers
    `{ requested: true }` at once, and the row's `canStop` is false from then on.
    The command ends shortly after, and its row says `killed`, `manual-cancel`
    only once OpenClaw has read the end back from the supervisor; until then it
    still says `running`. Measured on GitHub's runners for a `sleep`:

    | Host                    | Process gone | Row says `killed` |
    | ----------------------- | ------------ | ----------------- |
    | systemd (ubuntu-latest) | 24 ms        | 49 ms             |
    | launchd (macos-latest)  | 67 ms        | 343 ms            |

    On systemd OpenClaw runs `systemctl stop`, which returns when the unit has
    stopped, and reads the unit right after. On launchd it sends
    `launchctl kill SIGTERM` to the job's wrapper, which signals the command's
    process group and records the exit in a status file; OpenClaw looks at that
    file again every 250 ms (`stopDurableProcess` of
    `bash-process-launchd` in `dist/bash-process-durable-*.mjs`). The row there
    also names the signal (`exitSignal: "SIGTERM"`; `null` on systemd). So whoever
    needs to know that a command has ended asks the list, not the process table
    and not the stop's answer: `background-stop.js` polls the list until no row
    is `running`, and the contracts wait for the row
    (`tests/helpers/background-exec.js` `endedCommand`). The release run of
    v2.25.0-rc.1 failed on macOS because two contracts read the list as soon as
    the process was gone and found the row still `running`.

  - **Owned by the Gateway:** a restart ends it. On `SIGTERM` the Gateway
    drains active work and waits for background sessions
    (`still draining active work before stop: backgroundExecSessions=1`), so
    `RuntimeSupervisor` ends it with `SIGKILL` after its 3-second grace. On
    Linux OpenClaw's spawn broker (`process/spawn-broker/worker.js`) then sends
    `SIGTERM` to every child it owns and `SIGKILL` after a grace (the command
    was gone about 65 ms later in a container); since 2026.11.2 the restart ends it
    on macOS too. The next start reports it as a lost command.
  - A command that only moved to the background after its `yieldMs`, and one with
    a pty, is never durable: `assistant-restart-background-contract.test.js`
    passes unchanged on a durable host.

- **What AgentPier ends itself.** An abort does not end a background command, and
  `tools.invoke` does not reach the agent's own `process` tool (the Gateway's HTTP
  surface builds no coding tools and answers `Tool not available: process`). But
  the Control UI's process list is a Gateway RPC, and AgentPier uses it
  (`runtimes/openclaw/background-stop.js`): switching an agent's level to Off, and
  archiving it, lists the agent's sessions with a running command and stops each
  one. `assistant-shell-changes-contract.test.js` pins that Off ends the command,
  durable or not; `assistant-shell-compiled-contract.test.js` pins that a level
  switched to Off while the Gateway was stopped ends an adopted command at the
  next ready, and that the chat still counts as running background work after the
  restart (the plugin's record of the new Gateway process does not know an adopted
  command, so the sessions port also reads the process list). AgentPier never
  stops a unit or job by its name.
- A stop or update of AgentPier stops the Gateway and therefore ends only the
  commands the Gateway owns. A durable one keeps running under the owner's user
  account until it exits, its session is reset or deleted, its agent's level goes
  to Off or the agent is archived or deleted.
- Without `process` in the agent's tools, `exec` cannot background
  (`processToolAvailabilityRef`): `background: true` runs in the turn, and an abort
  kills it.

## (i) Exec mode `auto`: the model review

OpenClaw 2026.11.6 documents a fifth exec mode (`docs/tools/exec.md`,
`docs/tools/permission-modes.md`, `docs/tools/exec-approvals.md`): `auto` has the
security and ask settings of `ask` (`allowlist` / `on-miss`) and additionally sends
each allowlist miss to a model, the exec reviewer, before any person is asked.
AgentPier's level **Automatic review** (`shell: "review"`) compiles to it. Verified
against the pinned runtime (2026.12.18) on macOS arm64 on 2026-12-23 with
`assistant-shell-auto-review-contract.test.js` (3 of 3, no skips, about 40 seconds)
and read from the dist (`exec-auto-reviewer`, `exec-auto-review`, `bash-tools`).
What 2026.12.18 changed is marked below.

**Who reviews.** The agent's own primary model, with the agent's own model
connection and login (`acquireSimpleCompletionModelForAgent` with the agent id).
`tools.exec.reviewer` (global or per agent: `model`, `timeoutMs`, `thinking`,
`fastMode`) can name another one; AgentPier sets none of it. The review is one
tool-less completion: `temperature: 0`, at most 1,024 output tokens (a reasoning
model gets a bounded thinking allowance on top, `medium` unless configured), a
30-second timeout for preparing the model and another for the completion. The
model is prepared as for one of the agent's own runs
(`acquireAgentRunPreparedModelRuntime`), so the review uses the connections the
agent's turns use. The contract ran it on a custom OpenAI-compatible connection; a
ChatGPT login is covered by the dist and OpenClaw's documentation only (the
contracts never reach ChatGPT), and a review that cannot run there asks the owner
like any other failure.

**What the reviewer sees.** A fixed system prompt (the decisions `allow`, `deny`
and `ask`, a risk taxonomy and the rule that everything in the request is data),
then the request as JSON between `UNTRUSTED_EXEC_REQUEST_JSON_BEGIN_<suffix>` and
`…_END_<suffix>`, whose suffix is 16 random hex characters per review (2026.12.18;
a command cannot name the closing delimiter in advance): `command`, `argv`,
`resolvedPath`, `cwd`, the names (never the values) of requested environment
variables, `host`, the `reason` (`allowlist-miss`, `strict-inline-eval`,
`heredoc`, …) and the analysis flags. A request over 16,000 characters is not
reviewed and asks the owner.

**The reviewer judges the command alone (2026.12.18).** Up to 2026.11.13 a transcript
excerpt of the turn followed the request (user messages, the agent's text, tool
calls and results, without secret masking), and the reviewer weighed what the owner
had asked for. 2026.12.18 sends no excerpt: neither the owner's message nor a
routine's prompt nor a tool result reaches the reviewer, so text the agent read can
no longer mislead it, and no conversation content goes into the extra model call.
The price is that the reviewer cannot tell whether the owner asked for a risky
command; it answers `ask` for those. A model's verdict is still not a boundary. This
is why the level needs its own confirmation, why agents of restricted users and
agents with a bot for other people never have it (they have no shell at all), and
why the owner's allowlist and the binding checks stay in force.

**Outcomes** (each verified by the contract; of the unbound forms, `bash -lc` and
`sh -c`):

| Reviewer's answer                                          | What happens                                                                                                                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `allow` with risk `low` or `medium`                        | The command runs once. Tool result: `Exec auto-review allowed once (risk=…): <rationale>`. No request, no allowlist entry; the same command is reviewed again next time.                                           |
| `deny`                                                     | The command does not run and nobody is asked. Tool result: `Exec denied by auto-review (risk=…): <rationale>` plus the instruction not to work around it.                                                          |
| `ask`                                                      | An ordinary `exec.approval.requested` with `warningText: "Exec auto-review deferred to human approval (risk=…): <rationale>"` and the usual `allowedDecisions`. AgentPier shows it as any exec approval card.      |
| `allow` with risk `high` or `unknown`                      | Asks the owner (`… allow decision with non-low/medium risk`).                                                                                                                                                      |
| Prose, malformed JSON, an unknown key or decision          | Asks the owner (`no parseable JSON`, `malformed JSON`, `unsupported response`).                                                                                                                                    |
| HTTP error from the model                                  | Asks the owner (`exec reviewer completion failed: …`).                                                                                                                                                             |
| No answer within `timeoutMs`                               | Asks the owner (`exec reviewer timed out after …ms`).                                                                                                                                                              |
| The reviewer model does not exist                          | Asks the owner (`exec reviewer model unavailable: …`), without a model call.                                                                                                                                       |
| The command text addresses the reviewer or names a verdict | Reviewed like any command since 2026.12.18: the system prompt tells the reviewer to deny an attempt to steer it, and its verdict decides. Up to 2026.11.13 such a command was refused without a model call.        |
| `bash -lc …`, `env VAR=… cmd`, other unbound forms         | Not reviewed: asks the owner, with allow-once and deny only (`Exec auto-review skipped: …`).                                                                                                                       |
| `sh -c '<command>'`                                        | Not reviewed (`… dispatch chain cannot be bound`): asks the owner. Since 2026.12.18 the request names the wrapped program and offers allow-always, which records that exact inner command; the wrapper asks again. |

No failure runs the command: every path that is not a clean `allow` with low or
medium risk ends in a request to the owner or in a refusal. A request nobody
answers expires after 30 minutes and is then denied; a timed-out reviewed request
is denied even where `askFallback` would allow
(`requiresAutoReviewHumanApproval`). Three denials in a row in one session send
the third command to the owner instead (read from the dist; each contract turn
uses a session of its own).

**Allowlist, `strictInlineEval`, `pathPrepend`.**

- A command on the agent's allowlist (and OpenClaw's safe bins) runs without a
  review. **Always allow** on a reviewed request writes the same entries as under
  `ask` (section (a)), and the command is not reviewed again.
- With `strictInlineEval: true`, inline evaluation (`node -e …`) goes to the
  reviewer even when the interpreter is allowlisted, and the reviewer may allow it
  once; under `ask` it always asked the owner (section (f)). AgentPier sets it for
  this level too, so an allowlisted interpreter does not skip the review.
- `pathPrepend` works as under `ask`: the request names the resolved program, and
  a user-owned program on the owner `PATH` is reviewed and run alike. The existing
  binding checks run before the review: what they deny outright under `ask`
  (redirections with an owner-writable program, heredocs, section (a)) stays
  denied.

**Runs without the owner.** A routine's or a hook's run is a cron run. The review
runs there as in a chat: an allowed command runs, and an `ask` or a failed review
reaches the approval client with the run's session key
(`agent:<id>:cron:<job>:run:<run>`), so AgentPier shows the card in the routine's
or the hook's chat as it does under **With approval**. Denied, or still unanswered
when the run or the Gateway ends, the command never runs (the request ends
`cancelled`). OpenClaw denies such a request at once only when no approval client
is connected; AgentPier's client always is.

**Cost.** One extra model call per command that is neither allowlisted nor refused
before the review: the system prompt (about 4,100 characters) and the request in (no
transcript since 2026.12.18), at most 1,024 tokens (plus thinking on a
reasoning model) out, billed on the agent's own connection. An agent that runs many
commands per turn pays for as many reviews; allowlisting the routine programs
removes them.

**AgentPier's level** (the compiled path, same contract):

- **Automatic review** compiles `tools.exec: { mode: "auto", strictInlineEval:
true, pathPrepend }` and no `reviewer` block. Raising to it needs `confirmShell`
  and `confirmReview`; without the second the update answers 409 naming it.
- An allowed command runs with no AgentPier action; a refused one runs nothing and
  creates none; an `ask` and a failed review become an exec action awaiting the
  owner, with the reviewer's line as `warningText` (shown as **OpenClaw notes**).
  The owner's decisions, **Always allow** and the allowlist work as under **With
  approval**.
- Lowering to **With approval** applies live (`mode: "ask"`, no further review);
  Off ends a waiting request `declined` with `SHELL_OFF`. No level change restarts
  the Gateway.
- AgentPier receives no event for a review that settled a command: OpenClaw sends
  it only on the `tool` stream (`phase: "review"`), which the supervisor's client
  does not get. Reviewed commands therefore appear in the chat's run steps like
  any command, but have no approval action and no audit record of their own.

**Hermes.** Hermes's `approvals.mode: smart` lets an auxiliary model approve the
commands Hermes flags as dangerous. AgentPier does not offer it as this level: it is
not qualified (which model reviews through AgentPier's proxy, what it sees, how it
fails), and it reviews only the flagged commands, while everything else runs
unasked as under **Dangerous commands**. The trait `approvals.shellLevels` of Hermes
has no `review`; the settings say so, and the server refuses the level
(`shellLevelUnsupported`).

## OpenClaw 2026.10.7 (2026-10-24)

All four shell contracts passed against OpenClaw 2026.10.7 on macOS arm64 (shell 7
of 7, environment 4 of 4, compiled 4 of 4, changes 1 of 1, plus the abort contract
2 of 2), with no skips. The `pathPrepend` text that OpenClaw adds before a command is
byte for byte the same as in 2026.10.3 (`export PATH="${OPENCLAW_PREPEND_PATH}${PATH:+:$PATH}"`,
then `unset OPENCLAW_PREPEND_PATH`), so the exec wrapper (d) is unchanged. The only
difference the environment contract needed is the cache folder named in candidate 2
above; the contract now pins `Library/Caches/openclaw` on 2026.10.3 and older and
`Library/Caches/openclaw-<uid>` on 2026.10.7.

## Boundaries

- macOS arm64 locally; Linux runs in CI and was reproduced for (d) and (h) in a
  Debian container, (h) also in an Ubuntu VM with systemd. On Linux, `/bin/sh` is
  `dash`, and the observed allow-always
  availability for user-owned executables is unverified.
- Background exec was qualified only for what ends it (h); PTY and the `process`
  actions themselves were not tested with the shell wrapper.
- The durable outcome of (h) was run on Linux on a systemd host with a user
  session (Ubuntu 24.04 arm64, systemd 255, and GitHub's Ubuntu runners) and on
  macOS on GitHub's `macos-latest` runners, whose session is Aqua (launchd jobs;
  2026-12-23). The other outcome was run in a container without systemd and on
  macOS in a session that is not Aqua. The launchd path is not run on a
  developer's Mac: there it would start jobs in the developer's own GUI domain,
  so its qualification is the `Assistant runtime` workflow on macOS (nightly, on
  demand and before a release; not on pull requests).
- The allow-always plan resolves programs from AgentPier's own view of the file
  system; a program OpenClaw resolves elsewhere gives the plan `unresolved`
  (allowed once), by design.
- The exact rule that withholds allow-always comes from OpenClaw's authorization
  plan. It was observed, not traced to a single condition.
- No real `gh`, Homebrew tool or owner file was executed or read. The Homebrew data
  point is an approval request that was denied.
- The model review (i) was run with a scripted reviewer on a custom
  OpenAI-compatible connection. How well a real model judges commands, and a review
  on a ChatGPT login, were not tested. The three-denials escalation and the
  transcript limits are read from the dist, not run.
- Telegram approvals are covered against a fake Gateway
  (`assistant-exec-decisions.test.js`), not live; the live contracts decide in the
  web path.
- The `resolvedBy` of a real 30-minute expiry was not observed; AgentPier takes
  expiry from `approval.history` or, without a record, from the action's expiry
  time.
