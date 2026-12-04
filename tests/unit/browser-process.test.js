import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { fakeChromium, NO_REPLY } from "../helpers/fake-chromium-pipe.js";

const executablePath = "/Applications/Fake Chromium.app/Contents/MacOS/Fake Chromium";
const settings = { executablePath, headless: true, allowPrivateNetwork: false };
const tick = () => new Promise((r) => setImmediate(r));

function folder(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-browser-process-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function make(t, options = {}) {
  const fake = fakeChromium(options.fake);
  const directory = options.directory ?? folder(t);
  const browser = new BrowserProcess({
    directory,
    settings: () => settings,
    spawn: fake.spawn,
    kill: fake.kill,
    commandOf: async () => "",
    graceMs: 50,
    ...options.process,
  });
  t.after(() => browser.stop());
  return { browser, fake, directory };
}

test("start launches with the pipe and never a port", async (t) => {
  const { browser, fake, directory } = make(t);
  const pipe = await browser.start();
  assert.equal(browser.running(), true);
  assert.equal(browser.pipe(), pipe);
  const [{ command, args, options }] = fake.launches;
  assert.equal(command, executablePath);
  assert.ok(args.includes("--remote-debugging-pipe"));
  assert.ok(!args.some((arg) => arg.startsWith("--remote-debugging-port")));
  assert.ok(!args.some((arg) => arg.startsWith("--remote-debugging-address")));
  assert.ok(args.includes(`--user-data-dir=${path.join(directory, "user-data")}`));
  assert.deepEqual(options.stdio, ["ignore", "ignore", "pipe", "pipe", "pipe"]);
  assert.equal(options.detached, true);
  const saved = JSON.parse(fs.readFileSync(path.join(directory, "pid.json"), "utf8"));
  assert.equal(saved.pid, fake.launches[0].child.pid);
  assert.equal(typeof saved.startedAt, "number");
  // The guard is in place before the browser counts as started.
  const methods = fake.launches[0].child.received.map((m) => m.method);
  assert.ok(methods.includes("Fetch.enable"));
  assert.ok(methods.includes("Target.setAutoAttach"));
});

test("concurrent starts share one launch", async (t) => {
  const { browser, fake } = make(t);
  const [a, b] = await Promise.all([browser.start(), browser.start()]);
  assert.equal(a, b);
  assert.equal(await browser.start(), a);
  assert.equal(fake.launches.length, 1);
});

test("start awaits asynchronous settings", async (t) => {
  const { browser, fake } = make(t, {
    process: { settings: async () => ({ ...settings, headless: false }) },
  });
  await browser.start();
  assert.ok(!fake.launches[0].args.includes("--headless=new"));
});

test("start without a browser app throws BROWSER_NO_APP", async (t) => {
  for (const value of [null, {}, Promise.resolve(null)]) {
    const { browser, fake } = make(t, { process: { settings: () => value } });
    await assert.rejects(browser.start(), { code: "BROWSER_NO_APP" });
    assert.equal(fake.launches.length, 0);
    assert.equal(browser.running(), false);
  }
});

test("a guard that fails to start stops the browser and throws BROWSER_START_FAILED", async (t) => {
  const { browser, fake, directory } = make(t, {
    fake: {
      answer: ({ method }) =>
        method === "Fetch.enable"
          ? { error: { code: -32000, message: "no" } }
          : undefined,
    },
  });
  const stopped = [];
  browser.on("stopped", (reason) => stopped.push(reason));
  await assert.rejects(browser.start(), { code: "BROWSER_START_FAILED" });
  const { child } = fake.launches[0];
  assert.notEqual(child.exitCode ?? child.signalCode, null);
  assert.equal(browser.running(), false);
  assert.equal(browser.pipe(), null);
  assert.equal(fs.existsSync(path.join(directory, "pid.json")), false);
  // It never counted as started.
  assert.deepEqual(stopped, []);
});

test("a spawn that fails throws BROWSER_START_FAILED", async (t) => {
  const { browser } = make(t, {
    process: {
      spawn: () => {
        throw Object.assign(Error("spawn ENOENT"), { code: "ENOENT" });
      },
    },
  });
  await assert.rejects(browser.start(), { code: "BROWSER_START_FAILED" });
});

test("stops after idleMs without touch and hold() prevents it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 1_000_000;
  const idleMs = 15 * 60_000;
  const { browser, fake } = make(t, { process: { now: () => clock, idleMs } });
  const stopped = [];
  browser.on("stopped", (reason) => stopped.push(reason));
  const advance = async (ms) => {
    clock += ms;
    t.mock.timers.tick(ms);
    for (let n = 0; n < 10; n++) await tick();
  };
  await browser.start();
  await advance(idleMs - 1000);
  browser.touch();
  await advance(idleMs - 1000);
  assert.equal(browser.running(), true);
  const release = browser.hold("viewer");
  await advance(idleMs * 3);
  assert.equal(browser.running(), true);
  release();
  release();
  await advance(idleMs - 1000);
  assert.equal(browser.running(), true);
  await advance(1000);
  assert.equal(browser.running(), false);
  assert.deepEqual(stopped, ["idle"]);
  const { child } = fake.launches[0];
  assert.ok(child.received.some((m) => m.method === "Browser.close"));
});

test("child exit emits stopped('exit') and the next start relaunches", async (t) => {
  const { browser, fake, directory } = make(t);
  const stopped = [];
  browser.on("stopped", (reason) => stopped.push(reason));
  const pipe = await browser.start();
  const call = pipe.send("Never.answered");
  // The fake answers everything: hold this one by exiting before the answer is read.
  fake.launches[0].child.exit("SIGSEGV");
  await assert.rejects(call, { code: "BROWSER_CLOSED" });
  await tick();
  assert.deepEqual(stopped, ["exit"]);
  assert.equal(browser.running(), false);
  assert.equal(browser.pipe(), null);
  assert.equal(fs.existsSync(path.join(directory, "pid.json")), false);
  const again = await browser.start();
  assert.notEqual(again, pipe);
  assert.equal(fake.launches.length, 2);
  assert.equal(fake.launches[1].args.join(" "), fake.launches[0].args.join(" "));
});

test("an exit reports its code or signal and the tail of its stderr", async (t) => {
  const { browser, fake } = make(t);
  const reports = [];
  browser.on("exited", (report) => reports.push(report));
  await browser.start();
  const { child } = fake.launches[0];
  child.stderr.write("x".repeat(5000));
  child.stderr.write("\nFATAL: No usable sandbox!\n");
  const reported = new Promise((resolve) => browser.once("exited", resolve));
  child.exit("SIGTRAP");
  const report = await reported;
  assert.equal(report.code, null);
  assert.equal(report.signal, "SIGTRAP");
  assert.equal(report.requested, false);
  // Bounded: only the last 4 KB are kept.
  assert.equal(report.stderr.length, 4096);
  assert.match(report.stderr, /FATAL: No usable sandbox!\n$/);
  assert.equal(browser.lastExit, report);

  await browser.start();
  const stopped = new Promise((resolve) => browser.once("exited", resolve));
  await browser.stop();
  assert.deepEqual(await stopped, {
    code: 0,
    signal: null,
    stderr: "",
    requested: true,
  });
  assert.equal(reports.length, 2);
});

test("stop closes over CDP, emits stopped('owner') and waits for the exit", async (t) => {
  const { browser, fake } = make(t);
  const events = [];
  browser.on("started", () => events.push("started"));
  browser.on("stopped", (reason) => events.push(reason));
  await browser.start();
  await browser.stop();
  const { child } = fake.launches[0];
  assert.equal(child.exitCode, 0);
  assert.ok(child.received.some((m) => m.method === "Browser.close"));
  assert.deepEqual(events, ["started", "owner"]);
  await browser.stop();
  assert.deepEqual(events, ["started", "owner"]);
});

test("stop signals a browser that ignores Browser.close", async (t) => {
  const { browser, fake } = make(t, { fake: { quitOnClose: false } });
  await browser.start();
  await browser.stop();
  const { child } = fake.launches[0];
  assert.equal(child.signalCode, "SIGTERM");
  assert.ok(
    fake.kills.some(([pid, signal]) => pid === child.pid && signal === "SIGTERM"),
  );
});

test("start ends an orphan from pid.json before launching", async (t) => {
  const directory = folder(t);
  const userData = path.join(directory, "user-data");
  fs.writeFileSync(
    path.join(directory, "pid.json"),
    JSON.stringify({ pid: 999, startedAt: 1 }),
  );
  const asked = [];
  const { browser, fake } = make(t, {
    directory,
    process: {
      commandOf: async (pid) => {
        asked.push(pid);
        return `${executablePath} --remote-debugging-pipe --user-data-dir=${userData} about:blank`;
      },
    },
  });
  fake.orphan(999);
  await browser.start();
  assert.deepEqual(asked, [999]);
  const ended = fake.kills.findIndex(
    ([pid, signal]) => pid === 999 && signal === "SIGTERM",
  );
  assert.ok(ended >= 0);
  assert.equal(fake.alive.has(999), false);
  const saved = JSON.parse(fs.readFileSync(path.join(directory, "pid.json"), "utf8"));
  assert.equal(saved.pid, fake.launches[0].child.pid);
});

test("start ends an orphan run through a wrapper's real binary", async (t) => {
  // Linux: /usr/bin/google-chrome execs /opt/google/chrome/chrome, which ps shows.
  const directory = folder(t);
  const userData = path.join(directory, "user-data");
  fs.writeFileSync(
    path.join(directory, "pid.json"),
    JSON.stringify({ pid: 997, startedAt: 1 }),
  );
  const { browser, fake } = make(t, {
    directory,
    process: {
      settings: () => ({ ...settings, executablePath: "/usr/bin/google-chrome" }),
      commandOf: async () =>
        `/opt/google/chrome/chrome --remote-debugging-pipe --user-data-dir=${userData}`,
    },
  });
  fake.orphan(997);
  await browser.start();
  assert.ok(fake.kills.some(([pid, signal]) => pid === 997 && signal === "SIGTERM"));
  assert.equal(fake.alive.has(997), false);
});

test("start leaves a stored pid alone that is another program or gone", async (t) => {
  for (const [alive, command] of [
    [true, () => "/usr/bin/vim notes.txt"],
    [true, () => `${executablePath} --remote-debugging-pipe --user-data-dir=/elsewhere`],
    // Another profile whose folder name only starts with this one's.
    [
      true,
      (userData) =>
        `${executablePath} --remote-debugging-pipe --user-data-dir=${userData}-other about:blank`,
    ],
    // This profile, but not a pipe browser AgentPier launched.
    [true, (userData) => `${executablePath} --user-data-dir=${userData} about:blank`],
    [false, () => ""],
  ]) {
    const directory = folder(t);
    const userData = path.join(directory, "user-data");
    fs.writeFileSync(
      path.join(directory, "pid.json"),
      JSON.stringify({ pid: 998, startedAt: 1 }),
    );
    const { browser, fake } = make(t, {
      directory,
      process: { commandOf: async () => command(userData) },
    });
    if (alive) fake.orphan(998);
    await browser.start();
    assert.ok(!fake.kills.some(([pid, signal]) => Math.abs(pid) === 998 && signal));
    assert.equal(fake.alive.has(998), alive);
    await browser.stop();
  }
});

test("a cold browser's late first answer still starts; later calls time out normally", async (t) => {
  let held = false;
  const { browser, fake } = make(t, {
    fake: {
      answer: (message, child) => {
        if (message.method === "Test.never") return NO_REPLY;
        if (held) return undefined;
        // The first call of the handshake is answered late, past the normal limit.
        held = true;
        setTimeout(() => {
          child.output.write(`${JSON.stringify({ id: message.id, result: {} })}\0`);
        }, 250);
        return NO_REPLY;
      },
    },
    process: { startMs: 2000, callMs: 100 },
  });
  const pipe = await browser.start();
  assert.equal(browser.running(), true);
  assert.equal(fake.launches.length, 1);
  assert.equal(pipe.timeoutMs, 100);
  await assert.rejects(pipe.send("Test.never"), { code: "BROWSER_CDP_TIMEOUT" });
});
