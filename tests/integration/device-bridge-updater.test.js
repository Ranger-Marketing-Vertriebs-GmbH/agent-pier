import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  MAX_BUNDLE_BYTES,
  applyUpdate,
  passProbation,
  probationMs,
  updateHandlers,
} from "../../server/features/device-bridges/client/bridge-updater.js";
import {
  isBridgeProcess,
  serveUpdateRequests,
  updateCommand,
} from "../../server/features/device-bridges/client/update-command.js";
import {
  bridgeHome,
  readJson,
  writeConfig,
  writeJson,
} from "../../server/features/device-bridges/client/bridge-home.js";

// The client's fetch, check and swap (bridge-updater.js) against a local HTTP server
// on a private port, with the bridge's home and install folder in a temp folder.
const sha = (text) => createHash("sha256").update(text).digest("hex");
const ROUTE = "/bridge/agentpier-device-bridge.mjs";
const OLD = 'console.log("A");\n';
const NEW = 'console.log("B");\n';

async function fixture(t, serve) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-updater-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { AGENTPIER_DEVICE_BRIDGE_HOME: dir, HOME: dir };
  const home = bridgeHome(env);
  fs.mkdirSync(home.install, { recursive: true });
  const self = path.join(home.install, "agentpier-device-bridge.mjs");
  fs.writeFileSync(self, OLD);
  fs.chmodSync(self, 0o644);
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    serve(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const config = { url, token: "t".repeat(43), bridgeId: "b-000000000001", name: "x" };
  writeConfig(home, config);
  const apply = (options = {}) =>
    applyUpdate({
      home,
      config,
      hash: sha(NEW),
      route: ROUTE,
      self,
      running: sha(OLD),
      // A fixed running Node, so an offered version never matches the test runner's.
      nodeVersion: "26.12.1",
      ...options,
    });
  // Nothing of an update was left behind: the file, update.json and no .new.
  const untouched = (update = null) => {
    assert.equal(fs.readFileSync(self, "utf8"), OLD);
    assert.equal(fs.existsSync(`${self}.new`), false);
    assert.deepEqual(readJson(home.update), update);
  };
  return { dir, home, self, url, config, requests, apply, untouched };
}

const body = (text) => (_req, res) => res.writeHead(200).end(text);

test("an update is fetched with the token, checked and swapped in on probation", async (t) => {
  const f = await fixture(t, body(NEW));
  assert.equal(await f.apply(), "applied");
  assert.deepEqual(f.requests, [
    { url: ROUTE, authorization: `Bearer ${f.config.token}` },
  ]);
  assert.equal(fs.readFileSync(f.self, "utf8"), NEW);
  assert.equal(fs.readFileSync(`${f.self}.old`, "utf8"), OLD);
  assert.equal(fs.existsSync(`${f.self}.new`), false);
  assert.equal(fs.statSync(f.self).mode & 0o777, 0o644);
  const { since, ...probation } = readJson(f.home.update);
  assert.deepEqual(probation, { state: "probation", hash: sha(NEW), previous: sha(OLD) });
  assert.ok(Math.abs(since - Date.now()) < 60_000, "the probation notes when it began");
  // A minute connected later the version is kept.
  assert.equal(passProbation(f.home, sha(OLD)), false);
  assert.equal(passProbation(f.home, sha(NEW)), true);
  assert.deepEqual(readJson(f.home.update), { state: "ok", hash: sha(NEW) });
});

test("a hash mismatch is refused and the bridge stays on its version", async (t) => {
  const f = await fixture(t, body('console.log("C");\n'));
  await assert.rejects(f.apply(), { code: "DEVICE_BRIDGE_UPDATE_HASH_MISMATCH" });
  f.untouched();
});

test("a redirect, even to the same host, is refused and nothing is swapped", async (t) => {
  const f = await fixture(t, (_req, res) =>
    res.writeHead(302, { location: "http://example.invalid/evil.mjs" }).end(),
  );
  await assert.rejects(f.apply(), {
    code: "DEVICE_BRIDGE_UPDATE_DOWNLOAD",
    detail: "HTTP 302",
  });
  assert.equal(f.requests.length, 1);
  f.untouched();
});

test("a body over 4 MiB is refused, with or without a length", async (t) => {
  const big = Buffer.alloc(MAX_BUNDLE_BYTES + 1, 0x20);
  for (const chunked of [false, true]) {
    const f = await fixture(t, (_req, res) => {
      if (chunked) {
        res.writeHead(200);
        res.write(big.subarray(0, MAX_BUNDLE_BYTES));
        res.end(big.subarray(MAX_BUNDLE_BYTES));
      } else res.writeHead(200, { "content-length": big.length }).end(big);
    });
    await assert.rejects(f.apply({ hash: sha(big) }), {
      code: "DEVICE_BRIDGE_UPDATE_TOO_LARGE",
    });
    f.untouched();
  }
});

test("a file that is not valid JavaScript is refused by node --check", async (t) => {
  const broken = "export const = ;\n";
  const f = await fixture(t, body(broken));
  await assert.rejects(f.apply({ hash: sha(broken) }), {
    code: "DEVICE_BRIDGE_UPDATE_INVALID",
  });
  f.untouched();
});

test("only the paired origin is fetched from", async (t) => {
  const f = await fixture(t, body(NEW));
  for (const route of [
    "http://example.invalid/bridge/x.mjs",
    "//example.invalid/x",
    "/api/x",
  ])
    await assert.rejects(f.apply({ route }), { code: "DEVICE_BRIDGE_UPDATE_URL" });
  assert.equal(f.requests.length, 0);
  f.untouched();
});

test("auto-update off, a hash that failed here and the running hash are refused unfetched", async (t) => {
  const f = await fixture(t, body(NEW));
  writeConfig(f.home, { ...f.config, autoUpdate: false });
  await assert.rejects(f.apply(), { code: "DEVICE_BRIDGE_UPDATE_OFF" });
  writeConfig(f.home, f.config);
  const failed = { state: "failed", failed: sha(NEW) };
  writeJson(f.home.update, failed);
  await assert.rejects(f.apply(), { code: "DEVICE_BRIDGE_UPDATE_FAILED_BEFORE" });
  await assert.rejects(f.apply({ hash: sha(OLD) }), {
    code: "DEVICE_BRIDGE_UPDATE_CURRENT",
  });
  await assert.rejects(f.apply({ running: null }), {
    code: "DEVICE_BRIDGE_UPDATE_DEVELOPMENT",
  });
  assert.equal(f.requests.length, 0);
  f.untouched(failed);
});

test("a version installed meanwhile (install.sh) is only restarted on", async (t) => {
  const f = await fixture(t, body(NEW));
  fs.writeFileSync(f.self, NEW);
  assert.equal(await f.apply(), "restart");
  assert.equal(f.requests.length, 0);
  assert.equal(readJson(f.home.update), null);
});

test("a swap that fails at the rename puts update.json back and leaves no .new", async (t) => {
  const f = await fixture(t, body(NEW));
  const before = { state: "ok", hash: sha(OLD) };
  writeJson(f.home.update, before);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (String(from).endsWith(".new"))
      throw Object.assign(new Error("no"), { code: "EIO" });
    return rename(from, to);
  });
  await assert.rejects(f.apply(), { code: "DEVICE_BRIDGE_UPDATE_SWAP", detail: "EIO" });
  t.mock.restoreAll();
  f.untouched(before);
});

test("the update handler answers, then ends the link as updated; a refusal keeps it", async (t) => {
  const f = await fixture(t, body(NEW));
  const logs = [];
  let finished = null;
  const link = { config: f.config, finish: (result) => (finished = result) };
  const handlers = updateHandlers({
    home: f.home,
    self: f.self,
    running: sha(OLD),
    log: (line) => logs.push(line),
  });
  await assert.rejects(handlers.update({ hash: sha("other"), url: ROUTE }, link), {
    code: "DEVICE_BRIDGE_UPDATE_HASH_MISMATCH",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, null);
  assert.deepEqual(await handlers.update({ hash: sha(NEW), url: ROUTE }, link), {});
  assert.equal(finished, null, "the answer goes out before the link ends");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, "updated");
  assert.ok(logs.every((line) => !line.includes(f.config.token)));
});

test("probation passes after the time connected, and not when the link ended before", async (t) => {
  const f = await fixture(t, body(NEW));
  writeJson(f.home.update, { state: "probation", hash: sha(NEW), previous: sha(OLD) });
  const timers = [];
  const clock = {
    setTimeout: (callback, ms) => (
      timers.push({ callback, ms, cleared: false }),
      timers.at(-1)
    ),
    clearTimeout: (timer) => timer && (timer.cleared = true),
  };
  const handlers = updateHandlers({
    home: f.home,
    self: f.self,
    running: sha(NEW),
    timers: clock,
    probation: 60_000,
    log: () => {},
  });
  let end;
  handlers.welcomed({ ended: new Promise((resolve) => (end = resolve)) });
  end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timers[0].ms, 60_000);
  assert.equal(timers[0].cleared, true);
  handlers.welcomed({ ended: new Promise(() => {}) });
  timers[1].callback();
  assert.deepEqual(readJson(f.home.update), { state: "ok", hash: sha(NEW) });
  // Not on probation: no timer.
  handlers.welcomed({ ended: new Promise(() => {}) });
  assert.equal(timers.length, 2);
});

test("only a separate home may shorten the probation", () => {
  const short = { AGENTPIER_DEVICE_BRIDGE_PROBATION_MS: "2000" };
  assert.equal(probationMs(short), 60_000);
  assert.equal(probationMs({ ...short, AGENTPIER_DEVICE_BRIDGE_HOME: "/tmp/x" }), 2000);
  assert.equal(
    probationMs({
      AGENTPIER_DEVICE_BRIDGE_PROBATION_MS: "5",
      AGENTPIER_DEVICE_BRIDGE_HOME: "/x",
    }),
    60_000,
  );
});

test("the running bridge answers an update request: offline, in use unless --now, or by updating", async (t) => {
  const f = await fixture(t, body(NEW));
  let listener = null;
  let current = null;
  const calls = [];
  serveUpdateRequests({
    home: f.home,
    listen: (handler) => ((listener = handler), () => {}),
    link: () => current,
    update: async (message) => calls.push(message),
    log: () => {},
  });
  const ask = async (request) => {
    writeJson(f.home.updateRequest, {
      id: `r${calls.length}${Math.random()}`,
      ...request,
    });
    await listener();
    return readJson(f.home.updateRequest).result;
  };
  assert.deepEqual(await ask({ hash: sha(NEW) }), {
    ok: false,
    code: "DEVICE_BRIDGE_UPDATE_OFFLINE",
  });
  current = { mux: { openChannels: 1 } };
  assert.deepEqual(await ask({ hash: sha(NEW) }), {
    ok: false,
    code: "DEVICE_BRIDGE_UPDATE_IN_USE",
  });
  assert.deepEqual(await ask({ hash: sha(NEW), now: true, force: true }), { ok: true });
  assert.deepEqual(calls, [{ hash: sha(NEW), url: ROUTE, manual: true, force: true }]);
  // An answered request is not run twice.
  await listener();
  assert.equal(calls.length, 1);
});

test("a manual update runs with auto-update off, and force tries a failed hash again", async (t) => {
  const f = await fixture(t, body(NEW));
  writeConfig(f.home, { ...f.config, autoUpdate: false });
  writeJson(f.home.update, { state: "failed", failed: sha(NEW) });
  await assert.rejects(f.apply({ manual: true }), {
    code: "DEVICE_BRIDGE_UPDATE_FAILED_BEFORE",
  });
  assert.equal(await f.apply({ manual: true, force: true }), "applied");
  assert.equal(fs.readFileSync(f.self, "utf8"), NEW);
});

test("the update command never signals a process that only reuses the bridge's old pid", async (t) => {
  const f = await fixture(t, (req, res) => {
    res.writeHead(200, { "x-agentpier-bridge-hash": sha(NEW) });
    res.end(req.method === "HEAD" ? undefined : NEW);
  });
  // Some other program now has the pid state.json still names.
  const stranger = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
  });
  t.after(() => stranger.kill("SIGKILL"));
  writeJson(f.home.state, {
    online: true,
    pid: stranger.pid,
    bridgeId: "b-000000000001",
  });
  const signalled = [];
  let out = "";
  const c = {
    home: f.home,
    fetch: globalThis.fetch,
    self: f.self,
    autostart: { status: () => "unsupported" },
    out: (text) => (out += text),
    err: (text) => (out += text),
    timers: globalThis,
    kill: (pid, signal) => signalled.push([pid, signal]),
    updateWaitMs: 2000,
  };
  const paired = () => true;
  assert.equal(await updateCommand(c, {}, { running: sha(OLD), paired }), 0, out);
  assert.deepEqual(signalled, []);
  assert.equal(stranger.exitCode, null);
  // It was taken for no bridge, so the command swapped the file itself.
  assert.equal(fs.readFileSync(f.self, "utf8"), NEW);
  assert.match(out, /Start the bridge with/);
});

test("a bridge process is told by its command line", () => {
  const self =
    "/home/ann/.local/share/agentpier-device-bridge/agentpier-device-bridge.mjs";
  const ps = (line) => () => `${line}\n`;
  assert.equal(isBridgeProcess(1, self, ps(`/usr/bin/node ${self} start`)), true);
  assert.equal(isBridgeProcess(1, self, ps(`/usr/bin/node ${self} status`)), false);
  assert.equal(isBridgeProcess(1, self, ps("/usr/bin/vim notes.txt")), false);
  assert.equal(
    isBridgeProcess(1, self, () => {
      throw new Error("no such process");
    }),
    false,
  );
  assert.equal(isBridgeProcess(1, null, ps(`node x start`)), false);
});

test("a version on probation is not replaced unless forced, so .old stays the good one", async (t) => {
  const f = await fixture(t, body(NEW));
  writeJson(f.home.update, { state: "probation", hash: sha(OLD), previous: sha("x") });
  await assert.rejects(f.apply({ manual: true }), {
    code: "DEVICE_BRIDGE_UPDATE_PROBATION",
  });
  assert.equal(f.requests.length, 0);
  assert.equal(await f.apply({ force: true }), "applied");
});

test("an update AgentPier offers by itself waits while a phone channel is open", async (t) => {
  const f = await fixture(t, body(NEW));
  const restarts = [];
  const handlers = updateHandlers({
    home: f.home,
    self: f.self,
    running: sha(OLD),
    log: () => {},
    restart: () => restarts.push(1),
  });
  const link = { config: f.config, mux: { openChannels: 1 } };
  await assert.rejects(handlers.update({ hash: sha(NEW), url: ROUTE }, link), {
    code: "DEVICE_BRIDGE_UPDATE_IN_USE",
  });
  assert.equal(f.requests.length, 0);
  // The owner's own request does not wait.
  await handlers.update({ hash: sha(NEW), url: ROUTE, manual: true }, link);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarts.length, 1);
});

test("the update command compares with the running bridge and waits for no second request", async (t) => {
  const f = await fixture(t, (req, res) => {
    res.writeHead(200, { "x-agentpier-bridge-hash": sha(NEW) });
    res.end(req.method === "HEAD" ? undefined : NEW);
  });
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
  });
  t.after(() => other.kill("SIGKILL"));
  const signalled = [];
  let out = "";
  const c = {
    home: f.home,
    fetch: globalThis.fetch,
    self: f.self,
    autostart: { status: () => "unsupported" },
    out: (text) => (out += text),
    err: (text) => (out += text),
    timers: globalThis,
    kill: (pid, signal) => signalled.push([pid, signal]),
    isBridgeProcess: () => true,
    updateWaitMs: 1000,
  };
  const paired = () => true;
  // The running bridge already runs what AgentPier serves, whatever the file says.
  writeJson(f.home.state, { online: true, pid: other.pid, hash: sha(NEW) });
  assert.equal(await updateCommand(c, {}, { running: sha(OLD), paired }), 0);
  assert.match(out, /Up to date/);
  assert.deepEqual(signalled, []);
  // Another update command's request is still open.
  writeJson(f.home.state, { online: true, pid: other.pid, hash: sha(OLD) });
  writeJson(f.home.updateRequest, { id: "x", hash: sha(NEW), at: Date.now() });
  out = "";
  assert.equal(await updateCommand(c, {}, { running: sha(OLD), paired }), 1);
  assert.match(out, /Another update is under way/);
  assert.deepEqual(signalled, []);
  // An old one that was never answered does not block.
  writeJson(f.home.updateRequest, { id: "x", hash: sha(NEW), at: Date.now() - 600_000 });
  assert.equal(await updateCommand(c, {}, { running: sha(OLD), paired }), 1);
  assert.deepEqual(signalled, [[other.pid, "SIGUSR2"]]);
});

// The bridge's own Node beside the bundle (install.sh put it there).
function ownNode(f) {
  fs.mkdirSync(path.dirname(f.home.node), { recursive: true });
  fs.writeFileSync(f.home.node, "#!/bin/sh\n", { mode: 0o755 });
}
const nodeOffer = (version = "26.13.0") => ({
  version,
  url: `https://nodejs.org/dist/v${version}/node-v${version}-${process.platform}-${process.arch}.tar.gz`,
  sha256: "a".repeat(64),
});
const refusing = (code) => async () => {
  throw Object.assign(new Error(code), { code });
};

test("a Node that cannot be prepared does not hold back the bundle, and is not tried again", async (t) => {
  const f = await fixture(t, body(NEW));
  ownNode(f);
  let prepared = 0;
  const broken = async () => {
    prepared++;
    return refusing("DEVICE_BRIDGE_UPDATE_NODE_BROKEN")();
  };
  assert.equal(await f.apply({ node: nodeOffer(), prepare: broken }), "applied");
  assert.equal(fs.readFileSync(f.self, "utf8"), NEW);
  const { since: _since, ...probation } = readJson(f.home.update);
  assert.deepEqual(probation, {
    state: "probation",
    hash: sha(NEW),
    previous: sha(OLD),
    nodeRefused: { version: "26.13.0", code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
  });
  // The refusal outlives the bundle's probation.
  assert.equal(passProbation(f.home, sha(NEW)), true);
  assert.deepEqual(readJson(f.home.update), {
    state: "ok",
    hash: sha(NEW),
    nodeRefused: { version: "26.13.0", code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
  });
  // Offered again on the new bundle: not even fetched, unless forced.
  const again = { running: sha(NEW), node: nodeOffer(), prepare: broken };
  await assert.rejects(f.apply(again), { code: "DEVICE_BRIDGE_UPDATE_FAILED_BEFORE" });
  assert.equal(prepared, 1);
  await assert.rejects(f.apply({ ...again, force: true }), {
    code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN",
  });
  assert.equal(prepared, 2);
  // A Node alone that cannot be fetched is refused, and noted with its code.
  await assert.rejects(
    f.apply({
      running: sha(NEW),
      node: nodeOffer("26.14.0"),
      prepare: refusing("DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD"),
    }),
    { code: "DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD" },
  );
  assert.deepEqual(readJson(f.home.update), {
    state: "ok",
    hash: sha(NEW),
    nodeRefused: { version: "26.14.0", code: "DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD" },
  });
});

test("what failed here stays noted through a later update and its probation", async (t) => {
  const f = await fixture(t, body(NEW));
  ownNode(f);
  const failed = { state: "failed", failed: sha("X"), failedNode: "26.13.0" };
  writeJson(f.home.update, failed);
  assert.equal(await f.apply(), "applied");
  const { since: _since, ...probation } = readJson(f.home.update);
  assert.deepEqual(probation, {
    state: "probation",
    hash: sha(NEW),
    previous: sha(OLD),
    failed: sha("X"),
    failedNode: "26.13.0",
  });
  assert.equal(passProbation(f.home, sha(NEW)), true);
  assert.deepEqual(readJson(f.home.update), {
    state: "ok",
    hash: sha(NEW),
    failed: sha("X"),
    failedNode: "26.13.0",
  });
  // So the Node that failed is still left out.
  await assert.rejects(f.apply({ running: sha(NEW), node: nodeOffer() }), {
    code: "DEVICE_BRIDGE_UPDATE_FAILED_BEFORE",
  });
});

test("an offer AgentPier made by itself is refused when a phone channel opened during the download", async (t) => {
  const link = { mux: { openChannels: 0 } };
  const f = await fixture(t, (req, res) => {
    // A phone is taken into use while the bridge downloads.
    link.mux.openChannels = 1;
    res.writeHead(200).end(NEW);
  });
  link.config = f.config;
  const handlers = updateHandlers({
    home: f.home,
    self: f.self,
    running: sha(OLD),
    log: () => {},
    restart: () => assert.fail("no restart"),
  });
  await assert.rejects(handlers.update({ hash: sha(NEW), url: ROUTE }, link), {
    code: "DEVICE_BRIDGE_UPDATE_IN_USE",
  });
  assert.equal(f.requests.length, 1);
  f.untouched();
});
