import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentBusBroker } from "../../server/features/agentbus/agentbus-broker.js";

async function broker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-wakes-"));
  let unread = 1;
  const made = new AgentBusBroker({
    root,
    queue: () => ({ summary: () => ({ count: unread }) }),
  });
  const lines = [];
  made.log = (line) => lines.push(line);
  t.after(async () => {
    await made.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await made.ready;
  const wake = (i, runtime = "opencode") =>
    made.scheduleWake({}, { agentpierSessionId: `s${i}`, runtime }, {}, { id: `m${i}` });
  return { made, lines, wake, read: () => (unread = 0) };
}

test("wakes over the limit wait for a free place", async (t) => {
  const { made, lines, wake } = await broker(t);
  const woken = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let running = 0;
  let most = 0;
  made.wake = async (_ctx, _target, _from, message) => {
    most = Math.max(most, ++running);
    await gate;
    running--;
    woken.push(message.id);
    return true;
  };
  for (let i = 0; i < 300; i++) wake(i);
  release();
  await made.drainWakes();
  assert.equal(most, 32);
  // 32 at once and 256 waiting; the rest is logged, not lost silently.
  assert.deepEqual(
    woken,
    Array.from({ length: 288 }, (_, i) => `m${i}`),
  );
  assert.equal(lines.length, 12);
  assert.match(lines[0], /session s288 could not be woken .*\(too many wakes wait\)/);
});

test("a wake that fails is logged without the error's text", async (t) => {
  const { made, lines, wake } = await broker(t);
  made.wake = async () => {
    throw Object.assign(new Error("secret text"), { code: "ECHANNEL" });
  };
  wake(1);
  await made.drainWakes();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /session s1 could not be woken .*\(ECHANNEL\)/);
  assert.equal(lines[0].includes("secret"), false);
});

test("a wake the CLI does not take is logged while its message is unread", async (t) => {
  const { made, lines, wake, read } = await broker(t);
  // How every channel reports a failure: Claude Code, Codex and a refused OpenCode prompt.
  made.wake = async () => false;
  for (const runtime of ["claude", "codex", "opencode"]) wake(runtime, runtime);
  await made.drainWakes();
  assert.equal(lines.length, 3);
  for (const line of lines) assert.match(line, /could not be woken .*\(not taken\)/);
  read();
  wake(1);
  await made.drainWakes();
  assert.equal(lines.length, 3);
});

test("a wake cancelled by reading the inbox is no failure", async (t) => {
  const { made, lines, wake } = await broker(t);
  made.wake = (_ctx, _target, _from, _message, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    );
  wake(1, "codex");
  await new Promise(setImmediate);
  // As inbox_read does after its acknowledgement; a new message may be there already.
  made.queuedNotices.get("s1").controller.abort();
  await made.drainWakes();
  assert.deepEqual(lines, []);
});

test("a wake without an answer is logged as timed out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { made, lines, wake } = await broker(t);
  made.wake = (_ctx, _target, _from, _message, signal) =>
    new Promise((resolve) => signal.addEventListener("abort", () => resolve(false)));
  wake(1);
  await new Promise(setImmediate);
  t.mock.timers.tick(20000);
  await made.drainWakes();
  assert.match(lines.join(), /could not be woken .*\(timeout\)/);
});
