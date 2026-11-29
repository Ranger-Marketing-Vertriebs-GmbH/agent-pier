import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// install.sh as AgentPier serves it, run by a real sh in a temp HOME, with a fake
// `node` (its version is the test's; anything else runs the real Node) and a fake
// `curl` that serves files from a folder. The served bundle only records how it was
// called, so no pairing, launchd or systemd is involved.
const root = path.resolve(import.meta.dirname, "../..");
const template = fs.readFileSync(
  path.join(root, "server/features/device-bridges/launcher/install.sh.in"),
  "utf8",
);
const launcher = path.join(root, "server/features/device-bridges/launcher/launcher.mjs");

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-install-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "fakebin");
  const served = path.join(dir, "served");
  fs.mkdirSync(bin);
  fs.mkdirSync(served);
  fs.writeFileSync(
    path.join(bin, "node"),
    `#!/bin/sh\nif [ "$1" = "-p" ]; then echo "$FAKE_NODE_VERSION"; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { mode: 0o755 },
  );
  // curl -fsSL <url> -o <file>: copies served/<last path segment> to <file>.
  fs.writeFileSync(
    path.join(bin, "curl"),
    `#!/bin/sh
url=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac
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
fs.appendFileSync(process.env.RECORD, JSON.stringify(args) + "\\n");
if (args[0] === "status") console.log(JSON.stringify({ paired: process.env.PAIRED === "1" }));
if (args[0] === "autostart" && process.env.RESTART_FAILS === "1") {
  console.error("Could not restart the autostarted bridge (5).");
  process.exit(1);
}
`,
  );
  const script = path.join(dir, "install.sh");
  fs.writeFileSync(
    script,
    template.replaceAll("__AGENTPIER_BRIDGE_URL__", "http://127.0.0.1:9"),
  );
  const own = path.join(dir, "own");
  const run = (args, { version = "24.22.1", env = {}, pathDirs = [bin], cwd } = {}) => {
    const result = spawnSync("/bin/sh", [script, ...args], {
      encoding: "utf8",
      cwd,
      env: {
        HOME: dir,
        PATH: [...pathDirs, "/usr/bin", "/bin"].join(":"),
        AGENTPIER_DEVICE_BRIDGE_HOME: own,
        FAKE_NODE_VERSION: version,
        SERVED: served,
        CURL_LOG: path.join(dir, "curl.log"),
        RECORD: path.join(dir, "record.log"),
        ...env,
      },
    });
    return result;
  };
  const record = () =>
    fs.existsSync(path.join(dir, "record.log"))
      ? fs
          .readFileSync(path.join(dir, "record.log"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  return { dir, own, run, record, served, bin };
}

test("install.sh refuses Node 22 and 25 and accepts 24.22.1 and 26.12.1", (t) => {
  const f = fixture(t);
  for (const version of [
    "22.12.0",
    "23.11.0",
    "24.22.0",
    "25.2.1",
    "26.12.0",
    "24.22",
    "x",
  ]) {
    const r = f.run([], { version });
    assert.equal(r.status, 1, version);
    assert.match(
      r.stderr,
      /AgentPier's device bridge needs Node\.js 24\.22\.1 or later \(or 26\.12\.1 or later\)\. Install it and run this command again\./,
      version,
    );
    assert.equal(
      fs.existsSync(path.join(f.own, "bin")),
      false,
      `${version} installs nothing`,
    );
  }
  for (const version of ["24.22.1", "24.23.0", "26.12.1", "26.13.0", "27.0.0"]) {
    const r = f.run([], { version });
    assert.equal(r.status, 0, `${version}: ${r.stderr}`);
  }
  // No Node at all.
  const none = f.run([], { pathDirs: [] });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /needs Node\.js 24\.22\.1/);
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
  assert.deepEqual(
    fs.readFileSync(path.join(f.dir, "curl.log"), "utf8").trim().split("\n"),
    [
      "http://127.0.0.1:9/bridge/launcher.mjs",
      "http://127.0.0.1:9/bridge/agentpier-device-bridge.mjs",
    ],
  );
  const wrapper = path.join(f.own, "bin", "agentpier-device-bridge");
  assert.equal(fs.statSync(wrapper).mode & 0o777, 0o755);
  const text = fs.readFileSync(wrapper, "utf8");
  assert.ok(text.includes(`export AGENTPIER_DEVICE_BRIDGE_HOME='${f.own}'`));
  assert.ok(
    text.includes(
      `exec '${path.join(f.bin, "node")}' '${f.own}/install/launcher.mjs' "$@"`,
    ),
  );
  assert.deepEqual(fs.readdirSync(path.join(f.own, "install")).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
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
  assert.ok(
    fs.existsSync(path.join(f.dir, ".local/share/agentpier-device-bridge/launcher.mjs")),
  );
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
