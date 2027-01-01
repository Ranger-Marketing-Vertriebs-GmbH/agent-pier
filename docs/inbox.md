# Inbox

The **Inbox** (German **Eingang**, "Waiting on you") collects every decision that
waits for you, wherever it came from, so you do not have to visit each chat, run and
agent to find it. It sits in the sidebar directly under the brand with a live count; on
a phone the header shows an inbox icon with the same count. The sidebar **Menu** does not
repeat it. **Agents › All agents** shows how many agent approvals wait, with a link to
the **Agents** tab here. The start page shows the first items under **Needs you**, and
each card opens its item here (see [start page](system-status.md#start-page)).

The **Control Room** below Inbox groups work by Composer order. A waiting decision there opens the same session or pipeline as **Open in context** in the inbox. See [Autopilot orders](autopilot-orders.md).

## What it lists

| Tab           | Items                                                                                                                                                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Questions** | Questions a coding CLI asks in a running session and waits for (Codex in plan mode, Claude Code, OpenCode), a session whose CLI asks in its own terminal dialog ([Waiting in the terminal](#waiting-sessions)) and [questions your agents ask](agents.md#questions-from-the-agent) while their turn waits |
| **Approvals** | Permission requests of a coding CLI in a running session, such as a tool call, a workspace trust, Codex hooks or a Claude startup or auto mode dialog, and a session whose approval waits in the CLI's own terminal dialog ([Waiting in the terminal](#waiting-sessions))                                 |
| **Gates**     | Pipeline runs that wait for a human decision at their current stage                                                                                                                                                                                                                                       |
| **Agents**    | Agent requests that wait for approval (shell and SSH commands, coding tasks, memory entries, team member permissions, emails to send, hook and SSH access proposals), team proposals, the [memory review after a model switch](agents.md#memory) and [unresolved agent work](#unresolved-agent-work)      |

**All** shows everything; every tab shows its count. Items about to expire (within 15
minutes, such as an agent's shell command) come first, soonest first; everything else
follows with the longest waiting first. A gate's row names its stage, the pipeline, the
project folder and the first line of the run's task.

## Answering

Select an item to open it in the detail pane. The pane is titled like its row (a CLI
question by its header, other items by their own title or their kind) with the kind and
source below. The pane shows the same card you would
see in place: the native question or approval from the session's chat, an agent's
question with the card of its chat, the gate
decision from the run (with the run's spec when it has one, see
[pipelines](pipelines.md#spec-and-acceptance-criteria), the risky paths of a risk gate or why its check could not run,
see [pipelines](pipelines.md#risk-gate), the tokens a run reported against its budget with
**Raise budget and continue**, see [pipelines](pipelines.md#token-budget), and a stage's question for you; for a
[parallel review group](pipelines.md#parallel-review-groups) the members that wait for a
decision and the group's own restart or override, while decisions on a single member are
made in the run view), the agent's
approval card, the
team proposal or the memory review card. Answering there
has the same effect as answering in place, because the card uses the same endpoint and
the same checks. **Open in context** opens the session chat, the run or the agent's
chat instead. The list has no quick actions; a decision is always made on the full
card.

Answered or expired items leave the list without a reload. Every item has a stable
address, `/inbox/<type>/<id>`, where the type is `question`, `approval`, `gate`,
`action`, `team`, `memory-review` or `unresolved`. An address of an item that no longer waits shows **Already done**
with the decision and its time when the audit log recorded it within the last 24 hours,
and **No longer waiting** otherwise (for example after the CLI dialog was answered in
the terminal long ago, or an approval expired). A native request that ended without an
answer from AgentPier says why: answered in the terminal, the CLI moved on to a later
step, the CLI stopped asking, the session ended, or it expired and the CLI asks in its
own terminal dialog now.

## Memory review after a model switch

When an agent's model changes and its chats start fresh, the new model reviews the
agent's memory. If it finds entries that only record what an earlier model refused or
limited itself, the **Agents** tab shows one card **Memory after a model switch** for the
switch (type `memory-review`). It lists the entries with their file, each set to
**Archive** or **Keep**; **Apply** carries out your choices (the card then reads
**Applied**). Only you see and decide it; see [Memory](agents.md#memory).

## Unresolved agent work

Agent work that has not moved for more than 24 hours shows on the **Agents** tab as
**Unresolved work**, so you find it before it blocks an OpenClaw update
([runtime updates](assistant-runtime-updates.md#blocker-items)):

- **Telegram input still open**: an input in an agent's Telegram channel that was
  neither delivered nor reviewed, such as one stuck in "Outcome reviewed in chat".
  It links to the agent's **Channels › Telegram activity**, where **Acknowledge
  without resending** closes it without sending anything.
- **Chat turn with unknown outcome**: an uncertain or interrupted turn nobody
  reviewed. It links to the chat.
- **Agent action without progress**: an action approved, executing, running or of
  unknown outcome that has not changed for a day. It links to the agent's chat. A
  coding session an agent started successfully is not listed: its start keeps the
  state running as the launch receipt, and it blocks no update.

The day is counted from the input's or turn's arrival and from the action's last
change. The card says what to do and **Open in context** opens the place; the inbox
itself changes nothing. The item leaves as soon as it is resolved there, like every
other item, and its address then shows **No longer waiting**. A user's own chats and
Telegram channel stay with that user and never appear in the owner's inbox.

These items send no push notification. They are reminders of work that already
waits elsewhere, not new decisions, and several can appear at once after a day; a
push for each would be noise. No existing event fits either: **Agent approval** means
a new request to decide, and **Problems** are host or session failures
([notifications](notifications.md#what-notifies-you)). They do count in the inbox
badge and the installed app's badge.

## Claude Code approvals and plans

A Claude Code tool approval offers **Allow once**, **Deny** and, when Claude proposes
a "don't ask again" rule for the call, **Always allow**. The card lists the rules
before you decide, for example `Bash(npm test:*)`. Always allow saves them as allow
rules in the user settings of the session's Claude account (`settings.json` in its
own `CLAUDE_CONFIG_DIR`), so they apply to that account in every project and never to
another account. Rules are never written to a project's `.claude/` folder, which
every account opening the folder would share. Remove a rule with `/permissions` in
the terminal or in that `settings.json`.

When a subagent asks, the card names it (a session started with `--agent` asks as
the main agent and shows no such line), for example **From the general-purpose
agent**. A subagent's approval waits in chat as long as the main agent's, and
approving or denying it in the terminal removes the card.

When Claude leaves plan mode (`ExitPlanMode`), the card shows the proposed plan as
Markdown with **Approve and auto-accept edits**, **Approve and review each edit** and
**Keep planning**. Approving switches the session to the chosen permission mode for the
rest of the session; Keep planning stops Claude in plan mode so you can send feedback
in chat, or [with a note](#denying-with-a-note) right on the card. Switching the permission mode outside such a plan approval stays in the
terminal (Shift+Tab).

Claude Code (2.1.329 and later) reads the plan from its plan file and passes it to the
approval hook as `plan` and `planFilePath`. It acts on an approval only when the hook
returns that input as `updatedInput`; without it, Claude keeps the card's answer
unused and shows its own "Ready to code?" dialog. AgentPier therefore returns the
unchanged input with each approval and the chosen mode as a session `setMode`.

Opening the Terminal tab while a plan or tool approval waits hands it to Claude's own
dialog: the card leaves chat and the inbox, and chat shows "Claude is waiting in the
terminal for your approval" until you answer there, send a message, dismiss the
notice or ten minutes pass. While Claude's dialog is on screen, the session reads as
**Waiting**, also when the bridge mod last reported a running turn. A handed-off
approval shows as **Waiting in the terminal** in the inbox until you answer it there
(see [waiting sessions](#waiting-sessions)).

## Denying with a note

**Deny** is one click. Beside it, **Deny with a note** opens a text field, which takes the
**Deny** button along: once it holds text, the button is **Deny and send note**, denies
the call and passes the text to the model, which goes on with it. The field stays open
while it holds text; empty it to close it. The
session's chat, the inbox and an agent's escalation card offer it. The note holds up to
8,000 characters, is passed on as plain text and is not written to the audit log.

| CLI         | With a note                                                                                                                       | Without one            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Claude Code | The reason of the denied call. On a plan, **Keep planning with a note** gives Claude the feedback at once and it goes on planning | The call is denied     |
| OpenCode 2  | The error of the denied call; the turn goes on                                                                                    | OpenCode ends the turn |
| Codex       | Not offered: its approval answers carry only a decision                                                                           | As Codex handles it    |

Denying from a push notification or from Telegram, and an agent answering for you, carry
no note.

## Option labels

The buttons AgentPier itself puts on a CLI approval (**Allow once**, **Allow for this
session**, **Deny**, **Cancel** and the like, for Claude Code, Codex and OpenCode) carry
a stable key (`labelKey`, `server/features/requests/option-labels.js`). The browser
shows them in the UI language and Telegram in the channel's language; options whose
text the CLI wrote itself, such as a question's answers, keep that text.

## Remembered and default approvals

Every CLI tool approval (Claude Code, Codex and OpenCode) also offers **Always allow
<what> in this session** and **Always allow <what> in this project**. For a shell
command, <what> names its programs, with the subcommand for programs such as `git`,
`npm` or `docker` (`rm`, `git push`); for any other tool it is the tool
(`WebFetch`, `Edit`, Codex file changes). A command that names a secret, and the
few forms listed under
[What a remembered program does not cover](#what-a-remembered-program-does-not-cover),
are named and remembered as the whole command. AgentPier keeps the approval itself, per
CLI, and answers the next matching request with the CLI's "allow once" without a card:
a shell command matches when every program in it is remembered or on the default list
below. A session approval lasts until the session is removed (stopping or reloading it
keeps it); a project approval applies to every session in a folder of the project,
worktrees included. The project's **Approvals** tab lists both and removes them, after
which the CLI asks again. Only you can remember an approval; an agent answering for you
allows the single call. Plans, questions, startup screens and Codex's requests for more
sandbox permissions are never remembered.

OpenCode's own **Always allow** is another thing: OpenCode saves the patterns the card
names (`npm *`) in the account for the whole project, also for later sessions, and never
asks AgentPier about them again. The **Approvals** tab does not list them. An OpenCode
command that runs in a folder AgentPier cannot place, such as one on another machine,
is never answered automatically. Which calls ask at all is up to OpenCode: AgentPier adds
no permission rule, and OpenCode 2 runs most tools without asking unless its
configuration has an `ask` rule for them. That holds in the launch mode **Standard · tool
defaults**; in **Auto · approve requests automatically**, the mode preselected for
OpenCode, those requests are approved without asking and only denials still apply.

Codex's approvals stay with you. From 0.175.0 Codex lets a reviewer of its own
(`approvals_reviewer = "auto_review"`) answer the approval requests of an OpenAI account
in a workspace-write session, which is how AgentPier starts every Codex session outside
YOLO; such requests would never become a card. AgentPier therefore starts Codex with
`approvals_reviewer="user"`. To hand approvals to Codex's reviewer instead, set
`approvals_reviewer` in the account's `config.toml` or the project's
`.codex/config.toml`: a configured value is kept
(`ownerReviewedArgs` in `server/features/requests/codex-launch-args.js`).

Some requests need no card at all. The list lives in one constant,
`DEFAULT_ALLOWED` in `server/features/requests/cli-approval-defaults.js`:

- the Claude Code tools `EnterWorktree` and `ExitWorktree`;
- in a Claude Code session started with AgentBus, the two AgentBus tools that only
  read: `peers_list` and `inbox_read`, under the full names Claude Code gives the
  tools of AgentPier's plugin
  (`mcp__plugin_agentpier-agentbus_agentpier_agentbus__peers_list` and
  `…__inbox_read`). The name is compared whole, so `peer_send` still asks, and so
  does a tool of the same short name from another MCP server
  (`mcp__other__inbox_read`) or in a session without AgentBus. The name is what
  Claude Code reports, not proof of where a tool comes from: a plugin and server
  configured under the same two names would be answered the same way. In an
  OpenCode session started with AgentBus the same two tools count under OpenCode's
  names (`agentpier_agentbus_peers_list`, `agentpier_agentbus_inbox_read`), where the
  user's own rules ask about them; a `deny` stays one. Codex approves MCP tools in
  its own terminal;
- read-only git in a repository of the project: `git status`, `log`, `diff`, `show`,
  `rev-parse`, `fetch` and `git branch` when it only lists branches, optionally after
  `-C <dir>`. Each subcommand has a list of the options that only choose what is
  read or how it is printed (`git-read-options.js`: `--oneline`, `--stat`, `-p`,
  `--since=…`, `--format=…`, `--cached`, `--porcelain`, `--prune`, `--tags` and many
  more). An option outside that list asks, and so does an abbreviation (`--onel`),
  because git accepts any unique abbreviation of options that write files or run
  programs (`--output`, `--upload-pack`, `--ext-diff`). A format with a signature
  placeholder (`%G?`) asks like `--show-signature`. `git fetch` only updates
  remote-tracking refs: it names a remote and, if any, plain branches
  (`git fetch origin main`, `git fetch --all --prune`). A path or URL, a refspec
  (`main:main`, `+…`, `refs/…`), `--force`, `--prune-tags`, `--refmap` and the
  shallow and filter options ask, and so does a remote whose name is also a folder
  where the command runs. `git diff` compares the project only: `--no-index` and a
  path outside the project ask, because git then compares any two files or folders;
- `grep`, `cat`, `head`, `tail`, `ls`, `wc`, `rg` with its search and output options
  (`rg-read-options.js`; `--pre`, `--hostname-bin`, `-z`, `-f` and unknown options
  ask), and `sed` without
  `-i` whose script only prints, deletes lines or substitutes without the `w` and `e`
  flags. A search that reads a whole folder (`grep -r`, `rg`) stays inside the
  project and away from hidden and ignored files; see
  [How far a search reads](#how-far-a-search-reads);
- `npm test`, `npm run test*`, `npm run lint` and `npm run check` in the project,
  with no npm option before `--` other than `--silent`, `--quiet` or `--if-present`
  (`--prefix`, `--workspace` or `--script-shell` ask; what follows `--` goes to the
  script);
- `cd <dir>` into a folder of the project.

`git`, `npm` and `cd` are answered this way only inside the session's project,
because git obeys the configuration of the repository it stands in and `npm test`
runs what that folder's `package.json` says. The project is the session's folder,
the Git work tree around it and the repository's other work trees: the main one with
its `.worktrees/` and every linked one. AgentPier follows `cd` through a chain and git's
`-C`, starting from the folder the CLI reports for its shell, and resolves symbolic
links: `cd web && npm test` and `git -C .worktrees/feature status` run,
`cd ../other && npm test`, `git -C /other/repo diff` and a plain `cd /tmp` ask. The
programs that only read files are not bound to the project when they name the files
they read (`cat /etc/hosts` and `grep -n key ~/notes/todo.md` run); a search of a
whole folder is (next section).
For git the folder must also belong to one of the project's own repositories: a
nested repository, a submodule or a bare repository inside the project has its own
configuration and asks. `cd -`, `cd +1` and chains of more than 20 parts ask.

Every session has a folder: AgentPier refuses to create one without an existing
absolute folder, so the project is always known. Should a request ever arrive for a
session without one, nothing a repository defines runs unasked: `npm` asks, and of
git only `git rev-parse` and a listing `git branch` stay, which start no program a
repository's configuration names (`core.fsmonitor`, `diff.external`, textconv
filters, `core.sshCommand`, hooks). The folder a CLI reports for its shell does not
stand in for a missing session folder. The programs that only read files stay as
they are.

### How far a search reads

`cat notes.md` reads the file it names; `grep -r` and `rg` read every file below a
folder, key and credentials files included. Agents search all the time, so an
ordinary search in the project needs no card (`grep -rn needle src`, `rg needle`,
`rg -n needle web -g '*.jsx'`). A search asks when it reaches further
(`search-reach.js`):

- **Outside the project.** A recursive `grep` or an `rg` that names a place outside
  the session's project asks: `grep -r '' ~`, `grep -R KEY /etc`, `rg KEY ..`,
  `rg --files ~/Projects`, and any such search after a `cd` out of the project. A
  `grep` that does not recurse reads the files it names, like `cat`.
- **Hidden and ignored files (ripgrep).** `rg` skips hidden files and what
  `.gitignore` names, which is where `.env`, `.npmrc` and `.ssh` are. Options that
  search them ask: `-u`, `-uu`, `-uuu`, `--unrestricted`, `-.`, `--hidden` and
  every `--no-ignore…`. A glob or type that matches hidden files searches them
  without `--hidden`, so these ask as well: a glob for dot names or one whose last
  part can be a protected dot file (`-g '.env*'`, `-g '*'`, `-g 'src/**'`,
  `-g '*.local'`), the types `sh` and `all` (ripgrep's `sh` type holds `.env`) and
  `--type-add`. `-g '*.js'`, `-g '**/*.test.js'` and an excluding glob
  (`-g '!dist'`) run.
- **A folder that holds a secret (grep).** `grep -r` has no ignore rules. It asks
  when a folder it searches directly holds a protected dot name (`.env`,
  `.env.local`, `.npmrc`, `.ssh`, …) or a key or credentials file (`server.pem`,
  `id_rsa`, `credentials.json`), or holds your home folder. A subfolder that is
  merely named `secrets` or `tokens` does not count. In a project with a
  `.env` in its root, `grep -rn needle src` runs and `grep -rn needle .` asks;
  `rg needle` runs, because ripgrep skips `.env`.

This matches how a single file is treated: `cat .env` asks, `cat src/app.js` does
not. `find`, `xargs`, `ag`, `ack` and `git grep` are not on the list and always
ask.

What stays accepted: AgentPier looks at the searched folder itself, not at
everything below it, so `grep -rn KEY src` reads `src/config/.env` if there is one,
and a `grep -r` over a repository's root reads `.git/`, the repository's
configuration included. ripgrep reads a key file that is neither hidden nor ignored
(`rg KEY` in a folder with a tracked `server.pem`). A symbolic link below the
searched folder that points out of the project is followed by `grep -R` and
`rg --follow`. And a remembered `grep` or `rg` covers a search anywhere, like any
remembered program; only a secret named as written is excluded.

### What the check cannot see

AgentPier judges the command line a CLI asks to run, not the state of the shell
that runs it. Options and settings of that shell can change what a word means:
with zsh's `globdots` or bash's `dotglob` a `*` also matches dot files, `CDPATH`
lets `cd sub` enter a folder elsewhere, and an alias or function can replace a
program (`grep` defined as a function that searches hidden files). A coding CLI
starts its shell from your shell configuration, so these are settings you chose;
they are an accepted limit of the default list. The checks above assume the usual
defaults. A command that sets such an option itself (`setopt`, `shopt`,
`CDPATH=… cd`, `alias`) is not on the list and asks.

The shell expands some words after AgentPier read them, so a word with an unquoted
`*`, `?`, `[…]`, `{a,b}` or a leading `~` is judged by what it can become:

- braces are expanded first, and every check reads the words that result
  (`cat src/{a,b}.js` runs, `cat ~/.s{s,}h/config` asks, and a brace form that
  yields an option is judged as that option); a sequence such as `{1..3}` counts
  as `*`;
- `~` alone or before `/` is your home folder and is checked like any path;
  `~name`, `~+` and `~-` ask;
- a pattern with a `..` part asks;
- `ls` and `wc` show names and sizes only, so any other pattern runs with them
  (`ls src/*`, `ls -d */`, `wc -l src/*/*.js`); a secret named as written still asks
  (`ls ~/.ssh`);
- for the programs that print what files hold (`cat`, `head`, `tail`, `grep`, `rg`,
  `sed`, and git with a path), a pattern asks when a part of it (between `/`) holds
  a wildcard and starts with a dot (`.s?h`, `.e*`), or when its last part could
  match a key or credentials file: a key by its ending (`*.pem`, `*.key`, …),
  `id_rsa` and its relatives, a file named `credentials`, `secrets`, `token`,
  `passwords` and the like, alone or as a data file (`secrets.yml`, `token.json`),
  or any name around a secret word of which the pattern writes out at least three
  characters (`my-s?cret.txt`, `*oken`). So `cat src/*.js`,
  `grep -n foo src/*/*.js`, `cat packages/*/package.json` and `cat package*.json`
  run, while `cat *`, `cat docs/*`, `cat README*`, `cat *.json` and `cat id_*` ask,
  because each of them could also match such a file;
- `git`, `rg`, `sed` and `npm` read options among their arguments, so a pattern
  that starts with a wildcard asks before `--` (`rg foo *.js`; a file could be named
  like an option), while `git diff -- *.js` runs;
- quoted characters are literals: `grep 'a*b' file` and `rg "foo{1,2}"` run;
- a parenthesis anywhere in a word asks (zsh glob qualifiers can run code);
- a command line with more than 32 pattern words, 128 pattern characters or 512
  words made by braces is not judged and asks;
- a word with a line break, tab or other control character inside quotes is not
  answered from this list, but a remembered approval covers it (a commit message
  of several lines with `git commit` remembered).

A command needs no card only when every part of a `;`, `&&`, `||` or `|` chain is on
this list or covered by a remembered approval (`cd sub && git status` runs, `cd sub &&
rm x` asks unless `rm` is remembered), and it has no command substitution, variables, redirection into or out of a file, background
job, subshell or leading `NAME=value`. Discarding output (`2>&1`, `>/dev/null`) is
fine. A command that names a secret or credentials file (`.env`, `.envrc`, `.ssh/`,
keys, `credentials`, tokens, passwords, shell history, `.docker/config.json`,
`.config/gh/hosts.yml`, `.config/sops`, `.git/config`), also as the path of
`git show HEAD:<path>`,
always asks, as do `rm`, `ssh`, `scp`, `sftp`,
`git push` and other writing git commands and package installs; you can remember
these once you approved them. A remembered program or tool never covers a secret: with
`cat` remembered, `cat README.md` runs but `cat .env` shows a card, and remembering
from that card covers exactly `cat .env` (or, for a tool such as `Read`, exactly that
path), not `cat secrets/other.key`. The same holds for a brace form that names a
secret (`cat ~/.s{s,}h/config`), a pattern for a dot name (`cat .e*`) and a pattern
that writes out part of a key or credentials name (`cat id_*`, `rm cred*`,
`cat certs/*.k*`): each is remembered exactly as written. Ordinary patterns stay
covered by the remembered program, also those the default list asks for because
they merely could match such a file: with `rm` remembered, `rm -f dist/*`,
`rm keys/*` and `rm *.json` run.

### What a remembered program does not cover

A remembered approval names a program with its subcommand and covers its arguments:
with `git branch` remembered, `git branch feature` and `git branch -m old new` run.
A few forms are not covered, because they lose data, write outside the project or
choose what git runs. They ask again even when their program is remembered; the
card says so, and **Always allow** on that card remembers exactly that command
(`risky-forms.js`):

- `git branch` and `git tag` that delete or force (`-d`, `-D`, `-M`, `-C`, `-f`,
  `--delete`, `--force`);
- `git push` with `--force` in any form, `-f`, `--delete`, `-d`, `--mirror`,
  `--prune`, or a refspec that overwrites (`+main`) or deletes (`:old`);
- `git reset --hard`, `git clean -f`, `git checkout -f`, `git switch -f` or
  `--discard-changes`, `git checkout` or `git restore` of the whole work tree
  (`git checkout -- .`, `git restore .`; `git restore --staged .` only unstages
  and stays covered), `git stash drop` and `clear`, `git worktree remove --force`;
- `git log`, `show` and `diff` with `--output`, which writes a file wherever the
  option says;
- an option that names a program to run: `--upload-pack`, `--receive-pack`,
  `--exec`, `git clone -u`, and an option before the subcommand other than `-C`
  and `--no-pager` (`--exec-path`, `--git-dir`, `--work-tree`, `--config-env`);
- `git config` that writes: setting, adding, unsetting or editing a value.
  `git config user.name`, `--get` and `--list` stay covered;
- `rm -r` in any form (`-rf`, `-R`, `--recursive`), and `rm` of a path outside the
  project (`rm ~/notes.md`, `rm ../other/a.txt`, or any `rm` after a `cd` out of
  the project).

Abbreviated options count like the full ones (`git reset --har`,
`git log --outp=x`). Approvals remembered by earlier versions keep working for
everything else; a remembered `rm` that used to answer `rm -rf build` now asks for
it once, and **Always allow** then remembers `rm -rf build` itself.

What stays accepted: the list is short on purpose and names forms, not every way
to lose work. A remembered program still covers the rest of what it can do:
`git rebase`, `git commit --amend`, `git checkout -- <one file>`, a non-recursive
`rm` inside the project, a recursive search with `grep` or `rg` anywhere. A
remembered `npm run` covers every script (`npm run build`, `npm run deploy`): the
scripts are the repository's own, and the card and the **Approvals** tab name the
key as broadly as it applies. Programs without a subcommand key (`docker`, `gh`,
`cargo` have one; `make`, `node`, `python` do not) are remembered as the program
alone. Remember a program only when you would approve everything it does in that
project, and remove a rule in the project's **Approvals** tab when that changes.

The audit records how a request was allowed: `allow` once, `allow-session` and
`allow-project` for remembered approvals (and for the CLI's own session approval),
`allow-always` for Claude's account rules and `allow-default` for the list above;
requests AgentPier answered itself carry `auto: true` and create no card or
notification.

## Questions an agent escalates

A coding session that an agent started (**Started by agent <name>**) shows its open
questions and approvals in the inbox like any other session. When the agent hands one to
you with a note, the item is marked **Escalated by <agent>** and shows the note; the
agent's chat shows the same prompt as the card **Question from a coding session**, and
the inbox hides that card's action so nothing appears twice. Whoever answers first wins:
you in AgentPier or Telegram, or the agent. Until the agent escalates a prompt, its push
notification is held for up to 15 minutes ([notifications](notifications.md#what-notifies-you)),
but the item is listed at once ([coding sessions](assistant-workflows.md#coding-sessions)).

## Questions from rebuilds

A [Craft Anything rebuild](craft.md) that waits for you lists its question as
**Question from a rebuild** under **Questions** or its approval as **Approval for a
rebuild** under **Approvals**. The detail names the rebuild under the heading. Answering
here and on the rebuild's page is the same: the first answer wins. A paused rebuild
lists none; **Continue** asks them again. In auto mode the
questions are decided by Craft Anything and approvals are allowed by AgentPier, so they
do not appear, except an approval AgentPier failed to allow three times in a row.

## Waiting sessions

A session in the sidebar shows **Waiting** while one of its native requests is open,
the same requests the inbox lists; the CLI's own activity reports and the terminal
screen decide only when none is open (see [architecture](architecture.md)).

A running Claude Code session whose hooks report that it waits in its own terminal
dialog (`PermissionRequest`, `Elicitation`, or `PreToolUse` of `AskUserQuestion`)
while no AgentPier request is open is listed as **Waiting in the terminal** (German
**Wartet im Terminal**) with the session's name. A tool approval counts under
**Approvals**; an elicitation and Claude's `AskUserQuestion`, also when Claude asks
to approve it, count under **Questions**. This is the case after an approval or
question was handed off to the terminal. The item has no decision buttons: **Open**
shows the session's Terminal tab, where you answer, and the item leaves once the
session no longer reads as waiting: usually when the screen shows Claude working
after your answer, or on its next `Stop` or an interrupt, at the latest when the
report goes stale after ten minutes without any screen change. A dialog only seen on
the screen, such as a model picker you opened yourself, is no such item; the session
then still counts under **Waiting for you** on the start page, but not in the inbox.
Codex and OpenCode report no dialogs of their own, so their waits without an
AgentPier request show only in that start page filter.
The item counts everywhere the inbox does: the inbox tabs, the sidebar count, the
start page's heading and **Needs you**, whose card opens the terminal directly.

It sends no notification of its own: a handed-off approval was already pushed as
**Approval for a CLI**, and a wait no request covers is pushed as **Session waiting
in the terminal** ([notifications](notifications.md)); the app badge counts it like
every inbox item.

## How it works

- `GET /api/inbox` returns `{ instance, revision, counts, items }`. Each item has
  `type`, `id`, `tab`, `kind`, `source` (`{ kind, id, name }` of the session, run or
  agent), `title`, `createdAt`, `expiresAt` and `link` (the in-context page). Items
  carry no command lines; the cards load them from their own endpoints, and a
  waiting run's card and an agent's request card follow the run's and the agent's
  live topics (`pipeline.run:<id>`, `agent.actions:<id>`), so a decision made
  elsewhere shows at once.
- A wait in a CLI's terminal (`type` `terminal`, `kind` `approval` or `question`,
  `id` the session's) links to the session's Terminal tab
  (`/sessions/<id>/terminal`). The inbox first reads each session's hook report, a
  file without a screen capture; only a session reported waiting gets the full
  activity reading with its screen capture, in parallel with the other sources. A
  request change reads that session again (sharing a reading already under way) and
  recomputes the `inbox` topic; a CLI activity report of a running session reads only
  that session's terminal wait again, keeping the other sources as last computed. The
  topic's timer computes every source and catches a wait that ends on screen only.
- An agent's question (`type` `question`, `kind` `agent-question`, `source.kind`
  `agent`) also carries its chat (`conversationId`) and its `questions` as the chat's
  card shows them; the card answers through the chat's own route
  (`POST /api/assistant-conversations/:id/questions/:questionId/answer`). Questions
  live in memory while their turn waits (`agent-questions.js`), so an ended one is
  simply no longer waiting. A question in a restricted user's chat is never listed.
- The live channel's `inbox` topic (owner only) pushes the same value as
  `GET /api/inbox` whenever the waiting set changes; the start page's **Needs you** and
  the inbox page take their list from it and send no request of their own while the
  channel works. Restricted users cannot subscribe to it. A hidden tab keeps the
  subscription, so the counts are current when it is shown again. Without the live
  channel the page polls `GET /api/inbox` every 5 s while its tab is visible (see
  [live channel](architecture.md#live-channel)).
- There is no inbox event stream: `GET /api/inbox/events` was removed and answers 404.
  The `inbox` topic is the only push. The workspace state (the live `state` topic and
  `GET /api/state`) carries the counts and revision for the sidebar count; while the
  channel works, the inbox page waits for the topic's list when that revision is ahead
  and sends no extra request. Without the channel it reads `GET /api/inbox` again.
- `GET /api/inbox/<type>/<id>` resolves a stable address to `pending` (with the
  item), `done` (from the audit log, for 24 hours) or `gone`.
- The inbox only reads. It is part of the owner's login like every other page; it
  never answers on its own and adds no new way to decide.

The server side lives in `server/features/inbox/` (sources, items, history) and
`server/http/routes/inbox.js`; the page lives in `web/features/inbox/`. A push
notification about a waiting item opens the place where it waits with its card (the
session chat, the agent chat or the pipeline run, as **Open in context** does), and
only an item without such a place opens its inbox address; the installed app's badge
shows the inbox count; see [notifications](notifications.md). When your
notifications reach no device, or the last delivery failed on all of them, the inbox
shows a warning above the list ([keeping devices
registered](notifications.md#keeping-devices-registered)).
