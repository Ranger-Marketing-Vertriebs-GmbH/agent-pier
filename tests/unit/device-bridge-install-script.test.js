import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeFiles } from "../../server/features/device-bridges/bridge-files.js";
import { fakeNodeArchives } from "../helpers/fake-node-dist.js";

// install.sh as AgentPier serves it (bridge-files.js fills in the URL and the Node
// pin), run by a real sh in a temp HOME with no Node on PATH, and a fake `curl` that
// serves files from a folder by their last path segment: the bundle, which only
// records how it was called (so no pairing, launchd or systemd is involved), and
// stand-ins for nodejs.org's archives (fake-node-dist.js).
const root = path.resolve(import.meta.dirname, "../..");
const template = fs.readFileSync(
  path.join(root, "server/features/device-bridges/launcher/install.sh.in"),
  "utf8",
);
const launcher = path.join(root, "server/features/device-bridges/launcher/launcher.mjs");
const PINNED = "26.12.1";
const host = `${{ darwin: "darwin", linux: "linux" }[process.platform]}-${process.arch}`;

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-install-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "fakebin");
  const served = path.join(dir, "served");
  const archives = path.join(dir, "archives");
  fs.mkdirSync(bin);
  fs.mkdirSync(served);
  // curl [flags] <url> -o <file>: copies served/<last path segment> to <file>.
  fs.writeFileSync(
    path.join(bin, "curl"),
    `#!/bin/sh
url=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out=$2; shift 2 ;; --proto | --tlsv1.2) shift ;; -*) shift ;; *) url=$1; shift ;; esac
done
echo "$url" >> "$CURL_LOG"
cp "$SERVED/\${url##*/}" "$out"
`,
    { mode: 0o755 },
  );
  fs.copyFileSync(launcher, path.join(served, "launcher.mjs"));
  fs.writeFileSync(
    path.join(served, "agentpier-device-bridge.mjs"),
    `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RECORD, JSON.stringify([...args, process.versions.node]) + "\\n");
if (args[0] === "status") console.log(JSON.stringify({ paired: process.env.PAIRED === "1" }));
if (args[0] === "autostart" && process.env.RESTART_FAILS === "1") {
  console.error("Could not restart the autostarted bridge (5).");
  process.exit(1);
}
`,
  );
  const script = path.join(dir, "install.sh");
  // Pins `version` (archives made by fakeNodeArchives, `options` as there) and
  // serves install.sh with it.
  const pin = (version = PINNED, options = {}, checksums = null) => {
    const sums = fakeNodeArchives(archives, version, options);
    const name = `node-v${version}-${host}.tar.gz`;
    fs.copyFileSync(path.join(archives, `v${version}`, name), path.join(served, name));
    const distDir = path.join(dir, "dist");
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "install.sh.in"), template);
    const files = bridgeFiles({
      distDir,
      node: {
        version,
        baseUrl: "https://nodejs.example/dist",
        checksums: checksums ?? sums,
      },
    });
    fs.writeFileSync(script, files.installScript("http://127.0.0.1:9"));
  };
  pin();
  const own = path.join(dir, "own");
  const run = (args, { env = {}, pathDirs = [bin], cwd } = {}) =>
    spawnSync("/bin/sh", [script, ...args], {
      encoding: "utf8",
      cwd,
      env: {
        HOME: dir,
        PATH: [...pathDirs, "/usr/bin", "/bin"].join(":"),
        AGENTPIER_DEVICE_BRIDGE_HOME: own,
        SERVED: served,
        CURL_LOG: path.join(dir, "curl.log"),
        RECORD: path.join(dir, "record.log"),
        ...env,
      },
    });
  const lines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
  const record = () =>
    lines(path.join(dir, "record.log")).map((line) => JSON.parse(line).slice(0, -1));
  const nodes = () =>
    lines(path.join(dir, "record.log")).map((line) => JSON.parse(line).at(-1));
  const curls = () => lines(path.join(dir, "curl.log"));
  fs.rmSync(path.join(dir, "curl.log"), { force: true });
  const node = path.join(own, "install", "node", "bin", "node");
  return { dir, own, run, record, nodes, curls, served, bin, pin, node };
}

const snapshot = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true })
        .sort()
        .map((entry) => {
          const file = path.join(dir, entry);
          const stat = fs.lstatSync(file);
          return stat.isFile()
            ? `${entry} ${fs.readFileSync(file, "utf8").length}`
            : entry;
        })
    : [];

test("install.sh installs its own Node and the wrapper names only it, with no Node on PATH", (t) => {
  const f = fixture(t);
  const r = f.run(["--pair", "ABCD2345"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Downloading Node\.js 26\.12\.1 for /);
  assert.equal(
    f.curls()[0],
    `https://nodejs.example/dist/v26.12.1/node-v26.12.1-${host}.tar.gz`,
  );
  assert.ok(fs.statSync(f.node).mode & 0o100, "executable");
  // The bridge ran on the Node it brought.
  assert.deepEqual(f.nodes(), [PINNED]);
  const text = fs.readFileSync(
    path.join(f.own, "bin", "agentpier-device-bridge"),
    "utf8",
  );
  assert.ok(text.includes(`exec '${f.node}' '${f.own}/install/launcher.mjs' "$@"`));
  // No temp folder, archive or old Node is left.
  assert.deepEqual(fs.readdirSync(path.join(f.own, "install")).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
    "node",
  ]);
  assert.deepEqual(fs.readdirSync(path.dirname(f.node)), ["node"]);
});

test("install.sh keeps an installed Node of the pinned version and replaces another one", (t) => {
  const f = fixture(t);
  assert.equal(f.run([]).status, 0);
  fs.rmSync(path.join(f.dir, "curl.log"));
  // A rollback copy left by a self-update, and the temp folder of an install that
  // was cut off, go as well.
  fs.writeFileSync(`${f.node}.old`, "old");
  fs.mkdirSync(path.join(f.own, "install", ".node.AbC123"));
  fs.writeFileSync(path.join(f.own, "install", ".node.AbC123", "node.tar.gz"), "x");
  const again = f.run([]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Node\.js 26\.12\.1 is installed already/);
  assert.ok(!f.curls().some((url) => url.endsWith(".tar.gz")));
  assert.deepEqual(fs.readdirSync(path.dirname(f.node)), ["node"]);
  assert.deepEqual(fs.readdirSync(path.join(f.own, "install")).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
    "node",
  ]);
  // A new pin: the Node is replaced, and a rollback copy of a self-update goes.
  fs.writeFileSync(`${f.node}.old`, "old");
  f.pin("26.13.0");
  const newer = f.run(["--pair", "ABCD2345"]);
  assert.equal(newer.status, 0, newer.stderr);
  assert.equal(f.nodes().at(-1), "26.13.0");
  assert.deepEqual(fs.readdirSync(path.dirname(f.node)), ["node"]);
});

test("a Node archive that does not match the pinned checksum is refused and nothing changes", (t) => {
  const f = fixture(t);
  assert.equal(f.run([]).status, 0);
  const before = snapshot(f.own);
  const sums = {
    "darwin-arm64": "1",
    "darwin-x64": "2",
    "linux-arm64": "3",
    "linux-x64": "4",
  };
  f.pin(
    "26.13.0",
    {},
    Object.fromEntries(Object.keys(sums).map((k) => [k, "e".repeat(64)])),
  );
  const r = f.run(["--pair", "ABCD2345"]);
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    /The Node\.js download does not match the checksum AgentPier pins\. Nothing was changed\./,
  );
  assert.deepEqual(snapshot(f.own), before);
  assert.ok(!f.record().some((args) => args[0] === "pair"));
  // A fresh computer gets nothing installed either.
  const fresh = fixture(t);
  fresh.pin(
    "26.13.0",
    {},
    Object.fromEntries(Object.keys(sums).map((k) => [k, "e".repeat(64)])),
  );
  assert.equal(fresh.run(["--pair", "ABCD2345"]).status, 1);
  assert.equal(fs.existsSync(path.join(fresh.own, "bin")), false);
  assert.deepEqual(snapshot(path.join(fresh.own, "install")), []);
});

test("a Node build that does not run as the pinned version is refused", (t) => {
  const f = fixture(t);
  f.pin("26.13.0", { reports: "1.2.3" });
  const r = f.run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not run on this computer\. Nothing was changed\./);
  assert.deepEqual(snapshot(path.join(f.own, "install")), []);
});

test("an unsupported system or processor is refused with a clear message", (t) => {
  for (const [system, machine] of [
    ["FreeBSD", "amd64"],
    ["Linux", "riscv64"],
    ["Linux", "armv7l"],
  ]) {
    const f = fixture(t);
    fs.writeFileSync(
      path.join(f.bin, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${system} ;; -m) echo ${machine} ;; esac\n`,
      { mode: 0o755 },
    );
    const r = f.run(["--pair", "ABCD2345"]);
    assert.equal(r.status, 1, `${system} ${machine}`);
    assert.match(
      r.stderr,
      new RegExp(
        `runs on macOS and Linux, on 64-bit Intel, AMD or ARM processors\\. This computer is ${system} on ${machine}\\.`,
      ),
    );
    assert.equal(fs.existsSync(f.own), false, "nothing installed");
    assert.deepEqual(f.curls(), []);
  }
});

test("install.sh --pair runs pair with the code", (t) => {
  const f = fixture(t);
  // Leftovers of an earlier self-update are cleared.
  fs.mkdirSync(path.join(f.own, "install"), { recursive: true });
  fs.writeFileSync(path.join(f.own, "install", "agentpier-device-bridge.mjs.old"), "old");
  fs.writeFileSync(path.join(f.own, "update.json"), "{}");
  const r = f.run(["--pair", "ABCD2345", "--accept-plain-http"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.record(), [["pair", "ABCD2345", "--accept-plain-http"]]);
  assert.deepEqual(f.curls().slice(1), [
    "http://127.0.0.1:9/bridge/launcher.mjs",
    "http://127.0.0.1:9/bridge/agentpier-device-bridge.mjs",
  ]);
  const wrapper = path.join(f.own, "bin", "agentpier-device-bridge");
  assert.equal(fs.statSync(wrapper).mode & 0o777, 0o755);
  const text = fs.readFileSync(wrapper, "utf8");
  assert.ok(text.includes(`export AGENTPIER_DEVICE_BRIDGE_HOME='${f.own}'`));
  assert.ok(text.includes(`exec '${f.node}' '${f.own}/install/launcher.mjs' "$@"`));
  assert.deepEqual(fs.readdirSync(path.join(f.own, "install")).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
    "node",
  ]);
  assert.equal(fs.existsSync(path.join(f.own, "update.json")), false);
  assert.match(r.stdout, /add .*\/bin to your PATH/);
});

test("install.sh without --pair updates, restarts an autostarted bridge and names the next step", (t) => {
  const f = fixture(t);
  const r = f.run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.record(), [
    ["autostart", "restart"],
    ["status", "--json"],
  ]);
  assert.match(r.stdout, /Next: make a pairing code in AgentPier/);
  const again = f.run([], { env: { PAIRED: "1" } });
  assert.equal(again.status, 0);
  assert.doesNotMatch(again.stdout, /Next:/);
});

test("install.sh uses the default paths below HOME without an own home", (t) => {
  const f = fixture(t);
  const r = f.run(["--pair", "ABCD2345"], { env: { AGENTPIER_DEVICE_BRIDGE_HOME: "" } });
  assert.equal(r.status, 0, r.stderr);
  const wrapper = path.join(f.dir, ".local/bin/agentpier-device-bridge");
  const text = fs.readFileSync(wrapper, "utf8");
  assert.ok(!text.includes("AGENTPIER_DEVICE_BRIDGE_HOME"));
  const installed = path.join(f.dir, ".local/share/agentpier-device-bridge");
  assert.ok(fs.existsSync(path.join(installed, "launcher.mjs")));
  assert.ok(text.includes(`exec '${installed}/node/bin/node' `));
});

test("a failed download leaves the installed files as they were", (t) => {
  const f = fixture(t);
  assert.equal(f.run([]).status, 0);
  const bundle = path.join(f.own, "install", "agentpier-device-bridge.mjs");
  const before = fs.readFileSync(bundle, "utf8");
  fs.rmSync(path.join(f.served, "agentpier-device-bridge.mjs"));
  const r = f.run(["--pair", "ABCD2345"]);
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(bundle, "utf8"), before);
  assert.ok(!f.record().some((args) => args[0] === "pair"));
});

test("a relative own home is made absolute in the wrapper", (t) => {
  const f = fixture(t);
  const r = f.run(["--pair", "ABCD2345"], {
    cwd: f.dir,
    env: { AGENTPIER_DEVICE_BRIDGE_HOME: "rel" },
  });
  assert.equal(r.status, 0, r.stderr);
  const wrapper = path.join(f.dir, "rel", "bin", "agentpier-device-bridge");
  assert.ok(
    fs
      .readFileSync(wrapper, "utf8")
      .includes(`export AGENTPIER_DEVICE_BRIDGE_HOME='${f.dir}/rel'`),
  );
});

test("an update whose restart fails says so and still names the next step", (t) => {
  const f = fixture(t);
  const r = f.run([], { env: { RESTART_FAILS: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /updated but could not be restarted/);
  assert.match(r.stdout, /Next: make a pairing code in AgentPier/);
});

test("install.sh removes its temp folder when it is interrupted", (t) => {
  const f = fixture(t);
  // A curl that hangs up the script while the Node archive downloads.
  fs.writeFileSync(
    path.join(f.bin, "curl"),
    '#!/bin/sh\ncase "$*" in *.tar.gz*) kill -HUP $PPID; sleep 1 ;; esac\nexit 1\n',
    { mode: 0o755 },
  );
  const r = f.run([]);
  assert.notEqual(r.status, 0);
  const install = path.join(f.own, "install");
  assert.deepEqual(fs.existsSync(install) ? fs.readdirSync(install) : [], []);
});
