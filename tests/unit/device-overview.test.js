import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  HELPER_FILE,
  HELPER_REMOTE,
  helperCommand,
  OVERVIEW_WAITS,
} from "../../server/features/devices/overview-helper.js";
import { overview } from "../../server/features/devices/ui-overview.js";
import { helperOutput } from "../fixtures/fake-overview-helper.mjs";
import { actionsFixture, refused } from "../helpers/device-actions-fixture.js";
import { owner, session } from "../helpers/device-service-fixture.js";

// How the screen is read for the `ui` action (device-overview.js): AgentPier's own
// helper on the device first, `uiautomator dump` whenever that does not answer. On a
// device source in memory, whose device answers what a test tells it to.
const dump = fs.readFileSync(
  new URL("../fixtures/android/ui-dump-settings-search.xml", import.meta.url),
  "utf8",
);
const wanted = (({ targets: _targets, ...rest }) => rest)(overview(dump));
const commands = (f) => f.adb.map(({ args }) => args.join(" "));
const isHelper = (args) => args[0] === "exec-out" && /Overview 1 \d+ \d+$/.test(args[1]);
const isPush = (args) => args[0] === "push";
const helperArgs = (args) => args[1].split(" ").slice(-3);
// A device that behaves: the helper answers once it was pushed, uiautomator always.
function device(f, { helper } = {}) {
  const state = { pushed: false, logs: [] };
  f.actions.screen.log = (text) => state.logs.push(text);
  f.answers((args) => {
    if (isPush(args)) {
      state.pushed = true;
      return { stderr: "1 file pushed\n" };
    }
    if (isHelper(args)) {
      if (!state.pushed) return { stdout: Buffer.from("Aborted \n") };
      return { stdout: helper ? helper(args) : helperOutput(dump, helperArgs(args)) };
    }
    if (args[1] === "uiautomator") return { stdout: dump };
    return undefined;
  });
  return state;
}

test("the helper is pushed once per run and answers every overview", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  const state = device(f);
  const shown = await f.run("ui", { device: "Pixel" });
  assert.deepEqual(shown, wanted);
  // Pushed and made the shell user's alone; then the first overview of the run,
  // which waits for a screen at rest.
  assert.deepEqual(
    [commands(f)[0], commands(f)[1], commands(f)[3]],
    [
      `push ${HELPER_FILE} ${HELPER_REMOTE}`,
      `shell chmod 600 ${HELPER_REMOTE}`,
      `exec-out ${helperCommand(OVERVIEW_WAITS.idle)}`,
    ],
  );
  // Chrome's command line gets the switch that keeps a page's accessibility tree,
  // unless it is there.
  assert.match(
    commands(f)[2],
    /^shell f=\/data\/local\/tmp\/chrome-command-line; grep -qs -e --force-renderer-accessibility "\$f" \|\| /,
  );
  assert.match(
    commands(f)[2],
    /printf '%s\\n' "\$\{l:-chrome\} --force-renderer-accessibility=basic" > "\$f"; \}$/,
  );
  // The answer is read as bytes, within the bounds of the protocol.
  const { options } = f.adb[3];
  assert.equal(options.encoding, "buffer");
  assert.ok(options.maxBytes > 4 * 2 ** 20 && options.maxBytes < 5 * 2 ** 20);
  assert.equal(options.timeoutMs, 22000);
  assert.deepEqual(await f.run("tap", { device: "Pixel", element: 1 }), {
    tapped: { x: 48, y: 120 },
  });
  // The next overview only runs the helper.
  const before = f.adb.length;
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(commands(f).slice(before), [
    `exec-out ${helperCommand(OVERVIEW_WAITS.short)}`,
  ]);
  assert.deepEqual(f.actions.screen.counts, { helper: 2, uiautomator: 0 });
  assert.deepEqual(state.logs, []);
});

test("an overview waits for the screen as long as the caller says", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  device(f);
  const waits = async (input) => {
    const before = f.adb.length;
    await f.run("ui", { device: "Pixel", ...input });
    return helperArgs(f.adb.slice(before).find(({ args }) => isHelper(args)).args);
  };
  assert.deepEqual(await waits({ wait: "short" }), ["1", "150", "500"]);
  assert.equal(f.adb.at(-1).options.timeoutMs, 12500);
  assert.deepEqual(await waits({ wait: "none" }), ["1", "0", "0"]);
  assert.deepEqual(await waits({ wait: "idle" }), ["1", "1000", "10000"]);
  assert.equal(f.adb.at(-1).options.timeoutMs, 22000);
  // Without a word: the short moment, once the screen was read at rest.
  assert.deepEqual(await waits({}), ["1", "150", "500"]);
  // Another word is refused before anything is asked of the device.
  const before = f.adb.length;
  for (const wait of ["long", "", 5, "__proto__", "toString"])
    await assert.rejects(
      f.run("ui", { device: "Pixel", wait }),
      refused("DEVICE_INPUT_INVALID", 400),
    );
  assert.equal(f.adb.length, before);
});

test("a screen that did not come to rest is shown, and said to be unsettled", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  device(f, {
    helper: (args) => {
      const body = JSON.parse(
        helperOutput(dump, helperArgs(args)).toString().split("\n").slice(1).join("\n"),
      );
      const text = Buffer.from(
        JSON.stringify({ ...body, settled: false, waitedMs: 500 }),
      );
      return Buffer.concat([Buffer.from(`agentpier-overview 1 ${text.length}\n`), text]);
    },
  });
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), { ...wanted, settled: false });
});

test("a device that lost the file gets it again, once", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  const state = device(f);
  await f.run("ui", { device: "Pixel" });
  // Wiped behind AgentPier's back (the owner cleared /data/local/tmp).
  state.pushed = false;
  const before = f.adb.length;
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(
    commands(f)
      .slice(before)
      .map((line) => line.split(" ")[0]),
    ["exec-out", "push", "shell", "exec-out"],
  );
  assert.deepEqual(f.actions.screen.counts, { helper: 2, uiautomator: 0 });
});

test("a helper that does not start leaves the device to uiautomator for its run", async (t) => {
  const f = actionsFixture(t);
  const pixel = await f.owned("Pixel");
  const state = device(f, { helper: () => Buffer.from("Aborted \n") });
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  // Pushed, run, and not once more: it was pushed just now.
  assert.deepEqual(
    commands(f).map((line) => line.split(" ").slice(0, 2).join(" ")),
    [
      `push ${HELPER_FILE}`,
      "shell chmod",
      "shell f=/data/local/tmp/chrome-command-line;",
      "exec-out CLASSPATH=/data/local/tmp/agentpier-overview.dex",
      "exec-out uiautomator",
    ],
  );
  assert.equal(f.actions.screen.lastFallback, "not-started");
  // The next overviews do not try it again.
  const before = f.adb.length;
  await f.run("ui", { device: "Pixel" });
  await f.run("ui", { device: "Pixel", wait: "none" });
  assert.deepEqual(commands(f).slice(before), [
    "exec-out uiautomator dump /dev/tty",
    "exec-out uiautomator dump /dev/tty",
  ]);
  assert.deepEqual(f.actions.screen.counts, { helper: 0, uiautomator: 3 });
  // Said once, without anything of the screen.
  assert.equal(state.logs.length, 1);
  assert.match(state.logs[0], new RegExp(`device ${pixel.id} \\(not-started\\)`));
  // Another run of the device is another try.
  await f.run("stop", { device: "Pixel" });
  device(f);
  const again = f.adb.length;
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(
    commands(f)
      .slice(again)
      .map((line) => line.split(" ")[0]),
    ["push", "shell", "shell", "exec-out"],
  );
  assert.equal(f.actions.screen.counts.helper, 1);
});

test("a helper that declines or answers something else costs one overview its speed", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  let said = Buffer.from("agentpier-overview: no-window\n");
  const state = device(f, { helper: () => said });
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.equal(f.actions.screen.lastFallback, "declined");
  assert.match(state.logs[0], /\(declined: no-window\)/);
  // What a device says in place of a reason is not passed on beyond a short line.
  said = Buffer.from(`agentpier-overview: failed: ${"x".repeat(500)}\u0007\n`);
  await f.run("ui", { device: "Pixel" });
  assert.equal(state.logs.length, 1, "one line per reason and run");
  for (const [bytes, reason] of [
    [Buffer.from("agentpier-overview 1 5\n{}"), "protocol"],
    [Buffer.from("agentpier-overview 2 2\n{}"), "protocol"],
    [Buffer.from('agentpier-overview 1 2\n{}{"more":1}'), "protocol"],
  ]) {
    said = bytes;
    assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
    assert.equal(f.actions.screen.lastFallback, reason);
  }
  assert.equal(state.logs.length, 2);
  // The helper is asked again every time, and answers the next one.
  said = null;
  device(f).pushed = true;
  const before = f.adb.length;
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(commands(f).slice(before), [
    `exec-out ${helperCommand(OVERVIEW_WAITS.short)}`,
  ]);
});

test("a push that fails, and an adb that fails, fall back as well", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  const logs = [];
  f.actions.screen.log = (text) => logs.push(text);
  let mode = "push";
  f.answers((args) => {
    if (isPush(args))
      return mode === "push"
        ? { code: 1, stderr: "adb: error: failed to copy: No space left on device\n" }
        : {};
    if (isHelper(args)) throw Object.assign(Error("x"), { code: "DEVICE_ADB_TIMEOUT" });
    if (args[1] === "uiautomator") return { stdout: dump };
    return undefined;
  });
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.match(logs[0], /\(push: adb: error: failed to copy: No space left on device\)/);
  mode = "timeout";
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.equal(f.actions.screen.lastFallback, "DEVICE_ADB_TIMEOUT");
  assert.deepEqual(f.actions.screen.counts, { helper: 0, uiautomator: 2 });
});

test("without a screen on either path the overview is unavailable", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  f.actions.screen.log = () => {};
  f.answers((args) =>
    args[1] === "uiautomator"
      ? { stdout: "ERROR: null root node returned by UiTestAutomationBridge.\n" }
      : isHelper(args)
        ? { stdout: "agentpier-overview: no-window\n" }
        : undefined,
  );
  await assert.rejects(
    f.run("ui", { device: "Pixel" }),
    refused("DEVICE_SCREEN_UNAVAILABLE", 409, /null root node/),
  );
  // A dump that was cut is none.
  f.answers((args) =>
    args[1] === "uiautomator" ? { stdout: dump, truncated: true } : undefined,
  );
  await assert.rejects(
    f.run("ui", { device: "Pixel" }),
    refused("DEVICE_SCREEN_UNAVAILABLE", 409),
  );
  await assert.rejects(
    f.run("tap", { device: "Pixel", element: 1 }),
    refused("DEVICE_ELEMENT_STALE", 409),
  );
});

test("a read that was ended is not tried on the other path", async (t) => {
  const f = actionsFixture(t);
  const pixel = await f.owned("Pixel");
  f.actions.screen.log = () => {};
  // The owner takes the device while the helper runs.
  let release;
  f.answers((args, options) => {
    if (!isHelper(args)) return isPush(args) ? {} : undefined;
    return new Promise((resolve, reject) => {
      release = resolve;
      options.signal?.addEventListener("abort", () =>
        reject(Object.assign(Error("cancelled"), { code: "DEVICE_ADB_CANCELLED" })),
      );
    });
  });
  const reading = f.run("ui", { device: "Pixel" });
  await f.clock.settle();
  assert.ok(release, "the helper runs");
  f.service.hold(pixel.id, { caller: owner });
  await assert.rejects(reading, refused("DEVICE_HELD"));
  assert.equal(commands(f).filter((line) => line.includes("uiautomator")).length, 0);
  assert.deepEqual(f.actions.screen.counts, { helper: 0, uiautomator: 0 });
  assert.equal(f.actions.screen.lastFallback, null);
});

test("without a word an overview waits longer while a screen is still arriving", async (t) => {
  const f = actionsFixture(t);
  const pixel = await f.owned("Pixel");
  device(f);
  const waited = async (input = {}, extra) => {
    const before = f.adb.length;
    await f.run("ui", { device: "Pixel", ...input }, extra);
    return helperArgs(f.adb.slice(before).find(({ args }) => isHelper(args)).args)[1];
  };
  // The first overview of a run of the device, then the short moment.
  assert.deepEqual(
    [await waited(), await waited(), await waited()],
    ["1000", "150", "150"],
  );
  // After a URL or an app was opened: once.
  for (const [action, input] of [
    ["open_url", { url: "https://example.com/" }],
    ["app_launch", { package: "com.example.app", activity: ".Main" }],
  ]) {
    await f.run(action, { device: "Pixel", ...input });
    assert.deepEqual([await waited(), await waited()], ["1000", "150"], action);
  }
  // What the caller says holds, and only a read at rest ends the longer wait.
  await f.run("open_url", { device: "Pixel", url: "https://example.com/" });
  assert.equal(await waited({ wait: "none" }), "0");
  assert.equal(await waited({ wait: "short" }), "150");
  assert.equal(await waited(), "1000");
  await f.run("open_url", { device: "Pixel", url: "https://example.com/" });
  assert.equal(await waited({ wait: "idle" }), "1000");
  assert.equal(await waited(), "150");
  // It is the device's screen, whoever opened the page and whoever reads it.
  f.grant("s2", pixel.id);
  const other = { caller: session("s2") };
  await f.run("open_url", { device: "Pixel", url: "https://example.com/" }, other);
  assert.equal(await waited(), "1000");
  assert.equal(await waited({}, other), "150");
  // A new run of the device begins with a screen that arrives.
  await f.run("stop", { device: "Pixel" });
  device(f);
  assert.deepEqual([await waited(), await waited()], ["1000", "150"]);
  // A read that failed was no read at rest.
  await f.run("open_url", { device: "Pixel", url: "https://example.com/" });
  f.answers(() => ({ stdout: "" }));
  await assert.rejects(
    f.run("ui", { device: "Pixel" }),
    refused("DEVICE_SCREEN_UNAVAILABLE"),
  );
  device(f).pushed = true;
  assert.equal(await waited(), "1000");
});

test("an adb that fails for a moment costs one overview, not the device's run", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  const state = device(f);
  await f.run("ui", { device: "Pixel" });
  // The device is gone for two calls (adb fails), then once the helper is ended
  // without a word.
  const failing = [
    { code: 1, stdout: Buffer.alloc(0), stderr: "error: closed\n" },
    { code: 1, stdout: Buffer.alloc(0), stderr: "error: closed\n" },
    { code: 0, stdout: Buffer.alloc(0) },
  ];
  f.answers((args) => {
    if (isHelper(args))
      return failing.shift() ?? { stdout: helperOutput(dump, helperArgs(args)) };
    if (args[1] === "uiautomator") return { stdout: dump };
    return undefined;
  });
  f.actions.screen.log = (text) => state.logs.push(text);
  const before = f.adb.length;
  for (let round = 0; round < 3; round++)
    assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  // Each fell back once, without a second push or a second try.
  assert.deepEqual(
    commands(f)
      .slice(before)
      .map((line) => line.split(" ").slice(0, 2).join(" ")),
    Array(3)
      .fill([
        "exec-out CLASSPATH=/data/local/tmp/agentpier-overview.dex",
        "exec-out uiautomator",
      ])
      .flat(),
  );
  assert.deepEqual([...f.actions.screen.broken], []);
  assert.deepEqual(
    state.logs.map((line) => /\(([^)]*)\)/.exec(line)[1]),
    ["adb: error: closed", "no-answer"],
  );
  // The helper answers again as soon as adb does.
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(f.actions.screen.counts, { helper: 2, uiautomator: 3 });
  assert.equal(f.adb.at(-1).args[0], "exec-out");
  assert.ok(isHelper(f.adb.at(-1).args));
});

test("the file counts as pushed only when it is the shell user's alone", async (t) => {
  const f = actionsFixture(t);
  const pixel = await f.owned("Pixel");
  const logs = [];
  f.actions.screen.log = (text) => logs.push(text);
  let chmod = { code: 1, stderr: "chmod: Operation not permitted\n" };
  let chrome = { code: 1, stderr: "sh: can't create file\n" };
  f.answers((args) => {
    if (isPush(args)) return {};
    if (args[0] === "shell" && args[1].startsWith("chmod ")) return chmod;
    if (args[0] === "shell" && args[1].startsWith("f=")) return chrome;
    if (isHelper(args)) return { stdout: helperOutput(dump, helperArgs(args)) };
    if (args[1] === "uiautomator") return { stdout: dump };
    return undefined;
  });
  const words = (from) =>
    commands(f)
      .slice(from)
      .map(
        (line) =>
          line.split(" ")[0] + (line.includes("uiautomator") ? " uiautomator" : ""),
      );
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(words(0), ["push", "shell", "exec-out uiautomator"]);
  assert.match(logs[0], /\(push: chmod: Operation not permitted\)/);
  assert.equal(f.actions.screen.pushed.has(pixel.id), false);
  // Pushed again at the next overview; Chrome's switch may fail without holding
  // the helper up, and is tried again at the one after.
  chmod = {};
  let from = f.adb.length;
  assert.deepEqual(await f.run("ui", { device: "Pixel" }), wanted);
  assert.deepEqual(words(from), ["push", "shell", "shell", "exec-out"]);
  from = f.adb.length;
  await f.run("ui", { device: "Pixel" });
  assert.deepEqual(words(from), ["shell", "exec-out"]);
  chrome = {};
  from = f.adb.length;
  await f.run("ui", { device: "Pixel" });
  await f.run("ui", { device: "Pixel" });
  assert.deepEqual(words(from), ["shell", "exec-out", "exec-out"]);
  assert.deepEqual(f.actions.screen.counts, { helper: 4, uiautomator: 1 });
});

test("what was logged of a device is forgotten with its run, also when no push worked", async (t) => {
  const f = actionsFixture(t);
  await f.owned("Pixel");
  const logs = [];
  f.actions.screen.log = (text) => logs.push(text);
  f.answers((args) => {
    if (isPush(args)) return { code: 1, stderr: "adb: error: failed to copy\n" };
    if (args[1] === "uiautomator") return { stdout: dump };
    return undefined;
  });
  await f.run("ui", { device: "Pixel" });
  await f.run("ui", { device: "Pixel" });
  assert.equal(logs.length, 1);
  assert.equal(f.actions.screen.logged.size, 1);
  await f.run("stop", { device: "Pixel" });
  assert.equal(f.actions.screen.logged.size, 0);
  await f.run("ui", { device: "Pixel" });
  assert.equal(logs.length, 2);
});

test("a phone's Chrome command line is never written", async (t) => {
  const f = actionsFixture(t);
  const phone = f.ownedPhone("Phone");
  device(f);
  assert.deepEqual(await f.run("ui", { device: "Phone" }), wanted);
  await f.run("ui", { device: "Phone" });
  const sent = f.adb
    .filter(({ id }) => id === phone.id)
    .map(({ args }) => args.join(" "));
  assert.ok(sent.some((line) => line.startsWith("push ")));
  assert.deepEqual(
    sent.filter((line) => line.includes("chrome-command-line")),
    [],
  );
  // An emulator still gets it.
  await f.owned("Pixel");
  await f.run("ui", { device: "Pixel" });
  assert.ok(commands(f).some((line) => line.includes("chrome-command-line")));
});
