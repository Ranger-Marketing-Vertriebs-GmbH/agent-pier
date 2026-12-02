import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SessionManager } from "../../server/features/sessions/session-manager.js";
import {
  SessionActivity,
  splitCaptures,
} from "../../server/features/sessions/session-activity.js";
import { tmuxSocketPath } from "../../server/features/sessions/tmux-naming.js";

const exec = promisify(execFile);
const tmuxPath = process.env.TMUX_PATH || "tmux";

// Screens with colours, blank lines and lines that look like the batch markers.
const screens = [
  "printf 'plain screen\\n'; sleep 60",
  "printf '\\033[31mred\\033[0m text\\n\\n\\nafter blanks\\n'; sleep 60",
  "printf 'agentpier-capture-fake:1\\n› Ask Codex to do anything\\n'; sleep 60",
];

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "agentpier-capture-"));
  const socket = tmuxSocketPath(dataDir);
  const manager = new SessionManager({ dataDir, tmuxPath });
  t.after(async () => {
    await manager.close().catch(() => {});
    await exec(tmuxPath, ["-S", socket, "kill-server"]).catch(() => {});
    await rm(path.dirname(socket), { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });
  await manager.ready;
  const sessions = [];
  for (const [index, script] of screens.entries()) {
    const session = await manager.create({
      name: `Capture ${index}`,
      tool: "codex",
      accountId: "fixture-account",
      cwd: dataDir,
      command: "/bin/sh",
      args: ["-c", script],
      env: { PATH: "/usr/bin:/bin" },
    });
    sessions.push(session);
  }
  // Until every screen shows its text.
  const activity = new SessionActivity({ sessions: manager });
  for (let attempt = 0; attempt < 50; attempt++) {
    const shown = await Promise.all(sessions.map((s) => activity.captureOne(s)));
    if (shown.every((screen) => screen.trim())) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { manager, sessions, activity };
}

test("one tmux process captures several screens exactly as single captures do", async (t) => {
  const { sessions, activity } = await fixture(t);
  const single = await Promise.all(sessions.map((s) => activity.captureOne(s)));
  let spawned = 0;
  const tmux = activity.tmux.bind(activity);
  activity.tmux = (...args) => {
    spawned += 1;
    return tmux(...args);
  };
  const batched = await Promise.all(sessions.map((s) => activity.capture(s)));
  assert.equal(spawned, 1);
  assert.deepEqual(batched, single);
  assert.match(batched[1], /\x1b\[31mred/);
  // The readings agree too.
  const readings = await activity.enrich(sessions);
  assert.equal(readings.length, 3);
  assert.equal(spawned, 2);
});

test("a session that ended meanwhile is captured on its own, the others still", async (t) => {
  const { manager, sessions, activity } = await fixture(t);
  const single = await Promise.all(sessions.map((s) => activity.captureOne(s)));
  await manager.killSession(sessions[1].id);
  const results = await Promise.allSettled(sessions.map((s) => activity.capture(s)));
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected", "fulfilled"],
  );
  assert.equal(results[0].value, single[0]);
  assert.equal(results[2].value, single[2]);
});

test("the capture output splits at its markers only", () => {
  const out = "m:0\na\nb\nm:1\n\nm:2\n";
  assert.deepEqual(splitCaptures(out, "m", 2), ["a\nb\n", "\n"]);
  assert.throws(() => splitCaptures("m:0\na\n", "m", 1));
  assert.throws(() => splitCaptures("xm:0\na\nm:1\n", "m", 1));
});

test("a failed batch captures each screen on its own, at most `concurrency` at once", async () => {
  const activity = new SessionActivity({
    sessions: { target: (id) => `=${id}` },
    concurrency: 2,
  });
  let running = 0;
  let most = 0;
  activity.tmux = async (args) => {
    if (args.includes(";")) throw new Error("can't find session");
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    return "screen\n";
  };
  const sessions = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}` }));
  const screens = await Promise.all(sessions.map((s) => activity.capture(s)));
  assert.deepEqual(screens, Array(6).fill("screen\n"));
  assert.equal(most, 2);
});
