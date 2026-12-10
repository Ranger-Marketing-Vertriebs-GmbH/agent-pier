import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { until } from "../helpers/live-hub-subscriber.js";
import {
  supervise,
  updateFile,
} from "../../server/features/device-bridges/launcher/launcher.mjs";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";

// The launcher as a real process over child scripts written into a temp install
// folder. Each child appends a line to runs.log, so a test sees every start.
const source = path.resolve(
  import.meta.dirname,
  "../../server/features/device-bridges/launcher/launcher.mjs",
);
const sha = (text) => createHash("sha256").update(text).digest("hex");

function install(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-launcher-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installDir = path.join(dir, "install");
  fs.mkdirSync(installDir);
  fs.copyFileSync(source, path.join(installDir, "launcher.mjs"));
  const env = {
    HOME: dir,
    AGENTPIER_DEVICE_BRIDGE_HOME: dir,
    PATH: process.env.PATH,
    // Never this Mac's own simulators (client/ios/ios.js).
    AGENTPIER_DEVICE_BRIDGE_IOS: "off",
  };
  const bundle = path.join(installDir, "agentpier-device-bridge.mjs");
  const runs = path.join(dir, "runs.log");
  // A child: `body` runs after it noted its start as `label`.
  const child = (label, body) => `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(runs)}, ${JSON.stringify(label)} + " " + process.pid + "\\n");
const runs = fs.readFileSync(${JSON.stringify(runs)}, "utf8").trim().split("\\n").length;
${body}
`;
  const write = (file, text) => (fs.writeFileSync(file, text), sha(text));
  const update = updateFile(env);
  const launcher = (args = ["start"]) => {
    const proc = spawn(
      process.execPath,
      [path.join(installDir, "launcher.mjs"), ...args],
      {
        env,
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    t.after(() => proc.exitCode === null && proc.kill("SIGKILL"));
    const exited = new Promise((resolve) =>
      proc.once("exit", (code, signal) => resolve({ code, signal, stderr })),
    );
    return { proc, exited };
  };
  // The complete lines only: the log exists before a child's line is in it (the append
  // creates the file first), and an empty log is no start.
  const started = () =>
    fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").split("\n").slice(0, -1) : [];
  const readUpdate = () => JSON.parse(fs.readFileSync(update, "utf8"));
  return { dir, env, bundle, child, write, update, launcher, started, readUpdate };
}

test("update.json is where the client keeps it", () => {
  for (const env of [
    { HOME: "/home/ann" },
    { HOME: "/home/ann", AGENTPIER_DEVICE_BRIDGE_HOME: "/tmp/own" },
  ])
    assert.equal(updateFile(env), bridgeHome(env).update);
});

test("commands other than start pass the exit code through", async (t) => {
  const f = install(t);
  f.write(f.bundle, f.child("v", "process.exit(Number(process.argv[2]));"));
  const { exited } = f.launcher(["3"]);
  assert.equal((await exited).code, 3);
  assert.deepEqual(f.started().length, 1);
});

test("exit 75 restarts the child", async (t) => {
  const f = install(t);
  f.write(f.bundle, f.child("v", "process.exit(runs === 1 ? 75 : 0);"));
  const { exited } = f.launcher();
  assert.equal((await exited).code, 0);
  assert.equal(f.started().length, 2);
});

test("exit 76 (the bridge runs already) is passed through without a retry", async (t) => {
  const f = install(t);
  f.write(f.bundle, f.child("v", "process.exit(76);"));
  const { exited } = f.launcher();
  const ended = await exited;
  assert.equal(ended.code, 76);
  assert.equal(f.started().length, 1);
  assert.match(ended.stderr, /runs already/);
  assert.doesNotMatch(ended.stderr, /restarting/);
});

// supervise with a clock that moves only by what the runs and waits take.
function supervised(results, { duration = () => 0, bundle, update } = {}) {
  let clock = 0;
  const waits = [];
  const logs = [];
  let index = 0;
  const done = supervise({
    bundle: bundle ?? "/nonexistent/agentpier-device-bridge.mjs",
    update: update ?? "/nonexistent/update.json",
    run: async () => {
      clock += duration(index);
      return { code: results[index++], signal: null, stopped: false };
    },
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
      return false;
    },
    now: () => clock,
    log: (line) => logs.push(line),
  });
  return { done, waits, logs, runs: () => index };
}

test("an exit 75 after a long run restarts at once, a quick one after 5 s", async () => {
  const long = supervised([75, 0], { duration: () => 60_000 });
  assert.equal(await long.done, 0);
  assert.deepEqual(long.waits, []);
  // A version that exits 75 at once cannot spin.
  const quick = supervised([75, 75, 75, 0], { duration: () => 100 });
  assert.equal(await quick.done, 0);
  assert.deepEqual(quick.waits, [5000, 5000, 5000]);
});

test("a rollback whose rename fails is logged, marked failed and goes on", async (t) => {
  const f = install(t);
  const hash = f.write(f.bundle, "new");
  // A folder in place of .old cannot be renamed over the file.
  fs.mkdirSync(`${f.bundle}.old`);
  fs.writeFileSync(
    f.update,
    JSON.stringify({ state: "probation", hash, previous: "c".repeat(64) }),
  );
  const run = supervised([1, 0], { bundle: f.bundle, update: f.update });
  assert.equal(await run.done, 0);
  assert.equal(run.runs(), 2);
  assert.deepEqual(f.readUpdate(), { state: "failed", failed: hash });
  assert.ok(run.logs.some((line) => /Could not restore the previous version/.test(line)));
  assert.ok(run.logs.some((line) => /run the install command again/.test(line)));
});

test("a crash in probation rolls back and records the hash as failed", async (t) => {
  const f = install(t);
  const previous = f.write(`${f.bundle}.old`, f.child("old", "process.exit(0);"));
  const hash = f.write(f.bundle, f.child("new", "process.exit(1);"));
  fs.writeFileSync(f.update, JSON.stringify({ state: "probation", hash, previous }));
  const { exited } = f.launcher();
  const result = await exited;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    f.started().map((line) => line.split(" ")[0]),
    ["new", "old"],
  );
  assert.equal(sha(fs.readFileSync(f.bundle, "utf8")), previous);
  assert.equal(fs.existsSync(`${f.bundle}.old`), false);
  assert.deepEqual(f.readUpdate(), { state: "failed", failed: hash });
  assert.match(result.stderr, /failed \(exit 1\); back to the previous version/);
});

test("SIGTERM to the launcher during probation does not roll back", async (t) => {
  const f = install(t);
  const previous = f.write(`${f.bundle}.old`, f.child("old", "process.exit(0);"));
  // No SIGTERM handler: the child dies by the signal, as a busy one might.
  const hash = f.write(f.bundle, f.child("new", "setInterval(() => {}, 1000);"));
  const probation = { state: "probation", hash, previous };
  fs.writeFileSync(f.update, JSON.stringify(probation));
  const { proc, exited } = f.launcher();
  await until(() => f.started().length === 1, 5000);
  proc.kill("SIGTERM");
  const result = await exited;
  assert.equal(result.code, 143);
  assert.deepEqual(f.readUpdate(), probation);
  assert.equal(sha(fs.readFileSync(f.bundle, "utf8")), hash);
  assert.equal(f.started().length, 1, "not restarted");
});

test("SIGTERM is forwarded and a child that stops cleanly ends the launcher with 0", async (t) => {
  const f = install(t);
  f.write(
    f.bundle,
    f.child(
      "v",
      'process.on("SIGTERM", () => { fs.appendFileSync(process.env.HOME + "/term", "x"); process.exit(0); }); fs.writeFileSync(process.env.HOME + "/ready", ""); setInterval(() => {}, 1000);',
    ),
  );
  const { proc, exited } = f.launcher();
  // Not its start line: the child notes that before it listens for the signal, and a
  // SIGTERM in between would end it by the signal (143).
  await until(() => fs.existsSync(path.join(f.dir, "ready")), 5000);
  proc.kill("SIGTERM");
  assert.equal((await exited).code, 0);
  assert.equal(fs.readFileSync(path.join(f.dir, "term"), "utf8"), "x");
});

test("a child killed by a signal the launcher did not send does not roll back", async (t) => {
  const f = install(t);
  const previous = f.write(`${f.bundle}.old`, f.child("old", "process.exit(0);"));
  // The first run waits to be killed; the second (after the 5 s wait) ends.
  const hash = f.write(
    f.bundle,
    f.child("new", "if (runs === 1) setInterval(() => {}, 1000); else process.exit(0);"),
  );
  const probation = { state: "probation", hash, previous };
  fs.writeFileSync(f.update, JSON.stringify(probation));
  const { exited } = f.launcher();
  await until(() => f.started().length === 1, 5000);
  const pid = Number(f.started()[0].split(" ")[1]);
  process.kill(pid, "SIGKILL");
  const result = await exited;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    f.started().map((line) => line.split(" ")[0]),
    ["new", "new"],
  );
  assert.deepEqual(f.readUpdate(), probation);
  assert.equal(sha(fs.readFileSync(f.bundle, "utf8")), hash);
  assert.match(result.stderr, /ended \(SIGKILL\); restarting in 5 s/);
});

test("a probation whose file already equals previous is discarded to ok", async (t) => {
  const f = install(t);
  const current = f.write(f.bundle, f.child("v", "process.exit(0);"));
  fs.writeFileSync(
    f.update,
    JSON.stringify({ state: "probation", hash: "b".repeat(64), previous: current }),
  );
  const { exited } = f.launcher();
  assert.equal((await exited).code, 0);
  assert.deepEqual(f.readUpdate(), { state: "ok", hash: current });
});

test("an unreadable update.json means start anyway", async (t) => {
  const f = install(t);
  f.write(f.bundle, f.child("v", "process.exit(runs < 2 ? 1 : 0);"));
  fs.writeFileSync(f.update, "{ cut off");
  // Not a probation: a failure is an ordinary crash, restarted after the wait.
  const runs = [];
  const code = await supervise({
    bundle: f.bundle,
    update: f.update,
    run: async () => {
      runs.push(1);
      return { code: runs.length < 2 ? 1 : 0, signal: null, stopped: false };
    },
    sleep: async () => false,
    log: () => {},
  });
  assert.equal(code, 0);
  assert.equal(runs.length, 2);
  assert.equal(fs.readFileSync(f.update, "utf8"), "{ cut off");
});

test("five restarts in ten minutes are the most, then the launcher exits 1", async () => {
  let clock = 0;
  const waits = [];
  const runs = [];
  const logs = [];
  const code = await supervise({
    bundle: "/nonexistent/agentpier-device-bridge.mjs",
    update: "/nonexistent/update.json",
    run: async () => {
      runs.push(clock);
      return { code: 1, signal: null, stopped: false };
    },
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
      return false;
    },
    now: () => clock,
    log: (line) => logs.push(line),
  });
  assert.equal(code, 1);
  assert.equal(runs.length, 6);
  assert.deepEqual(waits, [5000, 5000, 5000, 5000, 5000]);
  assert.match(logs.at(-1), /giving up/);

  // Failures further apart than that keep being restarted.
  clock = 0;
  let count = 0;
  const spaced = await supervise({
    bundle: "/nonexistent/agentpier-device-bridge.mjs",
    update: "/nonexistent/update.json",
    run: async () => ({ code: ++count < 12 ? 1 : 0, signal: null, stopped: false }),
    sleep: async () => {
      clock += 3 * 60_000;
      return false;
    },
    now: () => clock,
    log: () => {},
  });
  assert.equal(spaced, 0);
  assert.equal(count, 12);
});

test("a stop during the wait between restarts ends the launcher at once", async () => {
  let runs = 0;
  const code = await supervise({
    bundle: "/nonexistent/agentpier-device-bridge.mjs",
    update: "/nonexistent/update.json",
    run: async () => (runs++, { code: 1, signal: null, stopped: false }),
    sleep: async () => true,
    log: () => {},
  });
  assert.deepEqual([code, runs], [0, 1]);
});

test("a probation older than ten minutes is kept, not rolled back by a later crash", async (t) => {
  const f = install(t);
  fs.writeFileSync(`${f.bundle}.old`, "old");
  const hash = f.write(f.bundle, "new");
  const probation = { state: "probation", hash, previous: "c".repeat(64), since: 0 };
  fs.writeFileSync(f.update, JSON.stringify(probation));
  // It ran eleven minutes (never connected, say), then crashed.
  const run = supervised([1, 0], {
    bundle: f.bundle,
    update: f.update,
    duration: () => 11 * 60_000,
  });
  assert.equal(await run.done, 0);
  assert.equal(fs.readFileSync(f.bundle, "utf8"), "new");
  assert.deepEqual(f.readUpdate(), { state: "ok", hash });
  // A young one still rolls back.
  fs.writeFileSync(f.update, JSON.stringify({ ...probation, since: 0 }));
  const young = supervised([1, 0], {
    bundle: f.bundle,
    update: f.update,
    duration: () => 60_000,
  });
  assert.equal(await young.done, 0);
  assert.deepEqual(f.readUpdate(), { state: "failed", failed: hash });
});

// The bridge's own Node beside the launcher (node/bin/node): a shell script named
// `label` that runs the test's Node, or one that fails before the bundle runs.
function ownNode(f, file, label, { crash = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    crash
      ? "#!/bin/sh\necho 'new Node crashes' >&2\nexit 3\n"
      : `#!/bin/sh\nNODE_LABEL=${label} exec '${process.execPath}' "$@"\n`,
    { mode: 0o755 },
  );
}

test("the launcher runs the bridge on its own Node, and a Node that fails in probation is rolled back", async (t) => {
  const f = install(t);
  const node = path.join(path.dirname(f.bundle), "node", "bin", "node");
  // The update swapped Node only: node.old is the previous one, the bundle is as it was.
  ownNode(f, `${node}.old`, "old");
  ownNode(f, node, "new", { crash: true });
  const hash = f.write(
    f.bundle,
    f.child(
      "bundle",
      "fs.appendFileSync(process.env.LABELS, process.env.NODE_LABEL + '\\n');",
    ),
  );
  const labels = path.join(f.dir, "labels.log");
  f.env.LABELS = labels;
  const probation = {
    state: "probation",
    hash,
    previous: hash,
    since: Date.now(),
    node: { version: "26.13.0", previous: "26.12.1" },
  };
  fs.writeFileSync(f.update, JSON.stringify(probation));
  const result = await f.launcher().exited;
  assert.equal(result.code, 0, result.stderr);
  assert.match(
    result.stderr,
    /Update Node 26\.13\.0 failed \(exit 3\); back to the previous version/,
  );
  // The bundle ran once, on the restored Node.
  assert.deepEqual(fs.readFileSync(labels, "utf8").trim().split("\n"), ["old"]);
  assert.match(fs.readFileSync(node, "utf8"), /NODE_LABEL=old/);
  assert.equal(fs.existsSync(`${node}.old`), false);
  // Only Node is named failed: the bundle did not change.
  assert.deepEqual(f.readUpdate(), { state: "failed", failedNode: "26.13.0" });
});

test("a failed update of the bundle and Node together restores both", async (t) => {
  const f = install(t);
  const node = path.join(path.dirname(f.bundle), "node", "bin", "node");
  ownNode(f, `${node}.old`, "old");
  ownNode(f, node, "new");
  const previous = f.write(`${f.bundle}.old`, f.child("old", "process.exit(0);"));
  const hash = f.write(f.bundle, f.child("new", "process.exit(1);"));
  fs.writeFileSync(
    f.update,
    JSON.stringify({
      state: "probation",
      hash,
      previous,
      since: Date.now(),
      node: { version: "26.13.0", previous: "26.12.1" },
    }),
  );
  const result = await f.launcher().exited;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(sha(fs.readFileSync(f.bundle, "utf8")), previous);
  assert.match(fs.readFileSync(node, "utf8"), /NODE_LABEL=old/);
  assert.deepEqual(f.readUpdate(), {
    state: "failed",
    failed: hash,
    failedNode: "26.13.0",
  });
});

test("a Node probation whose swap never happened is discarded to ok, and node.old goes", async (t) => {
  const f = install(t);
  const node = path.join(path.dirname(f.bundle), "node", "bin", "node");
  ownNode(f, node, "same");
  // The hard link the client makes before its rename: the same file.
  fs.linkSync(node, `${node}.old`);
  const hash = f.write(f.bundle, f.child("v", "process.exit(0);"));
  fs.writeFileSync(
    f.update,
    JSON.stringify({
      state: "probation",
      hash,
      previous: hash,
      since: Date.now(),
      node: { version: "26.13.0", previous: "26.12.1" },
    }),
  );
  const result = await f.launcher().exited;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(f.readUpdate(), { state: "ok", hash });
  assert.equal(fs.existsSync(`${node}.old`), false);
  assert.equal(fs.existsSync(node), true);
});

test("a new Node that dies by a crash signal in probation is rolled back; a stop signal is not", async (t) => {
  for (const signal of ["SEGV", "ABRT"]) {
    const f = install(t);
    const node = path.join(path.dirname(f.bundle), "node", "bin", "node");
    ownNode(f, `${node}.old`, "old");
    fs.mkdirSync(path.dirname(node), { recursive: true });
    // The new Node crashes as a broken binary would: killed by the signal itself.
    fs.writeFileSync(node, `#!/bin/sh\nkill -${signal} $$\n`, { mode: 0o755 });
    const hash = f.write(f.bundle, f.child("bundle", "process.exit(0);"));
    fs.writeFileSync(
      f.update,
      JSON.stringify({
        state: "probation",
        hash,
        previous: hash,
        since: Date.now(),
        node: { version: "26.13.0", previous: "26.12.1" },
      }),
    );
    const result = await f.launcher().exited;
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /Update Node 26\.13\.0 failed/, signal);
    assert.match(fs.readFileSync(node, "utf8"), /NODE_LABEL=old/, signal);
    assert.deepEqual(f.readUpdate(), { state: "failed", failedNode: "26.13.0" });
  }
});
