# Native model picker captures

Only layouts of the supported CLI releases are kept (from each CLI's `minVersion`,
see `docs/cli-updates.md`); captures of older layouts are removed with their parsing.

`claude-2.1.337-model.ansi` (120 × 50) and `claude-2.1.337-model-50.ansi` (50 × 40) are
the `/model` screen of Claude Code 2.1.337 on macOS with a subscription, captured from a
private tmux server; the picker was opened with Alt+P and left with Esc. With the
expander: `-more-focused.ansi` (the collapsed `▸ More models` row focused),
`-more-expanded.ansi` (Enter opened it, the row still focused) and `-more-model.ansi`
(two rows down, `7. Haiku 4.5` focused), all 120 × 50. The workspace path in the
header was replaced with `/fixture`.

`claude-2.1.352-model-46.ansi` (46 × 50) is the same screen of Claude Code 2.1.352 at
phone width, with its lowercase footer.

`codex-0169-composer.ansi` (120 × 40) and `codex-0169-composer-wrapped.ansi` (80 × 40,
a deep working directory) are idle Codex 0.169.1 screens from a disposable
`CODEX_HOME` with a synthetic API key and an unreachable API address. Temporary path
segments were replaced with placeholders of the same length, so the footer wraps as
captured.

`codex-0160-*.ansi` and `codex-0169-*.ansi` still match Codex 0.173.0: its composer,
`/model` and effort screens captured on 2026-12-03 from a disposable `CODEX_HOME` with
a custom provider parse to the same results, and they equal Codex 0.172.0's screens
captured the same way. With a custom provider 0.173.0 lists the OpenAI catalog in
`/model` rather than only the configured model. Codex 0.175.0's `/model` screen, opened
on 2026-12-09 in a disposable `CODEX_HOME` with a custom provider and a model catalog of
its own, parses the same way; its composer between gray rules is kept in
`tests/fixtures/tui-input/codex-0175-bordered.json`.

`codex-0180-*.ansi` are Codex 0.180.0 screens (120 × 40) on `gpt-6.3-astra`, taken on
2026-12-25 the same way (disposable `HOME` and `CODEX_HOME`, a custom provider at an
unreachable loopback address, a private tmux socket; the working directory is
`~/fixture` in that `HOME`): `-model-select.ansi` (`/model`, GPT-6.3 Astra current),
`-effort.ansi` with the new level Persistent between Extra high and "More reasoning…",
`-effort-persistent.ansi` (Persistent focused), `-effort-current-persistent.ansi`
(Persistent current), `-effort-more.ansi` ("More reasoning…" focused), and the
composer between gray rules after `/model` chose Persistent (`-composer-persistent.ansi`,
bold `›`) and Max (`-composer-max.ansi`, an orange `›` and a dimmed footer, the last
frame of the two seconds in which Codex slides the old name out of the footer and
shows "M A X" there; until then the footer names no model). 0.180.0 writes the model
names with spaces ("GPT-6.3 Astra") where 0.177.3 and the app-server's `model/list`
write hyphens.

The following are Codex 0.180.0 screens (120 × 40) with a ChatGPT login, taken on
2026-12-26 from a private tmux socket; the working directory was replaced with
`/fixture`. `codex-0180-models-top.ansi`, `-models-end.ansi` (the ninth row focused)
and `-models-end-current.ansi` (GPT-5.6 Luna current, as the list opens then): the
login's `/model` list has nine models, of which Codex shows eight, with a `↓` or `↑`
row where it hides some; its row numbers count the whole list. `-effort-luna.ansi`
and `-advanced-luna.ansi`: the levels of GPT-5.6 Luna, a model without Persistent and
Ultra ("Max consumes usage limits faster"). `-effort-max.ansi` (Max is the current
level: "More reasoning… (current)"), `-advanced.ansi`, `-advanced-max.ansi` and
`-advanced-ultra.ansi` (Ultra focused, "enter apply"): selecting "More reasoning…"
opens Codex's "Advanced Reasoning" list (Max, Ultra), a picker of its own.
`-advanced-session.ansi`: that list in a session started with
`-c model_reasoning_effort="max"`, over a filled background; its footer offers the
session alone ("enter session · esc back"). Ultra applies to the conversation only and
turns the composer prompt into a purple `»`
(`tests/fixtures/tui-input/codex-0180-ultra.json`, `codex-0180-filled.json`).
`tests/fixtures/tui-input/codex-0180-max.json` and `codex-0180-persistent.json` hold the
composer of a Codex started with `model_reasoning_effort="max"` or `"persistent"`, empty
and with a draft.

`codex-0180-models12-*.ansi`, `-models22-*.ansi` and `-composer-fast.ansi` are Codex
0.180.0 screens taken on 2027-01-01 like the first `codex-0180-*` ones (disposable
`HOME` and `CODEX_HOME`, a custom provider at an unreachable loopback address; Codex's
warning about the temporary `CODEX_HOME` was removed). Without a login `/model` lists
the twelve models of the built-in catalog. Only rows 1 to 9 show a number; the others
have blanks there, selected or not. `-models12-top.ansi`, `-7`, `-9`, `-10`, `-11` and
`-12` have that row selected, `-7` after moving up from the end; `-current.ansi` opens
on GPT-5.6 Terra, the current model in row 10; `-narrow.ansi` is 36 columns wide, where
Codex leaves out the descriptions; `-effort.ansi` has the levels of GPT-5.6 Terra after
Enter on row 10. `-models22-16.ansi` and `-models22-18.ansi` come from a catalog of 22
invented models: the 16th row selected, with the ninth as the only numbered one, and
the 18th, where no row has a number. `-composer-fast.ansi`: the composer after GPT-6
Luna was chosen, whose footer adds "fast" for the fast service tier.
