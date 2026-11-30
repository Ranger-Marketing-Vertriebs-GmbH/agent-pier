import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocket as WsClient } from "ws";
import { applicationFixture } from "../helpers/application.js";
import { manualTimers } from "../helpers/manual-timers.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { main } from "../../server/features/device-bridges/client/main.js";
import {
  markUnpaired,
  runLink,
} from "../../server/features/device-bridges/client/bridge-link.js";
import {
  bridgeHome,
  readConfig,
  readState,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";

// The client's link against a whole application (or, for timing, a fake socket),
// with the client's backoff and heartbeat on manual timers and its home in a temp
// folder. Nothing here touches launchd, systemd or the real ~/.config.

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-link-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { AGENTPIER_DEVICE_BRIDGE_HOME: dir, HOME: dir };
  return { env, home: bridgeHome(env) };
}

// Pairs a temp home with the application through the real `pair` command.
async function pairedHome(t, f, place = tempHome(t)) {
  const made = await f.request("/api/devices/bridges/pairing", { method: "POST" });
  const { code } = await made.json();
  let err = "";
  const exit = await main(["pair", code, "--url", f.url, "--no-autostart"], {
    env: place.env,
    stdout: { write: () => {} },
    stderr: { write: (text) => (err += text) },
  });
  assert.equal(exit, 0, err);
  return { ...place, config: readConfig(place.home) };
}

// A run of the link with its dials counted, its log kept and autostart recorded.
function start(
  home,
  config,
  { WebSocketImpl = WebSocket, fetch, signal, random = () => 0, platform } = {},
) {
  const clock = manualTimers();
  const dials = [];
  const logs = [];
  const autostart = [];
  class Counted extends WebSocketImpl {
    constructor(...args) {
      super(...args);
      dials.push(clock.now());
    }
  }
  const done = runLink({
    home,
    config,
    autostart: { off: async (options) => autostart.push(["off", options]) },
    hello: () => ({ os: "darwin", arch: "arm64" }),
    WebSocketImpl: Counted,
    ...(fetch ? { fetch } : {}),
    timers: clock.timers,
    now: clock.now,
    log: (line) => logs.push(line),
    signal,
    random,
    ...(platform && { platform }),
  });
  return { done, clock, dials, logs, autostart };
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Waits until the link sleeps on a backoff it had not slept on at the last call (it
// logs each one), then moves time `ms` on.
async function afterBackoff(run, ms) {
  const waits = () => run.logs.filter((line) => /trying again in/.test(line)).length;
  await until(() => waits() > (run.waited ?? 0), 5000);
  run.waited = waits();
  await run.clock.advance(ms);
}

test("after unpair in AgentPier the client exits 0, marks the config unpaired and turns autostart off, and does not dial again", async (t) => {
  const f = await applicationFixture(t);
  const { home, config } = await pairedHome(t, f);
  const hub = f.application.deviceBridges.hub;
  const run = start(home, config);
  await until(() => hub.online(config.bridgeId), 5000);
  await until(() => readState(home).online, 2000);
  assert.equal(readState(home).bridgeId, config.bridgeId);
  // The hello reached AgentPier.
  assert.equal(hub.connection(config.bridgeId).hello.os, "darwin");

  const removed = await f.request(`/api/devices/bridges/${config.bridgeId}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 204);
  assert.equal(await run.done, "unpaired");
  assert.deepEqual(readConfig(home), {
    url: config.url,
    name: config.name,
    autoUpdate: true,
    unpaired: true,
  });
  assert.deepEqual(run.autostart, [["off", { stop: false }]]);
  assert.equal(readState(home).online, false);
  await run.clock.advance(120_000);
  assert.equal(run.dials.length, 1);
  assert.ok(run.logs.some((line) => /unpaired this computer/.test(line)));
  // A later start does nothing: the config is unpaired.
  assert.equal(await start(home, config).done, "unpaired");
});

test("a 401 at the handshake (unpaired while offline) is treated the same", async (t) => {
  const f = await applicationFixture(t);
  const { home, config } = await pairedHome(t, f);
  await f.request(`/api/devices/bridges/${config.bridgeId}`, { method: "DELETE" });
  const run = start(home, config);
  assert.equal(await run.done, "unpaired");
  assert.equal(readConfig(home).unpaired, true);
  assert.equal(readConfig(home).token, undefined);
  assert.deepEqual(run.autostart, [["off", { stop: false }]]);
  await run.clock.advance(120_000);
  assert.equal(run.dials.length, 1);
});

// A socket that never connects, or connects and is welcomed, or connects, is welcomed
// and then never answers again.
function fakeSockets() {
  const sent = [];
  class FakeSocket {
    static mode = "fail";
    constructor(url, options) {
      this.url = url;
      this.headers = options.headers;
      this.readyState = 0;
      this.bufferedAmount = 0;
      const mode = FakeSocket.mode;
      setImmediate(() => {
        if (mode === "fail") return this.#closed(1006);
        this.readyState = 1;
        this.onopen?.();
      });
      this.mode = mode;
    }
    send(text) {
      sent.push(JSON.parse(text));
      const message = sent.at(-1);
      if (message.t !== "hello" || this.mode === "mute") return;
      setImmediate(() => {
        this.onmessage?.({
          data: JSON.stringify({ t: "welcome", bridgeId: "b-0000000000c1", protocol: 1 }),
        });
        if (this.mode === "welcome") setImmediate(() => this.#closed(1006));
        if (this.mode === "replaced") setImmediate(() => this.#closed(4001));
      });
    }
    close(code) {
      if (this.readyState === 3) return;
      setImmediate(() => this.#closed(code ?? 1005));
    }
    #closed(code) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }
  return { FakeSocket, sent };
}
const unreachable = async () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
};

test("the backoff is 2, 4, 8, 16, 30, 30 s and resets after welcome", async (t) => {
  const { home } = tempHome(t);
  const config = {
    url: "https://ap.example",
    token: "T".repeat(43),
    bridgeId: "b-0000000000c1",
    name: "Mac",
  };
  const { FakeSocket } = fakeSockets();
  const stop = new AbortController();
  const run = start(home, config, {
    WebSocketImpl: FakeSocket,
    fetch: unreachable,
    signal: stop.signal,
  });
  await until(() => run.dials.length === 1);
  for (const gap of [2000, 4000, 8000, 16000, 30000, 30000]) {
    const before = run.dials.length;
    await afterBackoff(run, gap - 1);
    assert.equal(run.dials.length, before, `no dial before ${gap} ms`);
    await run.clock.advance(1);
    await until(() => run.dials.length === before + 1);
  }
  assert.deepEqual(run.dials, [0, 2000, 6000, 14000, 30000, 60000, 90000]);
  // The next one is welcomed and then lost: the wait is 2 s again.
  FakeSocket.mode = "welcome";
  await afterBackoff(run, 30000);
  await until(() => run.dials.length === 8);
  FakeSocket.mode = "fail";
  await afterBackoff(run, 1999);
  assert.equal(run.dials.length, 8);
  await run.clock.advance(1);
  await until(() => run.dials.length === 9);
  assert.equal(run.dials.at(-1) - run.dials.at(-2), 2000);
  // The socket names wss:// for https and carries the token.
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("a link that stops answering ends after the heartbeat timeout and dials again", async (t) => {
  const { home } = tempHome(t);
  const config = {
    url: "http://127.0.0.1:9",
    token: "T".repeat(43),
    bridgeId: "b-0000000000c1",
    name: "Mac",
  };
  const { FakeSocket, sent } = fakeSockets();
  FakeSocket.mode = "silent";
  const stop = new AbortController();
  const run = start(home, config, { WebSocketImpl: FakeSocket, signal: stop.signal });
  await until(() => readState(home).online);
  assert.equal(sent[0].t, "hello");
  assert.equal(sent[0].protocol, 1);
  await run.clock.advance(30_000);
  assert.equal(sent.at(-1).t, "ping");
  await run.clock.advance(9_999);
  assert.equal(run.dials.length, 1);
  await run.clock.advance(1);
  await until(() => !readState(home).online);
  await afterBackoff(run, 2000);
  await until(() => run.dials.length === 2);
  assert.ok(run.logs.some((line) => /stopped answering/.test(line)));
  stop.abort();
  assert.equal(await run.done, "stopped");
  assert.equal(readState(home).online, false);
});

test("the dialled address follows the paired URL: wss for https, ws for http", async (t) => {
  const { home } = tempHome(t);
  for (const [url, expected] of [
    ["https://ap.example", "wss://ap.example/bridge/connect"],
    ["http://192.168.1.20:4380", "ws://192.168.1.20:4380/bridge/connect"],
  ]) {
    const urls = [];
    const { FakeSocket } = fakeSockets();
    class Seen extends FakeSocket {
      constructor(target, options) {
        super(target, options);
        urls.push([target, options.headers.authorization]);
      }
    }
    const stop = new AbortController();
    const run = start(
      home,
      { url, token: "T".repeat(43), bridgeId: "b-0000000000c1", name: "Mac" },
      { WebSocketImpl: Seen, fetch: unreachable, signal: stop.signal },
    );
    await until(() => urls.length === 1);
    stop.abort();
    await run.done;
    assert.deepEqual(urls, [[expected, `Bearer ${"T".repeat(43)}`]]);
  }
});

test("a server restart (1001) reconnects without changing the bridge id", async (t) => {
  const f = await applicationFixture(t, { listenPort: await freePort() });
  const { home, config } = await pairedHome(t, f);
  const stop = new AbortController();
  const run = start(home, config, { signal: stop.signal });
  t.after(() => stop.abort());
  await until(() => f.application.deviceBridges.hub.online(config.bridgeId), 5000);
  await f.restart();
  await until(() => run.logs.some((line) => /Disconnected \(1001\)/.test(line)), 5000);
  await afterBackoff(run, 2000);
  await until(() => f.application.deviceBridges.hub.online(config.bridgeId), 5000);
  // The hub counts the link online before the bridge has handled its welcome and
  // written its state; wait for that write instead of racing it.
  await until(() => readState(home)?.bridgeId === config.bridgeId, 5000);
  assert.equal(readState(home).bridgeId, config.bridgeId);
  assert.equal(run.dials.length, 2);
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("close 4001 (replaced) does not reconnect at once", async (t) => {
  const f = await applicationFixture(t);
  const { home, config } = await pairedHome(t, f);
  const hub = f.application.deviceBridges.hub;
  const stop = new AbortController();
  const run = start(home, config, { signal: stop.signal });
  t.after(() => stop.abort());
  await until(() => hub.online(config.bridgeId), 5000);
  // A second copy with the same token replaces it.
  const other = new WsClient(`${f.url.replace("http", "ws")}/bridge/connect`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  t.after(() => other.terminate());
  const otherClosed = new Promise((resolve) => other.on("close", resolve));
  await new Promise((resolve) => other.once("open", resolve));
  other.send(JSON.stringify({ t: "hello", protocol: 1 }));
  await until(() => run.logs.some((line) => /Disconnected \(4001\)/.test(line)), 5000);
  await afterBackoff(run, 1999);
  assert.equal(run.dials.length, 1, "no dial before the backoff");
  await run.clock.advance(1);
  await until(() => run.dials.length === 2);
  assert.equal(await otherClosed, 4001);
  await until(() => readState(home).online, 5000);
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("pairing again while the bridge runs switches it to the new token, not to unpaired", async (t) => {
  const f = await applicationFixture(t);
  const place = tempHome(t);
  const { home, config } = await pairedHome(t, f, place);
  const hub = f.application.deviceBridges.hub;
  const stop = new AbortController();
  const run = start(home, config, { signal: stop.signal });
  t.after(() => stop.abort());
  await until(() => hub.online(config.bridgeId), 5000);
  const again = await pairedHome(t, f, place);
  assert.equal(again.config.bridgeId, config.bridgeId, "replaces keeps the id");
  assert.notEqual(again.config.token, config.token);
  await until(() => run.logs.some((line) => /Disconnected \(4001\)/.test(line)), 5000);
  await afterBackoff(run, 2000);
  await until(() => hub.online(config.bridgeId), 5000);
  assert.equal(readConfig(home).token, again.config.token);
  assert.deepEqual(run.autostart, []);
  stop.abort();
  assert.equal(await run.done, "stopped");
});

const fakeConfig = {
  url: "https://ap.example",
  token: "T".repeat(43),
  bridgeId: "b-0000000000c1",
  name: "Mac",
};

test("a 401 that is not AgentPier's is a network failure, not an unpairing", async (t) => {
  const { home } = tempHome(t);
  writeConfig(home, fakeConfig);
  const { FakeSocket } = fakeSockets();
  const stop = new AbortController();
  const checks = [];
  // Say a router with a login now answers at the paired LAN address.
  const router = async (url) => {
    checks.push(String(url));
    return new Response("<html>login</html>", { status: 401 });
  };
  const run = start(home, fakeConfig, {
    WebSocketImpl: FakeSocket,
    fetch: router,
    signal: stop.signal,
  });
  await afterBackoff(run, 2000);
  await until(() => run.dials.length === 2);
  assert.equal(checks.length >= 1, true);
  assert.equal(readConfig(home).token, fakeConfig.token);
  assert.deepEqual(run.autostart, []);
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("a link replaced by another copy (4001) keeps backing off", async (t) => {
  const { home } = tempHome(t);
  const { FakeSocket } = fakeSockets();
  FakeSocket.mode = "replaced";
  const stop = new AbortController();
  const run = start(home, fakeConfig, { WebSocketImpl: FakeSocket, signal: stop.signal });
  await until(() => run.dials.length === 1);
  for (const gap of [2000, 4000, 8000]) {
    const before = run.dials.length;
    await afterBackoff(run, gap - 1);
    assert.equal(run.dials.length, before, `still waiting before ${gap} ms`);
    await run.clock.advance(1);
    await until(() => run.dials.length === before + 1);
  }
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("reconnect waits carry up to 20 % jitter", async (t) => {
  const { home } = tempHome(t);
  const { FakeSocket } = fakeSockets();
  const stop = new AbortController();
  const run = start(home, fakeConfig, {
    WebSocketImpl: FakeSocket,
    fetch: unreachable,
    signal: stop.signal,
    random: () => 0.999,
  });
  await until(() => run.dials.length === 1);
  await afterBackoff(run, 2398);
  assert.equal(run.dials.length, 1);
  await run.clock.advance(1);
  await until(() => run.dials.length === 2);
  assert.ok(run.logs.some((line) => /trying again in 2\.4 s/.test(line)));
  stop.abort();
  await run.done;
});

test("an open socket that never gets its welcome ends after the heartbeat", async (t) => {
  const { home } = tempHome(t);
  const { FakeSocket, sent } = fakeSockets();
  FakeSocket.mode = "mute";
  const stop = new AbortController();
  const run = start(home, fakeConfig, { WebSocketImpl: FakeSocket, signal: stop.signal });
  await until(() => sent.some((message) => message.t === "hello"));
  await run.clock.advance(30_000);
  assert.equal(sent.at(-1).t, "ping");
  await run.clock.advance(10_000);
  await afterBackoff(run, 2000);
  await until(() => run.dials.length === 2);
  assert.equal(readState(home).online, false);
  stop.abort();
  assert.equal(await run.done, "stopped");
});

test("an unpairing drops only the token that was refused", async (t) => {
  const { home } = tempHome(t);
  const offs = [];
  const autostart = { off: async (options) => offs.push(options) };
  // Paired again with a new token meanwhile: nothing changes.
  writeConfig(home, { ...fakeConfig, token: "N".repeat(43) });
  await markUnpaired(home, autostart, () => {}, fakeConfig.token);
  assert.equal(readConfig(home).token, "N".repeat(43));
  assert.deepEqual(offs, []);
  // The refused token itself: dropped, autostart off.
  writeConfig(home, fakeConfig);
  await markUnpaired(home, autostart, () => {}, fakeConfig.token);
  assert.deepEqual(readConfig(home), {
    url: fakeConfig.url,
    name: "Mac",
    unpaired: true,
  });
  assert.deepEqual(offs, [{ stop: false }]);
});

test("a stopped link leaves no process named in the state", async (t) => {
  const { home } = tempHome(t);
  const { FakeSocket } = fakeSockets();
  FakeSocket.mode = "silent";
  const stop = new AbortController();
  const run = start(home, fakeConfig, { WebSocketImpl: FakeSocket, signal: stop.signal });
  await until(() => readState(home).online);
  assert.equal(readState(home).pid, process.pid);
  stop.abort();
  await run.done;
  assert.deepEqual(JSON.parse(fs.readFileSync(home.state, "utf8")), { online: false });
});

test("macOS's Local Network block is named once in the log and in the state, until a welcome", async (t) => {
  let reachable = false;
  const hostUnreachable = async () => {
    // A known token at AgentPier answers 426 without an upgrade.
    if (reachable) return new Response("{}", { status: 426 });
    throw Object.assign(new TypeError("fetch failed"), {
      cause: { code: "EHOSTUNREACH" },
    });
  };
  const config = {
    url: "http://192.168.1.20:4380",
    token: "T".repeat(43),
    bridgeId: "b-0000000000c1",
    name: "Mac",
  };
  const hint =
    /Cannot reach http:\/\/192\.168\.1\.20:4380 \(EHOSTUNREACH\): probably blocked by macOS Local Network privacy\. Allow "node" in System Settings › Privacy & Security › Local Network/;
  const { home } = tempHome(t);
  const { FakeSocket } = fakeSockets();
  const stop = new AbortController();
  const run = start(home, config, {
    WebSocketImpl: FakeSocket,
    fetch: hostUnreachable,
    signal: stop.signal,
    platform: "darwin",
  });
  for (const gap of [2000, 4000]) {
    const before = run.dials.length;
    await afterBackoff(run, gap);
    await until(() => run.dials.length === before + 1);
  }
  await afterBackoff(run, 0);
  assert.equal(run.logs.filter((line) => hint.test(line)).length, 1, run.logs.join("\n"));
  assert.deepEqual(readState(home), { online: false, problem: "LOCAL_NETWORK_BLOCKED" });
  // It never gives up: dial after dial, the hint is not repeated.
  for (const gap of [8000, 16000, 30000, 30000]) {
    const before = run.dials.length;
    await run.clock.advance(gap);
    await until(() => run.dials.length === before + 1);
    await afterBackoff(run, 0);
  }
  assert.equal(run.logs.filter((line) => hint.test(line)).length, 1);
  assert.equal(readState(home).problem, "LOCAL_NETWORK_BLOCKED");
  // Allowed in System Settings: AgentPier answers again, and the problem goes at
  // once, before any welcome.
  reachable = true;
  await run.clock.advance(30000);
  await until(() => readState(home).problem === undefined);
  assert.deepEqual(readState(home), { online: false });
  // The next dial is welcomed (and, with this fake socket, lost again at once).
  FakeSocket.mode = "welcome";
  await afterBackoff(run, 0);
  await run.clock.advance(30000);
  await until(() => run.logs.some((line) => /^Connected to /.test(line)));
  assert.equal(readState(home).problem, undefined);
  stop.abort();
  assert.equal(await run.done, "stopped");

  // Neither on Linux nor for an address outside the local network.
  reachable = false;
  for (const [platform, url] of [
    ["linux", config.url],
    ["darwin", "https://ap.example"],
  ]) {
    const other = tempHome(t);
    const halt = new AbortController();
    const elsewhere = start(
      other.home,
      { ...config, url },
      {
        WebSocketImpl: fakeSockets().FakeSocket,
        fetch: hostUnreachable,
        signal: halt.signal,
        platform,
      },
    );
    await afterBackoff(elsewhere, 0);
    assert.ok(!elsewhere.logs.some((line) => /Local Network/.test(line)), platform);
    assert.deepEqual(readState(other.home), { online: false });
    halt.abort();
    await elsewhere.done;
  }
});

test("a local network name counts by the address the failed connection was to", async (t) => {
  const { home } = tempHome(t);
  const stop = new AbortController();
  const run = start(
    home,
    {
      url: "http://agentpier.lan:4380",
      token: "T".repeat(43),
      bridgeId: "b-0000000000c1",
      name: "Mac",
    },
    {
      WebSocketImpl: fakeSockets().FakeSocket,
      fetch: async () => {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: { code: "EHOSTUNREACH", address: "192.168.178.20", port: 4380 },
        });
      },
      signal: stop.signal,
      platform: "darwin",
    },
  );
  await afterBackoff(run, 0);
  assert.equal(readState(home).problem, "LOCAL_NETWORK_BLOCKED");
  assert.ok(
    run.logs.some((line) => /probably blocked by macOS Local Network privacy/.test(line)),
  );
  stop.abort();
  await run.done;
});
