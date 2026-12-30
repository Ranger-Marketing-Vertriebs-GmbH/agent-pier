import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentBusBroker } from "../../server/features/agentbus/agentbus-broker.js";

async function broker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-wakes-"));
  const made = new AgentBusBroker({ root });
  const lines = [];
  made.log = (line) => lines.push(line);
  t.after(async () => {
    await made.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await made.ready;
  const target = (i) => ({ agentpierSessionId: `s${i}`, runtime: "opencode" });
  const wake = (i) => made.scheduleWake({}, target(i), {}, { id: `m${i}` });
  return { made, lines, wake };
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
  assert.match(lines[0], /session s288 was not woken/);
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
