import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeAnswer } from "../../server/features/claude-mod/claude-answer-stop.js";

const box = (text = "") =>
  [
    "⏺ Hello from",
    "",
    "─".repeat(60),
    `❯ ${text}`,
    "─".repeat(60),
    "  ? for shortcuts",
  ].join("\n");
const question = [
  "Which color?",
  "",
  "❯ 1. Red",
  "  2. Blue",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");
const record = (extra = {}) =>
  JSON.stringify({
    type: "user",
    uuid: "r",
    timestamp: new Date().toISOString(),
    message: {
      role: "user",
      content: [{ type: "text", text: "[Request interrupted by user]" }],
    },
    ...extra,
  }) + "\n";

function setup(t, { raw = box(), onEscape = () => {}, asked, ...times } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-answer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  // An earlier interrupt of the same conversation is no proof of this one.
  fs.writeFileSync(file, record());
  const world = { turn: "t1", end: null, raw, keys: [], file };
  const answer = claudeAnswer({
    mod: { turn: () => world.turn, turnEnd: () => world.end },
    sessions: {
      target: (id) => `agentpier-${id}`,
      async tmux(args) {
        world.keys.push({ key: args.at(-1), at: Date.now() });
        onEscape(world);
      },
    },
    history: { claudeFile: async () => file },
    asked,
    gapMs: 120,
    readyMs: 30,
    confirmMs: 200,
    recordMs: 40,
    settleMs: 1,
    stepMs: 5,
    ...times,
  });
  const pane = { width: 60, height: 6, cursorX: 2, cursorY: 3 };
  const stop = (turn = "t1") =>
    answer.stop({
      session: { id: "s1", tool: "claude" },
      turn,
      conversation: "c1",
      tx: { screen: async () => ({ raw: world.raw, pane, composer: undefined }) },
    });
  return { world, stop };
}
const interrupted = (world) => {
  world.turn = null;
  fs.appendFileSync(world.file, record());
};

test("one Esc ends the turn, and the transcript proves it", async (t) => {
  const { world, stop } = setup(t, { onEscape: interrupted });
  assert.deepEqual(await stop(), { ok: true });
  assert.deepEqual(
    world.keys.map(({ key }) => key),
    ["Escape"],
  );
});

test("records Claude Code writes after the interrupt do not hide it", async (t) => {
  const { stop } = setup(t, {
    onEscape(world) {
      interrupted(world);
      const blob = { type: "api-request-blob", data: "x".repeat(200 * 1024) };
      fs.appendFileSync(world.file, `${JSON.stringify(blob)}\n`);
      const next = { type: "user", message: { role: "user", content: "correction" } };
      fs.appendFileSync(world.file, `${JSON.stringify(next)}\n`);
    },
  });
  assert.deepEqual(await stop(), { ok: true });
});

test("no Esc into a native dialog or question, nor after the turn", async (t) => {
  const { world, stop } = setup(t, { raw: question });
  assert.deepEqual(await stop(), { ok: false, code: "DIALOG" });
  world.raw = box();
  world.turn = "t2";
  assert.deepEqual(await stop("t1"), { ok: false, gone: true });
  assert.deepEqual(world.keys, []);
});

test("Claude Code's own dialog for the question of a card is ended with its turn", async (t) => {
  const asked = (id) => id === "s1";
  const { world, stop } = setup(t, { raw: question, onEscape: interrupted, asked });
  assert.deepEqual(await stop(), { ok: true });
  assert.equal(world.keys.length, 1);
  // A menu the owner opened beside the card asks nothing: Esc would only close it.
  const menu = ["▔".repeat(60), " Select model", "", "❯ 1. Opus", "  2. Sonnet"];
  const other = setup(t, { raw: [...menu, " Esc to exit"].join("\n"), asked });
  assert.deepEqual(await other.stop(), { ok: false, code: "DIALOG" });
  assert.deepEqual(other.world.keys, []);
});

test("an Esc without effect is no stop, and two never come close together", async (t) => {
  const { world, stop } = setup(t);
  assert.deepEqual(await stop(), { ok: false, code: "TIMEOUT" });
  assert.deepEqual(await stop(), { ok: false, code: "TIMEOUT" });
  assert.equal(world.keys.length, 2);
  const slow = setup(t, { confirmMs: 10 });
  await slow.stop();
  await slow.stop();
  const [first, second] = slow.world.keys;
  assert.ok(second.at - first.at >= 118, `${second.at - first.at} ms apart`);
});

test("without a record only an aborted turn was stopped", async (t) => {
  const end = (aborted) => (world) => {
    world.turn = null;
    world.end = { aborted };
  };
  const early = setup(t, { onEscape: end(true) });
  assert.deepEqual(await early.stop(), { ok: true, unrecorded: true });
  const own = setup(t, { onEscape: end(false) });
  assert.deepEqual(await own.stop(), { ok: false, gone: true });
});
