import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  captureStyled,
  legacyTmux,
  styledScreen,
} from "../../server/features/sessions/styled-screen.js";
import { SessionManager } from "../../server/features/sessions/session-manager.js";
import { readTmuxServer } from "../../server/features/sessions/tmux-server-identity.js";
import { inspectChatComposer } from "../../server/features/sessions/session-chat-input.js";
import { nativePromptState } from "../../server/features/sessions/native-prompt.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import { nativeInputQueue } from "../../server/features/chat/native-input-queue.js";
import { currentModel } from "../../server/features/models/model-parser.js";

const fixtures = new URL("../fixtures/", import.meta.url);
const read = (file) => JSON.parse(fs.readFileSync(new URL(file, fixtures)));

/** Every `{ raw }` in a recorded file. */
const screensIn = (value) =>
  !value || typeof value !== "object"
    ? []
    : [
        ...(typeof value.raw === "string" ? [value.raw] : []),
        ...Object.values(value).flatMap(screensIn),
      ];

test("only tmux 3.2 and 3.3 count as old", () => {
  for (const [version, expected] of [
    ["tmux 3.2a\n", "3.2"],
    ["tmux 3.3a\n", "3.3"],
    ["tmux 3.4\n", null],
    ["tmux 3.5a\n", null],
    ["tmux 3.8\n", null],
    ["tmux next-3.9\n", null],
    ["", null],
  ])
    assert.equal(legacyTmux(version), expected, version);
});

test("the text of a newer tmux is not touched, nor its command", () => {
  const plain = ["capture-pane", "-e", "-p", "-t", "=x:0.0"];
  assert.deepEqual(captureStyled({ legacyTmux: null }, "=x:0.0"), plain);
  assert.deepEqual(captureStyled({}, "=x:0.0"), plain);
  let count = 0;
  for (const name of fs.readdirSync(new URL("tui-input/", fixtures)))
    for (const raw of screensIn(read(`tui-input/${name}`))) {
      assert.equal(styledScreen({ legacyTmux: null }, raw), raw);
      // These hold nothing the rewriting for tmux 3.2 would change either.
      assert.equal(styledScreen({ legacyTmux: "3.2" }, raw), raw, name);
      count++;
    }
  assert.ok(count > 250);
});

// One screen printed in tmux 3.2a (Ubuntu 22.04) or 3.3a (Debian 12) and captured there
// (`output`), and the same one from tmux 3.5a (`current`).
for (const name of fs.readdirSync(new URL("tmux-screens/", fixtures)))
  test(`${name}: old captures read like those of a newer tmux`, () => {
    const cli = name.split("-")[0];
    const { tmux, screens } = read(`tmux-screens/${name}`);
    const manager = { legacyTmux: legacyTmux(tmux) };
    assert.ok(manager.legacyTmux);
    assert.ok(Object.keys(screens).length >= 3);
    for (const [key, { pane, output, current }] of Object.entries(screens)) {
      // OpenCode's screens hold no reset, which is all tmux 3.2 prints differently.
      if (name !== "opencode-tmux-3.2a.json") assert.notEqual(output, current, key);
      const raw = styledScreen(manager, output);
      const readings = (screen) => [
        inspectChatComposer(cli, screen, pane),
        nativePromptState(cli, { raw: screen, pane }),
        parseSessionActivity(cli, screen),
        nativeInputQueue(cli, screen, pane),
        currentModel(cli, screen),
      ];
      assert.deepEqual(readings(raw), readings(current), key);
    }
  });

test("a row tmux 3.3 leaves open is closed, a full one is not", () => {
  const manager = { legacyTmux: "3.3" };
  assert.deepEqual(captureStyled(manager, "=x:0.0"), [
    ...["display-message", "-p", "-t", "=x:0.0", "#{pane_width}", ";"],
    ...["capture-pane", "-e", "-p", "-N", "-t", "=x:0.0"],
  ]);
  const E = "\x1b[";
  const cases = [
    // A cursor in reverse video at the end of the row.
    [
      [`❯ ${E}7m `, `${E}0m${E}39m${E}49mnext`],
      [`❯ ${E}7m ${E}0m`, "next"],
    ],
    // Six columns wide: the style goes on in the next row.
    [
      [`${E}31m──────`, `${E}39mnext`],
      [`${E}31m──────`, `${E}39mnext`],
    ],
    // Wide characters take two columns.
    [
      [`${E}31m你好吗`, `${E}39mnext`],
      [`${E}31m你好吗`, `${E}39mnext`],
    ],
    [
      [`${E}1ma${E}0;2m${E}39m${E}49mb`, ""],
      [`${E}1ma${E}0;2mb${E}0m`, ""],
    ],
    // A color after a reset stays; the empty row between changes nothing.
    [
      [`${E}1ma`, "", `${E}0m${E}38;5;8m${E}49mb`],
      [`${E}1ma${E}0m`, "", `${E}38;5;8mb${E}39m`],
    ],
  ];
  for (const [rows, expected] of cases)
    assert.deepEqual(
      styledScreen(manager, `6\n${rows.join("\n")}`).split("\n"),
      expected,
    );
});

test("the tmux server decides the form, not the program installed beside it", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-tmux-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A tmux whose program and server are the releases the files name.
  const release = (kind, version) => fs.writeFileSync(path.join(root, kind), version);
  const tmuxPath = path.join(root, "tmux");
  fs.writeFileSync(
    tmuxPath,
    `#!/bin/sh
case "$*" in
  -V) cat '${root}/program';;
  *list-sessions*) [ -s '${root}/server' ] || { echo "no server running" >&2; exit 1; }
    printf '1|2|%s\\n' "$(cat '${root}/server')";;
esac
`,
    { mode: 0o755 },
  );
  const started = async (name) => {
    const manager = new SessionManager({ dataDir: path.join(root, name), tmuxPath });
    t.after(() =>
      fs.rmSync(path.dirname(manager.socketPath), { recursive: true, force: true }),
    );
    await manager.ready;
    return manager;
  };
  // Upgraded while the server went on, and the other way round.
  release("program", "tmux 3.5a");
  release("server", "3.3a");
  const manager = await started("upgraded");
  assert.equal(manager.legacyTmux, "3.3");
  // The next server is a new one: AgentPier reads its identity when it starts a session.
  release("server", "3.5a");
  assert.deepEqual(await readTmuxServer(manager), { pid: 1, startTime: 2 });
  assert.equal(manager.legacyTmux, null);
  // Without a server the program is all there is to ask.
  release("program", "tmux 3.2a");
  release("server", "");
  const alone = await started("alone");
  assert.equal(alone.legacyTmux, "3.2");
  assert.equal(await readTmuxServer(alone), null);
  assert.equal(alone.legacyTmux, "3.2");
});
