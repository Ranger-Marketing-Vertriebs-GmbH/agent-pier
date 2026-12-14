import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import * as chat from "../../server/features/sessions/session-chat-input.js";
import { ChatDelivery } from "../../server/features/chat/chat-delivery.js";
import { claudeModelManager, claudePromptModel } from "../helpers/claude-prompt-model.js";
import { pidStart } from "../../vendor/agentbus/core/proc.js";

// A freshly launched Claude Code reports its native session (the receipt file) within
// its first second: right when an Autopilot order sends its first message.
const session = { id: "one", accountId: "fixture", tool: "claude", createdAt: "x" };
const scope = JSON.stringify(["one", "fixture", "claude", "x"]);
const noPromptBox = () => ({
  raw: "Synthetic output\nUnusual layout without a prompt box\n",
  pane: { cursorX: 4, cursorY: 1, width: 80, height: 35 },
});

function setup(t, model) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-native-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const native = path.join(root, "native-sessions");
  fs.mkdirSync(native);
  const launch = (token) =>
    fs.writeFileSync(
      path.join(native, "one.launch.json"),
      JSON.stringify({ id: "one", accountId: "fixture", tool: "claude", token }),
    );
  launch("launch");
  const report = () =>
    fs.writeFileSync(
      path.join(native, "one.receipt.json"),
      JSON.stringify({
        id: "one",
        accountId: "fixture",
        tool: "claude",
        token: "launch",
        pid: process.pid,
        pidStart: pidStart(process.pid),
        providerSessionId: "11111111-1111-4111-8111-111111111111",
      }),
    );
  const manager = claudeModelManager(model, {
    createdAt: "x",
    nativeBinding: { enabled: true },
  });
  manager.directory = path.join(root, "sessions");
  manager.chatInputTiming = {
    dialog: { settleMs: 30, waitMs: 30 },
    clear: { settleMs: 30, timeoutMs: 400 },
    confirm: { timeoutMs: 300 },
    paste: { timeoutMs: 300 },
  };
  const delivery = new ChatDelivery({
    dataDir: root,
    sessions: {
      get: async () => session,
      withChatInput: (id, operation) => chat.withChatInput(manager, id, operation),
    },
    requests: {
      list: async () => ({ requests: [] }),
      hasPending: () => false,
      clearNotice: () => {},
    },
    models: { guardInput: () => {} },
    retryMs: 20,
  });
  const send = () =>
    delivery.send("one", {
      deliveryId: randomUUID(),
      deliveryScope: scope,
      text: "order message",
      submit: true,
    });
  const settled = async (deliveryId) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const result = await delivery.status("one", deliveryId, scope);
      if (result.status !== "pending") return result;
      await sleep(10);
    }
    assert.fail("still pending");
  };
  // Runs `action` at the n-th screen capture from now on.
  const atCapture = (n, action) => {
    const tmux = manager.tmux;
    let count = 0;
    manager.tmux = async (args, options) => {
      if (args[0] === "display-message" && ++count === n) action();
      return tmux(args, options);
    };
  };
  return { manager, send, settled, report, launch, atCapture };
}

test("regression: the native session reported between paste and Enter does not strand the message", async (t) => {
  const model = claudePromptModel();
  const f = setup(t, model);
  const tmux = f.manager.tmux;
  f.manager.tmux = async (args, options) => {
    const result = await tmux(args, options);
    if (args[0] === "paste-buffer") f.report();
    return result;
  };
  const result = await f.send();
  assert.equal(result.status, "handed-off");
  assert.deepEqual(model.submitted, ["order message"]);
});

test("regression: the native session reported while the first message is prepared does not reject it", async (t) => {
  const model = claudePromptModel();
  const prompt = model.screen;
  model.screen = noPromptBox;
  const f = setup(t, model);
  // Capture 1 opens the transaction, 2 is the write's check, later ones wait for a box.
  f.atCapture(4, f.report);
  const held = await f.send();
  // Reported, but no prompt box drawn yet: the message waits, nothing is written.
  assert.deepEqual([held.status, held.waiting], ["pending", "starting"]);
  assert.deepEqual(model.submitted, []);
  model.screen = prompt;
  assert.equal((await f.settled(held.deliveryId)).status, "handed-off");
  assert.deepEqual(model.submitted, ["order message"]);
});

test("regression: a held first message survives the native session being reported during a retry", async (t) => {
  const model = claudePromptModel();
  const prompt = model.screen;
  model.screen = noPromptBox;
  const f = setup(t, model);
  const held = await f.send();
  assert.equal(held.waiting, "starting");
  f.atCapture(4, () => {
    f.report();
    model.screen = prompt;
  });
  assert.equal((await f.settled(held.deliveryId)).status, "handed-off");
  assert.deepEqual(model.submitted, ["order message"]);
});

test("another launch in the pane while a message is on its way is still refused", async (t) => {
  const model = claudePromptModel();
  const f = setup(t, model);
  const tmux = f.manager.tmux;
  f.manager.tmux = async (args, options) => {
    const result = await tmux(args, options);
    if (args[0] === "paste-buffer") f.launch("another-launch");
    return result;
  };
  const result = await f.send();
  assert.notEqual(result.status, "handed-off");
  assert.deepEqual(model.submitted, []);
});
