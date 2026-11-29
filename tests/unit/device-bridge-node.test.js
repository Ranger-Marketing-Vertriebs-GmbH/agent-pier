import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";
import {
  checkNodeOffer,
  nodePath,
  prepareNode,
} from "../../server/features/device-bridges/client/bridge-node.js";
import {
  localHost,
  localNetworkBlocked,
} from "../../server/features/device-bridges/client/local-network.js";
import { fakeNodeArchives } from "../helpers/fake-node-dist.js";

// The bridge's own Node on the client (bridge-node.js) and the macOS Local Network
// check (local-network.js), without a network: archives come from a temp folder.
const sum = "a".repeat(64);
const offer = (fields) => ({
  version: "26.13.0",
  url: "https://nodejs.org/dist/v26.13.0/node-v26.13.0-darwin-arm64.tar.gz",
  sha256: sum,
  ...fields,
});

test("a Node offer must name this system's archive over https, or http on loopback", () => {
  assert.equal(
    checkNodeOffer(offer(), "darwin-arm64").name,
    "node-v26.13.0-darwin-arm64",
  );
  assert.ok(
    checkNodeOffer(
      offer({ url: "http://127.0.0.1:8/v26.13.0/node-v26.13.0-darwin-arm64.tar.gz" }),
      "darwin-arm64",
    ),
  );
  for (const bad of [
    offer({ url: "http://nodejs.org/dist/v26.13.0/node-v26.13.0-darwin-arm64.tar.gz" }),
    offer({ url: "https://nodejs.org/dist/v26.13.0/node-v26.13.0-linux-x64.tar.gz" }),
    offer({
      url: "https://u:p@nodejs.org/dist/v26.13.0/node-v26.13.0-darwin-arm64.tar.gz",
    }),
    offer({ version: "26.13" }),
    offer({ sha256: "nope" }),
    null,
  ])
    assert.throws(() => checkNodeOffer(bad, "darwin-arm64"), {
      code: "DEVICE_BRIDGE_UPDATE_NODE_INVALID",
    });
});

function place(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-node-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  const archives = path.join(dir, "archives");
  // A fetch of the archive folder: path below /dist/ is a file there.
  const fetch = async (url) => {
    const file = path.join(archives, new URL(url).pathname.replace(/^\/dist\//, ""));
    return fs.existsSync(file)
      ? new Response(fs.readFileSync(file), { status: 200 })
      : new Response("", { status: 404 });
  };
  return { dir, home, archives, fetch };
}

const local = (version, sha256) => ({
  version,
  url: `http://127.0.0.1:1/dist/v${version}/node-v${version}-darwin-arm64.tar.gz`,
  sha256,
  name: `node-v${version}-darwin-arm64`,
});

test("prepareNode verifies, unpacks and tries the Node, and leaves nothing behind on a refusal", async (t) => {
  const p = place(t);
  const sums = fakeNodeArchives(p.archives, "26.13.0");
  const ready = await prepareNode({
    home: p.home,
    offer: local("26.13.0", sums["darwin-arm64"]),
    fetch: p.fetch,
  });
  assert.ok(ready.file.startsWith(p.home.install));
  assert.ok(fs.statSync(ready.file).isFile());
  ready.cleanup();
  assert.deepEqual(fs.readdirSync(p.home.install), []);
  // A temp folder an update left when its process died goes at the next one.
  fs.mkdirSync(path.join(p.home.install, ".node-0123456789ab"));
  (
    await prepareNode({
      home: p.home,
      offer: local("26.13.0", sums["darwin-arm64"]),
      fetch: p.fetch,
    })
  ).cleanup();
  assert.deepEqual(fs.readdirSync(p.home.install), []);

  for (const [given, code] of [
    [local("26.13.0", "e".repeat(64)), "DEVICE_BRIDGE_UPDATE_NODE_HASH_MISMATCH"],
    [local("26.14.0", sum), "DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD"],
  ])
    await assert.rejects(prepareNode({ home: p.home, offer: given, fetch: p.fetch }), {
      code,
    });
  const lying = fakeNodeArchives(p.archives, "26.15.0", { reports: "1.0.0" });
  await assert.rejects(
    prepareNode({
      home: p.home,
      offer: local("26.15.0", lying["darwin-arm64"]),
      fetch: p.fetch,
    }),
    { code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
  );
  await assert.rejects(
    prepareNode({
      home: p.home,
      offer: local("26.13.0", sums["darwin-arm64"]),
      fetch: p.fetch,
      limit: 100,
    }),
    { code: "DEVICE_BRIDGE_UPDATE_NODE_TOO_LARGE" },
  );
  assert.deepEqual(fs.readdirSync(p.home.install), []);
});

test("the bridge runs on its own Node once install.sh put one there", (t) => {
  const p = place(t);
  assert.equal(nodePath(p.home, "/usr/bin/node"), "/usr/bin/node");
  fs.mkdirSync(path.dirname(p.home.node), { recursive: true });
  fs.writeFileSync(p.home.node, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(nodePath(p.home, "/usr/bin/node"), p.home.node);
});

test("only an unreachable local network address on macOS counts as the Local Network block", () => {
  for (const host of [
    "192.168.1.20",
    "10.0.0.2",
    "172.20.1.1",
    "169.254.3.4",
    "mac.local",
    "[fe80::1]",
    "[fd12::1]",
  ])
    assert.equal(localHost(host), true, host);
  for (const host of [
    "172.32.0.1",
    "100.101.102.103",
    "ap.example",
    "127.0.0.1",
    "[2001:db8::1]",
  ])
    assert.equal(localHost(host), false, host);
  // A name on the local network counts by the address it was resolved to.
  for (const url of ["http://agentpier.lan:4380", "http://fritz.box"])
    assert.equal(
      localNetworkBlocked({
        platform: "darwin",
        url,
        cause: "EHOSTUNREACH",
        address: "192.168.178.20",
      }),
      true,
      url,
    );
  assert.equal(
    localNetworkBlocked({
      platform: "darwin",
      url: "http://agentpier.lan",
      cause: "EHOSTUNREACH",
      address: "100.64.0.9",
    }),
    false,
  );
  const lan = "http://192.168.1.20:4380";
  assert.equal(
    localNetworkBlocked({ platform: "darwin", url: lan, cause: "EHOSTUNREACH" }),
    true,
  );
  assert.equal(
    localNetworkBlocked({ platform: "linux", url: lan, cause: "EHOSTUNREACH" }),
    false,
  );
  assert.equal(
    localNetworkBlocked({ platform: "darwin", url: lan, cause: "ECONNREFUSED" }),
    false,
  );
  assert.equal(
    localNetworkBlocked({
      platform: "darwin",
      url: "https://ap.example",
      cause: "EHOSTUNREACH",
    }),
    false,
  );
});
