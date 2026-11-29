import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import { bridgeFiles } from "../../server/features/device-bridges/bridge-files.js";

// The files a bridge computer downloads: the bundle with AgentPier's URL filled in,
// the launcher as written and the install script, under the machine-path rule.
const sha = (text) => createHash("sha256").update(text).digest("hex");

test("the bundle names the origin it was fetched from and its hash matches the header", async (t) => {
  const distDir = await buildDeviceBridge();
  const f = await applicationFixture(t, { deviceBridges: { distDir } });
  const response = await fetch(`${f.url}/bridge/agentpier-device-bridge.mjs`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/javascript/);
  assert.equal(response.headers.get("cache-control"), "no-cache");
  const text = await response.text();
  assert.ok(text.includes(JSON.stringify(f.url)), "the bundle carries the origin");
  assert.ok(!text.includes("__AGENTPIER_BRIDGE_URL__"));
  assert.equal(response.headers.get("x-agentpier-bridge-hash"), sha(text));

  const launcher = await fetch(`${f.url}/bridge/launcher.mjs`);
  assert.equal(launcher.status, 200);
  assert.equal(
    await launcher.text(),
    fs.readFileSync(path.join(distDir, "launcher.mjs"), "utf8"),
  );
  const script = await fetch(`${f.url}/bridge/install.sh`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /^text\/x-shellscript/);
  assert.ok((await script.text()).includes(`URL='${f.url}'`));

  for (const missing of ["/bridge/other.mjs", "/bridge/", "/bridge/install.sh.in"]) {
    const other = await fetch(`${f.url}${missing}`);
    assert.equal(other.status, 404, missing);
  }
  // A Funnel request is refused, as on every machine path.
  const funnel = await fetch(`${f.url}/bridge/install.sh`, {
    headers: { "tailscale-funnel-request": "?1" },
  });
  assert.equal(funnel.status, 403);
});

test("two origins give two hashes", async () => {
  const distDir = await buildDeviceBridge();
  const files = bridgeFiles({ distDir });
  const one = files.bundle("http://127.0.0.1:4380");
  const two = files.bundle("https://agentpier.tail1234.ts.net");
  assert.notEqual(one.hash, two.hash);
  assert.equal(one.hash, sha(one.text));
  assert.ok(two.text.includes('"https://agentpier.tail1234.ts.net"'));
  assert.equal(files.bundle("http://127.0.0.1:4380").hash, one.hash);
});

test("a rebuilt bundle (newer mtime) gets a new hash without a restart", async () => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-bridge-files-"));
  try {
    const file = path.join(distDir, "agentpier-device-bridge.mjs");
    fs.writeFileSync(file, 'const url = "__AGENTPIER_BRIDGE_URL__"; // one\n');
    const files = bridgeFiles({ distDir });
    const before = files.bundle("http://127.0.0.1:1");
    fs.writeFileSync(file, 'const url = "__AGENTPIER_BRIDGE_URL__"; // two\n');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    const after = files.bundle("http://127.0.0.1:1");
    assert.notEqual(after.hash, before.hash);
    assert.ok(after.text.endsWith("// two\n"));
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

test("without a build the bundle answers 503 DEVICE_BRIDGE_NOT_BUILT", async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-bridge-empty-"));
  t.after(() => fs.rmSync(distDir, { recursive: true, force: true }));
  assert.equal(bridgeFiles({ distDir }).bundle("http://127.0.0.1:1"), null);
  const f = await applicationFixture(t, { deviceBridges: { distDir } });
  for (const name of ["agentpier-device-bridge.mjs", "launcher.mjs", "install.sh"]) {
    const response = await fetch(`${f.url}/bridge/${name}`);
    assert.deepEqual(
      [response.status, await response.json()],
      [503, { error: "DEVICE_BRIDGE_NOT_BUILT" }],
      name,
    );
  }
});

test("install.sh starts with set -eu inside main() and contains the origin", async () => {
  const distDir = await buildDeviceBridge();
  const text = bridgeFiles({ distDir }).installScript("http://192.168.1.20:4380");
  const lines = text.split("\n");
  assert.equal(lines[0], "#!/bin/sh");
  const main = lines.indexOf("main() {");
  assert.ok(main > 0);
  assert.equal(lines[main + 1].trim(), "set -eu");
  assert.ok(text.includes("URL='http://192.168.1.20:4380'"));
  assert.equal(lines.filter(Boolean).at(-1), 'main "$@"');
  assert.ok(!text.includes("__AGENTPIER_BRIDGE_URL__"));
});

test("an origin with a quote is never filled into the install script", async () => {
  const distDir = await buildDeviceBridge();
  const files = bridgeFiles({ distDir });
  assert.throws(() => files.installScript("http://x'; rm -rf ~; '"), /origin/);
  assert.throws(() => files.bundle('http://x"+process.exit()+"'), /origin/);
});
