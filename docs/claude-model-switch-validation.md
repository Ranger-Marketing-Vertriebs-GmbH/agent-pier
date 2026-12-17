# Chat model switching

First validated on 2026-09-13 with Claude Code 2.1.270 and tmux 3.7c on macOS ARM64;
the picker layout of that release is no longer supported (see
[minimum CLI versions](cli-updates.md#minimum-cli-versions)), and the fixtures now use
the Claude Code 2.1.337 captures described below.

A disposable application and private tmux server reproduced two failures:

- At 50 columns, the native confirmation footer wraps across lines. Reading only
  its last line loses both picker recognition and the session-only action.
- After leaving a 390 × 844 mobile terminal view, the pane retains 43 × 31 cells.
  Claude clips the model dialog. The chat stream's `ignore-size` control client
  remains attached but has no visible terminal.

The native browser probe opened the mobile terminal, entered a native draft,
switched to Chat, entered a chat draft, opened the model picker and selected
Haiku. The real browser, HTTP routes, controller, tmux transport and Claude CLI
completed the switch from Sonnet 4.6 to Haiku 4.5. Both drafts survived, the picker
closed and the browser stayed in Chat. The disposable profile's default model
remained unset. No real account, provider credential or remote model request was
used.

![Native Claude model selection in mobile Chat](screenshots/claude-model-switch-mobile.png)

Automated coverage includes native wrapped screen fixtures, controller selection
and cancellation, stale confirmation tokens, default-only dialog rejection and
input blocking after a controller restart. A real tmux integration test includes
the chat observer and verifies that visible terminals retain their dimensions and
reattachment resumes automatic sizing. Mobile browser coverage runs the real model
parser and controller with a controlled CLI boundary in German and English.

## Claude Code 2.1.352

Claude Code 2.1.352 writes its key hints in lowercase (`enter to save · esc to
cancel`); dialog footers are read without regard to case. After a change it prints
`Model set to sonnet (claude-sonnet-5-5) for this session only`, which AgentPier shows
as `Sonnet 5.5`. A clipped row, or one another notice was drawn into, is not taken as
a model name.

While Claude's composer stands between its two rules, only the rows below it can block
opening the picker. A reply or draft that quotes a dialog ("Enter to confirm", "Do you
want …") no longer does.

## Claude Code 2.1.337

Claude Code 2.1.329 redrew `/model`: a subtitle ("Your pick is the default for new
sessions …") follows the title, an effort row and a `/fast` hint sit below the
options, and the footer offers the session-only key `s`. A footer without it would
save the default and stays undriven.

Claude Code 2.1.337 changed the picker again. Each
row now names the full model (`2.  Opus 5.5 ✔             For complex work …`) with a
description column; the first row reads `Default (recommended)  Opus 5.5 · Best for …`;
the effort row reads `○ Low effort ←/→ to adjust`; and the footer starts with a
navigation hint: `↑/↓ to navigate · s to use this session only · Enter to save · Esc
to cancel`. AgentPier only accepted a footer that started with the session-only key,
so it did not recognise the picker and the chat's model menu showed no models, only
**Continue in terminal**. The footer may now start with `↑/↓ to navigate · `; at 50
columns Claude drops that hint and wraps the rest. At 50 columns the header also puts
the plan on its own row (`Opus 5.5 with low effort` above `Claude Ultra`), which the
current-model reading now accepts.

Subscription accounts see an unnumbered `▸   More models` row after the first
models. Enter on it toggles the list (`▾   More models`); the hidden models follow it,
numbered on. While the row has the focus, the effort row disappears and the footer
reads `↑/↓ to navigate · Enter to expand · Esc to cancel` (`Enter to collapse` once
open). When the chat opens the picker, AgentPier arrows to that row, presses Enter only
once the screen shows the row focused, and arrows back to the model that was selected,
so the chat lists every model. Selection counts the row as one arrow-key step. The
effort row is not a model and stays in the terminal.

All 2.1.337 fixtures were captured from the real CLI with a subscription in a private
tmux server, leaving the picker with Esc each time; see
`tests/fixtures/models/README.md`. Claude Code 2.1.340, the minimum AgentPier supports,
was checked on 2026-12-09 with an API key in a disposable profile: its picker (alias
rows such as `2. Opus  Opus 5.5 · Best for …` with prices, the effort row and the same
footer) parses with the current model marked; the subscription picker was not captured
again.

## Codex 0.169.1

**Choose model** opens Codex's picker only when the composer is idle: AgentPier reads
the prompt row and the footer that names the model (`GPT-5.5 default · <working
directory>`) below a blank row, followed by Codex's key hint (`← for agents · ? for
shortcuts`). A long working directory wraps that footer over several rows. AgentPier
read only the last footer row, found no model in it and refused the picker with
"Model selection is not available right now". The footer is now read as one block of
rows between the blank row and the key hint. A capture of the installed 0.169.1 at
80 columns in a disposable HOME and a private tmux socket reproduced the refusal;
with the fix the controller opened the picker there and listed its models.

Run `node --test tests/unit/codex-model-state.test.js` for the captured idle screens.

## Attachments while the picker is open

An open picker (or a selection AgentPier started and has not yet seen finish) holds
the composer: **Send** stays disabled until the picker closes. It no longer holds the
draft's attachments. A file dragged onto the chat while the popover is open, the
popover itself included, is uploaded and listed under the draft like any other drop;
nothing reaches the terminal, and the picker stays open. Before, the chat's drop zone
was disabled while the picker was open, so the drop was swallowed without a message.
`tests/browser/chat-drop-model-picker.spec.js` covers it in English and German.

## Tests

Run `node --test tests/unit/claude-model-picker-2-1-337.test.js tests/unit/models.test.js tests/integration/model-viewport.test.js`
and `npx playwright test tests/browser/claude-model-control.spec.js tests/browser/model-control.spec.js tests/browser/chat-drop-model-picker.spec.js`.
Set `AGENTPIER_TEST_BROWSER=webkit` for the WebKit browser run.
