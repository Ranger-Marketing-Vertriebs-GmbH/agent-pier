// The OpenCode 2.7.0 terminal UI, on screens recorded from the real binary.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  nativeFreshInput,
  nativePromptState,
} from "../../server/features/sessions/native-prompt.js";
import { inspectChatComposer } from "../../server/features/sessions/session-chat-input.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import {
  inputHash,
  nativeInputQueue,
} from "../../server/features/chat/native-input-queue.js";
import { titledConfig } from "../../server/features/clis/opencode/tui.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { unconfirmedCommand } from "../../server/features/chat/delivery-commands.js";

const read = (file) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8"));
const { frames } = read("tui-input/opencode-prompt-spike.json");
const { snapshots, narrow } = read("native-input-queue.json").opencode;
const activity = ({ raw }) => parseSessionActivity("opencode", raw).state;

test("permission and question dialogs hold typed input and wait for the owner", () => {
  for (const name of [
    "permission",
    "permission-50",
    "permission-36",
    "question",
    "question-50",
    "question-multi",
  ]) {
    assert.equal(nativePromptState("opencode", frames[name]).state, "dialog", name);
    assert.equal(activity(frames[name]), "waiting", name);
  }
});

test("a dialog that names esc in its title holds typed input", () => {
  for (const name of ["model", "menu-50", "menu-36", "palette", "notice"]) {
    assert.equal(nativePromptState("opencode", frames[name]).state, "dialog", name);
    assert.equal(activity(frames[name]), "unknown", name);
  }
});

test("activity follows the footer below the prompt box", () => {
  assert.equal(activity(snapshots.idle), "idle");
  assert.equal(activity(snapshots.busy), "working");
  assert.equal(activity(snapshots.queued), "working");
  assert.equal(activity(narrow), "working");
});

test("only a prompt OpenCode has not delivered counts as queued", () => {
  const queued = [inputHash("AP_PROBE_SECOND")];
  for (const { raw, pane } of [snapshots.queued, narrow])
    assert.deepEqual(nativeInputQueue("opencode", raw, pane), queued);
  // Delivered, its bar takes the agent's colour.
  const delivered = snapshots.queued.raw.replaceAll(
    "38;2;72;72;72m",
    "38;2;118;153;254m",
  );
  assert.deepEqual(nativeInputQueue("opencode", delivered, snapshots.queued.pane), []);
  // Tool output has a bar in the pane's background.
  const tool = snapshots.queued.raw.replaceAll("38;2;72;72;72m", "38;2;8;8;8m");
  assert.deepEqual(nativeInputQueue("opencode", tool, snapshots.queued.pane), []);
});

test("commands the terminal runs itself are confirmed by the screen", () => {
  for (const text of ["/models", "/new", "/compact", "!ls"])
    assert.equal(unconfirmedCommand("opencode", text), true, text);
  // A custom or built-in prompt command reaches the session like any prompt.
  for (const text of ["/init", "/review main", "hello /new"])
    assert.equal(unconfirmedCommand("opencode", text), false, text);
});

test("coloured themes: dialogs hold typed input, an unreadable composer is not ready", () => {
  const themed = read("tui-input/opencode-themes.json").frames;
  const state = (name) => nativePromptState("opencode", themed[name]).state;
  assert.equal(state("gruvbox-idle"), "empty");
  for (const name of ["gruvbox-model", "tokyonight-model"]) {
    assert.equal(state(name), "dialog", name);
    assert.equal(activity(themed[name]), "unknown", name);
  }
  // A coloured border cannot be told from an agent's colour: nothing reads as queued.
  const { raw, pane } = themed["gruvbox-queued"];
  assert.deepEqual(nativeInputQueue("opencode", raw, pane), []);
  // A dim grey border in a theme that colours its text still reads as queued.
  const grey = themed["cursor-queued"];
  assert.deepEqual(nativeInputQueue("opencode", grey.raw, grey.pane), [
    inputHash("AP_PROBE_SECOND"),
  ]);
  // The transparent theme draws no edge below the prompt box.
  assert.equal(state("lucent-orng-idle"), "unknown");
});

test("the placeholder of an empty composer reads as empty in every theme colour", () => {
  const themed = read("tui-input/opencode-themes.json").frames;
  for (const name of ["gruvbox-home", "gruvbox-light-home", "github-light-home"]) {
    const { raw, pane } = themed[name];
    assert.equal(nativePromptState("opencode", themed[name]).state, "empty", name);
    assert.equal(inspectChatComposer("opencode", raw, pane).state, "empty", name);
  }
  // The same words typed in the text colour, with the cursor moved home, are a draft.
  const { raw, pane } = themed["gruvbox-home"];
  const typed = raw.replace(/38;2;175;164;136mAsk/, "38;2;235;219;178mAsk");
  assert.notEqual(typed, raw);
  assert.equal(nativePromptState("opencode", { raw: typed, pane }).state, "draft");
  assert.equal(inspectChatComposer("opencode", typed, pane).state, "unknown");
});

test("the line below the prompt box names agent and model, not on the start screen", () => {
  const themed = read("tui-input/opencode-themes.json").frames;
  const { shownPrompt } = cliDriver("opencode").tui;
  const shown = (name) => shownPrompt(themed[name].raw);
  for (const name of ["lucent-orng-idle", "gruvbox-idle"]) {
    const { agent, model } = shown(name);
    assert.equal(agent, "Build", name);
    assert.match(model, /^Spike/, name);
  }
  for (const name of ["gruvbox-home", "gruvbox-light-home", "github-light-home"])
    assert.equal(shown(name).agent, null, name);
  assert.equal(shownPrompt("Starting\n\n"), null);
  // Its line at the top edge: nothing above it says that it belongs to a prompt box.
  assert.equal(shownPrompt("┃  Build · Spike"), null);
  const { raw, pane } = themed["lucent-orng-idle"];
  const titled = (title) => shownPrompt(raw, { ...pane, title }).title;
  assert.equal(titled("OC | A | B…"), "A | B…");
  for (const title of ["OpenCode", "", undefined, "host"])
    assert.equal(titled(title), null);
  const own = { theme: { name: "x" }, terminal: { title: false, copy: "both" } };
  assert.deepEqual(JSON.parse(titledConfig(JSON.stringify(own))), {
    theme: { name: "x" },
    terminal: { title: true, copy: "both" },
  });
  // What is no JSON object is OpenCode's to judge.
  for (const text of ["{ broken", "7", "[]"]) assert.equal(titledConfig(text), text);
  // OpenCode reads comments and trailing commas there.
  assert.deepEqual(
    JSON.parse(titledConfig('{ // mine\n "terminal": { "title": false, }, }')),
    { terminal: { title: true } },
  );
  assert.equal(shownPrompt(frames.permission.raw), null);
});

// The chat never blocks: a message waits only until the CLI draws a prompt box. A
// dialog AgentPier does see keeps holding it.
test("an unreadable composer takes the message with a notice once it is drawn", async () => {
  const themed = read("tui-input/opencode-themes.json").frames;
  const notices = [];
  const frame = (name, age) => ({ ...themed[name], paneStartedAt: Date.now() - age });
  const input = (name) =>
    nativeFreshInput({
      tool: "opencode",
      snapshot: async () => frame(name, 121_000),
      text: "hello",
      timing: { timeoutMs: 10, settleMs: 1 },
      notice: async (code) => notices.push(code),
    });
  const guard = input("lucent-orng-idle");
  const blank = (age) => ({ ...frame("lucent-orng-idle", age), raw: "\n".repeat(34) });
  await assert.rejects(guard.prepare(blank(1000)), { code: "CHAT_CLI_STARTING" });
  assert.deepEqual(notices, []);
  await guard.prepare(frame("lucent-orng-idle", 1000));
  assert.deepEqual(notices, ["CHAT_PROMPT_UNREADABLE"]);
  assert.equal(guard.pastePrefix(), "");
  await guard.beforeSubmit();
  await guard.confirm();
  await assert.rejects(
    input("lucent-orng-model").prepare(frame("lucent-orng-model", 121_000)),
    { code: "CHAT_DIALOG_NOT_CLOSED" },
  );
});
