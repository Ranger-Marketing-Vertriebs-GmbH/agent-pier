import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModOwner } from "../../server/features/claude-mod/claude-mod-owner.js";

const token = "a".repeat(64);

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mod-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "s1.launch.json");
  const launch = (value) =>
    fs.writeFileSync(file, JSON.stringify({ tool: "claude", accountId: "a1", ...value }));
  launch({ token });
  const record = { status: "running", accountId: "a1", tool: "claude" };
  const world = { record, gets: 0, lock: Promise.resolve(), launch };
  const owners = createModOwner({
    file: () => file,
    sessions: {
      // Waits for the session's input lock, like SessionManager.get.
      async get() {
        world.gets++;
        await world.lock;
        return world.record;
      },
      metadata: async () => world.record,
    },
  });
  return { world, owners };
}

test("a known launch's reports come in while an input holds the session", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { world, owners } = setup(t);
  assert.equal((await owners.owner("s1", token)).token, token);
  world.lock = new Promise(() => {});
  t.mock.timers.tick(1500);
  const late = new Promise((resolve) => setTimeout(resolve, 500, "waited for the lock"));
  const owner = await Promise.race([owners.owner("s1", token), late]);
  assert.equal(owner.token, token);
  assert.equal(world.gets, 1);
});

test("a stopped session or another launch is refused all the same", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { world, owners } = setup(t);
  await owners.owner("s1", token);
  t.mock.timers.tick(1500);
  world.record = { ...world.record, status: "stopped" };
  assert.deepEqual(await owners.owner("s1", token), { status: 410 });
  world.record = { ...world.record, status: "running", accountId: "a2" };
  assert.deepEqual(await owners.owner("s1", token), { status: 410 });
  world.launch({ token: "b".repeat(64) });
  assert.equal(await owners.owner("s1", token), null);
});

test("the first report of a launch waits for the session", async (t) => {
  const { world, owners } = setup(t);
  // While a launch is being written its record does not say running yet.
  const running = world.record;
  world.record = { ...running, status: "stopped" };
  let free;
  world.lock = new Promise((resolve) => (free = resolve));
  const owner = owners.owner("s1", token);
  world.record = running;
  free();
  assert.equal((await owner).token, token);
  assert.equal(world.gets, 1);
});
