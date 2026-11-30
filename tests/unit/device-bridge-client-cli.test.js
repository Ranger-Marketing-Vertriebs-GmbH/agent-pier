import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../../server/features/device-bridges/client/main.js";
import { simulatorAppsAllowed } from "../../server/features/device-bridges/client/ios/ios.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { TEAM, fakeXcode } from "../helpers/fake-xcode.js";
import {
  bridgeHome,
  readConfig,
  writeConfig,
  writeState,
} from "../../server/features/device-bridges/client/bridge-home.js";

const TOKEN = "T".repeat(43);
const OLD = "O".repeat(43);

// A temp bridge home, a fake AgentPier behind `fetch` and the CLI's streams.
function cli(t, { answers = {}, tty = false, ask } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-client-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    AGENTPIER_DEVICE_BRIDGE_HOME: dir,
    HOME: dir,
    // Never this Mac's own simulators (client/ios/ios.js).
    AGENTPIER_DEVICE_BRIDGE_IOS: "off",
  };
  const home = bridgeHome(env);
  const requests = [];
  const fetch = async (url, init = {}) => {
    const target = new URL(url);
    requests.push({
      url: target.href,
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
      redirect: init.redirect,
    });
    const answer = answers[target.pathname] ?? { status: 404, body: {} };
    if (answer.throws) throw answer.throws;
    return new Response(answer.status === 204 ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: answer.headers,
    });
  };
  const autostartCalls = [];
  const autostart = {
    on: async () => autostartCalls.push("on"),
    off: async (options) => autostartCalls.push(["off", options]),
    restart: async () => autostartCalls.push("restart"),
    status: () => "off",
  };
  const runWith = async (argv, extra = {}) => {
    let out = "";
    let err = "";
    const code = await main(argv, {
      env,
      fetch,
      autostart,
      stdout: { write: (text) => (out += text) },
      stderr: { write: (text) => (err += text) },
      stdin: { isTTY: tty },
      ask: ask ?? (async () => "n"),
      hostname: () => "studio.local",
      bakedUrl: "__AGENTPIER_BRIDGE_URL__",
      // No adb here: phones are android.js's own tests'.
      startAndroid: async () => ({
        capabilities: () => ({
          android: { adb: null, problem: "ADB_TERMS_NOT_ACCEPTED" },
        }),
        open: () => {
          throw Object.assign(new Error("no"), { code: "DEVICE_BRIDGE_UNSUPPORTED" });
        },
        messages: {},
        welcomed: () => {},
        stop: async () => {},
        stopNow: () => {},
      }),
      ...extra,
    });
    return { code, out, err };
  };
  const run = (argv) => runWith(argv);
  return { run, runWith, home, requests, autostartCalls, env };
}
const claimed = (bridgeId = "b-0000000000a1") => ({
  "/bridge/claim": { status: 200, body: { token: TOKEN, bridgeId } },
});

test("pair claims the code, writes the config and names the computer", async (t) => {
  const c = cli(t, { answers: claimed() });
  const r = await c.run([
    "pair",
    "abcd-efgh",
    "--url",
    "https://ap.example",
    "--no-autostart",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    c.requests.map((q) => [q.method, q.url, q.redirect]),
    [["POST", "https://ap.example/bridge/claim", "error"]],
  );
  assert.deepEqual(c.requests[0].body, { code: "ABCDEFGH", name: "studio" });
  assert.deepEqual(readConfig(c.home), {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "studio",
    autoUpdate: true,
  });
  assert.match(r.out, /Paired as "studio" with https:\/\/ap\.example/);
  assert.match(r.out, /agentpier-device-bridge start/);
  assert.ok(
    !r.out.includes(TOKEN) && !r.err.includes(TOKEN),
    "the token is never printed",
  );
  assert.deepEqual(c.autostartCalls, []);
});

test("pair against a URL other than the one in the config asks for confirmation and refuses without --yes when stdin is not a TTY", async (t) => {
  const c = cli(t, { answers: claimed() });
  const paired = {
    url: "https://old.example",
    token: OLD,
    bridgeId: "b-0000000000b1",
    name: "Mac",
  };
  writeConfig(c.home, paired);
  const refused = await c.run(["pair", "ABCDEFGH", "--url", "https://new.example"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /paired with https:\/\/old\.example/);
  assert.match(refused.err, /--yes/);
  assert.deepEqual(c.requests, []);
  assert.deepEqual(readConfig(c.home), paired);

  // On a terminal it asks; "n" keeps the old pairing.
  const asked = [];
  const tty = cli(t, {
    answers: claimed(),
    tty: true,
    ask: async (question) => (asked.push(question), "n"),
  });
  writeConfig(tty.home, paired);
  const no = await tty.run(["pair", "ABCDEFGH", "--url", "https://new.example"]);
  assert.equal(no.code, 1);
  assert.match(asked[0], /Pair it with https:\/\/new\.example instead\?/);
  assert.deepEqual(tty.requests, []);

  // --yes pairs, sends no replaces to the other server and unpairs at the old one.
  const yes = cli(t, {
    answers: { ...claimed(), "/bridge/unpair": { status: 204 } },
  });
  writeConfig(yes.home, paired);
  const done = await yes.run([
    "pair",
    "ABCDEFGH",
    "--url",
    "https://new.example",
    "--yes",
    "--no-autostart",
  ]);
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(
    yes.requests.map((q) => q.url),
    ["https://new.example/bridge/claim", "https://old.example/bridge/unpair"],
  );
  assert.equal(yes.requests[0].body.replaces, undefined);
  assert.equal(yes.requests[1].headers.authorization, `Bearer ${OLD}`);
  assert.equal(readConfig(yes.home).url, "https://new.example");
});

test("pair sends replaces only when the stored URL equals the new one", async (t) => {
  const c = cli(t, { answers: claimed("b-0000000000b1") });
  writeConfig(c.home, {
    url: "https://ap.example",
    token: OLD,
    bridgeId: "b-0000000000b1",
    name: "Mac",
    autoUpdate: false,
  });
  const r = await c.run([
    "pair",
    "ABCDEFGH",
    "--url",
    "https://ap.example/",
    "--no-autostart",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(c.requests[0].body, { code: "ABCDEFGH", name: "Mac", replaces: OLD });
  // What the owner chose stays: the name and auto-update off.
  assert.deepEqual(readConfig(c.home), {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000b1",
    name: "Mac",
    autoUpdate: false,
  });
  // An unpaired config has no token to send.
  const later = cli(t, { answers: claimed() });
  writeConfig(later.home, { url: "https://ap.example", name: "Mac", unpaired: true });
  await later.run(["pair", "ABCDEFGH", "--url", "https://ap.example", "--no-autostart"]);
  assert.equal(later.requests[0].body.replaces, undefined);
});

test("pair refuses http on a non-loopback host without --accept-plain-http", async (t) => {
  const c = cli(t, { answers: claimed() });
  const refused = await c.run(["pair", "ABCDEFGH", "--url", "http://192.168.1.20:4380"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /--accept-plain-http/);
  assert.deepEqual(c.requests, []);
  const ok = await c.run([
    "pair",
    "ABCDEFGH",
    "--url",
    "http://192.168.1.20:4380",
    "--accept-plain-http",
    "--no-autostart",
  ]);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(readConfig(c.home).acceptPlainHttp, true);
  assert.match(ok.err, /unencrypted/);
  // Loopback needs no consent and stores none.
  const local = cli(t, { answers: claimed() });
  const r = await local.run([
    "pair",
    "ABCDEFGH",
    "--url",
    "http://127.0.0.1:4380",
    "--no-autostart",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readConfig(local.home).acceptPlainHttp, undefined);
});

test("pair explains refusals and an unreachable AgentPier", async (t) => {
  const cases = [
    [
      { status: 400, body: { error: "DEVICE_BRIDGE_CODE_INVALID" } },
      /code is wrong, expired or already used/,
    ],
    [{ status: 400, body: { error: "DEVICE_BRIDGE_NAME_INVALID" } }, /--name/],
    [
      {
        status: 429,
        body: { error: "DEVICE_BRIDGE_RATE_LIMITED" },
        headers: { "retry-after": "120" },
      },
      /Try again in 120 s/,
    ],
    [{ status: 403, body: { error: "DEVICE_BRIDGE_FORBIDDEN" } }, /refused this address/],
    [{ status: 503, body: { error: "DEVICE_BRIDGE_UNAVAILABLE" } }, /could not pair/],
    [
      {
        throws: Object.assign(new TypeError("fetch failed"), {
          cause: { code: "ECONNREFUSED" },
        }),
      },
      /Could not reach AgentPier at https:\/\/ap\.example \(ECONNREFUSED\)/,
    ],
  ];
  for (const [answer, message] of cases) {
    const c = cli(t, { answers: { "/bridge/claim": answer } });
    const r = await c.run([
      "pair",
      "ABCDEFGH",
      "--url",
      "https://ap.example",
      "--no-autostart",
    ]);
    assert.equal(r.code, 1);
    assert.match(r.err, message);
    assert.equal(readConfig(c.home), null);
  }
});

test("pair needs a code and an address", async (t) => {
  const c = cli(t);
  assert.equal((await c.run(["pair"])).code, 2);
  assert.equal((await c.run(["pair", "short", "--url", "https://ap.example"])).code, 2);
  const unbaked = await c.run(["pair", "ABCDEFGH"]);
  assert.equal(unbaked.code, 2);
  assert.match(unbaked.err, /--url/);
  assert.equal((await c.run(["pair", "ABCDEFGH", "--bogus"])).code, 2);
  assert.equal((await c.run(["frobnicate"])).code, 2);
  assert.equal((await c.run([])).code, 2);
  const help = await c.run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /pair <CODE>/);
});

test('start without a config prints "Not paired. Run: agentpier-device-bridge pair <code>" and exits 0', async (t) => {
  const c = cli(t);
  const r = await c.run(["start"]);
  assert.equal(r.code, 0);
  assert.match(r.out + r.err, /Not paired\. Run: agentpier-device-bridge pair <code>/);
  writeConfig(c.home, { url: "https://ap.example", name: "Mac", unpaired: true });
  const again = await c.run(["start"]);
  assert.equal(again.code, 0);
  assert.match(again.out + again.err, /Not paired/);
});

test("status --json prints { paired, url, name, online, autostart, autoupdate, update }", async (t) => {
  const c = cli(t);
  const none = await c.run(["status", "--json"]);
  assert.deepEqual(JSON.parse(none.out), {
    paired: false,
    url: null,
    name: null,
    online: false,
    autostart: "off",
    autoupdate: true,
    update: null,
    problem: null,
  });
  writeConfig(c.home, {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "Mac",
    autoUpdate: false,
  });
  writeState(c.home, { online: true, since: 1, bridgeId: "b-0000000000a1" });
  fs.writeFileSync(c.home.update, JSON.stringify({ state: "ok", hash: "a".repeat(64) }));
  const paired = await c.run(["status", "--json"]);
  assert.deepEqual(JSON.parse(paired.out), {
    paired: true,
    url: "https://ap.example",
    name: "Mac",
    online: true,
    autostart: "off",
    autoupdate: false,
    update: { state: "ok", hash: "a".repeat(64) },
    problem: null,
  });
  assert.ok(!paired.out.includes(TOKEN));
  const text = await c.run(["status"]);
  assert.equal(text.code, 0);
  assert.match(text.out, /Paired with https:\/\/ap\.example as "Mac"/);
  assert.match(text.out, /Connected: yes/);
  assert.doesNotMatch(text.out, /Problem:/);
  // A running bridge that macOS keeps off the local network says so.
  writeState(c.home, { online: false, problem: "LOCAL_NETWORK_BLOCKED" });
  const blocked = await c.run(["status", "--json"]);
  assert.equal(JSON.parse(blocked.out).problem, "LOCAL_NETWORK_BLOCKED");
  assert.equal(JSON.parse(blocked.out).online, false);
  const said = await c.run(["status"]);
  assert.match(
    said.out,
    /Problem: AgentPier is unreachable, probably blocked by macOS Local Network privacy\. Allow "node" in System Settings › Privacy & Security › Local Network\./,
  );
});

test("autoupdate on|off writes the config", async (t) => {
  const c = cli(t);
  assert.equal((await c.run(["autoupdate", "off"])).code, 1, "not paired");
  writeConfig(c.home, {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "Mac",
  });
  assert.equal((await c.run(["autoupdate", "off"])).code, 0);
  assert.equal(readConfig(c.home).autoUpdate, false);
  assert.equal((await c.run(["autoupdate", "on"])).code, 0);
  assert.equal(readConfig(c.home).autoUpdate, true);
  assert.equal((await c.run(["autoupdate", "maybe"])).code, 2);
});

test("unpair tells AgentPier, drops the token and turns autostart off", async (t) => {
  const c = cli(t, { answers: { "/bridge/unpair": { status: 204 } } });
  writeConfig(c.home, {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "Mac",
    autoUpdate: false,
  });
  const r = await c.run(["unpair"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    c.requests.map((q) => [q.method, q.url, q.headers.authorization]),
    [["POST", "https://ap.example/bridge/unpair", `Bearer ${TOKEN}`]],
  );
  assert.deepEqual(readConfig(c.home), {
    url: "https://ap.example",
    name: "Mac",
    autoUpdate: false,
    unpaired: true,
  });
  assert.deepEqual(c.autostartCalls, [["off", { stop: true }]]);
  assert.match(r.out, /Unpaired/);
  // Unreachable: still unpaired here, and the owner is told to remove it there.
  const away = cli(t, {
    answers: { "/bridge/unpair": { throws: new TypeError("fetch failed") } },
  });
  writeConfig(away.home, {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "Mac",
  });
  const offline = await away.run(["unpair"]);
  assert.equal(offline.code, 0);
  assert.equal(readConfig(away.home).unpaired, true);
  assert.match(offline.err, /Devices › Computers/);
  // Nothing to unpair.
  const none = cli(t);
  assert.equal((await none.run(["unpair"])).code, 0);
  assert.deepEqual(none.requests, []);
});

test("version names the build and the AgentPier it was served by", async (t) => {
  const c = cli(t);
  const r = await c.run(["version"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /development build/);
});

test("pair turns autostart on and waits until the bridge is online", async (t) => {
  const c = cli(t, { answers: claimed() });
  // The autostarted bridge comes online a moment later.
  const deps = (autostart) => ({ autostart, waitOnlineMs: 3000 });
  let on = 0;
  const r = await c.runWith(
    ["pair", "ABCDEFGH", "--url", "https://ap.example"],
    deps({
      status: () => "off",
      on: async () => {
        on++;
        setTimeout(
          () =>
            writeState(c.home, { online: true, since: 1, bridgeId: "b-0000000000a1" }),
          300,
        );
      },
    }),
  );
  assert.equal(r.code, 0, r.err);
  assert.equal(on, 1);
  assert.match(r.out, /Connected\. The bridge starts by itself when you log in\./);

  // Never online: the owner is told where to look, and it fails.
  const late = cli(t, { answers: claimed() });
  const never = await late.runWith(["pair", "ABCDEFGH", "--url", "https://ap.example"], {
    autostart: { status: () => "off", on: async () => {} },
    waitOnlineMs: 300,
  });
  assert.equal(never.code, 1);
  assert.match(never.err, /not connected yet/);
  assert.equal(readConfig(late.home).token, TOKEN, "the pairing itself stays");

  // Autostart that cannot be turned on says how to start by hand.
  const broken = cli(t, { answers: claimed() });
  const failed = await broken.runWith(
    ["pair", "ABCDEFGH", "--url", "https://ap.example"],
    {
      autostart: {
        status: () => "off",
        on: async () => {
          throw Object.assign(new Error("x"), { code: "AUTOSTART_NOT_INSTALLED" });
        },
      },
    },
  );
  assert.equal(failed.code, 1);
  assert.match(failed.err, /AUTOSTART_NOT_INSTALLED/);
  assert.match(failed.err, /agentpier-device-bridge start/);
});

test("autostart on|off and restart use autostart, and on needs a pairing", async (t) => {
  const c = cli(t);
  assert.equal((await c.run(["autostart", "on"])).code, 1);
  writeConfig(c.home, {
    url: "https://ap.example",
    token: TOKEN,
    bridgeId: "b-0000000000a1",
    name: "Mac",
  });
  assert.equal((await c.run(["autostart", "on"])).code, 0);
  assert.equal((await c.run(["autostart", "off"])).code, 0);
  // restart only restarts a bridge that autostart runs (status "off" here).
  assert.equal((await c.run(["autostart", "restart"])).code, 0);
  assert.deepEqual(c.autostartCalls, ["on", ["off", { stop: true }]]);
  assert.equal((await c.run(["autostart"])).code, 2);
});

test("pair in a separate home leaves autostart alone and says so", async (t) => {
  const c = cli(t, { answers: claimed() });
  const calls = [];
  // The real autostart with a recording `run`: a separate home must call nothing.
  const r = await c.runWith(["pair", "ABCDEFGH", "--url", "https://ap.example"], {
    autostart: undefined,
    run: async (command, args) => calls.push([command, args]),
  });
  assert.equal(r.code, 0, r.err);
  assert.match(
    r.out,
    /own home \(AGENTPIER_DEVICE_BRIDGE_HOME\), so it has no autostart/,
  );
  assert.match(r.out, /agentpier-device-bridge start/);
  const on = await c.runWith(["autostart", "on"], {
    autostart: undefined,
    run: async (command, args) => calls.push([command, args]),
  });
  assert.equal(on.code, 1);
  assert.match(on.err, /own home/);
  assert.deepEqual(calls, []);
});

const PAIRED = {
  url: "https://ap.example",
  token: TOKEN,
  bridgeId: "b-0000000000a1",
  name: "Mac",
};

test("start refuses while another live process of this home runs the bridge", async (t) => {
  const c = cli(t);
  writeConfig(c.home, PAIRED);
  // The parent of this test process stands in for a running bridge.
  fs.writeFileSync(c.home.state, JSON.stringify({ online: true, pid: process.ppid }));
  let linked = 0;
  const r = await c.runWith(["start"], {
    runLink: async () => (linked++, "stopped"),
    isBridgeProcess: (pid) => pid === process.ppid,
  });
  // Its own code: the launcher passes it on instead of retrying.
  assert.equal(r.code, 76);
  assert.match(r.err, new RegExp(`already runs \\(process ${process.ppid}\\)`));
  assert.equal(linked, 0);
  // A dead one, or none named, does not hold a start back.
  fs.writeFileSync(c.home.state, JSON.stringify({ online: false, pid: 2 ** 22 + 17 }));
  assert.equal((await c.runWith(["start"], { runLink: async () => "stopped" })).code, 0);
  fs.writeFileSync(c.home.state, JSON.stringify({ online: false }));
  assert.equal((await c.runWith(["start"], { runLink: async () => "stopped" })).code, 0);
});

test("start hashes its own file once, and says updated with 75", async (t) => {
  const c = cli(t);
  writeConfig(c.home, PAIRED);
  const self = path.join(path.dirname(c.home.config), "bundle.mjs");
  fs.writeFileSync(self, "one");
  const hashes = [];
  const r = await c.runWith(["start"], {
    self,
    bakedUrl: "https://ap.example",
    runLink: async ({ hello, config }) => {
      hashes.push(hello(config).hash);
      fs.writeFileSync(self, "two");
      hashes.push(hello(config).hash);
      return "updated";
    },
  });
  assert.equal(r.code, 75);
  assert.equal(hashes[0], createHash("sha256").update("one").digest("hex"));
  assert.equal(hashes[1], hashes[0]);
});

test("a failed restart of the autostarted bridge is said plainly", async (t) => {
  const c = cli(t);
  const r = await c.runWith(["autostart", "restart"], {
    autostart: {
      status: () => "on",
      restart: async () => {
        throw Object.assign(new Error("kickstart failed"), { code: 5 });
      },
    },
  });
  assert.equal(r.code, 1);
  assert.match(r.err, /Could not restart the autostarted bridge \(5\)/);
  assert.doesNotMatch(r.err, /at .*\.js/);
});

test("start is not held back by another program that got a dead bridge's pid", async (t) => {
  const c = cli(t);
  writeConfig(c.home, PAIRED);
  // After a power loss state.json still names the old pid, which another program
  // holds now.
  const stranger = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
  });
  t.after(() => stranger.kill("SIGKILL"));
  fs.writeFileSync(c.home.state, JSON.stringify({ online: true, pid: stranger.pid }));
  let linked = 0;
  const r = await c.runWith(["start"], {
    runLink: async () => (linked++, "stopped"),
    self: "/home/ann/.local/share/agentpier-device-bridge/agentpier-device-bridge.mjs",
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(linked, 1);
  assert.equal(stranger.exitCode, null);
});

test("start merges the phones' and the simulators' capabilities and routes channels by kind", async (t) => {
  const c = cli(t);
  writeConfig(c.home, PAIRED);
  const opened = [];
  const welcomed = [];
  const side = (name, capabilities, messages) => ({
    capabilities: () => capabilities,
    open: (channel) => opened.push([name, channel.kind]),
    messages,
    welcomed: (link) => welcomed.push([name, link.id]),
    stop: async () => {},
    stopNow: () => {},
  });
  let seen = null;
  const r = await c.runWith(["start"], {
    startAndroid: async (options) => {
      // The blob cache is the bridge's, shared with the simulators.
      assert.ok(options.cache && options.uploads);
      return side(
        "android",
        { android: { adb: null, problem: "ADB_DOWNLOADING" } },
        {
          "blob.has": () => ({ has: "android" }),
        },
      );
    },
    startIos: async (options) => {
      assert.ok(options.cache);
      return side(
        "ios",
        {
          "ios-simulator": { xcode: { version: "26.6", build: "17F113" }, problem: null },
        },
        { "ios.boot": () => ({}) },
      );
    },
    runLink: async ({ hello, config, handlers, onWelcome }) => {
      seen = { hello: hello(config), handlers };
      handlers.open({ kind: "ios" }, {});
      handlers.open({ kind: "exec" }, {});
      onWelcome({ id: "link-1", ended: new Promise(() => {}) });
      return "stopped";
    },
  });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(Object.keys(seen.hello.capabilities), ["android", "ios-simulator"]);
  assert.deepEqual(opened, [
    ["ios", "ios"],
    ["android", "exec"],
  ]);
  assert.ok(seen.handlers.messages["ios.boot"]);
  // blob.has answers from the shared cache, whatever side runs.
  assert.deepEqual(seen.handlers.messages["blob.has"]({ sha256: "a".repeat(64) }), {
    has: false,
  });
  assert.deepEqual(welcomed, [
    ["android", "link-1"],
    ["ios", "link-1"],
  ]);
});

test("simulator apps are on by default; ios apps on|off and pair --no-simulator-apps set them", async (t) => {
  const c = cli(t, { answers: claimed() });
  assert.equal((await c.run(["ios", "apps", "off"])).code, 1, "not paired");
  const pair = (...flags) =>
    c.run([
      "pair",
      "abcd-efgh",
      "--url",
      "https://ap.example",
      "--no-autostart",
      ...flags,
    ]);
  const paired = await pair();
  assert.equal(paired.code, 0, paired.err);
  // A config without the key allows them.
  assert.equal(readConfig(c.home).simulatorApps, undefined);
  assert.equal(simulatorAppsAllowed(readConfig(c.home)), true);
  assert.equal(simulatorAppsAllowed(null), true);
  const off = await c.run(["ios", "apps", "off"]);
  assert.equal(off.code, 0);
  assert.equal(readConfig(c.home).simulatorApps, false);
  assert.equal(simulatorAppsAllowed(readConfig(c.home)), false);
  assert.match(off.out, /no longer installs apps or copies files/);
  assert.match(off.out, /agentpier-device-bridge ios apps on/);
  // A pairing again with the same AgentPier keeps the "off".
  assert.equal((await pair()).code, 0);
  assert.equal(readConfig(c.home).simulatorApps, false);
  const on = await c.run(["ios", "apps", "on"]);
  assert.equal(on.code, 0);
  assert.equal(readConfig(c.home).simulatorApps, true);
  assert.match(on.out, /run as your user on this Mac/);
  assert.match(on.out, /agentpier-device-bridge ios apps off/);
  assert.equal((await c.run(["ios", "apps", "maybe"])).code, 2);
  assert.equal((await c.run(["ios", "nothing"])).code, 2);
  // --no-simulator-apps turns them off up front.
  assert.equal((await pair("--no-simulator-apps")).code, 0);
  assert.equal(readConfig(c.home).simulatorApps, false);
  // The former opt-in flag is gone.
  assert.equal((await pair("--allow-simulator-apps")).code, 2);
});

test("ios team ABCDE12345 writes iosTeam and the capability names it; only paid teams Xcode lists are taken", async (t) => {
  const fake = fakeXcode(t, {
    teams: [TEAM, { id: "FREE000001", name: "Personal", free: true }],
  });
  const c = cli(t, { answers: claimed() });
  Object.assign(c.env, fake.env);
  const team = (...args) => c.runWith(["ios", "team", ...args], { platform: "darwin" });
  assert.equal((await team(TEAM.id)).code, 1, "not paired");
  const pair = await c.run([
    "pair",
    "abcd-efgh",
    "--url",
    "https://ap.example",
    "--no-autostart",
  ]);
  assert.equal(pair.code, 0, pair.err);
  // Lower case is the same id.
  const set = await team(TEAM.id.toLowerCase());
  assert.equal(set.code, 0, set.err);
  assert.equal(readConfig(c.home).iosTeam, TEAM.id);
  assert.match(set.out, /team ABCDE12345 \(Test Person\)/);
  const { AGENTPIER_DEVICE_BRIDGE_IOS: _off, ...env } = c.env;
  const phones = await startIphones({ home: c.home, env, platform: "darwin" });
  assert.deepEqual(phones.capabilities()["ios-device"].team, TEAM);
  assert.equal(phones.capabilities()["ios-device"].problem, null);
  await phones.stop();
  // A free team, or one Xcode does not list, is refused and the config stays.
  const free = await team("FREE000001");
  assert.equal(free.code, 1);
  assert.match(free.err, /free team/);
  assert.match(free.err, /Paid teams Xcode lists: ABCDE12345 \(Test Person\)/);
  const unknown = await team("ZZZZZ99999");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /does not list team ZZZZZ99999/);
  assert.equal(readConfig(c.home).iosTeam, TEAM.id);
  // A pairing again with the same AgentPier keeps it.
  assert.equal(
    (await c.run(["pair", "abcd-efgh", "--url", "https://ap.example", "--no-autostart"]))
      .code,
    0,
  );
  assert.equal(readConfig(c.home).iosTeam, TEAM.id);
  const off = await team("off");
  assert.equal(off.code, 0);
  assert.equal(readConfig(c.home).iosTeam, undefined);
  assert.match(off.out, /ios team <TEAM_ID>/);
  assert.equal((await team("short")).code, 2);
  assert.equal((await team()).code, 2);
  // A fake Xcode named by a relative path is refused, as the running bridge does.
  const calls = fake.calls().length;
  c.env.AGENTPIER_DEVICE_BRIDGE_XCRUN = "bin/xcrun";
  const relative = await team(TEAM.id);
  assert.equal(relative.code, 1);
  assert.match(relative.err, /absolute path/);
  assert.equal(fake.calls().length, calls);
  c.env.AGENTPIER_DEVICE_BRIDGE_XCRUN = fake.env.AGENTPIER_DEVICE_BRIDGE_XCRUN;
  // Off a Mac there is nothing to sign for.
  const linux = await c.runWith(["ios", "team", TEAM.id], { platform: "linux" });
  assert.equal(linux.code, 1);
  assert.match(linux.err, /from a Mac/);
});
